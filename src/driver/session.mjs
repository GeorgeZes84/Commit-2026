// Interactive ride session.
// 1. start(): the driver reads every stop and its reviews, picks the cheesiest comment per stop
//    and plans ONE story along the whole route (agent.planStory), then speaks the pickup intro.
// 2. next(): tells the next part of the story at the next stop, using that stop's chosen comment.
// 3. ask(text): the passenger interrupts; the driver answers knowing the story and where he is,
//    steers back to it, and the next stop picks the thread back up.
// UI-agnostic: used by the terminal chat (scripts/driver-chat.mjs) and the HTTP API (src/driver/http.mjs).

import { isRisky } from "./comments.mjs";

export const MAX_RECENT = 8; // full lines the driver sees as conversationSoFar
const MAX_SAVED = 12; // history entries kept in a snapshot
// Ride memory, kept for the whole ride (and in the snapshot) so the driver can call back to it:
const MAX_REPLY_CHARS = 120; // driver reply kept next to each passenger line
const MAX_LOG_CHARS = 4000; // passengerLog budget: oldest replies go first, then oldest passenger lines are shortened
const MAX_SAID_CHARS = 80; // start of each stop line, so the next stops do not repeat its person/wording
// A line ends with a question: Greek «;» (or ";", "?"), maybe followed by a closing quote or bracket.
export const endsWithQuestion = (text) => /[;\u037E?][»"'”’)]*\s*$/.test(String(text ?? ""));

// stops: how many of the places to stop and talk at (the plan picks the funniest); default all.
export function createRideSession({ agent, places: allPlaces = [], destination = null, state = null, stops = null, customDestination = false }) {
  // Ride steps: intro, one per planned place, arrival. step = index of the last step spoken (-1 = not started).
  let places = allPlaces;
  let steps = [];
  const setPlaces = (list) => {
    places = list;
    steps = [{ kind: "intro" }, ...places.map((place) => ({ kind: "poi", place })), { kind: "arrival" }];
  };
  // The places the plan chose, in route order (all of them if there is no plan yet).
  const planned = (plan) => {
    if (!plan?.stops?.length) return allPlaces;
    const byId = new Map(allPlaces.map((p, i) => [String(p.place_id ?? p.id ?? "place" + (i + 1)), p]));
    const list = plan.stops.map((s) => byId.get(String(s.placeId))).filter(Boolean);
    return list.length === plan.stops.length ? list : allPlaces;
  };
  setPlaces(allPlaces);
  let step = -1;
  let plan = null;
  let interrupted = false; // passenger spoke since the last story beat
  let history = []; // { speaker: "driver" | "passenger", text, kind, id? }
  let passengerLog = []; // { passenger, driver? }: everything the passenger said, with the driver's reply
  let said = []; // said[n - 1]: start of the line spoken at stop n (LLM lines only)
  // Whether the last intro/stop line actually ended with a question. The intro always asks; a stop asks only when
  // the beat before it did not, so never two in a row. Set from the spoken text, so a fallback line or a model
  // that ignored the instruction cannot lock the ride into always or never asking.
  let lastBeatAsked = false;
  // Resume a ride from snapshot() (serverless: the client sends the state back with each call).
  if (state) {
    plan = state.plan ?? null;
    setPlaces(planned(plan));
    step = Math.max(-1, Math.min(steps.length - 1, Number.isInteger(state.step) ? state.step : -1));
    interrupted = Boolean(state.interrupted);
    history = Array.isArray(state.history) ? state.history.slice(-MAX_SAVED) : [];
    passengerLog = Array.isArray(state.passengerLog) ? state.passengerLog.filter((e) => typeof e?.passenger === "string") : [];
    said = Array.isArray(state.said) ? state.said.map((t) => (typeof t === "string" ? t : null)) : [];
    lastBeatAsked = Boolean(state.lastBeatAsked);
  }

  const remember = (speaker, text, kind, id) => {
    history.push(id ? { speaker, text, kind, id } : { speaker, text, kind });
    if (history.length > 60) history.shift();
  };
  const recent = () =>
    history.slice(-MAX_RECENT).map((h) => (h.speaker === "passenger" ? "Επιβάτης: " : "Οδηγός: ") + h.text);
  const logChars = () => passengerLog.reduce((n, e) => n + e.passenger.length + (e.driver?.length ?? 0), 0);
  const logPassenger = (text, line) => {
    if (isRisky(text)) return;
    passengerLog.push(line.source === "llm" ? { passenger: text, driver: line.text.slice(0, MAX_REPLY_CHARS) } : { passenger: text });
    for (let i = 0; logChars() > MAX_LOG_CHARS && i < passengerLog.length; i++) delete passengerLog[i].driver;
    for (let i = 0; logChars() > MAX_LOG_CHARS && i < passengerLog.length; i++) passengerLog[i].passenger = passengerLog[i].passenger.slice(0, 40);
    while (logChars() > MAX_LOG_CHARS) passengerLog.shift();
  };
  const commentsOf = (place) => (place?.picks?.length ? place.picks : place?.comments ?? place?.reviews ?? []);
  const stopNumber = (i) => i; // steps[0] is the intro, so step i is stop i
  const planFor = (i) => plan?.stops?.[stopNumber(i) - 1] ?? null;

  const currentIndex = () => {
    for (let i = step; i >= 0; i--) if (steps[i].kind === "poi") return i;
    return -1;
  };

  // What happened earlier in the ride; null while there is nothing yet (so the intro does not invent history).
  function rideMemory() {
    const stopsCovered = [];
    for (let i = 1; i <= step && i < steps.length; i++) {
      if (steps[i].kind !== "poi") continue;
      const angle = planFor(i)?.angle, start = said[stopNumber(i) - 1];
      stopsCovered.push({ name: steps[i].place.name, ...(angle ? { angle } : {}), ...(start ? { said: start } : {}) });
    }
    if (!passengerLog.length && !stopsCovered.length) return null;
    return { ...(passengerLog.length ? { passengerLog } : {}), ...(stopsCovered.length ? { stopsCovered } : {}) };
  }

  // What the driver knows about his own story at this point of the ride.
  function storyContext(i, extra = {}) {
    const next = steps.slice(i + 1).find((s) => s.kind === "poi");
    return {
      title: plan?.title ?? null,
      premise: plan?.premise ?? null,
      ...(steps[i]?.kind === "poi" ? { stop: `${stopNumber(i)}/${places.length}: ${steps[i].place.name}`, stopAngle: planFor(i)?.angle ?? null } : {}),
      ...(steps[i]?.kind === "arrival" ? { finale: plan?.finale ?? null } : {}),
      nextPlace: next?.place?.name ?? null,
      ...extra
    };
  }

  async function speak(i) {
    const s = steps[i];
    const line = await agent.generate({
      kind: s.kind,
      place: s.place ?? null,
      comments: s.kind === "poi" ? commentsOf(s.place) : [],
      focusCommentId: s.kind === "poi" ? planFor(i)?.commentId ?? null : null,
      destination,
      customDestination,
      story: storyContext(i, {
        ...(interrupted && s.kind !== "intro" ? { resumeAfterInterruption: true } : {}),
        ...(s.kind === "poi" ? { askPassenger: !lastBeatAsked } : {})
      }),
      rideMemory: rideMemory(),
      recent: recent(),
      seed: i
    });
    step = i;
    interrupted = false;
    if (s.kind === "intro" || s.kind === "poi") lastBeatAsked = endsWithQuestion(line.text);
    if (s.kind === "poi" && line.source === "llm") said[stopNumber(i) - 1] = line.text.slice(0, MAX_SAID_CHARS);
    remember("driver", line.text, s.kind, line.id);
    return {
      ...line,
      stop: s.kind === "poi" ? { number: stopNumber(i), of: places.length, name: s.place.name, placeId: line.poiId ?? null, routeProgress: s.place.routeProgress ?? null } : null
    };
  }

  return {
    async start() {
      if (step >= 0 || plan) throw Error("Ride already started");
      plan = await agent.planStory({ places: allPlaces, destination, stops });
      setPlaces(planned(plan));
      return speak(0);
    },

    next() {
      if (step < 0) throw Error("Call start() first");
      if (step >= steps.length - 1) return Promise.resolve(null);
      return speak(step + 1);
    },

    async ask(question) {
      if (step < 0) throw Error("Call start() first");
      const text = String(question ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
      if (!text) return null;
      remember("passenger", text, "question");
      const i = currentIndex();
      const place = i >= 0 ? steps[i].place : null;
      const line = await agent.generate({
        kind: "answer",
        question: text,
        place,
        comments: commentsOf(place),
        destination,
        customDestination,
        story: storyContext(Math.max(step, 0)),
        rideMemory: rideMemory(),
        recent: recent(),
        seed: history.length
      });
      interrupted = true;
      logPassenger(text, line);
      remember("driver", line.text, "answer", line.id);
      return line;
    },

    // Everything needed to continue this ride later with createRideSession({ ..., state }).
    snapshot() {
      return { step, plan, interrupted, history: history.slice(-MAX_SAVED), passengerLog, said, lastBeatAsked };
    },

    get plan() { return plan; },
    get place() { const i = currentIndex(); return i >= 0 ? steps[i].place : null; },
    get position() { return { step, of: steps.length - 1, kind: steps[step]?.kind ?? null }; },
    get done() { return step >= steps.length - 1; },
    get history() { return history.slice(); },
    get rideMemory() { return rideMemory(); }
  };
}
