// How many stops a ride makes, and which ones. One source of truth for the room flow (POST /api/rooms),
// the driver story API (POST /api/driver/rides) and the solo ride (GET /api/route, POST /api/line): the
// route sent to the browser holds exactly the stops the driver talks at, and he talks at every one.
//
// - The booker chooses 1..10 stops (default 4). Custom routes ask the builder for at most that many
//   (src/route/builder.mjs, fewer when the road is short); the prebuilt preset route keeps the n best.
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

// The n highest-scoring POIs, kept in their route order. A list of n or fewer is returned as it is.
export function pickStops(pois, n) {
  const list = Array.isArray(pois) ? pois : [];
  if (list.length <= n) return list.slice();
  const ranked = list
    .map((p, i) => ({ i, score: stopScore(p?.picks), id: idOf(p) }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : a.i - b.i));
  const keep = new Set(ranked.slice(0, n).map((r) => r.i));
  return list.filter((_, i) => keep.has(i));
}

// A route JSON ({pois: [...]}, route file or Supabase row) cut to its n best stops.
export function routeWithStops(route, n) {
  return route && Array.isArray(route.pois) ? { ...route, pois: pickStops(route.pois, n) } : route;
}
