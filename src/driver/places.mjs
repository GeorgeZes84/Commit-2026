// Load places for the driver from the data files. Supported sources:
// - a route file (data/routes/*.json: { pois: [...] }) → POIs in driving order (routeProgress)
// - an app file (data/places_ready.json, data/app_places.json: { places: [...] }) → nearest to SuiHub first
// - a folder of per-place raw files (data/raw/places/*.json) → nearest to SuiHub first
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const byDistance = (a, b) => (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity);
const byRoute = (a, b) => (a.routeProgress ?? Infinity) - (b.routeProgress ?? Infinity);
const hasComments = (p) => (p.picks?.length ?? 0) + (p.reviews?.length ?? 0) > 0;

// A route JSON ({ pois: [...] }) as a ride: POIs in driving order. Returns { places, destination, isRoute: true }.
export function rideFromRoute(json, { first, requireComments = true } = {}) {
  const places = [...(Array.isArray(json?.pois) ? json.pois : [])]
    .sort(byRoute)
    .filter((p) => p && p.name && (!requireComments || hasComments(p)))
    .slice(0, first ?? Infinity);
  return { places, destination: json?.meta?.destination_name ?? json?.destination?.name ?? null, isRoute: true };
}

// Returns { places, destination, isRoute }.
export function loadRide(source, { first, requireComments = true } = {}) {
  let places;
  if (statSync(source).isDirectory()) {
    places = readdirSync(source)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(source, f), "utf8")))
      .sort(byDistance);
  } else {
    const json = JSON.parse(readFileSync(source, "utf8"));
    if (Array.isArray(json?.pois)) return rideFromRoute(json, { first, requireComments });
    else {
      places = (Array.isArray(json) ? json : json.places ?? []).sort(byDistance);
    }
  }
  places = places.filter((p) => p && p.name && (!requireComments || hasComments(p))).slice(0, first ?? 3); // a place list: the first 3
  return { places, destination: null, isRoute: false };
}

export function loadPlaces(source, options) {
  return loadRide(source, options).places;
}
