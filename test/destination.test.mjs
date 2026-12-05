import test,{beforeEach,afterEach} from "node:test";
import assert from "node:assert/strict";
import {parseDestination,cleanName,DestinationError,destinationErrorBody,DEST_CODES,buildCustomRoute,setGeoDeps,zoneInfo,zoneInfoOrNull,DEFAULT_NAME} from "../src/destination.mjs";
import {makeRoute} from "../src/providers.mjs";
import {installFakes,fakeZone} from "./helpers-geo.mjs";
let calls;
beforeEach(()=>{calls=installFakes([]);});
afterEach(()=>setGeoDeps());
const ok={lat:37.9800,lng:23.7330};
test("parseDestination rounds and builds the id",async()=>{
 const d=await parseDestination({lat:"37.9800049",lng:23.73300004,name:"Café"});
 assert.deepEqual(d,{id:"custom:37.98000,23.73300",name:"Café",coord:[23.733,37.98]});
 assert.equal((await parseDestination(ok)).name,DEFAULT_NAME);
});
test("cleanName strips control, bidi and markup characters and caps length",()=>{
 assert.equal(cleanName("  a\u0000b‮ c​{x}<y>`z`\n\td "),"ab cxyz d");
 assert.equal(cleanName("z\n\td"),"z d");
 assert.equal(cleanName("Cafe\u{E0041}\u{E0042}"),"Cafe");
 assert.equal(cleanName("a\u2060b\u00ADc\u061Cd\u180Ee\uFFF9f\uE000g\u0378h\u2028i"),"abcdefgh i");
 assert.equal(cleanName(5),"");
 assert.equal(Array.from(cleanName("α".repeat(100))).length,60);
 assert.equal(cleanName("a".repeat(59)+" "+"b".repeat(10)),"a".repeat(59));
});
test("parseDestination rejects bad shapes",async()=>{
 for(const bad of [null,undefined,"x",{},{lat:"abc",lng:23.7},{lat:NaN,lng:23.7},{lat:null,lng:23.7},{lat:"",lng:23.7},{lat:true,lng:false},{lat:{},lng:[]},{lat:37.98}])
  await assert.rejects(parseDestination(bad),e=>e instanceof DestinationError&&e.code==="invalid_destination"&&e.status===400);
});
test("parseDestination rejects out of zone",async()=>{
 await assert.rejects(parseDestination({lat:37.978615+2000/111320,lng:23.729095}),e=>e.code==="out_of_zone"&&e.status===400);
});
test("zoneInfo",async()=>assert.deepEqual(await zoneInfo(),{center:[23.729095,37.978615],radiusM:1500}));
test("makeRoute custom",async()=>{
 const r=await makeRoute({...ok,name:" Στάση {1} "});
 assert.equal(r.source,"custom");assert.deepEqual(r.destination,{id:"custom:37.98000,23.73300",name:"Στάση 1",coord:[23.733,37.98]});
 assert.deepEqual(r.origin,[23.729095,37.978615]);assert.equal(r.geometry.length,3);assert.equal(r.pois.length,2);
 assert.deepEqual(calls,[{coord:[23.733,37.98],name:"Στάση 1",id:"custom:37.98000,23.73300",maxStops:4}]); // default: 4 stops
 const again=await makeRoute({...ok,name:" Στάση {1} "});assert.deepEqual(again.pois.map(p=>p.id),r.pois.map(p=>p.id));
});
test("makeRoute maps builder errors, junk and unknown presets",async()=>{
 setGeoDeps({zone:installFakes([]) && (await import("./helpers-geo.mjs")).fakeZone,buildRoute:async()=>{throw Object.assign(Error("x"),{code:"off_road"});}});
 await assert.rejects(makeRoute(ok),e=>e instanceof DestinationError&&e.code==="off_road");
 setGeoDeps({zone:(await import("./helpers-geo.mjs")).fakeZone,buildRoute:async()=>({junk:true})});
 await assert.rejects(makeRoute(ok),e=>e.code==="no_route");
 setGeoDeps({zone:(await import("./helpers-geo.mjs")).fakeZone,buildRoute:async()=>{throw new Error("boom");}});
 {const err=console.error;console.error=()=>{};try{await assert.rejects(buildCustomRoute(await parseDestination(ok)),e=>!(e instanceof DestinationError)&&e.status===503&&!/boom/.test(e.message));}finally{console.error=err;}}
 await assert.rejects(makeRoute("nope"),e=>e.code==="invalid_destination");
});
test("preset path never calls the builder",async t=>{
 const c=installFakes([]);
 if(process.env.SUPABASE_URL||process.env.MAPBOX_SERVER_TOKEN||process.env.MAPBOX_PUBLIC_TOKEN)return t.skip("Supabase/Mapbox env vars are set");
 const r=await makeRoute("syntagma");assert.notEqual(r.source,"custom");assert.equal(c.length,0);
});
test("a failing zone import gives a safe 503, is not cached, and zoneInfoOrNull is null",async()=>{
 let fail=true;
 setGeoDeps({importZone:async()=>{if(fail)throw new Error("Cannot find module 'file:///secret/path/zone.mjs'");return fakeZone;}});
 const err=console.error,warn=console.warn;console.error=()=>{};console.warn=()=>{};
 try{
  await assert.rejects(parseDestination(ok),e=>e.status===503&&!/file:|secret|module/i.test(e.message));
  assert.equal(await zoneInfoOrNull(),null);
  fail=false;assert.equal((await parseDestination(ok)).coord[1],37.98);
 }finally{console.error=err;console.warn=warn;}
});
test("destinationErrorBody",()=>{
 for(const code of DEST_CODES){const b=destinationErrorBody({code});assert.equal(b.error,code);assert.ok(b.message.length>5);}
 assert.equal(destinationErrorBody(new Error("x")),null);assert.equal(destinationErrorBody(null),null);
 assert.equal(destinationErrorBody(new DestinationError("too_short")).error,"too_short");
});
