#!/usr/bin/env python3
"""Build the app-facing data files. Offline: reads local JSON only, no network.

Inputs : data/worst_reviews.json, data/apify/reviews_*.json, data/curated/*.json (optional)
Outputs: data/app_places.json, data/app_places_streetview.json

Safe to rerun at any time (when curated files land, or after new Apify dumps were added
and scraper/build_dataset.py was rerun):
    python3 scraper/build_app_data.py

Make the raw Apify dumps safe to commit (drops reviewer fields and review photos, in place):
    python3 scraper/build_app_data.py --scrub-raw
"""
import collections
import glob
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
SCRUB_KEYS = ["reviewImageUrls", "reviewerId", "reviewerUrl", "reviewerPhotoUrl",
              "reviewerNumberOfReviews", "isLocalGuide", "name"]
PLACE_KEYS = ["place_id", "name", "category", "address", "lat", "lng",
              "distance_m", "rating", "review_count", "maps_url"]
SV_KEYS = ["pano_id", "pano_lat", "pano_lng", "heading", "thumbnail_url", "street_view_url"]
REVIEW_KEYS = ["review_id", "stars", "text_en", "text_original", "language",
               "date", "owner_reply", "likes"]


def warn(msg):
    print("WARNING: " + msg, file=sys.stderr)


def load_images():
    """placeId -> most common non-empty imageUrl across the raw Apify items."""
    seen = collections.defaultdict(collections.Counter)
    for path in sorted(glob.glob(os.path.join(DATA, "apify", "reviews_*.json"))):
        try:
            with open(path, encoding="utf-8") as f:
                items = json.load(f)
        except (OSError, ValueError) as e:
            warn("skipping %s: %s" % (os.path.basename(path), e))
            continue
        for it in items if isinstance(items, list) else []:
            if isinstance(it, dict) and it.get("placeId") and it.get("imageUrl"):
                seen[it["placeId"]][it["imageUrl"]] += 1
    return {pid: c.most_common(1)[0][0] for pid, c in seen.items()}


def load_curated():
    """Every data/curated/*.json, in filename order. Returns ({place_id: [pick, ...]}, [files loaded]).

    Later files extend earlier ones; duplicates (same review_id) are dropped in main().
    """
    picks, loaded = {}, []
    paths = sorted(glob.glob(os.path.join(DATA, "curated", "*.json")))
    if not paths:
        warn("no curated files in data/curated/ yet; every place gets curated=false")
    for path in paths:
        name = os.path.basename(path)
        try:
            with open(path, encoding="utf-8") as f:
                part = json.load(f)
            if not isinstance(part, list):
                raise ValueError("expected a list")
        except (OSError, ValueError) as e:
            warn("curated/%s is not valid yet, skipped (%s)" % (name, e))
            continue
        loaded.append(name)
        for entry in part:
            if not isinstance(entry, dict) or not entry.get("place_id"):
                continue
            plist = entry.get("picks")
            plist = [p for p in plist if isinstance(p, dict) and p.get("review_id")] \
                if isinstance(plist, list) else []
            picks.setdefault(entry["place_id"], []).extend(plist)
    return picks, loaded


def scrub_raw():
    """Remove reviewer fields and review photos from data/apify/reviews_*.json, in place."""
    for path in sorted(glob.glob(os.path.join(DATA, "apify", "reviews_*.json"))):
        before = os.path.getsize(path)
        with open(path, encoding="utf-8") as f:
            items = json.load(f)
        removed = 0
        for it in items:
            if isinstance(it, dict):
                for k in SCRUB_KEYS:
                    if k in it:
                        del it[k]
                        removed += 1
        if removed:
            tmp = path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(items, f, ensure_ascii=False, indent=1)
                f.write("\n")
            os.replace(tmp, path)
        print("%s: %d items, %d keys removed, %d -> %d bytes" % (
            os.path.basename(path), len(items), removed, before, os.path.getsize(path)))


def haversine_m(lat1, lng1, lat2, lng2):
    a = math.sin(math.radians(lat2 - lat1) / 2) ** 2 + math.cos(math.radians(lat1)) * \
        math.cos(math.radians(lat2)) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(a))


def write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(tmp, path)


def counts(places):
    return {
        "places": len(places),
        "places_with_image": sum(1 for p in places if p["image_url"]),
        "places_with_street_view_known": sum(1 for p in places if p["has_street_view"]),
        "curated_places": sum(1 for p in places if p["curated"]),
        "total_picks": sum(len(p["picks"]) for p in places),
        "reviews": sum(len(p["reviews"]) for p in places),
    }


def main():
    if "--scrub-raw" in sys.argv[1:]:
        scrub_raw()
        return
    with open(os.path.join(DATA, "worst_reviews.json"), encoding="utf-8") as f:
        src = json.load(f)
    images = load_images()
    curated, loaded = load_curated()
    known_ids = {p["place_id"] for p in src["places"]}
    for pid in curated:
        if pid not in known_ids:
            warn("curated place_id %s is not in worst_reviews.json, ignored" % pid)

    center = (src.get("meta") or {}).get("center") or {}
    places, seen_places = [], set()
    for p in src["places"]:
        if p["place_id"] in seen_places:
            warn("place_id %s appears twice in worst_reviews.json, second copy ignored" % p["place_id"])
            continue
        seen_places.add(p["place_id"])
        out = {k: p.get(k) for k in PLACE_KEYS}
        # Places added by later Apify runs are not in the candidates list, so they arrive
        # without a distance. Compute it from the coordinates so the order stays meaningful.
        if out["distance_m"] is None and None not in (out["lat"], out["lng"],
                                                      center.get("lat"), center.get("lng")):
            out["distance_m"] = round(haversine_m(center["lat"], center["lng"], out["lat"], out["lng"]), 1)
        out["image_url"] = images.get(p["place_id"])
        sv = p.get("street_view")
        if isinstance(sv, dict) and sv.get("pano_id"):
            out["has_street_view"] = True
            out["street_view"] = {k: sv.get(k) for k in SV_KEYS}
        else:
            out["has_street_view"] = None  # not checked, NOT "no"
            out["street_view"] = None

        reviews, by_id = [], {}
        for r in p.get("reviews", []):
            if r.get("review_id") in by_id:
                continue  # never emit the same review twice
            r = {k: r.get(k) for k in REVIEW_KEYS}
            by_id[r["review_id"]] = r
            reviews.append(r)
        picks, used = [], set()
        for pk in curated.get(p["place_id"], []):
            rid = pk["review_id"]
            r = by_id.get(rid)
            if r is None:
                warn("pick %s not found in place %s (%s), dropped" % (rid, p["place_id"], p["name"]))
                continue
            if rid in used:
                continue
            used.add(rid)
            picks.append({
                "review_id": rid, "stars": r["stars"],
                "quote": pk.get("quote"), "hook": pk.get("hook"), "funny": pk.get("funny"),
                # quote only: the full text of a picked review can contain a serious
                # allegation that the curated excerpt deliberately leaves out
                "date": r["date"],
            })
        out["curated"] = p["place_id"] in curated
        out["picks"] = picks
        out["reviews"] = reviews
        places.append(out)

    # Deterministic order, independent of the order new dumps were added in.
    places.sort(key=lambda p: (p["distance_m"] is None, p["distance_m"] or 0, p["place_id"]))

    sm = src.get("meta", {})

    def meta_for(subset, extra_note=None):
        notes = [
            "Reviews are individual customers' claims, not verified facts. Attribute them as such "
            "('one reviewer says...'); never state them as true about a business.",
            "has_street_view: true = a panorama reference is known; null = NOT CHECKED (it does not mean 'no').",
            "image_url is the place's cover photo on Google's image CDN (lh3.googleusercontent.com); "
            "it is hotlinked, not downloaded, and may stop working.",
            "place_id and review_id are stable keys. More places and reviews get appended by later "
            "runs and the order can change: key on the ids, never on array position.",
            "picks = hand-curated funniest harmless reviews, best first; empty list and curated=false "
            "means the place has not been curated yet. reviews = all text reviews for the place.",
        ]
        if extra_note:
            notes.append(extra_note)
        return {
            "center": sm.get("center"),
            "radius_m": sm.get("radius_m"),
            "source": sm.get("source"),
            "counts": counts(subset),
            "curated_files_loaded": loaded,
            "notes": notes,
        }

    sv_places = [p for p in places if p["has_street_view"]]
    out_all = os.path.join(DATA, "app_places.json")
    out_sv = os.path.join(DATA, "app_places_streetview.json")
    write_json(out_all, {"meta": meta_for(places), "places": places})
    write_json(out_sv, {"meta": meta_for(
        sv_places, "Subset of app_places.json: only places with has_street_view true."),
        "places": sv_places})

    for label, path, subset in (("app_places.json", out_all, places),
                                ("app_places_streetview.json", out_sv, sv_places)):
        print("%s (%.1f KB): %s" % (label, os.path.getsize(path) / 1024.0,
                                    json.dumps(counts(subset))))
    print("curated files loaded: %s" % (loaded or "none"))


if __name__ == "__main__":
    main()
