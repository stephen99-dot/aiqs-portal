# In-app purchases on iPhone

Inside the iOS app, BOQ credit packs and the two MAX packages are sold
through Apple (StoreKit 2). The website keeps selling through Stripe, exactly
as before. App Store rule 3.1.1 does not allow the app to send anyone to
Stripe for something used in the app, so in the app it is Apple or nothing.

This page has two halves: **what you do in App Store Connect** (once, about
an hour), and **how it works** (for whoever changes it later).

The Android app sells the same products, with the same IDs, through Google
Play Billing: `server/googlePlay.js` is the twin of `server/appleIap.js`, and
`src/native/iap.js` serves both. Play Console setup is in
`docs/ANDROID_APP.md` §7.

---

## Part 1: App Store Connect, step by step

Do these in order. Nothing can be bought, even by a tester, until step 1 is
done.

### 1. Paid Apps Agreement, bank and tax

App Store Connect → **Business** (it was "Agreements, Tax, and Banking").

1. Accept the **Paid Apps Agreement** (the Account Holder must do this).
2. Add the bank account Apple pays into.
3. Fill in the tax forms (a UK company completes the US W-8BEN-E; Apple's
   form walks you through it).

The agreement shows **Active** when all three are done. Until it does,
StoreKit returns no products and the app quietly shows the old "credits are
managed in your account" notice instead of the buy buttons.

### 2. Apple's commission: join the Small Business Program

Apple keeps **30%** of each sale, or **15%** if you are in the App Store
Small Business Program (under US$1 million a year in App Store sales).
Apply at developer.apple.com → App Store → Small Business Program. It takes
effect from the next fiscal month after approval, so apply now.

UK App Store prices include VAT, which Apple pays over for you. A £59.99
subscription is £49.99 before VAT; at 15% you receive about £42.49.

### 3. The four BOQ packs (In-App Purchases page)

The page in your screenshot: **Monetization → In-App Purchases → Create** (+).
Make four, all **Consumable**:

| Reference name | Product ID (type exactly) | Display name | Suggested price |
|---|---|---|---|
| BOQ pack 1 | `uk.co.theaiqs.portal.boq1` | 1 BOQ credit | £149.99 |
| BOQ pack 5 | `uk.co.theaiqs.portal.boq5` | 5 BOQ credits | £349.99 |
| BOQ pack 10 | `uk.co.theaiqs.portal.boq10` | 10 BOQ credits | £579.99 |
| BOQ pack 20 | `uk.co.theaiqs.portal.boq20` | 20 BOQ credits | £979.99 |

**A product ID can never be used again, even after you delete it.** A typo
means a new ID and a code change, so copy them from this table.

For each one:

1. **Availability:** all countries, or just the United Kingdom.
2. **Price Schedule → Add Pricing:** base country United Kingdom, then pick
   the price point nearest the website price. Apple fills in every other
   country; leave those as they are.
3. **App Store Localization → English (U.K.):** the display name above, and a
   description such as *"Five BOQs priced from your drawings"*. Apple
   allows 30 characters for the name and 45 for the description.
4. **Review Information:** a screenshot of the purchase screen (the "Need more
   BOQs?" sheet in the app; a simulator screenshot is fine), and a note:
   *"One credit is spent each time the customer submits drawings in the app
   for a bill of quantities. The BOQ is delivered back in the app."*

### 4. The MAX packages (Subscriptions page)

**Monetization → Subscriptions.**

1. **Create a subscription group** called `AI QS MAX`. Under the group's
   **App Store Localization**, set the display name to *AI QS MAX*.
2. In that group, create four subscriptions:

| Reference name | Product ID (type exactly) | Duration | Display name | Suggested price |
|---|---|---|---|---|
| MAX monthly | `uk.co.theaiqs.portal.max.monthly` | 1 month | AI QS MAX | £59.99 |
| MAX yearly | `uk.co.theaiqs.portal.max.yearly` | 1 year | AI QS MAX (yearly) | £599.99 |
| MAX + Visualiser monthly | `uk.co.theaiqs.portal.maxvis.monthly` | 1 month | AI QS MAX + Visualiser | £79.99 |
| MAX + Visualiser yearly | `uk.co.theaiqs.portal.maxvis.yearly` | 1 year | MAX + Visualiser (yearly) | £799.99 |

   Keep each yearly price at about ten times its monthly one: the Plans page
   says "2 months free" next to Yearly.

3. **Levels:** on the group page, drag both **MAX + Visualiser** subscriptions
   to the top (level 1) and both **MAX** ones below them (level 2). Moving up
   a level is then an upgrade that starts at once; moving down takes effect
   at the next renewal. Apple handles the refund or charge for the
   difference.
4. For each subscription: price (as above), English (U.K.) localization
   (display name, up to 30 characters, and a description of up to 45, such
   as *"Price small jobs from your own rates"*), and a review screenshot of the
   Plans page in the app.
5. **Free trial:** on each subscription, **Subscription Prices → + → Create
   Introductory Offer**: all countries, starting today, no end date, type
   **Free**, duration **1 week**. The app reads the trial from Apple and says
   "7 days free" by itself. (The Stripe trial on the website is set
   separately, by `MAX_TRIAL_DAYS`.)

### 5. Tell Apple where to send renewals and refunds

**General → App Information → App Store Server Notifications.**

* **Production Server URL:** `https://aiqs-portal.onrender.com/api/apple/notifications`
* **Sandbox Server URL:** the same URL
* **Version:** Version 2

Apple then tells the portal about every renewal, cancellation, failed
payment, refund and expiry. Each one is checked against Apple's signature
before anything changes. To check the link works, use **Request a Test
Notification** on the same page; the Render log shows
`test notification received`.

No shared secret or API key is needed.

### 6. Terms of Use and Privacy Policy

Apple rejects subscription apps without both:

* **Privacy Policy URL** (App Privacy page): `https://theaiqs.co.uk/privacy.html`
* **Terms of Use (EULA):** add these lines to the end of the App Store
  description, in **every localization** (1.2.0 was rejected under 3.1.2
  without them):
  `Terms of Use (EULA): https://www.apple.com/legal/internet-services/itunes/dev/stdeula/`
  `Terms & Conditions: https://theaiqs.co.uk/terms.html`
  `Privacy Policy: https://theaiqs.co.uk/privacy.html`

The app already links to both under every buy button.

### 7. A sandbox tester

**Users and Access → Sandbox → Test Accounts → +.** Use an email address
that has never been an Apple ID. On your iPhone, sign in to it under
**Settings → Developer → Sandbox Apple Account** (Developer appears once
Xcode has installed a build on the phone).

TestFlight builds also buy in the sandbox, with your normal Apple ID. Nothing
is charged in the sandbox, and subscriptions renew every few minutes rather
than every month, so a whole subscription's life can be watched in an hour.
Sandbox purchases are marked **[sandbox]** in the admin notifications.

What a TestFlight purchase looks like, and why it differs from the App Store:

* **Prices in US dollars.** StoreKit often quotes test builds in USD whatever
  the phone's country (a known TestFlight quirk). Apple's payment sheet and
  the App Store version use the buyer's own currency. The App Store check
  below shows the country and currency Apple answered with.
* **Password, not Face ID.** The sandbox asks for the Apple ID password.
  The App Store version uses Face ID (double-click the side button).
* **"Nothing happened" after the password.** Signing in can break into the
  purchase, and StoreKit then reports it as cancelled. The app now says *"No
  purchase made, so you have not been charged…"*. Tap the price again and it
  goes through. If the purchase did go through after all, the app adds it on
  the spot, or the moment Apple confirms it (*"Your App Store purchase went
  through…"*).

### 8. Build, submit and switch on live updates

The app needs a new build because it gains the StoreKit plugin.

1. On the Mac: `git pull`, `npm ci`, `npm run ios:sync`, `npx cap open ios`.
2. In Xcode: **Signing & Capabilities → + Capability → In-App Purchase**.
   Set the version to **1.2.0** and raise the build number.
3. Archive and upload as usual (IOS_APP.md §8).
4. In App Store Connect create version **1.2.0**. On its page, under
   **In-App Purchases and Subscriptions**, add all eight products. The first
   in-app purchases have to be submitted together with an app version.
5. **App Review notes:** the demo account, and *"BOQ credits and the MAX
   subscriptions are on the Plans page (menu → Upgrade to MAX) and on Submit
   Drawings when the account has no credits."*
6. Submit for review.
7. Once Apple approves it, add the new build number to
   `APP_LIVE_UPDATE_BUILDS` on Render (IOS_APP.md §10).

Builds 1.1.0 and older have no StoreKit. They keep showing the plain
"credits are managed in your account" notice, even after a live update, until
the customer updates the app.

### No prices in the app? Tap five times

If the app shows the plain *"BOQ credits — your balance updates
automatically…"* box (dashboard, Submit Drawings) or *"Plans are managed in
your AI QS account"* (Plans page) instead of App Store prices, **tap that box
five times quickly**. When the packs do show, tap the small print under them
(*"Paid with your Apple ID…"*) five times instead. An **App Store check** opens
under it and says where the chain stops:

| It says | What to do |
|---|---|
| ✗ This build has no App Store plugin | Xcode built an older copy of the project. Quit Xcode, then `cd ~/aiqs-portal`, `git pull`, `npm ci`, `npm run ios:sync`, `npx cap open ios`, and press Play again |
| ✗ The server has no App Store update yet (404) | Render is not running the latest `main`: deploy it |
| ✗ App Store sales are switched off on the server | Remove `APPLE_IAP_ENABLED=0` on Render |
| ✗ Apple returned none of the 8 products | Business → Paid Apps Agreement must say **Active**; every product must say **Ready to Submit**, not Missing Metadata; new products can take an hour to appear |
| ✗ Apple is missing: max.monthly, … | Those products are not set up yet (step 3 or 4), or their ID has a typo |
| ✓ All 8 products found | Leave the screen and open it again |
| ✓ App Store country GBR, prices quoted in USD | A TestFlight quirk (see step 7); the App Store version shows £ |
| ✓ Waiting purchase boq1 sent: 1 credit added | A purchase Apple made that had not reached the account; it has now |
| ✗ Waiting purchase … not added: *reason* | The server refused it; the reason says why. It stays with Apple and is tried again on the next launch |

Nothing hints that the check exists, and it only states facts about the
build, the server and Apple's answer, so it can stay in the App Store build.

### 9. Optional settings on Render

None are needed: the defaults are right.

| Variable | Default | Use |
|---|---|---|
| `APPLE_IAP_ENABLED` | on | `0` hides every App Store buy button in the app at once |
| `APPLE_ALLOW_SANDBOX` | on | `0` refuses sandbox purchases. Leave on: App Review buys in the sandbox, and a purchase that does nothing gets the app rejected |
| `APPLE_BUNDLE_ID` | `uk.co.theaiqs.portal` | only if the bundle ID ever changes |
| `APPLE_PRODUCT_PREFIX` | the bundle ID | only if the product IDs were made with another prefix |

---

## Part 2: How it works

```
iPhone app                                  Portal (Render)                    Apple
──────────                                  ───────────────                    ─────
GET /api/apple/products  ─────────────────► product ids + appAccountToken
StoreKit purchase sheet  ─────────────────────────────────────────────────────► charges the Apple ID
signed transaction (JWS) ─► POST /api/apple/purchase
                             verify Apple's signature (appleJws.js)
                             credits → users.free_credits
                             MAX → users.max_plan*  (max_subscription_id = 'apple:<original id>')
finishTransaction ◄─────────  200
                            POST /api/apple/notifications ◄──────────────────── renewals, refunds, expiry
```

**Files**

| File | Does |
|---|---|
| `server/appleJws.js` | Verifies Apple's signed data: chain to Apple Root CA - G3 (pinned by fingerprint), Apple's marker extensions, dates, the ES256 signature. Node crypto only. |
| `server/appleIap.js` | The catalogue, who owns a transaction, credits, refunds, the MAX plan, the notification types |
| `server/appleRoutes.js` | `/api/apple/products`, `/purchase`, `/restore`, `/notifications` |
| `server/appleIap.test.js`, `server/appleJws.test.js` | Tests, signed with a throwaway chain in `server/fixtures/apple-test-chain/` |
| `src/native/iap.js` | StoreKit through `@capgo/native-purchases`: buy, finish only after the server answers, resend anything unfinished on launch, restore, manage |
| `src/components/AppStoreBuy.js` | The pack buttons, Restore purchases, the Terms and Privacy links |
| `src/utils/purchases.js` | `purchaseChannel()`: `stripe` on the website, `apple` in an app build with StoreKit, `none` in an older one |

**Rules it keeps**

* **Nothing is lost.** A transaction is finished in StoreKit only after the
  portal has applied it. If the reply never arrives (no signal, the app
  closed), StoreKit hands it back on the next launch and it is sent again.
  Apple's own notification (`ONE_TIME_CHARGE`, `SUBSCRIBED`) gets there
  either way.
* **Nothing is applied twice.** Every Apple transaction id is recorded once in
  `apple_transactions`, and every notification id in `apple_notifications`.
* **The right account.** The app passes StoreKit a UUID for the signed-in
  account (`users.apple_account_token`; for most accounts this is the
  account id), so every transaction names who bought it. A subscription
  stays with the account that bought it: signing in to a second AI QS account
  with the same Apple ID and tapping Restore does not unlock it twice.
* **Apple and Stripe stay apart.** A plan bought in the app is billed by
  Apple: the website's Change/Cancel buttons answer "manage it on your
  iPhone" (`APPLE_BILLED`), and an old Stripe subscription ending cannot
  switch it off. If someone ends up paying both, the admin email says so.
* **Refunds.** A refunded pack takes its credits back (never below zero; the
  email says if some were already used). A refunded or revoked subscription
  ends the plan at once.
* **Billing problems.** If Apple has a grace period on, MAX stays on as
  *Payment due* while Apple retries the card, then ends if it never succeeds.

**Admin.** Every App Store sale, refund and unmatched purchase comes to the
admin inbox and the bell, like a Stripe sale. App Store money is paid by
Apple with your other App Store proceeds (monthly, less commission). It
never appears in Stripe.
