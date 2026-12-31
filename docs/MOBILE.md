# The mobile app: from zero to the App Store and Google Play

Facts about prices and rules were checked on 31 December 2026 on the pages of Apple and Google that are linked here. Look again before you pay, because they can change.

## 1. The app without a store (ready today)

The CRM is an app already. It needs no store, no account and no fee.

1. Open your CRM address on the phone. The address must begin with `https://`.
2. **iPhone and iPad:** open it in Safari, press the Share sign, choose **Add to Home Screen**.
3. **Android:** open it in Chrome, choose **Install** or, in the menu, **Add to home screen**.
4. Open the app from the home screen and log in.
5. Open **My login** and turn on the notifications.

The menu **Files and apps, Mobile app** sends this link to a phone and shows a code to scan.

What to know:

- On an iPhone, notifications work only in the app on the home screen, from iOS 16.4.
- Sharing a picture from another app into the CRM works on Android. An iPhone does not offer this to web apps, and the store app for iPhone does not have it yet either.
- When somebody calls, the phone shows who it is. It rings like a normal call only while the app is open. Forward the number to your own phone if you must not miss a call.
- Without internet the app shows what you opened last. Messages wait on the phone and are sent once when you are back. The app must be open for that: it does not send in the background.
- The phone keeps only what was opened, for 7 days at most. Logging out wipes it, and so does a login that has ended. Messages that still wait are lost then. The app warns you before you log out.

## 2. Do you need the stores?

The stores give you a page where people find the app, and notifications through Apple and Google. They also cost money, take weeks and can say no. Many agencies do well without them.

**The risk at Apple.** Apple refuses apps that are only a web page in a frame ([rule 4.2](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality)). Our app adds notifications, the number on the icon, the camera, a lock with face or finger, sharing and links that open in the app. This lowers the risk. It does not remove it, and nobody can promise that Apple says yes.

**One owner, one app.** Apps made from a template must be sent in by the company whose app it is (rule 4.2.6). So your own app goes into your account. The client app of a dental clinic goes into the account of that clinic.

## 3. The accounts

| | Apple | Google |
| --- | --- | --- |
| Name | Apple Developer Program | Google Play Console |
| Price | [99 US dollars for each year](https://developer.apple.com/programs/enroll/) | [25 US dollars once](https://support.google.com/googleplay/android-developer/answer/6112435) |
| For a company | A legal company and a [D-U-N-S number](https://developer.apple.com/help/account/membership/program-enrollment/) | A company account with a D-U-N-S number |
| Extra test | none | New personal accounts: see step 7 |

Taxes and other currencies can change the price. Start with the accounts, because the checks can take days or weeks. Choose a **company** account if you have a company.

## 4. Fill in the app in the CRM

Agency, **Mobile app**:

1. **App name** and **short name**. Do not use names or logos of other companies.
2. **Icon:** a square PNG picture, best 1024 pixels wide.
3. **Splash colour:** the colour while the app starts.
4. **Support link** and **Privacy address:** two real pages on your website. Both stores open them.
5. **App ID**, like `com.yourcompany.crm`. It can never be changed after the first upload.
6. Set the four states of the list yourself while you go on.

## 5. Notifications in the store apps

The home screen app does not need this step.

**Android (Firebase, free of charge for notifications):**

1. Open console.firebase.google.com and make a project.
2. Add an Android app with your app ID. Download `google-services.json`. You need it in step 6.
3. Project settings, **Service accounts**, **Generate new private key**.
4. Upload this second file in the CRM under **Google Firebase** and press **Test the key**.

**iPhone:**

1. developer.apple.com, **Certificates, Identifiers and Profiles**, **Keys**, plus sign, tick **Apple Push Notifications service**.
2. Download the `.p8` file. Apple lets you do this only once.
3. Enter Team ID, Key ID and the file in the CRM and press **Test the key**.

The keys are stored encrypted. Nobody can read them again in the CRM.

## 6. Build the apps

You do not need a Mac.

1. Press **Download the project**. You get a ZIP file.
2. Make a **private** repository on github.com and upload the content, also the folder `.github`.
3. Add the secrets that `README.md` in the ZIP lists.
4. **Actions**, **Android**, **Run workflow**. After some minutes you can download a file that ends in `.aab`.
5. **Actions**, **iPhone**, **Run workflow**. The app shows up in App Store Connect under TestFlight.

GitHub charges for minutes in private repositories above the free share, and Mac minutes count more. Look at the [prices of GitHub](https://docs.github.com/en/billing/concepts/product-billing/github-actions) first.

Keep the Android upload key (`app.jks`) and its password in two safe places.

**What was tried by us:** making the project, installing its packages, adding Android and iPhone and filling in all names, icons and permissions (Capacitor 9.2.1). **What was not:** the final builds, the two GitHub recipes, a real phone and the reviews. They need the Android SDK, Xcode and your accounts. Plan some time with a developer for the first build. Capacitor 9 needs Xcode 27 or newer and iPhones with iOS 16 or newer.

## 7. Google Play

1. Play Console, **Create app**.
2. Fill in the store page. The texts are in `store/listing.md`, the pictures in `pictures/store`. Take the screenshots on a phone, with invented customers only.
3. Fill in **Data safety**. The answers are in `store/privacy.md`. Read them and change what is different for you.
4. Under **App access** give Google a test login that always works.
5. Upload the `.aab` file.
6. **Personal accounts made after 13 November 2023** must first run a closed test with [at least 12 testers for 14 days without a break](https://support.google.com/googleplay/android-developer/answer/14151465). Invite 15 to 20 people, in case some leave. After that you apply for production. Company accounts do not need this.
7. Send it to the review.
8. Play Console, **Test and release, App integrity**: copy the SHA-256 fingerprint into the CRM. Links then open in the app.

Google asks for a [recent Android version](https://support.google.com/googleplay/android-developer/answer/11926878) (API level 36 since 31 August 2026). The project uses level 37.

## 8. App Store

1. App Store Connect, **My Apps**, plus sign, **New App**, with the same app ID.
2. Fill in the page with the texts from `store/listing.md` and the privacy answers from `store/privacy.md`.
3. Test the app with TestFlight on a real iPhone.
4. Give Apple a test login, and paste `store/review-note.md` into the notes. It tells them what the app does that a web page cannot.
5. Send it to the review.

When Apple says no, read the number of the rule and answer in the same place. Common reasons:

- **4.2 only a web page:** show notifications, the lock and the camera in a short video.
- **4.2.6 template:** the account must belong to the company of the app.
- **5.1.1(v) deleting an account:** if people can sign up in the app, they must be able to ask for deletion in it. In the client app, turn off self sign-up, or tell people on the support page how to ask for it. There is no delete button in the client app today.
- **3.1.1 buying:** digital courses that are sold inside an iPhone app may need Apple's own payment. Do not sell courses inside the client app for the App Store.

## 9. Updates

Most changes need no new version. The app opens your CRM, so it is up to date by itself.

You need a new upload when the name, icon, colour or address changes, when a store asks for a newer version of Android or iOS, or when a new Capacitor comes out. Download the project again, put the files into the same repository and run the workflow with a higher version number.

After the first release, enter the two store addresses in the CRM. Your clients then see the buttons for the stores.

Pay Apple each year. When the membership ends, the app disappears from the App Store.
