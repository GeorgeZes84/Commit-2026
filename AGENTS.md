# Working in this repository

Instructions for anyone changing this code, human or coding agent.

AUA ("The Greek Taxi Experience") is a Commit 2026 hackathon project: a virtual
taxi ride through Athens with a talkative Greek taxi driver character. It is a
Node.js 22 app using ES modules. `README.md` is the team handoff and
`docs/BUILD.md` covers setup, providers and deployment.

## Before anything lands on `main`

This applies to every merge or direct push to `main`, by a human or an agent. Do
it in the same pull request, not afterwards.

1. Add one bullet at the top of `CHANGELOG.md`, under today's date, in the
   format of the existing bullets (title, PR link, GitHub login) with one
   sentence on what changed. Add a `Watch out:` sentence only for something a
   teammate could trip over. Details belong in the pull request description,
   not the changelog.
2. Update the docs the change affects. If none are affected, leave them alone.
   - `README.md`: team handoff, product plan, contracts, review data overview.
   - `docs/BUILD.md`: setup, providers, demo protocol, Vercel deployment.
   - `docs/DRIVER_API.md`: the driver story endpoints.
   - `data/README.md`: data files, schemas and counts.
   - `supabase/README.md`: the Supabase schema and upload steps.
   - `.env.example`: whenever env vars are added, renamed or removed.
   - `AGENTS.md`: whenever commands or the layout change.
3. `npm run check` and `npm test` pass.

If `CHANGELOG.md` conflicts when you bring in `main`, keep both entries, newest
first.

## Commands

- `npm install`: install dependencies.
- `npm start`: run `server.mjs` locally on port 3000 (or `PORT`), loading
  `.env` if present. Without provider keys it runs in mock mode.
- `npm test`: run the tests in `test/` with the Node.js test runner.
- `npm run check`: syntax-check the files listed in `package.json`. Vercel also
  runs it as the build command.

Run `npm run check` and `npm test` before opening a pull request.

## Layout

- `server.mjs`: local server. `api/index.mjs`: Vercel serverless entry.
- `public/`: browser frontend. `src/`: server modules; `src/driver/` is the
  driver agent (see `docs/DRIVER_API.md`).
- `src/geo/`: the service zone (centre, radius, snap limit). `src/route/`: the
  runtime route builder for custom destinations (reads `data/osm/` and
  `data/places_ready.json`). `src/destination.mjs`: destination validation and
  error codes. `src/stops.mjs`: how many stops a ride makes and which ones.
  `src/geocode.mjs`: address search (Mapbox, else Nominatim).
- `data/`: place, review and route data (see `data/README.md`). `scraper/`:
  offline Python builders for that data. `supabase/`: schema and upload data.

## Secrets

Copy `.env.example` to `.env` for local keys. Never commit keys or put them in
frontend code.
