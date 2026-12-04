#!/usr/bin/env python3
"""Fetch every OSM `highway=*` way within ~1,700 m of SuiHub and cache it.

Output: data/osm/roads_1700m.json  ({"source", "fetched_at", "elements": [way, ...]},
each way = {"type": "way", "id", "tags", "geometry": [{"lat", "lon"}, ...]}).

Run once; scraper/build_app_data.py then reads the cache and stays offline.
    python3 scraper/fetch_osm_roads.py            # Overpass, then the main OSM API as fallback
    python3 scraper/fetch_osm_roads.py --osm-api  # skip Overpass

Talks to OpenStreetMap servers only. Road data (c) OpenStreetMap contributors, ODbL.
"""
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "osm", "roads_1700m.json")
LAT, LNG, RADIUS_M = 37.978615, 23.729095, 1700
UA = "osm-roads-fetch/1.0"
OVERPASS = ["https://overpass-api.de/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter",
            "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
QUERY = "[out:json][timeout:60];way(around:%d,%f,%f)[highway];out tags geom;" % (RADIUS_M, LAT, LNG)
requests_made = 0


def http(url, data=None, timeout=120):
    global requests_made
    requests_made += 1
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def from_overpass():
    for url in OVERPASS:
        try:
            d = json.loads(http(url, urllib.parse.urlencode({"data": QUERY}).encode()))
            if d.get("elements"):
                return url, [e for e in d["elements"] if e.get("type") == "way" and e.get("geometry")]
            print("%s: empty answer" % url, file=sys.stderr)
        except (OSError, ValueError) as e:
            print("%s failed: %s" % (url, e), file=sys.stderr)
    return None, None


def from_osm_api():
    """Main OSM API map call over a 2x2 grid of bbox tiles; a tile that is too big is split in 4."""
    dlat = RADIUS_M / 111320.0
    dlng = RADIUS_M / (111320.0 * math.cos(math.radians(LAT)))
    s, n, w, e = LAT - dlat, LAT + dlat, LNG - dlng, LNG + dlng
    mlat, mlng = (s + n) / 2, (w + e) / 2
    todo = [(w, s, mlng, mlat), (mlng, s, e, mlat), (w, mlat, mlng, n), (mlng, mlat, e, n)]
    nodes, ways = {}, {}
    while todo:
        box = todo.pop()
        url = "https://api.openstreetmap.org/api/0.6/map.json?bbox=%.6f,%.6f,%.6f,%.6f" % box
        try:
            d = json.loads(http(url))
        except urllib.error.HTTPError as err:
            if err.code not in (400, 509) or requests_made > 30:
                raise
            print("tile too big (%s), splitting" % err.code, file=sys.stderr)
            bw, bs, be, bn = box
            xm, ym = (bw + be) / 2, (bs + bn) / 2
            todo += [(bw, bs, xm, ym), (xm, bs, be, ym), (bw, ym, xm, bn), (xm, ym, be, bn)]
            continue
        for el in d.get("elements", []):
            if el["type"] == "node":
                nodes[el["id"]] = (el["lat"], el["lon"])
            elif el["type"] == "way" and (el.get("tags") or {}).get("highway"):
                ways[el["id"]] = el
        time.sleep(1)
    out = []
    for wid, el in sorted(ways.items()):
        geom = [{"lat": nodes[i][0], "lon": nodes[i][1]} for i in el.get("nodes", []) if i in nodes]
        if len(geom) >= 2:
            out.append({"type": "way", "id": wid, "tags": el["tags"], "geometry": geom})
    return "https://api.openstreetmap.org/api/0.6/map (bbox tiles)", out


def main():
    src = ways = None
    if "--osm-api" not in sys.argv[1:]:
        src, ways = from_overpass()
    if not ways:
        src, ways = from_osm_api()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT + ".tmp", "w", encoding="utf-8") as f:
        json.dump({
            "source": src, "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "center": {"lat": LAT, "lng": LNG}, "radius_m": RADIUS_M,
            "attribution": "(c) OpenStreetMap contributors, ODbL 1.0",
            "elements": ways}, f, ensure_ascii=False)
    os.replace(OUT + ".tmp", OUT)
    print("%d highway ways from %s, %d request(s), %.0f KB -> %s" % (
        len(ways), src, requests_made, os.path.getsize(OUT) / 1024.0, OUT))


if __name__ == "__main__":
    main()
