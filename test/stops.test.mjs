// The booker's stop count: the route each flow sends to the browser (the map's markers, the receipt) holds exactly
// the stops the driver talks at, and the ride reaches every one of them. Uses the real route builder and route file.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { DEFAULT_STOPS, parseStops, pickStops, stopScore } from "../src/stops.mjs";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { createDriverApi } from "../src/driver/http.mjs";
import { makeRoute } from "../src/providers.mjs";
import { Room } from "../src/room.mjs";
import { buildFare } from "../public/fare.mjs";

const SECRET = Buffer.from("test-secret");
const make = () => createDriverApi({ agent: createDriverAgent(), memory: false, secret: SECRET });
const call = async (method, path, body) => {
  let out = { status: 0, body: null };
  const send = (_r, status, data) => { out = { status, body: data }; };
  try { await make().handle({ method }, { writeHead() {}, end() {} }, { url: new URL(path, "http://x"), send, readBody: async () => body ?? {} }); }
  catch (e) { out = { status: e.status ?? 500, body: { error: e.message }, code: e.code }; }
  return out;
};
const base = "/api/driver/rides";
const decode = (state) => JSON.parse(inflateRawSync(Buffer.from(state.split(".")[0], "base64url")).toString("utf8"));
const encode = (obj) => { const data = deflateRawSync(Buffer.from(JSON.stringify(obj), "utf8")).toString("base64url"); return data + "." + createHmac("sha256", SECRET).update(data).digest("base64url"); };
// Story API: create, then `next` until the end. Returns the poi lines (in order) and the kinds spoken.
async function storyRide(body) {
  const created = await call("POST", base, body);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return walkStory(created.body.rideId, created.body.state, created.body);
}
async function walkStory(rideId, state, created = null) {
  const kinds = [], pois = [];
  for (let i = 0; i < 20; i++) {
    const n = await call("POST", `${base}/${rideId}/next`, { state });
    assert.equal(n.status, 200);
    if (!n.body.line) break;
    kinds.push(n.body.line.kind);
    if (n.body.line.kind === "poi") pois.push(n.body.line);
    state = n.body.state;
  }
  return { created, kinds, pois, state };
}
// Room flow (local server, Vercel rooms and the solo ride all use Room): every poi line and the taxi's progress when it is asked for.
function roomRide(route) {
  const r = new Room("ABCD", "h", route, 0);
  r.addPlayer("h", "Host");
  let t = 0;
  r.start(t);
  const stops = [];
  for (let i = 0; i < 2000 && r.phase !== "done"; i++) {
    t += 1000;
    r.tick(t);
    if (r.pending) {
      if (r.pending.kind === "poi") stops.push({ id: route.pois[r.index].id, progress: r.progress });
      r.resolve(r.pending.id, "line", "mock", t);
    }
    if (r.phase === "speaking") r.ack(r.line.id, t);
  }
  assert.equal(r.phase, "done");
  return stops;
}
const PRESET = JSON.parse(readFileSync(new URL("../data/routes/suihub_to_parliament.json", import.meta.url), "utf8"));
const CUSTOM = { lat: 37.9755, lng: 23.7348, name: "Σύνταγμα (πινέζα)" }; // the builder fits at most 7 stops here
const noSupabase = Boolean(process.env.SUPABASE_URL || process.env.MAPBOX_SERVER_TOKEN || process.env.MAPBOX_PUBLIC_TOKEN) && "uses the built-in route";

test("parseStops: integers and numeric strings, clamped to 1..10; anything else is 4", () => {
  assert.equal(DEFAULT_STOPS, 4);
  for (const v of [undefined, null, "", "abc", 2.5, "2.5", NaN, Infinity, {}, [], true, "6x"]) assert.equal(parseStops(v), 4, String(v));
  assert.equal(parseStops(6), 6);
  assert.equal(parseStops("6"), 6);
  assert.equal(parseStops(" 7 "), 7);
  assert.equal(parseStops(0), 1);
  assert.equal(parseStops(-3), 1);
  assert.equal(parseStops(15), 10);
  assert.equal(parseStops("99"), 10);
});

test("pickStops keeps the n best by the builder's score, in route order, ties by place id", () => {
  const p = (id, funny, n = 1) => ({ id, picks: Array.from({ length: n }, () => ({ funny })) });
  assert.equal(stopScore([{ funny: 5 }, { funny: 2 }]), 52);
  assert.equal(stopScore([]), 0);
  const list = [p("d", 3), p("c", 5), p("b", 3), p("a", 3), p("e", 5, 7)];
  assert.deepEqual(pickStops(list, 3).map((x) => x.id), ["c", "a", "e"]);
  assert.deepEqual(pickStops(list, 10).map((x) => x.id), ["d", "c", "b", "a", "e"]);
  assert.deepEqual(pickStops(list, 1).map((x) => x.id), ["e"]);
  // The preset route by default: its 4 best stops, in driving order.
  assert.deepEqual(pickStops(PRESET.pois, 4).map((x) => x.name), ["Tarzan The Souvlaki Project", "Elephant and Castle", "Draxmi", "The canteen of Karagiorgi Serbia (The Cretan)"]);
});

for (const n of [1, 6, 10]) {
  test(`preset ride with ${n} stop(s): the map route and the story speak at the same ${n} stops`, { skip: noSupabase }, async () => {
    const route = await makeRoute("syntagma", { stops: n });
    assert.equal(route.pois.length, n);
    assert.equal(buildFare(route).items.find((i) => i.label.startsWith("Ξενάγηση")).label.split(" · ")[1], n + (n === 1 ? " στάση" : " στάσεις"));
    const ids = route.pois.map((p) => p.id);
    const { created, kinds, pois } = await storyRide({ stops: n });
    assert.deepEqual(created.plan.stops.map((s) => s.placeId), ids);
    assert.deepEqual(kinds, [...Array(n).fill("poi"), "arrival"]);
    assert.deepEqual(pois.map((l) => l.poiId), ids);
    assert.deepEqual(pois.map((l) => l.stop.of), Array(n).fill(n));
    // Every stop on the map gets its line, with the taxi at that stop.
    const room = roomRide(route);
    assert.deepEqual(room.map((s) => s.id), ids);
    room.forEach((s, i) => assert.equal(s.progress, route.pois[i].progress));
  });
}

test("default and invalid stop counts fall back to 4; out-of-range ones are clamped", { skip: noSupabase }, async () => {
  for (const stops of [undefined, "abc", 2.5, null]) {
    assert.equal((await makeRoute("syntagma", { stops })).pois.length, 4);
    assert.equal((await storyRide(stops === undefined ? {} : { stops })).pois.length, 4);
  }
  assert.equal((await storyRide({ stops: "6" })).pois.length, 6);
  assert.equal((await storyRide({ stops: 0 })).pois.length, 1);
  assert.equal((await storyRide({ stops: 99 })).pois.length, 10);
  assert.equal((await makeRoute("syntagma", { stops: 99 })).pois.length, 10);
});

for (const n of [1, 6, 10]) {
  test(`custom ride asking for ${n} stop(s): route, story and room agree (fewer when the road is short)`, async () => {
    const route = await makeRoute(CUSTOM, { stops: n });
    const expected = Math.min(n, 7);
    assert.equal(route.pois.length, expected);
    const ids = route.pois.map((p) => p.id);
    const { created, kinds, pois, state } = await storyRide({ destination: CUSTOM, stops: n });
    assert.deepEqual(created.plan.stops.map((s) => s.placeId), ids);
    assert.deepEqual(kinds, [...Array(expected).fill("poi"), "arrival"]);
    assert.deepEqual(pois.map((l) => l.poiId), ids);
    assert.equal(decode(state).stops, n);
    const room = roomRide(route);
    assert.deepEqual(room.map((s) => s.id), ids);
    room.forEach((s, i) => assert.equal(s.progress, route.pois[i].progress));
  });
}

test("the stop count survives the signed state round trip; old states without it keep their plan", { skip: noSupabase }, async () => {
  const created = await call("POST", base, { stops: 6 });
  const s = decode(created.body.state);
  assert.equal(s.stops, 6);
  const walked = await walkStory(created.body.rideId, created.body.state);
  assert.equal(walked.pois.length, 6);
  assert.equal(decode(walked.state).stops, 6);
  // A state from before `stops`: the full route is rebuilt and the saved plan's 4 stops are the ones spoken.
  const old = await call("POST", base, {});
  const o = decode(old.body.state);
  delete o.stops;
  const legacy = await walkStory(old.body.rideId, encode(o));
  assert.deepEqual(legacy.pois.map((l) => l.poiId), old.body.plan.stops.map((x) => x.placeId));
  assert.ok(legacy.pois.every((l) => l.stop.of === 4));
  // Same for a custom ride: old states were built with up to 10 stops, and are rebuilt that way.
  const oc = await call("POST", base, { destination: CUSTOM, stops: 10 });
  const c = decode(oc.body.state);
  delete c.stops;
  const legacyCustom = await walkStory(oc.body.rideId, encode(c));
  assert.deepEqual(legacyCustom.pois.map((l) => l.poiId), oc.body.plan.stops.map((x) => x.placeId));
});
