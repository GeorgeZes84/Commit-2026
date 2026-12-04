import test from "node:test";
import assert from "node:assert/strict";
import {redisStore,roomStore,redisEnv,CAS} from "../src/roomstore.mjs";

// Minimal stand-in for the Upstash REST API: POST <url> with a JSON command array, answers {result}.
// EVAL mirrors the CAS Lua script: write only when the stored version matches the expected one.
function fakeUpstash(token="t"){
 const db=new Map(),calls=[];
 const fetchImpl=async(url,{headers,body})=>{
  const cmd=JSON.parse(body);calls.push(cmd[0]);
  if(headers.Authorization!=="Bearer "+token)return new Response(JSON.stringify({error:"Unauthorized"}),{status:401});
  if(cmd[0]==="HMGET"){const h=db.get(cmd[1]);return Response.json({result:cmd.slice(2).map(f=>h?.[f]??null)});}
  if(cmd[0]==="EVAL"){assert.equal(cmd[1],CAS);const [, , , key,expected,next,text,ttl]=cmd;assert.ok(Number(ttl)>7200000);const v=db.get(key)?.v??"";if(v!==expected)return Response.json({result:0});db.set(key,{v:next,d:text});return Response.json({result:1});}
  return Response.json({error:"unknown command "+cmd[0]},{status:400});
 };
 return {db,calls,fetchImpl};
}

test("redis store creates once, then only writes over the version it read",async()=>{
 const f=fakeUpstash(),s=redisStore({url:"https://x.upstash.io",token:"t"},f.fetchImpl);
 assert.equal(await s.get("ABCD"),null);
 assert.equal(await s.put("ABCD","one",null),true);
 assert.equal(await s.put("ABCD","dup",null),false,"create must not overwrite an existing room");
 const a=await s.get("ABCD");assert.equal(a.text,"one");
 assert.equal(await s.put("ABCD","two",a.etag),true);
 assert.equal(await s.put("ABCD","stale",a.etag),false,"a stale version must lose");
 assert.equal((await s.get("ABCD")).text,"two");
});

test("redis errors surface instead of being treated as a missing room",async()=>{
 const f=fakeUpstash("right"),s=redisStore({url:"https://x.upstash.io",token:"wrong"},f.fetchImpl);
 await assert.rejects(s.get("ABCD"),/Unauthorized/);
});

test("picks Upstash keys from either Vercel naming, falls back to Blob, else none",()=>{
 assert.deepEqual(redisEnv({KV_REST_API_URL:"https://k.upstash.io/",KV_REST_API_TOKEN:"a"}),{url:"https://k.upstash.io",token:"a"});
 assert.deepEqual(redisEnv({UPSTASH_REDIS_REST_URL:"https://u.upstash.io",UPSTASH_REDIS_REST_TOKEN:"b"}),{url:"https://u.upstash.io",token:"b"});
 assert.equal(roomStore({UPSTASH_REDIS_REST_URL:"https://u.upstash.io",UPSTASH_REDIS_REST_TOKEN:"b",BLOB_READ_WRITE_TOKEN:"x"}).kind,"redis");
 assert.equal(roomStore({BLOB_READ_WRITE_TOKEN:"x"}).kind,"blob");
 assert.equal(roomStore({}),null);
});

// Runs the real Vercel handler with Redis configured: create a room, a phone joins, the host starts, a passenger asks.
test("vercel api runs a shared room on redis",async()=>{
 const f=fakeUpstash("tok"),realFetch=globalThis.fetch;
 const saved={...process.env};
 for(const k of ["OPENAI_API_KEY","ELEVENLABS_API_KEY","HOST_ACCESS_CODE","SUPABASE_URL","SUPABASE_ANON_KEY","MAPBOX_PUBLIC_TOKEN","MAPBOX_SERVER_TOKEN","BLOB_READ_WRITE_TOKEN"])delete process.env[k];
 Object.assign(process.env,{UPSTASH_REDIS_REST_URL:"https://fake.upstash.io",UPSTASH_REDIS_REST_TOKEN:"tok"});
 globalThis.fetch=(url,init)=>String(url).startsWith("https://fake.upstash.io")?f.fetchImpl(url,init):realFetch(url,init);
 try{
  const {default:handler}=await import("../api/index.mjs?redis-test");
  const call=async(method,path,body,auth)=>{
   const out={status:0,body:null};
   const res={status(c){out.status=c;return res;},setHeader(){},json(d){out.body=d;return res;},send(d){out.body=d;return res;},end(){return res;}};
   await handler({method,url:"/api/"+path,query:{},headers:{host:"aua.test",...(auth?{authorization:"Bearer "+auth}:{})},body},res);
   return out;
  };
  const cfg=await call("GET","config");
  assert.equal(cfg.body.sharedStorage,true);
  const room=await call("POST","rooms",{destinationId:"monastiraki",name:"Host"});
  assert.equal(room.status,201,JSON.stringify(room.body));
  assert.match(room.body.code,/^[A-Z]{4}$/);
  assert.match(room.body.qr,/^data:image\/png;base64,/,"the host gets a QR");
  assert.ok(room.body.joinUrl.includes(room.body.code));
  const join=await call("POST","rooms/"+room.body.code+"/join",{name:"Phone"});
  assert.equal(join.status,201,JSON.stringify(join.body));
  const start=await call("POST","rooms/"+room.body.code+"/start",{},room.body.hostToken);
  assert.equal(start.status,200,JSON.stringify(start.body));
  const seen=await call("GET","rooms/"+room.body.code+"/state",undefined,join.body.playerToken);
  assert.equal(seen.status,200);assert.equal(seen.body.playerCount,2);assert.notEqual(seen.body.phase,"lobby");
  assert.ok(f.calls.includes("EVAL")&&f.calls.includes("HMGET"));
 }finally{globalThis.fetch=realFetch;for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];Object.assign(process.env,saved);}
});
