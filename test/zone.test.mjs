import test from "node:test";
import assert from "node:assert/strict";
import { CENTER, RADIUS_M, MAX_SNAP_M, distanceM, inZone } from "../src/geo/zone.mjs";

const north = (m) => [CENTER[0], CENTER[1] + m / 111195];
const east = (m) => [CENTER[0] + m / 111195 / Math.cos(CENTER[1] * Math.PI / 180), CENTER[1]];

test("constants", () => {
  assert.deepEqual(CENTER, [23.729095, 37.978615]);
  assert.equal(RADIUS_M, 1500);
  assert.equal(MAX_SNAP_M, 150);
});

test("distanceM is a haversine on [lng, lat]", () => {
  assert.equal(distanceM(CENTER, CENTER), 0);
  assert.ok(Math.abs(distanceM(CENTER, north(1000)) - 1000) < 2);
  assert.ok(Math.abs(distanceM(CENTER, east(1000)) - 1000) < 2);
  assert.equal(distanceM(CENTER, east(700)), distanceM(east(700), CENTER));
  // one degree of latitude on a 6371 km sphere
  assert.ok(Math.abs(distanceM([0, 0], [0, 1]) - 111194.93) < 0.01);
});

test("inZone accepts the centre and points inside the radius", () => {
  assert.ok(inZone(CENTER));
  assert.ok(inZone(north(1490)));
  assert.ok(inZone(east(1490)));
});

test("inZone rejects points outside and invalid input", () => {
  assert.ok(!inZone(north(1510)));
  assert.ok(!inZone(east(2000)));
  assert.ok(!inZone([NaN, 37.97]));
  assert.ok(!inZone([23.7, Infinity]));
  assert.ok(!inZone([23.7]));
  assert.ok(!inZone(null));
  assert.ok(!inZone("23.7,37.9"));
});
