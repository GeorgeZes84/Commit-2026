// Load places for the driver from the data files. Supported sources:
// - a route file (data/routes/*.json: { pois: [...] }) → POIs in driving order (routeProgress)
// - an app file (data/places_ready.json, data/app_places.json: { places: [...] }) → nearest to SuiHub first
// - a folder of per-place raw files (data/raw/places/*.json) → nearest to SuiHub first
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const byDistance = (a, b) => (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity);
const byRoute = (a, b) => (a.routeProgress ?? Infinity) - (b.routeProgress ?? Infinity);
const hasComments = (p) => (p.picks?.length ?? 0) + (p.reviews?.length ?? 0) > 0;

// Returns { places, destination, isRoute }.
export function loadRide(source, { first, requireComments = true } = {}) {
  let places;
  let destination = null;
  let isRoute = false;
  if (statSync(source).isDirectory()) {
    places = readdirSync(source)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(source, f), "utf8")))
      .sort(byDistance);
  } else {
    const json = JSON.parse(readFileSync(source, "utf8"));
    if (Array.isArray(json?.pois)) {
      isRoute = true;
      places = [...json.pois].sort(byRoute);
      destination = json.meta?.destination_name ?? json.destination?.name ?? null;
    } else {
      places = (Array.isArray(json) ? json : json.places ?? []).sort(byDistance);
    }
  }
  const limit = first ?? (isRoute ? Infinity : 3); // a route: every stop; a place list: the first 3
  places = places.filter((p) => p && p.name && (!requireComments || hasComments(p))).slice(0, limit);
  return { places, destination, isRoute };
}

export function loadPlaces(source, options) {
  return loadRide(source, options).places;
}
