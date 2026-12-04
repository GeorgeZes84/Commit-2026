import test from "node:test";
import assert from "node:assert/strict";
import {buildFare,euros,km} from "../public/fare.mjs";
const route={geometry:[[23.73,37.97],[23.74,37.98],[23.735,37.99],[23.73,37.98]],pois:[{name:"A"},{name:"B"},{name:"C"}],destination:{coord:[23.73,37.98]}};
test("receipt adds up and always costs more than the straight line",()=>{const f=buildFare(route,{answers:2});assert.equal(f.total,f.items.reduce((s,i)=>s+i.cents,0));assert.ok(f.total>f.honest);assert.ok(f.drivenKm>f.directKm);assert.ok(f.items.some(i=>i.label.includes("3 στάσεις")));assert.ok(f.items.some(i=>i.label.includes("2 απαντήσεις")));});
test("a silent ride is charged for suspicious silence",()=>{const f=buildFare(route);assert.ok(f.items.some(i=>i.label==="Ύποπτη σιωπή επιβατών"));});
test("works without geometry and formats euros in Greek",()=>{const f=buildFare({origin:[23.73,37.97],destination:{coord:[23.735,37.976]}});assert.ok(Number.isFinite(f.total)&&f.total>0);assert.match(euros(1234),/12,34/);assert.ok(Math.abs(km([23.7,37.9],[23.7,38.0])-11.12)<0.05);});
