# Protection against bots, password guessing and floods

The protection is on from the first start. You do not have to set anything up. This page explains what it does, what it cannot do, and how to put a large network in front of your server.

The facts about Cloudflare were read on December 31, 2026 in its [documentation](https://github.com/cloudflare/cloudflare-docs).

## 1. What the server stops by itself

| What happens | What the program does |
| --- | --- |
| One address asks far too often | It gets "One moment" (error 429) and a time to wait. Everybody else goes on as normal. |
| One white-label customer is attacked | Only the address of this customer gets slower. The others, and people who are logged in, have their own share. |
| Somebody guesses a password | After three wrong tries they wait 15 seconds, then 30, 60 and so on, up to 15 minutes. The real person on a device used before is not affected. |
| Somebody looks for weak spots (`/.env`, `/wp-login.php`, `/phpmyadmin`) | The address is blocked for 10 minutes, the second time for 3 hours, then for a day. |
| A program fills in forms, bookings, chats or logins | It has to solve a task that costs computing time. A normal browser does it in the background. |
| Advertising with many links | It waits under **Suspected spam**. No contact is made and no automation starts. |
| Many robots at once | **Under attack** turns itself on. Visitors see a short check page first. You get an email. |

Messages from payment and phone companies are never blocked by these rules.

## 2. Where you find it

- Platform owner: **Security** in the menu.
- Agency: **Agency settings > Security**.
- Account: **Websites and forms > Suspected spam**. Press **Not spam** and the answer is taken over as if it had just arrived.
- One form: **Form builder > After sending > Check for robots**.

Start with the list **What is still missing**. Each line has a button.

## 3. When you are locked out

1. Wait ten minutes, or use another connection, for example your phone without wifi.
2. The login page stays open even from a blocked address, a few tries at a time. The right password ends the block.
3. If nothing helps, log in to the server, go to the folder of the CRM and enter:

   ```
   docker compose exec app node server/shield/free.ts
   ```

   This takes **all** blocked IP addresses off the list. To free only one, put the address at the end of the line.
4. To turn everything off for a moment, write `SHIELD=off` in the file `.env` and enter `docker compose up -d`. Take it out again afterwards.

## 4. What the server cannot stop

A really large flood sends more data than the line of your server can carry. Then the line is full before this program sees anything. No program on the server can change that. It has to be stopped **before** the server:

- by the protection of your hosting company. Many have one. Ask them: "Is protection against DDoS attacks included, and is it on?"
- or by a network such as Cloudflare. Its free plan is enough to begin with.

## 5. Cloudflare in front, step by step

Read this first:

- **Addresses with two levels.** The free certificate covers `yourcompany.com` and `anything.yourcompany.com`, but not `agency.crm.yourcompany.com`. For agencies below `crm.yourcompany.com` you need the paid Advanced Certificate Manager, or a main domain that is used only for the CRM (`BASE_DOMAIN=yourcrm.com`, agencies at `agency.yourcrm.com`).
- **Large files.** The free plan allows uploads up to 100 MB.
- **Domains of your clients** that are not in your Cloudflare account still go straight to your server. They work, but Cloudflare does not protect them, and they show the address of your server.

Steps:

1. Make an account at Cloudflare and add your domain. Cloudflare shows two name servers. Enter them where you bought the domain.
2. Under **DNS** set the records of the CRM to **DNS only** (gray cloud) first. Check that the CRM still opens.
3. Under **SSL/TLS** choose **Full (strict)**. The server already has its own certificate.
4. In the CRM open **Security > Settings > In front of the server > Set up**. Choose Cloudflare. A long secret word is already filled in. Copy it. Do not save yet.
5. In Cloudflare open **Rules > Overview > Create rule > Request Header Transform Rule**. Choose all incoming requests. Then **Set static**, header name `x-nexus-edge`, and as value the secret word. Press **Deploy**.
6. Go back to the CRM and press **Save**.
7. In Cloudflare under **DNS** turn the records to **Proxied** (orange cloud).
8. Wait a minute, open the CRM and look at **Security > Settings**. It must say **The real addresses of visitors arrive.** Under **Blocked addresses** your own address must stand, not one of Cloudflare.
9. If the certificate of the server cannot be renewed later, turn the record to **DNS only** for a few minutes.

During an attack you can also turn on **Under Attack mode** in Cloudflare.

### Why the secret word matters

Cloudflare tells the server the address of the visitor in a line of the request (`CF-Connecting-IP`). Anybody can write such a line. The CRM believes it only when the request comes from an address of Cloudflare **and** carries your secret word. Other customers of Cloudflare do not know the word. Without both, the line is ignored.

If you forget the setup, nothing breaks, but all visitors look like one address. The screen then shows a warning.

### Another protection

Choose **Another protection** and enter the name of the header with the visitor's address, the addresses of the protection, and the secret word in `x-nexus-edge`.

If you use a proxy of your own instead of the Caddy that comes with the CRM, write its address as `TRUST_PROXY`, for example `TRUST_PROXY=203.0.113.5`. Only the last address in `X-Forwarded-For` counts.

## 6. Turnstile, hCaptcha or reCAPTCHA

You do not need them. If you prefer one, make the keys there and enter them under **Security > Settings > Service against robots**. Each agency can have its own. For reCAPTCHA choose version 2 with the checkbox. Visitors then load a program of that company, so name it in your privacy notice. When the service does not answer, the own check takes over.

## 7. What is stored

Addresses of wrong logins and blocks: up to 30 days. Counts by the hour: 60 days. Suspected spam: 30 days, and it is not in backups. The own check remembers nothing about visitors.
