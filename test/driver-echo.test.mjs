// The driver may repeat a risky word the passenger used in this same ride («Κλέφτης εγώ;»), so his memory of an
// insult is not muted by the safety filter. Only the passenger's own stems are exempt, only for calls that get that
// passenger text; every other stem, reviews and his own earlier lines still count as before.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createDriverAgent, validateOutput, passengerText } from "../src/driver/agent.mjs";
import { createRideSession } from "../src/driver/session.mjs";
import { createDriverApi } from "../src/driver/http.mjs";
import { loadRide } from "../src/driver/places.mjs";
import { isRisky } from "../src/driver/comments.mjs";

const { places: routePlaces } = loadRide(fileURLToPath(new URL("../data/routes/suihub_to_parliament.json", import.meta.url)));
const payloadOf = (user) => JSON.parse(user.slice(user.indexOf("\n") + 1));
const INSULT = "είσαι κλέφτης, με πας γύρω γύρω";
const REPLY = "Κλέφτης εγώ; Τριάντα χρόνια στην πιάτσα, αρχηγέ!";
const STOP = "Βλέπεις αυτό εδώ; Ακόμα με λες κλέφτη, μεγάλε. Εγώ κόβω από μέσα για το καλό σου.";
const ARRIVAL = "Φτάσαμε, και ο κλέφτης σε έφερε πρώτος. Πέντε αστεράκια, μην το ξεχάσεις! Καλό βράδυ, φτάσατε!";
const POLICE = "Κλέφτης εγώ; Να φωνάξουμε την αστυνομία να μας πει, αρχηγέ!";
const ok = (text) => JSON.stringify({ text, contextType: "fictional", usedCommentIds: [] });

// Fake model: the plan falls back; the answer, stops and arrival are the given lines; records every payload.
function echoLLM(calls, lines = {}) {
  return async (messages) => {
    if (messages[0].content.includes("PLAN MODE")) return "{}";
    const p = payloadOf(messages[1].content);
    calls.push(p);
    const text = { intro: "Καλώς τον, μεγάλε! Η κίνηση σήμερα είναι χάλια. Τι έκανες στο SuiHub;", poi: STOP, answer: REPLY, arrival: ARRIVAL, ...lines }[p.kind];
    return ok(text);
  };
}

const SECRET = Buffer.from("test-secret");
async function call(agent, path, body) {
  const api = createDriverApi({ agent, memory: false, secret: SECRET });
  let out;
  const send = (_r, status, data) => { out = { status, body: data }; };
  try { await api.handle({ method: "POST" }, { writeHead: (status) => { out = { status, body: null }; }, end() {} }, { url: new URL(path, "http://x"), send, readBody: async () => body ?? {} }); }
  catch (e) { out = { status: e.status ?? 500, body: { error: e.message } }; }
  return out;
}
const BASE = "/api/driver/rides";

test("isRisky with one argument gives the same results as before", () => {
  const cases = [
    ["Ο κλέφτης", true], ["ΚΛΈΦΤΗΣ", true], ["ΚΛΕΦΤΗΣ", false], ["κλεφτης", false], ["Είσαι απατεώνας", false],
    ["Η απάτη", true], ["Πάμε στην αστυνομία", true], ["He is a THIEF", true], ["what a scam!", true], ["rat", true],
    ["Rats everywhere", true], ["pirate ship", false], ["ο ταξιτζής με βία", true], ["βιάζομαι", false],
    ["Ωραίος καφές, αργό σέρβις", false], ["τα ποντίκια", true], ["drugstore", true], ["Καλό βράδυ, φτάσατε!", false],
    ["", false], [null, false], [undefined, false], [42, false]
  ];
  for (const [text, risky] of cases) {
    assert.equal(isRisky(text), risky, String(text));
    assert.equal(isRisky(text, ""), risky, String(text)); // no passenger text: the same
  }
});

test("isRisky with the passenger's text: only the stems the passenger used are exempt", () => {
  assert.equal(isRisky("Κλέφτης εγώ;", INSULT), false);
  assert.equal(isRisky("Κλέφτης εγώ; Πάμε στην αστυνομία.", INSULT), true, "a stem the passenger did not use");
  assert.equal(isRisky("Κλέφτης εγώ;", "Πόσο θα κάνει η κούρσα;"), true);
  // Capitals or no accents typed by the passenger still exempt κλέφτ-.
  for (const said of ["ΕΙΣΑΙ ΚΛΕΦΤΗΣ", "εισαι κλεφτης", "Είσαι ΚΛΈΦΤΗΣ"]) assert.equal(isRisky("Με είπες κλέφτη!", said), false, said);
  // «απατεώνας» exempts απάτ- (matched without accents), so «απάτη» may follow.
  assert.equal(isRisky("Απάτη είναι το ενοίκιο σου, όχι η κούρσα.", "είσαι απατεώνας"), false);
  // A three-letter stem is matched only as written: «βιάζομαι» does not exempt «βία».
  assert.equal(isRisky("Με βία δεν πάει τίποτα.", "βιάζομαι πολύ"), true);
  assert.equal(isRisky("Με βία δεν πάει τίποτα.", "με βία με έβαλες μέσα"), false);
  // English stems keep isRisky's space padding: "rat" at the end of the passenger's line exempts "rat ".
  assert.equal(isRisky("Μου λες rat εμένα;", "you are a rat"), false);
});

test("passengerText: the question and passenger lines only, never driver lines or tags", () => {
  const transcript = [
    "[intro] Οδηγός: κλέφτες όλοι εκεί έξω",
    "[stop 2/10: Police Bar] Επιβάτης: γεια σου",
    "[stop 2/10: Police Bar, answer] Οδηγός: Επιβάτης: απάτη",
    "[stop 3/10: X] Οδηγός: εδώ ] Επιβάτης: κλοπή",
    "[earlier] Επιβάτης: είσαι κλέφτης"
  ];
  assert.equal(passengerText("πόσο πάει;", transcript), "πόσο πάει; \n γεια σου \n είσαι κλέφτης");
  assert.equal(passengerText(null, ["Οδηγός: απάτη", "Επιβάτης: είσαι απατεώνας", { text: "Επιβάτης: x" }]), "είσαι απατεώνας");
  assert.equal(passengerText(null, []), "");
});

test("after «είσαι κλέφτης» the reply, a later stop and the arrival may say κλέφτη (source llm)", async () => {
  const calls = [];
  const places = routePlaces.slice(0, 3);
  const ride = createRideSession({ agent: createDriverAgent({ complete: echoLLM(calls) }), places, destination: "Σύνταγμα" });
  await ride.start();
  await ride.next();
  const answer = await ride.ask(INSULT);
  assert.equal(answer.source, "llm");
  assert.equal(answer.text, REPLY);
  for (let l = await ride.next(); l; l = await ride.next()) {
    assert.equal(l.source, "llm", l.kind + " " + (l.reason ?? ""));
    assert.match(l.text, /κλέφτ/);
  }
  assert.ok(ride.done);
});

test("the same after every call is rebuilt from the signed state (createDriverApi, memory:false)", async () => {
  const agent = createDriverAgent({ complete: echoLLM([]) });
  let r = await call(agent, BASE, { stops: 3 });
  assert.equal(r.status, 201);
  const { rideId } = r.body;
  r = await call(agent, `${BASE}/${rideId}/next`, { state: r.body.state });
  r = await call(agent, `${BASE}/${rideId}/ask`, { text: INSULT, state: r.body.state });
  assert.equal(r.status, 200);
  assert.equal(r.body.line.source, "llm");
  assert.equal(r.body.line.text, REPLY);
  const later = [];
  while (!r.body.done) {
    r = await call(agent, `${BASE}/${rideId}/next`, { state: r.body.state });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    later.push(r.body.line);
  }
  assert.deepEqual(later.map((l) => l.kind), ["poi", "poi", "arrival"]);
  for (const l of later) assert.equal(l.source, "llm", l.kind);
});

test("a stem the passenger did not use is still rejected in the same ride", async () => {
  const calls = [];
  const ride = createRideSession({ agent: createDriverAgent({ complete: echoLLM(calls, { answer: POLICE }) }), places: routePlaces.slice(0, 2), destination: "Σύνταγμα" });
  await ride.start();
  const answer = await ride.ask(INSULT);
  assert.equal(answer.source, "fallback");
  assert.equal(answer.reason, "risky-content");
  assert.equal(calls.length, 3, "intro, the answer and its one retry"); // the retry hint is still sent
});

test("without the passenger's word κλέφτη is rejected, at a stop, in an answer and at the arrival", async () => {
  const ride = createRideSession({ agent: createDriverAgent({ complete: echoLLM([]) }), places: routePlaces.slice(0, 1), destination: "Σύνταγμα" });
  await ride.start();
  const answer = await ride.ask("Πόσο θα κάνει η κούρσα;");
  assert.equal(answer.reason, "risky-content");
  for (let l = await ride.next(); l; l = await ride.next()) assert.equal(l.reason, "risky-content", l.kind);
});

test("a risky word only in a review comment or only in an earlier driver line gives no exemption", async () => {
  const agent = createDriverAgent({ complete: echoLLM([]) });
  const place = { id: "p1", name: "Το Μαγαζί", category: "cafe", picks: [{ review_id: "r1", quote: "Ο σερβιτόρος ήταν κλέφτης, μας χρέωσε διπλά", funny: 5, stars: 1 }] };
  const review = await agent.generate({ kind: "poi", place, comments: place.picks, transcript: ["[intro] Οδηγός: Καλώς τον."] });
  assert.equal(review.reason, "risky-content");
  // His own earlier line, in a ride transcript and in the room flow's recent lines.
  const driverSaid = ["[intro] Οδηγός: Ο κλέφτης ο κουνιάδος μου.", "[stop 1/2: X, answer] Οδηγός: Επιβάτης: είσαι κλέφτης"];
  assert.equal((await agent.generate({ kind: "arrival", transcript: driverSaid })).reason, "risky-content");
  assert.equal((await agent.generate({ kind: "answer", question: "Πού πάμε;", recent: ["Οδηγός: Ο κλέφτης ο κουνιάδος μου."] })).reason, "risky-content");
  // validateOutput itself: only `heard` exempts.
  assert.equal(validateOutput(ok(REPLY), new Set()).reason, "risky-content");
  assert.equal(validateOutput(ok(REPLY), new Set(), undefined, INSULT).ok, true);
});

test("room flow: a reply may repeat the passenger's «απατεώνας» from the question or from recent", async () => {
  const text = "Απατεώνας εγώ; Η απάτη είναι το ενοίκιο σου, αρχηγέ, όχι η κούρσα!";
  const agent = createDriverAgent({ complete: async () => ok(text) });
  const recent = ["Οδηγός: Καλώς τον.", "Επιβάτης: Γεια.", "Οδηγός: Πάμε."];
  const asked = await agent.generate({ kind: "answer", question: "είσαι απατεώνας", recent });
  assert.equal(asked.source, "llm");
  assert.equal(asked.text, text);
  const earlier = await agent.generate({ kind: "answer", question: "Πόσο ακόμα;", recent: [...recent, "Επιβάτης: είσαι απατεώνας"] });
  assert.equal(earlier.source, "llm");
  const poi = await agent.generate({ kind: "poi", place: { id: "p", name: "Draxmi" }, recent: ["Επιβάτης: είσαι απατεώνας"] });
  assert.equal(poi.source, "llm");
  // Without the word: rejected as before.
  const none = await agent.generate({ kind: "answer", question: "Πόσο ακόμα;", recent });
  assert.equal(none.source, "fallback");
  assert.equal(none.reason, "risky-content");
});
