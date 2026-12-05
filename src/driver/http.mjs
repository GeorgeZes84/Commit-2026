// HTTP API for the interactive driver (text only). The voice/TTS workstream calls these
// endpoints and speaks `line.text`; see docs/DRIVER_API.md for the contract and examples.
//
//   POST /api/driver/rides                    {route?, stops?, destination?, seed?, avoid?} → 201 {rideId, plan, line, done, state}
//   POST /api/driver/rides/:id/next           {state?}         → 200 {line, done, state}
//   POST /api/driver/rides/:id/ask            {text, state?}   → 200 {line, done, state}
//   GET  /api/driver/rides/:id                                 → 200 {rideId, plan, position, done, history}  (local server only)
//   GET  /api/driver/rides/:id/lines/:lineId/audio             → audio/mpeg (ElevenLabs) or 204 if TTS unavailable
//   POST /api/driver/rides/:id/lines/:lineId/audio {state}     → same, for serverless
//
// `destination` ({lat, lng, name}) asks for a custom ride within the SuiHub zone: the route and its stops come
// from buildCustomRoute (src/destination.mjs) and the driver arrives at `name`. Without it the built-in `route`
// (default suihub_to_parliament) is used. Bad destinations fail with a DestinationError (HTTP 400, see its .code).
// Custom rides keep `dest` in the state instead of a route name and are rebuilt from it on every call.
// `stops` (1..10, default 4, src/stops.mjs) is how many stops the booker chose: the ride's places are cut to
// exactly those (the same ones the room/solo route shows on the map) and the driver talks at every one. The
// count travels in the state; states from before it existed rebuild the full route and keep their plan.
// `seed` and `avoid` (optional, src/stops.mjs parseSelection) rotate the stops between rides: the browser sends the
// same values to the room/solo route, so both pick the same places. They travel in the state as `sel`, so every
// later call rebuilds exactly those places; without them (and in older states) the ride keeps the n best stops.
//
// Two ways to keep a ride between calls:
// - memory (local `npm start`): the server remembers rides (max 50, 2 hours).
// - state (Vercel/serverless, works everywhere): every response carries `state`, a signed, compressed
//   snapshot of the ride. Send it back unchanged in the body of the next call. A `state` in the body
//   always wins over memory, so the same client works on both.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { createRideSession } from "./session.mjs";
import { rideFromRoute } from "./places.mjs";
import { parseDestination, buildCustomRoute, DestinationError } from "../destination.mjs";
import { DEFAULT_STOPS, MAX_STOPS, parseStops, parseSelection, routeWithStops } from "../stops.mjs";

const ROUTES = {
  suihub_to_parliament: fileURLToPath(new URL("../../data/routes/suihub_to_parliament.json", import.meta.url))
};
const MAX_RIDES = 50;
export { DEFAULT_STOPS }; // without `stops` the ride makes 4 stops (the route's best 4), a bit longer at each
const TTL_MS = 2 * 60 * 60 * 1000;
const MAX_STATE_CHARS = 30000;
const MAX_CUSTOM_CACHE = 50;

const error = (message, status = 400) => Object.assign(Error(message), { status });

// Secret for signing ride states. Must be the same on every serverless instance, so it is derived
// from server-only settings; a random one is used (per process) only when none of them is set.
function stateKey(env = process.env) {
  const base = env.RIDE_SECRET || env.HOST_ACCESS_CODE || env.OPENAI_API_KEY || randomBytes(32).toString("hex");
  return createHash("sha256").update("aua-driver-ride|" + base).digest();
}

export function createDriverApi({ agent, speech = null, memory = true, secret = stateKey() }) {
  const rides = new Map(); // id → { session, route, created, touched }
  // Both caches hold whole routes, before any stop is picked: the pick depends on the ride (`stops`, `sel`) and is
  // redone on every call, so one ride's selection is never served to another.
  const routeCache = new Map(); // route name → route JSON
  const customCache = new Map(); // dest id + stops asked of the builder → raw built route (the builder also caches)

  // A built-in route cut to `stops` places (null: all of them, for states from before `stops`), picked with the
  // ride's rotation `sel` when it has one (else the best ones).
  const ride = (route, stops = null, sel = null) => {
    if (!routeCache.has(route)) routeCache.set(route, JSON.parse(readFileSync(ROUTES[route], "utf8")));
    const json = routeCache.get(route);
    return rideFromRoute(stops == null ? json : routeWithStops(json, stops, sel));
  };
  // A custom ride from a destination ({lat, lng, name}) with at most `stops` stops; the ride's destination name is the
  // cleaned one the passenger chose. With a rotation `sel` the builder is asked for every stop the road fits and
  // `stops` of them are picked, exactly as makeRoute (src/providers.mjs) does for the map route.
  const customRide = async (input, stops, sel = null) => {
    const dest = await parseDestination(input);
    const asked = sel ? MAX_STOPS : stops;
    const key = dest.id + "|" + asked;
    if (!customCache.has(key)) {
      const built = await buildCustomRoute(dest, { stops: asked });
      if (customCache.size >= MAX_CUSTOM_CACHE) customCache.delete(customCache.keys().next().value);
      customCache.set(key, built);
    }
    const raw = routeWithStops(customCache.get(key), stops, sel);
    let { places } = rideFromRoute(raw);
    // The room flow shows every POI; do not reject a route whose stops have no review comments yet.
    if (!places.length) ({ places } = rideFromRoute(raw, { requireComments: false }));
    if (!places.length) throw new DestinationError("no_route");
    // Same ids as the room route (String(p.id)), so both flows name a stop the same way.
    places = places.map((p) => (p.id != null ? { ...p, place_id: String(p.id) } : p));
    const [lng, lat] = dest.coord;
    return { places, destination: dest.name, dest: { lat, lng, name: dest.name } };
  };
  // The ride's seed also rotates which of a stop's top comments the story plan offers first (agent.planStory).
  const agentFor = (sel) => (sel?.seed != null ? Object.assign(Object.create(agent), { planStory: (input) => agent.planStory({ ...input, seed: sel.seed }) }) : agent);
  const sign = (data) => createHmac("sha256", secret).update(data).digest("base64url");

  // v2: the snapshot carries the ride's whole transcript (history); v2 states from before it (with passengerLog and
  // said) still load. States of any other version are rejected cleanly.
  const encodeState = (id, r) => {
    const json = JSON.stringify({ v: 2, id, route: r.dest ? null : r.route, ...(r.dest ? { dest: r.dest } : {}), ...(r.stops != null ? { stops: r.stops } : {}), ...(r.sel ? { sel: r.sel } : {}), created: r.created, ...r.session.snapshot() });
    const data = deflateRawSync(Buffer.from(json, "utf8")).toString("base64url");
    return data + "." + sign(data);
  };
  const decodeState = async (id, token) => {
    const bad = () => error("Μη έγκυρη κατάσταση διαδρομής· ξεκίνα νέα διαδρομή", 400);
    if (typeof token !== "string" || token.length > MAX_STATE_CHARS) throw bad();
    const [data, mac] = token.split(".");
    if (!data || !mac) throw bad();
    const expected = Buffer.from(sign(data)), given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw bad();
    let s;
    try { s = JSON.parse(inflateRawSync(Buffer.from(data, "base64url"), { maxOutputLength: 200000 }).toString("utf8")); } catch { throw bad(); }
    if (s?.v !== 2 || s.id !== id) throw bad();
    if (s.dest == null && !Object.hasOwn(ROUTES, s.route)) throw bad();
    if (Date.now() - s.created > TTL_MS) throw error("Η διαδρομή έληξε", 404);
    // No `stops` (older state): the full route as before (custom: up to 10), and the saved plan picks the places.
    // No `sel` (no rotation, or older state): the best `stops` places, as before.
    const stops = s.stops != null ? parseStops(s.stops) : null;
    const sel = stops != null ? parseSelection(s.sel) : null;
    const custom = s.dest != null ? await customRide(s.dest, stops ?? MAX_STOPS, sel) : null;
    const { places, destination } = custom ?? ride(s.route, stops, sel);
    const session = createRideSession({ agent: agentFor(sel), places, destination, state: s, customDestination: custom != null });
    return { session, route: custom ? null : s.route, dest: custom?.dest ?? null, stops, sel, created: s.created, touched: Date.now() };
  };

  const sweep = () => {
    const now = Date.now();
    for (const [id, r] of rides) if (now - r.touched > TTL_MS) rides.delete(id);
  };
  // The ride for a request: the state sent by the client, else this server's memory.
  const rideFor = async (id, state) => {
    if (state != null) {
      const r = await decodeState(id, state);
      if (memory) rides.set(id, r);
      return r;
    }
    const r = memory ? rides.get(id) : null;
    if (!r) throw error(memory ? "Η διαδρομή δεν βρέθηκε ή έληξε" : "Στείλε το state της διαδρομής ({\"state\": \"...\"})", 404);
    r.touched = Date.now();
    return r;
  };
  const publicLine = (line) => {
    if (!line) return null;
    const { id, kind, text, contextType, usedCommentIds, source, stop = null, poiId = null } = line;
    return { id, kind, text, contextType, usedCommentIds, source, stop, poiId };
  };
  const publicPlan = (plan) =>
    plan && { title: plan.title, premise: plan.premise, source: plan.source, stops: plan.stops.map((s) => ({ placeId: s.placeId, name: s.name })) };

  // Returns true when the request was handled; throws Error with .status for client errors.
  async function handle(req, res, { url, send, readBody }) {
    const parts = url.pathname.split("/").filter(Boolean); // api, driver, rides, :id, ...
    if (parts[0] !== "api" || parts[1] !== "driver" || parts[2] !== "rides") return false;
    const [, , , id, action, lineId, audio] = parts;
    const m = req.method;
    const input = m === "POST" ? (await readBody(req)) ?? {} : {};

    if (!id && m === "POST") {
      sweep();
      if (memory && rides.size >= MAX_RIDES) throw error("Πάρα πολλές ενεργές διαδρομές· δοκίμασε ξανά σε λίγο", 503);
      const route = input.route ?? "suihub_to_parliament";
      const stops = parseStops(input.stops);
      const sel = parseSelection(input);
      const custom = input.destination != null ? await customRide(input.destination, stops, sel) : null;
      if (!custom && !Object.hasOwn(ROUTES, route)) throw error("Άγνωστη διαδρομή: " + String(route).slice(0, 40));
      const { places, destination } = custom ?? ride(route, stops, sel);
      // The places are already the chosen stops: the driver talks at all of them (no further pick by the model).
      const session = createRideSession({ agent: agentFor(sel), places, destination, customDestination: custom != null });
      const rideId = randomBytes(9).toString("base64url");
      const r = { session, route: custom ? null : route, dest: custom?.dest ?? null, stops, sel, created: Date.now(), touched: Date.now() };
      const line = await session.start();
      if (memory) rides.set(rideId, r);
      send(res, 201, { rideId, plan: publicPlan(session.plan), line: publicLine(line), done: session.done, state: encodeState(rideId, r) });
      return true;
    }
    if (!id) throw error("Δεν βρέθηκε", 404);

    if (!action && m === "GET") {
      const s = (await rideFor(id)).session;
      send(res, 200, { rideId: id, plan: publicPlan(s.plan), position: s.position, done: s.done, history: s.history });
      return true;
    }
    if (action === "next" && m === "POST") {
      const r = await rideFor(id, input.state);
      const line = await r.session.next();
      send(res, 200, { line: publicLine(line), done: r.session.done, state: encodeState(id, r) });
      return true;
    }
    if (action === "ask" && m === "POST") {
      const text = typeof input.text === "string" ? input.text.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 180) : "";
      if (!text) throw error("Γράψε ένα μήνυμα για τον οδηγό ({\"text\": \"...\"})");
      const r = await rideFor(id, input.state);
      const line = await r.session.ask(text);
      send(res, 200, { line: publicLine(line), done: r.session.done, state: encodeState(id, r) });
      return true;
    }
    if (action === "lines" && lineId && audio === "audio" && (m === "GET" || m === "POST")) {
      // Only lines the driver actually said in this ride can be spoken (no open TTS proxy).
      const r = await rideFor(id, input.state);
      const line = r.session.history.find((h) => h.speaker === "driver" && h.id === lineId);
      if (!line) throw error("Η ατάκα δεν βρέθηκε", 404);
      const clip = speech ? await speech({ role: "driver", text: line.text }) : null;
      if (!clip) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return true;
      }
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
      res.end(clip);
      return true;
    }
    throw error("Δεν βρέθηκε", 404);
  }

  return { handle, rides };
}
