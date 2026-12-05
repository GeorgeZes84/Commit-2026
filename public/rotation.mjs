// Stop rotation (browser side). Each ride gets a random `seed`, and this browser remembers the stop ids of its
// recent rides (localStorage, most recent last). Both go with every request that picks the ride's stops
// (POST /api/rooms, GET /api/route, POST /api/line, POST /api/driver/rides), so consecutive rides get other stops
// while every request of one ride gets the same ones (src/stops.mjs). Without localStorage the ride still works,
// it just does not remember earlier rides.
export const RECENT_KEY = "aua.recentStops";
export const MAX_RECENT = 20;
const storage = (s) => { try { return s === undefined ? globalThis.localStorage ?? null : s; } catch { return null; } };
const isId = (x) => typeof x === "string" && x.length > 0 && x.length <= 64;

// A random integer 0..2^32-1 for one ride.
export function newSeed() {
  try { return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]; }
  catch { return Math.floor(Math.random() * 4294967296); }
}

// The stop ids of recent rides, oldest first (at most MAX_RECENT); [] when nothing is stored or storage is unavailable.
export function recentStops(store) {
  try {
    const list = JSON.parse(storage(store)?.getItem(RECENT_KEY) || "[]");
    return Array.isArray(list) ? list.filter(isId).slice(-MAX_RECENT) : [];
  } catch { return []; }
}

// Remember a ride's stops (when it starts): they move to the end of the list, which keeps the newest MAX_RECENT.
export function rememberStops(ids, store) {
  try {
    const s = storage(store);
    if (!s) return;
    const add = (Array.isArray(ids) ? ids : []).map((x) => (x == null ? "" : String(x))).filter(isId);
    if (!add.length) return;
    const keep = recentStops(s).filter((x) => !add.includes(x));
    s.setItem(RECENT_KEY, JSON.stringify([...keep, ...add].slice(-MAX_RECENT)));
  } catch { /* storage full or blocked: no rotation memory, the ride goes on */ }
}
