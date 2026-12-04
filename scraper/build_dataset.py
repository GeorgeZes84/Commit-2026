"""Build data/worst_reviews.json from the Apify review dumps in data/apify/.

Offline: makes no network requests. Place metadata (coordinates, distance from SuiHub,
Street View reference where one was found) comes from data/apify/candidates_1500m.json.

    python3 scraper/build_dataset.py
"""
import glob
import html
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
SUIHUB = {"name": "SuiHub Athens", "lat": 37.978615, "lng": 23.729095}


def clean(s):
    if not s:
        return None
    return html.unescape(re.sub(r"<br\s*/?>", "\n", s)).strip() or None


def main():
    cands = {p["place_id"]: p for p in json.load(open(os.path.join(DATA, "apify", "candidates_1500m.json")))}
    # Per-place files in data/raw/places/ carry the corrected Street View parse; prefer them
    # over the candidates list, whose Street View fields are mostly empty.
    sv = {pid: c["street_view_data"] for pid, c in cands.items() if c.get("street_view")}
    for f in glob.glob(os.path.join(DATA, "raw", "places", "*.json")):
        p = json.load(open(f))
        if p.get("street_view") and p.get("place_id"):
            sv[p["place_id"]] = p.get("street_view_data")
    places, seen = {}, set()
    for f in sorted(glob.glob(os.path.join(DATA, "apify", "reviews_*.json"))):
        for it in json.load(open(f)):
            pid, rid = it.get("placeId"), it.get("reviewId")
            if not pid or rid in seen:
                continue
            seen.add(rid)
            c = cands.get(pid, {})
            loc = it.get("location") or {}
            pl = places.setdefault(pid, {
                "place_id": pid,
                "name": it.get("title"),
                "category": it.get("categoryName"),
                "address": it.get("address"),
                "lat": loc.get("lat", c.get("lat")),
                "lng": loc.get("lng", c.get("lng")),
                "distance_m": c.get("distance_m"),
                "rating": it.get("totalScore"),
                "review_count": it.get("reviewsCount"),
                "maps_url": it.get("url"),
                "street_view": sv.get(pid),
                "reviews": [],
            })
            text = clean(it.get("text"))
            if not text:
                continue  # star-only reviews are useless for the driver
            pl["reviews"].append({
                "review_id": rid,
                "stars": it.get("stars"),
                "text_en": clean(it.get("textTranslated")) or text,
                "text_original": text,
                "language": it.get("originalLanguage") or it.get("language"),
                "date": (it.get("publishedAtDate") or "")[:10] or None,
                "url": it.get("reviewUrl"),
                "owner_reply": clean(it.get("responseFromOwnerText")),
                "likes": it.get("likesCount") or 0,
            })
    out = [p for p in places.values() if p["reviews"]]
    for p in out:
        p["reviews"].sort(key=lambda r: (r["stars"] or 9, -r["likes"], -len(r["text_en"])))
    out.sort(key=lambda p: (p["distance_m"] is None, p["distance_m"] or 0))
    n = sum(len(p["reviews"]) for p in out)
    doc = {
        "meta": {
            "center": SUIHUB,
            "radius_m": 1500,
            "source": "Google Maps reviews via Apify (compass/google-maps-reviews-scraper), lowest rating first",
            "selection": "Top places within 1.5 km ranked by review_count x (5 - rating); up to 30-40 lowest-rated reviews each",
            "notes": [
                "Reviews are individual customers' claims, not verified facts. Attribute them as such.",
                "No reviewer names, profile links or photos are stored.",
                "Review url is null: Apify does not return per-review links with personal data switched off. Use the place's maps_url.",
                "street_view is present only where a panorama reference was found; null does not mean the place is not visible from the street.",
            ],
            "counts": {"places": len(out), "reviews": n,
                       "reviews_1_2_star": sum(1 for p in out for r in p["reviews"] if (r["stars"] or 9) <= 2),
                       "places_with_street_view": sum(1 for p in out if p["street_view"])},
        },
        "places": out,
    }
    path = os.path.join(DATA, "worst_reviews.json")
    with open(path, "w") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    print(path, doc["meta"]["counts"], f"{os.path.getsize(path) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
