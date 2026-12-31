// Fills in what "cap add" cannot know: icons, colours, permissions, links and push. Run it once after the platform was added; running it again changes nothing twice.
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const what = process.argv[2], conf = JSON.parse(readFileSync('app.json', 'utf8')), env = process.env;
const read = f => { if (!existsSync(f)) stop(`${f} is missing. Run "npx cap add ${what}" first.`); return readFileSync(f, 'utf8') };
const stop = m => { console.error('Stopped: ' + m); process.exit(1) };
/** Changes a file. mark: what is already there when it was done before. */
const edit = (f, mark, from, to) => { const s = read(f); if (s.includes(mark)) return; if (!(from instanceof RegExp ? from.test(s) : s.includes(from))) stop(`${f} looks different than expected. This version of Capacitor may be newer than this script.`); writeFileSync(f, s.replace(from, typeof to === 'function' ? to : () => to)) };
const xml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const version = env.APP_VERSION || conf.version, build = env.APP_BUILD || '1';
if (!/^\d+(\.\d+){0,2}$/.test(version) || !/^\d{1,9}$/.test(build)) stop('APP_VERSION looks like 1.2.0 and APP_BUILD is a whole number.');

if (what === 'android') {
  const app = 'android/app', res = app + '/src/main/res', man = app + '/src/main/AndroidManifest.xml'; read(man);
  cpSync('pictures/android', res, { recursive: true });
  writeFileSync(res + '/values/ic_launcher_background.xml', `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${conf.iconColor}</color>\n    <color name="splash_background">${conf.color}</color>\n    <color name="colorPrimary">${conf.color}</color>\n    <color name="colorPrimaryDark">${conf.color}</color>\n    <color name="colorAccent">${conf.color}</color>\n</resources>\n`);
  edit(res + '/values/styles.xml', 'windowSplashScreenBackground', '<item name="android:background">@drawable/splash</item>', '<item name="windowSplashScreenBackground">@color/splash_background</item>\n        <item name="windowSplashScreenAnimatedIcon">@drawable/splash_icon</item>\n        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>\n        <item name="android:background">@drawable/splash</item>');
  edit(man, 'android.permission.CAMERA', '<uses-permission android:name="android.permission.INTERNET" />', ['INTERNET', 'CAMERA', 'POST_NOTIFICATIONS', ...(conf.client ? [] : ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION'])].map(p => `<uses-permission android:name="android.permission.${p}" />`).join('\n    ') + `\n    <uses-feature android:name="android.hardware.camera" android:required="false" />${conf.client ? '' : '\n    <uses-feature android:name="android.hardware.location.gps" android:required="false" />\n    <uses-feature android:name="android.hardware.microphone" android:required="false" />'}`);
  edit(man, 'default_notification_icon', '        <activity', '        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/app_note" />\n        <meta-data android:name="com.google.firebase.messaging.default_notification_color" android:resource="@color/colorPrimary" />\n        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="news" />\n\n        <activity');
  if (conf.links) edit(man, 'android:autoVerify', '        </activity>', `            <intent-filter android:autoVerify="true">\n                <action android:name="android.intent.action.VIEW" />\n                <category android:name="android.intent.category.DEFAULT" />\n                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="https" android:host="${xml(conf.host)}" android:${conf.path === '/' ? 'path' : 'pathPrefix'}="${xml(conf.path)}" />\n            </intent-filter>\n\n        </activity>`);
  // A backup of the phone must not carry the login to another phone.
  edit(man, 'android:allowBackup="false"', 'android:allowBackup="true"', 'android:allowBackup="false"');
  const g = app + '/build.gradle'; edit(g, 'versionName "' + version + '"', /versionCode \d+\s+versionName "[^"]*"/, `versionCode ${build}\n        versionName "${version}"`);
  edit(g, 'APP_KEYSTORE', '    buildTypes {\n        release {', "    signingConfigs {\n        release {\n            if (System.getenv('APP_KEYSTORE')) {\n                storeFile file(System.getenv('APP_KEYSTORE'))\n                storePassword System.getenv('APP_KEYSTORE_PASSWORD')\n                keyAlias System.getenv('APP_KEY_ALIAS')\n                keyPassword System.getenv('APP_KEY_PASSWORD')\n            }\n        }\n    }\n    buildTypes {\n        release {\n            if (System.getenv('APP_KEYSTORE')) signingConfig signingConfigs.release");
  if (existsSync('google-services.json')) cpSync('google-services.json', app + '/google-services.json'); else console.log('Note: google-services.json is not here yet, so notifications will not work on Android.');
} else if (what === 'ios') {
  const app = 'ios/App/App', plist = app + '/Info.plist', proj = 'ios/App/App.xcodeproj/project.pbxproj'; read(plist);
  cpSync('pictures/ios', app + '/Assets.xcassets', { recursive: true });
  const texts = { NSCameraUsageDescription: 'To take a picture and add it to a message or a record.', NSPhotoLibraryUsageDescription: 'To choose a picture and add it to a message or a record.', NSFaceIDUsageDescription: 'To open the app only for you.', ...(conf.client ? {} : { NSMicrophoneUsageDescription: 'To talk to people when you make or take a call.', NSLocationWhenInUseUsageDescription: 'To note where you are when you check in at a job. Only when you press the button.' }) };
  edit(plist, 'NSCameraUsageDescription', '\t<key>LSRequiresIPhoneOS</key>', Object.entries(texts).map(([k, t]) => `\t<key>${k}</key>\n\t<string>${xml(t)}</string>\n`).join('') + '\t<key>ITSAppUsesNonExemptEncryption</key>\n\t<false/>\n\t<key>LSRequiresIPhoneOS</key>');
  edit(plist, '<string>arm64</string>', '<string>armv7</string>', '<string>arm64</string>');
  writeFileSync(app + '/App.entitlements', `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>aps-environment</key>\n\t<string>development</string>\n${conf.links ? `\t<key>com.apple.developer.associated-domains</key>\n\t<array>\n\t\t<string>applinks:${xml(conf.host)}</string>\n\t</array>\n` : ''}</dict>\n</plist>\n`);
  edit(app + '/AppDelegate.swift', 'didRegisterForRemoteNotificationsWithDeviceToken', /\}\s*$/, `
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
}
`);
  edit(proj, 'CODE_SIGN_ENTITLEMENTS', /CODE_SIGN_STYLE = Automatic;/g, 'CODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n\t\t\t\tCODE_SIGN_STYLE = Automatic;');
  if (env.APPLE_TEAM_ID) edit(proj, 'DEVELOPMENT_TEAM = ' + env.APPLE_TEAM_ID, /CODE_SIGN_STYLE = Automatic;/g, `CODE_SIGN_STYLE = Automatic;\n\t\t\t\tDEVELOPMENT_TEAM = ${env.APPLE_TEAM_ID};`);
  let s = read(proj); s = s.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`).replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`).replace(/TARGETED_DEVICE_FAMILY = "1,2";/g, 'TARGETED_DEVICE_FAMILY = "1";'); writeFileSync(proj, s);
} else stop('Say android or ios.');
console.log(`${what} is ready: ${conf.name} ${version} (${build})`);
