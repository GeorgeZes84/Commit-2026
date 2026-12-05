import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { createDriverAgent } from "../src/driver/agent.mjs";
import { createDriverApi } from "../src/driver/http.mjs";
import { rideFromRoute } from "../src/driver/places.mjs";
import { buildUserMessage } from "../src/driver/persona.mjs";
import { fallbackText } from "../src/driver/fallback.mjs";
import { setGeoDeps, parseDestination, buildCustomRoute } from "../src/destination.mjs";
import { makeRoute } from "../src/providers.mjs";

const CENTER = [23.729095, 37.978615];
const haversine = ([lng1, lat1], [lng2, lat2]) => {
  const r = (d) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(a));
};
const poi = (i, progress) => ({
  id: "fake-" + i, name: "Μαγαζί " + i, location: { lat: 37.98, lng: 23.73 }, routeProgress: progress,
  picks: [{ id: "c" + i, quote: "Περίμενα πολύ ώρα", hook: "Αναμονή", funny: 3, stars: 2 }]
});
const fakeRaw = ({ coord, name, id }) => {
  if (coord[1] > 37.9786 && coord[1] < 37.9787 && coord[0] > 23.7291 && coord[0] < 23.7292) {
    throw Object.assign(Error("too short"), { code: "too_short", status: 400 });
  }
  return {
    id, origin: { lat: CENTER[1], lng: CENTER[0] }, destination: { lat: coord[1], lng: coord[0], name },
    geometry: [], pois: [poi(3, 0.7), poi(1, 0.1), poi(2, 0.4), poi(4, 0.9), poi(5, 0.95)], meta: { destination_name: "RAW " + name }
  };
};
setGeoDeps({ zone: { CENTER, RADIUS_M: 1500, inZone: (c) => haversine(CENTER, c) <= 1500 }, buildRoute: async (d) => fakeRaw(d) });
// The room route (makeRoute) needs a real geometry; the story ride does not.
const withGeometry = (r) => ({ ...r, pois: [...r.pois].sort((a, b) => a.routeProgress - b.routeProgress), geometry: [r.origin, { lat: 37.979, lng: 23.731 }, r.destination] });

const make = () => createDriverApi({ agent: createDriverAgent(), memory: false, secret: Buffer.from("test-secret") });
const call = async (api, method, path, body) => {
  let out = { status: 0, body: null };
  const send = (_r, status, data) => { out = { status, body: data }; };
  try { await api.handle({ method }, { writeHead() {}, end() {} }, { url: new URL(path, "http://x"), send, readBody: async () => body ?? {} }); }
  catch (e) { out = { status: e.status ?? 500, body: { error: e.message }, code: e.code }; }
  return out;
};
const base = "/api/driver/rides";
const dest = { lat: 37.9753, lng: 23.7369, name: "Το σπίτι μου" };
const decode = (state) => JSON.parse(inflateRawSync(Buffer.from(state.split(".")[0], "base64url")).toString("utf8"));

test("custom destination ride: plan from the fake route, state carries dest, rebuilds statelessly", async () => {
  const created = await call(make(), "POST", base, { destination: dest });
  assert.equal(created.status, 201);
  const { rideId, state, plan } = created.body;
  const raw = await buildCustomRoute(await parseDestination(dest));
  const ids = raw.pois.map((p) => String(p.id));
  assert.equal(plan.stops.length, 4);
  for (const s of plan.stops) assert.ok(ids.includes(s.placeId), s.placeId);
  const rebuilt = rideFromRoute(raw).places.map((p) => p.id);
  assert.deepEqual(rebuilt, ["fake-1", "fake-2", "fake-3", "fake-4", "fake-5"]);

  const s = decode(state);
  assert.equal(s.v, 2);
  assert.equal(s.route, null);
  assert.deepEqual(s.dest, { lat: 37.9753, lng: 23.7369, name: "Το σπίτι μου" });

  const next = await call(make(), "POST", `${base}/${rideId}/next`, { state });
  assert.equal(next.status, 200);
  assert.equal(next.body.line.stop.number, 1);
  assert.ok(ids.includes(next.body.line.poiId));
  const ask = await call(make(), "POST", `${base}/${rideId}/ask`, { text: "Πού πάμε;", state: next.body.state });
  assert.equal(ask.body.line.kind, "answer");
  assert.equal(decode(ask.body.state).dest.name, "Το σπίτι μου");
  // Go to the end: the arrival line names the custom destination.
  let st = ask.body.state, last;
  for (let i = 0; i < 10; i++) {
    const n = await call(make(), "POST", `${base}/${rideId}/next`, { state: st });
    if (!n.body.line) break;
    last = n.body.line; st = n.body.state;
  }
  assert.equal(last.kind, "arrival");
  assert.match(last.text, /Το σπίτι μου/);

  const s2 = state;
  const tampered = (s2[0] === "A" ? "B" : "A") + s2.slice(1);
  assert.equal((await call(make(), "POST", `${base}/${rideId}/next`, { state: tampered })).status, 400);
});

test("old-format state (route name only) and no-body create keep working", async () => {
  const created = await call(make(), "POST", base);
  assert.equal(created.status, 201);
  const s = decode(created.body.state);
  assert.equal(s.route, "suihub_to_parliament");
  assert.equal(s.dest, undefined);
  const next = await call(make(), "POST", `${base}/${created.body.rideId}/next`, { state: created.body.state });
  assert.equal(next.body.line.stop.number, 1);
  assert.equal((await call(make(), "POST", base, { route: "nope" })).status, 400);
});

test("destination errors propagate with their code", async () => {
  const bad = await call(make(), "POST", base, { destination: { lat: "x", lng: 23.73 } });
  assert.equal(bad.status, 400);
  assert.equal(bad.code, "invalid_destination");
  const far = await call(make(), "POST", base, { destination: { lat: 38.2, lng: 23.9, name: "Μακριά" } });
  assert.equal(far.code, "out_of_zone");
  const short = await call(make(), "POST", base, { destination: { lat: 37.97865, lng: 23.72915, name: "Δίπλα" } });
  assert.equal(short.status, 400);
  assert.equal(short.code, "too_short");
});

test("persona arrival task: built-in keeps Syntagma, custom name stays out of the task text", () => {
  const payloadOf = (input) => JSON.parse(buildUserMessage(input).split("\n").slice(1).join("\n"));
  // Whatever the name is, a built-in ride (customDestination false/absent) keeps the Syntagma wording.
  for (const d of [null, "", "Σύνταγμα", "Βουλής 15", "Hellenic Parliament, Syntagma Square"]) {
    assert.match(payloadOf({ kind: "arrival", destination: d }).task, /You have arrived at Syntagma\./);
    assert.match(payloadOf({ kind: "arrival", destination: d, customDestination: false }).task, /You have arrived at Syntagma\./);
  }
  const name = "Βουλής 15";
  const payload = payloadOf({ kind: "arrival", destination: name, customDestination: true });
  assert.ok(!payload.task.includes("Syntagma"));
  assert.ok(!payload.task.includes(name));
  assert.match(payload.task, /passenger's destination \(the destination field/);
  assert.equal(payload.destination, name);
  assert.ok(!("customDestination" in payload));
  assert.match(payload.task, /Καλό βράδυ, φτάσατε!/);
});

test("fallbackText arrival: built-in vs custom destination", () => {
  for (const seed of [0, 1]) {
    assert.match(fallbackText("arrival", { seed }), /Σύνταγμα/);
    // The name never decides: without the flag the Syntagma lines are used, whatever the destination is called.
    assert.match(fallbackText("arrival", { seed, destination: "Βουλής 15" }), /Σύνταγμα/);
    assert.match(fallbackText("arrival", { seed, destination: "Σύνταγμα" }), /Σύνταγμα/);
    for (const empty of [undefined, null, "", "  "]) {
      const neutral = fallbackText("arrival", { seed, destination: empty, customDestination: true });
      assert.ok(!/Σύνταγμα/.test(neutral));
      assert.match(neutral, /Προορισμός/);
    }
    const custom = fallbackText("arrival", { seed, destination: "Βουλής 15", customDestination: true });
    assert.match(custom, /Βουλής 15/);
    assert.ok(!/Σύνταγμα/.test(custom));
    assert.ok(fallbackText("arrival", { seed, destination: "a $& b $1", customDestination: true }).includes("a $& b $1"));
  }
  assert.ok(fallbackText("poi", { placeName: "X $& Y", seed: 0 }).includes("X $& Y"));
});

test("a route whose stops have no comments still makes a story ride; story ids match the room route", async () => {
  const calls = [];
  const noComments = (d) => { calls.push(d); const r = withGeometry(fakeRaw(d)); r.pois = r.pois.map((p) => ({ ...p, picks: [], place_id: "other-" + p.id })); return r; };
  setGeoDeps({ zone: { CENTER, RADIUS_M: 1500, inZone: (c) => haversine(CENTER, c) <= 1500 }, buildRoute: noComments });
  try {
    const created = await call(make(), "POST", base, { destination: { lat: 37.9753, lng: 23.7369, name: "Χωρίς σχόλια" }, stops: 5 });
    assert.equal(created.status, 201);
    const roomIds = (await makeRoute({ lat: 37.9753, lng: 23.7369, name: "Χωρίς σχόλια" })).pois.map((p) => p.id);
    assert.equal(created.body.plan.stops.length, 5);
    for (const st of created.body.plan.stops) assert.ok(roomIds.includes(st.placeId), st.placeId);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
  } finally {
    setGeoDeps({ zone: { CENTER, RADIUS_M: 1500, inZone: (c) => haversine(CENTER, c) <= 1500 }, buildRoute: async (d) => fakeRaw(d) });
  }
});

test("POI id parity: room route and story ride draw from the same ids and call the builder identically", async () => {
  const calls = [];
  setGeoDeps({ zone: { CENTER, RADIUS_M: 1500, inZone: (c) => haversine(CENTER, c) <= 1500 }, buildRoute: async (d) => { calls.push(d); return withGeometry(fakeRaw(d)); } });
  try {
    const d = { lat: 37.9753, lng: 23.7369, name: "Ίδιο" };
    const room = await makeRoute(d);
    const created = await call(make(), "POST", base, { destination: d, stops: 5 });
    const roomIds = new Set(room.pois.map((p) => p.id));
    assert.equal(created.body.plan.stops.length, 5);
    for (const st of created.body.plan.stops) assert.ok(roomIds.has(st.placeId), st.placeId);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
  } finally {
    setGeoDeps({ zone: { CENTER, RADIUS_M: 1500, inZone: (c) => haversine(CENTER, c) <= 1500 }, buildRoute: async (d) => fakeRaw(d) });
  }
});

test("custom ride arrival flag: a custom destination named like the built-in one still gets the custom line", async () => {
  const created = await call(make(), "POST", base, { destination: { ...dest, name: "Σύνταγμα" }, stops: 1 });
  let st = created.body.state, last;
  for (let i = 0; i < 6; i++) {
    const n = await call(make(), "POST", `${base}/${created.body.rideId}/next`, { state: st });
    if (!n.body.line) break;
    last = n.body.line; st = n.body.state;
  }
  assert.equal(last.kind, "arrival");
  assert.match(last.text, /«Σύνταγμα»|στο «Σύνταγμα»/);
});
