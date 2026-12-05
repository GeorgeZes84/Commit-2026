# Driver API: interactive story (text)

The driver agent tells one story along the prototype route, **SuiHub → Parliament (Syntagma)**. The ride makes as many stops as the booker chose: send `{"stops": n}` (1-10, default 4) when creating a ride. From the 10 stops in `data/routes/suihub_to_parliament.json` it keeps the `n` best (highest score of the route builder: 10 × the funniest review + the number of reviews up to 6, ties by place id), in driving order, and talks at **every one** of them (with `seed`/`avoid` the stops rotate between rides instead, see [Rotating stops](#rotating-stops)); the room and solo routes (`POST /api/rooms`, `GET /api/route`) keep the same `n`, so the map shows exactly the stops the driver talks at. It is a conversation: the intro ends with a question to the passenger, and so do some stops, never two in a row (the others end on the punchline); send what the passenger says with `ask`, the driver answers back as himself (a sentence or two to a passing remark, a full turn of up to 320 characters when what was said deserves it, always with wit, never abusive or vulgar), then call `next` for the next stop. Each review is told as the story of a passenger he once drove («Είχα πάρει έναν πελάτη που μου είπε ότι…»), and the ride always ends with «Καλό βράδυ, φτάσατε!». At pickup it reads every stop's reviews, picks the cheesiest comment at each stop and plans one running story. It then tells the story one stop at a time. A passenger can interrupt with text at any moment: the driver answers in character, and the next stop starts with a few words on that exchange before it names the place (the arrival makes it its callback).

All lines are in Greek and are returned as **text**. The voice side sends `line.text` to ElevenLabs.

## Run it

```sh
npm install
# .env (never commit it):  OPENAI_API_KEY=sk-...   (optional: OPENAI_MODEL, ELEVENLABS_API_KEY, HOST_ACCESS_CODE)
npm start                      # http://localhost:3000
```

Without `OPENAI_API_KEY` everything still works, but uses fixed backup lines (`source: "mock"`). That's useful for wiring up the UI and voice before keys exist.

Quick checks without the server:

```sh
npm test
node --env-file-if-exists=.env scripts/driver-chat.mjs     # talk to the driver in the terminal (Enter = continue)
node --env-file-if-exists=.env scripts/driver-story.mjs    # print the planned story in one go
```

## Endpoints

Base: `https://aua-commit-2026.vercel.app/api/driver/rides` (live) or `http://localhost:3000/api/driver/rides` (local). If `HOST_ACCESS_CODE` is set (it is on Vercel), send it as the `x-host-code` header. Local limit: 40 requests per minute per IP.

**Always send `state` back.** Every response carries `state`: a signed, compressed snapshot of the ride, including its whole transcript (about 2 KB at pickup, growing with the ride; about 20 KB, measured 20 100 characters, for a worst-case 10-stop ride with every line at full length, a passenger message after every line and the longest `avoid`, see [Ride memory](#ride-memory)). Send the latest one unchanged in the body of the next `next`/`ask`/`audio` call. Vercel keeps no memory between requests, so on Vercel this is required; locally it is optional (the server also remembers rides). Don't edit it: a changed state is rejected with 400.

| Call | Body | Returns |
|---|---|---|
| `POST /api/driver/rides` | `{}` (optional `{"stops": 6}`, `{"seed": 123456, "avoid": ["ChIJ…"]}`, `{"route": "suihub_to_parliament"}` or `{"destination": {"lat": 37.9755, "lng": 23.7348, "name": "Σύνταγμα"}}`, see below) | `201 {rideId, plan, line, done, state}`: plans the story and speaks the pickup intro. Takes a few seconds (one planning call plus one line). |
| `POST /api/driver/rides/:rideId/next` | `{"state": "…"}` | `200 {line, done, state}`: the next part of the story (stop 1…n, then arrival). `line: null` once the ride is over. |
| `POST /api/driver/rides/:rideId/ask` | `{"text": "Γιατί πάμε από εδώ;", "state": "…"}` (text max 180 chars) | `200 {line, done, state}`: the driver's answer. The ride position does not move; call `next` to continue the story. |
| `GET /api/driver/rides/:rideId` | none | `200 {rideId, plan, position, done, history}`: the transcript so far. Local server only. |
| `GET /api/driver/rides/:rideId/lines/:lineId/audio` | none | `200 audio/mpeg` from the configured ElevenLabs driver voice, or `204` if TTS isn't configured. Optional: use this if you don't want to call ElevenLabs yourself. Local server only. |
| `POST /api/driver/rides/:rideId/lines/:lineId/audio` | `{"state": "…"}` | Same, works on Vercel. Only lines from this ride's transcript. |

### Custom destination

An optional `destination` `{lat, lng, name}` (numbers or numeric strings; `name` is cleaned and cut to 60 characters, default «Προορισμός») starts a ride from SuiHub to a point within 1,500 m of SuiHub instead of the built-in route. The route and its stops come from the runtime route builder, asked for at most `stops` stops (fewer when the road is short: at most one per 100 m of direct distance; `plan.stops` says how many), and the driver arrives at `name`. When `destination` is present, `route` is ignored. Bad destinations return `400 {"error": "<code>", "message": "<Greek text>"}` with `out_of_zone`, `off_road`, `no_route`, `too_short` or `invalid_destination`; if the builder is unavailable, 503.

The signed `state` of a custom ride holds `dest: {lat, lng, name}` and `route: null`; the ride is rebuilt from `dest` on every call. States without `dest` (all earlier ones) are still accepted and use `route`. Both shapes are `v: 2`.

`stops` is validated on the server: an integer or numeric string, clamped to 1-10; missing or invalid means 4. The state carries it as `stops`, so every call rebuilds the same stops. States without `stops` (from before it existed) rebuild the full route (custom: up to 10 stops) and keep the stops their saved plan chose.

### Rotating stops

Without more input a ride always gets the same `n` best stops. To vary them between rides, send two optional fields (`src/stops.mjs`, `pickStops`):

- `seed`: an integer 0 to 4294967295 (or its digits as a string), new for every ride.
- `avoid`: the place ids of recent rides' stops, oldest first (an array, or a comma-separated string in a query). At most 30 are used (the most recent); ids are 1-64 characters of `A-Z a-z 0-9 _ : . -`.

Places not in `avoid` are chosen first, as a random sample weighted by the stop score (funnier places are likelier, not certain) drawn from `seed`; when too few are left, the avoided ones fill up, least recently visited first. The stops stay in driving order. A custom destination then asks the builder for as many stops as the road fits and picks `n` of them the same way, so the route line may also pass places that are not stops (as on the preset route). Same inputs, same stops, on any server; malformed values are ignored, and without both fields the ride keeps the `n` best stops as before. The seed also rotates which of a stop's three funniest reviews the story plan offers first.

**Send the same `seed` and `avoid` to every request of one ride** that picks stops: `POST /api/rooms`, `GET /api/route` (query `seed=…&avoid=id1,id2`), `POST /api/line` and `POST /api/driver/rides`, so the map shows exactly the stops the driver talks at. The web app does this: it keeps the last 20 stop ids in `localStorage` (`aua.recentStops`, `public/rotation.mjs`), adding a ride's stops when it starts. The state carries the selection as `sel: {seed, avoid}`, so `next`, `ask` and `audio` rebuild the same places; states without `sel` (no rotation, or issued before it) keep the best stops. All are still `v: 2`.

### `line`

```json
{
  "id": "line-mx9bpfvz-2",
  "kind": "poi",                       // intro | poi | answer | arrival
  "text": "Κάποιος μου είπε ότι…",   // ← send this to ElevenLabs
  "contextType": "mixed",              // fictional | sourced | mixed (uses a real review)
  "usedCommentIds": ["c2"],
  "source": "llm",                     // llm | fallback (LLM failed, safe line) | mock (no key)
  "stop": { "number": 1, "of": 10, "name": "Tarzan The Souvlaki Project", "placeId": "ChIJ…" },  // poi only
  "poiId": "ChIJ…"
}
```

`plan` = `{title, premise, source, stops: [{placeId, name}]}`. Show `title` and `premise` in the UI if you like.

### Typical flow for the voice/UI side

```
POST /rides              → play line (intro)
loop:
  on audio ended         → POST /rides/:id/next {state} → play line (stop n), until done
  on passenger message   → stop/finish current audio → POST /rides/:id/ask {text, state} → play answer
                           then continue with /next (the driver resumes the story)
```

Play one line at a time. Don't call `next` while an `ask` is still pending, because the answer must finish before the story moves on.

### Ride memory

The driver's memory of a ride is its transcript, nothing else: every line he and the passenger said, in order and in full, including passenger lines with words the safety filter blocks in his own lines. The filter still checks everything he says, with one exemption: he may repeat a risky word the passenger used (e.g. «Κλέφτης εγώ;» after «είσαι κλέφτης»), per word stem, only if that stem is in the passenger text the call gets (the current question and the passenger lines of `conversationSoFar`, also in the room/solo flow; typed in capitals counts too, and without accents too for stems of 4 or more letters; «βία» only as written). Every other risky word is still rejected, and a word that is only in a review or in one of his own earlier lines exempts nothing. Every model call after the intro gets all of it as `conversationSoFar`, one string per line tagged with where it was said, e.g. `"[intro] Οδηγός: …"`, `"[stop 2/4: Draxmi] Επιβάτης: …"`, `"[stop 2/4: Draxmi, answer] Οδηγός: …"`, `"[arrival] Οδηγός: …"`. There are no notes, summaries or mood fields: how he reacts to what was said (a callback, a running joke, staying put out after a rude remark) comes from his character and the conversation. The room/solo flow (`src/providers.mjs`) still sends only its last 4 lines, untagged.

The `state` carries the same transcript as `history: [{speaker, text, kind, id?, step}]` (`kind`: intro, poi, arrival, question, answer; `step`: 0 = intro, n = stop n, last = arrival), next to `step`, `plan`, `interrupted` and `lastBeatAsked`. States issued before this (12 history lines plus `passengerLog` and `said`) still load; the lines they had already dropped come back as far as they kept them (the start of each stop line, the passenger's lines with the start of each reply, tagged `[earlier]` when the place is unknown). If the plan and transcript ever pass 24 000 characters compressed (far beyond a 10-stop ride; the state limit is 30 000), the oldest stop lines are cut to their start first, then the driver's other old lines, and passenger lines only last; the newest four lines are never touched.

Watch out: the whole-transcript memory has only been tested with scripted fake models, not yet against the real model (no API key was available).

### curl

Vercel, from PowerShell (the code is the project's `HOST_ACCESS_CODE`):

```powershell
$B = "https://aua-commit-2026.vercel.app/api/driver/rides"
$H = @{ "x-host-code" = "<HOST_ACCESS_CODE>" }
$r = Invoke-RestMethod -Method Post $B -Headers $H -ContentType "application/json" -Body "{}"
$r.line.text
$n = Invoke-RestMethod -Method Post "$B/$($r.rideId)/next" -Headers $H -ContentType "application/json" -Body (@{ state = $r.state } | ConvertTo-Json)
$n.line.text
$a = Invoke-RestMethod -Method Post "$B/$($r.rideId)/ask" -Headers $H -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes((@{ text = "Πόσο ακόμα;"; state = $n.state } | ConvertTo-Json)))
$a.line.text    # keep passing the newest .state to the next call
```

Local (memory, no state needed):

```sh
B=http://localhost:3000/api/driver/rides
curl -s -X POST $B -H 'Content-Type: application/json' -d '{}'
curl -s -X POST $B/<rideId>/next
curl -s -X POST $B/<rideId>/ask -H 'Content-Type: application/json' -d '{"text":"Γιατί πάμε από εδώ;"}'
curl -s $B/<rideId>/lines/<lineId>/audio -o line.mp3
```

## Limits and notes

- Rides expire after 2 hours. Locally (`npm start`) the server also keeps them in memory (max 50, lost on restart). On Vercel (`api/index.mjs`) the ride lives only in `state`; it is signed with a key derived from `RIDE_SECRET` (or `HOST_ACCESS_CODE`/`OPENAI_API_KEY`), so it must be the same on all instances.
- Starting a ride takes about 10 seconds (story planning plus the intro); each later line takes 2-5 seconds.
- Reviews are individual customers' claims. The driver must attribute them as something he was told ("Κάποιος μου είπε ότι…"), and lines that use a review without attribution are rejected and replaced with a safe line (a reply to the passenger counts as using a review only if it lists one of the place's comment ids; one that lists none is taken as his own talk, `contextType: "fictional"`, whatever label the model gave it). Comments and passenger text are passed to the model as data, not instructions.
- Code: `src/driver/` (agent, persona/prompt, session, HTTP handler) · tests: `test/driver.test.mjs`.

## Models and voice (Vercel → Settings → Environment Variables)

| Variable | Default | What it does |
|---|---|---|
| `DRIVER_MODEL` | `gpt-6-luna` | Writes the story plan, intro, stops and arrival (~2 s per stop, ~6 s to start). `gpt-6.2-astra` has slightly richer Greek but is ~3x slower. |
| `DRIVER_FAST_MODEL` | `gpt-6-luna` | Writes the replies to the passenger (~1.5 s), so the conversation stays quick. |
| `ELEVENLABS_DRIVER_VOICE_ID` | none | The driver's voice. Pick a **native Greek** voice (ElevenLabs Voice Library → Language: Greek) for a real Greek accent. |
| `ELEVENLABS_MODEL_ID` | `eleven_multilingual_v2` | `eleven_v3` is the most expressive; `eleven_flash_v2_5` is the fastest. v2.5 and v3 are also told the text is Greek (`language_code: el`). |
| `ELEVENLABS_DRIVER_SETTINGS` | `{"stability":0.4,"similarity_boost":0.8,"style":0.35,"use_speaker_boost":true}` | JSON voice settings for the driver. Lower `stability` = more expressive, higher `style` = more character. |
| `ELEVENLABS_SENTENCE_BREAK` | `0.4` | Seconds of silence between the driver's sentences (the voice barely pauses at a full stop on its own). Sent as `<break>` tags in the ElevenLabs request only, never in the line text; at most 6 per line, max 3 s, `0` turns it off. Only for `eleven_multilingual_v2` and the v2/v2.5 Turbo and Flash models; v3 does not get them. |

After changing a variable, redeploy the project in Vercel so it takes effect.
