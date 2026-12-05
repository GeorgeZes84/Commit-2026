// Interactive ride session.
// 1. start(): the driver reads every stop and its reviews, picks the cheesiest comment per stop
//    and plans ONE story along the whole route (agent.planStory), then speaks the pickup intro.
// 2. next(): tells the next part of the story at the next stop, using that stop's chosen comment.
// 3. ask(text): the passenger interrupts; the driver answers knowing the story and where he is,
//    and the next stop starts with a few words on that exchange (the arrival makes it its callback).
// Memory: the ride's transcript (`history`): every line of the driver and the passenger, in order, untruncated, each
// with the step of the ride it was said at. Every call after the intro gets all of it, and snapshot() carries all of it.
// UI-agnostic: used by the terminal chat (scripts/driver-chat.mjs) and the HTTP API (src/driver/http.mjs).

import { deflateRawSync } from "node:zlib";

// Safety valve for the signed state (src/driver/http.mjs rejects tokens over 30000 characters): when the plan and the
// transcript, deflated and in base64, pass this budget, the least valuable text is shortened first. A worst-case
// ten-stop ride stays far below it (see test/driver-transcript.test.mjs), so in practice it never triggers.
export const MAX_MEMORY_STATE_CHARS = 24000;
const KEEP_WHOLE = 4; // the newest transcript lines are never shortened
const BEATS = new Set(["intro", "poi", "arrival"]);
// A line ends with a question: Greek «;» (or ";", "?"), maybe followed by a closing quote or bracket.
export const endsWithQuestion = (text) => /[;\u037E?][»"'”’)]*\s*$/.test(String(text ?? ""));

// The start of `text` within `max` characters, cut after a sentence (or else a word), marked with «…».
function shorten(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("; "));
  const end = sentence >= max / 3 ? sentence + 1 : cut.lastIndexOf(" ") >= max / 3 ? cut.lastIndexOf(" ") : cut.length;
  return cut.slice(0, end).trim() + "…";
}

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
  // The transcript: { speaker: "driver" | "passenger", text, kind, id?, step }. kind: intro | poi | arrival (story
  // beats), question (the passenger), answer (the driver's reply). step: the ride step it was said at (null: unknown,
  // only for lines recovered from an older state).
  let history = [];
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
    const saved = (Array.isArray(state.history) ? state.history : []).filter((h) => typeof h?.text === "string" && (h.speaker === "driver" || h.speaker === "passenger"));
    // States from before the transcript (they have passengerLog and said) kept only their last 12 lines.
    history = Array.isArray(state.passengerLog) || Array.isArray(state.said)
      ? fromOldState(saved, state)
      : saved.map((h) => ({ ...h, step: Number.isInteger(h.step) && h.step >= 0 && h.step <= step ? h.step : null }));
    lastBeatAsked = Boolean(state.lastBeatAsked);
  }

  // An older state: its last lines get their steps by counting the story beats back from `step`, and the lines it
  // had already lost are rebuilt from its lossy memory: the start of each stop line (said) and what the passenger
  // said with the start of the reply (passengerLog). Where those were said is unknown, so they come first.
  function fromOldState(saved, old) {
    let at = step;
    const tail = [];
    for (let k = saved.length - 1; k >= 0; k--) {
      const { speaker, text, kind, id } = saved[k];
      tail.unshift({ speaker, text, kind, ...(id ? { id } : {}), step: at >= 0 ? at : null });
      if (BEATS.has(kind)) at--;
    }
    const cut = (t, max) => (t.length >= max ? t + "…" : t);
    const earlier = [];
    (Array.isArray(old.said) ? old.said : []).forEach((t, n) => {
      if (typeof t === "string" && t && n + 1 <= step && !tail.some((h) => h.kind === "poi" && h.step === n + 1))
        earlier.push({ speaker: "driver", text: cut(t, 80), kind: "poi", step: n + 1 });
    });
    // passengerLog also holds the passenger lines still in the window: the newest entries with a kept line's text are
    // those, older repeats of the same text had been lost from it.
    const kept = new Map();
    for (const h of tail) if (h.speaker === "passenger") kept.set(h.text, (kept.get(h.text) ?? 0) + 1);
    const log = (Array.isArray(old.passengerLog) ? old.passengerLog : []).filter((e) => typeof e?.passenger === "string");
    const lost = log.filter((e, k) => log.slice(k).filter((x) => x.passenger === e.passenger).length > (kept.get(e.passenger) ?? 0));
    for (const e of lost) {
      earlier.push({ speaker: "passenger", text: e.passenger, kind: "question", step: null });
      if (typeof e.driver === "string" && e.driver) earlier.push({ speaker: "driver", text: cut(e.driver, 120), kind: "answer", step: null });
    }
    return [...earlier, ...tail];
  }

  // Keeps the plan and the transcript within MAX_MEMORY_STATE_CHARS once deflated (as http.mjs encodes the state).
  // Least valuable first: the oldest stop lines, then the driver's other old lines, then the passenger's, each cut to
  // its start; only then the oldest lines go. The newest KEEP_WHOLE lines are never touched.
  const memorySize = () => Math.ceil((deflateRawSync(Buffer.from(JSON.stringify({ plan, history }), "utf8")).length * 4) / 3);
  function fit() {
    if (memorySize() <= MAX_MEMORY_STATE_CHARS) return;
    const rounds = [
      [(h) => h.kind === "poi", 160],
      [(h) => h.speaker === "driver", 160],
      [(h) => h.speaker === "driver", 60],
      [(h) => h.speaker === "passenger", 60]
    ];
    for (const [which, max] of rounds) {
      for (let k = 0; k < history.length - KEEP_WHOLE; k++) {
        const h = history[k];
        if (!which(h) || h.text.length <= max) continue;
        h.text = shorten(h.text, max);
        if (memorySize() <= MAX_MEMORY_STATE_CHARS) return;
      }
    }
    while (history.length > KEEP_WHOLE && memorySize() > MAX_MEMORY_STATE_CHARS) history.shift();
  }

  const remember = (speaker, text, kind, id) => {
    history.push({ speaker, text, kind, ...(id ? { id } : {}), step });
    fit();
  };
  // Where in the ride a line was said, as the driver sees it: "[stop 2/4: Draxmi] Επιβάτης: ...".
  const where = (at) => {
    const s = Number.isInteger(at) ? steps[at] : null;
    if (!s) return "earlier";
    return s.kind === "poi" ? `stop ${at}/${places.length}: ${s.place.name}` : s.kind;
  };
  const transcript = () =>
    history.map((h) => `[${where(h.step)}${h.kind === "answer" ? ", answer" : ""}] ${h.speaker === "passenger" ? "Επιβάτης" : "Οδηγός"}: ${h.text}`);
  const commentsOf = (place) => (place?.picks?.length ? place.picks : place?.comments ?? place?.reviews ?? []);
  const stopNumber = (i) => i; // steps[0] is the intro, so step i is stop i
  const planFor = (i) => plan?.stops?.[stopNumber(i) - 1] ?? null;

  const currentIndex = () => {
    for (let i = step; i >= 0; i--) if (steps[i].kind === "poi") return i;
    return -1;
  };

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
      transcript: transcript(),
      seed: i
    });
    step = i;
    interrupted = false;
    if (s.kind === "intro" || s.kind === "poi") lastBeatAsked = endsWithQuestion(line.text);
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
        transcript: transcript(),
        seed: history.length
      });
      interrupted = true;
      remember("driver", line.text, "answer", line.id);
      return line;
    },

    // Everything needed to continue this ride later with createRideSession({ ..., state }).
    snapshot() {
      return { step, plan, interrupted, history: history.map((h) => ({ ...h })), lastBeatAsked };
    },

    get plan() { return plan; },
    get place() { const i = currentIndex(); return i >= 0 ? steps[i].place : null; },
    get position() { return { step, of: steps.length - 1, kind: steps[step]?.kind ?? null }; },
    get done() { return step >= steps.length - 1; },
    get history() { return history.map((h) => ({ ...h })); },
    // The transcript as the driver sees it (conversationSoFar), one tagged line per entry.
    get transcript() { return transcript(); }
  };
}
