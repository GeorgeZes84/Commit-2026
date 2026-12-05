// AUA driver agent (workstream C).
// Input: a ride moment + place + comments (+ passenger question) → Output: a validated DriverLine.
//
//   const agent = createDriverAgent({ complete: openAIChat({ apiKey }) });
//   const line = await agent.generate({ kind: "poi", place: { id, name, category }, comments: place.picks });
//
// Never throws: any LLM/validation failure returns a deterministic Greek fallback line.

import { SYSTEM_PROMPT, MAX_LINE_CHARS, MAX_STOP_CHARS, buildUserMessage, STORY_INSTRUCTIONS, buildStoryMessage, PLAN_INSTRUCTIONS, buildPlanMessage } from "./persona.mjs";
import { selectComments, isRisky } from "./comments.mjs";
import { fallbackText } from "./fallback.mjs";

export const KINDS = ["intro", "poi", "answer", "arrival"];
const CONTEXT_TYPES = ["fictional", "sourced", "mixed"];
const MAX_QUESTION_CHARS = 180;
const PLAN_COMMENTS = 5; // comments per place the planner chooses from
// "Κάποιος μου είπε..." is the phrasing the persona asks for; the older review wordings are still accepted as attributed.
const ATTRIBUTION = /μου (είπ|ειπ|'πε|λέγαν|λεγαν)|κριτικ|έγραψ|γράφ|σχόλι|πελάτ|λέει (ένας|μια|κάποι)|λένε|στο ίντερνετ|στο google/i;
const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/g;
const LATIN = /[a-z]/gi;

let counter = 0;
const newId = () => "line-" + Date.now().toString(36) + "-" + (++counter).toString(36);

function placeSummary(place) {
  if (!place) return null;
  return {
    name: String(place.name ?? "").slice(0, 80),
    ...(place.category ? { category: String(place.category).slice(0, 60) } : {}),
    ...(place.road_name || place.street ? { street: String(place.road_name ?? place.street).slice(0, 60) } : {}),
    ...(Number.isFinite(place.rating) ? { rating: place.rating } : {})
  };
}

// A passenger line as the model gets it: in a ride's transcript "[stop 2/4: Draxmi] Επιβάτης: ...", in the room
// flow's recent lines "Επιβάτης: ...". The tag cannot contain "]", so a driver line never matches.
const PASSENGER_LINE = /^(?:\[(?:intro|arrival|earlier|stop \d+\/\d+: [^\]\n]*)\] )?Επιβάτης: ([\s\S]*)$/;
// Everything the passenger said that this call gets: the question and the passenger lines of the conversation.
// Only this can let the driver repeat a risky word (validateOutput's `heard`); reviews and driver lines never do.
export function passengerText(question, conversation = []) {
  const lines = conversation.map((l) => (typeof l === "string" ? l.match(PASSENGER_LINE)?.[1] : null));
  return [question, ...lines].filter(Boolean).join(" \n ");
}

// Parse + validate the model's JSON. Returns { ok, line } or { ok:false, reason }.
// heard (optional, from passengerText): a risky word the passenger used may be repeated (see isRisky).
// kind (optional, the line's kind): for "answer", a reply that lists no allowed comment id counts as fictional
// whatever contextType the model gave it, so a mislabelled comeback is not rejected as an unattributed review.
// Without it (stops, intro, arrival, story beats) the check is as before.
export function validateOutput(raw, allowedIds, maxChars = MAX_LINE_CHARS, heard = "", kind = null) {
  let obj;
  try {
    obj = typeof raw === "string" ? JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) : raw;
  } catch {
    return { ok: false, reason: "not-json" };
  }
  let text = typeof obj?.text === "string" ? obj.text.trim().replace(/^["«“]+|["»”]+$/g, "").trim() : "";
  if (text.length < 8) return { ok: false, reason: "too-short" };
  if (text.length > maxChars) {
    // Keep the longest run of whole sentences that fits instead of throwing the line away.
    const cut = text.slice(0, maxChars);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("; "), cut.lastIndexOf(";"), cut.lastIndexOf("!"), cut.lastIndexOf("."));
    if (end < 60) return { ok: false, reason: "too-long" };
    text = cut.slice(0, end + 1).trim();
  }
  const greek = (text.match(GREEK) || []).length;
  const latin = (text.match(LATIN) || []).length;
  if (greek < 10 || greek < latin * 2) return { ok: false, reason: "not-greek" };
  if (isRisky(text, heard)) return { ok: false, reason: "risky-content" };

  const used = Array.isArray(obj.usedCommentIds) ? obj.usedCommentIds.map(String).filter((id) => allowedIds.has(id)) : [];
  let contextType = CONTEXT_TYPES.includes(obj.contextType) ? obj.contextType : used.length ? "mixed" : "fictional";
  if (used.length && contextType === "fictional") contextType = "mixed";
  if (!used.length && contextType !== "fictional" && (allowedIds.size === 0 || kind === "answer")) contextType = "fictional";
  // A line that leans on a real review must say it is someone's review.
  if ((used.length || contextType !== "fictional") && !ATTRIBUTION.test(text)) return { ok: false, reason: "unattributed-review" };

  return { ok: true, line: { text, contextType, usedCommentIds: used } };
}

const RETRY_HINTS = {
  "unattributed-review": "Rejected: you used something from the comments without saying it is what someone told you. Rewrite the same line, either starting that part with «Κάποιος μου είπε ότι...», or without using the comments at all (then usedCommentIds: [] and contextType: \"fictional\"). Same JSON format.",
  "not-greek": "Rejected: the line must be in Greek. Rewrite it in casual Athenian Greek. Same JSON format.",
  "too-long": "Rejected: too long. Say less: keep only the one or two best ideas, in short sentences with one thought each. Same JSON format.",
  "too-short": "Rejected: too short. Rewrite it as 1-2 full sentences. Same JSON format.",
  "risky-content": "Rejected by the safety check: do not mention hygiene, illness, crime, police, theft, fraud, violence or discrimination, not even as a joke. Rewrite the same line about a harmless complaint (waiting, prices, service, attitude). Same JSON format.",
  "not-json": "Return ONLY the JSON object described in the instructions."
};
// A reply to the passenger has to stay a reply on the retry, so it gets its own hint where the general one would
// move it to another subject. Every other reason uses RETRY_HINTS for answers too.
const ANSWER_RETRY_HINTS = {
  "risky-content": "Rejected by the safety check: do not mention hygiene, illness, crime, police, theft, fraud, violence or discrimination, not even as a joke. Rewrite your reply so it still responds to what the passenger just said, leaving out the word or topic the check rejected. Same JSON format."
};
const retryHint = (kind, reason) => (kind === "answer" && ANSWER_RETRY_HINTS[reason]) || RETRY_HINTS[reason];

// `n` places spread evenly along the route (route order kept).
function spread(list, n) {
  if (n >= list.length) return list;
  return Array.from({ length: n }, (_, k) => list[Math.floor(((k + 0.5) * list.length) / n)]);
}
// The places the model planned (route order), topped up evenly if it picked too few or unknown ids.
function chosen(prepared, planned, n) {
  if (n >= prepared.length) return prepared;
  const ids = new Set(planned.map((s) => String(s?.placeId)));
  let picked = prepared.filter((p) => ids.has(p.id)).slice(0, n);
  if (picked.length < n) {
    const extra = spread(prepared, n).filter((p) => !picked.includes(p));
    picked = [...picked, ...extra.slice(0, n - picked.length)];
    picked.sort((a, b) => prepared.indexOf(a) - prepared.indexOf(b));
  }
  return picked;
}

// The ride always ends with the same goodbye, even if the model forgets it.
const GOODBYE = "Καλό βράδυ, φτάσατε!";
const closing = (kind, text) => (kind === "arrival" && !/φτάσατε/i.test(text) ? `${text.replace(/\s+$/, "")} ${GOODBYE}` : text);

// completeFast (optional): a faster model for short replies to the passenger, so the conversation stays snappy.
export function createDriverAgent({ complete = null, completeFast = null, logger = null } = {}) {
  async function generate(input = {}) {
    const kind = KINDS.includes(input.kind) ? input.kind : "poi";
    const place = input.place ?? null;
    // Answers may also lean on the current place's reviews ("is the food good there?").
    let comments = kind === "poi" || kind === "answer" ? selectComments(input.comments ?? place?.picks ?? place?.reviews ?? [], PLAN_COMMENTS) : [];
    // A planned stop narrates only the comment the plan chose for it; otherwise the top few.
    const focused = input.focusCommentId ? comments.filter((c) => c.id === input.focusCommentId) : [];
    comments = focused.length ? focused : comments.slice(0, 3);
    const question = kind === "answer" && input.question ? String(input.question).replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION_CHARS) : null;
    const base = { id: newId(), kind, ...(place?.id || place?.place_id ? { poiId: String(place.id ?? place.place_id) } : {}) };

    const fallback = (source, reason) => ({
      ...base,
      text: fallbackText(kind, { placeName: kind === "poi" ? place?.name : null, seed: input.seed ?? 0, destination: input.destination ?? null, customDestination: input.customDestination === true }),
      contextType: "fictional",
      usedCommentIds: [],
      source,
      ...(reason ? { reason } : {})
    });

    if (!complete) return fallback("mock");

    // A ride sends its whole transcript; the room flow sends its last few lines as `recent`.
    const conversation = (input.transcript ?? input.recent ?? []).map((r) => (typeof r === "string" ? r : r?.text)).filter(Boolean);
    const heard = passengerText(question, conversation);
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      {
        role: "user",
        content: buildUserMessage({
          kind,
          place: placeSummary(place),
          comments,
          question,
          destination: input.destination ?? null,
          customDestination: input.customDestination === true,
          story: input.story ?? null,
          conversation
        })
      }
    ];

    try {
      const allowed = new Set(comments.map((c) => c.id));
      const maxChars = kind === "poi" ? MAX_STOP_CHARS : MAX_LINE_CHARS;
      const llm = kind === "answer" && completeFast ? completeFast : complete;
      const raw = await llm(messages, { maxTokens: kind === "poi" ? 600 : 350, timeout: kind === "poi" ? 20000 : 12000 });
      let result = validateOutput(raw, allowed, maxChars, heard, kind);
      // One retry for fixable rejections, telling the model what was wrong.
      if (!result.ok && RETRY_HINTS[result.reason]) {
        logger?.warn?.("[driver-agent] retrying after:", result.reason);
        const again = [...messages, { role: "assistant", content: typeof raw === "string" ? raw : JSON.stringify(raw) }, { role: "user", content: retryHint(kind, result.reason) }];
        result = validateOutput(await llm(again, { maxTokens: kind === "poi" ? 600 : 350, timeout: kind === "poi" ? 20000 : 12000 }), allowed, maxChars, heard, kind);
      }
      if (!result.ok) {
        logger?.warn?.("[driver-agent] rejected LLM output:", result.reason);
        return fallback("fallback", result.reason);
      }
      return { ...base, ...result.line, text: closing(kind, result.line.text), source: "llm" };
    } catch (err) {
      logger?.warn?.("[driver-agent] LLM error:", err?.message);
      return fallback("fallback", "llm-error");
    }
  }
  // Story mode: several places → one connected story (intro, one beat per place, arrival).
  // Each beat is validated on its own; an invalid beat is replaced by a fallback line, the rest are kept.
  async function generateStory({ places = [], destination = null, customDestination = false } = {}) {
    const prepared = places.map((p, i) => {
      const id = String(p.place_id ?? p.id ?? "place" + (i + 1));
      return { id, place: p, comments: selectComments(p.picks?.length ? p.picks : p.comments ?? p.reviews ?? []) };
    });
    const fallbackBeat = (kind, p, i, source, reason) => ({
      id: newId(), kind, ...(p ? { poiId: p.id } : {}),
      text: fallbackText(kind, { placeName: p?.place?.name, seed: i, destination, customDestination }),
      contextType: "fictional", usedCommentIds: [], source, ...(reason ? { reason } : {})
    });
    const allFallback = (source, reason) => ({
      title: "Η γραφική διαδρομή",
      source,
      ...(reason ? { reason } : {}),
      beats: [
        fallbackBeat("intro", null, 0, source),
        ...prepared.map((p, i) => fallbackBeat("poi", p, i, source)),
        fallbackBeat("arrival", null, 0, source)
      ]
    });

    if (!complete) return allFallback("mock");

    const messages = [
      { role: "system", content: SYSTEM_PROMPT + "\n\n" + STORY_INSTRUCTIONS },
      {
        role: "user",
        content: buildStoryMessage({
          destination,
          places: prepared.map(({ id, place, comments }) => ({ id, ...placeSummary(place), comments }))
        })
      }
    ];

    let parsed;
    try {
      const raw = await complete(messages, { maxTokens: 400 + 300 * prepared.length, timeout: 15000 + 5000 * prepared.length });
      parsed = typeof raw === "string" ? JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) : raw;
      if (!Array.isArray(parsed?.beats)) throw Error("no beats");
    } catch (err) {
      logger?.warn?.("[driver-agent] story failed:", err?.message);
      return allFallback("fallback", err instanceof SyntaxError ? "not-json" : "llm-error");
    }

    const pick = (kind, placeId) => parsed.beats.find((b) => b?.kind === kind && (placeId == null || String(b.placeId) === placeId));
    const check = (kind, beat, p, i) => {
      if (!beat) return fallbackBeat(kind, p, i, "fallback", "missing-beat");
      const allowed = new Set((p?.comments ?? []).map((c) => c.id));
      const r = validateOutput(beat, allowed);
      if (!r.ok) {
        logger?.warn?.("[driver-agent] story beat rejected:", kind, p?.id ?? "", r.reason);
        return fallbackBeat(kind, p, i, "fallback", r.reason);
      }
      return { id: newId(), kind, ...(p ? { poiId: p.id } : {}), ...r.line, source: "llm" };
    };

    return {
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim().slice(0, 80) : "Η γραφική διαδρομή",
      source: "llm",
      beats: [
        check("intro", pick("intro"), null, 0),
        ...prepared.map((p, i) => check("poi", pick("poi", p.id) ?? parsed.beats.filter((b) => b?.kind === "poi")[i], p, i)),
        check("arrival", pick("arrival"), null, 0)
      ]
    };
  }

  // Plan mode: read all places + comments, choose the cheesiest comment per stop, and design
  // one story that runs through the whole ride. Never throws; falls back to a simple plan.
  // stops: how many places to tell the story at (the model picks the funniest; default all).
  // seed (optional, the ride's rotation seed): which of each place's 3 funniest comments is offered first (and is
  // the fallback's choice), so the same stop does not always get the same comment; without it, the funniest.
  async function planStory({ places = [], destination = null, stops: wanted = null, seed = null } = {}) {
    const rotate = (list, i) => {
      const top = Math.min(3, list.length), r = Number.isInteger(seed) && seed >= 0 && top > 1 ? (seed + i) % top : 0;
      return r ? [...list.slice(r, top), ...list.slice(0, r), ...list.slice(top)] : list;
    };
    const prepared = places.map((p, i) => ({
      id: String(p.place_id ?? p.id ?? "place" + (i + 1)),
      place: p,
      comments: rotate(selectComments(p.picks?.length ? p.picks : p.comments ?? p.reviews ?? [], PLAN_COMMENTS), i)
    }));
    const pick = wanted && wanted > 0 && wanted < prepared.length ? Math.floor(wanted) : prepared.length;
    const fallbackPlan = (source, reason) => ({
      title: "Η γραφική διαδρομή",
      premise: "Αυτή η πόλη έχει γίνει χάλια, και κάθε μαγαζί που περνάμε το αποδεικνύει.",
      finale: "Τριάντα χρόνια στην πιάτσα και η πόλη χειροτερεύει. Εσύ τουλάχιστον έφτασες.",
      stops: spread(prepared, pick).map((p) => ({ placeId: p.id, name: p.place.name, commentId: p.comments[0]?.id ?? null, angle: null })),
      source,
      ...(reason ? { reason } : {})
    });
    if (!complete) return fallbackPlan("mock");

    const messages = [
      { role: "system", content: SYSTEM_PROMPT + "\n\n" + PLAN_INSTRUCTIONS },
      {
        role: "user",
        content: buildPlanMessage({
          destination,
          pickStops: pick < prepared.length ? pick : null,
          places: prepared.map(({ id, place, comments }) => ({ id, ...placeSummary(place), comments }))
        })
      }
    ];
    let parsed;
    try {
      const raw = await complete(messages, { maxTokens: 300 + 120 * prepared.length, timeout: 15000 + 1500 * prepared.length });
      parsed = typeof raw === "string" ? JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) : raw;
    } catch (err) {
      logger?.warn?.("[driver-agent] plan failed:", err?.message);
      return fallbackPlan("fallback", err instanceof SyntaxError ? "not-json" : "llm-error");
    }
    const greekText = (v, max) => {
      const t = typeof v === "string" ? v.trim().slice(0, max) : "";
      return t && (t.match(GREEK) || []).length >= 5 && !isRisky(t) ? t : null;
    };
    const premise = greekText(parsed?.premise, 300);
    if (!premise) return fallbackPlan("fallback", "bad-plan");
    const base = fallbackPlan("llm");
    const planned = Array.isArray(parsed.stops) ? parsed.stops : [];
    return {
      title: greekText(parsed.title, 80) ?? base.title,
      premise,
      finale: greekText(parsed.finale, 200) ?? base.finale,
      // Keep the real route order; trust the model only for ids that exist at that stop.
      stops: chosen(prepared, planned, pick).map((p, i) => {
        const s = planned.find((x) => String(x?.placeId) === p.id) ?? (pick === prepared.length ? planned[i] : null) ?? {};
        const ids = new Set(p.comments.map((c) => c.id));
        return {
          placeId: p.id,
          name: p.place.name,
          commentId: ids.has(String(s.commentId)) ? String(s.commentId) : p.comments[0]?.id ?? null,
          angle: greekText(s.angle, 160)
        };
      }),
      source: "llm"
    };
  }

  return { generate, generateStory, planStory };
}
