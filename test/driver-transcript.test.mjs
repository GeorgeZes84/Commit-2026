// The ride's memory is its whole transcript: every call after the intro sees every line of the ride, in full,
// in process and across the signed serverless state, and older states still load.
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { createDriverAgent, validateOutput } from "../src/driver/agent.mjs";
import { createRideSession, MAX_MEMORY_STATE_CHARS } from "../src/driver/session.mjs";
import { createDriverApi } from "../src/driver/http.mjs";
import { loadRide } from "../src/driver/places.mjs";
import { isRisky } from "../src/driver/comments.mjs";
import { fallbackText } from "../src/driver/fallback.mjs";
import { SYSTEM_PROMPT, PERSONA_GR, MAX_LINE_CHARS, MAX_STOP_CHARS, buildUserMessage } from "../src/driver/persona.mjs";

const { places: routePlaces } = loadRide(fileURLToPath(new URL("../data/routes/suihub_to_parliament.json", import.meta.url)));
const payloadOf = (user) => JSON.parse(user.slice(user.indexOf("\n") + 1));
const INTRO_SENTENCE = "Ο γείτονάς μου έχει τρία πατίνια και κανένα φρένο.";
const INTRO = "Καλώς τον, μεγάλε! " + INTRO_SENTENCE + " Τι έκανες στο SuiHub;";
const JOB = "Είμαι νοσηλεύτρια και βγαίνω από νυχτερινή βάρδια, πολύ κουρασμένη.";
const INSULT = "είσαι κλέφτης, με πας γύρω γύρω";

// Fake model: a plan (fallback: every stop), then a distinct Greek line per call; records every payload.
function scriptedLLM(calls) {
  let n = 0;
  return async (messages) => {
    if (messages[0].content.includes("PLAN MODE")) return "{}";
    const p = payloadOf(messages[1].content);
    calls.push(p);
    n++;
    const text = p.kind === "intro" ? INTRO : `Γραμμή νούμερο ${n} για το ${p.kind}, άσ' τα να πάνε.`;
    return JSON.stringify({ text, contextType: "fictional", usedCommentIds: [] });
  };
}
const said = (p, text) => p.conversationSoFar.some((l) => l.endsWith(": " + text));

// One call through a fresh serverless API instance (no memory), like a new Vercel invocation.
const SECRET = Buffer.from("test-secret");
async function call(agent, path, body) {
  const api = createDriverApi({ agent, memory: false, secret: SECRET });
  let out;
  const send = (_r, status, data) => { out = { status, body: data }; };
  try { await api.handle({ method: "POST" }, { writeHead: (status) => { out = { status, body: null }; }, end() {} }, { url: new URL(path, "http://x"), send, readBody: async () => body ?? {} }); }
  catch (e) { out = { status: e.status ?? 500, body: { error: e.message } }; }
  return out;
}
const stateOf = (token) => JSON.parse(inflateRawSync(Buffer.from(token.split(".")[0], "base64url")).toString("utf8"));
const BASE = "/api/driver/rides";

function checkTenStopRide(calls) {
  const lines = calls.filter((p) => p.kind !== "intro");
  assert.deepEqual(calls[0].conversationSoFar, []); // the intro has no history
  const afterJob = calls.findIndex((p) => p.passengerQuestion === JOB);
  const afterInsult = calls.findIndex((p) => p.passengerQuestion === INSULT);
  assert.ok(afterJob > 0 && afterInsult > afterJob);
  for (const p of calls.slice(afterJob)) assert.ok(said(p, JOB), p.kind + ": the passenger's job, word for word");
  for (const p of lines) assert.ok(p.conversationSoFar.some((l) => l.includes(INTRO_SENTENCE)), p.kind + ": the driver's own intro sentence");
  for (const p of calls.slice(afterInsult)) assert.ok(said(p, INSULT), p.kind + ": the risky passenger line is not filtered out");
  const lastStop = calls.filter((p) => p.kind === "poi").at(-1), arrival = calls.at(-1);
  assert.equal(lastStop.story.stop.split(":")[0], "10/10");
  assert.equal(arrival.kind, "arrival");
  for (const p of [lastStop, arrival]) {
    assert.ok(p.conversationSoFar.includes("[intro] Οδηγός: " + INTRO), "intro line in full, tagged");
    assert.ok(p.conversationSoFar.includes("[intro] Επιβάτης: " + JOB), "passenger line after the intro, tagged");
  }
  // Every line of the ride, in order: intro, 10 stops, 2 questions with 2 answers; tagged with where it was said.
  const t = arrival.conversationSoFar;
  assert.equal(t.length, 1 + 10 + 4);
  assert.match(t[2], /^\[intro, answer\] Οδηγός: /);
  assert.match(t[3], new RegExp("^\\[stop 1/10: " + routePlaces[0].name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\] Οδηγός: "));
  assert.match(t[5], /^\[stop 2\/10: .*\] Επιβάτης: είσαι κλέφτης/);
  assert.match(t[6], /^\[stop 2\/10: .*, answer\] Οδηγός: /);
  assert.match(t.at(-1), /^\[stop 10\/10: .*\] Οδηγός: /);
}

test("a 10-stop ride: every later call gets the whole transcript, including a risky passenger line", async () => {
  const calls = [];
  const ride = createRideSession({ agent: createDriverAgent({ complete: scriptedLLM(calls) }), places: routePlaces, destination: "Σύνταγμα" });
  await ride.start();
  await ride.ask(JOB);
  await ride.next();
  await ride.next();
  await ride.ask(INSULT);
  for (let l = await ride.next(); l; l = await ride.next());
  assert.ok(ride.done);
  checkTenStopRide(calls);
  assert.deepEqual(ride.transcript, [...calls.at(-1).conversationSoFar, ride.transcript.at(-1)]);
  assert.match(ride.transcript.at(-1), /^\[arrival\] Οδηγός: .*Καλό βράδυ, φτάσατε!$/);
});

test("the same holds when every call is rebuilt from the signed state by a fresh API instance", async () => {
  const calls = [];
  const agent = createDriverAgent({ complete: scriptedLLM(calls) });
  let r = await call(agent, BASE, { stops: 10 });
  assert.equal(r.status, 201);
  const { rideId } = r.body;
  const step = async (action, extra = {}) => {
    r = await call(agent, `${BASE}/${rideId}/${action}`, { ...extra, state: r.body.state });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  await step("ask", { text: JOB });
  await step("next");
  await step("next");
  await step("ask", { text: INSULT });
  while (!r.body.done) await step("next");
  checkTenStopRide(calls);
  // The state holds the transcript once, in full, with no other copy of the text.
  const s = stateOf(r.body.state);
  assert.equal(s.history.length, 1 + 10 + 4 + 1);
  assert.ok(s.history.some((h) => h.speaker === "passenger" && h.text === INSULT && h.step === 2));
  for (const key of ["passengerLog", "said", "notes", "mood", "grudge"]) assert.equal(key in s, false, key);
  const json = JSON.stringify(s);
  assert.equal(json.split(JOB).length, 2, "the passenger line is stored exactly once");
});

// mulberry32: integer maths, so the sequence does not collapse into a short cycle
function random(seed) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// The longest rotation selection: the largest seed and 30 random 64-character ids from the allowed alphabet
// (src/stops.mjs), which deflate cannot shrink much either.
function worstSelection(seed) {
  const rand = random(seed), chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_:.-";
  const avoid = Array.from({ length: 30 }, () => Array.from({ length: 64 }, () => chars[Math.floor(rand() * chars.length)]).join(""));
  return { seed: 4294967295, avoid };
}
// Seeded text that deflate cannot shrink much: Greek letters, accented and capital ones too, and spaces.
function noise(seed) {
  const letters = "αβγδεζηθικλμνξοπρστυφχψωάέήίόύώϊϋΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ";
  const rand = random(seed);
  return (n) => {
    for (;;) {
      let s = "";
      while (s.length < n - 1) s += rand() < 0.15 && !s.endsWith(" ") ? " " : letters[Math.floor(rand() * letters.length)];
      s = s.trim().slice(0, n - 1) + ".";
      if (!isRisky(s) && s.length === n) return s;
    }
  };
}
function maxLLM(greek) {
  return async (messages) => {
    if (messages[0].content.includes("PLAN MODE")) return "{}";
    const kind = payloadOf(messages[1].content).kind;
    // Arrival: the longest line plus the goodbye the agent appends.
    return JSON.stringify({ text: greek(kind === "poi" ? MAX_STOP_CHARS : MAX_LINE_CHARS), contextType: "fictional", usedCommentIds: [] });
  };
}

test("worst-case 10-stop ride keeps the state well under MAX_STATE_CHARS, and loses nothing", async () => {
  const greek = noise(7);
  const agent = createDriverAgent({ complete: maxLLM(greek) });
  const sel = worstSelection(5);
  let r = await call(agent, BASE, { stops: 10, ...sel });
  assert.equal(r.status, 201);
  assert.deepEqual(stateOf(r.body.state).sel, sel, "the whole selection travels in the state");
  const { rideId } = r.body;
  let max = r.body.state.length;
  const spoken = [r.body.line.text], asked = [];
  while (!r.body.done) {
    if (r.body.line.kind !== "arrival") {
      const text = greek(180);
      asked.push(text);
      r = await call(agent, `${BASE}/${rideId}/ask`, { text, state: r.body.state });
      assert.equal(r.status, 200);
      spoken.push(r.body.line.text);
      max = Math.max(max, r.body.state.length);
    }
    r = await call(agent, `${BASE}/${rideId}/next`, { state: r.body.state });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    spoken.push(r.body.line.text);
    max = Math.max(max, r.body.state.length);
  }
  assert.equal(asked.length, 11); // after the intro and after every one of the 10 stops
  assert.equal(spoken.filter((t) => t.length >= MAX_STOP_CHARS).length, 10);
  assert.equal(spoken.filter((t) => t.length >= MAX_LINE_CHARS).length, 10 + 11 + 2);
  console.log(`worst-case 10-stop state: ${max} characters (limit 30000)`);
  assert.ok(max < 22000, "clear margin under 30000: " + max);
  // Nothing was shortened: the last state holds every line exactly as spoken.
  const s = stateOf(r.body.state);
  assert.deepEqual(s.history.filter((h) => h.speaker === "driver").map((h) => h.text), spoken);
  assert.deepEqual(s.history.filter((h) => h.speaker === "passenger").map((h) => h.text), asked);
});

// A ride far past the worst case: 10 stops with 2 passenger lines each, then 6 more, then (more: true) 60 more.
async function overflowRide(more) {
  const greek = noise(11);
  const ride = createRideSession({ agent: createDriverAgent({ complete: maxLLM(greek) }), places: routePlaces, destination: "Σύνταγμα" });
  await ride.start();
  const asked = [];
  const askMany = async (k) => { for (let i = 0; i < k; i++) { const t = greek(180); asked.push(t); await ride.ask(t); } };
  for (let n = 0; n < 10; n++) { await ride.next(); await askMany(2); }
  await askMany(6);
  if (more) await askMany(60);
  return { ride, asked };
}
const withoutIds = (history) => history.map(({ id, ...h }) => h); // line ids depend on the clock

test("safety valve: a ride far past the worst case still fits, shortening old driver stop lines first", async () => {
  let { ride, asked } = await overflowRide(false);
  const size = () => {
    // As http.mjs encodes it, with the longest rotation selection.
    const json = JSON.stringify({ v: 2, id: "x".repeat(12), route: "suihub_to_parliament", stops: 10, sel: worstSelection(5), created: Date.now(), ...ride.snapshot() });
    return deflateRawSync(Buffer.from(json, "utf8")).toString("base64url").length + 44;
  };
  // Moderate overflow: the oldest stop lines are cut to their start; every passenger line stays whole.
  let h = ride.history;
  assert.ok(size() < 30000, "state " + size());
  assert.deepEqual(h.filter((e) => e.speaker === "passenger").map((e) => e.text), asked);
  const stopLines = h.filter((e) => e.kind === "poi");
  assert.ok(stopLines[0].text.endsWith("…") && stopLines[0].text.length <= 160, "oldest stop line shortened");
  assert.equal(stopLines.at(-1).text.length, MAX_STOP_CHARS, "newest stop line whole");
  assert.ok(h.filter((e) => e.kind === "answer").every((e) => !e.text.endsWith("…")), "answers untouched while stop lines suffice");
  // Deterministic: the same ride shortens exactly the same lines.
  assert.deepEqual(withoutIds((await overflowRide(false)).ride.history), withoutIds(h));
  // Far past it (60 more questions): still under the limit, the newest lines whole, deterministic.
  ({ ride, asked } = await overflowRide(true));
  h = ride.history;
  assert.deepEqual(withoutIds((await overflowRide(true)).ride.history), withoutIds(h));
  assert.ok(size() < 30000, "state " + size());
  assert.equal(h.at(-2).text, asked.at(-1));
  assert.equal(h.at(-1).text.length, MAX_LINE_CHARS);
  assert.ok(h.filter((e) => e.speaker === "driver").slice(0, -2).every((e) => e.text.length <= 160));
  // The audio endpoint can still find the newest line by id.
  assert.ok(h.at(-1).id);
});

// A state as the code before the transcript wrote it: the last 12 history entries without a step, the lossy
// passengerLog and said, lastBeatAsked, and sel/stops from the rotation.
function oldState(places) {
  const plan = { title: "Τίτλος", premise: "Η πόλη έχει γίνει χάλια, σου λέω εγώ.", finale: "Έφτασες.", source: "llm",
    stops: places.slice(0, 4).map((p) => ({ placeId: String(p.place_id ?? p.id), name: p.name, commentId: null, angle: "Εδώ γίνεται χαμός." })) };
  const d = (text, kind, id) => ({ speaker: "driver", text, kind, id });
  const q = (text) => ({ speaker: "passenger", text, kind: "question" });
  const history = [
    // older lines (intro, the first question and stop 1) had already left the 12-entry window
    q("Πόσο θα κάνει η κούρσα;"), d("Δεκαπέντε ευρώ, άμα δεν έχει κίνηση. Άμα έχει, άλλη κουβέντα.", "answer", "line-a3"),
    d("Βλέπεις το δεύτερο μαγαζί; Κάποιος μου είπε ότι περίμενε μία ώρα για έναν καφέ.", "poi", "line-p2"),
    q("Εμένα μου άρεσε πολύ εκεί."), d("Σοβαρά; Εσύ θα τα έβρισκες καλά και με τον κουνιάδο μου.", "answer", "line-a4"),
    q("Χαχα, ίσως."), d("Ίσως, λέει! Τέλος πάντων.", "answer", "line-a5"),
    d("Κοίτα το τρίτο μαγαζί. Ένας φοιτητής μου είπε ότι του έφεραν λάθος παραγγελία τρεις φορές. Εσύ τι λες;", "poi", "line-p3"),
    q("Δεν ξέρω, εσύ;"), d("Εγώ λέω ότι φταίει ο μάγειρας. Πάντα ο μάγειρας.", "answer", "line-a6"),
    q("Συμφωνώ."), d("Μπράβο, έτσι σε θέλω, αρχηγέ.", "answer", "line-a7")
  ];
  return {
    step: 3, plan, interrupted: true, history,
    passengerLog: [
      { passenger: "Είμαι νοσηλεύτρια από τη Λάρισα", driver: "Νοσηλεύτρια; Μπράβο σου. Η αδερφή μου ήταν κι αυτή στον Ευαγγελισμό. Τριάντα χρόνια βάρδιες, και ποτέ ένα ευχαριστώ από κανέναν, σου λέω εγώ.".slice(0, 120) },
      { passenger: "Πόσο θα κάνει η κούρσα;", driver: "Δεκαπέντε ευρώ, άμα δεν έχει κίνηση." },
      { passenger: "Εμένα μου άρεσε πολύ εκεί." }, { passenger: "Χαχα, ίσως." }, { passenger: "Δεν ξέρω, εσύ;" }, { passenger: "Συμφωνώ." }
    ],
    said: ["Βλέπεις το πρώτο μαγαζί; Κάποιος μου είπε ότι το σουβλάκι ήταν μικρό σαν παιδικό. Δεν".slice(0, 80), "Βλέπεις το δεύτερο", null],
    lastBeatAsked: true
  };
}

test("a state from before the transcript loads, keeps what it remembered, and the ride continues", async () => {
  const places = routePlaces.slice(0, 4);
  const calls = [];
  const ride = createRideSession({ agent: createDriverAgent({ complete: scriptedLLM(calls) }), places, destination: "Σύνταγμα", state: oldState(places) });
  assert.equal(ride.position.step, 3);
  const t = ride.transcript;
  // The lines the old window had lost come first, from said and passengerLog, marked when they were cut.
  assert.match(t[0], /^\[stop 1\/4: .*\] Οδηγός: Βλέπεις το πρώτο μαγαζί.*…$/);
  assert.equal(t[1], "[earlier] Επιβάτης: Είμαι νοσηλεύτρια από τη Λάρισα");
  assert.match(t[2], /^\[earlier, answer\] Οδηγός: Νοσηλεύτρια; .*…$/);
  // The 12 kept lines, each placed by counting the story beats back from step 3.
  assert.equal(t.length, 3 + 12);
  assert.match(t[3], /^\[stop 1\/4: .*\] Επιβάτης: Πόσο θα κάνει/);
  assert.match(t[5], /^\[stop 2\/4: .*\] Οδηγός: Βλέπεις το δεύτερο/);
  assert.match(t[10], /^\[stop 3\/4: .*\] Οδηγός: Κοίτα το τρίτο/);
  assert.match(t.at(-1), /^\[stop 3\/4: .*, answer\] Οδηγός: Μπράβο/);
  // The ride continues: stop 4 resumes after the interruption, knows the whole conversation, does not ask twice.
  const line = await ride.next();
  assert.equal(line.stop.number, 4);
  assert.equal(calls[0].story.resumeAfterInterruption, true);
  assert.deepEqual(calls[0].conversationSoFar, t);
  assert.match(calls[0].task, /Do not end with a question this time/);
  await ride.ask(INSULT);
  assert.equal((await ride.next()).kind, "arrival");
  assert.ok(said(calls.at(-1), "Είμαι νοσηλεύτρια από τη Λάρισα"));
  assert.ok(said(calls.at(-1), INSULT));
  // The next state is in the new shape only.
  const s = ride.snapshot();
  assert.deepEqual(Object.keys(s).sort(), ["history", "interrupted", "lastBeatAsked", "plan", "step"]);
  assert.ok(s.history.every((h) => "step" in h));
});

test("an old state: a passenger line lost from the window is kept even when the same text is still in it", () => {
  const places = routePlaces.slice(0, 4);
  const old = oldState(places);
  // «Συμφωνώ.» was said early (lost from the window) and again at the end (kept); «Χαχα, ίσως.» only once (kept).
  old.passengerLog.unshift({ passenger: "Συμφωνώ.", driver: "Μπράβο σου, αρχηγέ." });
  const t = createRideSession({ agent: createDriverAgent(), places, destination: "Σύνταγμα", state: old }).transcript;
  assert.equal(t[1], "[earlier] Επιβάτης: Συμφωνώ.");
  assert.equal(t[2], "[earlier, answer] Οδηγός: Μπράβο σου, αρχηγέ.");
  assert.equal(t.filter((l) => l.endsWith("Επιβάτης: Συμφωνώ.")).length, 2);
  assert.equal(t.filter((l) => l.endsWith("Επιβάτης: Χαχα, ίσως.")).length, 1);
  assert.equal(t.length, 3 + 2 + 12);
});

test("an old signed state goes through the API (fresh instance per call) and the ride finishes", async () => {
  // The places such a state rebuilds: ask the API for a ride with the same stops and selection.
  const calls = [];
  const agent = createDriverAgent({ complete: scriptedLLM(calls) });
  const created = await call(agent, BASE, { stops: 4, seed: 42 });
  const fresh = stateOf(created.body.state);
  const { rideId } = created.body;
  const ids = fresh.plan.stops.map((s) => s.placeId);
  const places = ids.map((id) => routePlaces.find((p) => String(p.place_id ?? p.id) === id));
  const old = { v: 2, id: rideId, route: "suihub_to_parliament", stops: 4, sel: fresh.sel, created: fresh.created, ...oldState(places) };
  old.plan.stops = old.plan.stops.map((s, i) => ({ ...s, placeId: ids[i] }));
  const data = deflateRawSync(Buffer.from(JSON.stringify(old), "utf8")).toString("base64url");
  const token = data + "." + createHmac("sha256", SECRET).update(data).digest("base64url");
  calls.length = 0;
  let r = await call(agent, `${BASE}/${rideId}/next`, { state: token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.line.stop.number, 4);
  assert.ok(said(calls[0], "Είμαι νοσηλεύτρια από τη Λάρισα"));
  r = await call(agent, `${BASE}/${rideId}/ask`, { text: INSULT, state: r.body.state });
  r = await call(agent, `${BASE}/${rideId}/next`, { state: r.body.state });
  assert.equal(r.body.line.kind, "arrival");
  assert.ok(r.body.done);
  assert.ok(said(calls.at(-1), "Είμαι νοσηλεύτρια από τη Λάρισα") && said(calls.at(-1), INSULT));
  // The audio endpoint still finds an old line by its id.
  const audio = await call(agent, `${BASE}/${rideId}/lines/line-p3/audio`, { state: r.body.state });
  assert.notEqual(audio.status, 404);
});

test("the prompts carry no rule about insults, grudges, moods or apologies, and no damping of callbacks", () => {
  // The SAFETY section ("Never insult protected identities") and the persona's teasing line stay as they are.
  const safety = SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf("\nSAFETY\n"), SYSTEM_PROMPT.indexOf("\nOUTPUT\n"));
  assert.ok(safety.length > 50);
  const tasks = [];
  for (const kind of ["intro", "poi", "answer", "arrival"])
    for (const story of [null, { askPassenger: false }, { askPassenger: true, resumeAfterInterruption: true }])
      for (const customDestination of [false, true]) tasks.push(payloadOf(buildUserMessage({ kind, story, customDestination })).task);
  const text = SYSTEM_PROMPT.replace(safety, "") + "\n" + tasks.join("\n");
  const banned = /insult|rude|offen[cds]|grudge|apolog|\bmoods?\b|sulk|\bresent|frames? of mind|\btemper(?:s|ed)?\b|πρόσβαλ|προσβάλ|προσβολ|θιγ|πειραγμέν|συγγνώμ|συγνώμ|κακία|μούτρ|θυμωμέν|διάθεσ/i;
  assert.equal(text.match(banned), null);
  assert.doesNotMatch(text, /το πολύ μία αναφορά|με μέτρο|you may connect|no need to repeat it back|rideMemory|passengerLog|stopsCovered/);
  assert.match(PERSONA_GR, /conversationSoFar είναι η κουβέντα μέχρι τώρα/);
  assert.doesNotMatch(PERSONA_GR, /μνήμη ελέφαντα|καλό ή κακό/);
  assert.match(PERSONA_GR, /Μπορείς να πειράζεις τον επιβάτη .* χωρίς να γίνεσαι επιθετικός ή προσβλητικός/);
});

test("the model's output format is unchanged: extra fields are ignored", () => {
  assert.ok(SYSTEM_PROMPT.includes('{"text": "<the Greek line>", "contextType": "fictional" | "sourced" | "mixed", "usedCommentIds": ["<id of each comment you referenced>"]}'));
  const r = validateOutput({ text: "Άσ' τα, μεγάλε, εδώ γίνεται χαμός κάθε μέρα.", contextType: "fictional", usedCommentIds: [], remember: { mood: "x" }, notes: "y" }, new Set());
  assert.deepEqual(Object.keys(r.line).sort(), ["contextType", "text", "usedCommentIds"]);
});

test("the room flow (no session) still sends its last few lines as conversationSoFar", async () => {
  let sent;
  const agent = createDriverAgent({ complete: async (m) => { sent = payloadOf(m[1].content); return JSON.stringify({ text: "Άσ' τα, μεγάλε, εδώ γίνεται χαμός κάθε μέρα.", contextType: "fictional", usedCommentIds: [] }); } });
  const recent = ["Οδηγός: Καλώς τον.", "Επιβάτης: Γεια.", "Οδηγός: Πάμε.", "Επιβάτης: Πόσο θα κάνει;"];
  const line = await agent.generate({ kind: "answer", question: "Πόσο θα κάνει;", recent, seed: 3 });
  assert.equal(line.source, "llm");
  assert.deepEqual(sent.conversationSoFar, recent);
  assert.equal("rideMemory" in sent, false);
  assert.deepEqual(payloadOf(buildUserMessage({ kind: "intro" })).conversationSoFar, []);
});

// He talks back: a reply is a full turn when it needs one, and the next line still carries the exchange.
const RESUME = /The passenger just spoke and you answered \(the end of conversationSoFar\): /;

test("the answer task asks for a real reply with wit, a full turn when it needs one, and no longer for a short one", () => {
  const task = payloadOf(buildUserMessage({ kind: "answer", question: INSULT })).task;
  assert.match(task, /Reply as yourself to what they actually said, always with wit, never abusive or vulgar\./);
  assert.match(task, new RegExp(`when what they said deserves more, this turn may use the full ${MAX_LINE_CHARS} characters, not just 220`));
  // A rhetorical question may not end the reply, so the passenger's next turn is not read as an answer to it.
  assert.match(task, /Ask them nothing: a rhetorical question is fine, but never as your last sentence\. Do not start the next stop\./);
  assert.doesNotMatch(task, /SHORT|under 200 characters|1-2 thoughts|Do not ask another question|give as good as you get|change of subject/);
  assert.match(task, /do not start with «Ρε φίλε» or with the same words as your previous reply/); // the variety rule stays
  // The persona: quick to answer, takes things personally, and fights with his tongue only.
  assert.match(PERSONA_GR, /Δεν αφήνεις κουβέντα να πέσει κάτω και θέλεις πάντα να έχεις τον τελευταίο λόγο\./);
  assert.match(PERSONA_GR, /με μια σπόντα παίρνεις φωτιά\. Όπλο σου όμως είναι η γλώσσα σου: απαντάς με χιούμορ και πονηριά, ποτέ με βρισιές ή χυδαιότητες\./);
  assert.doesNotMatch(PERSONA_GR, /τελευταία λέξη|τίποτα να πέσει κάτω/);
  // The canned reply (model down or line rejected) neither assumes a question nor agrees with what was said.
  for (const seed of [0, 1]) assert.doesNotMatch(fallbackText("answer", { seed }), /ερώτησ|ρωτάς|Εμένα τα λες/);
});

test("the line after the passenger spoke opens on that exchange; a line without one does not", async () => {
  const calls = [];
  const ride = createRideSession({ agent: createDriverAgent({ complete: scriptedLLM(calls) }), places: routePlaces, destination: "Σύνταγμα", stops: 2 });
  await ride.start();
  await ride.next(); // stop 1, nobody spoke
  await ride.ask(INSULT);
  await ride.next(); // stop 2, right after the passenger
  await ride.ask("Καλά, εντάξει, πάμε.");
  await ride.next(); // arrival, right after the passenger
  const [stop1, , stop2, , arrival] = calls.slice(1);
  assert.deepEqual([stop1.kind, stop2.kind, arrival.kind], ["poi", "poi", "arrival"]);
  assert.doesNotMatch(stop1.task, RESUME);
  for (const p of [stop2, arrival]) {
    assert.match(p.task, RESUME, p.kind);
    assert.doesNotMatch(p.task, /move on|interrupted you|frame of mind/, p.kind);
    assert.ok(said(p, INSULT), p.kind);
  }
  // At a stop: a few words on the exchange first, then the stop by its name as always.
  assert.match(stop2.task, /: say a few words still on that first, then introduce the stop by its NAME as always\./);
  assert.match(stop2.task, /Use story\.stopAngle only as a hint\. Pick up something from earlier in the ride where it fits\. Always introduce/);
  assert.doesNotMatch(stop2.task, /same conversation still|how it has gone/);
  // At the arrival: the exchange is its one callback, with no extra words before it (the line must still fit).
  const arrivals = [arrival.task, payloadOf(buildUserMessage({ kind: "arrival", customDestination: true, story: { resumeAfterInterruption: true } })).task];
  for (const task of arrivals) {
    assert.match(task, /with one callback to something from earlier in the ride[\s\S]*: make that your one callback\.$/);
    assert.doesNotMatch(task, /a few words|first|open this line|opener|the way it has gone/);
  }
  assert.doesNotMatch(payloadOf(buildUserMessage({ kind: "intro", story: { resumeAfterInterruption: true } })).task, RESUME);
  assert.doesNotMatch(payloadOf(buildUserMessage({ kind: "answer", story: { resumeAfterInterruption: true } })).task, RESUME);
});
