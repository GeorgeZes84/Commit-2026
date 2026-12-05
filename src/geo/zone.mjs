// Runtime service zone: the single source of truth for "where can a custom destination be".
export const CENTER = [23.729095, 37.978615]; // [lng, lat], SuiHub
export const RADIUS_M = 1500;
// Max distance between the requested destination and the nearest drivable OSM node.
// Built-in endpoints snap 24-99 m (the SuiHub origin itself snaps 98.6 m), so 150 m leaves
// margin for them but rejects e.g. the Acropolis rock (203 m from the nearest road node).
export const MAX_SNAP_M = 150;

const D2R = Math.PI / 180;

// Haversine on degrees (lat, lng, lat, lng), evaluated in the same order as Python's
// `sin(..)**2 + cos(la1)*cos(la2)*sin(..)**2`, i.e. (cos1*cos2)*(s2*s2): bit-identical to hav().
export function havLatLng(la1d, lo1d, la2d, lo2d) {
  const la1 = la1d * D2R, lo1 = lo1d * D2R, la2 = la2d * D2R, lo2 = lo2d * D2R;
  const s1 = Math.sin((la2 - la1) / 2), s2 = Math.sin((lo2 - lo1) / 2);
  const h = s1 * s1 + Math.cos(la1) * Math.cos(la2) * (s2 * s2);
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
}

// a, b are [lng, lat].
export function distanceM(a, b) {
  return havLatLng(a[1], a[0], b[1], b[0]);
}

export function inZone(coord) {
  return Array.isArray(coord) && coord.length === 2 &&
    Number.isFinite(coord[0]) && Number.isFinite(coord[1]) &&
    distanceM(coord, CENTER) <= RADIUS_M;
}
