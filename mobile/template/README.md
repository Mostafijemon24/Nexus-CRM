# {{APP_NAME}}

This is the project of your app for the App Store and Google Play. It opens {{URL}} in an app of its own and adds what a web page cannot do: notifications of the phone, a number on the icon, a lock with face or fingerprint, sharing, and links that open in the app. The app for a team also rings for calls while it is closed, takes cards held to the phone, reads business cards with a chip, and takes things shared from other apps.

App ID: `{{APP_ID}}`. It can never be changed after the first upload.

## Build it without a computer of your own

1. Make a **private** repository on GitHub and upload all files of this folder, also the folder `.github`.
2. Under Settings, Secrets and variables, Actions, add the secrets below.
3. Under Actions choose Android or iPhone and press Run workflow.

| Secret | For | Where it comes from |
| --- | --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Android | Your upload key, made once with the command below |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Android | What you typed when you made it |
| `GOOGLE_SERVICES_JSON` | Android notifications | Firebase, project settings, your Android app with the ID `{{APP_ID}}`: the text of the file |
| `APPLE_TEAM_ID` | iPhone | Apple Developer, Membership details |
| `APP_STORE_KEY_P8`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID` | iPhone | App Store Connect, Users and Access, Integrations, App Store Connect API: a key with the role Admin |
| `APPLE_TAP_TO_PAY` (a variable, not a secret) | iPhone, cards | The value `yes`, but only after Apple has given you the permission for Tap to Pay. Without the permission the build fails with it. |

The upload key, on any computer with Java:

    keytool -genkeypair -v -keystore app.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
    base64 -w0 app.jks

Keep `app.jks` and its password safe. GitHub charges for minutes in private repositories above the free share, and minutes on a Mac count more. Look at the prices of GitHub first.

The Android run gives you a file ending in `.aab`. Upload it in the Play Console. The iPhone run sends the app to App Store Connect, where it appears under TestFlight.

## On your own computer

    npm install
    npm run android     # needs Android Studio, then: npx cap open android
    npm run ios         # needs a Mac with Xcode 27 or newer, then: npx cap open ios

## What is in here

- `app.json`: name, colours and address. `pictures/`: icons and splash pictures in all sizes. `store/`: texts, privacy answers and a note for the review.
- `plugins/nexus` (only for a team): calls through the Voice packages of Twilio, chips and sharing. `share` in it becomes the part "Share" of the iPhone app.
- `scripts/setup.mjs`: puts all of this into the Android and iPhone projects.

## What was tried and what was not

Adding both platforms and filling them in was tried with Capacitor 9.2.1. The Android code in `plugins/nexus` was compiled against Android 16 and `voice-android` 6.10.6 with stand-ins for Capacitor and Firebase. The Swift code was only checked for correct writing. The builds with the Android SDK and with Xcode were not tried by the makers of this program, because they need those tools and your own store accounts. Try the app on a real phone before you send it to the review.
