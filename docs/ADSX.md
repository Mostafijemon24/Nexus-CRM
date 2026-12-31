# Ad networks, directories and TikTok messages

What the owner has to do once, outside this program. Everything here is built, but none of it was tried with real accounts yet. Test each part with one small campaign or one contact first.

The address for signing in (redirect address) is the same everywhere: `https://<your address>/oauth/back`.

## 1. New campaigns (Ad manager, New campaign)

| Network | What you need |
| --- | --- |
| Google Performance Max | The Google Ads sign-in and the developer token that the Ad manager already uses. |
| LinkedIn | A LinkedIn app with the product "Advertising API". The ad account must belong to a LinkedIn page. |
| TikTok | An app at TikTok for Business (business-api.tiktok.com/portal) with access to ad accounts, campaigns, creatives, reports, pixels and events. Enter its app ID and secret under Agency settings, Provider keys. |

Every campaign is made paused. It costs nothing until somebody presses Start and confirms the amount.

Ads for Microsoft (Bing) are not made here. Microsoft Advertising can import Google campaigns by itself.

## 2. Results for ad networks (Ad manager, Results)

1. Choose who may be passed on: only people who agreed, or everybody who has not said no. Until you choose, nothing leaves the program. Ask a lawyer which one is allowed where your customers live.
2. Connect the network under Ad networks:
   - Google: "Google results and audiences". Turn on the Data Manager API in the Google Cloud project first. The scope `datamanager` needs Google's verification.
   - Meta: the sign-in for Meta ads is enough. Make a dataset (pixel) in the Events Manager first.
   - LinkedIn: "LinkedIn results". The app needs the product "Conversions API".
   - TikTok: the sign-in for TikTok ads is enough. Make a pixel or an offline event set in the Events Manager first.
3. Press "Add a result": for example a deal that is won, a booking or a payment.

Email addresses and phone numbers are turned into SHA-256 codes before they leave. Every happening is sent once, with a number of its own, so that the network does not count it twice. The click of an ad (gclid, gbraid, wbraid, fbclid, li_fat_id, ttclid) is kept for 90 days. When the question about cookies is on, it is kept only after a yes.

## 3. Audiences (Ad manager, Audiences)

Google and Meta use the connections above. In Meta, accept the terms for custom audiences in the Ads Manager once. LinkedIn needs a separate approval for its audiences API ("LinkedIn audiences"). Audiences follow your contacts every six hours: new people go in, and people who say no or are deleted go out.

## 4. LinkedIn lead forms

Connect "LinkedIn lead forms". The app needs the product "Lead Sync API". Answers come in about every ten minutes and stand under Lead forms in ads. Make the form itself in the Campaign Manager.

## 5. Directories (Listings, Update directories)

1. Fill in the address in parts.
2. For many directories at once you need a contract with Uberall or with Yext. Enter the key there. For Uberall also the number of the business.
3. The Facebook page uses the connection for messages. The Meta app needs `pages_manage_metadata`.
4. Foursquare and Yelp are only compared. Each needs a key of its own, and both can charge for it.
5. Bing Places and Apple Business Connect let only approved partners in. Use the file for Bing (compare its columns with the current template) and type the details in at Apple.

## 6. TikTok messages (Settings, Facebook and Instagram, TikTok)

1. In the same TikTok app, apply for the Business Messaging API. It is an open test and TikTok decides.
2. Enter the two addresses that the screen shows into the app: the one after signing in and the one for new messages.
3. Sign in with a verified business account. Accounts registered in the European Economic Area, Switzerland or the United Kingdom are not allowed. For the United States there is an extra review.

A person has to write first. After that 48 hours and up to 10 messages after each of their messages.

## Sources

Addresses and fields come from these official sources. They were read in December 2026.

- LinkedIn Marketing API documentation (learn.microsoft.com/linkedin/marketing), version 202611: campaign groups, campaigns, creatives, images, ad targeting, Conversions API, Lead Sync, DMP segments.
- Google Ads API v26 and Data Manager API v1: the discovery documents of Google.
- Meta for Developers: Conversions API (parameters, CRM), custom audiences, Page fields, Graph API versions.
- TikTok: the official SDK (github.com/tiktok/tiktok-business-api-sdk) and the help pages about the Business Messaging API. Details of the messages (webhook, sending, reading) were compared with the open source program Chatwoot.
- Uberall: its OpenAPI file. Yext: its official Go client. Foursquare: its official places server. Yelp: its official Fusion examples. Bing Places: the official SDK of Microsoft.

Not certain, look at these first when something is refused:

- LinkedIn: listing conversions by account (`conversions?q=account`), the permission for uploading pictures with `rw_ads` alone, and making a campaign directly as paused.
- TikTok: the exact form of the answer about pictures in a conversation.
- Bing Places: the column names of the file.
