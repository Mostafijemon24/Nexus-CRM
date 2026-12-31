// How the installers are made. What is secret comes from the environment and is never written here.
const app = require('./app.json'), E = process.env;
module.exports = {
  appId: app.id, productName: app.file, copyright: app.company,
  directories: { buildResources: 'build', output: 'dist' },
  files: ['src/**/*', 'app.json', 'build/tray.png', 'build/tray@2x.png', 'build/icon.png', 'package.json'],
  artifactName: '${name}-${version}-${os}.${ext}',
  publish: { provider: 'generic', url: app.url + '/desktop/updates', useMultipleRangeRequest: false },
  protocols: [{ name: app.name, schemes: ['tel', 'callto'], role: 'Viewer' }],
  win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: 'build/icon.png',
    ...(E.AZURE_ENDPOINT ? { azureSignOptions: { publisherName: E.AZURE_PUBLISHER, endpoint: E.AZURE_ENDPOINT, codeSigningAccountName: E.AZURE_ACCOUNT, certificateProfileName: E.AZURE_PROFILE } } : {}) },
  nsis: { oneClick: true, perMachine: false, createDesktopShortcut: true, runAfterFinish: true, shortcutName: app.name },
  mac: { target: [{ target: 'dmg', arch: ['universal'] }, { target: 'zip', arch: ['universal'] }], icon: 'build/mac.png', category: 'public.app-category.business', darkModeSupport: true, hardenedRuntime: true, notarize: !!E.APPLE_API_KEY, entitlements: 'build/mac.plist', entitlementsInherit: 'build/mac.plist',
    ...(E.CSC_LINK || E.CSC_NAME ? {} : { identity: '-' }),
    extendInfo: { NSMicrophoneUsageDescription: 'For calls that you make or take.', NSCameraUsageDescription: 'For video meetings and pictures that you take.', NSLocationUsageDescription: 'For checking in at a job, only when you press the button.' } },
  linux: { target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }], icon: 'build/icon.png', category: 'Office', maintainer: `${app.company} <${app.support}>`, syncDesktopName: true },
};
