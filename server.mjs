import http from "node:http";
import {randomBytes} from "node:crypto";
import {readFile} from "node:fs/promises";
import {Room} from "./src/room.mjs";
import {config,makeRoute,driverLine,speech,driverAgent} from "./src/providers.mjs";
import {createDriverApi} from "./src/driver/http.mjs";
import {claimSession,isKnownSession,joinAssets} from "./src/sessions.mjs";
import {createTranslator} from "./src/translate.mjs";
import {createGeocoder,geocodeErrorResponse} from "./src/geocode.mjs";
import {destinationErrorBody,zoneInfoOrNull} from "./src/destination.mjs";

const driverApi=createDriverApi({agent:driverAgent,speech});
const translate=createTranslator();
const geocode=createGeocoder();
const rooms=new Map(), audio=new Map();
const token=()=>randomBytes(24).toString("hex");
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const send=(res,status,body)=>{res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(body));};
const body=async(req,max=12000)=>{let s="";for await(const chunk of req){s+=chunk;if(s.length>max)throw fail("Request too large",413);}try{return JSON.parse(s||"{}");}catch{throw fail("Invalid JSON");}};
const normalized=(value,max)=>typeof value==="string"?value.trim().replace(/[\x00-\x1f\x7f]/g," ").slice(0,max):"";
const roomFor=code=>{const r=rooms.get(String(code??"").toUpperCase());if(!r)throw fail("Το δωμάτιο δεν βρέθηκε",404);return r;};
const authMember=(req,r)=>{const t=req.headers.authorization?.replace(/^Bearer /,"");if(!t||!r.players.has(t))throw fail("Μπες πρώτα στο ταξί",403);return t;};
const originFor=req=>{const explicit=process.env.PUBLIC_BASE_URL?.trim();const u=new URL(explicit||"http://"+req.headers.host);if(!["http:","https:"].includes(u.protocol))throw fail("Invalid public base URL");return u.origin;};
const activeCodes=()=>[...rooms.entries()].filter(([,r])=>r.phase!=="done").map(([code])=>code);
let creating=0;
const rate=new Map();
function limit(req,key,max,ms){const id=key+":"+req.socket.remoteAddress, now=Date.now();const rec=rate.get(id);if(!rec||now>rec.until){rate.set(id,{n:1,until:now+ms});return;}if(++rec.n>max)throw fail("Πάρα πολλά αιτήματα· δοκίμασε ξανά σε λίγο",429);}
function pump(r){
 const now=Date.now();r.tick(now);
 if(!r.pending||r.inflight===r.pending.id)return;
 const p={...r.pending};
 r.inflight=p.id;
 driverLine(p.kind,r).then(result=>r.resolve(p.id,result.text,result.source,Date.now())).catch(()=>r.resolve(p.id,"Φίλε μου, συνεχίζουμε.","mock-fallback",Date.now()));
}
const timer=setInterval(()=>{const now=Date.now();for(const [id,r] of rooms){if(now-r.created>7200000||(r.phase==="done"&&now-r.touched>120000)){rooms.delete(id);for(const k of audio.keys())if(k.startsWith(id+":"))audio.delete(k);}else pump(r);}for(const [k,v] of rate)if(now>v.until)rate.delete(k);},200);timer.unref();
const staticFiles={"/img/booking.jpg":["img/booking.jpg","image/jpeg"],"/img/home-taxi.jpg":["img/home-taxi.jpg","image/jpeg"],"/img/ride.jpg":["img/ride.jpg","image/jpeg"],"/img/athens-map.webp":["img/athens-map.webp","image/webp"],"/kostas.mjs":["kostas.mjs","text/javascript"],"/kostas.jpg":["kostas.jpg","image/jpeg"],"/":["index.html","text/html; charset=utf-8"],"/app.js":["app.js","text/javascript; charset=utf-8"],"/room.mjs":["room.mjs","text/javascript; charset=utf-8"],"/fare.mjs":["fare.mjs","text/javascript; charset=utf-8"],"/story.mjs":["story.mjs","text/javascript; charset=utf-8"],"/demo.mjs":["demo.mjs","text/javascript; charset=utf-8"],"/rotation.mjs":["rotation.mjs","text/javascript; charset=utf-8"],"/subtitles.mjs":["subtitles.mjs","text/javascript; charset=utf-8"],"/style.css":["style.css","text/css; charset=utf-8"],"/img/hero.jpg":["img/hero.jpg","image/jpeg"],"/img/driver.jpg":["img/driver.jpg","image/jpeg"],"/img/taxi.svg":["img/taxi.svg","image/svg+xml"],"/img/site-qr.svg":["img/site-qr.svg","image/svg+xml"],"/driver-cam.mjs":["driver-cam.mjs","text/javascript; charset=utf-8"],"/video/kostas-ride.mp4":["video/kostas-ride.mp4","video/mp4"],"/img/driver-mask.png":["img/driver-mask.png","image/png"]};
const server=http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,"http://localhost"),p=url.pathname,m=req.method;
  if(m==="GET"&&staticFiles[p]){const [file,mime]=staticFiles[p];const data=await readFile(new URL("./public/"+file,import.meta.url));const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range||"");if(range&&mime.startsWith("video/")){const start=range[1]?Number(range[1]):Math.max(0,data.length-Number(range[2])),end=range[1]&&range[2]?Math.min(Number(range[2]),data.length-1):data.length-1;if(start>end||start>=data.length){res.writeHead(416,{"Content-Range":"bytes */"+data.length});return res.end();}res.writeHead(206,{"Content-Type":mime,"Content-Range":"bytes "+start+"-"+end+"/"+data.length,"Accept-Ranges":"bytes","Content-Length":end-start+1,"X-Content-Type-Options":"nosniff","Cache-Control":"no-cache"});return res.end(data.subarray(start,end+1));}res.writeHead(200,{"Content-Type":mime,"X-Content-Type-Options":"nosniff","Cache-Control":"no-cache"});return res.end(data);}
  if(m==="GET"&&p==="/api/config"){const zone=await zoneInfoOrNull();return send(res,200,{...config(),...(zone?{zone}:{}),sharedStorage:true,soloVoice:false,sessionCount:20});}
  if(m==="GET"&&p==="/api/geocode"){
   // Address search inside the zone. Open to passengers, so no host code; rate-limited.
   try{limit(req,"geocode",30,60000);}catch(e){if(e.status===429)return send(res,429,{error:"rate_limited",message:"Πάρα πολλά αιτήματα· δοκίμασε ξανά σε λίγο."});throw e;}
   try{return send(res,200,{results:await geocode(url.searchParams.get("q"))});}
   catch(e){const g=geocodeErrorResponse(e);return send(res,g.status,g.body);}
  }
  if(m==="POST"&&p==="/api/translate"){
   // English subtitles for the Greek captions (public/subtitles.mjs). Passengers call it too, so no host code; rate-limited.
   limit(req,"translate",60,60000);
   const input=await body(req),out=await translate(input.text);
   if(!out.body){res.writeHead(out.status,{"Cache-Control":"no-store"});return res.end();}
   return send(res,out.status,out.body);
  }
  if(m==="POST"&&p==="/api/rooms"){
   limit(req,"create",8,60000);
   const input=await body(req);
   if(process.env.HOST_ACCESS_CODE&&input.accessCode!==process.env.HOST_ACCESS_CODE)throw fail("Λάθος κωδικός οικοδεσπότη",403);
   const name=normalized(input.name,30)||"Οικοδεσπότης";
   creating++;
   try{
    const route=await makeRoute(input.destination!=null?(typeof input.destination==="object"?input.destination:null):(typeof input.destinationId==="string"?input.destinationId:null),{stops:input.stops,seed:input.seed,avoid:input.avoid});
    const session=claimSession(activeCodes());
    const member=token();
    const r=new Room(session.code,member,route);
    r.addPlayer(member,name);
    const assets=await joinAssets(session.code,originFor(req));
    rooms.set(session.code,r);
    return send(res,201,{code:session.code,hostToken:member,playerToken:member,joinUrl:assets.joinUrl,qr:assets.qr,label:session.label,state:r.view(true,member)});
   }finally{creating--;}
  }
  if(p.startsWith("/api/driver/")){
   // Interactive driver text API (docs/DRIVER_API.md). Paid LLM calls: rate-limited, host code when configured.
   limit(req,"driver",40,60000);
   if(process.env.HOST_ACCESS_CODE&&req.headers["x-host-code"]!==process.env.HOST_ACCESS_CODE)throw fail("Λάθος κωδικός οικοδεσπότη",403);
   if(await driverApi.handle(req,res,{url,send,readBody:r=>body(r,40000)}))return;
  }
  const match=p.match(/^\/api\/rooms\/([A-Z]{4})\/(join|state|start|question|select|next|ack|audio)$/i);
  if(!match)throw fail("Not found",404);
  const code=match[1].toUpperCase();
  if(!isKnownSession(code))throw fail("Άγνωστος κωδικός δωματίου",404);
  const r=roomFor(code),action=match[2];r.touched=Date.now();pump(r);
  if(action==="join"&&m==="POST"){limit(req,"join:"+r.code,20,60000);const input=await body(req),name=normalized(input.name,30);if(!name)throw fail("Γράψε ένα όνομα");const id=token();r.addPlayer(id,name);return send(res,201,{playerToken:id,hostToken:id,state:r.view(true,id)});}
  if(action==="state"&&m==="GET"){const player=authMember(req,r);return send(res,200,r.view(true,player));}
  if(action==="question"&&m==="POST"){const player=authMember(req,r);const input=await body(req),text=normalized(input.text,180);if(!text)throw fail("Γράψε μια ερώτηση");return send(res,200,{id:r.submit(player,input.windowId,text,Date.now())});}
  authMember(req,r);
  if(action==="start"&&m==="POST"){r.start(Date.now());pump(r);return send(res,200,r.view(true));}
  if(action==="select"&&m==="POST"){const input=await body(req);r.select(input.id);return send(res,200,r.view(true));}
  if(action==="next"&&m==="POST"){r.next(Date.now());pump(r);return send(res,200,r.view(true));}
  if(action==="ack"&&m==="POST"){const input=await body(req);r.ack(input.lineId,Date.now());pump(r);return send(res,200,r.view(true));}
  if(action==="audio"&&m==="GET"){const line=r.line;if(!line||String(line.id)!==url.searchParams.get("line"))throw fail("Line expired",404);const timed=url.searchParams.get("timing")==="1";const key=r.code+":"+line.id+":"+timed;if(!audio.has(key))audio.set(key,speech(line,timed));const clip=await audio.get(key);if(!clip){res.writeHead(204,{"Cache-Control":"no-store"});return res.end();}if(timed){res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});return res.end(JSON.stringify(clip));}res.writeHead(200,{"Content-Type":"audio/mpeg","Cache-Control":"no-store"});return res.end(clip);}
  throw fail("Method not allowed",405);
 }catch(e){const dest=destinationErrorBody(e);if(!res.headersSent)send(res,dest?400:e.status||400,dest||{error:e.status?e.message:(e.message?.startsWith("fetch")?"Provider unavailable":String(e.message||"Request failed").slice(0,200))});else res.end();}
});
server.listen(Number(process.env.PORT)||3000,"0.0.0.0",()=>console.log("AUA ready on port "+(process.env.PORT||3000)));
