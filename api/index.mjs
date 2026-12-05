import { randomBytes, timingSafeEqual } from "node:crypto";
import {get,put,BlobPreconditionFailedError} from "@vercel/blob";
import {Room} from "../src/room.mjs";
import {config,makeRoute,driverLine,driverAgent,speech} from "../src/providers.mjs";
import {createDriverApi} from "../src/driver/http.mjs";
import {MAX_STOP_CHARS} from "../src/driver/persona.mjs";
import {claimSession,isKnownSession,joinAssets,listSessions} from "../src/sessions.mjs";
import {createTranslator} from "../src/translate.mjs";
import {createGeocoder,geocodeErrorResponse} from "../src/geocode.mjs";
import {DestinationError,destinationErrorBody,parseDestination,zoneInfoOrNull} from "../src/destination.mjs";

const fail=(msg,status=400)=>Object.assign(Error(msg),{status});
const token=()=>randomBytes(24).toString("hex");
const translate=createTranslator();
const geocode=createGeocoder();
// Story-ride driver API (docs/DRIVER_API.md). Serverless: rides travel as a signed `state`, not in memory.
const driverApi=createDriverApi({agent:driverAgent,speech,memory:false});
const shared=()=>Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const soloVoice=()=>!shared()&&Boolean(process.env.ELEVENLABS_API_KEY&&process.env.ELEVENLABS_DRIVER_VOICE_ID&&process.env.HOST_ACCESS_CODE);
const soloReply=()=>!shared()&&Boolean(process.env.OPENAI_API_KEY&&process.env.HOST_ACCESS_CODE);
const hostCodeOk=v=>{const a=Buffer.from(String(v??"")),b=Buffer.from(process.env.HOST_ACCESS_CODE||"");return b.length>0&&a.length===b.length&&timingSafeEqual(a,b);};
// Best-effort per-instance, per-IP limiter factory (serverless instances do not share it): /api/geocode 30 req/60 s, custom /api/route 20 req/60 s.
const limiter=(max,ms)=>{const hits=new Map();return req=>{
  const now=Date.now(),ip=String(req.headers["x-forwarded-for"]||"").split(",")[0].trim()||req.socket?.remoteAddress||"unknown";
  for(const [k,v] of hits)if(now>v.until)hits.delete(k);
  const rec=hits.get(ip);
  if(!rec){if(hits.size>=1000)hits.delete(hits.keys().next().value);hits.set(ip,{n:1,until:now+ms});return true;}
  return ++rec.n<=max;
};};
const geocodeAllowed=limiter(30,60000),routeAllowed=limiter(20,60000);
const plain=v=>v!==null&&typeof v=="object"&&!Array.isArray(v);
const pathname=code=>"aua/rooms/"+code+".json";
const serialize=r=>JSON.stringify({...r,players:[...r.players]});
const load=async code=>{const x=await get(pathname(code),{access:"private",useCache:false});if(!x||!x.stream)throw fail("Το δωμάτιο δεν βρέθηκε",404);const data=JSON.parse(await new Response(x.stream).text());if(Date.now()-data.created>7200000)throw fail("Το δωμάτιο έληξε",404);const r=Object.assign(new Room(data.code,data.hostToken,data.route,data.created),data,{players:new Map(data.players)});return {r,etag:x.blob.etag};};
const save=(r,etag)=>put(pathname(r.code),serialize(r),{access:"private",addRandomSuffix:false,contentType:"application/json",...(etag?{allowOverwrite:true,ifMatch:etag}:{allowOverwrite:false})});
const value=(v,n)=>typeof v==="string"?v.trim().replace(/[\x00-\x1f\x7f]/g," ").slice(0,n):"";
const send=(res,status,data)=>{res.status(status);res.setHeader("Cache-Control","private, no-store");return res.json(data);};
async function mutate(code,fn){for(let i=0;i<5;i++){const {r,etag}=await load(code),before=serialize(r);const result=await fn(r);if(before===serialize(r))return result;try{await save(r,etag);return result;}catch(e){if(!(e instanceof BlobPreconditionFailedError))throw e;}}throw fail("Το δωμάτιο είναι απασχολημένο· δοκίμασε ξανά",409);}
function requireMember(req,r){const id=req.headers.authorization?.replace(/^Bearer /,"");if(!id||!r.players.has(id))throw fail("Μπες πρώτα στο ταξί",403);return id;}
function advance(r){r.tick(Date.now());if(r.pending&&r.pending.kind!=="passenger"){const p=r.pending;return {id:p.id,kind:p.kind};}return null;}
async function occupiedCodes(){
  const busy=[];
  for(const s of listSessions()){
    try{
      const x=await get(pathname(s.code),{access:"private",useCache:false});
      if(!x?.stream)continue;
      const data=JSON.parse(await new Response(x.stream).text());
      if(Date.now()-data.created>7200000)continue;
      if(data.phase==="done")continue;
      busy.push(s.code);
    }catch{/* free */}
  }
  return busy;
}
export default async function handler(req,res){try{
const u=new URL(req.url,"https://localhost");let p=u.searchParams.get("path")||req.query?.path||u.pathname.replace(/^\/api\//,"");if(Array.isArray(p))p=p.join("/");p=String(p).replace(/^\//,"");const m=req.method;
if(p==="driver"||p.startsWith("driver/")){
 if(process.env.HOST_ACCESS_CODE&&!hostCodeOk(req.headers["x-host-code"]))throw fail("Λάθος κωδικός οικοδεσπότη (header x-host-code)",403);
 const readBody=()=>{try{return typeof req.body==="string"?JSON.parse(req.body||"{}"):req.body||{};}catch{throw fail("Invalid JSON");}};
 if(await driverApi.handle(req,res,{url:new URL("/api/"+p,"https://localhost"),send,readBody}))return;
}
if(p==="config"&&m==="GET"){const c=config();const zone=await zoneInfoOrNull();return send(res,200,{...c,...(zone?{zone}:{}),sharedStorage:shared(),soloVoice:soloVoice(),soloReply:soloReply(),sessionCount:listSessions().length,hostCodeRequired:shared()&&(c.hostCodeRequired||c.llmConfigured||c.ttsConfigured)});}
if(p==="reply"&&m==="POST"){
 if(!soloReply())throw fail("Οι δυναμικές απαντήσεις δεν είναι διαθέσιμες",503);
 const input=typeof req.body==="string"?JSON.parse(req.body||"{}"):req.body||{};
 if(!hostCodeOk(input.accessCode))throw fail("Λάθος κωδικός οικοδεσπότη",403);
 if(input.check===true)return send(res,200,{ok:true});
 const question=value(input.question,180);
 if(input.destination!=null&&!plain(input.destination))throw new DestinationError("invalid_destination");
 let destination;
 if(input.destination!=null){const d=await parseDestination(input.destination);destination={id:d.id,name:d.name,coord:d.coord};}
 else destination=config().destinations.find(d=>d.id===input.destinationId);
 if(!question||!destination)throw fail("Χρειάζεται ερώτηση και προορισμός");
 const recent=Array.isArray(input.recent)?input.recent.slice(-4).map(entry=>({kind:value(entry?.kind,12),text:value(entry?.text,320)})):[];
 const answer=await driverLine("answer",{selected:{text:question},index:1,route:{destination,pois:[],...(input.destination!=null?{source:"custom"}:{})},previous:recent});
 if(answer.source!=="openai")throw fail("Δεν ήρθε απάντηση από το μοντέλο",503);
 return send(res,200,answer);
}
if(p==="route"&&m==="GET"){
 // Real route (Supabase, else built-in) for the single-user ride, so its stops and reviews reach the browser.
 // `stops` (1..10, default 4) cuts the route to the stops the driver will talk at; /api/line must get the same value.
 // `seed` and `avoid` (comma-separated ids) rotate which stops (src/stops.mjs); /api/line and the driver ride must get the same values.
 // Custom form (lat/lng/name): solo mode only (shared rooms don't need it); public on purpose (solo mode has no host code); protected by a per-IP limiter and the route builder cache.
 const q=k=>u.searchParams.get(k)??req.query?.[k];
 if(q("lat")!=null||q("lng")!=null){
  if(shared())throw new DestinationError("invalid_destination");
  if(!routeAllowed(req))return send(res,429,{error:"rate_limited",message:"Πάρα πολλά αιτήματα· δοκίμασε ξανά σε λίγο."});
  return send(res,200,await makeRoute({lat:q("lat"),lng:q("lng"),name:q("name")},{stops:q("stops"),seed:q("seed"),avoid:q("avoid")}));
 }
 return send(res,200,await makeRoute(u.searchParams.get("destinationId")||req.query?.destinationId,{stops:q("stops"),seed:q("seed"),avoid:q("avoid")}));
}
if(p==="line"&&m==="POST"){
 // Driver line for the intro, one stop (from that stop's reviews) or the arrival, without shared storage.
 if(!soloReply())throw fail("Οι δυναμικές απαντήσεις δεν είναι διαθέσιμες",503);
 const input=typeof req.body==="string"?JSON.parse(req.body||"{}"):req.body||{};
 if(!hostCodeOk(input.accessCode))throw fail("Λάθος κωδικός οικοδεσπότη",403);
 const kind=["intro","poi","arrival"].includes(input.kind)?input.kind:null;
 if(!kind)throw fail("Άγνωστο είδος ατάκας");
 if(input.destination!=null&&!plain(input.destination))throw new DestinationError("invalid_destination");
 const route=await makeRoute(input.destination!=null?input.destination:typeof input.destinationId==="string"?input.destinationId:null,{stops:input.stops,seed:input.seed,avoid:input.avoid});
 const index=Math.max(0,Math.min(route.pois.length-1,Number.parseInt(input.index,10)||0));
 const recent=Array.isArray(input.recent)?input.recent.slice(-4).map(entry=>({kind:value(entry?.kind,12),text:value(entry?.text,320)})):[];
 return send(res,200,await driverLine(kind,{route,index,previous:recent,selected:null}));
}
if(p==="speak"&&m==="POST"){if(!soloVoice())throw fail("Η φωνή ElevenLabs δεν είναι διαθέσιμη",404);const input=typeof req.body==="string"?JSON.parse(req.body||"{}"):req.body||{};if(!hostCodeOk(input.accessCode))throw fail("Λάθος κωδικός οικοδεσπότη",403);if(input.check===true)return send(res,200,{ok:true});const text=value(input.text,MAX_STOP_CHARS);if(!text)throw fail("Δεν υπάρχει κείμενο για ομιλία");const timed=input.timing===true;const clip=await speech({role:input.role==="passenger"?"passenger":"driver",text},timed);res.setHeader("Cache-Control","no-store");if(!clip)return res.status(204).end();if(timed)return send(res,200,clip);res.setHeader("Content-Type","audio/mpeg");return res.status(200).send(clip);}
if(p==="translate"&&m==="POST"){
 // English subtitles for the Greek captions (public/subtitles.mjs). Stateless and open to passengers, so no host code.
 let input;try{input=typeof req.body==="string"?JSON.parse(req.body||"{}"):req.body||{};}catch{throw fail("Invalid JSON");}
 const out=await translate(input?.text);
 res.setHeader("Cache-Control","no-store");
 if(!out.body)return res.status(out.status).end();
 return send(res,out.status,out.body);
}
if(p==="geocode"&&m==="GET"){
 // Address search inside the zone. Stateless and open to passengers, so no host code.
 if(!geocodeAllowed(req))return send(res,429,{error:"rate_limited",message:"Πάρα πολλά αιτήματα· δοκίμασε ξανά σε λίγο."});
 try{return send(res,200,{results:await geocode(u.searchParams.get("q")??req.query?.q)});}
 catch(e){const g=geocodeErrorResponse(e);return send(res,g.status,g.body);}
}
if(!shared())throw fail("Ρύθμισε BLOB_READ_WRITE_TOKEN για κοινόχρηστα δωμάτια.",503);
const input=typeof req.body==="string"?JSON.parse(req.body||"{}"):req.body||{};
if(p==="rooms"&&m==="POST"){
const c=config();if((c.llmConfigured||c.ttsConfigured)&&!process.env.HOST_ACCESS_CODE)throw fail("Όρισε κωδικός οικοδεσπότη πριν ενεργοποιήσεις τις πληρωμένες υπηρεσίες",503);
if(process.env.HOST_ACCESS_CODE&&!hostCodeOk(input.accessCode))throw fail("Λάθος κωδικός οικοδεσπότη",403);
const name=value(input.name,30)||"Οικοδεσπότης";
const route=await makeRoute(input.destination!=null?(typeof input.destination==="object"?input.destination:null):(typeof input.destinationId==="string"?input.destinationId:null),{stops:input.stops,seed:input.seed,avoid:input.avoid});
const session=claimSession(await occupiedCodes());
const member=token();
const r=new Room(session.code,member,route);
r.addPlayer(member,name);
await save(r);
const base=process.env.PUBLIC_BASE_URL||"https://"+req.headers.host;
const assets=await joinAssets(session.code,base);
return send(res,201,{code:r.code,hostToken:member,playerToken:member,joinUrl:assets.joinUrl,qr:assets.qr,label:session.label,state:r.view(true,member)});}
const match=p.match(/^rooms\/([A-Z]{4})\/(join|state|start|question|select|next|ack|audio)$/i);if(!match)throw fail("Not found",404);const code=match[1].toUpperCase(),action=match[2];
if(!isKnownSession(code))throw fail("Άγνωστος κωδικός δωματίου",404);
if(action==="audio"&&m==="GET"){const {r}=await load(code);requireMember(req,r);const l=r.line;if(!l||String(l.id)!==u.searchParams.get("line"))throw fail("Line expired",404);const timed=u.searchParams.get("timing")==="1";const clip=await speech(l,timed);res.setHeader("Cache-Control","no-store");if(!clip)return res.status(204).end();if(timed)return send(res,200,clip);res.setHeader("Content-Type","audio/mpeg");return res.status(200).send(clip);}
if(action==="state"&&m==="GET"){const {r}=await load(code);const id=requireMember(req,r);return send(res,200,r.view(true,id));}
const result=await mutate(code,r=>{if(action==="join"&&m==="POST"){const name=value(input.name,30);if(!name)throw fail("Γράψε ένα όνομα");const id=token();r.addPlayer(id,name);return {playerToken:id,hostToken:id,state:r.view(true,id)};}if(action==="question"&&m==="POST"){const id=requireMember(req,r),text=value(input.text,180);if(!text)throw fail("Γράψε μια ερώτηση");return {id:r.submit(id,input.windowId,text,Date.now())};}requireMember(req,r);
if(action==="start"&&m==="POST")r.start(Date.now());else if(action==="select"&&m==="POST")r.select(input.id);else if(action==="next"&&m==="POST")r.next(Date.now());else if(action==="ack"&&m==="POST")r.ack(input.lineId,Date.now());else if(action!=="state"||m!=="GET")throw fail("Method not allowed",405);
const pending=advance(r);
if(pending&&r.inflight!==pending.id){r.inflight=pending.id;r.generationStarted=Date.now();return {generate:pending,context:r};}if(pending&&Date.now()-r.generationStarted>15000){r.resolve(pending.id,"Φίλε μου, συνεχίζουμε.","mock-fallback",Date.now());}return {state:r.view(true)};});
if(result.generate){const p=result.generate;const line=await driverLine(p.kind,result.context);const view=await mutate(code,r=>{r.resolve(p.id,line.text,line.source,Date.now());return r.view(true);});return send(res,200,view);}
return send(res,action==="join"?201:200,result.state&&!result.playerToken?result.state:result);
}catch(e){const body=destinationErrorBody(e);if(body)return send(res,400,body);return send(res,e.status||500,{error:e.status?e.message:"Το αίτημα απέτυχε. Έλεγξε την αποθήκευση και τις ρυθμίσεις του project."});}}
