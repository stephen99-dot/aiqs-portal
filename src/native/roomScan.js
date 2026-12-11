// Scanning a room with the phone's LiDAR sensor (iPhone 12 Pro and later,
// iPad Pro). The native half is ios/App/App/RoomScanPlugin.swift, a Capacitor
// plugin around Apple's RoomPlan: the builder walks the room, the wireframe
// draws itself over the camera feed, and the plugin hands back walls, doors,
// windows and furniture measured in metres — the RoomPlan shape the server
// already reads at POST /api/surveys/rooms/:id/roomplan.
//
// Builds of the app from 1.3 on also:
//   • take photos during the scan (the shutter on the scanner), saved on the
//     phone and handed back as file paths to upload with the room
//   • scan a whole floor in one go (iOS 17): room after room in one session,
//     so they land in the right place on one plan
// A newer web bundle reaches phones still on an older build, so each of those
// is checked for (pluginHasMethod / what isAvailable says) before it is used.
//
// On the web, on Android, and on a phone without the sensor, `available` is
// false with a reason the page can show, and photos stay the way in.
import { registerPlugin, Capacitor } from '@capacitor/core';
import { isNative, hasPlugin, pluginHasMethod } from './platform';

const RoomScan = registerPlugin('RoomScan');

export async function lidarStatus() {
  if (!isNative()) return { available: false, floor: false, reason: 'LiDAR scanning works in the AI QS app on an iPhone Pro or iPad Pro. Here, add photos or import a RoomPlan scan file.' };
  if (!hasPlugin('RoomScan')) return { available: false, floor: false, reason: 'This build of the app has no LiDAR scanner yet — add photos, or import a scan exported from Polycam or magicplan.' };
  try {
    const res = await RoomScan.isAvailable();
    if (!res || !res.available) return { available: false, floor: false, reason: 'This device has no LiDAR sensor — LiDAR needs an iPhone 12 Pro or later, or an iPad Pro.' };
    return { available: true, floor: !!res.floor && pluginHasMethod('RoomScan', 'scanFloor'), photos: !!res.photos, reason: '' };
  } catch (e) {
    return { available: false, floor: false, reason: 'Scanner error: ' + (e && e.message ? e.message : String(e)) };
  }
}

// One room. Resolves to { capture, photos } (photos: file paths of pictures
// taken during the scan, none on older builds), or null if the builder
// backed out.
export async function scanRoom() {
  const res = await RoomScan.scan();
  if (!res || res.cancelled || !res.room) return null;
  return { capture: res.room, photos: Array.isArray(res.photos) ? res.photos : [] };
}

// A whole floor, room after room (iOS 17 builds; lidarStatus().floor). Resolves
// to [{ name, type, capture, photos }] in the order they were scanned, or null
// if the builder backed out before finishing a room.
export async function scanFloor() {
  const res = await RoomScan.scanFloor();
  if (!res || res.cancelled || !Array.isArray(res.rooms) || !res.rooms.length) return null;
  return res.rooms.filter((r) => r && r.room).map((r) => ({ name: r.name || '', type: r.type || '', capture: r.room, photos: Array.isArray(r.photos) ? r.photos : [] }));
}

// Where the scanner keeps its photos now. iOS can move the app's folder when
// the app is updated, so a path saved before an update may point at the old
// place: the photo itself is still there, under the same name.
let photoDir = null;
async function currentPhotoDir() {
  if (photoDir !== null) return photoDir;
  try { const res = await RoomScan.isAvailable(); photoDir = (res && res.photoDir) || ''; } catch (e) { photoDir = ''; }
  return photoDir;
}
async function readPhoto(path) {
  try { const res = await fetch(Capacitor.convertFileSrc(path)); return res.ok ? res : null; } catch (e) { return null; }
}

// A photo the scanner saved on the phone, as a File to upload.
export async function photoFile(path, i) {
  let res = await readPhoto(path);
  if (!res) {
    const dir = await currentPhotoDir();
    const name = String(path || '').split('/').pop();
    if (dir && name && !String(path).startsWith(dir)) res = await readPhoto(dir.replace(/\/$/, '') + '/' + name);
  }
  if (!res) throw Object.assign(new Error('That scan photo is no longer on the phone.'), { gone: true });
  const blob = await res.blob();
  return new File([blob], 'scan-photo-' + (i + 1) + '.jpg', { type: blob.type || 'image/jpeg' });
}

// Delete scan photos from the phone once they are uploaded (or given up on).
export async function discardFiles(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length || !pluginHasMethod('RoomScan', 'discard')) return;
  try { await RoomScan.discard({ paths: list }); } catch (e) { /* the app tidies its folder on the next scan anyway */ }
}
