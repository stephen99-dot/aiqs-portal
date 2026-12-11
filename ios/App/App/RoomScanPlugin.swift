import Foundation
import UIKit
import Capacitor
import RoomPlan
// The camera frame behind the scan, for the photos taken during it.
import ARKit
import CoreImage
import ImageIO
// simd_float4x4 is RoomPlan's type for a transform and lives here. SIMD3 comes
// from the standard library, but there is no matrix type there to borrow.
import simd

// Scan a room with the LiDAR sensor and hand the measurements back to the web
// app, which posts them to /api/surveys/rooms/:id/roomplan as a measured room.
//
// The server already knows how to read Apple's RoomPlan shape — it was written
// for exports from Polycam and magicplan — so this deliberately produces the
// same thing rather than inventing a format:
//
//   { walls: [{dimensions:[w,h,d], transform:[16 numbers], confidence}], doors: […],
//     windows: […], openings: […], objects: [{category:"sofa", …}],
//     floors: [{…, polygonCorners}], sections: [{label:"kitchen", …}] }   ← iOS 17
//
// The dictionary is built by hand instead of running CapturedRoom through
// JSONEncoder. Swift encodes an enum without a raw value as a nested object
// ({"sofa": {}}), where the server wants a plain string — and Apple is free to
// change that shape between iOS releases. Building it here keeps the contract
// ours.
//
// Methods (src/native/roomScan.js is the other half):
//   isAvailable  → { available, floor, photos, photoDir }
//   scan         → { cancelled, room, photos }      one room
//   scanFloor    → { cancelled, rooms: [{ name, type, room, photos }] }
//                  room after room in one AR session (iOS 17), so the rooms
//                  share one set of coordinates and land in the right place
//                  on one plan
//   discard      ← { paths }  delete photos once they are uploaded
//
// While scanning there is a shutter: each tap saves the camera frame as a JPEG
// on the phone (Application Support/scan-photos) and its path comes back with
// the room. The web app uploads them with the room, or keeps them on the phone
// until there is signal. A live count of what has been found so far sits at
// the top of the screen.
//
// Registered with the Capacitor bridge by MainViewController.capacitorDidLoad().
@objc(RoomScanPlugin)
public class RoomScanPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RoomScanPlugin"
    public let jsName = "RoomScan"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanFloor", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise)
    ]

    /// LiDAR is Pro-only hardware, so most phones can't do this at all and the
    /// web app needs to know before it offers the button.
    @objc func isAvailable(_ call: CAPPluginCall) {
        guard #available(iOS 16.0, *) else {
            call.resolve(["available": false])
            return
        }
        var floor = false
        if #available(iOS 17.0, *) { floor = RoomCaptureSession.isSupported }
        call.resolve([
            "available": RoomCaptureSession.isSupported,
            "floor": floor,
            "photos": true,
            "photoDir": ScanPhotos.directory()?.path ?? ""
        ])
    }

    @objc func scan(_ call: CAPPluginCall) {
        openScanner(call, floor: false)
    }

    @objc func scanFloor(_ call: CAPPluginCall) {
        guard #available(iOS 17.0, *) else {
            call.reject("Scanning a whole floor needs iOS 17 or later.", "UNSUPPORTED")
            return
        }
        openScanner(call, floor: true)
    }

    /// Photos are deleted by name from the scanner's own folder only, whatever
    /// path the web app sends.
    @objc func discard(_ call: CAPPluginCall) {
        let paths = (call.getArray("paths") ?? []).compactMap { $0 as? String }
        DispatchQueue.global(qos: .utility).async {
            ScanPhotos.remove(paths)
            call.resolve()
        }
    }

    private func openScanner(_ call: CAPPluginCall, floor: Bool) {
        guard #available(iOS 16.0, *), RoomCaptureSession.isSupported else {
            call.reject("This iPhone doesn't have the LiDAR scanner.", "UNSUPPORTED")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self, let host = self.bridge?.viewController else {
                call.reject("Could not open the scanner.", "NO_VIEW_CONTROLLER")
                return
            }
            DispatchQueue.global(qos: .utility).async { ScanPhotos.tidy() }

            let scanner = RoomScanViewController()
            scanner.floorMode = floor
            scanner.onFinish = { [weak scanner] rooms, error in
                DispatchQueue.main.async {
                    scanner?.dismiss(animated: true)
                    if let error = error, rooms.isEmpty {
                        call.reject(error.localizedDescription, "SCAN_FAILED")
                    } else if rooms.isEmpty {
                        // Backing out is a normal outcome, not a failure — the
                        // web app just returns the builder to the room page.
                        call.resolve(["cancelled": true])
                    } else if floor {
                        var list: [[String: Any]] = []
                        for r in rooms {
                            let entry: [String: Any] = [
                                "name": r.name,
                                "type": r.type,
                                "room": RoomScanPlugin.payload(from: r.room),
                                "photos": r.photos
                            ]
                            list.append(entry)
                        }
                        call.resolve(["cancelled": false, "rooms": list])
                    } else {
                        let r = rooms[0]
                        call.resolve([
                            "cancelled": false,
                            "room": RoomScanPlugin.payload(from: r.room),
                            "photos": r.photos
                        ])
                    }
                }
            }
            scanner.modalPresentationStyle = .fullScreen
            host.present(scanner, animated: true)
        }
    }

    // MARK: - The measurements, as the server reads them

    /// A NaN or infinity would make the bridge's JSON throw, so anything that
    /// isn't a real number goes over as 0 and the server ignores it.
    static func number(_ f: Float) -> Double {
        f.isFinite ? Double(f) : 0
    }

    // SIMD3<Float> rather than simd_float3: the same type, spelled the way the
    // standard library exposes it.
    static func vec(_ v: SIMD3<Float>) -> [Double] {
        [number(v.x), number(v.y), number(v.z)]
    }

    // Where the thing is and which way it faces, as 16 numbers in the
    // column-major order simd uses. Areas alone can be priced, but a plan
    // can't be drawn without knowing where each wall actually runs.
    // Written out in full rather than mapped over the columns: the compiler
    // gave up trying to type-check the flatMap version in reasonable time.
    static func matrix(_ m: simd_float4x4) -> [Double] {
        let c0 = m.columns.0
        let c1 = m.columns.1
        let c2 = m.columns.2
        let c3 = m.columns.3
        var out = [Double]()
        out.reserveCapacity(16)
        out.append(number(c0.x)); out.append(number(c0.y)); out.append(number(c0.z)); out.append(number(c0.w))
        out.append(number(c1.x)); out.append(number(c1.y)); out.append(number(c1.z)); out.append(number(c1.w))
        out.append(number(c2.x)); out.append(number(c2.y)); out.append(number(c2.z)); out.append(number(c2.w))
        out.append(number(c3.x)); out.append(number(c3.y)); out.append(number(c3.z)); out.append(number(c3.w))
        return out
    }

    @available(iOS 16.0, *)
    static func surface(_ s: CapturedRoom.Surface) -> [String: Any] {
        var out: [String: Any] = [
            "dimensions": vec(s.dimensions),
            "transform": matrix(s.transform),
            // "low" / "medium" / "high": how sure the scanner is of it. The
            // web app asks for a tape on the walls it wasn't sure of.
            "confidence": String(describing: s.confidence)
        ]
        // iOS 17 traces walls that aren't rectangles (under a sloping
        // ceiling, round a chimney breast) as a polygon, and the floor's real
        // outline. The server takes areas from these when they are there.
        if #available(iOS 17.0, *) {
            let corners = s.polygonCorners
            if corners.count >= 3 {
                var points: [[Double]] = []
                for p in corners { points.append(vec(p)) }
                out["polygonCorners"] = points
            }
        }
        return out
    }

    @available(iOS 16.0, *)
    static func object(_ o: CapturedRoom.Object) -> [String: Any] {
        // "sofa", "storage", "washerDryer" … the server splits the camel
        // case back into words for the builder to read.
        [
            "category": String(describing: o.category),
            "confidence": String(describing: o.confidence),
            "dimensions": vec(o.dimensions),
            "transform": matrix(o.transform)
        ]
    }

    @available(iOS 16.0, *)
    static func payload(from room: CapturedRoom) -> [String: Any] {
        var out: [String: Any] = [
            "walls": room.walls.map { surface($0) },
            "doors": room.doors.map { surface($0) },
            "windows": room.windows.map { surface($0) },
            "openings": room.openings.map { surface($0) },
            "objects": room.objects.map { object($0) }
        ]
        if #available(iOS 17.0, *) {
            out["floors"] = room.floors.map { surface($0) }
            var sections: [[String: Any]] = []
            for s in room.sections {
                // "kitchen", "bathroom", "bedroom", "livingRoom", "dining" or
                // "unidentified" — the room type the scanner thinks it is.
                let entry: [String: Any] = [
                    "label": String(describing: s.label),
                    "center": vec(s.center),
                    "story": s.story
                ]
                sections.append(entry)
            }
            out["sections"] = sections
        }
        return out
    }

    /// What the scanner thinks the room is, or "" when it can't tell.
    @available(iOS 16.0, *)
    static func sectionLabel(_ room: CapturedRoom) -> String {
        if #available(iOS 17.0, *) {
            for s in room.sections {
                let label = String(describing: s.label)
                if label != "unidentified" && !label.isEmpty { return label }
            }
        }
        return ""
    }

    static let roomNames: [String: String] = [
        "kitchen": "Kitchen", "bathroom": "Bathroom", "bedroom": "Bedroom",
        "livingRoom": "Living room", "dining": "Dining room"
    ]

    /// The floor area traced so far (iOS 17), for the count at the top of
    /// the screen. Newell's formula: the polygon's area whichever way it lies.
    @available(iOS 17.0, *)
    static func floorArea(_ room: CapturedRoom) -> Float {
        var total: Float = 0
        for f in room.floors {
            let p = f.polygonCorners
            guard p.count >= 3 else { continue }
            var n = SIMD3<Float>(0, 0, 0)
            for i in 0..<p.count {
                n += simd_cross(p[i], p[(i + 1) % p.count])
            }
            total += simd_length(n) / 2
        }
        return total.isFinite ? total : 0
    }

    /// "4 walls · 1 door · 2 windows · 11.8 m²"
    @available(iOS 16.0, *)
    static func liveSummary(_ room: CapturedRoom) -> String {
        func count(_ n: Int, _ one: String, _ many: String) -> String {
            "\(n) \(n == 1 ? one : many)"
        }
        var parts: [String] = [count(room.walls.count, "wall", "walls")]
        if room.doors.count > 0 { parts.append(count(room.doors.count, "door", "doors")) }
        if room.windows.count > 0 { parts.append(count(room.windows.count, "window", "windows")) }
        if room.openings.count > 0 { parts.append(count(room.openings.count, "opening", "openings")) }
        if #available(iOS 17.0, *) {
            let area = floorArea(room)
            if area >= 0.5 { parts.append(String(format: "%.1f m²", Double(area))) }
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Photos taken during a scan

/// Kept in Application Support rather than Caches, which iOS empties when the
/// phone is short of space: a scan waiting for signal must not lose its photos.
/// Left out of iCloud backups; anything a month old is tidied away.
enum ScanPhotos {
    static let maxPerRoom = 24   // MAX_PHOTOS_PER_ROOM on the server

    static func directory() -> URL? {
        let fm = FileManager.default
        guard let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        var dir = base.appendingPathComponent("scan-photos", isDirectory: true)
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? dir.setResourceValues(values)
        }
        return dir
    }

    static func save(_ image: CIImage, context: CIContext) -> String? {
        guard let dir = directory(), let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        guard let data = context.jpegRepresentation(of: image, colorSpace: space, options: [quality: 0.85]) else { return nil }
        let url = dir.appendingPathComponent(UUID().uuidString + ".jpg")
        do {
            try data.write(to: url, options: .atomic)
            return url.path
        } catch {
            return nil
        }
    }

    /// By file name, inside the folder: a path from anywhere else can't
    /// reach out of it.
    static func remove(_ paths: [String]) {
        guard let dir = directory() else { return }
        for p in paths {
            let name = (p as NSString).lastPathComponent
            guard name.hasSuffix(".jpg"), !name.hasPrefix("."), !name.contains("/") else { continue }
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(name))
        }
    }

    static func tidy() {
        guard let dir = directory(),
              let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        let cutoff = Date().addingTimeInterval(-30 * 24 * 3600)
        for f in files {
            let date = (try? f.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? Date()
            if date < cutoff { try? FileManager.default.removeItem(at: f) }
        }
    }
}

// MARK: - The scanning screen

// Apple's own scanning UI (the live wireframe that draws itself over the room)
// with Cancel, a shutter and Done over the top of it, and a running count of
// what has been found.
@available(iOS 16.0, *)
final class RoomScanViewController: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {

    struct Room {
        let room: CapturedRoom
        let name: String
        let type: String
        let photos: [String]
    }

    /// Room after room in one AR session (iOS 17) instead of a single room.
    var floorMode = false
    var onFinish: (([Room], Error?) -> Void)?

    private var captureView: RoomCaptureView!
    private let scanConfig = RoomCaptureSession.Configuration()
    private var rooms: [Room] = []
    private var photos: [String] = []      // the room being scanned
    private var finished = false
    private var started = false
    private var running = false
    private var processing = false

    // Shown over the black until the camera is live. ARKit takes a second or
    // two to bring the camera up, and a black screen with buttons looks like
    // nothing is happening.
    private let starting = UIView()
    private let hudBox = UIView()
    private let hudLabel = UILabel()
    private let flashView = UIView()
    private var shutter: UIButton!
    private var doneButton: UIButton!

    private let ciContext = CIContext()
    // Photos are written in order on this queue; Done waits behind them, so a
    // photo taken just before Done belongs to the room it was taken in.
    private let saveQueue = DispatchQueue(label: "aiqs.roomscan.photos", qos: .userInitiated)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        captureView = RoomCaptureView(frame: view.bounds)
        captureView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        captureView.delegate = self
        captureView.captureSession.delegate = self
        view.addSubview(captureView)

        flashView.backgroundColor = .white
        flashView.alpha = 0
        flashView.isUserInteractionEnabled = false
        flashView.frame = view.bounds
        flashView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(flashView)

        addStartingScreen()
        addHud()
        doneButton = addButton(title: "Done", action: #selector(doneTapped), alignRight: true)
        _ = addButton(title: "Cancel", action: #selector(cancelTapped), alignRight: false)
        addShutter()
    }

    // Start as the screen slides in, not after it has arrived: the camera is
    // then warming up during the animation instead of after it.
    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // A whole floor takes a while; don't let the screen lock half way.
        UIApplication.shared.isIdleTimerDisabled = true
        guard !started else { return }
        started = true
        startScanning()
        // Whatever the delegate reports, the feed is up well inside this.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in self?.hideStartingScreen() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func startScanning() {
        running = true
        processing = false
        setControlsEnabled(true)
        refreshShutter()
        showHud(floorMode ? "Room \(rooms.count + 1) — scan it, then tap Done" : "")
        captureView.captureSession.run(configuration: scanConfig)
    }

    // MARK: Layout

    private func addStartingScreen() {
        starting.backgroundColor = .black
        starting.frame = view.bounds
        starting.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(starting)

        let spinner = UIActivityIndicatorView(style: .large)
        spinner.color = .white
        spinner.startAnimating()
        spinner.translatesAutoresizingMaskIntoConstraints = false

        let title = UILabel()
        title.text = floorMode ? "Scanning the whole floor" : "Starting the scanner"
        title.textColor = .white
        title.font = .systemFont(ofSize: 20, weight: .semibold)
        title.textAlignment = .center
        title.translatesAutoresizingMaskIntoConstraints = false

        let tip = UILabel()
        tip.text = floorMode
            ? "Start in the first room. When it's done, tap Done and name it, then walk into the next room with the phone held up — keep it up through the doorway so the rooms line up on one plan."
            : "Hold the phone up and turn slowly. Keep the whole room in view — doors, windows and corners. Tap the camera button to take photos as you go."
        tip.textColor = UIColor.white.withAlphaComponent(0.75)
        tip.font = .systemFont(ofSize: 15)
        tip.textAlignment = .center
        tip.numberOfLines = 0
        tip.translatesAutoresizingMaskIntoConstraints = false

        starting.addSubview(spinner)
        starting.addSubview(title)
        starting.addSubview(tip)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: starting.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: starting.centerYAnchor, constant: -40),
            title.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 18),
            title.leadingAnchor.constraint(equalTo: starting.leadingAnchor, constant: 32),
            title.trailingAnchor.constraint(equalTo: starting.trailingAnchor, constant: -32),
            tip.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 8),
            tip.leadingAnchor.constraint(equalTo: starting.leadingAnchor, constant: 32),
            tip.trailingAnchor.constraint(equalTo: starting.trailingAnchor, constant: -32)
        ])
    }

    private func hideStartingScreen() {
        guard starting.superview != nil else { return }
        UIView.animate(withDuration: 0.35, animations: { self.starting.alpha = 0 }) { _ in
            self.starting.removeFromSuperview()
        }
    }

    // The running count at the top: "4 walls · 1 door · 2 windows · 11.8 m²".
    private func addHud() {
        hudBox.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        hudBox.layer.cornerRadius = 12
        hudBox.isUserInteractionEnabled = false
        hudBox.isHidden = true
        hudBox.translatesAutoresizingMaskIntoConstraints = false

        hudLabel.textColor = .white
        hudLabel.font = .monospacedDigitSystemFont(ofSize: 15, weight: .semibold)
        hudLabel.textAlignment = .center
        hudLabel.numberOfLines = 2
        hudLabel.adjustsFontSizeToFitWidth = true
        hudLabel.minimumScaleFactor = 0.8
        hudLabel.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(hudBox)
        hudBox.addSubview(hudLabel)
        NSLayoutConstraint.activate([
            hudBox.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            hudBox.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            hudBox.leadingAnchor.constraint(greaterThanOrEqualTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            hudBox.trailingAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            hudLabel.topAnchor.constraint(equalTo: hudBox.topAnchor, constant: 8),
            hudLabel.bottomAnchor.constraint(equalTo: hudBox.bottomAnchor, constant: -8),
            hudLabel.leadingAnchor.constraint(equalTo: hudBox.leadingAnchor, constant: 14),
            hudLabel.trailingAnchor.constraint(equalTo: hudBox.trailingAnchor, constant: -14)
        ])
    }

    private func showHud(_ text: String) {
        hudLabel.text = text
        hudBox.isHidden = text.isEmpty
    }

    private func addButton(title: String, action: Selector, alignRight: Bool) -> UIButton {
        // UIButton.Configuration rather than the old per-property setters,
        // which iOS 15 deprecated and now ignores on a configured button.
        var config = UIButton.Configuration.plain()
        var styled = AttributedString(title)
        styled.font = .systemFont(ofSize: 17, weight: .semibold)
        config.attributedTitle = styled
        config.baseForegroundColor = .white
        // Readable against a camera feed of anything, including a white wall.
        config.background.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        config.background.cornerRadius = 10
        config.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 18, bottom: 10, trailing: 18)

        let button = UIButton(configuration: config)
        button.addTarget(self, action: action, for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(button)

        NSLayoutConstraint.activate([
            button.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            alignRight
                ? button.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20)
                : button.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20)
        ])
        return button
    }

    // A white pill between Cancel and Done; the number of photos taken in
    // this room appears beside the camera.
    private func addShutter() {
        var config = UIButton.Configuration.filled()
        config.image = UIImage(systemName: "camera.fill")
        config.imagePadding = 6
        config.baseBackgroundColor = .white
        config.baseForegroundColor = .black
        config.cornerStyle = .capsule
        config.contentInsets = NSDirectionalEdgeInsets(top: 16, leading: 20, bottom: 16, trailing: 20)

        let button = UIButton(configuration: config)
        button.accessibilityLabel = "Take a photo"
        button.addTarget(self, action: #selector(shutterTapped), for: .touchUpInside)
        button.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(button)
        NSLayoutConstraint.activate([
            button.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            button.centerYAnchor.constraint(equalTo: doneButton.centerYAnchor)
        ])
        shutter = button
    }

    private func refreshShutter() {
        guard var config = shutter.configuration else { return }
        if photos.isEmpty {
            config.attributedTitle = nil
        } else {
            var styled = AttributedString("\(photos.count)")
            styled.font = .monospacedDigitSystemFont(ofSize: 17, weight: .semibold)
            config.attributedTitle = styled
        }
        shutter.configuration = config
        shutter.accessibilityValue = photos.isEmpty ? nil : "\(photos.count) taken"
    }

    private func setControlsEnabled(_ on: Bool) {
        shutter.isEnabled = on
        doneButton.isEnabled = on
        shutter.alpha = on ? 1 : 0.5
        doneButton.alpha = on ? 1 : 0.5
    }

    // MARK: Photos

    @objc private func shutterTapped() {
        guard running, !processing, !finished else { return }
        guard photos.count < ScanPhotos.maxPerRoom else {
            showHud("That's the most photos for one room (\(ScanPhotos.maxPerRoom))")
            return
        }
        guard let frame = captureView.captureSession.arSession.currentFrame else { return }
        // The camera image comes off the sensor landscape; turn it the way the
        // phone is held so it isn't sideways in the job.
        let image = CIImage(cvPixelBuffer: frame.capturedImage).oriented(imageOrientation())

        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        flashView.alpha = 0.6
        UIView.animate(withDuration: 0.3) { self.flashView.alpha = 0 }

        let context = ciContext
        saveQueue.async { [weak self] in
            let path = ScanPhotos.save(image, context: context)
            DispatchQueue.main.async {
                guard let path = path else { return }
                guard let self = self, !self.finished else {
                    ScanPhotos.remove([path])
                    return
                }
                self.photos.append(path)
                self.refreshShutter()
            }
        }
    }

    private func imageOrientation() -> CGImagePropertyOrientation {
        switch view.window?.windowScene?.interfaceOrientation ?? .portrait {
        case .landscapeRight: return .up
        case .landscapeLeft: return .down
        case .portraitUpsideDown: return .left
        default: return .right
        }
    }

    // MARK: Buttons

    @objc private func doneTapped() {
        guard running, !processing, !finished else { return }
        processing = true
        setControlsEnabled(false)
        showHud(floorMode ? "Working out room \(rooms.count + 1)…" : "Working out the room…")
        // Behind any photo still being written.
        saveQueue.async {
            DispatchQueue.main.async { [weak self] in self?.stopForProcessing() }
        }
    }

    // Stopping the session is what makes RoomPlan process the scan; the
    // finished room arrives in captureView(didPresent:error:) below. On a
    // whole floor the AR session is left running, so the next room is
    // measured in the same coordinates as this one.
    private func stopForProcessing() {
        guard !finished else { return }
        running = false
        if #available(iOS 17.0, *), floorMode {
            captureView.captureSession.stop(pauseARSession: false)
        } else {
            captureView.captureSession.stop()
        }
    }

    @objc private func cancelTapped() {
        guard !finished else { return }
        if floorMode && !rooms.isEmpty {
            let what = rooms.count == 1 ? "the room" : "the \(rooms.count) rooms"
            let alert = UIAlertController(title: "Stop scanning?", message: "Keep \(what) you've already scanned?", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Keep them", style: .default) { [weak self] _ in self?.finish(nil) })
            alert.addAction(UIAlertAction(title: "Throw them away", style: .destructive) { [weak self] _ in self?.throwAway() })
            alert.addAction(UIAlertAction(title: "Carry on scanning", style: .cancel))
            present(alert, animated: true)
            return
        }
        throwAway()
    }

    private func throwAway() {
        var all = photos
        for r in rooms { all.append(contentsOf: r.photos) }
        ScanPhotos.remove(all)
        photos = []
        rooms = []
        finish(nil)
    }

    private func finish(_ error: Error?) {
        guard !finished else { return }
        finished = true
        // Photos of a room that was never finished go with it.
        if !photos.isEmpty {
            ScanPhotos.remove(photos)
            photos = []
        }
        if running {
            running = false
            captureView.captureSession.stop()
        }
        captureView.captureSession.arSession.pause()
        onFinish?(rooms, rooms.isEmpty ? error : nil)
    }

    // MARK: After each room (whole floor)

    private func askAboutRoom(_ room: CapturedRoom) {
        let type = RoomScanPlugin.sectionLabel(room)
        let number = rooms.count + 1
        let suggested = RoomScanPlugin.roomNames[type] ?? "Room \(number)"
        let alert = UIAlertController(
            title: "Room \(number) scanned",
            message: "Give it a name. To carry on, walk into the next room with the phone held up — keep it up through the doorway so the rooms line up.",
            preferredStyle: .alert)
        alert.addTextField { field in
            field.text = suggested
            field.placeholder = "Room name"
            field.autocapitalizationType = .sentences
            field.clearButtonMode = .whileEditing
        }
        let keep: (UIAlertController?, Bool) -> Void = { [weak self] alert, next in
            guard let self = self, !self.finished else { return }
            let typed = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            self.rooms.append(Room(room: room, name: typed.isEmpty ? suggested : typed, type: type, photos: self.photos))
            self.photos = []
            if next { self.startScanning() } else { self.finish(nil) }
        }
        alert.addAction(UIAlertAction(title: "Scan the next room", style: .default) { [weak alert] _ in keep(alert, true) })
        alert.addAction(UIAlertAction(title: "Finish", style: .default) { [weak alert] _ in keep(alert, false) })
        // Its photos stay with it for the second go.
        alert.addAction(UIAlertAction(title: "Scan this room again", style: .destructive) { [weak self] _ in self?.startScanning() })
        present(alert, animated: true)
    }

    private func scanFailed(_ error: Error) {
        guard !finished else { return }
        processing = false
        let alert = UIAlertController(
            title: "That scan didn't work",
            message: error.localizedDescription + "\n\nTry again, moving a little slower with more of the room in view.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Scan again", style: .default) { [weak self] _ in self?.startScanning() })
        let close = rooms.isEmpty ? "Close" : (rooms.count == 1 ? "Finish with 1 room" : "Finish with \(rooms.count) rooms")
        alert.addAction(UIAlertAction(title: close, style: .cancel) { [weak self] _ in self?.finish(error) })
        present(alert, animated: true)
    }

    // MARK: RoomCaptureSessionDelegate

    // The camera is live once the session has started; the first room update
    // is the belt to that brace.
    func captureSession(_ session: RoomCaptureSession, didStartWith configuration: RoomCaptureSession.Configuration) {
        DispatchQueue.main.async { self.hideStartingScreen() }
    }

    func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom) {
        let summary = RoomScanPlugin.liveSummary(room)
        DispatchQueue.main.async {
            self.hideStartingScreen()
            guard self.running, !self.processing else { return }
            self.showHud(self.floorMode ? "Room \(self.rooms.count + 1) · " + summary : summary)
        }
    }

    // MARK: RoomCaptureViewDelegate

    // Let RoomPlan turn the raw scan into a tidy parametric room. If it
    // can't, say so rather than leave the screen waiting for a room that
    // will never come.
    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        if let error = error {
            DispatchQueue.main.async { self.scanFailed(error) }
            return false
        }
        return true
    }

    func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
        DispatchQueue.main.async {
            guard !self.finished else { return }
            if let error = error {
                self.scanFailed(error)
                return
            }
            self.processing = false
            if self.floorMode {
                self.showHud("")
                self.askAboutRoom(processedResult)
            } else {
                let type = RoomScanPlugin.sectionLabel(processedResult)
                self.rooms = [Room(room: processedResult, name: "", type: type, photos: self.photos)]
                self.photos = []
                self.finish(nil)
            }
        }
    }
}
