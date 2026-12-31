# Exchange rates, Google Sheets, wallet cards: what you do outside the program

Everything here is built, but was only tested against copies of these services. Try each one with a small example first. Barcodes, link pages, click maps and animations need nothing from outside.

## Exchange rates

1. Open Agency settings, Exchange rates, and press "Fetch them every day".
2. Choose your main currency and a source. Both ready sources are free and need no key: Currency API (more than 200 currencies) and Frankfurter (rates of central banks).
3. If you pay a provider, choose your own address. Write `{base}` where the currency belongs and `{key}` where your key belongs. The answer has to be JSON with the rates by currency.

You can also type every rate yourself. The rates are for reports only. Invoices and payments never change.

## Google Sheets

1. Use the same Google app as for your other Google connections. Its client ID and secret are in Agency settings, Provider keys. The return address is `https://<your address>/oauth/back`.
2. In the Google Cloud Console, open that project and turn on **Google Sheets API**.
3. On the consent screen, add the scope `https://www.googleapis.com/auth/spreadsheets`. Google may ask you to have the app checked before people outside your company can use it.
4. In the client account, open Google Sheets and press Connect.
5. The first row of a sheet needs a title above each column. For "new row starts an automation" there has to be a column called Email or Phone.

## Apple Wallet

You need a paid Apple developer account, and your program has to run on an `https` address.

1. Open Agency settings, Wallet cards (or Wallet cards in one account), and press Set up at Apple Wallet. Download the request.
2. In your Apple developer account, open Certificates, Identifiers and Profiles. Under Identifiers, add a **Pass Type ID**, such as `pass.com.yourname.cards`.
3. Choose it, press Create Certificate, upload the request and download `pass.cer`.
4. From Apple's page with its own certificates, download **Worldwide Developer Relations G4** (`AppleWWDRCAG4.cer`).
5. Upload both files. The program checks that they belong together and shows until when the certificate is valid.

Make a new certificate before the old one ends. The program warns you.

## Google Wallet

1. Open the Google Pay and Wallet Console and make an issuer account. Copy the **issuer ID**.
2. In the Google Cloud Console, turn on **Google Wallet API**, make a service account and download its key as JSON.
3. In the Wallet Console, under Users, add the email address of the service account as a developer.
4. In the program, open Wallet cards, Google Wallet, type the issuer ID and upload the JSON file.
5. For accounts with health data, write down the agreement with Google first. Without it no card goes to Google.
5. Google checks a new issuer account. Until then only the test accounts that you add there can save cards.

## Good to know

- Open one card on a real iPhone and one on a real Android phone before you offer them to customers. This could not be tried here.
- The buttons are plain buttons. Apple and Google have official button pictures with their own rules; they are not part of the program.
- Animations: export them as Lottie JSON. Files that end in `.lottie` do not work.
