# Working in this repository

Instructions for anyone changing this code, human or coding agent.

AUA ("The Greek Taxi Experience") is a Commit 2026 hackathon project: a virtual
taxi ride through Athens with a talkative Greek taxi driver character. It is a
Node.js 22 app using ES modules. `README.md` is the team handoff and
`docs/BUILD.md` covers setup, providers and deployment.

## Before anything lands on `main`

This applies to every merge or direct push to `main`, by a human or an agent. Do
it in the same pull request, not afterwards.

1. Add an entry at the top of `CHANGELOG.md`, under today's date, in the format
   of the existing entries: the title and PR number, who made the change (GitHub
   login), and what changed and why, in plain language for a teammate who has not
   seen the PR. Mention anything to watch out for: new env vars, schema or data
   changes, behaviour changes.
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
- `data/`: place, review and route data (see `data/README.md`). `scraper/`:
  offline Python builders for that data. `supabase/`: schema and upload data.

## Secrets

Copy `.env.example` to `.env` for local keys. Never commit keys or put them in
frontend code.
