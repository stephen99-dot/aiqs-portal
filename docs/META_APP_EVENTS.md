# Meta app events (for the app ads)

The iPhone and Android apps include the Meta (Facebook) SDK so the app ads in
the "Crm Wizard AI" ad account can see installs and MAX subscriptions, and
optimise for them. Nothing else uses it: no Facebook Login, no tracking prompt.

## What it logs

Automatically, with no JavaScript changes:

* installs and app opens
* App Store purchases and subscriptions (iOS, "Log in-app events
  automatically" on the Meta app's iOS settings)
* Google Play purchases (Android, "Log In-App Purchases Automatically")

## Where the settings live

| | iOS | Android |
|---|---|---|
| SDK | Swift package `facebook-ios-sdk` (FacebookCore), added to the App target in `App.xcodeproj` | `com.facebook.android:facebook-core` in `android/app/build.gradle` |
| Start-up | `ApplicationDelegate.shared.application(...)` in `AppDelegate.swift` | starts itself |
| App ID / client token | `FacebookAppID`, `FacebookClientToken` in `Info.plist` | `facebook_app_id`, `facebook_client_token` in `strings.xml`, read by `AndroidManifest.xml` |
| Ad attribution | `SKAdNetworkItems` (Meta's two IDs) in `Info.plist` | n/a |

Meta app: **AI QS**, App ID `1856272348623863` (developers.facebook.com).
The client token is under App settings → Advanced → Security. It ships inside
the app, so it is not a secret (unlike the App secret, which never goes in
here).

## When you ship it

* **App Store Connect → App Privacy:** add *Device ID* and *Product
  Interaction*, used for *Third-Party Advertising*, collected by the Meta SDK.
* **Play Console → App content → Advertising ID:** answer *Yes*, used for
  *Advertising or marketing*. The SDK adds the `AD_ID` permission.
* **Data safety form (Play):** same as App Privacy above.

## Checking it works

Meta Events Manager → the AI QS app → *Test events*, or the app dashboard's
*App Events* tab. Open a fresh install on a phone; an "App install" and
"App launch" should appear within a few minutes.
