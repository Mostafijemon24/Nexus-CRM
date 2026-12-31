# Telnyx, Plivo and Vonage for texts and calls

A sub-account can use Twilio, Telnyx, Plivo or Vonage, each with its own login. Several can be connected at the same time. One of them is **in use**: new texts and calls go out over it. Every number stays with its company, so answers go out from the number that the person wrote to.

Everything is under **Settings, Phone and SMS, Phone companies**. **Compare them** shows what each company can do, and why something is off.

The CRM needs a public https address. It makes the application, the message settings and the webhook addresses at the company by itself. You never paste an address there.

## Telnyx

1. Make an account at portal.telnyx.com and add money to it. Telnyx may ask you to verify the account before calls work.
2. Under **Account, Keys & Credentials** make an API key and copy it. It starts with `KEY`. On the same page copy the **Public Key**.
3. In the CRM press **Connect** at Telnyx, enter both and the country code of your numbers.
4. Add a number that you have there, or press **Buy a new number**.
5. A new account may call only the USA and Canada. For more countries open **Outbound Voice Profiles** in the Telnyx portal and add them to the profile that the CRM has made.

## Plivo

1. Make an account at console.plivo.com and add money to it. A trial account reaches only numbers that you have verified there.
2. Copy **Auth ID** and **Auth Token** from the first page of the console.
3. In the CRM press **Connect** at Plivo and enter both.
4. Add or buy a number.

With one line in a call list, answering machines are not noticed. With three lines they are.

## Vonage

1. Make an account at dashboard.vonage.com and add money to it.
2. Copy **API key** and **API secret** from the dashboard.
3. Open the **API settings**. Set the default SMS setting to **Messages API**, and copy the **Signature secret**.
4. In the CRM press **Connect** at Vonage and enter all three.
5. Add or buy a number.

Good to know:

- Hold, asking a colleague first, three people in one call, pausing a recording and AI phone agents do not work with Vonage. A call can be passed on.
- Vonage deletes recordings after 30 days. Download the ones that you want to keep.
- The phone in the browser uses the program of Vonage. It has a commercial licence, so the browser loads it from cdn.jsdelivr.net and only accepts the exact file that was checked. A firewall must allow this address.

## Texts to the USA

Phone companies in the USA block texts from normal numbers until your company and the reason for your texts are registered (A2P 10DLC). Press **Texts to the USA** at the company. For Telnyx and Plivo you see the state of the registration there. For Vonage look in its dashboard. Register before you send campaigns.

## Changing the company

1. Connect the new company and add a number.
2. Press **Use for new texts and calls**.
3. Keep the old company connected as long as people still write to or call the old number.

**Disconnect** takes the numbers of this company away here and puts back what they did before. They stay yours at the company. **Give back for good** in the settings of a number ends it at the company. Conversations always stay.

A number that moves from one company to another is moved in the portal of the new company. Only a move to Twilio can be started in the CRM.

## Agencies

Under **Phone and A2P, Other companies** connect the login of the agency once, then press **Connect** at a client. The agency pays the bill, and every client gets its own numbers. With **Resell** on, the price that the company tells for each text and call goes to the wallet of the client with your margin.

## When something does not work

- A red note at the company says what it answered. When a login stops working, the admins get a notice.
- The phone says **no connection**: the network must allow `rtc.telnyx.com`, `client.plivo.com` or the addresses `*.vonage.com`.
- Logins are not in backups. After bringing back a backup on a new server, connect the company again.
- Only an open browser rings. The phone app rings while it is closed only with Twilio.
