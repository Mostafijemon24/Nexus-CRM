# AI companies and videos: what you do outside the program

Checked on 31 December 2026. Prices and rules of these companies change, so look at their pages before you pay.

## 1. Get a key

You need one company to begin. A second one is useful as a reserve for the day the first is down.

| Company | Where the key is made | Good to know |
|---|---|---|
| Anthropic (Claude) | platform.claude.com, API keys | Does everything here, also web search and connected programs (MCP) |
| OpenAI | platform.openai.com, API keys | Texts, pictures, writing down calls |
| Google Gemini | aistudio.google.com, Get API key | Texts, pictures, films |
| OpenRouter | openrouter.ai, Keys | One key for many companies, tells its prices itself |
| Mistral | console.mistral.ai, API keys | Company in France. You enter the prices |
| DeepSeek | platform.deepseek.com, API keys | Company in China |
| Groq | console.groq.com, API keys | Very quick |
| Runway | dev.runwayml.com, API Keys | Films only |

1. Make an account and add credit there. Most keys do nothing without credit.
2. Make a key and copy it. It is shown only once.
3. In the CRM open **Settings, AI** (one client) or **Agency, AI key and limits** (all clients).
4. Press **Connect**, paste the key. The CRM tries it at once.
5. Choose the model under **Models and limit**, press **Save**, then **Try the model**.

Set a limit at the company too. The limit in the CRM counts with the prices that stand in the CRM. If the company changes a price, correct it under **Models and prices**.

## 2. A model server of your own

It works with Ollama, LM Studio, vLLM and every server that speaks like OpenAI.

1. Start the server with a model that can use tools. Agents need tools.
2. If it stands inside your own network, write `AI_PRIVATE=on` in `.env` and run `docker compose up -d`. **This lets every account of the platform reach addresses inside your network.** Leave it off when strangers use your platform.
3. The CRM runs in Docker, so `localhost` means the container, not your server. Use the address of the machine in your network, for example `http://192.168.1.20:11434/v1`. Ollama has to listen on that address: start it with `OLLAMA_HOST=0.0.0.0`, and close the port to the internet with your firewall.
4. In the CRM press **Connect** at **Own model server**, then open **Models and prices** and add your models. Enter 0 as the price when it costs nothing.

## 3. Videos

- **Films by AI** need a key of Google Gemini or Runway. The price stands on the screen before you start. OpenAI has closed its video service, so it is not offered.
- **Videos from your own pictures, words and music** need no AI company. They need the program ffmpeg, which is part of the server image. After an update from an older version run `docker compose up -d --build` once.
- **Cut and join films** (creator studio) shortens films from the media library, puts up to ten in a row and lays a title and a logo on top. It needs only ffmpeg. The finished film may have up to five minutes.
- **A voice** needs a key of ElevenLabs (**Settings, AI and channel providers**).
- Putting a video together uses the processor of your server for a minute or more. They are made one after the other.
