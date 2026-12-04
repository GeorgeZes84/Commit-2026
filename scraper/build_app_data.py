#!/usr/bin/env python3
"""Build the app-facing data files. Offline: reads local JSON only, no network.

Inputs : data/worst_reviews.json, data/apify/reviews_*.json, data/curated/*.json (optional),
         data/osm/roads_1700m.json (optional cache, made once by scraper/fetch_osm_roads.py)
         data/apify/streetview/streetview_by_place*.json (optional Street View checks, all merged)
Outputs: data/app_places.json, data/app_places_streetview.json, data/app_places_drivable.json,
         data/places_ready.json (demo set: drivable + Street View + image, picks only)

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


# --- "is this place on a drivable road" (estimate from OpenStreetMap geometry) -------------
DRIVABLE = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
            "residential", "living_street", "motorway_link", "trunk_link", "primary_link",
            "secondary_link", "tertiary_link"}
WALKWAY = {"pedestrian", "footway", "path", "steps", "cycleway", "track"}
ROAD_MAX_M = 25.0        # nearest drivable way (centre line) must be this close...
ROAD_MAX_WIDE_M = 35.0   # ...or this close when it is a wide road (classes below)
WIDE = {"motorway", "trunk", "primary", "secondary", "tertiary"}
PED_MARGIN_M = 8.0       # ...and no pedestrian street nearer than it by more than this
PED_ON_M = 12.0          # the pedestrian street itself must be this close to count
ROAD_FIELDS = ["on_road", "on_road_basis", "road_distance_m", "road_name", "road_type",
               "road_point", "walkway_distance_m", "walkway_type", "walkway_name",
               "service_road_distance_m"]


def load_roads():
    """Cached OSM ways -> list of (kind, highway, name, is_area, [(lat, lng), ...]) or None."""
    path = os.path.join(DATA, "osm", "roads_1700m.json")
    try:
        with open(path, encoding="utf-8") as f:
            elements = json.load(f)["elements"]
    except (OSError, ValueError, KeyError) as e:
        warn("no usable OSM road cache (%s); on_road fields are null. "
             "Run: python3 scraper/fetch_osm_roads.py" % e)
        return None
    ways = []
    for el in elements:
        t = el.get("tags") or {}
        hw = t.get("highway")
        pts = [(g["lat"], g["lon"]) for g in el.get("geometry") or [] if g]
        if len(pts) < 2:
            continue
        closed = t.get("access") in ("no", "private")
        no_cars = closed or t.get("motor_vehicle") in ("no", "private") or \
            t.get("vehicle") in ("no", "private")
        is_area = t.get("area") == "yes" and pts[0] == pts[-1]
        if hw in DRIVABLE and not no_cars and t.get("area") != "yes":
            kind = "road"
        elif hw == "service" and not no_cars and t.get("area") != "yes":
            kind = "service"
        elif hw in WALKWAY or (hw in DRIVABLE and no_cars and not closed):
            kind = "walk"
        else:
            continue
        name = t.get("name:en") or t.get("int_name") or t.get("name")
        lats, lngs = [a for a, _ in pts], [b for _, b in pts]
        ways.append((kind, hw, name, is_area, pts, (min(lats), max(lats), min(lngs), max(lngs))))
    return ways


def _nearest(ways, lat, lng, kinds, pred=None, reach_m=400.0):
    """Nearest way of the given kinds: (distance_m, highway, name, (lat, lng)) or None."""
    ky, kx = 111320.0, 111320.0 * math.cos(math.radians(lat))
    dlat, dlng = reach_m / ky, reach_m / kx
    best = None
    for kind, hw, name, is_area, pts, (s, n, w, e) in ways:
        if kind not in kinds or (pred and not pred(hw, name)):
            continue
        if n < lat - dlat or s > lat + dlat or e < lng - dlng or w > lng + dlng:
            continue
        xy = [((b - lng) * kx, (a - lat) * ky) for a, b in pts]
        if is_area:  # standing inside a pedestrian square counts as distance 0
            inside = False
            for (x1, y1), (x2, y2) in zip(xy, xy[1:]):
                if (y1 > 0) != (y2 > 0) and 0 < x1 + (0 - y1) * (x2 - x1) / (y2 - y1):
                    inside = not inside
            if inside:
                return (0.0, hw, name, (lat, lng))
        for (x1, y1), (x2, y2) in zip(xy, xy[1:]):
            dx, dy = x2 - x1, y2 - y1
            L = dx * dx + dy * dy
            t = 0.0 if L == 0 else max(0.0, min(1.0, -(x1 * dx + y1 * dy) / L))
            px, py = x1 + t * dx, y1 + t * dy
            d = math.hypot(px, py)
            if best is None or d < best[0]:
                best = (d, hw, name, (lat + py / ky, lng + px / kx))
    return best


def road_fields(ways, lat, lng):
    if ways is None or lat is None or lng is None:
        return {k: None for k in ROAD_FIELDS}
    road = _nearest(ways, lat, lng, ("road",))
    walk = _nearest(ways, lat, lng, ("walk",))
    ped = _nearest(ways, lat, lng, ("walk",), lambda hw, name: hw != "footway" and hw != "steps"
                   and hw != "cycleway" and (hw != "path" or name))
    svc = _nearest(ways, lat, lng, ("service",))
    rd = road[0] if road else None
    rname = (road[2] or "unnamed") if road else None
    out = {
        "road_distance_m": round(rd, 1) if road else None,
        "road_name": road[2] if road else None,
        "road_type": road[1] if road else None,
        "road_point": {"lat": round(road[3][0], 7), "lng": round(road[3][1], 7)} if road else None,
        "walkway_distance_m": round(walk[0], 1) if walk else None,
        "walkway_type": walk[1] if walk else None,
        "walkway_name": walk[2] if walk else None,
        "service_road_distance_m": round(svc[0], 1) if svc else None,
    }
    limit = ROAD_MAX_WIDE_M if road and road[1] in WIDE else ROAD_MAX_M
    ped_txt = "%s '%s' %.0f m" % (ped[1], ped[2] or "unnamed", ped[0]) if ped else None
    if road is None or rd > limit:
        on = False
        why = "no drivable road within %.0f m (nearest: %s)" % (
            limit, "%s '%s' at %.0f m" % (road[1], rname, rd) if road else "none within 400 m")
        if ped and ped[0] <= ROAD_MAX_M:
            why += "; on/next to car-free %s" % ped_txt
        elif svc and svc[0] <= ROAD_MAX_M:
            why += "; only a service road at %.0f m" % svc[0]
    elif ped and ped[0] <= PED_ON_M and rd - ped[0] > PED_MARGIN_M:
        on = False
        why = "car-free %s is nearer than drivable %s '%s' %.0f m" % (ped_txt, road[1], rname, rd)
    else:
        on = True
        why = "drivable %s '%s' %.0f m away" % (road[1], rname, rd)
        if ped and ped[0] < rd:
            why += " (car-free %s also close)" % ped_txt
    out["on_road"] = on
    out["on_road_basis"] = "OSM-based estimate: " + why
    return out


SV_CHECK_KEYS = ["has_street_view", "pano_id", "pano_lat", "pano_lng", "pano_distance_m",
                 "heading", "pano_date", "is_official_google_pano"]


def load_streetview_check():
    """place_id -> Street View check from the Apify runs, or {} when no file is present.

    Reads every streetview_by_place*.json in filename order. A later file never replaces
    an earlier has_street_view true with a non-true result.
    """
    out = {}
    pattern = os.path.join(DATA, "apify", "streetview", "streetview_by_place*.json")
    for path in sorted(glob.glob(pattern)):
        try:
            with open(path, encoding="utf-8") as f:
                rows = json.load(f)
            if not isinstance(rows, list):
                raise ValueError("expected a list")
        except (OSError, ValueError) as e:
            warn("%s is not usable, skipped (%s)" % (os.path.basename(path), e))
            continue
        for r in rows:
            if isinstance(r, dict) and r.get("place_id"):
                old = out.get(r["place_id"])
                if old and old["has_street_view"] is True and r.get("has_street_view") is not True:
                    continue
                check = {k: r.get(k) for k in SV_CHECK_KEYS}
                check["source"] = "apify"
                out[r["place_id"]] = check
    return out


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

    roads = load_roads()
    sv_checks = load_streetview_check()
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
        if sv_checks:  # separate, newer check of all places; None = this place was not in it
            out["street_view_check"] = sv_checks.get(p["place_id"])
        out.update(road_fields(roads, out["lat"], out["lng"]))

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

    def meta_for(subset, extra_note=None, extra_counts=None):
        notes = [
            "Reviews are individual customers' claims, not verified facts. Attribute them as such "
            "('one reviewer says...'); never state them as true about a business.",
            "has_street_view: true = a panorama reference is known; null = NOT CHECKED (it does not mean 'no').",
            "image_url is the place's cover photo on Google's image CDN (lh3.googleusercontent.com); "
            "it is hotlinked, not downloaded, and may stop working.",
            "place_id and review_id are stable keys. More places and reviews get appended by later "
            "runs and the order can change: key on the ids, never on array position.",
            "on_road and the road_*/walkway_* fields are an ESTIMATE from OpenStreetMap geometry "
            "(see on_road_basis), not a checked fact; null = no OSM cache at build time. "
            "Road data (c) OpenStreetMap contributors, ODbL.",
            "picks = hand-curated funniest harmless reviews, best first; empty list and curated=false "
            "means the place has not been curated yet. reviews = all text reviews for the place.",
        ]
        if extra_note:
            notes.append(extra_note)
        c = counts(subset)
        if extra_counts:
            c.update(extra_counts)
        return {
            "center": sm.get("center"),
            "radius_m": sm.get("radius_m"),
            "source": sm.get("source"),
            "counts": c,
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

    dr_places = [p for p in places if p["on_road"]]
    out_dr = os.path.join(DATA, "app_places_drivable.json")
    dr_sv = sum(1 for p in dr_places if p["has_street_view"])
    dr_sv_dist = [p["distance_m"] for p in dr_places if p["has_street_view"]
                  and p["distance_m"] is not None]
    dr_sv_reach = "the farthest confirmed one is %d m from SuiHub" % math.ceil(max(dr_sv_dist)) \
        if dr_sv_dist else "none confirmed"
    write_json(out_dr, {"meta": meta_for(
        dr_places,
        "Subset of app_places.json: only places with on_road true, i.e. places a taxi can drive "
        "past. on_road is an ESTIMATE from OpenStreetMap geometry: nearest drivable way within "
        "%d m (%d m for primary/secondary/tertiary roads) and no car-free street within %d m "
        "that is more than %d m nearer. Street View presence is CONFIRMED only where "
        "has_street_view is true (%d of the %d places here; %s) "
        "and is otherwise ASSUMED, on the basis that Google Street View covers "
        "drivable streets in central Athens. That assumption was NOT checked. road_point is the "
        "closest point on the road: use it as the spot where the taxi passes the place." % (
            ROAD_MAX_M, ROAD_MAX_WIDE_M, PED_ON_M, PED_MARGIN_M, dr_sv, len(dr_places), dr_sv_reach),
        {"drivable_places": len(dr_places),
         "drivable_with_confirmed_street_view": dr_sv,
         "drivable_street_view_assumed_not_checked": len(dr_places) - dr_sv,
         "drivable_total_picks": sum(len(p["picks"]) for p in dr_places)}),
        "places": dr_places})
    if roads is None:
        warn("app_places_drivable.json is empty: no OSM road cache")

    # places_ready.json: the demo set. Drivable + Street View confirmed + has an image
    # + at least one curated pick (uncurated places appear after their curated file lands),
    # and without the raw reviews (they contain serious allegations; picks are the vetted excerpts).
    ready = [{k: v for k, v in p.items() if k != "reviews"} for p in places
             if p["on_road"] is True and p["image_url"] and p["picks"]
             and (p.get("street_view_check") or {}).get("has_street_view") is True]
    out_ready = os.path.join(DATA, "places_ready.json")
    ready_counts = {"places": len(ready), "picks": sum(len(p["picks"]) for p in ready),
                    "places_without_picks": sum(1 for p in ready if not p["picks"])}
    write_json(out_ready, {"meta": {
        "status": "PRELIMINARY: more places will be appended. Key on place_id / review_id, "
                  "never on array position.",
        "selection_rule": "Subset of app_places.json: on_road is true AND "
                          "street_view_check.has_street_view is true AND image_url is non-empty "
                          "AND the place has at least one curated pick.",
        "center": sm.get("center"),
        "radius_m": sm.get("radius_m"),
        "source": sm.get("source"),
        "counts": ready_counts,
        "curated_files_loaded": loaded,
        "notes": [
            "on_road is an ESTIMATE from OpenStreetMap geometry (see on_road_basis), not a "
            "checked fact. Road data (c) OpenStreetMap contributors, ODbL.",
            "street_view_check (source: apify) true means a Street View panorama exists within "
            "30 m of the place's map pin. It does NOT mean the storefront is visible in it. "
            "heading is the computed bearing from the panorama to the pin. The older "
            "has_street_view / street_view fields come from an earlier source: ignore them here.",
            "picks are individual customers' claims, not verified facts. Attribute them as such "
            "('one reviewer says...'); never state them as true about a business.",
            "The raw reviews list is deliberately left out of this file; picks are the vetted excerpts.",
            "image_url is hotlinked from Google's image CDN (lh3.googleusercontent.com); it was "
            "never fetched or tested and may stop working.",
        ],
    }, "places": ready})
    print("places_ready.json (%.1f KB): %s" % (os.path.getsize(out_ready) / 1024.0,
                                               json.dumps(ready_counts)))
    if not sv_checks:
        warn("places_ready.json is empty: no data/apify/streetview/streetview_by_place*.json")

    for label, path, subset in (("app_places.json", out_all, places),
                                ("app_places_streetview.json", out_sv, sv_places),
                                ("app_places_drivable.json", out_dr, dr_places)):
        print("%s (%.1f KB): %s" % (label, os.path.getsize(path) / 1024.0,
                                    json.dumps(counts(subset))))
    print("curated files loaded: %s" % (loaded or "none"))


if __name__ == "__main__":
    main()
