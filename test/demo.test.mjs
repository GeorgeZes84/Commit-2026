import test from "node:test";
import assert from "node:assert/strict";
import {demoApi,line,resetDemo} from "../public/demo.mjs";

const dest={lat:37.9716,lng:23.7257,name:"Ακρόπολη"};
const customRoute={origin:[23.737,37.977],destination:{id:"custom:1",name:"Ακρόπολη",coord:[23.7257,37.9716]},geometry:[[23.737,37.977],[23.7257,37.9716]],pois:[{id:"a",name:"Στάση Α",coord:[23.73,37.974],progress:0.5}],source:"custom"};
const json=(status,body)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});

function stub(handler){
  const real=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,init={})=>{const body=init.body?JSON.parse(init.body):null;calls.push({url:String(url),body});return handler(String(url),body);};
  return {calls,restore:()=>{globalThis.fetch=real;}};
}
const okHandler=(url)=>url.startsWith("/api/route")?json(200,customRoute):url==="/api/line"?json(200,{text:"γραμμή",source:"openai"}):json(200,{text:"απάντηση",source:"openai"});

test("custom destination fetches the custom route and uses its stops",async()=>{
  const s=stub(okHandler);
  try{
    resetDemo();
    const r=await demoApi("/api/rooms",{destination:dest,name:"Γιώργος"});
    const u=new URL(s.calls[0].url,"http://x");
    assert.equal(u.pathname,"/api/route");
    assert.equal(u.searchParams.get("lat"),"37.9716");
    assert.equal(u.searchParams.get("lng"),"23.7257");
    assert.equal(u.searchParams.get("name"),"Ακρόπολη");
    assert.equal(r.state.route.destination.name,"Ακρόπολη");
    assert.deepEqual(r.state.route.pois.map(p=>p.name),["Στάση Α"]);
  }finally{s.restore();}
});

test("the stop count goes to /api/route and /api/line; the schematic fallback shows no more stops than asked",async()=>{
  let s=stub(okHandler);
  try{
    resetDemo();
    await demoApi("/api/rooms",{destination:dest,name:"Γ",stops:6},"code");
    assert.equal(new URL(s.calls[0].url,"http://x").searchParams.get("stops"),"6");
    await demoApi("/api/rooms/DEMO/start",{},"code");
    await drive("code",2);
    const lines=s.calls.filter(c=>c.url==="/api/line");
    assert.ok(lines.length>=1);
    for(const c of lines)assert.equal(c.body.stops,6);
  }finally{s.restore();}
  s=stub(url=>url.startsWith("/api/route")?json(500,{}):okHandler(url));
  try{
    resetDemo();
    const one=await demoApi("/api/rooms",{destinationId:"omonia",name:"Γ",stops:1});
    assert.equal(new URL(s.calls[0].url,"http://x").searchParams.get("stops"),"1");
    assert.equal(one.state.route.pois.length,1);
    resetDemo();
    assert.equal((await demoApi("/api/rooms",{destinationId:"omonia",name:"Γ"})).state.route.pois.length,3); // default 4, but the schematic route has 3
  }finally{s.restore();}
});

test("the ride's seed and recent stops go to /api/route and every /api/line, unchanged; none sent when missing",async()=>{
  const rotation={seed:4242,avoid:["ChIJ-a","ChIJ_b"]};
  for(const [where,booking] of [["custom",{destination:dest}],["preset",{destinationId:"omonia"}]]){
    const s=stub(okHandler);
    try{
      resetDemo();
      await demoApi("/api/rooms",{...booking,name:"Γ",stops:3,...rotation},"code");
      const q=new URL(s.calls[0].url,"http://x").searchParams;
      assert.equal(q.get("seed"),"4242",where);
      assert.equal(q.get("avoid"),"ChIJ-a,ChIJ_b",where);
      await demoApi("/api/rooms/DEMO/start",{},"code");
      await drive("code",3);
      const lines=s.calls.filter(c=>c.url==="/api/line");
      assert.ok(lines.length>=1,where);
      for(const c of lines){assert.equal(c.body.seed,4242);assert.deepEqual(c.body.avoid,rotation.avoid);}
    }finally{s.restore();}
  }
  const s=stub(okHandler);
  try{
    resetDemo();
    await demoApi("/api/rooms",{destination:dest,name:"Γ",seed:"x",avoid:"nope"},"code");
    const q=new URL(s.calls[0].url,"http://x").searchParams;
    assert.equal(q.has("seed"),false);assert.equal(q.has("avoid"),false);
    await demoApi("/api/rooms/DEMO/start",{},"code");
    await drive("code",3);
    for(const c of s.calls.filter(c=>c.url==="/api/line")){assert.equal("seed" in c.body,false);assert.equal("avoid" in c.body,false);}
  }finally{s.restore();}
});

test("destination errors carry their code; other errors carry the server message",async()=>{
  let s=stub(()=>json(400,{error:"too_short",message:"Πολύ κοντά."}));
  try{await assert.rejects(demoApi("/api/rooms",{destination:dest}),e=>e.code==="too_short"&&e.message==="Πολύ κοντά.");}finally{s.restore();}
  s=stub(()=>json(429,{error:"rate_limited",message:"Πολλά αιτήματα, περίμενε λίγο."}));
  try{await assert.rejects(demoApi("/api/rooms",{destination:dest}),e=>e.message==="Πολλά αιτήματα, περίμενε λίγο."&&!e.code);}finally{s.restore();}
  s=stub(()=>json(503,{error:"Η υπηρεσία δεν είναι διαθέσιμη."}));
  try{await assert.rejects(demoApi("/api/rooms",{destination:dest}),/Η υπηρεσία δεν είναι διαθέσιμη/);}finally{s.restore();}
});

test("network failure or bad shape throws and never falls back to the schematic route",async()=>{
  let s=stub(()=>{throw new TypeError("offline");});
  try{await assert.rejects(demoApi("/api/rooms",{destination:dest}),/Η διαδρομή δεν είναι διαθέσιμη/);}finally{s.restore();}
  s=stub(()=>json(200,{pois:[],geometry:[]}));
  try{await assert.rejects(demoApi("/api/rooms",{destination:dest}),/Η διαδρομή δεν είναι διαθέσιμη/);}finally{s.restore();}
});

async function drive(access,steps=12){
  let state;
  for(let i=0;i<steps;i++){
    state=await demoApi("/api/rooms/DEMO/state",{},access);
    await new Promise(r=>setTimeout(r,5));
    if(state.line)state=await demoApi("/api/rooms/DEMO/ack",{lineId:state.line.id},access);
  }
}

test("custom ride sends destination (not destinationId/route/pois) to /api/line",async()=>{
  const s=stub(okHandler);
  try{
    resetDemo();
    await demoApi("/api/rooms",{destination:dest,name:"Γ"},"code");
    await demoApi("/api/rooms/DEMO/start",{},"code");
    await drive("code",4);
    const lines=s.calls.filter(c=>c.url==="/api/line");
    assert.ok(lines.length>=1);
    for(const c of lines){
      assert.deepEqual(c.body.destination,dest);
      assert.equal("destinationId" in c.body,false);
      assert.equal("route" in c.body,false);
      assert.equal("pois" in c.body,false);
    }
  }finally{s.restore();}
});

test("preset ride still sends destinationId",async()=>{
  const s=stub(url=>url.startsWith("/api/route")?json(500,{}):okHandler(url));
  try{
    resetDemo();
    await demoApi("/api/rooms",{destinationId:"omonia",name:"Γ"},"code");
    await demoApi("/api/rooms/DEMO/start",{},"code");
    await drive("code",4);
    const lines=s.calls.filter(c=>c.url==="/api/line");
    assert.ok(lines.length>=1);
    for(const c of lines){assert.equal(c.body.destinationId,"omonia");assert.equal("destination" in c.body,false);}
  }finally{s.restore();}
});

test("canned arrival names a custom destination; preset arrival unchanged",()=>{
  const custom=line("arrival",{route:customRoute,index:1});
  assert.match(custom,/«Ακρόπολη»/);
  const preset=line("arrival",{route:{source:"demo",destination:{name:"Μοναστηράκι"},pois:[]},index:0});
  assert.ok(preset.startsWith("Φτάσαμε, αρχηγέ!"));
  assert.ok(!preset.includes("«"));
});

// Fake clock: demoApi reads Date.now(), so jump past timers instead of sleeping.
async function withClock(fn){
  const real=Date.now;let t=1_000_000;Date.now=()=>t;
  try{await fn(ms=>{t+=ms;});}finally{Date.now=real;}
}
const state=(access)=>demoApi("/api/rooms/DEMO/state",{},access);
async function ackLine(access){const s=await state(access);assert.ok(s.line,"expected a line, phase "+s.phase);return demoApi("/api/rooms/DEMO/ack",{lineId:s.line.id},access);}
async function settle(){await new Promise(r=>setTimeout(r,5));}

test("custom ride: poi line and reply bodies carry destination and the stop index",async()=>{
  const s=stub(okHandler);
  try{await withClock(async advance=>{
    resetDemo();
    await demoApi("/api/rooms",{destination:dest,name:"Γ"},"code");
    await demoApi("/api/rooms/DEMO/start",{},"code");
    await settle();await ackLine("code");              // intro -> driving
    advance(7000);await state("code");await settle();   // arrive at stop 0 -> poi line requested
    let v=await state("code");
    assert.equal(v.line?.kind,"poi");
    await ackLine("code");                              // poi -> question window
    v=await state("code");assert.equal(v.phase,"window");
    await demoApi("/api/rooms/DEMO/question",{windowId:v.windowId,text:"Πού πάμε;"},"code");
    advance(31000);await state("code");await settle();  // window closes -> passenger line -> answer pending
    v=await state("code");assert.equal(v.line?.kind,"passenger");
    await ackLine("code");await settle();               // passenger line acked -> answer requested
    await state("code");await settle();
    const poi=s.calls.find(c=>c.url==="/api/line"&&c.body.kind==="poi");
    assert.ok(poi,"poi /api/line call");
    assert.equal(poi.body.index,0);
    const reply=s.calls.find(c=>c.url==="/api/reply");
    assert.ok(reply,"/api/reply call");
    assert.equal(reply.body.question,"Πού πάμε;");
    for(const c of [poi,reply]){
      assert.deepEqual(c.body.destination,dest);
      for(const k of ["destinationId","route","pois"])assert.equal(k in c.body,false);
    }
  });}finally{s.restore();}
});
