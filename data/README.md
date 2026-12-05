# data/

> **Which file do I use?** For the demo, `places_ready.json` (326 drivable places with Street View, an image
> link and curated picks only). For every field and the raw reviews, `app_places.json` (396 places).
> `worst_reviews.json` below is the raw source the others are built from: do not feed it to the driver unfiltered.
> The app does not serve `data/`: copy what you need under `public/`, add an API route, or import it server-side.

## Use this file: `worst_reviews.json`

The lowest-rated Google Maps reviews of 396 places within 1.5 km of SuiHub Athens
(37.978615, 23.729095): 10,304 reviews with text, 8,835 of them 1-2 star. It is the
material the taxi driver riffs on when the ride passes a place. About 12.3 MB.

### Schema

```
{
  "meta":   { center, radius_m, source, selection, notes[], counts{} },
  "places": [ { place fields..., "reviews": [ review, ... ] } ]
}
```

Places are sorted by distance from SuiHub. Reviews within a place are sorted by
stars (lowest first), then likes, then length.

Example place, with one review:

```json
{
  "place_id": "ChIJEyFQAQC9oRQRfI6vF09jiuc",
  "name": "F* Smashing District",
  "category": "Restaurant",
  "address": "Miltiadou 11, Athina 105 60, Greece",
  "lat": 37.9785932,
  "lng": 23.7292785,
  "distance_m": 16.3,
  "rating": 4.6,
  "review_count": 462,
  "maps_url": "https://www.google.com/maps/search/?api=1&query=...&query_place_id=ChIJEyFQAQC9oRQRfI6vF09jiuc",
  "street_view": { "pano_id": "...", "pano_lat": 37.97, "pano_lng": 23.72, "heading": 338.1, "street_view_url": "...", "thumbnail_url": "..." },
  "reviews": [
    {
      "review_id": "Ci9DQUlRQUNv...",
      "stars": 1,
      "text_en": "Overpriced and extremely small portions.",
      "text_original": "Πανάκριβο και υπερβολικά μικρές μερίδες.",
      "language": "el",
      "date": "2026-08-03",
      "url": null,
      "owner_reply": null,
      "likes": 0
    }
  ]
}
```

| Field | Notes |
|---|---|
| `distance_m` | Straight-line metres from SuiHub. |
| `rating`, `review_count` | The place's overall Google rating and total review count. |
| `street_view` | Object or `null`. Present for only 22 of 396 places. |
| `text_en` | English translation where the review was in another language, otherwise the original. |
| `text_original`, `language` | The review as written and its language code. |
| `url` | Always `null`: per-review links are not returned with personal data switched off. Link to the place's `maps_url` instead. |
| `owner_reply` | The business's reply, or `null`. |

### Selection rule

All 1,512 places found within 1.5 km were ranked by `review_count x (5 - rating)`,
so big places with mediocre ratings come first. The top 100 by that score, plus 24 high-scoring
places within 100 m of SuiHub from an earlier pass, were fetched (120 distinct places): the 30 lowest-rated
reviews each (40 for the 24 nearby places). A second batch (`apify/reviews_1500m_drivable_batch2.json`)
added 142 more places chosen as drivable (`on_road`) candidates, 30 reviews each, and a third (`apify/reviews_1500m_drivable_batch3.json`)
added 134 more of the same kind: 396 places in all.
Star-only reviews with no text are dropped. Every place has at least 6 text reviews.

### How it was produced

1. `apify/candidates_1500m.json`: the 1,512 candidate places with coordinates,
   distance, rating and review count.
2. `apify/reviews_*.json`: raw output of the Apify actor
   `compass/google-maps-reviews-scraper`, sorted lowest rating first, personal data off.
3. `python3 scraper/build_dataset.py` merges those dumps into `worst_reviews.json`.
   It is offline and safe to rerun.

### Caveats

- **Reviews are individual customers' claims, not facts.** The driver must attribute
  them ("one reviewer says...") and never state them as true about a business. This is
  a rule in the main README. Many reviews contain serious allegations (hygiene,
  overcharging, rudeness, discrimination); prefer the harmless complaints.
- No reviewer names, profile links or profile photos are stored. The raw dumps keep
  the `reviewerUrl` / `reviewerPhotoUrl` keys, but every value is null. They do contain
  `reviewImageUrls` (photos attached to reviews); these are not copied into
  `worst_reviews.json`.
- 1,353 reviews are 3-4 star and 116 are 5 star, from places that have fewer than 30 bad reviews.
- `street_view` is sparse (22 places, nearly all within about 100 m of SuiHub).
  `null` means no reference was collected, not that the place is invisible from the street.
- A few places are listed as closed or moved by their own reviewers (e.g. Kosta).
- SuiHub itself is not in the dataset: it has 40 reviews, all 4-5 star, so there is
  nothing to roast.

## Do not use

- `raw/places_STALE.json`, `raw/places_streetview_STALE.json`: from an earlier
  scrape, with wrong Street View fields. The per-place files in `raw/places/` have
  the corrected parse.
- `raw/`, `raw_wide/`: leftovers of that earlier scrape, kept for reference only.

## Retired scripts

`scraper/prescrape.py` and `scraper/enumerate_wide.py` send requests to Google
directly. They are retired. **Do not run them.** Only `scraper/build_dataset.py`
should be run.

## App-facing files: `app_places.json`, `app_places_streetview.json`

Built offline (no network) by `python3 scraper/build_app_data.py` from
`worst_reviews.json`, `apify/reviews_*.json` and every `curated/*.json`.
Rerun it whenever a curated file lands; invalid files are skipped with a warning, and
picks whose place or review no longer exists are dropped with a warning.

- `app_places.json`: all places, sorted by distance from SuiHub, then `place_id`. Per place: the basic
  fields, `image_url`, `has_street_view`, `street_view`, `curated`, `picks`, `reviews`.
- `app_places_streetview.json`: same structure, only the places with `has_street_view: true`.
- `image_url`: the place's cover photo on Google's image CDN (`lh3.googleusercontent.com`).
  Hotlinked, not downloaded; never fetched or checked, so it may expire.
- `has_street_view`: `true` = a panorama reference is known; `null` = NOT CHECKED (not "no").
- `picks`: curated funniest harmless reviews, best first, joined with the full review
  (`review_id, stars, quote, hook, funny, text_en, date, owner_reply`). Empty with
  `curated: false` until that place has been curated.
- `reviews`: all text reviews, without the `url` field (it was always null).
- Reviews are individual customers' claims: attribute them, never state them as fact.

## Adding more places

Everything is append-only and keyed by `place_id` / `review_id`, so new Apify runs can be
added without breaking or duplicating anything:

1. List the place IDs already present, and exclude them from the new Apify run:
   `python3 -c "import json; print('\n'.join(p['place_id'] for p in json.load(open('data/worst_reviews.json'))['places']))"`
2. Save the run's items as `data/apify/reviews_<label>.json` (do not edit or rename the existing dumps).
3. `python3 scraper/build_app_data.py --scrub-raw` (drops reviewer fields and review photos
   from the raw dumps so they are safe to commit; a no-op on files already scrubbed).
4. `python3 scraper/build_dataset.py`, then `python3 scraper/build_app_data.py`.

Notes:

- `place_id` and `review_id` are stable keys. Consumers must key on them, never on array
  position: new places are sorted in by distance, so indexes shift.
- If a place is scraped again, its new reviews are added, but its name, rating and
  review_count stay as in the dump whose filename sorts first.
- New places that are not in `apify/candidates_1500m.json` have `distance_m: null` and no
  `street_view` in `worst_reviews.json` (they sort last there). `app_places.json` computes
  their distance from the coordinates and sorts them in; `has_street_view` stays null (unchecked).
- Curated picks live in `data/curated/*.json`; add a new file for new places rather than
  editing an old one. Later files (by filename) extend earlier ones, duplicates are ignored.

## Drivable filter (`on_road`)

Three app files, same structure, all written by `python3 scraper/build_app_data.py`:

- `app_places.json`: all places.
- `app_places_streetview.json`: only places with `has_street_view: true` (panorama reference known).
- `app_places_drivable.json`: only places with `on_road: true`, i.e. places a taxi can drive past.
  Street View is CONFIRMED there only where `has_street_view` is true; for the rest it is
  ASSUMED (Google Street View covers drivable streets in central Athens) and was not checked.

Every place carries `on_road`, `on_road_basis`, `road_distance_m`, `road_name`, `road_type`,
`road_point` (`{lat, lng}`, closest point on the road: where the taxi "passes" the place),
`walkway_distance_m`, `walkway_type`, `walkway_name`, `service_road_distance_m`.

`on_road` is an estimate from OpenStreetMap geometry, not a checked fact. It is true when:

1. the nearest drivable way (motorway, trunk, primary, secondary, tertiary, unclassified,
   residential, living_street and links; not `access=no/private`, `motor_vehicle=no`,
   `vehicle=no`, `area=yes`; `service` roads do not count) is within 25 m of the place, or
   within 35 m when it is a primary/secondary/tertiary road (wide, centre line far from the shops); and
2. the place is not on a car-free street: no `highway=pedestrian` way or square, named path,
   or road closed to motor vehicles within 12 m that is more than 8 m nearer than that road.

Distances are from the place's map pin to the way's centre line. A place on a pedestrian
street right at a corner with a road can go either way; `on_road_basis` shows the evidence.

The road data is cached in `data/osm/roads_1700m.json` (all `highway=*` ways within about
1,700 m of SuiHub), fetched once with `python3 scraper/fetch_osm_roads.py`. Without the cache
the build still runs: the fields are null and the drivable file is empty.
Road data © OpenStreetMap contributors, available under the Open Database License (ODbL).

`data/osm/roads_1700m.json` and `data/places_ready.json` are also read at runtime by `src/route/builder.mjs`, which builds routes to custom destinations. Both are bundled into the Vercel function through `includeFiles` in `vercel.json` (`data/routes/**`, `data/osm/roads_1700m.json`, `data/places_ready.json`), so renaming or moving them breaks custom destinations in production.

The committed `data/routes/suihub_to_parliament.json` was built from an older `places_ready.json` (commit 00fb5d6) and differs from what the builder produces today (7 of 10 stops in common). It is intentionally not regenerated.

## Demo set: `places_ready.json` (use this file for the demo)

Written by `python3 scraper/build_app_data.py`. Same place structure as `app_places.json`, but only
places where `on_road` is true AND `street_view_check.has_street_view` is true AND `image_url` is set
AND the place has at least one curated pick (uncurated places appear after their curated file lands and a rerun),
and WITHOUT the raw `reviews` list (only the curated `picks`).

- Preliminary: more places will be appended. Key on `place_id` / `review_id`, never on array position.
- `on_road` is an OpenStreetMap-based estimate (see above), not a checked fact.
- `street_view_check` (`has_street_view, pano_id, pano_lat, pano_lng, pano_distance_m, heading,
  pano_date, is_official_google_pano, source`) comes from every `apify/streetview/streetview_by_place*.json` (merged; a later file never turns a true into false).
  True means a panorama exists within 30 m of the place pin, not that the storefront is visible.
  Ignore the older `has_street_view` / `street_view` fields in this file.
- `picks` are individual customers' claims: attribute them ("one reviewer says..."), never state them as fact.
- `image_url` is hotlinked from Google's image CDN and untested; it may stop working.
