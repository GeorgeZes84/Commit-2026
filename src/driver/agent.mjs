// AUA driver agent (workstream C).
// Input: a ride moment + place + comments (+ passenger question) → Output: a validated DriverLine.
//
//   const agent = createDriverAgent({ complete: openAIChat({ apiKey }) });
//   const line = await agent.generate({ kind: "poi", place: { id, name, category }, comments: place.picks });
//
// Never throws: any LLM/validation failure returns a deterministic Greek fallback line.

import { SYSTEM_PROMPT, MAX_LINE_CHARS, buildUserMessage } from "./persona.mjs";
import { selectComments, isRisky } from "./comments.mjs";
import { fallbackText } from "./fallback.mjs";

export const KINDS = ["intro", "poi", "answer", "arrival"];
const CONTEXT_TYPES = ["fictional", "sourced", "mixed"];
const MAX_QUESTION_CHARS = 180;
const ATTRIBUTION = /κριτικ|έγραψ|γράφ|σχόλι|πελάτ|λέει (ένας|μια|κάποι)|λένε|στο ίντερνετ|στο google/i;
const GREEK = /[Ͱ-Ͽἀ-῿]/g;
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

// Parse + validate the model's JSON. Returns { ok, line } or { ok:false, reason }.
export function validateOutput(raw, allowedIds) {
  let obj;
  try {
    obj = typeof raw === "string" ? JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "")) : raw;
  } catch {
    return { ok: false, reason: "not-json" };
  }
  let text = typeof obj?.text === "string" ? obj.text.trim().replace(/^["«“]+|["»”]+$/g, "").trim() : "";
  if (text.length < 8) return { ok: false, reason: "too-short" };
  if (text.length > MAX_LINE_CHARS) return { ok: false, reason: "too-long" };
  const greek = (text.match(GREEK) || []).length;
  const latin = (text.match(LATIN) || []).length;
  if (greek < 10 || greek < latin * 2) return { ok: false, reason: "not-greek" };
  if (isRisky(text)) return { ok: false, reason: "risky-content" };

  const used = Array.isArray(obj.usedCommentIds) ? obj.usedCommentIds.map(String).filter((id) => allowedIds.has(id)) : [];
  let contextType = CONTEXT_TYPES.includes(obj.contextType) ? obj.contextType : used.length ? "mixed" : "fictional";
  if (used.length && contextType === "fictional") contextType = "mixed";
  if (!used.length && contextType !== "fictional" && allowedIds.size === 0) contextType = "fictional";
  // A line that leans on a real review must say it is someone's review.
  if ((used.length || contextType !== "fictional") && !ATTRIBUTION.test(text)) return { ok: false, reason: "unattributed-review" };

  return { ok: true, line: { text, contextType, usedCommentIds: used } };
}

export function createDriverAgent({ complete = null, logger = null } = {}) {
  async function generate(input = {}) {
    const kind = KINDS.includes(input.kind) ? input.kind : "poi";
    const place = input.place ?? null;
    const comments = kind === "poi" ? selectComments(input.comments ?? place?.picks ?? place?.reviews ?? []) : [];
    const question = kind === "answer" && input.question ? String(input.question).replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION_CHARS) : null;
    const base = { id: newId(), kind, ...(place?.id || place?.place_id ? { poiId: String(place.id ?? place.place_id) } : {}) };

    const fallback = (source, reason) => ({
      ...base,
      text: fallbackText(kind, { placeName: kind === "poi" ? place?.name : null, seed: input.seed ?? 0 }),
      contextType: "fictional",
      usedCommentIds: [],
      source,
      ...(reason ? { reason } : {})
    });

    if (!complete) return fallback("mock");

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
          recent: (input.recent ?? []).slice(-4).map((r) => (typeof r === "string" ? r : r?.text)).filter(Boolean)
        })
      }
    ];

    try {
      const raw = await complete(messages);
      const result = validateOutput(raw, new Set(comments.map((c) => c.id)));
      if (!result.ok) {
        logger?.warn?.("[driver-agent] rejected LLM output:", result.reason);
        return fallback("fallback", result.reason);
      }
      return { ...base, ...result.line, source: "llm" };
    } catch (err) {
      logger?.warn?.("[driver-agent] LLM error:", err?.message);
      return fallback("fallback", "llm-error");
    }
  }
  return { generate };
}
