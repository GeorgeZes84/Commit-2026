import test from "node:test";
import assert from "node:assert/strict";
import {routeFromSupabase,makeRoute} from "../src/providers.mjs";
const row={id:"r1",origin:{lat:37.978,lng:23.729},destination:{lat:37.975,lng:23.737},meta:{destination_name:"Parliament"},
 geometry:[{lat:37.978,lng:23.729},{lat:37.978,lng:23.730},{lat:37.978,lng:23.733},{lat:37.975,lng:23.737}],
 pois:[{id:"a",name:"A",location:{lat:37.9781,lng:23.7295},category:"Grill",routeProgress:.05,address:"Somewhere 1",image_url:"https://example.com/a.jpg",picks:[{quote:"tiny kebab",hook:"h",funny:5,stars:2}],verifiedContext:["A reviewer wrote: tiny kebab"]},
  {id:"b",name:"B",location:{lat:37.977,lng:23.734},category:"Bar",routeProgress:.6,picks:[{quote:"loud",hook:"h",funny:3,stars:1}]}]};
test("Supabase route row converts to the app's route shape",()=>{
 const r=routeFromSupabase(row);
 assert.equal(r.source,"supabase");assert.deepEqual(r.origin,[23.729,37.978]);assert.deepEqual(r.geometry[3],[23.737,37.975]);
 assert.deepEqual(r.destination,{id:"r1",name:"Parliament",coord:[23.737,37.975]});
 assert.deepEqual(r.pois.map(p=>p.name),["A","B"]);assert.deepEqual(r.pois[0].coord,[23.7295,37.9781]);
 assert.ok(r.pois[0].progress>0&&r.pois[0].progress<r.pois[1].progress&&r.pois[1].progress<1);
 assert.equal(r.pois[0].context,"Someone told me: tiny kebab");assert.equal(r.pois[1].context,"Someone told me: loud");
 assert.equal(r.pois[0].image_url,"https://example.com/a.jpg");assert.equal(r.pois[0].picks[0].stars,2);
 assert.throws(()=>routeFromSupabase({...row,geometry:[{lat:0,lng:0}]}));
});
test("makeRoute uses the built-in SuiHub route when Supabase is not configured",{skip:Boolean(process.env.SUPABASE_URL||process.env.MAPBOX_SERVER_TOKEN||process.env.MAPBOX_PUBLIC_TOKEN)},async()=>{
 const r=await makeRoute("syntagma",{stops:10});assert.equal(r.source,"builtin");assert.equal(r.pois.length,10);assert.equal(r.pois[0].name,"Tarzan The Souvlaki Project");assert.ok(r.pois[0].picks.length>0);
 const d=await makeRoute("syntagma");assert.equal(d.pois.length,4); // default: the 4 best stops
});
