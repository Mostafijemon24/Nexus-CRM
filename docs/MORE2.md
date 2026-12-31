# Support access, browser extension, tours, letters and more

## Support access
**Agency settings → Support access.** An owner first gives this right to a person of the agency. That person then opens the login of somebody in a client account: with a reason, for at most one hour, after typing the password again. A bar stays on the screen. Every action is in the audit log under both names. Accounts in health mode must allow it first, and only an admin who does not also work for the agency can do that. An admin whom the agency invited, made an admin or gave a link for a new password less than 7 days ago cannot do it yet: another admin of the account has to, or the 7 days have to pass. Paying money back, sharing reports and changing which news somebody gets stay closed during a visit.

## Browser extension
1. Open **My profile → Security → Browser extension** and press **Download the extension**. You get a ZIP with the name and icon of your agency.
2. Unpack the ZIP into a folder that stays where it is.
3. Chrome or Edge: open `chrome://extensions`, turn on **Developer mode**, press **Load unpacked** and choose the folder.
4. Make a code on the same profile page and type it into the extension. You can end this connection there at any time.

Firefox keeps an extension only when Mozilla has signed it. Upload the ZIP at addons.mozilla.org (it can stay unlisted). To offer it in the stores of Google and Microsoft you need a developer account there.

## Tours and hints
**Websites and forms → Tours and hints.** They use the website script that is already on your page. Build a tour, pick the places on your own page, and turn it on.

## Services with your own key
Each company charges your account there. Connect it on the screen where you use it, or under **Settings → Integrations**.

| For | Company | Where the key is | Good to know |
| --- | --- | --- | --- |
| Letters and postcards | Lob | Settings, API keys | A key with `test_` prints nothing. The sender must be in the USA. Enter the prices of your plan once. |
| Company facts | People Data Labs | Start page | One credit for each company that is found. |
| Spam callers | Twilio | No new key | Install one add-on in the Twilio Marketplace: Nomorobo Spam Score, Marchex Clean Call or Ekata Phone Valid. Turn it on for incoming voice calls. |
| Buying a domain | DNSimple | Account, Access tokens | Take a token of the account, not of a person. |
| News about a name | Tavily | Start page | Each search uses credits. |

## Speaking instead of typing
Chrome, Edge and Safari can turn speech into text themselves. In other browsers, and always in health mode, the sound goes to Deepgram or OpenAI with the key of the account.
