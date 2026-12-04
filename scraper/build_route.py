#!/usr/bin/env python3
"""Build a taxi route with N points of interest along it. Offline and deterministic.

Inputs : data/places_ready.json, data/osm/roads_1700m.json (cached OpenStreetMap ways).
Outputs: data/routes/<name>.json     (README section 6 `RideRoute` + extras the app can ignore)
         data/routes/<name>.geojson  (LineString + origin/POI/destination points)

    python3 scraper/build_route.py            # SuiHub -> Hellenic Parliament, 10 POIs
    python3 scraper/build_route.py --origin 37.9786,23.7291 --dest 37.9715,23.7257 \
        --pois 8 --id suihub-acropolis-v1 --name suihub_to_acropolis --dest-name "Acropolis"

Method: directed graph of the drivable OSM ways (same highway classes as build_app_data.py,
`oneway` respected), Dijkstra on metres, then a small dynamic programme that picks N places
in driving order maximising funniness minus a detour penalty. The penalty is raised until
the route is at most --max-detour times the direct shortest path.

Road data (c) OpenStreetMap contributors, ODbL. No network access.
"""
import argparse
import heapq
import json
import math
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
DRIVABLE = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
            "residential", "living_street", "motorway_link", "trunk_link", "primary_link",
            "secondary_link", "tertiary_link"}
SKIP_WORDS = ("hotel", "rooftop", "hostel", "lodging", "apartment", "guest house", "resort")
MIN_GAP_M = 60.0      # minimum driving distance between consecutive POIs
MAX_STEP_M = 50.0     # longer geometry segments are subdivided (points stay on the segment)
LAP_FACTOR = 2.5      # a leg may be at most this x the straight line (+60 m)
PER_CATEGORY = 4      # candidates kept per category before the search (forces a category mix)


def hav(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(h))


def bearing(a, b):
    la1, la2 = math.radians(a[0]), math.radians(b[0])
    dlo = math.radians(b[1] - a[1])
    y = math.sin(dlo) * math.cos(la2)
    x = math.cos(la1) * math.sin(la2) - math.sin(la1) * math.cos(la2) * math.cos(dlo)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def load_graph():
    """-> fwd {node: [(node, metres, street)]}, rev (same, edges reversed), has_oneway_tags."""
    with open(os.path.join(DATA, "osm", "roads_1700m.json"), encoding="utf-8") as f:
        elements = json.load(f)["elements"]
    fwd, rev, tagged = {}, {}, False
    for el in sorted(elements, key=lambda e: e.get("id", 0)):
        t = el.get("tags") or {}
        if t.get("highway") not in DRIVABLE or t.get("area") == "yes":
            continue
        if t.get("access") in ("no", "private") or t.get("motor_vehicle") in ("no", "private") \
                or t.get("vehicle") in ("no", "private"):
            continue
        pts = [(round(g["lat"], 7), round(g["lon"], 7)) for g in el.get("geometry") or [] if g]
        ow = t.get("oneway")
        tagged = tagged or ow is not None
        if ow in ("-1", "reverse"):
            pts, one = pts[::-1], True
        else:
            one = ow in ("yes", "true", "1") or (ow is None and t.get("junction") == "roundabout")
        name = t.get("name:en") or t.get("int_name") or t.get("name") or "(unnamed %s)" % t["highway"]
        for a, b in zip(pts, pts[1:]):
            if a == b:
                continue
            d = hav(a, b)
            for u, v in ((a, b),) if one else ((a, b), (b, a)):
                fwd.setdefault(u, []).append((v, d, name))
                rev.setdefault(v, []).append((u, d, name))
                fwd.setdefault(v, [])
                rev.setdefault(u, [])
    return fwd, rev, tagged


def dijkstra(adj, src):
    dist, prev, pq = {src: 0.0}, {}, [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist[u]:
            continue
        for v, w, name in adj[u]:
            nd = d + w
            if nd < dist.get(v, float("inf")):
                dist[v], prev[v] = nd, (u, name)
                heapq.heappush(pq, (nd, v))
    return dist, prev


def path_to(prev, src, dst):
    """-> [(node, street used to reach it)], starting after src."""
    out = []
    while dst != src:
        u, name = prev[dst]
        out.append((dst, name))
        dst = u
    return out[::-1]


def snap(pt, nodes):
    return min(nodes, key=lambda n: (hav(pt, n), n))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--origin", default="37.978615,23.729095")
    ap.add_argument("--origin-name", default="SuiHub Athens (Agiou Markou 22)")
    ap.add_argument("--dest", default="37.97530,23.73690")
    ap.add_argument("--dest-name", default="Hellenic Parliament, Syntagma Square")
    ap.add_argument("--dest-note", default="Destination coordinate is APPROXIMATE: written from "
                    "memory, not looked up. The drive ends at the nearest drivable OSM node to it.")
    ap.add_argument("--pois", type=int, default=10)
    ap.add_argument("--id", default="suihub-parliament-v1")
    ap.add_argument("--name", default="suihub_to_parliament", help="output file stem")
    ap.add_argument("--max-detour", type=float, default=2.0)
    a = ap.parse_args()
    origin = tuple(float(x) for x in a.origin.split(","))
    dest = tuple(float(x) for x in a.dest.split(","))

    fwd, rev, tagged = load_graph()
    # Only nodes that can be reached from the start AND can reach the end are usable.
    s0 = snap(origin, fwd)
    reach = set(dijkstra(fwd, s0)[0]) & set(dijkstra(rev, s0)[0])  # strongly connected with start
    start, end = snap(origin, reach), snap(dest, reach)
    d_from_start, prev_start = dijkstra(fwd, start)
    d_to_end, _ = dijkstra(rev, end)
    direct = d_from_start[end]

    with open(os.path.join(DATA, "places_ready.json"), encoding="utf-8") as f:
        places = json.load(f)["places"]
    cands = []
    for p in sorted(places, key=lambda p: p["place_id"]):
        text = (p.get("category") or "").lower() + " " + p["name"].lower()
        if not p.get("picks") or not p.get("road_point") or any(w in text for w in SKIP_WORDS):
            continue
        rp = (p["road_point"]["lat"], p["road_point"]["lng"])
        n = snap(rp, reach)
        if hav(rp, n) > 30 or n in (start, end):
            continue
        if d_from_start[n] + d_to_end[n] > 1.6 * direct:   # corridor between the endpoints
            continue
        score = 10 * max(k.get("funny") or 0 for k in p["picks"]) + min(len(p["picks"]), 6)
        cands.append({"p": p, "node": n, "score": score})
    by_cat = {}
    for c in sorted(cands, key=lambda c: (-c["score"], c["p"]["place_id"])):
        by_cat.setdefault(c["p"].get("category"), []).append(c)
    cands = [c for group in by_cat.values() for c in group[:PER_CATEGORY]]
    cands.sort(key=lambda c: (d_from_start[c["node"]] / (d_from_start[c["node"]] + d_to_end[c["node"]]),
                              c["p"]["place_id"]))
    for c in cands:
        c["dist"], c["prev"] = dijkstra(fwd, c["node"])
    m, k = len(cands), a.pois
    if m < k:
        sys.exit("only %d candidate places in the corridor, need %d" % (m, k))

    def solve(lam):
        """Best chain of k candidates (in corridor order): max sum(score) - lam * metres."""
        neg = float("-inf")
        best = [[(neg, None)] * m for _ in range(k)]
        for j, c in enumerate(cands):
            if d_from_start[c["node"]] >= MIN_GAP_M:
                best[0][j] = (c["score"] - lam * d_from_start[c["node"]], None)
        for r in range(1, k):
            for j, c in enumerate(cands):
                for i in range(j):
                    leg = cands[i]["dist"].get(c["node"])
                    if best[r - 1][i][0] == neg or leg is None or leg < MIN_GAP_M \
                            or leg > LAP_FACTOR * hav(cands[i]["node"], c["node"]) + 60:
                        continue   # too close, or only reachable by lapping a one-way block
                    v = best[r - 1][i][0] + c["score"] - lam * leg
                    if v > best[r][j][0]:
                        best[r][j] = (v, i)
        j = max(range(m), key=lambda j: best[k - 1][j][0] - lam * d_to_end[cands[j]["node"]])
        if best[k - 1][j][0] == neg:
            return None
        chain = [j]
        for r in range(k - 1, 0, -1):
            chain.append(best[r][chain[-1]][1])
        return [cands[i] for i in chain[::-1]]

    def assemble(chain):
        """-> nodes [(node, street)], index of each POI's node, cumulative metres."""
        nodes, idx, src, prev = [(start, None)], [], start, prev_start
        for c in chain:
            nodes += path_to(prev, src, c["node"])
            idx.append(len(nodes) - 1)
            src, prev = c["node"], c["prev"]
        nodes += path_to(prev, src, end)
        cum = [0.0]
        for (x, _), (y, _) in zip(nodes, nodes[1:]):
            cum.append(cum[-1] + hav(x, y))
        return nodes, idx, cum

    def legs(ch):
        return [d_from_start[ch[0]["node"]]] + [x["dist"][y["node"]] for x, y in zip(ch, ch[1:])] \
            + [d_to_end[ch[-1]["node"]]]

    def reorder(ch):
        """Move single POIs to a better position while that shortens the drive (the corridor
        order used by the search can force a second lap of a one-way block)."""
        better = True
        while better:
            better = False
            for i in range(len(ch)):
                for j in range(len(ch)):
                    alt = ch[:i] + ch[i + 1:]
                    alt.insert(j, ch[i])
                    la, lc = legs(alt), legs(ch)
                    if sum(la) < sum(lc) - 1 and min(la[:-1]) >= MIN_GAP_M \
                            and len({x["node"] for x in alt}) == len(alt):
                        ch, better = alt, True
        return ch

    chain = None
    for lam in [0.005 * 1.5 ** i for i in range(20)]:
        chain = solve(lam)
        if chain:
            chain = reorder(chain)
            nodes, idx, cum = assemble(chain)
            if cum[-1] <= a.max_detour * direct:
                break
    if not chain:
        sys.exit("no feasible chain of %d POIs" % k)
    total = cum[-1]
    uturns = sum(1 for i in range(1, len(nodes) - 1) if nodes[i - 1][0] == nodes[i + 1][0])

    edges = [(x[0], y[0]) for x, y in zip(nodes, nodes[1:])]
    repeated_m = sum(hav(*e) for e in edges) - sum(hav(*e) for e in set(edges))

    streets = []
    for _, name in nodes[1:]:
        if not streets or streets[-1] != name:
            streets.append(name)

    pois = []
    for c, i in zip(chain, idx):
        p, n = c["p"], nodes[i][0]
        nxt = nodes[i + 1][0] if i + 1 < len(nodes) else nodes[i - 1][0]
        head = bearing(nodes[i - 1][0], n) if i and nodes[i - 1][0] != n else bearing(n, nxt)
        rel = (bearing(n, (p["lat"], p["lng"])) - head + 360) % 360
        sv = p.get("street_view_check") or {}
        picks = sorted(p["picks"], key=lambda q: (-(q.get("funny") or 0), q.get("review_id") or ""))
        pois.append({
            "id": p["place_id"], "name": p["name"],
            "location": {"lat": p["lat"], "lng": p["lng"]},
            "category": p.get("category"), "source": "Google Maps reviews (data/places_ready.json)",
            "verifiedContext": ["A reviewer wrote: " + q["quote"] for q in picks],
            "routeProgress": round(cum[i] / total, 4),
            "place_id": p["place_id"], "address": p.get("address"), "image_url": p.get("image_url"),
            "road_name": p.get("road_name"),
            "passPoint": {"lat": n[0], "lng": n[1]},
            "distance_along_m": round(cum[i], 1),
            "side": "right" if rel < 180 else "left",
            "taxi_heading": round(head, 1),
            "streetView": {"pano_id": sv.get("pano_id"), "lat": sv.get("pano_lat"),
                           "lng": sv.get("pano_lng"), "heading": sv.get("heading")},
            "picks": [{"quote": q["quote"], "hook": q.get("hook"), "funny": q.get("funny"),
                       "stars": q.get("stars")} for q in picks],
        })

    geometry = []
    for (x, _), (y, _) in zip(nodes, nodes[1:]):
        if x == y:
            continue
        steps = max(1, int(math.ceil(hav(x, y) / MAX_STEP_M)))
        for s in range(steps):
            geometry.append((round(x[0] + (y[0] - x[0]) * s / steps, 7),
                             round(x[1] + (y[1] - x[1]) * s / steps, 7)))
    geometry.append(nodes[-1][0])

    route = {
        "id": a.id,
        "origin": {"lat": origin[0], "lng": origin[1]},
        "destination": {"lat": dest[0], "lng": dest[1]},
        "geometry": [{"lat": la, "lng": lo} for la, lo in geometry],
        "pois": pois,
        "meta": {
            "origin_name": a.origin_name, "destination_name": a.dest_name,
            "length_m": round(total, 1), "direct_shortest_m": round(direct, 1),
            "detour_factor": round(total / direct, 2),
            "oneway_respected": tagged,
            "oneway_note": ("OSM `oneway` tags respected." if tagged else
                            "No `oneway` tags in the cached data: every road treated as two-way.")
                           + " Turn restrictions, access times and current traffic rules are NOT "
                             "modelled: plausible, not guaranteed legal to drive.",
            "destination_note": a.dest_note,
            "start_snap_m": round(hav(origin, start), 1), "end_snap_m": round(hav(dest, end), 1),
            "end_road": nodes[-1][1], "streets": streets, "u_turns": uturns,
            "repeated_road_m": round(repeated_m, 1),
            "geometry_note": "Every OSM node on the path, [lat,lng] objects; segments longer than "
                             "%d m are subdivided." % MAX_STEP_M,
            "credits": "Road data © OpenStreetMap contributors (ODbL)",
            "reviews_note": "Reviews are individual customers' claims, not verified facts. "
                            "Attribute them ('one reviewer says...').",
            "generator": "scraper/build_route.py",
        },
    }

    # --- validation ---------------------------------------------------------------------
    errs = []
    jump = max(hav(x, y) for x, y in zip(geometry, geometry[1:]))
    if jump > 60:
        errs.append("geometry jump of %.0f m" % jump)
    for q in pois:
        d = min(hav((q["passPoint"]["lat"], q["passPoint"]["lng"]), g) for g in geometry)
        if d > 30:
            errs.append("%s passPoint %.0f m from geometry" % (q["name"], d))
        if not q["picks"]:
            errs.append("%s has no picks" % q["name"])
    prog = [q["routeProgress"] for q in pois]
    if any(y <= x for x, y in zip([0.0] + prog, prog + [1.0])):
        errs.append("routeProgress not strictly increasing in (0,1): %s" % prog)
    if len(pois) != k or len({q["id"] for q in pois}) != k:
        errs.append("expected %d distinct POIs, got %d" % (k, len(pois)))
    if total > 2.5 * direct:
        errs.append("route is %.2fx the direct path" % (total / direct))

    out_dir = os.path.join(DATA, "routes")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, a.name + ".json"), "w", encoding="utf-8") as f:
        json.dump(route, f, ensure_ascii=False, indent=1)
        f.write("\n")
    feats = [{"type": "Feature", "properties": {"name": a.id, "length_m": route["meta"]["length_m"]},
              "geometry": {"type": "LineString", "coordinates": [[lo, la] for la, lo in geometry]}},
             {"type": "Feature", "properties": {"name": "ORIGIN: " + a.origin_name, "marker-color": "#2a2"},
              "geometry": {"type": "Point", "coordinates": [origin[1], origin[0]]}}]
    for n, q in enumerate(pois, 1):
        feats.append({"type": "Feature",
                      "properties": {"name": "%d. %s" % (n, q["name"]), "category": q["category"],
                                     "routeProgress": q["routeProgress"], "hook": q["picks"][0]["hook"]},
                      "geometry": {"type": "Point", "coordinates": [q["location"]["lng"], q["location"]["lat"]]}})
    feats.append({"type": "Feature", "properties": {"name": "DESTINATION: " + a.dest_name + " (approximate)",
                                                    "marker-color": "#c22"},
                  "geometry": {"type": "Point", "coordinates": [dest[1], dest[0]]}})
    with open(os.path.join(out_dir, a.name + ".geojson"), "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f, ensure_ascii=False, indent=1)
        f.write("\n")

    for n, q in enumerate(pois, 1):
        print("%2d. %.3f  %-38s %-22s %-5s f%s  %s" % (n, q["routeProgress"], q["name"][:38],
              (q["road_name"] or "")[:22], q["side"], q["picks"][0]["funny"], q["picks"][0]["quote"][:70]))
    print("length %.0f m | direct %.0f m | detour x%.2f | oneway respected: %s | u-turns: %d | "
          "repeated road %.0f m | max geometry step %.0f m | %d points"
          % (total, direct, total / direct, tagged, uturns, repeated_m, jump, len(geometry)))
    print("start snap %.0f m, end snap %.0f m on %s" % (hav(origin, start), hav(dest, end), nodes[-1][1]))
    print("streets: " + " > ".join(streets))
    print("VALIDATION: " + ("OK" if not errs else "FAILED: " + "; ".join(errs)))
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
