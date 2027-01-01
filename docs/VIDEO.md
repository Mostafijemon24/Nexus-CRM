# Video meetings and webinars on your own server

The facts about LiveKit were read on December 31, 2026 in its [program](https://github.com/livekit/livekit), its [recorder](https://github.com/livekit/egress) and its [documentation](https://docs.livekit.io). LiveKit is open source (Apache 2.0) and costs no license fee.

## 1. Choose where the video runs

| | What it means |
| --- | --- |
| On the CRM server | No other company. You need a server with enough power and data traffic. |
| On a second server of yours | The CRM stays fast when many people meet. You install LiveKit there yourself. |
| [LiveKit Cloud](https://cloud.livekit.io) | Another company runs it. Look at its prices before you start. |

An agency or an account can also use its own video server. The platform does not have to offer one.

## 2. Turn it on, on the CRM server

1. At your domain company, make an A record for `video.` in front of your CRM address, for example `video.crm.yourcompany.com`, that leads to the same server. A star record (`*.crm.yourcompany.com`) covers it already.
2. Open these ports in the firewall of the server **and** in the control panel of your server company:

   | Port | For |
   | --- | --- |
   | 443 TCP | Signing in to the meeting. Open already. |
   | 7882 to 7892 UDP | Pictures and sound. The normal way. |
   | 7881 TCP | Pictures and sound when a network blocks UDP. |
   | 3478 UDP | A detour (TURN) for difficult networks. |

3. Run this in the folder of the CRM:
   ```bash
   ./install.sh video
   ```
   It makes the keys, writes them to `.env` and starts the video server. Running it again keeps the keys.
4. Log in as the platform owner, open **Video server** and press **Test**.
5. Start a meeting and join it from a phone **on mobile data, not on your Wi-Fi**. This is the only test that shows that the ports are open.

To use another address, write it in `.env` at `VIDEO_DOMAIN` and run the command again. To turn everything off: `./install.sh video off`. Each run sets exactly what you name: for recording and the way through port 443 together, write `./install.sh video recording 443`.

## 3. Recording

```bash
./install.sh video recording
```

This adds the recorder and a small helper (Redis). Then turn on **Meetings can be recorded** on the screen **Video server**, and again in the settings of each account that wants it.

- The recorder opens each meeting in a browser of its own. LiveKit counts about 3 processor cores for one recording and asks for at least 4 cores. Plan a separate server if you record often.
- The recorder needs the right `SYS_ADMIN` in Docker. Without it, its browser cannot start.
- Everybody reads a notice before they join and sees a sign while a recording runs. Some countries ask for more than that. Ask a lawyer.
- Files are kept in the Docker volume `video` for as long as the account chooses. They are also sent, encrypted, to the backup places that are connected in **Backups**, once each and within an hour. If a file is lost, a restore brings it back. Without a connected place there is no second copy.
- A transcript and a summary need an AI connection in the CRM. The transcript can not reliably say who spoke.

## 4. How big must the server be?

What counts is the traffic: everybody receives the picture of everybody else. LiveKit [measured](https://docs.livekit.io/transport/self-hosting/) this on a machine with 16 fast cores:

| Meeting | Processor | Data sent |
| --- | --- | --- |
| 100 people, all with camera | 65% | 2.75 GB each minute |
| 5 speakers, 990 viewers | 90% | 7.43 GB each minute |

These are old measurements of a big machine, not a promise for yours. We did not test large groups. Start with the limits on the screen **Video server** (25 people in a meeting, 200 viewers in a webinar), watch the load during a real meeting, then raise them. Check how much data traffic your server company includes.

One meeting always runs on one server.

## 5. Networks that block nearly everything

Some offices and hospitals let only port 443 through. This makes the meetings work there too, on the same server:

1. Make an A record for `turn.` in front of your CRM address, for example `turn.crm.yourcompany.com`, that leads to the same server. A star record covers it.
2. Run:
   ```bash
   ./install.sh video 443
   ```
   With recording: `./install.sh video recording 443`.

What it does: port 443 then serves two addresses. Calls for the `turn.` address go to the video server, everything else goes to the CRM as before. LiveKit calls this TURN/TLS.

- The normal Caddy cannot do this. The command builds Caddy with one more part, [caddy-l4](https://github.com/mholt/caddy-l4). It is made by the community and its authors still develop it and may change how it works. That is why this is off until you ask for it.
- The build needs a few minutes. For updates of Caddy, run the command again.
- To go back to the normal Caddy, run the command without `443`.
- A network that opens and reads encrypted traffic, or allows only known web addresses, can still block it.

We tested it with two browsers that were allowed to use only this way: picture and sound went through port 443, and the web pages worked on the same port. That was on one machine with a certificate made for the test, not on the internet. Test it from such a network before you promise it to anybody.

If you prefer the normal Caddy, run LiveKit on a second server with its [own installer](https://docs.livekit.io/transport/self-hosting/). It uses port 443 there. Connect that server as in step 6.

## 6. Another server or LiveKit Cloud

1. Copy the address (it begins with `wss://`), the key and the secret of the LiveKit project.
2. Enter them:
   - for everybody: platform, **Video server**, **Another server or LiveKit Cloud**
   - for one agency: agency, **Agency API keys**
   - for one account: **Calendar, Video meetings, Settings, Own video server**
3. The screen shows an address for messages. Enter it in LiveKit as a webhook, signed with the same key. Without it, the CRM does not learn who joined and when.
4. For recordings, also connect **Storage for video recordings** (S3 or compatible). The recorder puts the file there, and the CRM fetches it.

We tested our own server for real. LiveKit Cloud and the storage way were tested only against a stand-in, because they need an account.

## 7. Using it

- **Calendars and services:** turn on **Video meeting here**. Each booking gets its own room. The link is in the confirmation, the reminder and the calendar file.
- **Now:** Calendar, Video meetings, **Start now**. Or the camera button in the team chat, the contact page and the inbox.
- **Webinars:** turn on **Live on our own video server** in the webinar. Speakers are on stage, viewers only watch, ask, vote and raise a hand.
- **Communities:** an event can have a video room here.
- **Courses:** a lesson of the kind **Live lesson** has a date and a room of its own. Learners get an email a day before and an hour before, and the door opens 15 minutes early. Who was there long enough has finished the lesson. If the host records it, the video becomes the lesson afterwards.
- **Automations** can start when a guest joins, when a meeting has ended and when nobody came.
- A meeting counts as ended about 4 minutes after the last person left, so that a short break in the connection does not end it.
- **Groups:** the host presses **Groups**, moves people by hand or shares them out, sets a time and calls everybody back. A recording films the main room only.
- Blur of the background appears only on devices whose browser offers it.

## 8. When something does not work

| You see | Do this |
| --- | --- |
| "The video server does not answer" | `docker compose logs livekit` |
| People join but see and hear nobody | The UDP and TCP ports of step 2 are closed. |
| Works on Wi-Fi, not on mobile data | The same: a port is closed, or the server has no public address of its own. |
| The browser does not ask for the camera | The address must begin with `https://`. |
| The recording failed | `docker compose logs recorder`. Often too few processor cores. |
