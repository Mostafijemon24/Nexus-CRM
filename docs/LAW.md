# Rules and access: what you do outside the program

Checked on 31 December 2026. This is no legal advice. The program helps you to follow the rules. It makes nobody "HIPAA compliant" or "certified". Ask a lawyer before you turn these parts on for a client.

## 1. Marketing calls and texts to the USA

1. Ask a lawyer whether you need a **registration as a telephone solicitor in Texas** (Secretary of State, form 3401, $200 for each place of business, $10,000 security, renewed each year). Since 1 September 2025 texts count too (SB 140). In November 2025 the state agreed in a settlement that texts to people who consented need no registration. An opinion of the attorney general that confirms it was reported by one company only. We could not check it.
2. Get access to the **national do-not-call list** yourself at telemarketing.donotcall.gov and load it again at least every 31 days.
3. In the client: **Settings, Compliance, Calls and texts**. Write down registrations, load lists, then turn the rules on. A new client with a time zone in the USA starts with them on. In older clients they are off until you turn them on.
4. The platform owner keeps the state rules up to date under **Abuse and limits, Calling rules**. Rules with the mark "Ask a lawyer" come from descriptions, not from the text of the law.

The program finds the state by the address, or else by the area code. People who moved keep their old number, so an address is safer.

## 2. Health data (HIPAA)

1. Ask each company that gets data for a **business associate agreement**: hosting, backup storage, Twilio, mail, AI, Google. Not every company signs one, and some do it only in a larger plan. We did not check who does.
2. Write each one down under **Settings, Compliance, Health data, Agreements**. Without it the company gets no data, or you are warned, as you choose. The AI stays off without one.
3. Everybody on the team needs two-step login or a passkey first.
4. Do the points of the **Checklist** and train the team. No program can do that.

## 3. Privacy requests

Put the link from **Settings, Compliance, Requests** into your privacy notice. Time to answer: Europe one month (two more if you tell the person in time), California and Texas 45 days (45 more once). For medical records in the USA it is 30 days. A rule of 19 November 2026 makes it 15 days from July 2027.

When a person is deleted, invoices, payments and logs stay without the name, because tax law and the proof of consent ask for them. Backups that exist already keep the person until they run out.

## 4. Login of the company (single sign-on)

Set it up under **Agency, Company** (whole agency) or in the client under **Settings, Compliance, Single sign-on**. The program shows the address to enter at the provider.

| Provider | What you make there | What you copy to here |
|---|---|---|
| Google Workspace | Google Cloud console, OAuth client, web application | Client ID, secret |
| Microsoft Entra ID | App registration, client secret | Directory ID, client ID, secret |
| Okta | App integration, OIDC, web application | Address (https://company.okta.com), client ID, secret |
| SAML 2.0 | Application with the two addresses shown here | The metadata (XML) |

Then confirm your domain with the DNS entry, test the login, and turn it on. Before you make everybody use it, choose an owner who can still log in with a password, for the day the provider is down.

Passkeys belong to one web address. If you change your domain, everybody has to add them again.

## Sources

**Texas:** [SB 140, text](https://capitol.texas.gov/tlodocs/89R/billtext/html/SB00140F.htm), [Secretary of State, questions](https://www.sos.state.tx.us/statdoc/faqs3400.shtml), Business & Commerce Code 301.051, 302.051 to 302.106. Attorney general's opinion, reported only: [Attentive](https://www.attentive.com/blog/sms-compliance-texas-amendments)
**USA:** [47 CFR 64.1200](https://www.ecfr.gov/current/title-47/section-64.1200), [quiet hours and consent, 2026](https://www.nixonpeabody.com/insights/alerts/2026/05/13/a-loud-decision-on-tcpa-quiet-hours), [new rule on taking consent back](https://www.federalregister.gov/documents/2026/10/26/2026-21821), [list every 31 days](https://telemarketing.donotcall.gov/faq/faqbusinessforsplashpage.aspx), [18 and 3 months for customers](https://www.ftc.gov/system/files/ftc_gov/pdf/P034305-2025-DNC-Report-to-Congress.pdf)
**States:** the source stands with each rule in the program.
**Health data:** [45 CFR 164](https://www.ecfr.gov/current/title-45/part-164), [HHS on cloud services](https://www.hhs.gov/hipaa/for-professionals/special-topics/cloud-computing). The planned new Security Rule was not final on the day we looked.
**Privacy:** [GDPR article 12](https://www.legislation.gov.uk/eur/2016/679/article/12), [article 33](https://gdpr-text.com/en/read/article-33/), [California 1798.130](https://california.public.law/codes/civil_code_section_1798.130), [Texas 541.052](https://codes.findlaw.com/tx/business-and-commerce-code/bus-com-sect-541-052/)
**Login:** [Google](https://developers.google.com/identity/openid-connect/reference), [Microsoft](https://learn.microsoft.com/entra/identity-platform/id-tokens), [Okta](https://developer.okta.com/docs/concepts/auth-servers/)
