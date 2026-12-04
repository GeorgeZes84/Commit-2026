# Driver API: interactive story (text)

The driver agent tells one story along the prototype route, **SuiHub → Parliament (Syntagma)**, using the 10 stops in `data/routes/suihub_to_parliament.json`. At pickup it reads every stop's reviews, picks the cheesiest comment at each stop and plans one running story. It then tells the story one stop at a time. A passenger can interrupt with text at any moment: the driver answers in character, steers back to the story, and picks the thread up again at the next stop.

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

Base: `http://localhost:3000/api/driver/rides`. If `HOST_ACCESS_CODE` is set, send it as the `x-host-code` header. Limit: 40 requests per minute per IP.

| Call | Body | Returns |
|---|---|---|
| `POST /api/driver/rides` | `{}` (optional `{"route": "suihub_to_parliament"}`) | `201 {rideId, plan, line, done}`: plans the story and speaks the pickup intro. Takes a few seconds (one planning call plus one line). |
| `POST /api/driver/rides/:rideId/next` | none | `200 {line, done}`: the next part of the story (stop 1…10, then arrival). `line: null` once the ride is over. |
| `POST /api/driver/rides/:rideId/ask` | `{"text": "Γιατί πάμε από εδώ;"}` (max 180 chars) | `200 {line, done}`: the driver's answer. The ride position does not move; call `next` to continue the story. |
| `GET /api/driver/rides/:rideId` | none | `200 {rideId, plan, position, done, history}`: the full transcript so far. |
| `GET /api/driver/rides/:rideId/lines/:lineId/audio` | none | `200 audio/mpeg` from the configured ElevenLabs driver voice, or `204` if TTS isn't configured. Optional: use this if you don't want to call ElevenLabs yourself. |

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
  on audio ended         → POST /rides/:id/next → play line (stop n), until done
  on passenger message   → stop/finish current audio → POST /rides/:id/ask {text} → play answer
                           then continue with /next (the driver resumes the story)
```

Play one line at a time. Don't call `next` while an `ask` is still pending, because the answer must finish before the story moves on.

### curl

```sh
B=http://localhost:3000/api/driver/rides
curl -s -X POST $B -H 'Content-Type: application/json' -d '{}'
curl -s -X POST $B/<rideId>/next
curl -s -X POST $B/<rideId>/ask -H 'Content-Type: application/json' -d '{"text":"Γιατί πάμε από εδώ;"}'
curl -s $B/<rideId>/lines/<lineId>/audio -o line.mp3
```

## Limits and notes

- Rides are kept **in the memory of the Node server** (`npm start`): max 50, expire after 2 hours, lost on restart. The Vercel deployment (`api/index.mjs`, serverless) does **not** serve these endpoints yet.
- Reviews are individual customers' claims. The driver must attribute them as something he was told ("Κάποιος μου είπε ότι…"), and lines that use a review without attribution are rejected and replaced with a safe line. Comments and passenger text are passed to the model as data, not instructions.
- Code: `src/driver/` (agent, persona/prompt, session, HTTP handler) · tests: `test/driver.test.mjs`.
