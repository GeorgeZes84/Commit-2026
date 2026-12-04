# Supabase: review data

Puts the demo data (`data/places_ready.json` and the route) into Supabase so the deployed app can query it
(Vercel serves only `public/`, not `data/`).

Current payload: 326 places, 1,495 picks, 1 route. Not yet run against a real project.

## 1. Create the tables

Open the Supabase dashboard, SQL editor, paste the whole of [`schema.sql`](schema.sql) and run it.
It is idempotent, so running it again is safe. It creates `places`, `picks`, `routes`, the view
`places_with_picks`, and row level security with public read only.

## 2. Upload the rows

Run from the repo root. Replace `<project-ref>`; export the service role key in your shell only
(Dashboard, Project Settings, API). Upload `places` before `picks` (foreign key).

```sh
export SUPABASE_SERVICE_ROLE_KEY='<service_role_key>'

curl -X POST 'https://<project-ref>.supabase.co/rest/v1/places' \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Prefer: resolution=merge-duplicates,return=minimal' \
  --data-binary @supabase/payload/places.json

curl -X POST 'https://<project-ref>.supabase.co/rest/v1/picks' \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Prefer: resolution=merge-duplicates,return=minimal' \
  --data-binary @supabase/payload/picks.json

curl -X POST 'https://<project-ref>.supabase.co/rest/v1/routes' \
  -H "apikey: $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Prefer: resolution=merge-duplicates,return=minimal' \
  --data-binary @supabase/payload/routes.json
```

Each prints nothing on success (HTTP 201); add `-i` to see the status. Re-running is safe: rows are
upserted on the primary key. An upsert does not delete rows that are no longer in the payload, and it
does not refresh `updated_at` on rows that already exist.

To rebuild the payloads after the data changes:

```sh
python3 scraper/build_app_data.py     # rebuilds data/places_ready.json from data/curated/
python3 scraper/export_supabase.py    # rewrites supabase/payload/*.json
```

## 3. Read it from the app

```js
const SUPABASE_URL = "https://<project-ref>.supabase.co";
const headers = { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` };

// every place with its picks (jsonb array ordered by rank)
const places = await (await fetch(`${SUPABASE_URL}/rest/v1/places_with_picks?select=*`, { headers })).json();

// the route (array with one row)
const [route] = await (await fetch(`${SUPABASE_URL}/rest/v1/routes?id=eq.suihub-parliament-v1`, { headers })).json();
```

On the server, `src/supabase.mjs` wraps the same two calls: `fetchPlacesWithPicks()` and `fetchRoute(id)`.
They read `SUPABASE_URL` and `SUPABASE_ANON_KEY` and return `null` when either is unset. Nothing imports
the module yet.

Column notes: `road_lat`/`road_lng` are `road_point`; `pano_*` come from `street_view_check`
(`pano_heading` is its `heading`); `pano_date` is text (`YYYY-MM`); a pick's `date` is `review_date`.

## 4. Security

- The **service role key** bypasses row level security. Never put it in client code, in the repo, or in a
  public / browser-exposed Vercel env variable. Use it only in your own shell for the upload.
- The **anon key** is fine in the browser: RLS allows `select` only, and there is no insert, update or
  delete policy.
- Everything in these tables is publicly readable. Do not add private data to them.

## Attribution

Picks are individual customers' claims from Google Maps reviews, not verified facts. Attribute them as
such ("one reviewer says..."); never state them as true about a business.
