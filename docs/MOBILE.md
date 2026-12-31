# The mobile app: from zero to the App Store and Google Play

Facts about prices and rules were checked on 31 December 2026 on the pages of Apple and Google that are linked here. Look again before you pay, because they can change.

## 1. The app without a store (ready today)

The CRM is an app already. It needs no store, no account and no fee.

1. Open your CRM address on the phone. The address must begin with `https://`.
2. **iPhone and iPad:** open it in Safari, press the Share sign, choose **Add to Home Screen**.
3. **Android:** open it in Chrome, choose **Install** or, in the menu, **Add to home screen**.
4. Open the app from the home screen and log in.
5. Open **My profile**, **Login and security** and turn on the notifications.

The menu **Files and apps, Mobile app** sends this link to a phone and shows a code to scan.

What to know:

- On an iPhone, notifications work only in the app on the home screen, from iOS 16.4.
- Sharing a picture from another app into the CRM works on Android. An iPhone does not offer this to web apps. The app from the stores can do it on both.
- When somebody calls, the phone shows who it is. This app without a store rings like a normal call only while it is open. The app from the stores also rings while it is closed, see step 6. Forward the number to your own phone if you must not miss a call.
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
| Extra test | none | New personal accounts: see step 8 |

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
2. Add an Android app with your app ID. Download `google-services.json`. You need it in step 7.
3. Project settings, **Service accounts**, **Generate new private key**.
4. Upload this second file in the CRM under **Google Firebase** and press **Test the key**.

**iPhone:**

1. developer.apple.com, **Certificates, Identifiers and Profiles**, **Keys**, plus sign, tick **Apple Push Notifications service**.
2. Download the `.p8` file. Apple lets you do this only once.
3. Enter Team ID, Key ID and the file in the CRM and press **Test the key**.

The keys are stored encrypted. Nobody can read them again in the CRM.

## 6. Calls, cards and sharing in the store app

These work only in the app for your team. The app for customers does not ask for any of it.

**Calls that ring while the app is closed.** They work for calls to your Twilio numbers.

- **Android** needs the Firebase key of step 5 and nothing else. If you saved that key before this version of the CRM, upload the same file once more.
- **iPhone** needs one more thing, because Twilio does not take the `.p8` key:
  1. developer.apple.com, **Certificates**, plus sign, **VoIP Services Certificate**, and choose your app ID.
  2. Make it on a Mac with Keychain Access and export it with its key as `voip.p12`. A company that builds apps can do this for you.
  3. Turn it into two text files, as the [guide of Twilio](https://github.com/twilio/voice-quickstart-ios) shows:

         openssl pkcs12 -in voip.p12 -nokeys -out cert.pem -nodes
         openssl pkcs12 -in voip.p12 -nocerts -out key.pem -nodes

     Add `-legacy` when the computer says that the algorithm is not supported.
  4. Agency, **Mobile app**, **Calls that ring while the app is closed**: choose both files.
  5. The certificate is good for one year. Make a new one before it runs out.
- On the phone, every person opens **My profile**, **Login and security** and presses **Ring on this phone** once. On Android they also allow calls on the full screen.
- Logging out, or ending a login under My profile, stops the ringing on that phone. Quiet hours count too.
- Twilio rings ten places for one call and no more. Browsers come first, then the phones.
- WhatsApp calls ring on Android for up to 40 seconds and open the app when you answer. On the iPhone they show a notice. The sound of WhatsApp calls runs in the page of the app, and an iPhone does not reliably give a page the microphone while the app is closed.
- While you talk, **Transfer and more** in the bar at the bottom opens the full phone, with notes and transfer.
- Calls that you make yourself run inside the app as before.

**Cards held to the phone (Tap to Pay).** First set up Stripe and the place under **Take a payment** in the CRM.

- **Android:** a phone with Android 13 or newer, NFC and Google services. Nothing to apply for.
- **iPhone:** an iPhone XS or newer. Apple must give your company a permission first: [ask for it here](https://developer.apple.com/tap-to-pay/). Developers report that Apple gives it for testing first, and that you ask again for the App Store. When you have it, add a variable (not a secret) on GitHub with the name `APPLE_TAP_TO_PAY` and the value `yes`, and build again. Without the permission leave the variable away, or the build fails.
- Stripe offers this only in certain countries. The page Take a payment in the CRM links to the list.

**Business cards with a chip.** Add contact, **Hold a card to the phone**. Chips with a contact, a phone number or an email address fill in the fields. Other chips say nothing that the app can use.

**Sharing from other apps.** Choose the app in the list Share of another app. Up to 5 files, 10 MB together. On the iPhone you then open the app yourself, because Apple does not let the list open it.

**Links** to your CRM open in the app when the address is all yours, and after the fingerprint of step 8 and the Team ID of step 5 are saved. The CRM serves the two files that Google and Apple look for.

## 7. Build the apps

You do not need a Mac.

1. Press **Download the project**. You get a ZIP file.
2. Make a **private** repository on github.com and upload the content, also the folder `.github`.
3. Add the secrets that `README.md` in the ZIP lists.
4. **Actions**, **Android**, **Run workflow**. After some minutes you can download a file that ends in `.aab`.
5. **Actions**, **iPhone**, **Run workflow**. The app shows up in App Store Connect under TestFlight.

GitHub charges for minutes in private repositories above the free share, and Mac minutes count more. Look at the [prices of GitHub](https://docs.github.com/en/billing/concepts/product-billing/github-actions) first.

Keep the Android upload key (`app.jks`) and its password in two safe places.

**What was tried by us:** making the project, installing its packages, adding Android and iPhone and filling in all names, icons and permissions (Capacitor 9.2.1). The Android code for calls, chips and sharing was compiled against Android 16 and the package of Twilio, with stand-ins for Capacitor and Firebase. The iPhone code was only checked for correct writing. **What was not:** the final builds, the two GitHub recipes, a real phone, a real call through Twilio, a real card and the reviews. They need the Android SDK, Xcode and your accounts. Plan some time with a developer for the first build. Capacitor 9 needs Xcode 27 or newer and iPhones with iOS 16 or newer.

## 8. Google Play

1. Play Console, **Create app**.
2. Fill in the store page. The texts are in `store/listing.md`, the pictures in `pictures/store`. Take the screenshots on a phone, with invented customers only.
3. Fill in **Data safety**. The answers are in `store/privacy.md`. Read them and change what is different for you.
4. Under **App access** give Google a test login that always works.
5. Upload the `.aab` file.
6. **Personal accounts made after 13 November 2023** must first run a closed test with [at least 12 testers for 14 days without a break](https://support.google.com/googleplay/android-developer/answer/14151465). Invite 15 to 20 people, in case some leave. After that you apply for production. Company accounts do not need this.
7. Send it to the review.
8. Play Console, **Test and release, App integrity**: copy the SHA-256 fingerprint into the CRM. Links then open in the app.

The Play Console also asks why the app may fill the screen and why it uses the microphone in the background. Answer: it is a phone for calls of the business ([rules of Google](https://support.google.com/googleplay/android-developer/answer/13392821)).

Google asks for a [recent Android version](https://support.google.com/googleplay/android-developer/answer/11926878) (API level 36 since 31 August 2026). The project uses level 37.

## 9. App Store

1. App Store Connect, **My Apps**, plus sign, **New App**, with the same app ID.
2. Fill in the page with the texts from `store/listing.md` and the privacy answers from `store/privacy.md`.
3. Test the app with TestFlight on a real iPhone.
4. Give Apple a test login, and paste `store/review-note.md` into the notes. It tells them what the app does that a web page cannot.
5. Send it to the review.

When Apple says no, read the number of the rule and answer in the same place. Common reasons:

- **4.2 only a web page:** show notifications, the lock and the camera in a short video.
- **4.2.6 template:** the account must belong to the company of the app.
- **5.1.1(v) deleting an account:** people find "Delete my account" on their profile page in the client app. Their login and access end at once, and your team gets a notice to delete the rest that does not have to be kept.
- **3.1.1 buying:** digital courses that are sold inside an iPhone app may need Apple's own payment. Do not sell courses inside the client app for the App Store.

## 10. Updates

Most changes need no new version. The app opens your CRM, so it is up to date by itself.

You need a new upload when the name, icon, colour or address changes, when the CRM gets new parts for the phone, such as the calls and cards of step 6, when a store asks for a newer version of Android or iOS, or when a new Capacitor comes out. Download the project again, put the files into the same repository and run the workflow with a higher version number.

After the first release, enter the two store addresses in the CRM. Your clients then see the buttons for the stores.

Pay Apple each year. When the membership ends, the app disappears from the App Store.
