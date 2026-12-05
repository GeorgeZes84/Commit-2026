# Changelog

What has changed on `main`, newest first. This file is maintained by hand: every
change that lands on `main` adds its entry here in the same pull request. See
`AGENTS.md` for the rules.

Format: one `## YYYY-MM-DD` heading per day, then for each change a
`### Title ([#123](link to the pull request))` heading, a `By @login.` line (add
`, merged by @login` when someone else merged it) and a few plain sentences on
what changed, why, and anything to watch out for.

## 2026-12-05

### Driver voice: a pause between sentences, and «SuiHub» said the Greek way (direct push, no pull request)

By @yorgossot.

With the lines now written as short sentences, the ElevenLabs voice still ran them
together: it did not pause at the full stops. The request to ElevenLabs now carries a
`<break time="0.4s" />` after each of the driver's sentences except the last
(`ttsBody()` in `src/providers.mjs`). The tag is only in the request: captions, stored
lines and translations never see it. At most 6 per line, because ElevenLabs warns that
many break tags make the voice unstable, and only for the v2 and v2.5 models (v3 and
later read the tag aloud or ignore it). In the room and solo flows the driver's mouth
stays closed on any tag characters that come back in the timing data
(`public/kostas.mjs`).

New optional env var `ELEVENLABS_SENTENCE_BREAK`: the pause in seconds (default 0.4,
max 3, `0` turns it off). See `.env.example` and `docs/DRIVER_API.md`.

Questions ending on «SuiHub» sounded abrupt after the earlier change today that turned
`;` into `?` after a Latin-script word. That part is reverted: `ttsText()` again
converts only a `;` after a Greek word. Instead, «SuiHub» is sent to the voice as
«Σούι Χαμπ» (captions keep «SuiHub»), so the question ends on a Greek word and gets its
`?` as before. Other Latin-script words before a `;` («Uber;», «Hackathon;») are again
sent with the `;`.

Watch out: none of this has been heard through the real voice yet. If the pauses are
too long, too short or cause noise, tune or turn them off with the env var.

### Driver intro: stop listing the city's problems in one sentence (direct push, no pull request)

By @yorgossot.

After the "written for the ear" change, the pickup intro still ran together in one
place: «Η Αθήνα έχει γίνει άνω κάτω, έργα, κίνηση, τιμές, όλα αλλάζουν!». The intro task
itself asked for a list ("traffic, roadworks, prices, everything changing") and the
comma rule allowed short lists. The intro task now says to pick one thing and never
list them, and the comma rule forbids hanging a list on a complete clause, with that
line as the bad example (`src/driver/persona.mjs`). Prompt wording only; no code or
behaviour changes elsewhere.

### Driver: write lines for the ear, so the voice pauses and stresses in the right places (direct push, no pull request)

By @yorgossot.

Kostas's lines ran several complete thoughts together with commas («Άνω κάτω η Αθήνα,
τον έναν δρόμο τον σκάβουν, στον άλλον…»), and the ElevenLabs voice barely pauses at a
comma. The persona prompt caused this by limiting lines by sentence count, so the model
packed more into each sentence. Lines are now limited by characters only, and the prompt
has a "WRITTEN FOR THE EAR" block (`src/driver/persona.mjs`): one thought per sentence,
the word that matters last in its sentence, numbers and abbreviations as words, no
capitals for emphasis. The example lines that modelled comma splices are fixed.

`speakability()` in `src/driver/agent.mjs` logs a warning (`line hard to say`) when a line
still has a run-on sentence or digits. It never rejects or regenerates a line, so there
is no extra wait.

Two fixes on the way: `ttsText()` now also turns `;` into `?` after a Latin-script word in
a Greek line, so «Τι έκανες στο SuiHub;» sounds like a question; and `/api/speak` accepts
up to `MAX_STOP_CHARS` (520) characters, where it used to cut solo stop lines at 320.

Watch out: this has not been heard through the real voice yet (no ElevenLabs key on the
machine it was written on). Listen to a few intro and stop lines after deploying. Lines
will have more, shorter sentences than before.

### Add a hand-maintained changelog and rules for changing the code ([#43](https://github.com/GeorgeZes84/Commit-2026/pull/43))

By @yorgossot.

Adds this `CHANGELOG.md`, backfilled from the 24 pull requests merged so far, and
`AGENTS.md` (with `CLAUDE.md` pointing to it): instructions for anyone, human or
coding agent, changing the code. From now on, everything that lands on `main` adds
an entry here and updates the docs it affects, in the same pull request.

## 2026-12-04

### TTS: read Greek ; as a question mark for ElevenLabs ([#42](https://github.com/GeorgeZes84/Commit-2026/pull/42))

By @yorgossot.

Kostas's questions now sound like questions. Greek writes its question mark as `;`,
which ElevenLabs read as a pause, so his questions came out flat. The text sent to
ElevenLabs now has `?` in place of a `;` that ends a Greek question (`ttsText()` in
`src/providers.mjs`). Subtitles and stored lines keep the Greek `;`.

### Give the driver Athenian taxi-driver slang in every line ([#41](https://github.com/GeorgeZes84/Commit-2026/pull/41))

By @Zanzavar.

Kostas now works one or two touches of Athenian taxi-driver slang into every line he
says: intro, stops, answers to passengers, arrival, and every beat of the whole-ride
story. The slang list is `TAXI_SLANG` in `src/driver/persona.mjs`; no swearing.

### Show a QR to the public site in place of the room panel ([#40](https://github.com/GeorgeZes84/Commit-2026/pull/40))

By @Zanzavar.

The host's side panel now shows a QR for https://aua-commit-2026.vercel.app/
("ΣΚΑΝΑΡΕ ΚΑΙ ΠΑΙΞΕ ΚΙ ΕΣΥ" plus the URL) in place of the room code, join link,
room-QR buttons and passenger count. The old room elements are hidden, not removed,
because `public/app.js` still writes to them.

### Have the driver pass reviews on as «Κάποιος μου είπε» ([#39](https://github.com/GeorgeZes84/Commit-2026/pull/39))

By @Zanzavar.

When Kostas uses a review, he now says someone told him ("Κάποιος μου είπε ότι…")
instead of "κάποιος έγραψε στις κριτικές", "λέει ένας πελάτης" or "γράφει στο
ίντερνετ".

### Add discreet English subtitles under the driver's Greek captions ([#38](https://github.com/GeorgeZes84/Commit-2026/pull/38))

By @Zanzavar.

A small, muted English translation now appears under Kostas's Greek captions on the
host and passenger screens. Add `?subs=0` to the URL to turn it off. Translations
come from OpenAI through a new `POST /api/translate` endpoint (local server and
Vercel) and need `OPENAI_API_KEY`; without it the subtitles stay off. Watch out: on
Vercel the endpoint has no rate limit.

### Add a next-stop button while the driver waits for questions ([#36](https://github.com/GeorgeZes84/Commit-2026/pull/36))

By @Zanzavar.

During a question stop the host now has an "Επόμενη στάση →" button that ends the
stop and drives on, so nobody waits out the 30-second window when no one is going to
ask. Questions already queued are skipped. New `next` room action and
`POST /api/rooms/:code/next` route, on both the local server and Vercel.

### Show a joke taxi receipt at the end of the ride ([#35](https://github.com/GeorgeZes84/Commit-2026/pull/35))

By @Zanzavar.

At the end of the ride, the host and every passenger get a joke itemised taxi
receipt: the real distance from the route, plus charges such as a scenic detour,
"Ξενάγηση που δεν ζήτησες" for each stop and unrequested Νταλάρας on the radio,
ending with "Εξοικονόμηση: 0,00 €". The card-payment button only cycles excuses.
It says it is fictional and nothing is charged. The logic is in `public/fare.mjs`.

### Rebuild the home booking screen around the flying taxi painting ([#34](https://github.com/GeorgeZes84/Commit-2026/pull/34))

By @Zanzavar.

The home/booking screen is rebuilt around a full-bleed painting of the taxi flying
down an Athens street (from the team's Figma slide), with the booking form in a cream
card over it. On phones the painting sits on top and the card overlaps it. Element
ids used by `public/app.js` are unchanged. New image: `public/img/home-taxi.jpg`
(about 440 KB).

### Play the passenger voice louder ([#33](https://github.com/GeorgeZes84/Commit-2026/pull/33))

By @Zanzavar.

The passenger voice (Maria) was much quieter than Kostas. Passenger clips now go
through Web Audio with about +7.6 dB of gain and a limiter so they don't clip.
Driver clips are unchanged. If the browser blocks Web Audio, the clip plays at
normal volume.

### Longer question window, ride dialogue and room in a right column, full-screen toggle ([#32](https://github.com/GeorgeZes84/Commit-2026/pull/32))

By @Zanzavar.

Passengers now get 30 seconds to ask a question after each stop (was 10), and the
window closes 3 seconds after everyone in the room has asked. On screens wider than
850px the ride painting fills the left column, and Kostas's dialogue and the
passenger room share a scrollable right column. A full-screen toggle (also the F key)
sits at the top right of every screen.

### Animate Kostas inside the ride painting instead of a frontal driver cam ([#31](https://github.com/GeorgeZes84/Commit-2026/pull/31))

By @Zanzavar.

Replaces the frontal "driver cam" card from
[#28](https://github.com/GeorgeZes84/Commit-2026/pull/28). Kostas is now animated
inside the ride painting itself, where he sits at the wheel: a pre-rendered HeyGen
loop (`public/video/kostas-ride.mp4`) placed over the painting with a soft mask, so
his lips follow the energy of the line rather than the exact words.

### Driver agent: interactive Greek story along the SuiHub → Parliament route ([#30](https://github.com/GeorgeZes84/Commit-2026/pull/30))

By @sathanasoulias.

Workstream C (AI). The driver now tells one running story along the 10-stop SuiHub →
Parliament route, built from each stop's reviews, and the passenger can interrupt by
chat: he answers in character, always in Greek, and goes back to the story. New
`/api/driver/rides` endpoints on the local Node server (see `docs/DRIVER_API.md`) and
terminal tools `scripts/driver-chat.mjs` and `scripts/driver-story.mjs`. Every model
line is checked, with a safe Greek fallback line when the check fails or there is no
key. Watch out: rides live in server memory, the Vercel API does not serve
`/api/driver/*`, and it was tested with fallback lines only, not real OpenAI output.

### Supabase schema, upload payloads and read helper for review data ([#29](https://github.com/GeorgeZes84/Commit-2026/pull/29))

By @yorgossot.

Prepares the review data for Supabase: a schema (`supabase/schema.sql`: tables
`places`, `picks`, `routes`, public read only), upload payloads built by
`scraper/export_supabase.py`, setup steps in `supabase/README.md`, and a read helper
`src/supabase.mjs` that the app does not use yet. Also folds curated part 8 into the
data: `data/places_ready.json` is now 326 places, 1,495 picks. New env vars in
`.env.example`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.
Not yet run against a real Supabase project.

### Show a HeyGen talking driver cam while Kostas speaks ([#28](https://github.com/GeorgeZes84/Commit-2026/pull/28))

By @Zanzavar.

Adds a "driver cam" to the ride scene: a talking-head video of Kostas that appears
whenever the driver speaks and fades out when he stops. Replaced the same day by
[#31](https://github.com/GeorgeZes84/Commit-2026/pull/31).

### Add SuiHub to Parliament taxi route (10 POIs) ([#27](https://github.com/GeorgeZes84/Commit-2026/pull/27))

By @yorgossot.

Adds an offline, deterministic route builder (`scraper/build_route.py`, shortest path
over cached OpenStreetMap roads) and its first route,
`data/routes/suihub_to_parliament.json`: 2.2 km with 10 stops in driving order. Watch
out: the Parliament coordinate is approximate and turn restrictions are not
modelled. No app code changed.

### Set Maria as the ElevenLabs passenger voice ([#26](https://github.com/GeorgeZes84/Commit-2026/pull/26))

By @Zanzavar.

Audience questions are now read by the ElevenLabs voice "Maria", a young Athenian
woman, instead of the browser voice. `.env.example` prefills
`ELEVENLABS_PASSENGER_VOICE_ID` (`ZvNtavtkYB5WSlSIOcoj`), and the env var is already
set on Vercel. No code changes.

### Add review batches 2-3: 396 places, 10,304 reviews ([#25](https://github.com/GeorgeZes84/Commit-2026/pull/25))

By @yorgossot.

Adds review batches 2 and 3 and more curated picks: 396 places and 10,304 text
reviews in total. For the demo, use `data/places_ready.json`. Reviews are customers'
claims, not facts, so attribute them. Data only, no app code changed.

### Animate Kostas from ElevenLabs Greek speech timing ([#23](https://github.com/GeorgeZes84/Commit-2026/pull/23))

By @GeorgeZes84.

Adds four illustrated expression sets to the host ride. Driver speech requests
character timestamps through the existing authenticated voice endpoints. Playback maps
those timestamps to mouth poses, and the Greek line text selects an expression.
Passenger audio keeps the driver at rest. The browser voice fallback keeps its
existing behavior.

### Docs: map of the review data (what is where) ([#24](https://github.com/GeorgeZes84/Commit-2026/pull/24))

By @yorgossot.

Docs only: a "Review data — what is where" section in the root `README.md` (which
file to use for the demo, what each data folder and builder script holds) and a
"which file do I use" pointer at the top of `data/README.md`.

### Restyle the app to the painted Athens taxi look ([#22](https://github.com/GeorgeZes84/Commit-2026/pull/22))

By @Zanzavar.

Restyles the app to match the team's painted reference images: light cream theme,
navy top bar, yellow taxi checker strip, red buttons, the Commissioner font (which
supports Greek), a painted driver portrait instead of the taxi emoji, and a small
drawn yellow taxi as the map marker.

### Add worst-review dataset around SuiHub (120 places, 3,690 reviews) ([#20](https://github.com/GeorgeZes84/Commit-2026/pull/20))

By @yorgossot.

Adds `data/worst_reviews.json`: the lowest-rated Google reviews with text for the top
120 places within 1.5 km of SuiHub (3,690 reviews, about 30 per place), with its
schema and caveats in `data/README.md`. Key on `place_id` / `review_id`, not array
position.

### Use the ElevenLabs driver voice in the Vercel solo demo ([#21](https://github.com/GeorgeZes84/Commit-2026/pull/21))

By @Zanzavar.

The live Vercel site runs in solo demo mode (no Blob store), where the driver always
used the browser voice. He now speaks with the ElevenLabs driver voice through a new
`POST /api/speak` endpoint. Watch out: this needs `ELEVENLABS_API_KEY`,
`ELEVENLABS_DRIVER_VOICE_ID` and `HOST_ACCESS_CODE` on Vercel, and the host must enter
the access code before the ride, so strangers cannot spend ElevenLabs credits.

### AUA foundation: host ride, QR passenger rooms, Mapbox/OpenAI/ElevenLabs adapters ([#18](https://github.com/GeorgeZes84/Commit-2026/pull/18))

By @GeorgeZes84, merged by @Zanzavar.

The first runnable app: a Node.js 22 host/passenger app with server-side rooms that
phones join by a 4-letter code or QR, and an audience question window after each stop
(the host picks a question, the passenger voice asks it, the driver answers, the ride
resumes). Includes Mapbox, OpenAI and ElevenLabs adapters with offline fallbacks, room
tests, CI and the setup guide `docs/BUILD.md`. Runs in mock mode without any keys.

### Switch app and driver dialogue to Greek ([#17](https://github.com/GeorgeZes84/Commit-2026/pull/17))

By @Zanzavar.

The team decided the app and the taxi driver will be in Greek. This replaces the
earlier "English with a strong Greek accent" direction in the handoff README. README
only.
