import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {setGeoDeps} from "../src/destination.mjs";
import {installFakes,fakeZone} from "./helpers-geo.mjs";
const KEYS=["SUPABASE_URL","SUPABASE_ANON_KEY","MAPBOX_SERVER_TOKEN","MAPBOX_PUBLIC_TOKEN","BLOB_READ_WRITE_TOKEN","OPENAI_API_KEY","HOST_ACCESS_CODE"];
let saved,realFetch,handler,missing;
before(async()=>{
 saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));KEYS.forEach(k=>delete process.env[k]);
 realFetch=globalThis.fetch;
 globalThis.fetch=async url=>{const u=new URL(url);if(u.hostname==="nominatim.openstreetmap.org")return {ok:true,status:200,json:async()=>[{name:"Kafes",lat:"37.9790",lon:"23.7300"}]};throw new Error("unexpected network "+url);};
 installFakes([]);try{handler=(await import("../api/index.mjs")).default;}catch(e){if(e.code!=="ERR_MODULE_NOT_FOUND")throw e;missing=e.message;}
});
after(()=>{KEYS.forEach(k=>saved[k]===undefined?delete process.env[k]:process.env[k]=saved[k]);globalThis.fetch=realFetch;setGeoDeps();});
const call=async(url,method="GET",body=null,headers={})=>{const out={headers:{}};const res={status(s){out.status=s;return res;},setHeader(k,v){out.headers[k]=v;},json(b){out.body=b;return res;},end(){return res;}};await handler({url,method,headers:{host:"x",...headers},query:{},body},res);return out;};
test("config includes zone",async t=>{if(missing)return t.skip(missing);const r=await call("/api/config");assert.equal(r.status,200);assert.deepEqual(r.body.zone,{center:[23.729095,37.978615],radiusM:1500});assert.ok(r.body.destinations);});
test("geocode returns results",async t=>{if(missing)return t.skip(missing);const r=await call("/api/geocode?q=kafes");assert.equal(r.status,200);assert.deepEqual(r.body,{results:[{name:"Kafes",lat:37.979,lng:23.73}]});});
test("custom lat/lng form of /api/route is closed",async t=>{if(missing)return t.skip(missing);
 for(const h of [undefined,"secret-code"]){
  if(h)process.env.HOST_ACCESS_CODE=h;
  try{const r=await call("/api/route?lat=37.98&lng=23.733&name=Home");assert.equal(r.status,400);assert.equal(r.body.error,"invalid_destination");assert.ok(r.body.message);}
  finally{delete process.env.HOST_ACCESS_CODE;}
 }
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
test("/api/line and /api/reply reject custom destinations with 400 invalid_destination",async t=>{if(missing)return t.skip(missing);
 process.env.OPENAI_API_KEY="sk-test";process.env.HOST_ACCESS_CODE="secret-code";
 try{
  const dest={lat:37.98,lng:23.733,name:"Home"};
  for(const [path,extra] of [["/api/line",{kind:"intro"}],["/api/reply",{question:"τι κάνεις;"}]]){
   for(const body of [{destination:dest},{destinationId:dest},...(path==="/api/line"?[{destinationId:null}]:[])]){
    const r=await call(path,"POST",{accessCode:"secret-code",...extra,...body});
    if(path==="/api/reply"&&"destinationId" in body)continue;
    assert.equal(r.status,400,path+JSON.stringify(body));assert.equal(r.body.error,"invalid_destination");
   }
  }
 }finally{delete process.env.OPENAI_API_KEY;delete process.env.HOST_ACCESS_CODE;}
});
test("geocode: per-IP limiter answers 429 rate_limited after 30 requests",async t=>{if(missing)return t.skip(missing);
 const h={"x-forwarded-for":"203.0.113.9, 10.0.0.1"};let last;
 for(let i=0;i<31;i++){last=await call("/api/geocode?q=kafes","GET",null,h);if(i===29)assert.equal(last.status,200);}
 assert.equal(last.status,429);assert.equal(last.body.error,"rate_limited");
 const other=await call("/api/geocode?q=kafes","GET",null,{"x-forwarded-for":"203.0.113.10"});assert.equal(other.status,200);
});
