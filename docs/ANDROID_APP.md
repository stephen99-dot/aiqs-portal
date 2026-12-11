# AI QS on Android — from zero to Google Play

The Android app is the same thing as the iPhone app: the portal's React
screens inside a native shell (Capacitor 8), talking to the live portal over
HTTPS. Read `docs/IOS_APP.md` §1 for how that fits together — everything
there applies here unless this page says otherwise.

What is already in the repository:

* `android/` — the Android Studio project (app ID `uk.co.theaiqs.portal`,
  version 1.2.0, Android 7.0+).
* Icons and launch screens, generated from the same artwork as iOS.
* Push notifications (Firebase Cloud Messaging), the back button, links that
  open in the app, safe areas under the status and navigation bars, and
  screen updates without a new build.
* Buying BOQ packs and the MAX packages through **Google Play Billing**
  (§7), the microphone for talking to MAX, and the camera for job photos.
* A cloud build: GitHub → **Actions → Android app → Run workflow** builds
  the Play Store file without Android Studio (§4).

Built so far: 1.0.1 (version code 3) and 1.1 (version code 4), both by the
cloud build. 1.2.0 is the first with Google Play Billing.

---

## 1. What you need

| | Notes |
|---|---|
| Android Studio | Free, developer.android.com/studio. Runs on the Mac you already use for iOS. First launch downloads the Android SDK (several GB). |
| A device to test on | The **emulator** inside Android Studio is enough to build, test and publish. A real phone is worth borrowing for a final check — push, camera uploads, feel. |
| Google Play developer account | play.google.com/console, one-time $25. **Individual accounts** must run a closed test with at least 12 testers for 14 days before going public. **Organisation accounts** skip that but need a D-U-N-S number. |
| Firebase project | Free, console.firebase.google.com. Required: Android push goes through Google, and the app will not build without its config file (§3). |

---

## 2. First run

```bash
git pull
npm ci
```

Do §3 (the Firebase file) first — the build refuses to start without it —
then:

```bash
npm run android
```

`npm run android` builds the React app, copies it into the Android project
and opens Android Studio. The first open takes several minutes while Gradle
downloads its dependencies (bottom status bar).

To run it: **Device Manager** (phone icon, right edge) → **+** → *Create
Virtual Device* → pick a Pixel → pick a system image **with Google Play**
(needed for push) → Finish. Then press the green **Run** arrow at the top.

On a real phone: Settings → About phone → tap *Build number* seven times →
back → Developer options → **USB debugging** on → plug in → allow → choose
the phone in the device dropdown → Run.

---

## 3. Push notifications (Firebase) — required before the first build

1. **console.firebase.google.com → Add project.** Name it "AI QS". Google
   Analytics is not needed.
2. In the project: **Add app → Android.** Package name
   `uk.co.theaiqs.portal` exactly. Register.
3. **Download `google-services.json`** and put it in `android/app/`
   (next to `build.gradle`). It identifies the Firebase project; it is not a
   secret and can be committed so the next build has it.
4. **Server key:** Firebase console → ⚙ Project settings → **Service
   accounts** → **Generate new private key**. A `.json` file downloads. This
   one **is** secret — do not commit it or paste it into chat.
5. **Render → aiqs-portal → Environment:** add `FCM_SERVICE_ACCOUNT` and
   paste the whole contents of that file as the value. Save; let it redeploy.

Checking it works is the same as iOS: sign in to the app as an admin, allow
notifications, open the menu, **Send test notification**. The message says
what happened — sent, or exactly what is missing. The emulator needs a
"Google Play" system image and a signed-in Google account to receive pushes.

Customers get "Your job is ready" on Android from the same code path as on
iPhone; nothing else to switch on.

---

## 4. Publishing to Google Play

### Build the release file in the cloud (the usual way)

GitHub → the `aiqs-portal` repository → **Actions** → **Android app** →
**Run workflow** (on `main`):

* **Version users see:** `1.2.0` (the default).
* **Version code:** leave blank. It takes the run number, which is always
  higher than the last upload.

About ten minutes later the run page has two downloads under **Artifacts**:
`aiqs-android-playstore-…` (the signed `.aab` for Play Console, inside a zip)
and `aiqs-android-test-…` (an `.apk` you can install straight onto a phone).
A second job opens the test build on a virtual phone and saves screenshots.

The Play Store file needs the four signing secrets in the repository
(Settings → Secrets and variables → Actions): `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
They are already set — 1.0.1 and 1.1 were built this way.

### Or build it in Android Studio

Android Studio → **Build → Generate Signed App Bundle / APK** → *Android App
Bundle* → Next.

* First time: **Create new…** keystore. Save the file somewhere backed up
  **outside the repository**, set passwords, alias `upload`. **Do not lose
  this file or its passwords** — it is how Google knows later uploads are
  yours. (If it is lost, Google can reset it, but it takes days.)
* Choose **release** → Create. The `.aab` lands in
  `android/app/release/`.

### Play Console

1. **Create app:** name "AI QS", default language English (UK), App, Free.
2. Work through the **Set up your app** checklist. The answers mirror the
   App Store ones:
   * *Privacy policy:* the same URL as iOS.
   * *App access:* "All or some functionality is restricted" → give the
     review demo account (as for Apple).
   * *Data safety:* collects email, name, phone, photos/files, user ID,
     **device ID** (the push token); all for app functionality, linked to
     the user, not shared, encrypted in transit; users can request deletion
     (in-app **Delete account**, and give the web URL for it).
   * *Content rating:* questionnaire, all "No". *Target audience:* 18+.
   * *Ads:* No.
3. **Store listing:** reuse `docs/APP_STORE_LISTING.md`. Google also wants a
   512×512 icon (`public/icons/icon-512.png`), a 1024×500 feature graphic,
   and at least two phone screenshots (take them in the emulator: the camera
   icon in its side toolbar).
4. **Testing → Internal testing → Create release** → upload the `.aab` →
   add yourself as a tester → open the opt-in link on the phone and install
   from Play. Test here first.
5. Individual account: **Closed testing** with 12+ testers for 14 days, then
   **Apply for production**. Organisation account: go straight to
   **Production → Create release**.

Google's first review usually takes a few days.

### Every later release

Run the cloud build again with the new version name (the version code goes
up by itself), or in Android Studio set `ANDROID_VERSION_NAME` /
`ANDROID_VERSION_CODE` (read by `android/app/build.gradle`) and generate the
signed bundle with the **same keystore**. Then Play Console → **Production**
(or a testing track) → **Create new release** → upload the `.aab` → **Next**
→ **Save and publish**.

Most changes never need this: they reach the app through screen updates
(§6). A new build is only needed when `android/` or a native plugin changes.

---

## 5. Links that open in the app

Portal links (magic sign-in, project pages) open in the app once Android can
verify the app belongs to the site.

1. Play Console → your app → **Setup → App signing** → copy the **SHA-256
   certificate fingerprint** under *App signing key certificate*.
2. Render → Environment: `ANDROID_CERT_SHA256` = that fingerprint. To make
   builds run straight from Android Studio work too, add the *Upload key*
   fingerprint after a comma.
3. Check:

```bash
curl -s https://aiqs-portal.onrender.com/.well-known/assetlinks.json
```

Until this is set, links simply open in the browser — nothing breaks.

---

## 6. Screen updates without a new build

Same mechanism as iOS (`docs/IOS_APP.md` §10), with its own switch because
the two stores number builds separately:

| Variable | Value |
|---|---|
| `APP_LIVE_UPDATE_BUILDS_ANDROID` | the Android **version codes** that may take updates, e.g. `3,4` |

Add a version code only after Google has approved that release. Without this
variable the Android app keeps the screens it was built with — so 1.0.1 and
1.1 (codes `3,4`) show screens from November until it is set.

A build without Google Play Billing (1.0.1, 1.1) that takes the new screens
is safe: where 1.2.0 shows prices it shows a plain "BOQ credits — your
balance updates automatically" note, with no prices or links, as before.

---

## 7. Selling BOQ packs and MAX in the app (Google Play Billing)

Google Play has the same rule as Apple: digital things bought inside the app
go through Google's billing, never Stripe. From 1.2.0 the Android app sells
the same four BOQ packs and four MAX packages as the iPhone app, through
Google Play, with the same product IDs. The server checks every purchase
with Google before it adds credits or switches a plan on
(`server/googlePlay.js`).

Google's fee is 15% on subscriptions, and 15% on the first $1M a year of
other sales (30% above that).

Do these once, in order. Until the products exist and the server can reach
Google (steps 1–4), the app shows the plain "BOQ credits" note instead of
prices, so nothing breaks while you set it up.

### 1. Payments profile

Play Console → **Setup → Payments profile**: link (or create) a payments
profile with your bank and tax details. Google will not let you create paid
products without it.

### 2. The four BOQ packs

Play Console → your app → **Monetize with Play → Products → One-time
products** → **Create one-time product**. Make four:

| Product ID (type exactly) | Name | Price |
|---|---|---|
| `uk.co.theaiqs.portal.boq1` | 1 BOQ credit | £149.99 |
| `uk.co.theaiqs.portal.boq5` | 5 BOQ credits | £349.99 |
| `uk.co.theaiqs.portal.boq10` | 10 BOQ credits | £579.99 |
| `uk.co.theaiqs.portal.boq20` | 20 BOQ credits | £979.99 |

For each: a description such as *"Five BOQs priced from your drawings"*, then
**Add purchase option** → type **Buy** → set the price in GBP (Google fills in
other countries) → **Save** → **Activate**. Product IDs can never be reused,
so copy them from the table. The app consumes each pack once it is credited,
so the same pack can be bought again.

### 3. The MAX packages

**Monetize with Play → Products → Subscriptions → Create subscription.**
Make four. Each has exactly **one base plan**, and the base plan ID matters:

| Product ID (type exactly) | Name | Base plan ID | Billing period | Price |
|---|---|---|---|---|
| `uk.co.theaiqs.portal.max.monthly` | AI QS MAX | `monthly` | 1 month, auto-renewing | £59.99 |
| `uk.co.theaiqs.portal.max.yearly` | AI QS MAX (yearly) | `yearly` | 1 year, auto-renewing | £599.99 |
| `uk.co.theaiqs.portal.maxvis.monthly` | AI QS MAX + Visualiser | `monthly` | 1 month, auto-renewing | £79.99 |
| `uk.co.theaiqs.portal.maxvis.yearly` | MAX + Visualiser (yearly) | `yearly` | 1 year, auto-renewing | £799.99 |

For each: **Add base plan** → the ID above → *Auto-renewing* → the billing
period → set the price → **Activate**.

**Free trial** (optional, matches the iPhone app): on each **monthly**
subscription's base plan → **Add offer** → offer ID `free-trial` →
eligibility *New customer acquisition* → phase **Free trial, 7 days** →
**Activate**. The app finds the trial by itself and says "Start your 7-day
free trial"; a Google account that has already had it is offered the plain
price.

Switching package in the app (MAX → MAX + Visualiser, monthly → yearly)
replaces the old Google subscription, and Google credits the unused time, so
nobody pays twice.

### 4. Let the server talk to Google

The server needs a Google service account allowed to read and acknowledge
orders. The Firebase one you made for push (§3) works, so there is usually
no new key:

1. **console.cloud.google.com** → pick the Firebase project → **APIs &
   Services → Library** → search **Google Play Android Developer API** →
   **Enable**.
2. Still there: **IAM & Admin → Service accounts** → copy the email of the
   one ending `@<project>.iam.gserviceaccount.com` that Firebase made
   (`firebase-adminsdk-…`).
3. Play Console → **Users and permissions** (left menu, account level) →
   **Invite new users** → paste that email → **App permissions** → add AI QS
   → tick **View financial data, orders and cancellation survey responses**
   and **Manage orders and subscriptions** → **Invite user** → **Send
   invite**. It can take up to a day before Google honours it.
4. Render → Environment: nothing to add if `FCM_SERVICE_ACCOUNT` is already
   set — the server uses it for Google Play too. (To use a different service
   account, paste its key file into `GOOGLE_PLAY_SERVICE_ACCOUNT` instead.
   Never commit a key file or paste it into chat.)

### 5. Tell Google where to send renewals, cancellations and refunds

Real-time developer notifications. Without them a renewal is still picked
up the next time the app opens, but cancellations, refunds and failed
payments only arrive this way.

1. **console.cloud.google.com** → the same project → **Pub/Sub → Topics →
   Create topic** → ID `play-billing` → Create.
2. On the topic → **Permissions** (right panel; *Show info panel* if hidden)
   → **Add principal** →
   `google-play-developer-notifications@system.gserviceaccount.com` → role
   **Pub/Sub Publisher** → Save.
3. On the topic → **Create subscription** → ID `play-billing-portal` →
   delivery type **Push** → endpoint
   `https://aiqs-portal.onrender.com/api/google/notifications?token=` followed
   by a long random string you make up (a password generator is fine) →
   Create.
4. Render → Environment: `GOOGLE_PLAY_RTDN_TOKEN` = that same random string.
5. Play Console → your app → **Monetize with Play → Monetization setup** →
   **Real-time developer notifications** → topic name
   `projects/<project-id>/topics/play-billing` → **Send test notification**
   → **Save changes**.

### 6. Test it

1. Play Console → **Settings → License testing** (account level) → add your
   Google account. Purchases from it use test cards and are never charged;
   monthly subscriptions renew every five minutes.
2. Install 1.2.0 from the **Internal testing** track on a phone signed in
   with that account. Open the dashboard: the four packs should show pound
   prices. **Upgrade** shows MAX with the free trial.
3. No prices? Tap the small print under the packs **five times**: the
   *Google Play check* lists exactly what is missing (product not active,
   service account not invited yet, wrong ID…).

Tester purchases add real credits and plans to that account, so a reviewer
or tester can use what they bought. To refuse them once you are live, set
`GOOGLE_PLAY_ALLOW_TEST=0` on Render. `GOOGLE_PLAY_ENABLED=0` hides every
Google Play buy button at once if anything goes wrong.

Purchases, renewals, cancellations and refunds appear in the admin bell and
activity like App Store ones, marked *Google Play*. Leave
`REACT_APP_NATIVE_PURCHASES` unset on Render: it would put Stripe links in
the app, which Google does not allow.

---

## 8. Things that differ from iOS

* **Buying credits and MAX.** Through Google Play (§7), never Stripe; the
  app hides the Stripe buttons (`src/utils/purchases.js`). A MAX package
  bought on the website (Stripe) or on an iPhone keeps being billed there,
  and the Android app shows it without offering another.
* **Talking to MAX.** Android's web view has no built-in speech
  recognition, so the app records what you say and the portal turns it into
  text (`POST /api/transcribe`). The first time, Android asks for the
  microphone.
* **LiDAR.** iPhone Pro only; Android measures rooms by hand and from
  photos.
* **Back button.** Goes back a page; on the first page it sends the app to
  the background.
* **Notification channel.** "Job updates" — users can mute or tune it in
  Android's settings for the app.
* **Icons.** Generated by `npm run android:assets` from
  `resources/icon-only.png`. If the iOS icon was changed on the Mac and not
  committed, run that script there so Android matches.
* **Google sign-in** is hidden in the app, as on iOS.

---

## 9. Where things live

| File | Purpose |
|---|---|
| `.github/workflows/android.yml` | The cloud build (§4) |
| `android/app/build.gradle` | App ID, `versionCode` / `versionName` (from `ANDROID_VERSION_CODE` / `ANDROID_VERSION_NAME`), the Firebase file check |
| `android/app/src/main/AndroidManifest.xml` | Permissions, app-link filter, notification icon and channel |
| `android/app/google-services.json` | Firebase config — you add this (§3) |
| `android/app/src/main/res/` | Icons, launch screens, notification icon (generated — do not hand-edit the PNGs) |
| `android/variables.gradle` | Minimum / target Android versions |
| `android/app/src/main/assets/public/` | The web build — gitignored, created by `cap sync` |
| `server/pushNotifications.js` | Sending to Apple and Google |
| `server/appLinks.js` | `assetlinks.json` for app links |
| `server/appBundle.js` | Screen updates, per platform |
| `server/googlePlay.js`, `server/googleRoutes.js` | Google Play purchases: checking, crediting, plans, notifications (`/api/google/…`) |
| `src/native/iap.js` | The app's buying code, App Store and Google Play |

---

## 10. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Build fails: "google-services.json is missing" | §3, step 3 |
| "SDK location not found" | Open the project through Android Studio once; it writes `android/local.properties` |
| Gradle sync fails on first open | Let Android Studio install what it offers (SDK platform 36, build tools), then **File → Sync Project with Gradle Files** |
| White screen on launch | Run `npm run android:sync` — the web build was not copied in |
| Test notification says "Android push not configured" | `FCM_SERVICE_ACCOUNT` is missing or not the service-account file (§3, steps 4–5) |
| Test notification "Sent" but nothing arrives on the emulator | Use a system image with Google Play and sign in to a Google account on it |
| Content hidden under the status bar | Tell Claude — safe-area handling on that Android version needs a look |
| No prices in the app, only the plain "BOQ credits" note | Tap that note or the small print under the packs five times for the *Google Play check*. Usually: the app is 1.1 or older (no billing — install 1.2.0), products not **Active**, or the phone's Google account is not a tester yet |
| Purchase goes through but the app says Google Play would not let the server check it / nothing added | The service account is not invited yet, lacks the two order permissions, or the API is not enabled (§7 step 4). The purchase is kept: it is added the next time the app opens once access works, and Google only refunds it if that takes more than three days |
| Microphone button does nothing on Android | Android settings → Apps → AI QS → Permissions → Microphone → Allow |
