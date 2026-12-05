import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {setGeoDeps} from "../src/destination.mjs";
import {installFakes,fakeZone} from "./helpers-geo.mjs";
const KEYS=["SUPABASE_URL","SUPABASE_ANON_KEY","MAPBOX_SERVER_TOKEN","MAPBOX_PUBLIC_TOKEN","BLOB_READ_WRITE_TOKEN","OPENAI_API_KEY","HOST_ACCESS_CODE"];
let saved,realFetch,handler,missing,prompts=[];
before(async()=>{
 saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));KEYS.forEach(k=>delete process.env[k]);
 realFetch=globalThis.fetch;
 globalThis.fetch=async(url,init)=>{const u=new URL(url);if(u.hostname==="api.openai.com"){prompts.push(JSON.stringify(JSON.parse(init.body).messages));return {ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({text:"Καλημέρα φίλε μου, πάμε μια όμορφη βόλτα στην Αθήνα τώρα.",usedCommentIds:[],contextType:"fictional"})}}]})};}if(u.hostname==="nominatim.openstreetmap.org")return {ok:true,status:200,json:async()=>[{name:"Kafes",lat:"37.9790",lon:"23.7300"}]};throw new Error("unexpected network "+url);};
 // The driver agent captures the key and fetch at import time, so the key must exist while importing.
 process.env.OPENAI_API_KEY="sk-test";
 installFakes([]);try{handler=(await import("../api/index.mjs")).default;}catch(e){if(e.code!=="ERR_MODULE_NOT_FOUND")throw e;missing=e.message;}
 delete process.env.OPENAI_API_KEY;
});
after(()=>{KEYS.forEach(k=>saved[k]===undefined?delete process.env[k]:process.env[k]=saved[k]);globalThis.fetch=realFetch;setGeoDeps();});
const call=async(url,method="GET",body=null,headers={})=>{const out={headers:{}};const res={status(s){out.status=s;return res;},setHeader(k,v){out.headers[k]=v;},json(b){out.body=b;return res;},end(){return res;}};await handler({url,method,headers:{host:"x",...headers},query:{},body},res);return out;};
test("config includes zone",async t=>{if(missing)return t.skip(missing);const r=await call("/api/config");assert.equal(r.status,200);assert.deepEqual(r.body.zone,{center:[23.729095,37.978615],radiusM:1500});assert.ok(r.body.destinations);});
test("geocode returns results",async t=>{if(missing)return t.skip(missing);const r=await call("/api/geocode?q=kafes");assert.equal(r.status,200);assert.deepEqual(r.body,{results:[{name:"Kafes",lat:37.979,lng:23.73}]});});
const ip=n=>({"x-forwarded-for":"198.51.100."+n});
test("/api/route custom destination: 200 with stops, cleaned name, default name",async t=>{if(missing)return t.skip(missing);
 const r=await call("/api/route?lat=37.98&lng=23.733&name=Home","GET",null,ip(1));
 assert.equal(r.status,200);assert.equal(r.body.source,"custom");assert.equal(r.body.destination.name,"Home");assert.ok(r.body.destination.id.startsWith("custom:"));
 assert.ok(r.body.pois.length>0);let prev=0;for(const p of r.body.pois){assert.ok(p.progress>prev&&p.progress<1);prev=p.progress;}
 const c=await call("/api/route?lat=37.98&lng=23.733&name="+encodeURIComponent("<script>alert(1)</script>Home"),"GET",null,ip(1));
 assert.equal(c.status,200);assert.ok(!/[<>]/.test(c.body.destination.name));
 const d=await call("/api/route?lat=37.98&lng=23.733","GET",null,ip(1));assert.equal(d.status,200);assert.ok(d.body.destination.name);
});
test("/api/route custom destination errors are 400 with error and message",async t=>{if(missing)return t.skip(missing);
 const cases=[["/api/route?lat=38.0&lng=23.729","out_of_zone"],["/api/route?lat=abc&lng=23.73","invalid_destination"],["/api/route?lat=37.98","invalid_destination"]];
 for(const [u,code] of cases){const r=await call(u,"GET",null,ip(2));assert.equal(r.status,400,u);assert.equal(r.body.error,code);assert.ok(r.body.message);}
 installFakes([],async()=>{throw Object.assign(Error("x"),{code:"too_short"});});
 try{const r=await call("/api/route?lat=37.981&lng=23.734","GET",null,ip(2));assert.equal(r.status,400);assert.equal(r.body.error,"too_short");assert.ok(r.body.message);}
 finally{installFakes([]);}
});
test("/api/route custom form is rate limited per IP (20/min); presets are not",async t=>{if(missing)return t.skip(missing);
 const h=ip(3);let last;
 for(let i=0;i<21;i++){last=await call("/api/route?lat=37.98&lng=23.733","GET",null,h);if(i===19)assert.equal(last.status,200);}
 assert.equal(last.status,429);assert.equal(last.body.error,"rate_limited");assert.ok(last.body.message);
 assert.equal((await call("/api/route?lat=37.98&lng=23.733","GET",null,ip(4))).status,200);
 assert.equal((await call("/api/route?destinationId=syntagma","GET",null,h)).status,200);
});
test("/api/route custom form is closed when shared storage is on; presets still work",async t=>{if(missing)return t.skip(missing);
 process.env.BLOB_READ_WRITE_TOKEN="dummy";
 try{
  const r=await call("/api/route?lat=37.98&lng=23.733","GET",null,ip(5));assert.equal(r.status,400);assert.equal(r.body.error,"invalid_destination");
  assert.equal((await call("/api/route?destinationId=syntagma","GET",null,ip(5))).status,200);
 }finally{delete process.env.BLOB_READ_WRITE_TOKEN;}
});
test("route presets: known id 200, unknown 400",async t=>{if(missing)return t.skip(missing);
 let r=await call("/api/route?destinationId=syntagma");assert.equal(r.status,200);
 r=await call("/api/route?destinationId=nope");assert.equal(r.status,400);assert.equal(r.body.error,"invalid_destination");
});
test("config omits zone when the zone module fails",async t=>{if(missing)return t.skip(missing);
 const throwing={get CENTER(){throw new Error("zone broken");},get RADIUS_M(){throw new Error("zone broken");},inZone:fakeZone.inZone};
 const warn=console.warn;console.warn=()=>{};
 try{setGeoDeps({zone:throwing});const r=await call("/api/config");assert.equal(r.status,200);assert.ok(!("zone" in r.body));assert.ok(r.body.destinations);assert.ok("llmConfigured" in r.body);}
 finally{console.warn=warn;installFakes([]);}
});
test("driver API destination errors map to HTTP 400 with the code",async t=>{if(missing)return t.skip(missing);
 const r=await call("/api/driver/rides","POST",{destination:{lat:38.0,lng:23.729,name:"Far"}});
 assert.equal(r.status,400);assert.equal(r.body.error,"out_of_zone");assert.ok(r.body.message);
});
const withSolo=async fn=>{process.env.OPENAI_API_KEY="sk-test";process.env.HOST_ACCESS_CODE="secret-code";prompts.length=0;try{await fn();}finally{delete process.env.OPENAI_API_KEY;delete process.env.HOST_ACCESS_CODE;}};
const dest={lat:37.98,lng:23.733,name:"Σπίτι Home"};
test("/api/line accepts a custom destination and resolves the stop server-side",async t=>{if(missing)return t.skip(missing);
 await withSolo(async()=>{
  const body={accessCode:"secret-code",kind:"poi",index:1,destination:dest,route:{pois:[{name:"EVIL"}]},pois:[{name:"EVIL"}]};
  const r=await call("/api/line","POST",body);
  assert.equal(r.status,200);assert.ok(r.body.text);assert.equal(prompts.length,1);
  assert.ok(prompts[0].includes("Stop 2"));assert.ok(!prompts[0].includes("EVIL"));
  assert.equal((await call("/api/line","POST",{...body,accessCode:"nope"})).status,403);
  for(const bad of ["x",5,["a"]]){const e=await call("/api/line","POST",{accessCode:"secret-code",kind:"intro",destination:bad});assert.equal(e.status,400);assert.equal(e.body.error,"invalid_destination");}
  let e=await call("/api/line","POST",{accessCode:"secret-code",kind:"intro",destination:{lat:38.0,lng:23.729}});assert.equal(e.status,400);assert.equal(e.body.error,"out_of_zone");
  assert.equal((await call("/api/line","POST",{accessCode:"secret-code",kind:"intro",destinationId:"syntagma"})).status,200);
  e=await call("/api/line","POST",{accessCode:"secret-code",kind:"intro",destinationId:null});assert.equal(e.status,400);assert.equal(e.body.error,"invalid_destination");
 });
});
test("solo ride: /api/route and /api/line honour the stop count, so the map and the stop index agree",async t=>{if(missing)return t.skip(missing);
 const ids=async q=>(await call("/api/route?"+q,"GET",null,ip(6))).body.pois.map(p=>p.id);
 assert.equal((await ids("destinationId=syntagma")).length,4);
 assert.equal((await ids("destinationId=syntagma&stops=abc")).length,4);
 assert.equal((await ids("destinationId=syntagma&stops=1")).length,1);
 assert.equal((await ids("destinationId=syntagma&stops=99")).length,10);
 const six=(await call("/api/route?destinationId=syntagma&stops=6","GET",null,ip(6))).body;assert.equal(six.pois.length,6);
 const calls=installFakes([]);
 try{await call("/api/route?lat=37.98&lng=23.733&stops=3","GET",null,ip(6));assert.equal(calls.at(-1).maxStops,3);
  await call("/api/route?lat=37.98&lng=23.733","GET",null,ip(6));assert.equal(calls.at(-1).maxStops,4);}
 finally{installFakes([]);}
 await withSolo(async()=>{
  // The last of the 6 stops: /api/line rebuilds the same 6-stop route, so index 5 is that stop.
  const r=await call("/api/line","POST",{accessCode:"secret-code",kind:"poi",index:5,destinationId:"syntagma",stops:6});
  assert.equal(r.status,200);assert.equal(prompts.length,1);assert.ok(prompts[0].includes(JSON.stringify(six.pois[5].name).slice(1,-1)),six.pois[5].name);
 });
});
test("/api/reply accepts a custom destination",async t=>{if(missing)return t.skip(missing);
 await withSolo(async()=>{
  const r=await call("/api/reply","POST",{accessCode:"secret-code",question:"τι κάνεις;",destination:dest});
  assert.equal(r.status,200);assert.ok(r.body.text);assert.equal(prompts.length,1);assert.ok(prompts[0].includes("Σπίτι Home"));
  assert.deepEqual((await call("/api/reply","POST",{accessCode:"secret-code",check:true})).body,{ok:true});
  for(const bad of ["x",5]){const e=await call("/api/reply","POST",{accessCode:"secret-code",question:"τι;",destination:bad});assert.equal(e.status,400);assert.equal(e.body.error,"invalid_destination");}
  const e=await call("/api/reply","POST",{accessCode:"secret-code",question:"τι;",destination:{lat:38.0,lng:23.729}});assert.equal(e.status,400);assert.equal(e.body.error,"out_of_zone");
  assert.equal((await call("/api/reply","POST",{accessCode:"secret-code",question:"τι κάνεις;",destinationId:"syntagma"})).status,200);
 });
});
test("geocode: per-IP limiter answers 429 rate_limited after 30 requests",async t=>{if(missing)return t.skip(missing);
 const h={"x-forwarded-for":"203.0.113.9, 10.0.0.1"};let last;
 for(let i=0;i<31;i++){last=await call("/api/geocode?q=kafes","GET",null,h);if(i===29)assert.equal(last.status,200);}
 assert.equal(last.status,429);assert.equal(last.body.error,"rate_limited");
 const other=await call("/api/geocode?q=kafes","GET",null,{"x-forwarded-for":"203.0.113.10"});assert.equal(other.status,200);
});
test("stop rotation: /api/route, every /api/line and the driver ride pick the same stops for one ride (preset and custom)",async t=>{if(missing)return t.skip(missing);
 // A custom road with 6 places; the builder is asked for all it fits (10) when the ride has a rotation.
 const calls=[],six=args=>{calls.push(args);const [lng,lat]=args.coord,o={lat:37.978615,lng:23.729095};
  return {id:args.id,origin:o,destination:{lat,lng},geometry:[o,{lat:(o.lat+lat)/2,lng:(o.lng+lng)/2+0.0003},{lat,lng}],meta:{destination_name:args.name},
   pois:Array.from({length:6},(_,i)=>({id:"six-"+i,name:"Μαγαζί "+"ΑΒΓΔΕΖ"[i],location:{lat:o.lat+(lat-o.lat)*(i+1)/7,lng:o.lng+(lng-o.lng)*(i+1)/7},routeProgress:(i+1)/7,picks:[{quote:"Περίμενα πολύ ώρα "+i,funny:3+i,stars:2}]}))};};
 installFakes(calls,async a=>six(a));
 const sel={seed:123456,avoid:["six-0","six-5","ChIJUU72ifC9oRQRgSfjvID2Ev8"]};
 const query=new URLSearchParams({stops:"3",seed:String(sel.seed),avoid:sel.avoid.join(",")});
 try{await withSolo(async()=>{
  for(const [where,q,body] of [["preset","destinationId=syntagma",{destinationId:"syntagma"}],["custom","lat=37.98&lng=23.733&name=Home",{destination:{lat:37.98,lng:23.733,name:"Home"}}]]){
   const route=(await call("/api/route?"+q+"&"+query,"GET",null,ip(7))).body;
   assert.equal(route.pois.length,3,where);
   if(where==="custom"){assert.equal(calls.at(-1).maxStops,10);assert.ok(route.pois.every(p=>!sel.avoid.includes(p.id)));}
   else assert.ok(!route.pois.some(p=>p.id===sel.avoid[2]));
   // The solo ride asks /api/line per stop index with the same values (seed a number, avoid an array, as in the body).
   for(let i=0;i<3;i++){prompts.length=0;const r=await call("/api/line","POST",{accessCode:"secret-code",kind:"poi",index:i,stops:3,...sel,...body});
    assert.equal(r.status,200);assert.ok(prompts[0].includes(JSON.stringify(route.pois[i].name).slice(1,-1)),where+" stop "+i);}
   // The story flow: same stops in the plan and at every /next (rebuilt from the signed state).
   const h={"x-host-code":"secret-code"},ride=await call("/api/driver/rides","POST",{stops:3,...sel,...body},h);
   assert.equal(ride.status,201,JSON.stringify(ride.body));
   assert.deepEqual(ride.body.plan.stops.map(s=>s.placeId),route.pois.map(p=>p.id),where);
   let state=ride.body.state;const spoken=[];
   for(let i=0;i<6;i++){const n=await call(`/api/driver/rides/${ride.body.rideId}/next`,"POST",{state},h);assert.equal(n.status,200);if(!n.body.line)break;state=n.body.state;if(n.body.line.kind==="poi")spoken.push(n.body.line.stop.placeId);}
   assert.deepEqual(spoken,route.pois.map(p=>p.id),where);
   // Another seed: the caches hold whole routes, so a new ride picks its own stops.
   const other=(await call("/api/route?"+q+"&stops=3&seed=7","GET",null,ip(7))).body;
   const otherRide=await call("/api/driver/rides","POST",{stops:3,seed:7,...body},h);
   assert.deepEqual(otherRide.body.plan.stops.map(s=>s.placeId),other.pois.map(p=>p.id),where);
  }
 });}finally{installFakes([]);}
});
