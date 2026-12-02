# Gatewarden mobile (Android and iOS)

The same `game/index.html`, inside a Capacitor shell. `node build-www.js` copies `game/` to `mobile/www` and marks it
as the mobile build (`window.GW_MOBILE`: touch controls on, test buttons off).

## Android test build
Every push that changes `game/` or `mobile/` runs **Build Android** on GitHub Actions.
Actions → latest run → Artifacts → **Gatewarden-Android** → unzip → copy `Gatewarden-test.apk` to the phone → open it
(allow "install unknown apps" when asked). It is a debug build: fine for testing, not accepted by Google Play.

Locally (needs Node 22, JDK 21 and the Android SDK): `npm ci && npm run apk`.

## Before Google Play
1. Google Play Console account (one-time US$25, identity check).
2. A signed release `.aab`: create an upload keystore, keep it and its passwords safe (losing it blocks updates),
   add a `signingConfig` in `android/app/build.gradle`, build with `./gradlew bundleRelease`.
3. Purchases inside the app must use Google Play Billing, not PayPal. Nothing is sold in this build.
4. Store listing: icon 512, feature graphic 1024×500, phone screenshots, privacy policy URL (`https://gatewarden.fun/privacy`),
   content rating questionnaire, data safety form.
5. New personal developer accounts must run a closed test (12 testers for 14 days at the time of writing) before production.

## Before the App Store
1. Apple Developer Program (US$99 a year) and a Mac with Xcode: iOS apps cannot be built or uploaded from Linux or Windows.
2. On the Mac: `npm ci && node build-www.js && npx cap sync ios && npx cap open ios`, set the team and bundle ID, archive, upload.
3. Purchases must use Apple In-App Purchase. If the app has account creation it must also offer account deletion.

`appId` is `fun.gatewarden.game` (in `capacitor.config.json`, `android/app/build.gradle` and the Java package). Change it in
all three before the first store upload if the owner wants another one: it can never be changed after publishing.
