// Runtime port of scraper/build_route.py: builds a taxi route SuiHub -> custom destination
// with funny-review POIs along it. Offline, deterministic, no dependencies.
//
// Differences from the Python script (the algorithm itself is ported 1:1):
//   * the graph is built once per process (lazy), together with everything that depends only
//     on the origin (strongly connected component, distances from the start, place snaps);
//   * runtime policy: zone / snap / minimum-trip checks, an adaptive stop count, an LRU cache.
//
// Constants (also exported):
//   MIN_TRIP_M = 250       direct driving distance below which no ride is worth building.
//   STOP_SPACING_M = 100   at most one stop per 100 m of direct distance:
//                          kmax = min(maxStops, #candidates, max(1, floor(direct / 100))).
//   MAX_STOPS = 10         what the app shows at most (src/stops.mjs); the rider's choice
//                          (buildRoute's maxStops, 1..10, default 10) can lower it.
//   MAX_DETOUR = 2.0       Python's soft target of the lambda search (--max-detour).
//   HARD_DETOUR = 2.5      Python's validation limit: a route longer than 2.5 x direct is rejected.
//   CACHE_SIZE = 32        finished routes kept (LRU), keyed by the 5-decimal coordinate and maxStops.
//   MAX_SNAP_M (zone.mjs)  see there.
//
// Snapping: the destination snaps to the nearest road node inside the start's strongly connected
// component (the only nodes a route can end at). It is off_road when that node is more than
// MAX_SNAP_M away, even if some unconnected road is closer (pedestrianised squares such as
// Monastiraki snap to a connected street 86 m away, as the Python script does).
//
// Errors: RouteError.code is "out_of_zone" | "off_road" | "no_route" | "too_short".
import { readFileSync } from "node:fs";
import { CENTER, RADIUS_M, MAX_SNAP_M, inZone, havLatLng } from "../geo/zone.mjs";
import { MAX_STOPS, stopScore } from "../stops.mjs";

export const MIN_TRIP_M = 250;
export const STOP_SPACING_M = 100;
export { MAX_STOPS };
export const MAX_DETOUR = 2.0;
export const HARD_DETOUR = 2.5;
export const CACHE_SIZE = 32;

const DRIVABLE = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified",
  "residential", "living_street", "motorway_link", "trunk_link", "primary_link",
  "secondary_link", "tertiary_link"]);
const SKIP_WORDS = ["hotel", "rooftop", "hostel", "lodging", "apartment", "guest house", "resort"];
const MIN_GAP_M = 60.0;
const MAX_STEP_M = 50.0;
const LAP_FACTOR = 2.5;
const PER_CATEGORY = 4;

export const ORIGIN = [37.978615, 23.729095]; // [lat, lng]
export const ORIGIN_NAME = "SuiHub Athens (Agiou Markou 22)";
export const GENERATOR = "src/route/builder.mjs (port of scraper/build_route.py)";
export const RUNTIME_DEST_NOTE = "Destination chosen by the rider. The drive ends at the nearest drivable OSM node to it.";

export class RouteError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "RouteError";
  }
}

// ---------------------------------------------------------------- numeric helpers

const D2R = Math.PI / 180; // Python math.radians(x) == x * (pi / 180)
const R2D = 180 / Math.PI;
const F64 = new DataView(new ArrayBuffer(8));

// Python round(x, n) for n >= 0: correctly rounded on the exact binary value, ties to even.
export function pyRound(x, n = 0) {
  if (!Number.isInteger(n) || n < 0 || n > 22) throw new RangeError("pyRound: unsupported ndigits " + n);
  if (!Number.isFinite(x) || x === 0) return x;
  F64.setFloat64(0, x);
  const hi = F64.getUint32(0), lo = F64.getUint32(4);
  const neg = hi >>> 31;
  const eb = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let e;
  if (eb === 0) e = -1074; else { mant |= 1n << 52n; e = eb - 1075; }
  const num = mant * 10n ** BigInt(n);
  let q;
  if (e >= 0) q = num << BigInt(e);
  else {
    const sh = BigInt(-e);
    q = num >> sh;
    const rem = num - (q << sh), half = 1n << (sh - 1n);
    if (rem > half || (rem === half && (q & 1n) === 1n)) q += 1n;
  }
  if (q > 9007199254740992n) return x; // ulp(x) > 10^-n: rounding cannot change the double
  const r = Number(q) / Number("1e" + n); // 10^n is exact in a double up to 1e22
  return neg ? -r : r;
}

function round7(x) {
  // Values that already are the nearest double of a 7-decimal number round to themselves.
  if (Number(x.toFixed(7)) === x) return x;
  return pyRound(x, 7);
}

const hav = havLatLng; // shared with zone.mjs, bit-identical to Python hav()

function bearing(la1d, lo1d, la2d, lo2d) {
  const la1 = la1d * D2R, la2 = la2d * D2R;
  const dlo = (lo2d - lo1d) * D2R;
  const y = Math.sin(dlo) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dlo);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

// Python 3.12+ sum() of floats: Neumaier compensated summation (CPython float path of sum()).
function pySum(a) {
  let hi = 0.0, lo = 0.0;
  for (const x of a) {
    const t = hi + x;
    if (Math.abs(hi) >= Math.abs(x)) lo += (hi - t) + x; else lo += (x - t) + hi;
    hi = t;
  }
  if (lo && Number.isFinite(lo)) hi += lo;
  return hi;
}

// Python str comparison: by code point (ids here are ASCII, but do not use localeCompare).
function cmpStr(a, b) {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.codePointAt(i), y = b.codePointAt(i);
    if (x !== y) return x < y ? -1 : 1;
    if (x > 0xffff) i++;
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}
const cmpNum = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------- data (loaded once)

let _roads = null, _places = null, _origin = null;

function loadRoads() {
  if (!_roads) _roads = JSON.parse(readFileSync(new URL("../../data/osm/roads_1700m.json", import.meta.url), "utf8"));
  return _roads;
}
function loadPlaces() {
  if (!_places) _places = JSON.parse(readFileSync(new URL("../../data/places_ready.json", import.meta.url), "utf8")).places;
  return _places;
}

const HEAP = { d: new Float64Array(0), n: new Int32Array(0) };

function dijkstra(adj, N, src, wantPrev) {
  const { off, to, w, nm } = adj;
  if (HEAP.d.length < to.length + 2) { HEAP.d = new Float64Array(to.length + 2); HEAP.n = new Int32Array(to.length + 2); }
  const hd = HEAP.d, hn = HEAP.n;
  const dist = new Float64Array(N).fill(Infinity);
  const pn = wantPrev ? new Int32Array(N).fill(-1) : null;
  const pm = wantPrev ? new Int32Array(N).fill(-1) : null;
  dist[src] = 0;
  let size = 0;
  const push = (d, v) => {
    let i = size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hd[p] < d || (hd[p] === d && hn[p] < v)) break;
      hd[i] = hd[p]; hn[i] = hn[p]; i = p;
    }
    hd[i] = d; hn[i] = v;
  };
  push(0, src);
  while (size > 0) {
    const d = hd[0], u = hn[0];
    size--;
    if (size > 0) {
      const ld = hd[size], ln = hn[size];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && (hd[c + 1] < hd[c] || (hd[c + 1] === hd[c] && hn[c + 1] < hn[c]))) c++;
        if (ld < hd[c] || (ld === hd[c] && ln < hn[c])) break;
        hd[i] = hd[c]; hn[i] = hn[c]; i = c;
      }
      hd[i] = ld; hn[i] = ln;
    }
    if (d > dist[u]) continue;
    for (let e = off[u], end = off[u + 1]; e < end; e++) {
      const v = to[e], nd = d + w[e];
      if (nd < dist[v]) {
        dist[v] = nd;
        if (wantPrev) { pn[v] = u; pm[v] = nm[e]; }
        push(nd, v);
      }
    }
  }
  return { dist, pn, pm };
}

function csr(N, from, to, w, nm) {
  const off = new Int32Array(N + 1);
  for (let i = 0; i < from.length; i++) off[from[i] + 1]++;
  for (let i = 0; i < N; i++) off[i + 1] += off[i];
  const fill = off.slice(0, N);
  const T = new Int32Array(from.length), W = new Float64Array(from.length), M = new Int32Array(from.length);
  for (let i = 0; i < from.length; i++) { // stable: keeps Python's adjacency insertion order
    const p = fill[from[i]]++;
    T[p] = to[i]; W[p] = w[i]; M[p] = nm[i];
  }
  return { off, to: T, w: W, nm: M };
}

function buildGraph() {
  const elements = loadRoads().elements;
  const keyToTmp = new Map();
  const tlat = [], tlng = [];
  const tmpId = (lat, lng) => {
    const k = lat + "," + lng;
    let id = keyToTmp.get(k);
    if (id === undefined) { id = tlat.length; keyToTmp.set(k, id); tlat.push(lat); tlng.push(lng); }
    return id;
  };
  const names = [], nameIdx = new Map();
  const nameId = (s) => { let i = nameIdx.get(s); if (i === undefined) { i = names.length; nameIdx.set(s, i); names.push(s); } return i; };
  const eu = [], ev = [], ew = [], en = []; // directed edges, in Python insertion order
  let tagged = false;
  const sorted = elements.map((e, i) => [e, i]).sort((x, y) => ((x[0].id ?? 0) - (y[0].id ?? 0)) || (x[1] - y[1]));
  for (const [el] of sorted) {
    const t = el.tags || {};
    if (!DRIVABLE.has(t.highway) || t.area === "yes") continue;
    if (t.access === "no" || t.access === "private" || t.motor_vehicle === "no" || t.motor_vehicle === "private" ||
      t.vehicle === "no" || t.vehicle === "private") continue;
    let pts = [];
    for (const g of el.geometry || []) if (g && Object.keys(g).length) pts.push(tmpId(round7(g.lat), round7(g.lon)));
    const ow = t.oneway;
    tagged = tagged || ow != null; // Python: `ow is not None` (JSON null == untagged)
    let one;
    if (ow === "-1" || ow === "reverse") { pts = pts.reverse(); one = true; }
    else one = ow === "yes" || ow === "true" || ow === "1" || (ow == null && t.junction === "roundabout");
    const name = t["name:en"] || t.int_name || t.name || "(unnamed " + t.highway + ")";
    const ni = nameId(name);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      if (a === b) continue;
      const d = hav(tlat[a], tlng[a], tlat[b], tlng[b]);
      eu.push(a); ev.push(b); ew.push(d); en.push(ni);
      if (!one) { eu.push(b); ev.push(a); ew.push(d); en.push(ni); }
    }
  }
  // Only nodes that appear in an edge exist in Python's dict. Rank them by (lat, lng) so that
  // integer comparison equals Python's tuple comparison.
  const used = new Uint8Array(tlat.length);
  for (let i = 0; i < eu.length; i++) { used[eu[i]] = 1; used[ev[i]] = 1; }
  const order = [];
  for (let i = 0; i < tlat.length; i++) if (used[i]) order.push(i);
  order.sort((a, b) => (tlat[a] - tlat[b]) || (tlng[a] - tlng[b]));
  const N = order.length, rank = new Int32Array(tlat.length).fill(-1);
  const lat = new Float64Array(N), lng = new Float64Array(N);
  order.forEach((t, i) => { rank[t] = i; lat[i] = tlat[t]; lng[i] = tlng[t]; });
  const U = Int32Array.from(eu, (x) => rank[x]), V = Int32Array.from(ev, (x) => rank[x]);
  _roads = null; // the parsed JSON is no longer needed
  const fwd = csr(N, U, V, ew, en), rev = csr(N, V, U, ew, en);
  const latR = new Float64Array(N), lngR = new Float64Array(N), cosLat = new Float64Array(N);
  for (let i = 0; i < N; i++) { latR[i] = lat[i] * D2R; lngR[i] = lng[i] * D2R; cosLat[i] = Math.cos(latR[i]); }
  return { N, lat, lng, latR, lngR, cosLat, fwd, rev, names, tagged };
}

const EARTH = 6371000;
// snap(pt, nodes) = min by (hav(pt, n), n); nodes = ids ascending (null = all). The latitude
// pre-filter only skips nodes that are strictly farther than the current best, so ties resolve
// exactly as in Python (smallest node, because ids follow tuple order).
function snap(g, plat, plng, nodes) {
  const la1 = plat * D2R, lo1 = plng * D2R, c1 = Math.cos(la1);
  let best = Infinity, bn = -1;
  const n = nodes ? nodes.length : g.N;
  for (let k = 0; k < n; k++) {
    const i = nodes ? nodes[k] : k;
    const dla = g.latR[i] - la1;
    if (EARTH * Math.abs(dla) * 0.999999 > best) continue;
    const s1 = Math.sin(dla / 2), s2 = Math.sin((g.lngR[i] - lo1) / 2);
    const h = s1 * s1 + c1 * g.cosLat[i] * (s2 * s2);
    const d = 6371000 * 2 * Math.asin(Math.sqrt(h));
    if (d < best) { best = d; bn = i; }
  }
  return [bn, best];
}

function havNodes(g, a, b) {
  const s1 = Math.sin((g.latR[b] - g.latR[a]) / 2), s2 = Math.sin((g.lngR[b] - g.lngR[a]) / 2);
  const h = s1 * s1 + g.cosLat[a] * g.cosLat[b] * (s2 * s2);
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
}

function getOrigin() {
  if (_origin) return _origin;
  const g = buildGraph();
  const [s0] = snap(g, ORIGIN[0], ORIGIN[1], null);
  const f = dijkstra(g.fwd, g.N, s0, false).dist, b = dijkstra(g.rev, g.N, s0, false).dist;
  const reachList = [];
  for (let i = 0; i < g.N; i++) if (f[i] !== Infinity && b[i] !== Infinity) reachList.push(i);
  const reach = Int32Array.from(reachList);
  const [start] = snap(g, ORIGIN[0], ORIGIN[1], reach);
  const fs = dijkstra(g.fwd, g.N, start, true);
  _origin = { g, reach, start, dFromStart: fs.dist, prevNode: fs.pn, prevName: fs.pm, placeSnaps: new WeakMap() };
  return _origin;
}

function placeSnap(o, places, idx, p) {
  let c = o.placeSnaps.get(places);
  if (!c) { c = { node: new Int32Array(places.length).fill(-2), dist: new Float64Array(places.length) }; o.placeSnaps.set(places, c); }
  if (c.node[idx] === -2) {
    const [n, d] = snap(o.g, p.road_point.lat, p.road_point.lng, o.reach);
    c.node[idx] = n; c.dist[idx] = d;
  }
  return [c.node[idx], c.dist[idx]];
}

// ---------------------------------------------------------------- core build

// Public for tests. opts: { dest:[lat,lng], pois:K | undefined (adaptive), maxStops (adaptive only,
// default MAX_STOPS), id, name, destNote, places, enforceSnap (default true), generator }.
export function buildRouteCore(opts) {
  const { dest, id, name } = opts;
  const adaptive = opts.pois === undefined || opts.pois === null;
  const enforceSnap = opts.enforceSnap !== false;
  const places = opts.places || loadPlaces();
  const o = getOrigin();
  const { g, start, dFromStart } = o;

  const [end, endSnapD] = snap(g, dest[0], dest[1], o.reach);
  if (end < 0) throw new RouteError("off_road", "no drivable road reachable");
  if (enforceSnap && endSnapD > MAX_SNAP_M) throw new RouteError("off_road", "destination is not near a drivable road");
  if (end === start) throw new RouteError("too_short", "destination is at the start");
  const direct = dFromStart[end];
  if (!Number.isFinite(direct)) throw new RouteError("no_route", "no drivable route to the destination");
  if (adaptive && direct < MIN_TRIP_M) throw new RouteError("too_short", "destination is too close to the start");

  const dToEnd = dijkstra(g.rev, g.N, end, false).dist;

  // candidates
  // Deliberate deviation: Python would crash on malformed places; we skip them (none in the data).
  const valid = (p) => p && typeof p === "object" &&
    typeof p.place_id === "string" && p.place_id && typeof p.name === "string" && p.name &&
    (p.category == null || typeof p.category === "string") &&
    Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
    p.road_point && Number.isFinite(p.road_point.lat) && Number.isFinite(p.road_point.lng) &&
    Array.isArray(p.picks) && p.picks.length > 0 && p.picks.every((q) => q && typeof q === "object");
  const order = [];
  places.forEach((p, i) => { if (valid(p)) order.push([p, i]); });
  order.sort((a, b) => cmpStr(a[0].place_id, b[0].place_id));
  let cands = [];
  for (const [p, idx] of order) {
    const text = (p.category || "").toLowerCase() + " " + p.name.toLowerCase();
    if (SKIP_WORDS.some((w) => text.includes(w))) continue;
    const [n, d] = placeSnap(o, places, idx, p);
    if (d > 30 || n === start || n === end) continue;
    if (dFromStart[n] + dToEnd[n] > 1.6 * direct) continue;
    cands.push({ p, node: n, score: stopScore(p.picks) }); // 10 * funniest pick + min(#picks, 6)
  }
  const byCat = new Map();
  cands.sort((a, b) => cmpNum(-a.score, -b.score) || cmpStr(a.p.place_id, b.p.place_id));
  for (const c of cands) {
    const key = c.p.category ?? null;
    if (!byCat.has(key)) byCat.set(key, []);
    byCat.get(key).push(c);
  }
  cands = [];
  for (const grp of byCat.values()) for (const c of grp.slice(0, PER_CATEGORY)) cands.push(c);
  for (const c of cands) c.key = dFromStart[c.node] / (dFromStart[c.node] + dToEnd[c.node]);
  cands.sort((a, b) => cmpNum(a.key, b.key) || cmpStr(a.p.place_id, b.p.place_id));
  const m = cands.length;
  for (const c of cands) { const r = dijkstra(g.fwd, g.N, c.node, true); c.dist = r.dist; c.pn = r.pn; c.pm = r.pm; }
  const hm = new Float64Array(m * m);
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) hm[i * m + j] = havNodes(g, cands[i].node, cands[j].node);

  const ctx = { o, g, start, end, dest, direct, dToEnd, cands, m, hm, opts, id, name, endSnapD };
  if (!adaptive) {
    const k = opts.pois;
    if (m < k) throw new RouteError("too_short", `only ${m} candidate places in the corridor, need ${k}`);
    const r = attempt(ctx, k, MAX_DETOUR);
    if (r.errs.length || !r.route) throw new RouteError("too_short", "validation failed: " + (r.errs.join("; ") || "no feasible chain"));
    return r.route;
  }
  if (m === 0) throw new RouteError("too_short", "no places along this route");
  // max(1, ..) is defensive: direct >= MIN_TRIP_M already gives floor(direct / 100) >= 2.
  const kmax = Math.min(maxStopsOf(opts.maxStops), m, Math.max(1, Math.floor(direct / STOP_SPACING_M)));
  for (let k = kmax; k >= 1; k--) {
    const r = attempt(ctx, k, MAX_DETOUR);
    if (r.route && !r.errs.length) return r.route;
  }
  throw new RouteError("too_short", "no stop could be placed along this route");
}

function attempt(ctx, k, maxDetour) {
  const { o, g, start, end, dest, direct, dToEnd, cands, m, hm, opts } = ctx;
  const dFromStart = o.dFromStart;
  const NEG = -Infinity;

  function solve(lam) {
    const bv = new Float64Array(k * m).fill(NEG), bp = new Int32Array(k * m).fill(-1);
    for (let j = 0; j < m; j++) {
      const c = cands[j];
      if (dFromStart[c.node] >= MIN_GAP_M) bv[j] = c.score - lam * dFromStart[c.node];
    }
    for (let r = 1; r < k; r++) {
      for (let j = 0; j < m; j++) {
        const c = cands[j];
        for (let i = 0; i < j; i++) {
          const prevV = bv[(r - 1) * m + i];
          const leg = cands[i].dist[c.node];
          if (prevV === NEG || leg === Infinity || leg < MIN_GAP_M || leg > LAP_FACTOR * hm[i * m + j] + 60) continue;
          const v = prevV + c.score - lam * leg;
          if (v > bv[r * m + j]) { bv[r * m + j] = v; bp[r * m + j] = i; }
        }
      }
    }
    let bj = 0, bval = bv[(k - 1) * m] - lam * dToEnd[cands[0].node];
    for (let j = 1; j < m; j++) {
      const val = bv[(k - 1) * m + j] - lam * dToEnd[cands[j].node];
      if (val > bval) { bval = val; bj = j; }
    }
    if (bv[(k - 1) * m + bj] === NEG) return null;
    const chain = [bj];
    for (let r = k - 1; r > 0; r--) chain.push(bp[r * m + chain[chain.length - 1]]);
    return chain.reverse().map((i) => cands[i]);
  }

  function pathTo(pn, pm, src, dst, outN, outM) {
    const tn = [], tm = [];
    while (dst !== src) { tn.push(dst); tm.push(pm[dst]); dst = pn[dst]; }
    for (let i = tn.length - 1; i >= 0; i--) { outN.push(tn[i]); outM.push(tm[i]); }
  }

  function assemble(chain) {
    const nodes = [start], nm = [-1], idx = [];
    let src = start, pn = o.prevNode, pm = o.prevName;
    for (const c of chain) {
      pathTo(pn, pm, src, c.node, nodes, nm);
      idx.push(nodes.length - 1);
      src = c.node; pn = c.pn; pm = c.pm;
    }
    pathTo(pn, pm, src, end, nodes, nm);
    const cum = [0.0];
    for (let i = 0; i + 1 < nodes.length; i++) cum.push(cum[cum.length - 1] + havNodes(g, nodes[i], nodes[i + 1]));
    return { nodes, nm, idx, cum };
  }

  const legs = (ch) => {
    const out = [dFromStart[ch[0].node]];
    for (let i = 0; i + 1 < ch.length; i++) out.push(ch[i].dist[ch[i + 1].node]);
    out.push(dToEnd[ch[ch.length - 1].node]);
    return out;
  };
  const sum = pySum;

  function reorder(ch) {
    let better = true;
    while (better) {
      better = false;
      for (let i = 0; i < ch.length; i++) {
        for (let j = 0; j < ch.length; j++) {
          const alt = ch.slice(0, i).concat(ch.slice(i + 1));
          alt.splice(j, 0, ch[i]);
          const la = legs(alt), lc = legs(ch);
          if (sum(la) < sum(lc) - 1 && Math.min(...la.slice(0, -1)) >= MIN_GAP_M &&
            new Set(alt.map((x) => x.node)).size === alt.length) { ch = alt; better = true; }
        }
      }
    }
    return ch;
  }

  let chain = null, asm = null;
  for (let i = 0; i < 20; i++) {
    const lam = 0.005 * 1.5 ** i;
    chain = solve(lam);
    if (chain) {
      chain = reorder(chain);
      asm = assemble(chain);
      if (asm.cum[asm.cum.length - 1] <= maxDetour * direct) break;
    }
  }
  if (!chain) return { route: null, errs: ["no feasible chain of " + k + " POIs"] };
  const { nodes, nm, idx, cum } = asm;
  const total = cum[cum.length - 1];
  let uturns = 0;
  for (let i = 1; i < nodes.length - 1; i++) if (nodes[i - 1] === nodes[i + 1]) uturns++;

  // repeated road: total edge length minus length of the distinct directed edges
  // Python sums over set(edges), whose iteration order is hash dependent and cannot be
  // reproduced; we use first-occurrence order. With compensated summation (pySum) the order
  // effect is far below the 0.1 m rounding of the result.
  const allD = [], uniqD = [];
  const seen = new Set();
  for (let i = 0; i + 1 < nodes.length; i++) {
    const d = havNodes(g, nodes[i], nodes[i + 1]);
    allD.push(d);
    const key = nodes[i] * g.N + nodes[i + 1];
    if (!seen.has(key)) { seen.add(key); uniqD.push(d); }
  }
  const repeated = pySum(allD) - pySum(uniqD);

  const streets = [];
  for (let i = 1; i < nodes.length; i++) {
    const nme = g.names[nm[i]];
    if (!streets.length || streets[streets.length - 1] !== nme) streets.push(nme);
  }

  const L = nodes.length;
  const pois = [];
  chain.forEach((c, ci) => {
    const p = c.p, i = idx[ci], n = nodes[i];
    const prv = nodes[(i - 1 + L) % L];
    const nxt = i + 1 < L ? nodes[i + 1] : prv;
    const head = i && prv !== n ? bearing(g.lat[prv], g.lng[prv], g.lat[n], g.lng[n]) : bearing(g.lat[n], g.lng[n], g.lat[nxt], g.lng[nxt]);
    const rel = (bearing(g.lat[n], g.lng[n], p.lat, p.lng) - head + 360) % 360;
    const sv = p.street_view_check || {};
    const picks = p.picks.slice().sort((a, b) => cmpNum(-(a.funny || 0), -(b.funny || 0)) || cmpStr(a.review_id || "", b.review_id || ""));
    pois.push({
      id: p.place_id, name: p.name,
      location: { lat: p.lat, lng: p.lng },
      category: p.category ?? null, source: "Google Maps reviews (data/places_ready.json)",
      verifiedContext: picks.map((q) => "A reviewer wrote: " + q.quote),
      routeProgress: pyRound(cum[i] / total, 4),
      place_id: p.place_id, address: p.address ?? null, image_url: p.image_url ?? null,
      road_name: p.road_name ?? null,
      passPoint: { lat: g.lat[n], lng: g.lng[n] },
      distance_along_m: pyRound(cum[i], 1),
      side: rel < 180 ? "right" : "left",
      taxi_heading: pyRound(head, 1),
      streetView: { pano_id: sv.pano_id ?? null, lat: sv.pano_lat ?? null, lng: sv.pano_lng ?? null, heading: sv.heading ?? null },
      picks: picks.map((q) => ({ quote: q.quote, hook: q.hook ?? null, funny: q.funny ?? null, stars: q.stars ?? null })),
    });
  });

  const geometry = [];
  for (let i = 0; i + 1 < L; i++) {
    const x = nodes[i], y = nodes[i + 1];
    if (x === y) continue;
    const steps = Math.max(1, Math.ceil(havNodes(g, x, y) / MAX_STEP_M));
    for (let s = 0; s < steps; s++) {
      geometry.push([round7(g.lat[x] + (g.lat[y] - g.lat[x]) * s / steps), round7(g.lng[x] + (g.lng[y] - g.lng[x]) * s / steps)]);
    }
  }
  geometry.push([g.lat[nodes[L - 1]], g.lng[nodes[L - 1]]]);

  const tagged = g.tagged;
  const route = {
    id: ctx.id,
    origin: { lat: ORIGIN[0], lng: ORIGIN[1] },
    destination: { lat: dest[0], lng: dest[1] },
    geometry: geometry.map(([la, lo]) => ({ lat: la, lng: lo })),
    pois,
    meta: {
      origin_name: ORIGIN_NAME, destination_name: ctx.name,
      length_m: pyRound(total, 1), direct_shortest_m: pyRound(direct, 1),
      detour_factor: pyRound(total / direct, 2),
      oneway_respected: tagged,
      oneway_note: (tagged ? "OSM `oneway` tags respected." : "No `oneway` tags in the cached data: every road treated as two-way.") +
        " Turn restrictions, access times and current traffic rules are NOT modelled: plausible, not guaranteed legal to drive.",
      destination_note: opts.destNote ?? RUNTIME_DEST_NOTE,
      start_snap_m: pyRound(hav(ORIGIN[0], ORIGIN[1], g.lat[start], g.lng[start]), 1),
      end_snap_m: pyRound(ctx.endSnapD, 1),
      end_road: g.names[nm[L - 1]], streets, u_turns: uturns,
      repeated_road_m: pyRound(repeated, 1),
      geometry_note: "Every OSM node on the path, [lat,lng] objects; segments longer than " + MAX_STEP_M + " m are subdivided.",
      credits: "Road data © OpenStreetMap contributors (ODbL)",
      reviews_note: "Reviews are individual customers' claims, not verified facts. Attribute them ('one reviewer says...').",
      generator: opts.generator ?? GENERATOR,
    },
  };

  // validation (same checks as Python)
  const errs = [];
  let jump = 0;
  for (let i = 0; i + 1 < geometry.length; i++) jump = Math.max(jump, hav(geometry[i][0], geometry[i][1], geometry[i + 1][0], geometry[i + 1][1]));
  if (jump > 60) errs.push(`geometry jump of ${Math.round(jump)} m`);
  for (const q of pois) {
    let d = Infinity;
    for (const [la, lo] of geometry) d = Math.min(d, hav(q.passPoint.lat, q.passPoint.lng, la, lo));
    if (d > 30) errs.push(`${q.name} passPoint ${Math.round(d)} m from geometry`);
    if (!q.picks.length) errs.push(`${q.name} has no picks`);
  }
  const prog = pois.map((q) => q.routeProgress);
  const lo = [0.0, ...prog], hi = [...prog, 1.0];
  if (lo.some((x, i) => hi[i] <= x)) errs.push("routeProgress not strictly increasing in (0,1): " + prog.join(","));
  if (pois.length !== k || new Set(pois.map((q) => q.id)).size !== k) errs.push(`expected ${k} distinct POIs, got ${pois.length}`);
  if (total > HARD_DETOUR * direct) errs.push(`route is ${(total / direct).toFixed(2)}x the direct path`);
  return { route, errs, jump };
}

// ---------------------------------------------------------------- public API (cached)

// The rider's stop limit: an integer clamped to 1..MAX_STOPS; anything else means MAX_STOPS.
function maxStopsOf(v) {
  return Number.isInteger(v) ? Math.min(MAX_STOPS, Math.max(1, v)) : MAX_STOPS;
}

const cache = new Map(); // key -> template route (id/name placeholders)
const inflight = new Map();
let generation = 0, builds = 0;

export function _clearCache() { generation++; cache.clear(); inflight.clear(); }
export function _stats() { return { builds, cached: cache.size }; }

function stamp(template, id, name) {
  const r = structuredClone(template);
  r.id = id;
  r.meta.destination_name = name;
  return r;
}

// maxStops: at most this many stops (1..10, default 10); a short road still gets fewer.
export async function buildRoute({ coord, name, id, maxStops } = {}) {
  if (!Array.isArray(coord) || coord.length !== 2 || !Number.isFinite(coord[0]) || !Number.isFinite(coord[1])) {
    throw new RouteError("out_of_zone", "invalid coordinate");
  }
  const lng = pyRound(coord[0], 5), lat = pyRound(coord[1], 5);
  if (!inZone([lng, lat])) throw new RouteError("out_of_zone", "destination is outside the service area");
  const k = maxStopsOf(maxStops);
  const key = `${lat},${lng}|${k}`;
  const outName = typeof name === "string" && name.trim() ? name.trim() : "Custom destination";
  const outId = typeof id === "string" && id.trim() ? id.trim() : `custom-${lat.toFixed(5)}-${lng.toFixed(5)}`;

  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return stamp(hit, outId, outName); }
  let p = inflight.get(key);
  if (!p) {
    const gen = generation;
    p = new Promise((resolve, reject) => {
      setImmediate(() => {
        try {
          builds++;
          const route = buildRouteCore({ dest: [lat, lng], maxStops: k, id: "", name: "", destNote: RUNTIME_DEST_NOTE, generator: GENERATOR });
          if (gen === generation) {
            cache.set(key, route);
            while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
          }
          resolve(route);
        } catch (e) { reject(e); }
      });
    }).finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
    inflight.set(key, p);
  }
  return stamp(await p, outId, outName);
}

export { CENTER, RADIUS_M, MAX_SNAP_M };
