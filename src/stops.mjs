// How many stops a ride makes, and which ones. One source of truth for the room flow (POST /api/rooms),
// the driver story API (POST /api/driver/rides) and the solo ride (GET /api/route, POST /api/line): the
// route sent to the browser holds exactly the stops the driver talks at, and he talks at every one.
//
// - The booker chooses 1..10 stops (default 4). Custom routes ask the builder for at most that many
//   (src/route/builder.mjs, fewer when the road is short); the prebuilt preset route keeps the n best.
// - With a per-ride `seed`/`avoid` (parseSelection) the stops rotate between rides instead: custom routes ask the
//   builder for as many stops as the road fits and both kinds of route pick n of them with pickStops.
// - "Best" is the builder's own score: 10 x the funniest pick + min(number of picks, 6), ties by place id.
export const DEFAULT_STOPS = 4;
export const MIN_STOPS = 1;
export const MAX_STOPS = 10;

// A requested stop count from a body or query: an integer (or numeric string), clamped to 1..10;
// anything missing or not an integer is DEFAULT_STOPS.
export function parseStops(value) {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\s*[+-]?\d+\s*$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n)) return DEFAULT_STOPS;
  return Math.min(MAX_STOPS, Math.max(MIN_STOPS, n));
}

// The builder's stop score (same arithmetic as src/route/builder.mjs uses for its candidates).
export function stopScore(picks) {
  if (!Array.isArray(picks) || !picks.length) return 0;
  let best = -Infinity;
  for (const k of picks) best = Math.max(best, k?.funny || 0);
  return 10 * best + Math.min(picks.length, 6);
}

const idOf = (p) => String(p?.id ?? p?.place_id ?? "");
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.i - b.i);

// Rotating the stops between rides. The browser sends, with every request that selects stops, a per-ride random
// `seed` and `avoid`, the ids of the stops of its recent rides (most recent last). Every flow of one ride (map route,
// solo lines, driver story and its signed state) gets the same values and so the same stops.
export const MAX_SEED = 0xffffffff;
export const MAX_AVOID = 30;
const MAX_ID_CHARS = 64;
const ID = /^[A-Za-z0-9_:.-]+$/;
const cleanSeed = (v) => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d{1,10}\s*$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= MAX_SEED ? n : null;
};
const cleanAvoid = (v) => {
  const raw = typeof v === "string" ? (v.length <= MAX_AVOID * 4 * (MAX_ID_CHARS + 1) ? v.split(",") : []) : Array.isArray(v) ? v.slice(-MAX_AVOID * 4) : [];
  const ids = raw.map((x) => (typeof x === "string" ? x.trim() : "")).filter((x) => x && x.length <= MAX_ID_CHARS && ID.test(x));
  // Keep each id once, at its most recent position; at most MAX_AVOID, the most recent ones.
  const list = ids.filter((x, i) => ids.lastIndexOf(x) === i);
  return list.slice(-MAX_AVOID);
};

// {seed, avoid} from a body, query or state: seed an integer 0..2^32-1 (or its digits), avoid an array of ids or
// a comma-separated string (at most 30 kept, the most recent). Malformed parts are ignored. Returns null when
// nothing usable is left: the ride then keeps the n best stops, as before rotation existed.
export function parseSelection(input) {
  if (input === null || typeof input !== "object") return null;
  const seed = cleanSeed(input.seed), avoid = cleanAvoid(input.avoid);
  return seed == null && !avoid.length ? null : { seed, avoid };
}

// A small seeded PRNG (mulberry32): the same seed gives the same numbers on every server and every call.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// n POIs, kept in their route order. A list of n or fewer is returned as it is.
// - No selection (no `seed`, no `avoid`): the n highest-scoring, ties by place id.
// - With a selection (see parseSelection): places not in `avoid` come first, then the avoided ones, least recently
//   visited first. Among the first group, `seed` draws a random sample weighted by stopScore (funnier places are
//   likelier, not certain); without a seed it takes the best. Same inputs, same result; independent of list order.
export function pickStops(pois, n, selection) {
  const list = Array.isArray(pois) ? pois : [];
  if (list.length <= n) return list.slice();
  const sel = parseSelection(selection);
  const scored = list.map((p, i) => ({ i, score: stopScore(p?.picks), id: idOf(p) }));
  const best = (a, b) => b.score - a.score || byId(a, b);
  let keep;
  if (!sel) keep = scored.sort(best).slice(0, n);
  else {
    const when = new Map(sel.avoid.map((id, k) => [id, k]));
    const fresh = scored.filter((r) => !when.has(r.id)).sort(byId);
    const stale = scored.filter((r) => when.has(r.id)).sort((a, b) => when.get(a.id) - when.get(b.id) || best(a, b));
    if (fresh.length <= n) keep = [...fresh, ...stale.slice(0, n - fresh.length)];
    else if (sel.seed == null) keep = fresh.sort(best).slice(0, n);
    else {
      // Weighted sampling without replacement (Efraimidis-Spirakis): key u^(1/w), keep the n largest.
      const next = random(sel.seed);
      keep = fresh
        .map((r) => ({ r, key: Math.log(next() || Number.MIN_VALUE) / Math.max(1, r.score) }))
        .sort((a, b) => b.key - a.key || byId(a.r, b.r))
        .slice(0, n)
        .map((x) => x.r);
    }
  }
  const chosen = new Set(keep.map((r) => r.i));
  return list.filter((_, i) => chosen.has(i));
}

// A route JSON ({pois: [...]}, route file or Supabase row) cut to n stops (pickStops; `selection` optional).
export function routeWithStops(route, n, selection) {
  return route && Array.isArray(route.pois) ? { ...route, pois: pickStops(route.pois, n, selection) } : route;
}
