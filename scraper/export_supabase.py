#!/usr/bin/env python3
"""Write Supabase upload payloads from the built data files. Stdlib only, offline.

  python3 scraper/export_supabase.py

Reads  data/places_ready.json, data/routes/*.json
Writes supabase/payload/{places,picks,routes}.json (arrays of rows matching supabase/schema.sql)
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "supabase" / "payload"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def main():
    places_in = json.loads((ROOT / "data" / "places_ready.json").read_text(encoding="utf-8"))["places"]
    places, picks, seen, dupes = [], [], set(), 0
    for p in places_in:
        road = p.get("road_point") or {}
        sv = p.get("street_view_check") or {}
        places.append({
            "place_id": p["place_id"],
            "name": p.get("name"),
            "category": p.get("category"),
            "address": p.get("address"),
            "lat": p.get("lat"),
            "lng": p.get("lng"),
            "distance_m": p.get("distance_m"),
            "rating": p.get("rating"),
            "review_count": p.get("review_count"),
            "maps_url": p.get("maps_url"),
            "image_url": p.get("image_url"),
            "road_name": p.get("road_name"),
            "road_type": p.get("road_type"),
            "road_distance_m": p.get("road_distance_m"),
            "road_lat": road.get("lat"),
            "road_lng": road.get("lng"),
            "pano_id": sv.get("pano_id"),
            "pano_lat": sv.get("pano_lat"),
            "pano_lng": sv.get("pano_lng"),
            "pano_heading": sv.get("heading"),
            "pano_date": sv.get("pano_date"),
        })
        rank = 0
        for k in p.get("picks") or []:
            rid = k.get("review_id")
            if not rid or rid in seen:
                dupes += 1
                continue
            seen.add(rid)
            rank += 1
            d = k.get("date")
            picks.append({
                "review_id": rid,
                "place_id": p["place_id"],
                "stars": k.get("stars"),
                "quote": k.get("quote"),
                "hook": k.get("hook"),
                "funny": k.get("funny"),
                "review_date": d if isinstance(d, str) and DATE_RE.match(d) else None,
                "rank": rank,
            })

    routes = []
    for f in sorted((ROOT / "data" / "routes").glob("*.json")):
        r = json.loads(f.read_text(encoding="utf-8"))
        routes.append({k: r.get(k) for k in ("id", "origin", "destination", "geometry", "pois", "meta")})

    OUT.mkdir(parents=True, exist_ok=True)
    for name, rows in (("places", places), ("picks", picks), ("routes", routes)):
        path = OUT / f"{name}.json"
        path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        print(f"{name}.json: {len(rows)} rows, {path.stat().st_size / 1024:.1f} KB")
    print(f"duplicate or id-less picks skipped: {dupes}")
    ids = {p["place_id"] for p in places}
    orphans = [k for k in picks if k["place_id"] not in ids]
    assert not orphans, f"{len(orphans)} picks reference a missing place"
    assert len(ids) == len(places), "duplicate place_id"


if __name__ == "__main__":
    main()
