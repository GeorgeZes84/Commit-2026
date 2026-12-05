import test,{beforeEach,afterEach} from "node:test";
import assert from "node:assert/strict";
import {createGeocoder} from "../src/geocode.mjs";
import {setGeoDeps} from "../src/destination.mjs";
import {fakeZone} from "./helpers-geo.mjs";
beforeEach(()=>setGeoDeps({zone:fakeZone}));afterEach(()=>setGeoDeps());
const resp=(body,status=200)=>({ok:status<400,status,json:async()=>body});
const nom=n=>Array.from({length:n},(_,i)=>({name:"Place "+i,lat:String(37.9786+i*0.0001),lon:"23.7291"}));
const mk=(handler,env={},opts={})=>{const calls=[];const fetch=async(url,opts)=>{calls.push({url:new URL(url),opts});return handler(new URL(url),opts);};return {calls,g:createGeocoder({fetch,env,gate:{last:-Infinity},minIntervalMs:0,...opts})};};
test("Nominatim: params, headers, zone filter, cap 5",async()=>{
 const far={name:"Far",lat:"38.1",lon:"23.7"};
 const {g,calls}=mk(()=>resp([far,{display_name:"Odos, Athens",lat:"37.9790",lon:"23.7300"},...nom(8)]));
 const r=await g("  Ερμού   ");
 assert.equal(r.length,5);assert.equal(r[0].name,"Odos");assert.ok(!r.some(x=>x.name==="Far"));
 const u=calls[0].url;assert.equal(u.hostname,"nominatim.openstreetmap.org");
 assert.equal(u.searchParams.get("bounded"),"1");assert.equal(u.searchParams.get("addressdetails"),"1");assert.equal(u.searchParams.get("q"),"Ερμού");assert.equal(u.searchParams.get("format"),"jsonv2");
 assert.equal(u.searchParams.get("viewbox").split(",").length,4);
 assert.deepEqual(calls[0].opts.headers,{"User-Agent":"aua-taxi",Accept:"application/json"});
 assert.ok(calls[0].opts.signal);
});
test("cache hit and short query",async()=>{
 const {g,calls}=mk(()=>resp(nom(1)));
 assert.deepEqual(await g("a"),[]);assert.equal(calls.length,0);
 await g("Ermou");await g("  ermou ");assert.equal(calls.length,1);
});
test("empty results are cached",async()=>{const {g,calls}=mk(()=>resp([]));assert.deepEqual(await g("zzz"),[]);await g("zzz");assert.equal(calls.length,1);});
test("Mapbox with token, fallback to Nominatim on 500",async()=>{
 const feat={features:[{text:"Cafe",center:[23.7295,37.9790]},{text:"Far",center:[23.9,38.2]}]};
 let m=mk(u=>resp(feat),{MAPBOX_SERVER_TOKEN:"sk.x"});
 const r=await m.g("cafe");assert.deepEqual(r,[{name:"Cafe",lat:37.979,lng:23.7295}]);
 const u=m.calls[0].url;assert.equal(u.hostname,"api.mapbox.com");assert.equal(u.searchParams.get("country"),"gr");assert.equal(u.searchParams.get("limit"),"10");assert.ok(u.searchParams.get("bbox"));assert.ok(u.searchParams.get("proximity"));assert.equal(u.searchParams.get("access_token"),"sk.x");
 assert.ok(u.pathname.endsWith("/cafe.json"));
 m=mk(u=>u.hostname==="api.mapbox.com"?resp({},500):resp(nom(2)),{MAPBOX_PUBLIC_TOKEN:"pk.x"});
 const warn=console.warn;console.warn=()=>{};
 try{assert.equal((await m.g("cafe")).length,2);}finally{console.warn=warn;}assert.deepEqual(m.calls.map(c=>c.url.hostname),["api.mapbox.com","nominatim.openstreetmap.org"]);
});
test("all providers failing gives 502",async()=>{
 const warn=console.warn;console.warn=()=>{};
 try{
  const {g}=mk(()=>resp({},500),{MAPBOX_SERVER_TOKEN:"sk.x"});
  await assert.rejects(g("cafe"),e=>e.status===502&&e.code==="geocode_unavailable");
  const t=mk(()=>{throw new Error("net");});await assert.rejects(t.g("cafe"),e=>e.status===502);
 }finally{console.warn=warn;}
});
test("Mapbox failure is logged without the token or the query",async()=>{
 const warn=console.warn,logged=[];console.warn=(...a)=>logged.push(a.join(" "));
 try{
  let m=mk(u=>u.hostname==="api.mapbox.com"?resp({message:"Not Authorized - Invalid Token"},401):resp(nom(1)),{MAPBOX_PUBLIC_TOKEN:"pk.secret"});
  assert.equal((await m.g("Ερμού 20")).length,1);
  m=mk(u=>{if(u.hostname==="api.mapbox.com")throw Object.assign(new Error("https://api.mapbox.com/?access_token=pk.secret"),{name:"TimeoutError"});return resp(nom(1));},{MAPBOX_PUBLIC_TOKEN:"pk.secret"});
  assert.equal((await m.g("Ερμού 21")).length,1);
  assert.deepEqual(logged,["Mapbox geocoding failed (HTTP 401), using Nominatim","Mapbox geocoding failed (TimeoutError), using Nominatim"]);
  m=mk(()=>resp({features:[{text:"Cafe",center:[23.7295,37.9790]}]}),{MAPBOX_PUBLIC_TOKEN:"pk.secret"});
  await m.g("cafe");assert.equal(logged.length,2);
 }finally{console.warn=warn;}
});
test("identical in-flight queries share one fetch",async()=>{
 let release;const hold=new Promise(r=>{release=r;});
 const {g,calls}=mk(async()=>{await hold;return resp(nom(1));});
 const a=g("Ermou"),b=g("  ERMOU ");
 await new Promise(r=>setTimeout(r,5));release();
 assert.deepEqual(await a,await b);assert.equal(calls.length,1);
});
test("Nominatim gate: a second distinct query inside the interval is refused without a fetch",async()=>{
 let t=1000;
 const {g,calls}=mk(()=>resp(nom(1)),{},{minIntervalMs:1000,now:()=>t});
 await g("Ermou");assert.equal(calls.length,1);
 t+=500;
 await assert.rejects(g("Aiolou"),e=>e.status===429&&e.code==="geocode_busy");assert.equal(calls.length,1);
 assert.equal((await g("Ermou")).length,1);assert.equal(calls.length,1); // cached, not gated
 t+=600;await g("Aiolou");assert.equal(calls.length,2);
});
test("Mapbox is not gated by the Nominatim interval",async()=>{
 const feat={features:[{text:"Cafe",center:[23.7295,37.9790]}]};
 const {g,calls}=mk(()=>resp(feat),{MAPBOX_SERVER_TOKEN:"sk.x"},{minIntervalMs:1000,now:()=>5});
 await g("cafe");await g("cafe two");assert.equal(calls.length,2);
});
test("query is capped by code points, never splitting a surrogate pair",async()=>{
 const {g,calls}=mk(()=>resp(nom(1)));
 await g("😀".repeat(150));
 assert.equal(Array.from(calls[0].url.searchParams.get("q")).length,100);
});
test("house numbers: Nominatim without a name and Mapbox address features",async()=>{
 const base={lat:"37.9790",lon:"23.7300"};
 let m=mk(()=>resp([{...base,name:"",display_name:"20, Ερμού, Αθήνα",address:{road:"Ερμού",house_number:"20"}}]));
 assert.equal((await m.g("ermou 20"))[0].name,"Ερμού 20");
 m=mk(()=>resp([{...base,name:"",display_name:"20, Ερμού, Αθήνα"}]));
 assert.equal((await m.g("ermou 20"))[0].name,"Ερμού 20");
 m=mk(()=>resp({features:[{text:"Ερμού",address:"20",center:[23.7295,37.9790]},{text:"Cafe",center:[23.7296,37.9791]}]}),{MAPBOX_SERVER_TOKEN:"sk.x"});
 assert.deepEqual((await m.g("ermou 20")).map(x=>x.name),["Ερμού 20","Cafe"]);
});
test("zone module failure gives 502 from the geocoder",async()=>{
 setGeoDeps({importZone:async()=>{throw new Error("Cannot find module 'file:///secret/path'");}});
 const err=console.error;console.error=()=>{};
 try{const {g}=mk(()=>resp(nom(1)));await assert.rejects(g("Ermou"),e=>e.status===503);const {geocodeErrorResponse}=await import("../src/geocode.mjs");assert.equal(geocodeErrorResponse({status:503}).status,502);}
 finally{console.error=err;}
});
test("Mapbox empty in the zone: Nominatim results are returned, without a warning",async()=>{
 const warn=console.warn,logged=[];console.warn=(...a)=>logged.push(a.join(" "));
 try{
  const far={features:[{text:"Far",center:[23.9,38.2]}]};
  for(const mapboxBody of [{features:[]},far]){
   const m=mk(u=>u.hostname==="api.mapbox.com"?resp(mapboxBody):resp(nom(8)),{MAPBOX_SERVER_TOKEN:"sk.x"});
   assert.equal((await m.g("Μοναστηράκι")).length,5);
   assert.deepEqual(m.calls.map(c=>c.url.hostname),["api.mapbox.com","nominatim.openstreetmap.org"]);
   assert.deepEqual(m.calls[1].opts.headers,{"User-Agent":"aua-taxi",Accept:"application/json"});
   await m.g("Μοναστηράκι");assert.equal(m.calls.length,2); // cached
  }
  assert.deepEqual(logged,[]);
 }finally{console.warn=warn;}
});
test("Mapbox empty and Nominatim failing or busy: empty result, no throw, not cached",async()=>{
 const warn=console.warn,logged=[];console.warn=(...a)=>logged.push(a.join(" "));
 try{
  let m=mk(u=>u.hostname==="api.mapbox.com"?resp({features:[]}):resp({},500),{MAPBOX_SERVER_TOKEN:"sk.x"});
  assert.deepEqual(await m.g("Μοναστηράκι"),[]);assert.equal(m.calls.length,2);
  await m.g("Μοναστηράκι");assert.equal(m.calls.length,4); // retried, the empty answer was not cached
  m=mk(u=>{if(u.hostname==="api.mapbox.com")return resp({features:[]});throw new Error("net");},{MAPBOX_SERVER_TOKEN:"sk.x"});
  assert.deepEqual(await m.g("Μοναστηράκι"),[]);
  let t=1000;
  m=mk(u=>u.hostname==="api.mapbox.com"?resp({features:[]}):resp(nom(1)),{MAPBOX_SERVER_TOKEN:"sk.x"},{minIntervalMs:1000,now:()=>t});
  assert.equal((await m.g("Ermou")).length,1);t+=500;
  assert.deepEqual(await m.g("Aiolou"),[]);assert.equal(m.calls.filter(c=>c.url.hostname!=="api.mapbox.com").length,1);
  assert.deepEqual(logged,[]);
 }finally{console.warn=warn;}
});
test("Mapbox with results in the zone: Nominatim is not called",async()=>{
 const {g,calls}=mk(()=>resp({features:[{text:"Cafe",center:[23.7295,37.9790]}]}),{MAPBOX_SERVER_TOKEN:"sk.x"});
 assert.equal((await g("cafe")).length,1);assert.deepEqual(calls.map(c=>c.url.hostname),["api.mapbox.com"]);
});
