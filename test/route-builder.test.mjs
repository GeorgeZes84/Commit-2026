import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { buildRoute, buildRouteCore, RouteError, pyRound, _clearCache, _stats, MAX_STOPS, CACHE_SIZE } from "../src/route/builder.mjs";
import { CENTER, inZone, distanceM } from "../src/geo/zone.mjs";

const FX = new URL("./fixtures/route_parity/", import.meta.url);
const fixture = (n) => JSON.parse(readFileSync(new URL(n + ".json", FX), "utf8"));
const PY_NOTE = "Destination coordinate is APPROXIMATE: written from memory, not looked up. The drive ends at the nearest drivable OSM node to it.";
const PARLIAMENT = { dest: [37.9753, 23.7369], pois: 10, id: "suihub-parliament-v1", name: "Hellenic Parliament, Syntagma Square" };
const core = (o) => buildRouteCore({ destNote: PY_NOTE, generator: "scraper/build_route.py", ...o });
const sha = (rel) => createHash("sha256").update(readFileSync(new URL("../" + rel, import.meta.url))).digest("hex");
const manifest = JSON.parse(readFileSync(new URL("manifest.json", FX), "utf8")).data_sha256;
const roadsOk = sha("data/osm/roads_1700m.json") === manifest["data/osm/roads_1700m.json"];
const placesOk = sha("data/places_ready.json") === manifest["data/places_ready.json"];
const skipFx = roadsOk && placesOk ? false : "data changed: data/places_ready.json or data/osm/roads_1700m.json no longer match test/fixtures/route_parity/manifest.json; regenerate the fixtures";
const skipRoads = roadsOk ? false : "data/osm/roads_1700m.json changed since the fixtures were generated (see manifest.json)";
const north = (m) => [CENTER[0], CENTER[1] + m / 111195];

test("pyRound matches Python round()", () => {
  assert.equal(pyRound(2.675, 2), 2.67);
  assert.equal(pyRound(0.125, 2), 0.12);
  assert.equal(pyRound(0.375, 2), 0.38);
  assert.equal(pyRound(2.5, 0), 2);
  assert.equal(pyRound(3.5, 0), 4);
  assert.equal(pyRound(96.25, 1), 96.2);
  assert.equal(pyRound(-2.675, 2), -2.67);
  assert.equal(pyRound(1.23456789012345, 15), 1.23456789012345);
  assert.throws(() => pyRound(1, 30), RangeError);
  assert.equal(pyRound(37.97861549999, 7), 37.9786155);
  assert.ok(Object.is(pyRound(-0.00001, 2), -0));
});

const CASES = {
  parliament: PARLIAMENT,
  acropolis: { dest: [37.9715, 23.7257], pois: 8, id: "fx-acropolis", name: "acropolis", enforceSnap: false },
  monastiraki: { dest: [37.976, 23.7255], pois: 4, id: "fx-monastiraki", name: "monastiraki" },
  omonia: { dest: [37.9842, 23.7281], pois: 6, id: "fx-omonia", name: "omonia" },
  kolonaki: { dest: [37.98, 23.74], pois: 10, id: "fx-kolonaki", name: "kolonaki" },
  thiseio: { dest: [37.9765, 23.719], pois: 5, id: "fx-thiseio", name: "thiseio" },
  psyrri: { dest: [37.978, 23.724], pois: 3, id: "fx-psyrri", name: "psyrri" },
};
for (const [n, o] of Object.entries(CASES)) {
  test(`parity with Python output: ${n}`, { skip: skipFx }, () => {
    assert.deepEqual(core(o), fixture(n));
  });
}

test("parity with the committed route when built from the older places data", { skip: skipRoads }, () => {
  const places = JSON.parse(gunzipSync(readFileSync(new URL("places_ready_00fb5d6.json.gz", FX)))).places;
  const committed = JSON.parse(readFileSync(new URL("../data/routes/suihub_to_parliament.json", import.meta.url), "utf8"));
  assert.deepEqual(core({ ...PARLIAMENT, places }), committed);
});

test("buildRoute Parliament returns the same POIs as the Python fixture", { skip: skipFx }, async () => {
  _clearCache();
  const r = await buildRoute({ coord: [23.7369, 37.9753], name: PARLIAMENT.name, id: PARLIAMENT.id });
  const fx = fixture("parliament");
  assert.equal(r.pois.length, 10);
  assert.deepEqual(r.pois.map((p) => p.id), fx.pois.map((p) => p.id));
  assert.equal(r.id, PARLIAMENT.id);
  assert.equal(r.meta.destination_name, PARLIAMENT.name);
  assert.deepEqual(Object.keys(r), Object.keys(fx));
  assert.deepEqual(Object.keys(r.meta), Object.keys(fx.meta));
  assert.deepEqual(r.geometry, fx.geometry);
});

async function code(promise) {
  try { await promise; } catch (e) { assert.ok(e instanceof RouteError, String(e)); return e.code; }
  return null;
}

test("out_of_zone", async () => {
  assert.equal(await code(buildRoute({ coord: [23.7291, 37.9786 + 2000 / 111195] })), "out_of_zone");
  assert.equal(await code(buildRoute({ coord: [NaN, 37.97] })), "out_of_zone");
  assert.equal(await code(buildRoute({ coord: [23.73] })), "out_of_zone");
  assert.equal(await code(buildRoute({ coord: "x" })), "out_of_zone");
  assert.equal(await code(buildRoute({})), "out_of_zone");
});

test("off_road: the Acropolis rock and an in-zone point far from any road", async () => {
  assert.equal(await code(buildRoute({ coord: [23.7257, 37.9715] })), "off_road");
  assert.ok(inZone([23.7201, 37.9685]));
  assert.equal(await code(buildRoute({ coord: [23.7201, 37.9685] })), "off_road");
});

test("too_short: destination at SuiHub's start node", async () => {
  assert.equal(await code(buildRoute({ coord: [23.729095, 37.978615] })), "too_short");
});

// no_route is defensive: the destination is always snapped inside the start's strongly
// connected component, so the direct distance is always finite and it cannot be triggered
// with the real data.

test("short trip gets fewer stops and a sane length", async () => {
  const r = await buildRoute({ coord: [23.7327, 37.9783] });
  const direct = r.meta.direct_shortest_m;
  assert.ok(direct >= 250 && direct <= 600, String(direct));
  assert.ok(r.pois.length >= 1 && r.pois.length < MAX_STOPS);
  assert.ok(r.pois.length <= Math.max(1, Math.floor(direct / 100)));
  const prog = r.pois.map((p) => p.routeProgress);
  prog.forEach((x, i) => assert.ok(x > (i ? prog[i - 1] : 0) && x < 1));
  assert.ok(r.meta.length_m <= 2.5 * direct);
});

test("maxStops caps the stops, each count is cached apart, and a short road gets fewer", { skip: skipRoads }, async () => {
  _clearCache();
  const c = [23.7369, 37.9753]; // Parliament: room for 10
  const before = _stats().builds;
  const counts = [];
  for (const maxStops of [1, 6, 10]) counts.push((await buildRoute({ coord: c, maxStops })).pois.length);
  assert.deepEqual(counts, [1, 6, 10]);
  assert.equal(_stats().builds - before, 3); // three cache entries, not one
  assert.equal((await buildRoute({ coord: c, maxStops: 6 })).pois.length, 6); // cached
  assert.equal(_stats().builds - before, 3);
  assert.deepEqual(await buildRoute({ coord: c }), await buildRoute({ coord: c, maxStops: 10 })); // default: up to 10, same entry
  assert.equal(_stats().builds - before, 3);
  for (const bad of [0, -1, 99, 2.5, "6", null]) {
    const n = (await buildRoute({ coord: c, maxStops: bad })).pois.length;
    assert.equal(n, bad === 0 || bad === -1 ? 1 : 10, String(bad));
  }
  // A short road fits fewer than asked (at most one stop per 100 m of direct distance).
  const short = await buildRoute({ coord: [23.7327, 37.9783], maxStops: 10 });
  assert.ok(short.pois.length >= 1 && short.pois.length < 10, String(short.pois.length));
  assert.ok(short.pois.length <= Math.floor(short.meta.direct_shortest_m / 100));
});

test("determinism, cache clearing and sub-5-decimal coordinates", async () => {
  _clearCache();
  const a = await buildRoute({ coord: [23.7345, 37.9769], name: "A", id: "a" });
  const b = await buildRoute({ coord: [23.7345, 37.9769], name: "A", id: "a" });
  assert.deepEqual(a, b);
  _clearCache();
  assert.deepEqual(await buildRoute({ coord: [23.7345, 37.9769], name: "A", id: "a" }), a);
  assert.deepEqual(await buildRoute({ coord: [23.734500001, 37.976899999], name: "A", id: "a" }), a);
  const c = await buildRoute({ coord: [23.7345, 37.9769] });
  assert.equal(c.id, "custom-37.97690-23.73450");
  assert.equal(c.meta.destination_name, "Custom destination");
  assert.deepEqual(c.destination, { lat: 37.9769, lng: 23.7345 });
});

test("concurrent calls for the same coordinate agree", async () => {
  _clearCache();
  const [a, b] = await Promise.all([buildRoute({ coord: [23.7336, 37.9769] }), buildRoute({ coord: [23.7336, 37.9769] })]);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
});

test("cache returns copies", async () => {
  const a = await buildRoute({ coord: [23.7345, 37.9769], name: "A", id: "a" });
  const snapshot = structuredClone(a);
  a.pois.length = 0; a.geometry.pop(); a.meta.streets.push("x"); a.meta.destination_name = "hacked";
  const b = await buildRoute({ coord: [23.7345, 37.9769], name: "A", id: "a" });
  assert.deepEqual(b, snapshot);
});

test("zone edge: ~1495 m builds, ~1510 m is out of zone", async () => {
  const inside = north(1495), outside = north(1510);
  assert.ok(distanceM(inside, CENTER) > 1450 && distanceM(inside, CENTER) < 1499.5);
  assert.ok(distanceM(outside, CENTER) > 1505);
  const r = await buildRoute({ coord: inside });
  assert.ok(r.pois.length >= 1);
  assert.equal(await code(buildRoute({ coord: outside })), "out_of_zone");
});

test("a pin whose nearest road is unconnected still builds when a connected road is within MAX_SNAP_M", async () => {
  // Monastiraki square: pedestrianised, nearest connected node ~86 m away.
  const r = await buildRoute({ coord: [23.7255, 37.976], name: "Monastiraki", id: "monastiraki" });
  assert.ok(r.pois.length >= 1);
  assert.equal(r.meta.destination_name, "Monastiraki");
  // 13 m from a road that is not strongly connected to SuiHub; the connected snap is 110.1 m.
  assert.ok((await buildRoute({ coord: [23.7276, 37.97361] })).pois.length >= 1);
});

test("too_short: direct distance under MIN_TRIP_M (not the start node)", async () => {
  const dest = [37.9775, 23.73];
  assert.throws(() => buildRouteCore({ dest, id: "x", name: "x" }), (e) => e.code === "too_short" && /too close/.test(e.message));
  assert.equal(await code(buildRoute({ coord: [dest[1], dest[0]] })), "too_short");
});

// The final "no stop could be placed" fallback (m > 0 but every k fails the detour/validation
// check) is not testable: for k = 1 the corridor filter already guarantees
// total = d_from_start + d_to_end <= 1.6 x direct < 2.5 x direct, so k = 1 cannot fail on detour.
test("too_short: no stop survives (no places in the corridor)", () => {
  assert.throws(() => buildRouteCore({ dest: PARLIAMENT.dest, id: "x", name: "x", places: [] }), (e) => e instanceof RouteError && e.code === "too_short");
});

test("in-flight sharing: concurrent calls cause exactly one build", async () => {
  _clearCache();
  const before = _stats().builds;
  const c = [23.7336, 37.9769];
  const rs = await Promise.all(Array.from({ length: 8 }, () => buildRoute({ coord: c })));
  assert.equal(_stats().builds - before, 1);
  rs.forEach((r) => assert.deepEqual(r, rs[0]));
  await buildRoute({ coord: c });
  assert.equal(_stats().builds - before, 1);
});

test("errors are not cached: the same bad coordinate throws twice and rebuilds", async () => {
  _clearCache();
  const before = _stats().builds;
  assert.equal(await code(buildRoute({ coord: [23.7201, 37.9685] })), "off_road");
  assert.equal(await code(buildRoute({ coord: [23.7201, 37.9685] })), "off_road");
  assert.equal(_stats().builds - before, 2);
});

test("LRU: the oldest untouched entry is evicted, a recently used one survives", async () => {
  _clearCache();
  const coords = [];
  for (let i = 0; coords.length < CACHE_SIZE + 1 && i < 400; i++) {
    const c = [Math.round((23.7300 + (i % 20) * 0.0004) * 1e5) / 1e5, Math.round((37.9760 + Math.floor(i / 20) * 0.0004) * 1e5) / 1e5];
    if (coords.length === CACHE_SIZE) { await buildRoute({ coord: coords[0] }); } // touch the oldest before the overflow
    try { await buildRoute({ coord: c }); coords.push(c); } catch { /* skip unroutable points */ }
  }
  assert.equal(coords.length, CACHE_SIZE + 1);
  assert.equal(_stats().cached, CACHE_SIZE);
  const b = _stats().builds;
  await buildRoute({ coord: coords[0] });  // touched: still cached
  assert.equal(_stats().builds, b);
  await buildRoute({ coord: coords[1] });  // the least recently used one was evicted
  assert.equal(_stats().builds, b + 1);
});

test("malformed places are skipped and do not change the route", () => {
  const real = JSON.parse(readFileSync(new URL("../data/places_ready.json", import.meta.url), "utf8")).places;
  const ref = core({ ...PARLIAMENT, places: real });
  const good = real.find((p) => p.picks && p.picks.length);
  const bads = [null, 5, { ...good, name: undefined }, { ...good, name: "" }, { ...good, category: 5 },
    { ...good, picks: [null] }, { ...good, picks: [] }, { ...good, place_id: undefined }, { ...good, lat: "x" },
    { ...good, road_point: { lat: NaN, lng: 1 } }, { ...good, road_point: null }];
  for (const bad of bads) assert.deepEqual(core({ ...PARLIAMENT, places: [...real, bad] }), ref, JSON.stringify(bad)?.slice(0, 60));
});

test("_clearCache during an in-flight build does not repopulate the cache", async () => {
  _clearCache();
  const p = buildRoute({ coord: [23.7336, 37.9769] });
  _clearCache();
  await p;
  assert.equal(_stats().cached, 0);
});

test("wrong coordinate shapes are out_of_zone", async () => {
  assert.equal(await code(buildRoute({ coord: ["23.7336", "37.9769"] })), "out_of_zone");
  assert.equal(await code(buildRoute({ coord: [37.9769, 23.7336] })), "out_of_zone"); // swapped lat/lng
  assert.equal(await code(buildRoute({ coord: { lng: 23.7, lat: 37.9 } })), "out_of_zone");
  assert.equal(await code(buildRoute({ coord: "23.7,37.9" })), "out_of_zone");
  assert.equal(await code(buildRoute({ coord: [1, 2, 3] })), "out_of_zone");
});

test("cross-process determinism", () => {
  const url = new URL("../src/route/builder.mjs", import.meta.url).href;
  const script = `import {buildRoute} from ${JSON.stringify(url)};
    const cs=JSON.parse(process.argv[1]);const out={};
    for(const c of cs) out[c.join()]=await buildRoute({coord:c,name:"n",id:"i"});
    console.log(JSON.stringify(Object.fromEntries(Object.entries(out).sort())));`;
  const A = [[23.7369, 37.9753], [23.7327, 37.9783], [23.7345, 37.9769]];
  const run = (cs) => execFileSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(cs)], { encoding: "utf8", maxBuffer: 1 << 26 });
  const a = run(A), b = run([A[2], A[0], A[1]]);
  assert.equal(a, b);
  assert.equal(Object.keys(JSON.parse(a)).length, 3);
});
