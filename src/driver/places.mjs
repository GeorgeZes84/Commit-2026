// Load places for the driver from the data files.
// Supports the per-place raw files (data/raw/places/*.json) and the app files
// (data/places_ready.json, data/app_places.json: { places: [...] }).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const byDistance = (a, b) => (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity);
const hasComments = (p) => (p.picks?.length ?? 0) + (p.reviews?.length ?? 0) > 0;

export function loadPlaces(source, { first = 3, requireComments = true } = {}) {
  let places;
  if (statSync(source).isDirectory()) {
    places = readdirSync(source)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(source, f), "utf8")));
  } else {
    const json = JSON.parse(readFileSync(source, "utf8"));
    places = Array.isArray(json) ? json : json.places ?? [];
  }
  return places
    .filter((p) => p && p.name && (!requireComments || hasComments(p)))
    .sort(byDistance)
    .slice(0, first);
}
