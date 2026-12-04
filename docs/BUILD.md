# AUA runnable scaffold — start here

This branch is a foundation, not a finished production build. Keep the existing README handoff as source of truth. No artwork or credentials are bundled. 

## Run locally (Node.js 22+)

```sh
npm install
npm run check
npm test
npm start
```

Open http://localhost:3000 on your laptop. For a real multi-phone test, open the host page via the laptop's LAN IP (e.g. http://192.168.x.x:3000) on the same Wi-Fi; permit port 3000 in the firewall if necessary. The QR points to the host origin or PUBLIC_BASE_URL. Localhost is not reachable from a phone. An isolated venue Wi-Fi may block device-to-device access; use a trusted shared hotspot or a single long-running Node server with HTTPS. No Vercel/serverless deployment is configured: rooms are process-local and would not reliably survive separate invocations.

## Demo protocol

1. Host selects a bounded Athens destination and a display name. The server randomly claims one of 20 predefined sessions from `data/sessions.json`, returns that room code + QR, and registers the host as the first member.
2. Audience scans QR (in-app or phone camera) or types the four-letter code and a name. Multiple phones join the same server-side room. Anyone in the room can ask questions during POI windows to steer the driver.
3. Host starts. Intro plays, taxi progresses to each POI, driver speaks and captions show.
4. After each POI speech, a **30-second submission window** opens. Each passenger may send one 180-character question; once every passenger has asked, the window closes after 3 more seconds. Host can select one; otherwise first valid question is used. Questions remain private to host until read aloud. This is an explicit prototype interpretation of the requested timer.
5. The selected question is narrated in a passenger voice, then driver replies in character, then driving resumes. No question means automatic continuation. Arrival closes ride.
6. Only host plays audio; phones are second-screen controls. All guests see current captions. Host can skip speech. Reload currently resets the browser session; create a new room if needed.

## Configure real providers

Copy .env.example to .env; never commit secrets. Mock mode runs without any provider keys. Restart server after edits.

- Mapbox: MAPBOX_PUBLIC_TOKEN (public pk. token) for the GL map; MAPBOX_SERVER_TOKEN or public token for Directions API. Set actual SuiHub pickup coordinates using AUA_ORIGIN_LNG/LAT; default is explicitly illustrative central Athens, not verified SuiHub. The route has three prototype waypoints and preset destinations; replace with dynamic POI search in workstream B. Mapbox directions may fail and fall back to a schematic route.
- OpenAI: OPENAI_API_KEY and OPENAI_MODEL (default gpt-4o-mini; change to your project-enabled model). Server calls chat completions and falls back on error. No access to credits is assumed.
- ElevenLabs: ELEVENLABS_API_KEY, ELEVENLABS_DRIVER_VOICE_ID, optional ELEVENLABS_PASSENGER_VOICE_ID. The app and the driver are in Greek. The driver voice is the custom designed "AUA – Greek Taxi Driver" voice (voice ID `0241q9pbzjz7uD59OReq`, prefilled in `.env.example`); it lives in the team's ElevenLabs workspace, so the API key must come from that same workspace. Keep a multilingual model that supports Greek (default `eleven_multilingual_v2`; `eleven_v3` also works). The passenger voice is "Maria" from the ElevenLabs voice library, a young Athenian woman (voice ID `ZvNtavtkYB5WSlSIOcoj`, prefilled in `.env.example`); it reads the selected audience question. On Vercel without a Blob store (solo demo), the driver still speaks with ElevenLabs when ELEVENLABS_API_KEY, ELEVENLABS_DRIVER_VOICE_ID and HOST_ACCESS_CODE are set: the host enters the access code to start a ride, and the browser sends each line to `POST /api/speak`, which refuses requests without the correct code. Driver/passenger use browser synthesis if their provider voice is unavailable. Animated driver: while Kostas speaks, `public/video/kostas-ride.mp4` fades in over the driver in the ride painting. It is a muted talking loop rendered once with HeyGen Avatar 6 in ElevenLabs from the driver's part of `public/img/ride.jpg` (crop x 440, y 380, 1232 × 560) and the driver voice, placed and soft-masked so it lines up with the still painting; `public/driver-cam.mjs` plays it from the start for driver lines (ElevenLabs or browser voice) and fades back to the painting when he stops. It is a pre-rendered loop, so the lips follow the energy of the line rather than the exact words; re-render from the same crop to change the performance. Browser audio may require host interaction; Skip and captions remain available.
- HOST_ACCESS_CODE: set a private password before exposing this server publicly, to prevent unauthorized paid room creation. PUBLIC_BASE_URL controls QR base. This demo stores only ephemeral usernames/questions and limits rooms/players/questions. Production needs stronger host auth, abuse controls, durable shared state and deployment hardening.

Provider docs: [Mapbox Directions](https://docs.mapbox.com/api/navigation/directions/), [OpenAI API](https://platform.openai.com/docs/api-reference/chat/create), [ElevenLabs TTS](https://elevenlabs.io/docs/api-reference/text-to-speech/convert).

## Team boundaries

| Owner | Files and next work |
|---|---|
| A Product / Integration | docs/BUILD.md, server orchestration; confirm timing/acceptance, run end-to-end testing |
| B Maps | src/providers.mjs makeRoute, public/app.js renderMap; dynamic destination/POI discovery, actual origin and road fixtures |
| C AI | src/providers.mjs driverLine, persona prompt, grounding, fallback and moderation |
| D Voice / Multiplayer | src/room.mjs, server.mjs room endpoints and speech adapter, durable sessions and audio |
| E Frontend | public/index.html, public/style.css, public/app.js; replace avatar, refine host/passenger UX |

Avoid changing shared room and route contracts without notifying affected workstreams. The server owns phase, windows and question selection. The host browser acknowledges speech completion; the server guards stale acknowledgements and timeout. No API keys should ever enter the client bundle. This is polling-based, not WebSocket yet.

## Tests and limitations

Run npm run check and npm test. Unit tests cover timer, duplicate and late submissions, selection, passenger → driver ordering, resume, arrival and hiding host-only data. For manual integration: use two phones; scan, join with names, submit at same time; select one, listen for answer, confirm next stop; submit nothing next window; verify arrival; disable API keys and retry. Confirm map/source badges and voice source labels. No claim is made that live API credentials, voice, or device-network tests have been completed. 

## Vercel deployment

The web frontend and serverless API are deployed from this branch. Cross-device rooms (QR join) need shared storage, chosen in `src/roomstore.mjs`:

- **Upstash Redis (recommended, free tier).** In the Vercel project: Storage → Create Database → Upstash (Redis) → Free, connect it to the project, redeploy. Vercel injects `KV_REST_API_URL`/`KV_REST_API_TOKEN` (`UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` also work). Each room is one hash with a version; writes use a compare-and-set Lua script, and keys expire after about two hours. The free tier's 500k commands/month covers many demo rides.
- **Vercel Blob** (used when Redis is not set, via `BLOB_READ_WRITE_TOKEN`). Uncached private reads and ETag conditional updates. Not recommended on the Hobby plan: every screen polls the room every 0.7 s, so the 10k reads / 2k writes per month run out after a few rides and Blob then stays blocked for 30 days.

With neither, the Vercel site runs the single-browser ride (no QR). Local `npm start` keeps rooms in process memory using the predefined session pool. In shared mode with paid providers configured, creating a room requires HOST_ACCESS_CODE. Do not reuse another app's storage without explicit approval. 
