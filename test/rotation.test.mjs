// Stop rotation between rides (src/stops.mjs pickStops with {seed, avoid}): consecutive rides get other stops, and
// every request of one ride (map route, driver story and every call rebuilt from its signed state) gets the same ones.
// Uses the real route file and route builder, like test/stops.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { MAX_AVOID, parseSelection, pickStops, routeWithStops } from "../src/stops.mjs";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { createDriverApi } from "../src/driver/http.mjs";
import { rideFromRoute } from "../src/driver/places.mjs";
import { makeRoute } from "../src/providers.mjs";
import { newSeed, recentStops, rememberStops, RECENT_KEY, MAX_RECENT } from "../public/rotation.mjs";

const SECRET = Buffer.from("test-secret");
const make = () => createDriverApi({ agent: createDriverAgent(), memory: false, secret: SECRET });
const call = async (api, method, path, body) => {
  let out = { status: 0, body: null };
  const send = (_r, status, data) => { out = { status, body: data }; };
  try { await api.handle({ method }, { writeHead() {}, end() {} }, { url: new URL(path, "http://x"), send, readBody: async () => body ?? {} }); }
  catch (e) { out = { status: e.status ?? 500, body: { error: e.message }, code: e.code }; }
  return out;
};
const base = "/api/driver/rides";
const decode = (state) => JSON.parse(inflateRawSync(Buffer.from(state.split(".")[0], "base64url")).toString("utf8"));
const encode = (obj) => { const data = deflateRawSync(Buffer.from(JSON.stringify(obj), "utf8")).toString("base64url"); return data + "." + createHmac("sha256", SECRET).update(data).digest("base64url"); };
const PRESET = JSON.parse(readFileSync(new URL("../data/routes/suihub_to_parliament.json", import.meta.url), "utf8"));
const CUSTOM = { lat: 37.9755, lng: 23.7348, name: "Σύνταγμα (πινέζα)" }; // the builder fits at most 7 stops here
const noSupabase = Boolean(process.env.SUPABASE_URL || process.env.MAPBOX_SERVER_TOKEN || process.env.MAPBOX_PUBLIC_TOKEN) && "uses the built-in route";
const ids = (list) => list.map((p) => String(p.id));

// A whole story ride: create, then `next` to the end with a question after the first stop, every call through a fresh
// API instance (as on serverless), so each one rebuilds the places from the state. Returns the stop ids it spoke at.
async function storyStops(body, api = null) {
  const created = await call(api ?? make(), "POST", base, body);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { rideId } = created.body;
  let state = created.body.state;
  const spoken = [];
  for (let i = 0; i < 20; i++) {
    const n = await call(api ?? make(), "POST", `${base}/${rideId}/next`, { state });
    assert.equal(n.status, 200, JSON.stringify(n.body));
    if (!n.body.line) break;
    state = n.body.state;
    if (n.body.line.kind !== "poi") continue;
    spoken.push(n.body.line.stop.placeId);
    assert.equal(n.body.line.poiId, n.body.line.stop.placeId);
    if (spoken.length === 1) {
      const a = await call(api ?? make(), "POST", `${base}/${rideId}/ask`, { text: "Πού είμαστε;", state });
      assert.equal(a.status, 200);
      state = a.body.state;
    }
  }
  return { plan: created.body.plan.stops.map((s) => s.placeId), spoken, state };
}

test("parseSelection: strict, ignores anything malformed", () => {
  assert.equal(parseSelection(undefined), null);
  assert.equal(parseSelection(null), null);
  assert.equal(parseSelection("x"), null);
  assert.equal(parseSelection({}), null);
  assert.equal(parseSelection({ seed: -1, avoid: 5 }), null);
  for (const seed of [2 ** 32, 1.5, "1e3", "12a", NaN, Infinity, true, [], {}]) assert.equal(parseSelection({ seed }), null, String(seed));
  assert.deepEqual(parseSelection({ seed: 0 }), { seed: 0, avoid: [] });
  assert.deepEqual(parseSelection({ seed: " 42 " }), { seed: 42, avoid: [] });
  assert.deepEqual(parseSelection({ seed: 2 ** 32 - 1 }), { seed: 2 ** 32 - 1, avoid: [] });
  // Array or comma-separated; bad entries dropped; each id once, at its most recent position.
  assert.deepEqual(parseSelection({ avoid: ["a", 3, "", "x y", "b<", "a".repeat(65), "c", "a"] }), { seed: null, avoid: ["c", "a"] });
  assert.deepEqual(parseSelection({ seed: "7", avoid: "a,b,,c d,ChIJ-x_y" }), { seed: 7, avoid: ["a", "b", "ChIJ-x_y"] });
  // At most MAX_AVOID, the most recent ones; an absurdly long string is ignored.
  const many = Array.from({ length: 50 }, (_, i) => "id" + i);
  assert.deepEqual(parseSelection({ avoid: many }).avoid, many.slice(-MAX_AVOID));
  assert.equal(parseSelection({ avoid: "a,".repeat(10000) }), null);
});

test("pickStops without a selection is unchanged: the n best", () => {
  for (const n of [1, 4, 6, 10]) {
    const best = pickStops(PRESET.pois, n);
    for (const sel of [undefined, null, {}, { seed: "bad" }, { avoid: [] }, { avoid: "" }]) assert.deepEqual(pickStops(PRESET.pois, n, sel), best);
    assert.deepEqual(routeWithStops(PRESET, n, null).pois, best);
  }
});

test("pickStops with a seed: deterministic, in route order, independent of the list order, and varied", () => {
  const order = PRESET.pois.map((p) => p.id);
  const sets = new Set();
  for (let seed = 0; seed < 40; seed++) {
    const a = ids(pickStops(PRESET.pois, 4, { seed }));
    assert.equal(a.length, 4);
    assert.deepEqual(ids(pickStops(PRESET.pois, 4, { seed })), a);
    assert.deepEqual([...a].sort((x, y) => order.indexOf(x) - order.indexOf(y)), a);
    assert.deepEqual(ids(pickStops([...PRESET.pois].reverse(), 4, { seed })).sort(), [...a].sort());
    sets.add(a.join());
  }
  assert.ok(sets.size >= 15, "40 seeds gave only " + sets.size + " stop sets");
  assert.notDeepEqual(ids(pickStops(PRESET.pois, 4, { seed: 1 })), ids(pickStops(PRESET.pois, 4, { seed: 2 })));
});

test("pickStops with a seed still prefers funnier places", () => {
  const p = (id, funny) => ({ id, picks: [{ funny }] });
  const list = [p("dull1", 0), p("star", 10), p("dull2", 0), p("dull3", 0)];
  let star = 0;
  for (let seed = 0; seed < 400; seed++) if (ids(pickStops(list, 1, { seed })).includes("star")) star++;
  assert.ok(star > 300, "the funniest place was picked " + star + "/400 times");
  assert.ok(star < 400, "the funniest place was always picked");
});

test("pickStops avoids recent stops; when it must reuse, the least recently visited come first", () => {
  for (let seed = 0; seed < 20; seed++) {
    const first = ids(pickStops(PRESET.pois, 4, { seed }));
    const second = ids(pickStops(PRESET.pois, 4, { seed: seed + 1000, avoid: first }));
    assert.equal(second.length, 4);
    assert.ok(second.every((id) => !first.includes(id)), seed + ": " + second + " overlaps " + first);
  }
  // 10 places, 8 avoided: the 2 fresh ones, then the 2 oldest of the avoided ones.
  const all = PRESET.pois.map((p) => p.id);
  const avoid = [all[5], all[1], all[7], all[0], all[2], all[9], all[3], all[8]];
  const got = ids(pickStops(PRESET.pois, 4, { seed: 3, avoid }));
  assert.deepEqual(got.sort(), [all[4], all[6], all[5], all[1]].sort());
  // Without a seed but with avoid: the best of the fresh ones.
  const best4 = ids(pickStops(PRESET.pois, 4));
  const rest = ids(pickStops(PRESET.pois, 4, { avoid: best4 }));
  assert.deepEqual(rest, ids(pickStops(PRESET.pois.filter((p) => !best4.includes(p.id)), 4)));
});

test("browser rotation memory: newest last, capped, deduplicated; storage failures never throw", () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
  const s = mem();
  assert.deepEqual(recentStops(s), []);
  rememberStops(["a", "b", "c", "d"], s);
  rememberStops(["e", "b", 5, null, ""], s);
  assert.deepEqual(recentStops(s), ["a", "c", "d", "e", "b", "5"]);
  rememberStops(Array.from({ length: 30 }, (_, i) => "x" + i), s);
  assert.equal(recentStops(s).length, MAX_RECENT);
  assert.equal(recentStops(s).at(-1), "x29");
  s.m.set(RECENT_KEY, "{not json");
  assert.deepEqual(recentStops(s), []);
  s.m.set(RECENT_KEY, JSON.stringify(["ok", 3, { a: 1 }, "y".repeat(80)]));
  assert.deepEqual(recentStops(s), ["ok"]);
  const broken = { getItem() { throw Error("blocked"); }, setItem() { throw Error("full"); } };
  assert.deepEqual(recentStops(broken), []);
  assert.doesNotThrow(() => rememberStops(["a"], broken));
  assert.deepEqual(recentStops(null), []);
  assert.doesNotThrow(() => rememberStops(["a"], null));
  // Node has no localStorage: the default storage is simply missing.
  assert.deepEqual(recentStops(), []);
  assert.doesNotThrow(() => rememberStops(["a"]));
  for (let i = 0; i < 20; i++) { const n = newSeed(); assert.ok(Number.isInteger(n) && n >= 0 && n <= 2 ** 32 - 1); }
});

test("preset ride: the map route and the whole story (rebuilt from state) agree on the rotated stops", { skip: noSupabase }, async () => {
  const seeds = [11, 222, 3333];
  const seen = new Set();
  let previous = [];
  for (const seed of seeds) {
    const sel = { seed, avoid: previous };
    const route = await makeRoute("syntagma", { stops: 4, ...sel });
    const mapIds = ids(route.pois);
    assert.equal(mapIds.length, 4);
    // Every place not visited recently is used first (the third ride has only 2 left, then the 2 oldest visits).
    assert.equal(mapIds.filter((id) => !previous.includes(id)).length, Math.min(4, 10 - previous.length), "avoided stops came back too early");
    if (previous.length === 8) assert.deepEqual(mapIds.filter((id) => previous.includes(id)).sort(), previous.slice(0, 2).sort());
    const story = await storyStops({ stops: 4, ...sel });
    assert.deepEqual(story.plan, mapIds);
    assert.deepEqual(story.spoken, mapIds);
    assert.deepEqual(decode(story.state).sel, { seed, avoid: previous });
    seen.add(mapIds.join());
    previous = [...previous, ...mapIds].slice(-20);
  }
  assert.equal(seen.size, seeds.length);
});

test("custom ride: the map route and the whole story agree; the builder is asked for every stop the road fits", async () => {
  const sets = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const route = await makeRoute(CUSTOM, { stops: 3, seed });
    const mapIds = ids(route.pois);
    assert.equal(mapIds.length, 3);
    const story = await storyStops({ destination: CUSTOM, stops: 3, seed });
    assert.deepEqual(story.plan, mapIds);
    assert.deepEqual(story.spoken, mapIds);
    sets.add(mapIds.join());
  }
  assert.ok(sets.size >= 2, "custom stops never rotated");
  // All 7 the road fits are candidates: avoiding 4 of them leaves the other 3.
  const all = ids((await makeRoute(CUSTOM, { stops: 10 })).pois);
  assert.equal(all.length, 7);
  const avoid = all.slice(0, 4);
  const route = await makeRoute(CUSTOM, { stops: 3, seed: 9, avoid });
  assert.deepEqual(ids(route.pois), all.slice(4));
  assert.deepEqual((await storyStops({ destination: CUSTOM, stops: 3, seed: 9, avoid })).spoken, all.slice(4));
  // Same query strings as GET /api/route sends.
  assert.deepEqual(ids((await makeRoute(CUSTOM, { stops: "3", seed: "9", avoid: avoid.join(",") })).pois), all.slice(4));
});

test("one API instance (shared caches) never serves one ride's stops to another", { skip: noSupabase }, async () => {
  const api = make();
  for (const destination of [undefined, CUSTOM]) {
    const d = destination ? { destination } : {};
    const a = await storyStops({ ...d, stops: 3, seed: 1 }, api);
    const b = await storyStops({ ...d, stops: 3, seed: 2 }, api);
    const plain = await storyStops({ ...d, stops: 3 }, api);
    assert.deepEqual(a.spoken, ids((await makeRoute(destination ?? "syntagma", { stops: 3, seed: 1 })).pois));
    assert.deepEqual(b.spoken, ids((await makeRoute(destination ?? "syntagma", { stops: 3, seed: 2 })).pois));
    assert.deepEqual(plain.spoken, ids((await makeRoute(destination ?? "syntagma", { stops: 3 })).pois));
    assert.notDeepEqual(a.spoken, b.spoken);
  }
});

test("states without `sel` (no rotation, or from before it) keep the best stops; a bad `sel` is ignored", { skip: noSupabase }, async () => {
  const plain = await call(make(), "POST", base, { stops: 4 });
  assert.equal("sel" in decode(plain.body.state), false);
  const best = ids(pickStops(PRESET.pois, 4));
  assert.deepEqual(plain.body.plan.stops.map((s) => s.placeId), best);
  const rotated = await call(make(), "POST", base, { stops: 4, seed: 5 });
  const s = decode(rotated.body.state);
  // Tampering is impossible (signed), but a garbage `sel` in a valid state must not break the ride.
  for (const sel of [undefined, "x", { seed: "no", avoid: 4 }]) {
    const st = { ...s, sel };
    const n = await call(make(), "POST", `${base}/${rotated.body.rideId}/next`, { state: encode(st) });
    assert.equal(n.status, 200);
  }
});

test("planStory: the ride seed rotates which of a stop's top 3 comments comes first; no seed keeps the funniest", async () => {
  const agent = createDriverAgent();
  const place = { id: "p", name: "Μαγαζί", picks: [1, 5, 3, 4, 2].map((f) => ({ review_id: "r" + f, quote: "Σχόλιο με γέλιο " + f, funny: f })) };
  const first = async (seed) => (await agent.planStory({ places: [place], ...(seed === undefined ? {} : { seed }) })).stops[0].commentId;
  assert.equal(await first(), "r5");
  assert.equal(await first(null), "r5");
  assert.equal(await first(-1), "r5");
  assert.deepEqual([await first(0), await first(1), await first(2), await first(3)], ["r5", "r4", "r3", "r5"]);
  // Through the API the ride's seed reaches the plan.
  const created = await call(make(), "POST", base, { stops: 4, seed: 1 });
  assert.equal(created.status, 201);
  const places = rideFromRoute(routeWithStops(PRESET, 4, { seed: 1 })).places;
  const expected = (await agent.planStory({ places, seed: 1 })).stops.map((s) => s.commentId);
  assert.deepEqual(decode(created.body.state).plan.stops.map((s) => s.commentId), expected);
  assert.notDeepEqual(expected, (await agent.planStory({ places })).stops.map((s) => s.commentId));
});
