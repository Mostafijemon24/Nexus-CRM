# WhatsApp, Messenger and Instagram: from zero to approved

Meta (the company behind the three) decides who may use its interfaces. The program is ready; the accounts, the business check and the review have to be done by you. This page is the order in which it works. Do WhatsApp last, after email, calls and payments run.

Which way fits you?

| You are | What you need | Review by Meta |
| --- | --- | --- |
| One business that answers its own customers | Your own Meta app, "Use my own Meta app" in Settings, WhatsApp | No. Meta gives access to your own accounts without App Review |
| An agency or platform whose clients connect their own accounts | One Meta app for all of them, "Connect with Meta" | Yes: Business Verification, App Review, and Access Verification for more than 10 new WhatsApp accounts in 7 days |

## Part 1: your own business

1. **Business portfolio.** Create one at business.facebook.com with the legal name, address and website of the business.
2. **App.** At developers.facebook.com choose My Apps, Create app, use case WhatsApp, and connect the portfolio.
3. **Number.** Add a phone number in WhatsApp Manager. It must be able to receive a text or a call for the code. A number that is used in the normal WhatsApp app has to be removed there first; a number in the WhatsApp Business app can keep running beside the CRM if it is connected with "Connect with Meta".
4. **Token that does not expire.** Business settings, System users, Add (role Admin). Assign your app with "Manage app". Give this user the WhatsApp account and also the messaging account: access to one does not give access to the other. Then Generate token, choose the app, expiry Never, and tick `business_management`, `whatsapp_business_management`, `whatsapp_business_messaging`. Copy the token at once; it is shown only once.
5. **Type it in.** Settings, WhatsApp, "Use my own Meta app": the ID of the WhatsApp Business account, the token, the app ID and the app secret (App settings, Basic). The program checks each value and sets the address for incoming news by itself.
6. **Way to pay.** Add a card in WhatsApp Manager, Payment settings. Meta charges for delivered messages, and since 1 October 2026 also for answers within the 24 hours. Without a card, businesses do not get these answers delivered.
7. **Try it.** Write to the number from your own phone. The message appears in the inbox.

## Part 2: an agency or platform for many clients

1. Do steps 1 and 2 of part 1 with your own company.
2. **Basic settings of the app.** App icon, category, privacy policy address, terms, and the address for deleting data. The program shows the address for deleting data next to the app keys.
3. **Keys.** Agency: Provider keys. Platform owner: Providers. Type in the app ID and the app secret, then press the button that sets the addresses for incoming news. If you want to do it by hand, the address and the verify word are shown there.
4. **Business Verification.** App dashboard, Use cases, WhatsApp, Customize, Tech Provider onboarding, Start verification. Have ready: registered name, address, phone, email, website, and a document that shows them.
5. **Configurations.** In the app under Facebook Login for Business, Configurations:
   - one of the kind "WhatsApp Embedded Signup". The ready template of Meta makes tokens that end after 60 days; if you choose it, clients have to connect again. Choose a token without an end where it is offered.
   - one for pages and Instagram with the permissions of the table below.
   Copy both configuration IDs to the same place as the keys. Under Settings of Facebook Login for Business add your domain to the allowed domains.
6. **Review.** Request Advanced Access only for what you use. Asking for more is a common reason to be refused. For every permission you need a written explanation and a separate screen recording. A screenshot is not accepted.

| Permission | What to show in the recording |
| --- | --- |
| `whatsapp_business_messaging` | Write a message in the CRM inbox and show the same message arriving in WhatsApp on a phone. For calls: a customer calls, the CRM rings |
| `whatsapp_business_management` | Make a template in Settings, WhatsApp, Templates and send it for approval. For calls: turn calls off and on and show the call button in the chat |
| `pages_show_list`, `business_management` | A page owner logs in with Facebook and chooses the page |
| `pages_messaging` | A person writes to the page, the CRM shows it, somebody answers |
| `pages_manage_metadata` | Turning messages on for a page |
| `pages_read_engagement`, `pages_read_user_content`, `pages_manage_engagement` | Comments: read, answer, hide |
| `instagram_basic`, `instagram_manage_messages` | The same as pages_messaging with an Instagram business account, also a message that the person takes back |
| `instagram_manage_comments` | Comments under an Instagram post: read, answer, hide |
| `leads_retrieval`, `ads_management` | A test lead of a lead form arrives as a contact |
| Human Agent (feature) | Why a person may need up to 7 days to answer |

   Give the reviewers a login: an agency address, email and password of a test account with sample data. Do not give them your own login.
7. **Access Verification.** After the review Meta asks what your company does with the data of others. Say that you provide software for businesses (Tech Provider).
8. **Switch the app to live** and connect the first client together with them.

Meta says that a review takes about 24 hours on average. Business Verification depends on the documents. Neither can be promised.

## Text for the explanation (change it so that it is true for you)

> Our customers are small businesses. They use our CRM to talk to their own customers in one inbox. A business connects its own WhatsApp Business account, Facebook page or Instagram account. Messages that people send to the business are shown to its team, and the team answers from the CRM. We do not sell the data, we do not use it for advertising of our own, and a business can delete it at any time or by disconnecting the account.

## Rules that the program keeps for you

- Free text goes out only within 24 hours after the last message of the person. After that only approved templates on WhatsApp.
- On Messenger and Instagram a person of your team can answer for 7 days if Meta has approved Human Agent. Automatic messages never use this.
- STOP turns the channel off for that person, and the time and wording are kept as proof.
- Ask for consent before you write first. Buying lists of numbers leads to a block.

## If something does not work

| What you see | What to do |
| --- | --- |
| "The sign-in at Meta has ended" | Connect again. With your own app: make a new token without expiry |
| Messages go out but nothing comes in | Settings, WhatsApp, press Refresh and look at the notes at the top. For an agency: press "Set the addresses at Meta" again, and see that the app is live |
| Error 200 or "no access" | The app has no Advanced Access yet, or the system user lacks the messaging account |
| A template is refused | The reason stands beside it. Change the text and send it again |
| Quality is low | Fewer promotions, only to people who asked for them. Answers still go out |
