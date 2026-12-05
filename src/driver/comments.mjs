// Comment (review) intake: normalize any supported shape, drop risky content,
// and pick the few best comments to hand to the LLM.

const MAX_COMMENT_CHARS = 240;
const MAX_HOOK_CHARS = 90;
export const MAX_COMMENTS = 3;

// Serious allegations the driver must not amplify (EN + GR stems, lowercase).
// Curated picks are already vetted; this is a second line of defence for raw reviews.
const RISKY = [
  "cockroach", "roach", "rat ", "rats", "mouse", "mice", "food poisoning", "poison", "sick", "vomit",
  "hospital", "diarrh", "hygien", "dirty kitchen", "hair in", "racis", "discriminat", "homophob",
  "sexis", "harass", "assault", "violen", "attack", "police", "stole", "steal", "theft", "thief",
  "scam", "fraud", "illegal", "drug", "rape", "abuse", "threat",
  "κατσαρίδ", "ποντίκ", "δηλητηρ", "αρρώστ", "νοσοκομ", "εμετ", "ρατσισ", "παρενόχλ", "επίθεσ",
  "αστυνομ", "κλέψ", "κλοπ", "κλέφτ", "απάτ", "παράνομ", "ναρκωτ", "βία", "απειλ"
];

const clean = (s, max) =>
  String(s ?? "")
    .replace(/https?:\/\/\S+|www\.\S+/gi, "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "")
    .replace(/\+?\d[\d\s-]{7,}\d/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const padded = (text) => " " + String(text).toLowerCase() + " ";
const bare = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); // without Greek accents and diaeresis
// heard (optional): what the passenger said in this ride. A stem the passenger used there is not counted, so the
// driver may repeat the passenger's own word («Κλέφτης εγώ;»); every other stem still is. The passenger may type
// without accents or in capitals («ΚΛΕΦΤΗΣ», «κλεφτης»), so there the stem is also matched without accents, but only
// stems of 4+ letters: «βία» without its accent is in «βιάζομαι». Without `heard`, exactly the plain check.
export const isRisky = (text, heard = "") => {
  const t = padded(text);
  const h = heard ? padded(heard) : "";
  const hBare = h && bare(h);
  const echoed = (w) => h !== "" && (h.includes(w) || (bare(w).length >= 4 && hBare.includes(bare(w))));
  return RISKY.some((w) => t.includes(w) && !echoed(w));
};

// Accepts: plain strings, curated picks {review_id, quote, hook, funny, stars},
// or raw reviews {review_id, text_en, text_original, stars}.
export function normalizeComment(c, i) {
  if (typeof c === "string") return { id: "c" + (i + 1), text: clean(c, MAX_COMMENT_CHARS), hook: null, stars: null, funny: null };
  if (!c || typeof c !== "object") return null;
  return {
    id: String(c.review_id ?? c.id ?? "c" + (i + 1)),
    // Prefer the curated quote, then the English translation, then whatever was written.
    text: clean(c.quote ?? c.text_en ?? c.text ?? c.text_original, MAX_COMMENT_CHARS),
    hook: c.hook ? clean(c.hook, MAX_HOOK_CHARS) : null,
    stars: Number.isFinite(c.stars) ? c.stars : null,
    funny: Number.isFinite(c.funny) ? c.funny : null
  };
}

export function selectComments(raw, limit = MAX_COMMENTS) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeComment)
    .filter((c) => c && c.text.length >= 8 && !isRisky(c.text + " " + (c.hook ?? "")))
    .sort((a, b) => (b.funny ?? 0) - (a.funny ?? 0) || (a.stars ?? 5) - (b.stars ?? 5))
    .slice(0, limit)
    .map(({ id, text, hook, stars }) => ({ id, text, ...(hook ? { hook } : {}), ...(stars != null ? { stars } : {}) }));
}
