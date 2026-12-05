// A good reply to the passenger is not lost in validation: a comeback that uses no review is not rejected for a
// wrong contextType label, and a reply retried for the safety check is asked to stay on what the passenger said.
// Stops, intro, arrival and story beats are checked exactly as before.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createDriverAgent, validateOutput } from "../src/driver/agent.mjs";
import { createRideSession } from "../src/driver/session.mjs";
import { loadRide } from "../src/driver/places.mjs";
import { selectComments } from "../src/driver/comments.mjs";

const { places: routePlaces } = loadRide(fileURLToPath(new URL("../data/routes/suihub_to_parliament.json", import.meta.url)));
const payloadOf = (user) => JSON.parse(user.slice(user.indexOf("\n") + 1));
const QUESTION = "Γιατί πας από εδώ, μεγάλε; Πιο γρήγορα θα πήγαινα με τα πόδια.";
const COMEBACK = "Με τα πόδια; Τριάντα χρόνια στην πιάτσα, αρχηγέ, ξέρω κάθε στενό. Κάτσε φρόνιμα και θα δεις.";
const ATTRIBUTED = "Κάποιος μου είπε ότι εδώ περιμένεις μισή ώρα για έναν καφέ. Εσύ τουλάχιστον περιμένεις στο ταξί μου, αρχηγέ.";
const STOP_LINE = "Βλέπεις αυτό εδώ το μαγαζί; Εδώ περιμένεις μισή ώρα για έναν καφέ, αρχηγέ, και πληρώνεις και διπλά.";
const RISKY = "Με τα πόδια; Να φωνάξουμε την αστυνομία να μας πει ποιος πάει πιο γρήγορα, αρχηγέ!";
const OLD_RISKY_HINT = "Rejected by the safety check: do not mention hygiene, illness, crime, police, theft, fraud, violence or discrimination, not even as a joke. Rewrite the same line about a harmless complaint (waiting, prices, service, attitude). Same JSON format.";
const out = (text, contextType, usedCommentIds = []) => JSON.stringify({ text, contextType, usedCommentIds });

// A place with harmless comments, as session.ask passes them with every answer.
const place = routePlaces.find((p) => selectComments(p.picks ?? []).length);
const commentIds = () => selectComments(place.picks, 5).slice(0, 3).map((c) => c.id);

// Fake model that returns the given replies in turn (the last one repeats) and records every call's messages.
function sequence(replies, calls) {
  let i = 0;
  return async (messages) => { calls.push(messages); return replies[Math.min(i++, replies.length - 1)]; };
}

test("a comeback labelled mixed or sourced with no comment id is accepted as fictional in a ride with comments", async () => {
  for (const label of ["mixed", "sourced"]) {
    const calls = [];
    const complete = async (messages) => {
      if (messages[0].content.includes("PLAN MODE")) return "{}";
      calls.push(messages);
      const kind = payloadOf(messages[1].content).kind;
      return kind === "answer" ? out(COMEBACK, label) : out("Καλώς τον, μεγάλε! Η κίνηση σήμερα είναι χάλια. Τι έκανες στο SuiHub;", "fictional");
    };
    const ride = createRideSession({ agent: createDriverAgent({ complete }), places: [place], destination: "Σύνταγμα" });
    await ride.start();
    await ride.next();
    const before = calls.length;
    const answer = await ride.ask(QUESTION);
    const sent = payloadOf(calls.at(-1)[1].content);
    assert.equal(sent.kind, "answer");
    assert.ok(sent.comments.length > 0, "the answer got the place's comments");
    assert.equal(calls.length, before + 1, label + ": no retry");
    assert.equal(answer.source, "llm", label);
    assert.equal(answer.text, COMEBACK, label);
    assert.equal(answer.contextType, "fictional", label);
    assert.deepEqual(answer.usedCommentIds, [], label);
  }
});

test("the same mislabelled output for a stop is still rejected as unattributed-review and retried", async () => {
  for (const label of ["mixed", "sourced"]) {
    const calls = [];
    const line = await createDriverAgent({ complete: sequence([out(STOP_LINE, label)], calls) }).generate({ kind: "poi", place, comments: place.picks });
    assert.equal(calls.length, 2, label + ": one retry");
    assert.match(calls[1].at(-1).content, /without saying it is what someone told you/);
    assert.equal(line.source, "fallback", label);
    assert.equal(line.reason, "unattributed-review", label);
  }
});

test("an answer that lists a valid comment id still needs the attribution", async () => {
  const id = commentIds()[0];
  const calls = [];
  const rejected = await createDriverAgent({ complete: sequence([out(COMEBACK, "mixed", [id])], calls) }).generate({ kind: "answer", question: QUESTION, place, comments: place.picks });
  assert.equal(calls.length, 2);
  assert.equal(rejected.source, "fallback");
  assert.equal(rejected.reason, "unattributed-review");
  // Labelled fictional, the id still makes it a review.
  const fictional = await createDriverAgent({ complete: sequence([out(COMEBACK, "fictional", [id])], []) }).generate({ kind: "answer", question: QUESTION, place, comments: place.picks });
  assert.equal(fictional.reason, "unattributed-review");
  // With «μου είπε» it is accepted as before.
  const accepted = await createDriverAgent({ complete: sequence([out(ATTRIBUTED, "mixed", [id])], []) }).generate({ kind: "answer", question: QUESTION, place, comments: place.picks });
  assert.equal(accepted.source, "llm");
  assert.equal(accepted.contextType, "mixed");
  assert.deepEqual(accepted.usedCommentIds, [id]);
});

test("an id that is not among the allowed ones counts as not used in an answer", async () => {
  const line = await createDriverAgent({ complete: sequence([out(COMEBACK, "sourced", ["made-up-id"])], []) }).generate({ kind: "answer", question: QUESTION, place, comments: place.picks });
  assert.equal(line.source, "llm");
  assert.equal(line.contextType, "fictional");
  assert.deepEqual(line.usedCommentIds, []);
});

test("validateOutput: the answer-awareness is an optional fifth argument; without it nothing changes", () => {
  const allowed = new Set(["x"]);
  const mislabelled = { text: COMEBACK, contextType: "mixed", usedCommentIds: [] };
  assert.equal(validateOutput(mislabelled, allowed).reason, "unattributed-review");
  assert.equal(validateOutput(mislabelled, allowed, undefined, "").reason, "unattributed-review");
  for (const kind of ["poi", "intro", "arrival", null]) assert.equal(validateOutput(mislabelled, allowed, undefined, "", kind).reason, "unattributed-review", String(kind));
  const answer = validateOutput(mislabelled, allowed, undefined, "", "answer");
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.line, { text: COMEBACK, contextType: "fictional", usedCommentIds: [] });
  assert.equal(validateOutput({ ...mislabelled, usedCommentIds: ["x"] }, allowed, undefined, "", "answer").reason, "unattributed-review");
  assert.equal(validateOutput({ ...mislabelled, usedCommentIds: ["nope"] }, allowed, undefined, "", "answer").line.contextType, "fictional");
  // A correctly labelled attributed answer keeps its label and id.
  assert.deepEqual(validateOutput({ text: ATTRIBUTED, contextType: "sourced", usedCommentIds: ["x"] }, allowed, undefined, "", "answer").line,
    { text: ATTRIBUTED, contextType: "sourced", usedCommentIds: ["x"] });
});

test("an answer rejected by the safety check is retried with a hint to keep responding to the passenger", async () => {
  const calls = [];
  const line = await createDriverAgent({ complete: sequence([out(RISKY, "fictional"), out(COMEBACK, "fictional")], calls) }).generate({ kind: "answer", question: QUESTION, place, comments: place.picks });
  assert.equal(calls.length, 2);
  const hint = calls[1].at(-1);
  assert.equal(hint.role, "user");
  assert.match(hint.content, /^Rejected by the safety check: do not mention hygiene, illness, crime, police, theft, fraud, violence or discrimination, not even as a joke\./);
  assert.match(hint.content, /still responds to what the passenger just said, leaving out the word or topic the check rejected/);
  assert.ok(!hint.content.includes("harmless complaint (waiting, prices, service, attitude)"));
  assert.doesNotMatch(hint.content, /insult|rude|offen[cds]|grudge|apolog|\bmoods?\b/i);
  assert.equal(line.source, "llm");
  assert.equal(line.text, COMEBACK);
});

test("a stop rejected by the safety check still gets the existing hint, byte for byte", async () => {
  const calls = [];
  const risky = "Βλέπεις αυτό εδώ; Εδώ ήρθε η αστυνομία για έναν καφέ, αρχηγέ, τριάντα χρόνια δεν έχω ξαναδεί τέτοιο πράγμα.";
  const line = await createDriverAgent({ complete: sequence([out(risky, "fictional")], calls) }).generate({ kind: "poi", place, comments: place.picks });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].at(-1).content, OLD_RISKY_HINT);
  assert.equal(line.reason, "risky-content");
  // Intro and arrival too.
  for (const kind of ["intro", "arrival"]) {
    const c = [];
    await createDriverAgent({ complete: sequence([out(risky, "fictional")], c) }).generate({ kind });
    assert.equal(c[1].at(-1).content, OLD_RISKY_HINT, kind);
  }
});

test("other retry hints are the same for an answer as for a stop", async () => {
  const hintFor = async (kind, raw) => {
    const calls = [];
    await createDriverAgent({ complete: sequence([raw], calls) }).generate({ kind, question: QUESTION, place, comments: place.picks });
    return calls[1].at(-1).content;
  };
  const cases = [
    out("Ναι.", "fictional"), // too-short
    out("This is all English, my friend, nothing Greek here at all.", "fictional"), // not-greek
    "not json",
    out(COMEBACK, "mixed", [commentIds()[0]]) // unattributed-review
  ];
  for (const raw of cases) assert.equal(await hintFor("answer", raw), await hintFor("poi", raw), raw.slice(0, 40));
});
