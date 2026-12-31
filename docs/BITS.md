# PDF files, iCloud, Google login for customers, old WhatsApp chats

What you do outside the CRM. Everything else is in the screens.

## PDF files

Nothing to do: the container `pdf` starts with the rest. See `INSTALL.md` to leave it out.

## iCloud and other calendars

1. Open account.apple.com, log in, and turn on two-factor authentication if it is off.
2. Under **Sign-In and Security**, open **App-Specific Passwords** and make one, for example with the name CRM.
3. In the CRM open **Calendar**, then **Your own calendars**, then **Apple iCloud**. Enter the Apple account address and this password, never the password of the account itself.
4. Choose the calendar for new bookings and the calendars whose times block yours.

For Nextcloud, Fastmail or another server take **Another calendar server (CalDAV)** with the address that the provider names. The address has to be reachable from the internet with https.

## Customers log in with Google

1. Use the Google project from the setup of the connections, or make one at console.cloud.google.com. Under **Google Auth Platform** set the name, the support address and **External**, and publish the app. The login asks only for name and email address.
2. Under **Clients** open the web client and add this redirect address: `https://YOUR-MAIN-ADDRESS/oauth/back`. One address is enough, also for customers on their own domains.
3. Put the client ID and the secret under **Keys** of the agency (or `.env`), if they are not there yet.
4. In the sub-account open **Client portal** and turn on **Log in with Google**.

The button is not shown inside the phone app, because Google does not allow its login page there. The code login works everywhere.

## Login code by WhatsApp

Turn on **Log in with a phone number** in **Client portal**. Under **Notices on WhatsApp** open **Login code**, make the template and wait until Meta approves it. Without it the code goes out as a text message.

## Old chats from the WhatsApp Business app

1. If the Meta app was set up before this version, open the keys of Meta, press **Meta settings** and set the app up once more. Two new kinds of news, `history` and `smb_app_state_sync`, are added.
2. Connect the number through the short way (**Connect with Meta**). In Meta's window choose the number of the app, and agree in the app to share the chats.
3. The chats of up to 180 days arrive by themselves. Progress is shown under **WhatsApp**, **Connection**. Meta can be asked only within 24 hours after connecting. Files come for the last 14 days, group chats do not come.
