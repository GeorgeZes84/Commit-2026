// HTTP API for the interactive driver (text only). The voice/TTS workstream calls these
// endpoints and speaks `line.text`; see docs/DRIVER_API.md for the contract and examples.
//
//   POST /api/driver/rides                    {route?}  → 201 {rideId, plan, line}   (plans the story + intro)
//   POST /api/driver/rides/:id/next                     → 200 {line, done}         (next part of the story)
//   POST /api/driver/rides/:id/ask            {text}    → 200 {line, done}         (passenger interrupts)
//   GET  /api/driver/rides/:id                          → 200 {rideId, plan, position, done, history}
//   GET  /api/driver/rides/:id/lines/:lineId/audio      → audio/mpeg (ElevenLabs) or 204 if TTS unavailable
//
// Rides live in this server process's memory (max 50, expire after 2 hours). Not for serverless.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRideSession } from "./session.mjs";
import { loadRide } from "./places.mjs";

const ROUTES = {
  suihub_to_parliament: fileURLToPath(new URL("../../data/routes/suihub_to_parliament.json", import.meta.url))
};
const MAX_RIDES = 50;
const TTL_MS = 2 * 60 * 60 * 1000;

export function createDriverApi({ agent, speech = null }) {
  const rides = new Map(); // id → { session, lines: Map(lineId → line), touched }
  const error = (message, status = 400) => Object.assign(Error(message), { status });

  const sweep = () => {
    const now = Date.now();
    for (const [id, r] of rides) if (now - r.touched > TTL_MS) rides.delete(id);
  };
  const rideFor = (id) => {
    const r = rides.get(id);
    if (!r) throw error("Η διαδρομή δεν βρέθηκε ή έληξε", 404);
    r.touched = Date.now();
    return r;
  };
  const publicLine = (r, line) => {
    if (!line) return null;
    r.lines.set(line.id, line);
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

    if (!id && m === "POST") {
      sweep();
      if (rides.size >= MAX_RIDES) throw error("Πάρα πολλές ενεργές διαδρομές· δοκίμασε ξανά σε λίγο", 503);
      const input = await readBody(req);
      const routeName = input.route ?? "suihub_to_parliament";
      if (!ROUTES[routeName]) throw error("Άγνωστη διαδρομή: " + String(routeName).slice(0, 40));
      const { places, destination } = loadRide(ROUTES[routeName]);
      const session = createRideSession({ agent, places, destination });
      const rideId = randomBytes(9).toString("base64url");
      const r = { session, lines: new Map(), touched: Date.now() };
      rides.set(rideId, r);
      const line = await session.start();
      send(res, 201, { rideId, plan: publicPlan(session.plan), line: publicLine(r, line), done: session.done });
      return true;
    }
    if (!id) throw error("Δεν βρέθηκε", 404);
    const r = rideFor(id);

    if (!action && m === "GET") {
      const s = r.session;
      send(res, 200, { rideId: id, plan: publicPlan(s.plan), position: s.position, done: s.done, history: s.history });
      return true;
    }
    if (action === "next" && m === "POST") {
      const line = await r.session.next();
      send(res, 200, { line: publicLine(r, line), done: r.session.done });
      return true;
    }
    if (action === "ask" && m === "POST") {
      const input = await readBody(req);
      const text = typeof input.text === "string" ? input.text.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 180) : "";
      if (!text) throw error("Γράψε ένα μήνυμα για τον οδηγό ({\"text\": \"...\"})");
      const line = await r.session.ask(text);
      send(res, 200, { line: publicLine(r, line), done: r.session.done });
      return true;
    }
    if (action === "lines" && lineId && audio === "audio" && m === "GET") {
      const line = r.lines.get(lineId);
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
