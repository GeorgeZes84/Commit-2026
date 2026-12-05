import test from "node:test";
import assert from "node:assert/strict";
import {DEFAULT_ZONE,IMAGE_BOUNDS,zoneFrom,distanceM,inZone,zoneBBox,circleRing,makeProjection,rideBounds,destinationPayload,destinationError,DESTINATION_ERRORS,round5} from "../public/fare.mjs";
import {DEST_CODES} from "../src/destination.mjs";
import {inZone as srvInZone,CENTER as SRV_C,RADIUS_M as SRV_R} from "../src/geo/zone.mjs";
const C=DEFAULT_ZONE.center;
const north=m=>[C[0],C[1]+m/111195],east=m=>[C[0]+m/111195/Math.cos(C[1]*Math.PI/180),C[1]];

test("projection round-trips and preserves aspect",()=>{
 const p=makeProjection(IMAGE_BOUNDS,640,300,40);
 for(const q of [[23.72,37.98],[23.74,37.976],C]){const r=p.toLngLat(p.toXY(q));assert.ok(Math.abs(r[0]-q[0])<1e-9&&Math.abs(r[1]-q[1])<1e-9);}
 const o=p.toXY(C),e=p.toXY(east(500)),n=p.toXY(north(500));
 assert.ok(Math.abs((e[0]-o[0])-(o[1]-n[1]))<0.5);
});
test("zone bbox fits inside the box",()=>{
 const p=makeProjection(zoneBBox(DEFAULT_ZONE),400,300,20);
 for(const q of circleRing(DEFAULT_ZONE)){const [x,y]=p.toXY(q);assert.ok(x>=19.9&&x<=380.1&&y>=19.9&&y<=280.1);}
});
test("inZone",()=>{
 assert.ok(inZone(C,DEFAULT_ZONE));assert.ok(inZone(north(1490),DEFAULT_ZONE));
 assert.ok(!inZone(east(1510),DEFAULT_ZONE));
 const b=zoneBBox(DEFAULT_ZONE);assert.ok(!inZone([b.east,b.north],DEFAULT_ZONE));
 assert.ok(!inZone([NaN,1],DEFAULT_ZONE));
});
test("zoneFrom falls back",()=>{
 assert.equal(zoneFrom({}),DEFAULT_ZONE);assert.equal(zoneFrom(null),DEFAULT_ZONE);
 assert.equal(zoneFrom({zone:{center:[1],radiusM:5}}),DEFAULT_ZONE);assert.equal(zoneFrom({zone:{center:[1,2],radiusM:-1}}),DEFAULT_ZONE);
 assert.equal(zoneFrom({zone:{center:["a",2],radiusM:5}}),DEFAULT_ZONE);
 assert.deepEqual(zoneFrom({zone:{center:[23.7,37.9],radiusM:900}}),{center:[23.7,37.9],radiusM:900});
});
test("circleRing is closed and on the circle",()=>{
 const r=circleRing(DEFAULT_ZONE);assert.deepEqual(r[0],r.at(-1));
 for(const q of r)assert.ok(Math.abs(distanceM(q,C)-1500)<5);
});
test("rideBounds includes destination and enforces min span",()=>{
 const b=rideBounds({geometry:[[23.73,37.98],[23.7301,37.9801]],destination:{coord:[23.74,37.99]},origin:[23.73,37.98],pois:[{coord:[NaN,1]},{coord:[23.728,37.979]}]});
 assert.ok(b.east>=23.74-1e-9&&b.north>=37.99-1e-9&&b.west<=23.728+1e-9);
 const t=rideBounds({geometry:[[23.73,37.98]]});assert.ok(t.east-t.west>=0.006-1e-12&&t.north-t.south>=0.006-1e-12);
});
test("destinationPayload",()=>{
 assert.deepEqual(destinationPayload({lat:37.97512345678,lng:23.7340049,name:"  Ερμού   20 "}),{lat:37.975123,lng:23.734005,name:"Ερμού 20"});
 assert.equal(destinationPayload({lat:1,lng:2,name:"   "}).name,"Σημείο στον χάρτη");
 assert.equal(destinationPayload({lat:1,lng:2}).name,"Σημείο στον χάρτη");
 assert.equal(destinationPayload({lat:1,lng:2,name:"α".repeat(100)}).name.length,60);
});
test("destinationError",()=>{
 for(const c of Object.keys(DESTINATION_ERRORS))assert.equal(typeof destinationError(c),"string");
 assert.equal(Object.keys(DESTINATION_ERRORS).length,5);
 assert.equal(destinationError("nope"),null);assert.equal(destinationError(undefined),null);assert.equal(destinationError("toString"),null);
 assert.match(destinationError("out_of_zone",{radiusM:1000}),/1 χλμ/);
});
test("projection with top pad keeps the pin room (picker parameters)",()=>{
 const bb=zoneBBox(DEFAULT_ZONE),p=makeProjection(bb,400,300,24,48);
 const [,ny]=p.toXY([C[0],bb.north]);assert.ok(ny>=45);
 for(const q of [[bb.west,bb.north],[bb.east,bb.north],[bb.west,bb.south],[bb.east,bb.south]]){const [x,y]=p.toXY(q);assert.ok(x>=23.9&&x<=376.1&&y>=47.9&&y<=276.1);}
 const q=[23.73,37.98],r=p.toLngLat(p.toXY(q));assert.ok(Math.abs(r[0]-q[0])<1e-9&&Math.abs(r[1]-q[1])<1e-9);
});
test("destinationPayload caps the name by code points",()=>{
 assert.equal(Array.from(destinationPayload({lat:1,lng:2,name:"😀".repeat(70)}).name).length,60);
});

test("DESTINATION_ERRORS keys match the server's DEST_CODES",()=>{
 assert.deepEqual(Object.keys(DESTINATION_ERRORS).sort(),[...DEST_CODES].sort());
});
test("client inZone agrees with the server zone near the edge",()=>{
 assert.deepEqual(DEFAULT_ZONE.center,SRV_C);assert.equal(DEFAULT_ZONE.radiusM,SRV_R);
 for(const m of [0,1000,1490,1499,1499.9,1500.1,1501,1510,2000])for(const q of [north(m),east(m),north(-m),east(-m)])
  assert.equal(inZone(round5(q),DEFAULT_ZONE),srvInZone(round5(q)),"at "+m+" m");
});
