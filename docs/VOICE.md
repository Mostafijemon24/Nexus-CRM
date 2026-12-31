# Sound service for calls

WhatsApp calls normally go straight between WhatsApp and the browser of your team. The sound service is an extra part of your server that the sound can run through. You need it for:

- AI agents that answer WhatsApp calls and call people over WhatsApp
- holding a WhatsApp call, passing it to a colleague, and talking with several people
- pausing the recording of a WhatsApp call
- AI that talks by itself (OpenAI or Google Gemini) on WhatsApp and on ordinary phone calls

Without it everything else works as before.

## Turn it on

1. Find the public IPv4 address of your server. Your hosting company shows it.
2. Open the file `.env` in the folder of the CRM and set these lines:

   ```
   COMPOSE_PROFILES=voice
   VOICE_URL=http://voice:3100
   VOICE_IP=203.0.113.10
   ```

   Put your own address in `VOICE_IP`.
3. Open the firewall for **UDP 40000 to 40119**, incoming. With `ufw`:

   ```
   sudo ufw allow 40000:40119/udp
   ```

   Many hosting companies also have a firewall on their website. Open the same ports there. Outgoing UDP must be allowed too.
4. Start it:

   ```
   docker compose up -d --build
   docker compose restart caddy
   ```

5. Look whether it runs. `docker compose ps` shows `voice` as healthy.

To turn it off, empty `COMPOSE_PROFILES` and `VOICE_URL`, run `docker compose stop voice` and then `docker compose up -d`.

## Use it

- **Hold and pass on:** Settings, WhatsApp, Calls, "Hold calls and pass them on". Each number has its own switch.
- **AI agent on WhatsApp:** Calls, AI calling agents, open an agent. Under "Phone and hours" choose the WhatsApp number and when the agent answers. Under "Instructions" choose how it hears and speaks.
- **AI agent calls somebody:** in an automation, step "AI agent calls", choose "Over WhatsApp". The person must have allowed calls, and the limits of WhatsApp count.

What an agent needs:

| Way | Keys |
| --- | --- |
| Step by step | Your AI key, Deepgram or OpenAI to understand people, and ElevenLabs, Deepgram or Google Gemini to speak |
| OpenAI talks by itself | Your AI key and an OpenAI key |
| Google Gemini talks by itself | Your AI key and a Google Gemini key |

Your AI key is always needed, also for the summary after the call. Each company charges your own account there.

## What WhatsApp does not allow

- A WhatsApp call may not be joined with the ordinary phone network. That is a rule of Meta. A call can go to a colleague in the browser, but not to a phone number. The team can end the call and call the person by phone instead.
- An AI agent must help with your own business. Meta does not allow a general assistant for any question.

## How large the server must be

Measured on a server with an Intel Xeon at 2.1 GHz. In each call one customer and one team member talked without a break:

| Calls at the same time | Processor | Memory of the service |
| --- | --- | --- |
| none | under 1 % of one core | about 175 MB |
| 10 | 50 % of one core | 194 MB |
| 20 | 82 % of one core | 207 MB |

The service uses one core. So keep one core free for 20 calls at the same time, and 300 MB of memory. More than 20 calls were not measured. Calls with an AI agent and calls with several people were not measured separately.

Each person in a call needs up to 2 UDP ports, so 120 ports are enough for 20 calls with three people each (WhatsApp counts as one of them). Leave `VOICE_CALLS` at 20, because one core cannot carry many more. On a smaller server choose less. When the limit is reached, new WhatsApp calls ring in the browsers of the team the direct way.

## When something is wrong

- **The call connects but nobody hears anything, or it ends after some seconds.** The UDP ports are closed, or `VOICE_IP` is not the public address. Check steps 1 and 3.
- **"The sound service does not answer".** Run `docker compose logs voice`.
- **The agent does not take the call.** Open the agent. What is missing is listed at the top.
- **An update** ends the calls that run at that moment. Update when it is quiet.

Only one sound service can run for one CRM.
