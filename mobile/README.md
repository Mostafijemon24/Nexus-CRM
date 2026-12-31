# The app for the App Store and Google Play

`template/` is a small Capacitor project. The program fills it in for each agency and gives it out as a ZIP: menu **White-label mobile app**, button **Download**. The same template makes the app of the team and the client app of a sub-account.

- `server/mobile/project.ts` says what stands in the marks like `{{APP_NAME}}`.
- `server/mobile/make.ts` makes the icons and splash pictures in all sizes and packs the ZIP. It runs in a thread of its own.
- The packages of the app stand only in `template/package.json`. They are not packages of the server.
- The guide for people is `docs/MOBILE.md`, in Bangla `docs/MOBILE.bn.md`.

When a new Capacitor comes out: change the versions in `template/package.json`, unpack a project, run `npm install`, `npm run android`, `npm run ios`, and look at what `scripts/setup.mjs` says. It stops with a clear message when a file of the new version looks different.
