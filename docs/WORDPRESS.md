# WordPress hosting: websites on your own server

Your clients order a WordPress website in the CRM and it is ready in about a minute. It runs on your server, or on extra servers that you add. Hosting is off until you switch it on.

Connecting a website that already runs somewhere else needs none of this. That is under **Websites and forms, WordPress, Connect a website**.

## Part 1: switch it on (owner of the server)

1. **Room.** Each website may use up to 512 MB of memory and 5 GB of space, and the database for all of them up to 1 GB of memory. The CRM adds no more websites when the memory of the server is given away. A small server should not carry the CRM and many websites: use part 2.
2. **An address for the free websites.** Best is a separate domain, for example `yourcompany-sites.com`. Then nothing on a client website can touch the logins of your CRM, and a bad website does not harm the good name of your main domain. If you choose nothing, the address is `sites.` and the domain of your CRM.
3. **DNS.** At your domain provider add an A entry with the name `*` (for `*.yourcompany-sites.com`) that leads to the IP address of your server.
4. **Switch on.** On the server, in the folder of the CRM:

   ```
   ./scripts/wordpress-hosting.sh on yourcompany-sites.com
   ```

5. **Check.** Log in as the owner of the platform and open **WordPress hosting**. "This server" shows as connected after a minute.
6. **Limits.** Under **Limits** you set how many websites an account may have when its plan says nothing, and the memory and space of each. The number for each plan is in **Plans and pricing**. The price is the price of the plan: there is no separate price for each website.

Switch off with `./scripts/wordpress-hosting.sh off`. The websites go offline, but files, databases and backups stay. Switch on again and they come back.

## Part 2: more servers

A second server carries only websites. It needs Ubuntu, Docker with the compose plugin ([how to install it](https://docs.docker.com/engine/install/)), nothing else running on ports 80 and 443, and an address of its own such as `sites2.yourcompany-sites.com`.

1. DNS: add two A entries that lead to the new server, one for the address and one with `*.` before it.
2. In the CRM: **WordPress hosting, Add a server**. Type in a name and the address.
3. **Make the command**, copy it, and run it on the new server as root. It works once and for one hour. It installs the small service for the websites. If Docker is missing it stops: install Docker and make a new command.
4. After a few minutes the server shows as connected. New websites go to the server with the most room.

Treat the command like a password until it has run.

## Part 3: a new website (your clients)

1. Open **Websites and forms, WordPress, New site**.
2. Type in the name, the address, a user name and an email address. Choose the language and what to start with.
3. The password is shown **once**. Save it. If it is lost, make a new one under Settings of the website.

**Open admin** logs an admin of the account in without a password. The link works once and only for one minute.

The CRM adds its own small plugin to each website. Forms and the booking calendar of the CRM work on the website, and emails of the website are sent through the CRM.

### Own domain

1. On the website open **Domains, Add a domain**.
2. Make the DNS entries that the page shows, at the provider of the domain.
3. Press **Check**. New entries can take some hours.
4. Make it the main address. Links on the website are changed, and the free address leads to the new one. The certificate for https is made on the first visit.

### Work copy

**Create staging copy** makes a hidden second website where you can try things. It sends no emails, and search engines are asked to stay away. **Take over to the live website** offers two ways:

- **Design:** themes, plugins and pictures. Posts, orders and comments of the live website stay.
- **Everything:** the live website becomes exactly the copy. New orders and comments since the copy was made are lost.

A backup is made before both.

### Backups

- Each night, kept for 7 days. You can choose 1 to 60.
- By hand with **Back up now**, and before each update or change by itself. Those from before a change are kept for 7 days.
- Each one can be downloaded and put back.
- Backups stand on the **same server** as the website. If the server is lost, they are lost too. Connect a backup place under **Settings, Backups**: then each backup is also sent there, encrypted.

### Updates

By hand under **Plugins and themes**, or each night if you choose so in Settings. A backup is made before. If the website does not answer after the update, everything is put back and you get a notice.

The check only looks whether the start page answers. It does not see a broken contact form or a wrong layout, so look at the website after a big update.

### Moving in an existing website

- **With the plugin** (easiest): **Move in, Make the plugin**. Install the file on the old website and press the button there. The old website is not changed.
- **With a file:** upload an archive (zip or tar.gz) with the files and the database (.sql) of the old website.

Everything on the new website is replaced, after a backup. Look at the website under its free address first, and change the domain afterwards. A WordPress network (multisite) cannot be moved in.

### Deleting

The website goes offline at once. For 7 days you can bring it back. Then files, database and backups are deleted, also in your backup places.

## What a website costs your clients

If you resell, you can set a price for each website and month under **Agency, Reselling**. A client can have another price in **Agency, Accounts, Plan**.

- The price is in US dollars and is taken from the wallet of the client. It is not a part of the plan at Stripe.
- On the first day nothing is taken. The first month counts only the days that are left.
- Work copies are free. When a website is deleted, nothing is given back for that month.
- When the wallet is empty, no new website can be made. The websites that exist keep running, and the wallet goes below zero.

## Good to know

- **Not answering.** Each website is checked every 5 minutes. After two failed checks in a row there is a notice, and another one when it is back. The server of the websites checks them, and the CRM also opens each one over the internet like a visitor. The page of the website shows both. When the CRM runs on the same machine as the websites, this second look does not prove that the internet can reach the machine. If the whole server is down, the CRM shows it as not connected.
- **Space.** It is measured every 10 minutes. When a website is over its limit, its files can only be read until something is deleted. In the 10 minutes between, a website can go over its limit.
- **An account that is paused** has its websites stopped too. They come back with the account.
- **Files.** There is a file manager in the CRM instead of SFTP. The core of WordPress and `wp-config.php` cannot be changed there.
- **Emails** of a website are limited: 100 an hour and 400 a day. Newsletters belong in the CRM.

## How the websites are kept apart

- Each website has its own container, database, database user and network. It cannot reach the CRM, its database or other websites.
- Only one small service may use Docker. The CRM talks to it with signed requests from a fixed list. The internet cannot reach it on the main server. On an extra server only the signed address is open.
- A fence of firewall rules lets the websites reach the internet, but not your server or your private network.
- Whoever controls that small service controls the server. Keep the server up to date, and never open the Docker socket for anything else.
- All websites of a server share one database program and one Linux kernel. This is good separation, not the same as a server for each client. For clients with special demands, add a server only for them.
- A weak password or a bad plugin can still let somebody into one website. Keep plugins few and up to date.

## If something does not work

| What you see | What to do |
| --- | --- |
| The server shows as not connected | On that server: `docker compose --profile wordpress ps`, then `docker compose --profile wordpress logs hoster` (extra server: in `/opt/nexus-wordpress`, without the profile) |
| No certificate, the browser warns | The DNS entry does not lead to the server yet, or port 80 or 443 is closed |
| "There is no room for another website right now" | Lower the memory of each website under Limits, or add a server |
| An update failed | The reason stands under History of the website. The website is as before |
| Posts and pages do not appear in the CRM | The website needs an address that works from the internet. The CRM tries again by itself |
