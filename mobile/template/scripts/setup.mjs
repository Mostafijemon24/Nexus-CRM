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

/** The part of the iPhone app that stands in the list "Share" of other apps: a second target in the project. */
function share(proj, group) {
  cpSync('plugins/nexus/share', 'ios/App/Share', { recursive: true });
  writeFileSync('ios/App/Share/Share.entitlements', `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${group}</dict>\n</plist>\n`);
  const n = i => '5A4E5855530000000000' + String(i).padStart(4, '0'), add = (section, text) => edit(proj, text.trim().split('\n')[0].trim(), `/* End ${section} section */`, text + `/* End ${section} section */`), part = (name, text) => { if (!read(proj).includes(`/* Begin ${name} section */`)) edit(proj, `/* Begin ${name} section */`, '/* Begin PBXFileReference section */', `/* Begin ${name} section */\n/* End ${name} section */\n\n/* Begin PBXFileReference section */`); add(name, text) };
  add('PBXBuildFile', `\t\t${n(1)} /* ShareViewController.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${n(2)} /* ShareViewController.swift */; };\n\t\t${n(3)} /* Share.appex in Embed */ = {isa = PBXBuildFile; fileRef = ${n(4)} /* Share.appex */; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };\n`);
  part('PBXContainerItemProxy', `\t\t${n(5)} /* PBXContainerItemProxy */ = {\n\t\t\tisa = PBXContainerItemProxy;\n\t\t\tcontainerPortal = 504EC2FC1FED79650016851F /* Project object */;\n\t\t\tproxyType = 1;\n\t\t\tremoteGlobalIDString = ${n(6)};\n\t\t\tremoteInfo = Share;\n\t\t};\n`);
  part('PBXCopyFilesBuildPhase', `\t\t${n(7)} /* Embed */ = {\n\t\t\tisa = PBXCopyFilesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tdstPath = "";\n\t\t\tdstSubfolderSpec = 13;\n\t\t\tfiles = (\n\t\t\t\t${n(3)} /* Share.appex in Embed */,\n\t\t\t);\n\t\t\tname = Embed;\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t};\n`);
  add('PBXFileReference', `\t\t${n(2)} /* ShareViewController.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ShareViewController.swift; sourceTree = "<group>"; };\n\t\t${n(4)} /* Share.appex */ = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = Share.appex; sourceTree = BUILT_PRODUCTS_DIR; };\n\t\t${n(8)} /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };\n`);
  add('PBXFrameworksBuildPhase', `\t\t${n(9)} /* Frameworks */ = {\n\t\t\tisa = PBXFrameworksBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t};\n`);
  add('PBXSourcesBuildPhase', `\t\t${n(10)} /* Sources */ = {\n\t\t\tisa = PBXSourcesBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t\t${n(1)} /* ShareViewController.swift in Sources */,\n\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t};\n`);
  add('PBXGroup', `\t\t${n(11)} /* Share */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n\t\t\t\t${n(2)} /* ShareViewController.swift */,\n\t\t\t\t${n(8)} /* Info.plist */,\n\t\t\t);\n\t\t\tpath = Share;\n\t\t\tsourceTree = "<group>";\n\t\t};\n`);
  part('PBXTargetDependency', `\t\t${n(12)} /* PBXTargetDependency */ = {\n\t\t\tisa = PBXTargetDependency;\n\t\t\ttarget = ${n(6)} /* Share */;\n\t\t\ttargetProxy = ${n(5)} /* PBXContainerItemProxy */;\n\t\t};\n`);
  add('PBXNativeTarget', `\t\t${n(6)} /* Share */ = {\n\t\t\tisa = PBXNativeTarget;\n\t\t\tbuildConfigurationList = ${n(13)} /* Build configuration list for PBXNativeTarget "Share" */;\n\t\t\tbuildPhases = (\n\t\t\t\t${n(10)} /* Sources */,\n\t\t\t\t${n(9)} /* Frameworks */,\n\t\t\t);\n\t\t\tbuildRules = (\n\t\t\t);\n\t\t\tdependencies = (\n\t\t\t);\n\t\t\tname = Share;\n\t\t\tproductName = Share;\n\t\t\tproductReference = ${n(4)} /* Share.appex */;\n\t\t\tproductType = "com.apple.product-type.app-extension";\n\t\t};\n`);
  const set = (i, name) => `\t\t${n(i)} /* ${name} */ = {\n\t\t\tisa = XCBuildConfiguration;\n\t\t\tbuildSettings = {\n\t\t\t\tAPPLICATION_EXTENSION_API_ONLY = YES;\n\t\t\t\tCODE_SIGN_ENTITLEMENTS = Share/Share.entitlements;\n\t\t\t\tCODE_SIGN_STYLE = Automatic;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1;\n\t\t\t\tINFOPLIST_FILE = Share/Info.plist;\n\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 16.0;\n\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (\n\t\t\t\t\t"$(inherited)",\n\t\t\t\t\t"@executable_path/Frameworks",\n\t\t\t\t\t"@executable_path/../../Frameworks",\n\t\t\t\t);\n\t\t\t\tMARKETING_VERSION = 1.0;\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = ${conf.id}.share;\n\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";\n\t\t\t\tSKIP_INSTALL = YES;\n\t\t\t\tSWIFT_VERSION = 5.0;\n\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";\n\t\t\t};\n\t\t\tname = ${name};\n\t\t};\n`;
  add('XCBuildConfiguration', set(14, 'Debug') + set(15, 'Release'));
  add('XCConfigurationList', `\t\t${n(13)} /* Build configuration list for PBXNativeTarget "Share" */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n\t\t\t\t${n(14)} /* Debug */,\n\t\t\t\t${n(15)} /* Release */,\n\t\t\t);\n\t\t\tdefaultConfigurationIsVisible = 0;\n\t\t\tdefaultConfigurationName = Release;\n\t\t};\n`);
  const put = (from, line) => edit(proj, `${from}\n${line}`, from, `${from}\n${line}`);
  put('\t\t504EC2FB1FED79650016851F = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (', `\t\t\t\t${n(11)} /* Share */,`);
  put('\t\t504EC3051FED79650016851F /* Products */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (', `\t\t\t\t${n(4)} /* Share.appex */,`);
  put('\t\t\t\t504EC3021FED79650016851F /* Resources */,', `\t\t\t\t${n(7)} /* Embed */,`);
  put('\t\t\t\t504EC3031FED79650016851F /* App */,', `\t\t\t\t${n(6)} /* Share */,`);
  if (!read(proj).includes(`(\n\t\t\t\t${n(12)} /* PBXTargetDependency */,`)) edit(proj, `(\n\t\t\t\t${n(12)} /* PBXTargetDependency */,`, '\t\t\tdependencies = (\n\t\t\t);\n\t\t\tname = App;', `\t\t\tdependencies = (\n\t\t\t\t${n(12)} /* PBXTargetDependency */,\n\t\t\t);\n\t\t\tname = App;`);
}

if (what === 'android') {
  const app = 'android/app', res = app + '/src/main/res', man = app + '/src/main/AndroidManifest.xml'; read(man);
  cpSync('pictures/android', res, { recursive: true });
  writeFileSync(res + '/values/ic_launcher_background.xml', `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${conf.iconColor}</color>\n    <color name="splash_background">${conf.color}</color>\n    <color name="colorPrimary">${conf.color}</color>\n    <color name="colorPrimaryDark">${conf.color}</color>\n    <color name="colorAccent">${conf.color}</color>\n</resources>\n`);
  edit(res + '/values/styles.xml', 'windowSplashScreenBackground', '<item name="android:background">@drawable/splash</item>', '<item name="windowSplashScreenBackground">@color/splash_background</item>\n        <item name="windowSplashScreenAnimatedIcon">@drawable/splash_icon</item>\n        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>\n        <item name="android:background">@drawable/splash</item>');
  edit(man, 'android.permission.CAMERA', '<uses-permission android:name="android.permission.INTERNET" />', ['INTERNET', 'CAMERA', 'POST_NOTIFICATIONS', ...(conf.client ? [] : ['RECORD_AUDIO', 'MODIFY_AUDIO_SETTINGS', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION'])].map(p => `<uses-permission android:name="android.permission.${p}" />`).join('\n    ') + `\n    <uses-feature android:name="android.hardware.camera" android:required="false" />${conf.client ? '' : '\n    <uses-feature android:name="android.hardware.location.gps" android:required="false" />\n    <uses-feature android:name="android.hardware.microphone" android:required="false" />'}`);
  edit(man, 'default_notification_icon', '        <activity', '        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/app_note" />\n        <meta-data android:name="com.google.firebase.messaging.default_notification_color" android:resource="@color/colorPrimary" />\n        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="news" />\n\n        <activity');
  if (conf.links) edit(man, 'android:autoVerify', '        </activity>', `            <intent-filter android:autoVerify="true">\n                <action android:name="android.intent.action.VIEW" />\n                <category android:name="android.intent.category.DEFAULT" />\n                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="https" android:host="${xml(conf.host)}" android:${conf.path === '/' ? 'path' : 'pathPrefix'}="${xml(conf.path)}" />\n            </intent-filter>\n\n        </activity>`);
  if (!conf.client) {
    // Things shared from other apps. Firebase gives a message to one service only: ours takes the calls and passes on everything else.
    edit(man, 'android.intent.action.SEND', '        </activity>', ['SEND', 'SEND_MULTIPLE'].map(a => `            <intent-filter>\n                <action android:name="android.intent.action.${a}" />\n                <category android:name="android.intent.category.DEFAULT" />\n${(a === 'SEND' ? ['text/plain', 'image/*', 'video/*', 'audio/*', 'application/*'] : ['image/*', 'video/*', 'application/*']).map(t => `                <data android:mimeType="${t}" />\n`).join('')}            </intent-filter>\n\n`).join('') + '        </activity>');
    edit(man, 'xmlns:tools', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"', '<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools"');
    edit(man, 'pushnotifications.MessagingService', '        <provider', '        <service android:name="com.capacitorjs.plugins.pushnotifications.MessagingService" tools:node="remove" />\n\n        <provider');
    // Card readers and Tap to Pay: what the package of Stripe asks for.
    edit(man, 'BLUETOOTH_SCAN', '    <uses-feature android:name="android.hardware.camera"', ['BLUETOOTH" android:maxSdkVersion="30', 'BLUETOOTH_ADMIN" android:maxSdkVersion="30', 'BLUETOOTH_SCAN', 'BLUETOOTH_ADVERTISE', 'BLUETOOTH_CONNECT'].map(p => `    <uses-permission android:name="android.permission.${p}" />\n`).join('') + '    <uses-feature android:name="android.hardware.bluetooth" android:required="false" />\n    <uses-feature android:name="android.hardware.camera"');
  }
  // A backup of the phone must not carry the login to another phone.
  edit(man, 'android:allowBackup="false"', 'android:allowBackup="true"', 'android:allowBackup="false"');
  const g = app + '/build.gradle'; edit(g, 'versionName "' + version + '"', /versionCode \d+\s+versionName "[^"]*"/, `versionCode ${build}\n        versionName "${version}"`);
  edit(g, 'APP_KEYSTORE', '    buildTypes {\n        release {', "    signingConfigs {\n        release {\n            if (System.getenv('APP_KEYSTORE')) {\n                storeFile file(System.getenv('APP_KEYSTORE'))\n                storePassword System.getenv('APP_KEYSTORE_PASSWORD')\n                keyAlias System.getenv('APP_KEY_ALIAS')\n                keyPassword System.getenv('APP_KEY_PASSWORD')\n            }\n        }\n    }\n    buildTypes {\n        release {\n            if (System.getenv('APP_KEYSTORE')) signingConfig signingConfigs.release");
  if (existsSync('google-services.json')) cpSync('google-services.json', app + '/google-services.json'); else console.log('Note: google-services.json is not here yet, so notifications will not work on Android.');
} else if (what === 'ios') {
  const app = 'ios/App/App', plist = app + '/Info.plist', proj = 'ios/App/App.xcodeproj/project.pbxproj'; read(plist);
  cpSync('pictures/ios', app + '/Assets.xcassets', { recursive: true });
  const texts = { NSCameraUsageDescription: 'To take a picture and add it to a message or a record.', NSPhotoLibraryUsageDescription: 'To choose a picture and add it to a message or a record.', NSFaceIDUsageDescription: 'To open the app only for you.', ...(conf.client ? {} : { NSMicrophoneUsageDescription: 'To talk to people when you make or take a call.', NSLocationWhenInUseUsageDescription: 'To note where you are when you check in at a job, and to take card payments. Only when you press the button.', NSBluetoothAlwaysUsageDescription: 'To connect a card reader and your headset.', NFCReaderUsageDescription: 'To read a business card that has a chip.' }) };
  edit(plist, 'NSCameraUsageDescription', '\t<key>LSRequiresIPhoneOS</key>', Object.entries(texts).map(([k, t]) => `\t<key>${k}</key>\n\t<string>${xml(t)}</string>\n`).join('') + '\t<key>ITSAppUsesNonExemptEncryption</key>\n\t<false/>\n\t<key>LSRequiresIPhoneOS</key>');
  edit(plist, '<string>arm64</string>', '<string>armv7</string>', '<string>arm64</string>');
  if (!conf.client) edit(plist, 'UIBackgroundModes', '\t<key>UILaunchStoryboardName</key>', '\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>audio</string>\n\t\t<string>voip</string>\n\t</array>\n\t<key>UILaunchStoryboardName</key>');
  const group = `\t<key>com.apple.security.application-groups</key>\n\t<array>\n\t\t<string>group.${conf.id}</string>\n\t</array>\n`;
  // Apple gives the permission for Tap to Pay only on request. Without it the app cannot be signed, so it goes in only when you say so.
  const own = conf.client ? '' : `\t<key>com.apple.developer.nfc.readersession.formats</key>\n\t<array>\n\t\t<string>TAG</string>\n\t</array>\n${group}${env.APPLE_TAP_TO_PAY === 'yes' ? '\t<key>com.apple.developer.proximity-reader.payment.acceptance</key>\n\t<true/>\n' : ''}`;
  writeFileSync(app + '/App.entitlements', `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>aps-environment</key>\n\t<string>development</string>\n${conf.links ? `\t<key>com.apple.developer.associated-domains</key>\n\t<array>\n\t\t<string>applinks:${xml(conf.host)}</string>\n\t</array>\n` : ''}${own}</dict>\n</plist>\n`);
  edit(app + '/AppDelegate.swift', 'didRegisterForRemoteNotificationsWithDeviceToken', /\}\s*$/, `
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
}
`);
  if (!conf.client) {
    // Apple starts the app for a call before any screen is there, so the part that rings is started here.
    edit(app + '/AppDelegate.swift', 'import NexusPhone', 'import Capacitor', 'import Capacitor\nimport NexusPhone');
    edit(app + '/AppDelegate.swift', 'Ring.shared.start()', '        return true', '        Ring.shared.start()\n        return true');
  }
  edit(proj, 'CODE_SIGN_ENTITLEMENTS', /CODE_SIGN_STYLE = Automatic;/g, 'CODE_SIGN_ENTITLEMENTS = App/App.entitlements;\n\t\t\t\tCODE_SIGN_STYLE = Automatic;');
  if (!conf.client) share(proj, group);
  if (env.APPLE_TEAM_ID) edit(proj, 'DEVELOPMENT_TEAM = ' + env.APPLE_TEAM_ID, /CODE_SIGN_STYLE = Automatic;/g, `CODE_SIGN_STYLE = Automatic;\n\t\t\t\tDEVELOPMENT_TEAM = ${env.APPLE_TEAM_ID};`);
  let s = read(proj); s = s.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`).replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`).replace(/TARGETED_DEVICE_FAMILY = "1,2";/g, 'TARGETED_DEVICE_FAMILY = "1";'); writeFileSync(proj, s);
} else stop('Say android or ios.');
console.log(`${what} is ready: ${conf.name} ${version} (${build})`);
