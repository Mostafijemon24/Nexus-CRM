# Install on a VPS

You need a VPS with Ubuntu 24.04, at least 4 GB of memory (more for recording video meetings or hosting WordPress websites), and a domain. Nothing else may use ports 80 and 443 on that server.

1. **DNS.** Where you bought the domain, add two A records that point to the IP address of the VPS. For `crm.yourcompany.com` they are named `crm` and `*.crm`. The second one gives every agency its own address. Add no AAAA records: the server answers on IPv4, so that every visitor can be told apart.
2. **Docker.** Log in to the server and install it:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
3. **Files.** Copy the ZIP to the server, unpack it and open the folder:
   ```bash
   unzip nexus-crm.zip && cd nexus-crm
   ```
4. **Start.** This makes all passwords and starts everything. The end shows your address and your setup code.
   ```bash
   ./install.sh crm.yourcompany.com
   ```
5. **First login.** Open the address, type the setup code and make your own login.
6. **Keep `.env` safe.** Copy the file `.env` to a place outside the server. Do the same with the recovery key: Backups, Safety, Show recovery key. Without these two a backup is of no use.

## Email (recommended)

Invitations, password resets, booking confirmations and reminders, and backup warnings need it. Fill in `SMTP_URL` and `MAIL_FROM` in `.env`, then run `docker compose up -d`. Without it, the CRM shows you each link so that you can send it yourself.

## Calls, text messages and client mailboxes

Nothing to do on the server. Each sub-account connects its own Twilio account under Settings, Phone and SMS, and its own mailbox under Settings, Mailbox. The steps are on those pages. The CRM must be open to the internet at its https address, because Twilio delivers calls and messages there. Do not change `BASE_DOMAIN` later: the numbers at Twilio point to it. After a change, remove each number in the CRM and add it again.

A mail server inside your own network is refused for safety. If you really use one, put `MAIL_PRIVATE=on` in `.env`. An AI model server inside your own network needs `AI_PRIVATE=on`, see [docs/MODELS.md](docs/MODELS.md).

## AI

Nothing to do on the server. The AI is Claude by Anthropic, and you use your own key. Make an account at platform.claude.com, add some credit under Billing, and make a key under API keys. Then paste it in the CRM: under AI in the agency for all clients together, or in one sub-account under Settings, AI. Anthropic charges you directly.

- Set the monthly limit first. It starts at 20 dollars. When it is reached the AI stops, and agents hand over to a person.
- The best model (Claude Opus 5.6) needs Anthropic to keep the texts for 30 days. If your agreement does not allow that, choose Claude Opus 5.5.
- When a model declines an answer for safety reasons, another Claude model may answer in its place. The ledger shows which one did.
- Phone agents use the sub-account's Twilio number. In many countries people must be told that they talk to an AI, and must agree before an AI calls them. Ask a lawyer in your country before you let it call people.

## Payments

Nothing to do on the server. Money never passes through the CRM: it goes from the customer to the Stripe or PayPal account whose key is connected.

- **A business that wants to be paid:** Payments, Providers and settings, in its sub-account. Stripe needs the secret key (Stripe, Developers, API keys). PayPal needs the client ID and the secret of an app with live access. Subscriptions work only with Stripe.
- **An agency that sells plans:** Plans and reselling, Connect Stripe. This is the agency's own Stripe account.
- **You, as the platform owner:** Plans and pricing, Connect Stripe. In Platform settings you decide whether agencies need a paid plan.

Begin with test keys (`sk_test_`). Every page then says that no real money moves. Pay with the card 4242 4242 4242 4242, then connect the live key. The CRM must be open to the internet at its https address, because Stripe reports payments there.

- Which taxes you must charge, and what an invoice must show, depends on the country. Ask your tax adviser.
- A signature in the CRM is a simple electronic signature. Some contracts, for example about land, need another kind.
- When you resell messages and calls, the prices come from Twilio some minutes after each one. The days are compared once Twilio has finished counting.

## Licences

Only for a copy that was bought from somebody: put `LICENCE_KEY` and `LICENCE_SERVER` in `.env`. It asks the seller's server once a day. If no answer comes for 7 days, everything can still be read, but not changed. If you sell copies yourself, make the keys under Licences.

## Pages on a client's own domain

Nothing to do on the server. The client adds the domain in the CRM under Settings, Page domains, and puts the two records shown there at the company where the domain was bought (`CNAME` and `TXT`). After "Check now" the page opens there with its own certificate. A domain without `www` often cannot have a `CNAME`; use `www` and forward the short address to it.

## Emails to many people

Campaigns and automations send through the mailbox of the sub-account. Normal mailboxes allow only a few hundred emails a day; ask the provider for the limit and set the pace below it. For more, enter the SMTP details of a sending service as the mailbox. Set up SPF, DKIM and DMARC for the domain, otherwise the emails end up as spam.

## Google Drive for backups

1. In [Google Cloud Console](https://console.cloud.google.com), make a project and turn on **Google Drive API**.
2. Set up the consent screen with only the scope `drive.file`, and publish the app. In test mode Google ends the connection after 7 days.
3. Make an **OAuth client ID** of the type *Web application* with this redirect address: `https://crm.yourcompany.com/oauth/google`
4. Put the ID and the secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then run `docker compose up -d`.
5. In the CRM: Backups, Where it is kept, Google Drive, Connect.

Files above 8 MB, such as videos, stand beside the database. When a place is connected they are encrypted and copied there once each, and fetched again when an account is restored. Without a connected place they exist only on the server.

## Other services: social posts, ads, reviews, calendars

The sign-in at Google, Microsoft, Meta, LinkedIn, TikTok, X, Pinterest, Threads and Slack needs keys of your own program there. Enter them once for everybody as platform owner under Providers, or as an agency under Provider keys. The page shows where to make each one. Redirect address for all of them: `https://crm.yourcompany.com/oauth/back`

Most of these companies review your program before people outside your own team can connect. That takes days or weeks, so apply early. Until then only the test users you name there can connect.

## WhatsApp, Facebook and Instagram

Meta has to approve your business first. Follow [docs/META.md](docs/META.md) step by step. Your CRM must be reachable on an address with https.

## The app on the phone

Nothing to install on the server: open the CRM on the phone and add it to the home screen. For the app stores see [docs/MOBILE.md](docs/MOBILE.md).

## Video meetings

`./install.sh video` starts an own video server for meetings and webinars, `./install.sh video recording` also the recorder. Address, ports and size of the server: [docs/VIDEO.md](docs/VIDEO.md).

## Extra parts, switched on when you need them

The CRM runs without them. Each one has its own guide.

| What | How | Guide |
|---|---|---|
| Video meetings and live lessons | `./install.sh video` | [docs/VIDEO.md](docs/VIDEO.md) |
| AI agents on WhatsApp calls | `./install.sh voice <IP of the server>` | [docs/VOICE.md](docs/VOICE.md) |
| WordPress hosting | `./scripts/wordpress-hosting.sh on` | [docs/WORDPRESS.md](docs/WORDPRESS.md) |
| Program for Windows, Mac and Linux | built at GitHub | [docs/DESKTOP.md](docs/DESKTOP.md) |

Telnyx, Plivo and Vonage: [docs/CARRIERS.md](docs/CARRIERS.md). QuickBooks, Xero and shops: [docs/BOOKS.md](docs/BOOKS.md). Health data and calling rules: [docs/LAW.md](docs/LAW.md).

## Media storage

`MEDIA_QUOTA_MB` in `.env` is the room for each account (2048 without an entry), `MEDIA_FILE_MB` the largest single file (200). Look at the free disk space before you raise them, then run `docker compose up -d`.

## PDF files

Invoices, documents, tickets, certificates and reports become PDF files in the container `pdf`. It starts with the rest, has no way to the internet or to the database, and may use 700 MB of memory, only while a file is made. The first build loads a browser and fonts for all languages and takes some minutes. To do without it, write `PDF_URL=` in `.env`, run `docker compose up -d` and `docker compose stop pdf`: the pages can still be printed from the browser.

## Keep the server safe

The containers have no rights they do not need, the database is in a network of its own, and passwords are made at random. The server around them is yours to look after:

1. **Login to the server.** Use SSH keys, then turn off passwords (`PasswordAuthentication no` in `/etc/ssh/sshd_config`). Try the key in a second window first, so that you do not lock yourself out.
2. **Firewall.** Open only 22, 80 and 443 (443 also for UDP), plus the ports of video and voice when you use them. Do it in the control panel of your hosting company. `ufw` on the server does not hold back ports that Docker opens ([Docker](https://docs.docker.com/engine/network/packet-filtering-firewalls/)).
3. **Updates of the server.** Ubuntu puts in security updates by itself, but does not restart by itself ([Ubuntu](https://ubuntu.com/server/docs/how-to/software/automatic-updates/)). Restart once a month, or when `/var/run/reboot-required` is there.
4. **Updates of the containers.** Run `./install.sh update` once a month. It also fetches the fixes of the system inside them. Database, web server and Node.js have a fixed version that changes with a new version of the CRM.
5. **Disk.** Files, recordings and most of the database are not encrypted one by one. Choose a disk that the hosting company encrypts, above all with health data.
6. **Who may use Docker** on the server can do everything on it. With WordPress hosting this is also true for the container `hoster`. For health data, put websites on another server.

### A new master key

`MASTER_KEY` in `.env` closes saved logins, backup keys and protected health fields. Change it when somebody who knew `.env` has left:

```bash
./scripts/new-master-key.sh
```

The CRM stops for a minute or two. If anything fails, the old key comes back. Copy the new `.env` to your safe place. After some weeks run `./scripts/new-master-key.sh finish`, which throws the old key away. Links in older emails, for example to unsubscribe, stop working then. It refuses while something still needs the old key.

A copy of the whole system needs the key from its own time. Keep that old `.env` as long as you keep such copies. After putting one back, write the old key into `MASTER_KEY_OLD` and run `./scripts/new-master-key.sh again`.

This changes only the master key. If somebody saw `.env`, change the other passwords in it as well, and the keys at Twilio, Stripe and the others.

## Updating

Replace the files with the new version, keep `.env`, and run:

```bash
./install.sh update
```

Make a backup of the whole system first. From 0.8 to 0.9 a new container (`pdf`) is built, so it takes longer and needs a few GB of free space.

## Put the whole system back

Download the copy (`.nxb`) from your cloud to the server. On a new server, first install with your **old** `.env` in the folder. Then:

```bash
./scripts/restore-system.sh copy.nxb
```

It asks for the recovery key. The present database is kept as `nexus_old`. One agency or one sub-account is restored inside the CRM, without the server.

## Good to know

- Account backups hold all messages and files. They do not hold the logins of Twilio and the mailbox (connect them again in a restored copy) or call recordings, which stay at Twilio. A restored copy never sends messages that were waiting, and its automations are off until you turn them on.
- Certificates come from Let's Encrypt, which gives at most 50 new ones per domain each week. Do not add more than about 45 new agencies in one week.
- See what happens: `docker compose ps` and `docker compose logs -f app worker`
