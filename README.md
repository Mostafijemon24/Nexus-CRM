# Nexus CRM

An all-in-one CRM for agencies and their clients. It runs on your own server, under your own name.

**What works today (steps 1 to 9)**

- Three levels: platform owner, agencies, sub-accounts. Each agency has its own address, name, colour and logo, and can use its own domain.
- Logins with roles, invitations, password reset, two-step login and a list of devices.
- Contacts: search, tags, owner, notes, custom fields, CSV import and export, duplicate check, and deleted contacts can be brought back.
- Deals: any number of pipelines, a board to drag deals on, a list with filters, reasons for lost deals, export, and a forecast.
- Tasks with day, hour, priority, person and repeats, alone or for a contact or a deal.
- Calendars: opening hours, free time before and after, one free person, everybody together, or groups with seats. Nobody can be booked twice at the same time; the database itself refuses it.
- A public booking page for every calendar, in the visitor's time zone and in 11 languages, also inside another website. Customers change or cancel by themselves. Confirmations and reminders by email.
- A private link that shows bookings in Google Calendar, Outlook or on a phone (one way).
- Automatic daily backups, separate for the whole system, every agency and every sub-account. Encrypted and checked. Kept on the server and in Google Drive, Amazon S3, Cloudflare R2 or Backblaze B2.
- One inbox for text messages, email, calls and team notes, one conversation per person. Failed messages are shown with the reason and can be sent again. Messages can be planned, and answers can be saved as snippets.
- Text messages and calls over each sub-account's own Twilio, Telnyx, Plivo or Vonage account: calls in the browser, forwarding, voicemail, recording with a pause, hold, transfer, number pools, and a text message after a missed call. STOP and START are respected.
- Email over the account's own mailbox (IMAP and SMTP).
- A page and email designer: drag blocks and ready sections, 12 page and 12 email templates, phone and desktop view, earlier versions, split test, countdown, password, page numbers.
- A form builder: more than 30 kinds of fields, questions that depend on answers, calculation, scores, several pages, file upload, signature, booking inside a form, a spreadsheet of answers.
- Workflows drawn as steps: starts, waits, yes or no, split test, repeat, goal, text messages, emails, tasks, deals, webhooks. The database remembers every step, so a restart of the server neither loses a step nor does it twice.
- Email automation: a row of emails with the time between them, opened and clicked for each one.
- Campaigns: one text message or email to many people, at a steady pace, with a second subject to compare. Unsubscribe and STOP are respected.
- Email forwarding by rules, answers to key words in text messages, and a target for how fast customers get an answer.
- Forms and a booking button on a website made elsewhere (one line of code, or a WordPress plugin to download), and pages on a client's own domain.
- AI chat agents that answer on a website, by text message and by email: by themselves, or as a suggestion that a person sends. They look up free times, book and move visits, save details, start workflows and hand over to a person.
- AI phone agents that take missed calls or all calls, call people from a workflow, put callers through and write a summary.
- Knowledge for the agents: a website, files (PDF, Word, text), tables, questions and answers. Questions without an answer are collected for the team.
- A live chat for websites, with or without AI. The messages arrive in the inbox.
- Ask AI: a helper on every screen that sees only what the person may see and changes nothing until a button is pressed. First versions of forms, pages, emails and workflows from words, speech, a photo or a sketch.
- Every AI answer is one line in a ledger that nobody can change, with its price. Monthly limits for the agency and every account; the highest price of an answer is set aside before it is asked for.
- Invoices and estimates with taxes, discounts, tips, part payments, reminders and regular invoices. Customers pay by card or PayPal on a page with your logo, and can print it or save it as a PDF.
- Proposals and agreements, written from parts, signed on the phone by one or several people. A fingerprint of the text shows whether anything was changed after signing.
- Payment links, orders, subscriptions, products with stock, coupons, gift cards, a page for customers with everything they bought, and a code to scan for customers who stand in front of you. The money goes straight to the business; the CRM never holds it.
- Plans: an agency sells the CRM under its own name with free days, limits and parts that can be left out. The account is made by itself after the payment, with a ready set-up from a snapshot. The platform owner sells plans to agencies in the same way.
- Wallets: an agency pays for messages, calls and AI, and charges its clients with its own margin. Every use is one line in a ledger that nobody can change, and each day the total is compared with the bill of Twilio.
- White label: name, colour, logo, login page, sender of emails, menu, own links, own CSS.
- Licences for copies on other servers.
- Websites with a menu, a blog, a map for search engines and own redirects; funnels with an extra offer, split tests, surveys, quizzes, QR codes, countdown timers, brand boards and a media library. An existing WordPress website is connected with an application password.
- An online store with stock, delivery and digital goods; a restaurant with a menu, orders, table bookings and a screen for the kitchen; events with tickets that are scanned at the door; webinars.
- Courses with lessons that open one after another, quizzes, tasks and certificates; communities, a portal for customers, points, levels and rewards.
- Social posts for Facebook, Instagram, Google, LinkedIn, TikTok, YouTube, Pinterest, Threads, Bluesky and X; ads at Google and Meta; reviews and answers to them; video testimonials; partners with commissions; a check of the website for search engines and AI assistants.
- A help desk with tickets, targets for answers, a help centre and satisfaction surveys; projects, jobs at the customer's place, timesheets.
- Services, rooms and rentals with deposits, calendars in both directions with Google and Microsoft, goals, commissions, sales sequences, quotes that need approval.
- Companies, own record types, duplicates, bulk actions with undo, lead scores, visitors of the website, team chat.
- A power dialer, call scripts, call menus ("press 1 for ..."), and summaries and scores of recorded calls. Managed agents that do a job in the background, a studio for agents, tests for agents, and MCP in both directions.
- Reports about where leads come from, own reports, ready-made automations, an API with its own reference, webhooks, installable apps, and news for the team.
- WhatsApp through Meta's official platform, Messenger and Instagram in the same inbox, with AI agents, campaigns and automations; WhatsApp templates and forms; calls over WhatsApp in the browser; comments and their private answers; lead forms in ads that become contacts. Each business connects its own accounts, and Meta approves them: see [docs/META.md](docs/META.md).
- The app on the phone: it is installed from the browser, opens without internet, and sends notifications. For the App Store and Google Play every agency gets a project with its own name and icon: see [docs/MOBILE.md](docs/MOBILE.md). For computers there is a real program too: see [docs/DESKTOP.md](docs/DESKTOP.md).
- A profile for every person, business and agency, with hours, days off, look, business card and public page.
- Protection against bots, password guessing and floods, with a check that asks no other company, automatic blocks and a security screen: [docs/SHIELD.md](docs/SHIELD.md).
- Video meetings, webinars and live lessons on your own video server: [docs/VIDEO.md](docs/VIDEO.md). AI agents on WhatsApp calls: [docs/VOICE.md](docs/VOICE.md).
- AI from several companies or your own server, and videos with AI: [docs/MODELS.md](docs/MODELS.md).
- QuickBooks, Xero, Shopify, WooCommerce, and expenses with receipts: [docs/BOOKS.md](docs/BOOKS.md). Cards in person with readers of Stripe and Square.
- WordPress hosting for clients: [docs/WORDPRESS.md](docs/WORDPRESS.md). More ad networks and directories: [docs/ADSX.md](docs/ADSX.md).
- Support access, browser extension, tours, letters, domains, spam callers and brand watch: [docs/MORE2.md](docs/MORE2.md).
- Privacy requests, protection for health data, calling rules of the USA, passkeys and single sign-on: [docs/LAW.md](docs/LAW.md). This helps to follow the rules, but it is no legal advice and no certificate.
- Audit log. 11 languages, right to left included. Light and dark. Phone and desktop.

What needs an account or an approval from somebody else (Meta, Apple, Google, Twilio, Stripe) works only after you have it. The guides say how.

**Install:** [INSTALL.md](INSTALL.md) (English) or [INSTALL.bn.md](INSTALL.bn.md) (বাংলা).

## For developers

Node.js 22 (TypeScript runs without a build step), Fastify, PostgreSQL 17 with row level security, plain JavaScript in the browser.

| Folder | What is inside |
|---|---|
| `db/` | database changes, applied once each in order |
| `server/` | the API, the worker for backups, messages and mailboxes, one file per area in `routes/` |
| `server/pay/` | invoices, documents, plans, wallets, licences; `stripe.ts` and `paypal.ts` are the only places that talk to them |
| `server/people/`, `selling/`, `talk/`, `sites/`, `shop/`, `members/`, `grow/`, `care/`, `report/`, `agencies/` | one folder for each part of the product. `mods/` tells the program what each of them adds: tables for the backup, steps of automations, notices, background work |
| `server/meta/`, `meta-wa/`, `meta-call/`, `meta-social/` | WhatsApp, Messenger, Instagram; `meta/graph.ts` is the only place that sends for them |
| `server/carriers/`, `line/`, `voice-bridge/`, `wavoice/`, `rooms/` | phone companies, numbers, live sound, video meetings |
| `server/books/`, `native/`, `wphost/`, `adsx/`, `models/`, `law/`, `profile/`, `bits/`, `ends/` | accounting and shops, card readers, WordPress hosting, ad networks, AI companies, rules and access, profiles, smaller parts |
| `desktop/` | the program for Windows, Mac and Linux |
| `server/mobile/`, `mobile/` | notifications, and the project for the app stores |
| `server/ai/` | agents, knowledge, prices and limits; `client.ts` is the only place that talks to the AI service |
| `web/` | screens, styles, fonts, translations in `js/lang/` |
| `scripts/` | restore the whole system, open a backup file by hand, give a login back on a server without email (`reset-login.ts`) |
| `test/` | automatic tests: `npm ci && npm test` (needs a PostgreSQL in `TEST_ADMIN_URL`) |

Rules that keep client data apart: the web server uses the role `nexus_app`, which can never skip row level security, and every query runs inside `tx()` with the present agency and account. A new table with client data needs a policy in `db/` and an entry in `PARTS` in `server/backup/engine.ts` or under `parts` in its file in `server/mods/`, otherwise it is not in the account backups.

`node tools/strings.mjs web/js/lang/bn.js` lists text that has no translation yet.
