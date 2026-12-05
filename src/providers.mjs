// Provider adapters. All secret keys remain on the Node server.
import {createDriverAgent} from "./driver/agent.mjs";
import {openAIChat} from "./driver/llm.mjs";
import {fallbackText} from "./driver/fallback.mjs";
import {fetchRoute} from "./supabase.mjs";
import {readFileSync} from "node:fs";
import {DestinationError,parseDestination,buildCustomRoute} from "./destination.mjs";
import {MAX_STOPS,parseStops,parseSelection,pickStops,routeWithStops} from "./stops.mjs";
const env=process.env;
const destinations=[
 {id:"monastiraki",name:"Μοναστηράκι",coord:[23.7257,37.9763]},
 {id:"syntagma",name:"Πλατεία Συντάγματος",coord:[23.7348,37.9755]},
 {id:"omonia",name:"Πλατεία Ομονοίας",coord:[23.7281,37.9842]}
];
export {destinations};
const waypointList=[
 {id:"p1",name:"Κέντρο Αθήνας",coord:[23.7358,37.9792],category:"neighborhood"},
 {id:"p2",name:"Περιοχή Πανεπιστημίου",coord:[23.7335,37.9820],category:"neighborhood"},
 {id:"p3",name:"Ιστορικό κέντρο",coord:[23.7287,37.9802],category:"neighborhood"}
];
const cleanCoord=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&x>=23.65&&x<=23.85&&y>=37.90&&y<=38.05;
const originConfigured=Boolean(env.AUA_ORIGIN_LNG&&env.AUA_ORIGIN_LAT&&cleanCoord(Number(env.AUA_ORIGIN_LNG),Number(env.AUA_ORIGIN_LAT)));
const origin=originConfigured?[Number(env.AUA_ORIGIN_LNG),Number(env.AUA_ORIGIN_LAT)]:[23.7370,37.9770];
export const config=()=>({destinations,originLabel:originConfigured?"Παραλαβή: SuiHub":"Ενδεικτική παραλαβή στο κέντρο της Αθήνας — ορίστε τις συντεταγμένες του SuiHub",mapboxToken:env.MAPBOX_PUBLIC_TOKEN?.startsWith("pk.")?env.MAPBOX_PUBLIC_TOKEN:"",llmConfigured:!!env.OPENAI_API_KEY,ttsConfigured:!!(env.ELEVENLABS_API_KEY&&env.ELEVENLABS_DRIVER_VOICE_ID),hostCodeRequired:!!env.HOST_ACCESS_CODE});
// Supabase `routes` row ({lat,lng} objects, routeProgress as a fraction of distance) -> the app's route ([lng,lat] arrays, `coord`, `progress`).
// Throws on anything malformed so the caller can fall back. Review text is individual customers' claims, never facts.
const lngLat=p=>{const c=[Number(p?.lng),Number(p?.lat)];if(!cleanCoord(c[0],c[1]))throw Error("coordinate outside Athens");return c;};
const short=(v,n)=>String(v??"").replace(/\s+/g," ").trim().slice(0,n);
export function routeFromSupabase(row){
 const geometry=row.geometry.map(lngLat);if(geometry.length<2)throw Error("geometry too short");
 // The frontend places the taxi by geometry index (pointAt in public/app.js), so convert the distance fraction to an index fraction.
 const cum=[0];for(let i=1;i<geometry.length;i++)cum.push(cum[i-1]+Math.hypot((geometry[i][0]-geometry[i-1][0])*Math.cos(geometry[i][1]*Math.PI/180),geometry[i][1]-geometry[i-1][1]));
 const total=cum[cum.length-1];if(!(total>0))throw Error("empty geometry");
 const byIndex=f=>{const d=f*total;let i=1;while(i<cum.length-1&&cum[i]<d)i++;const seg=cum[i]-cum[i-1];return (i-1+(seg?(d-cum[i-1])/seg:0))/(geometry.length-1);};
 let previous=0;
 const pois=row.pois.map(p=>{
  const f=Number(p.routeProgress);if(!(f>0&&f<1)||f<previous)throw Error("invalid POI progress");previous=f;
  const picks=(Array.isArray(p.picks)?p.picks:[]).slice(0,5).map(k=>({quote:short(k.quote,240),hook:short(k.hook,120),funny:k.funny,stars:k.stars}));
  // The driver passes reviews on as "someone told me", so stored "A reviewer wrote:" notes are reworded the same way.
  const notes=(Array.isArray(p.verifiedContext)&&p.verifiedContext.length?p.verifiedContext:picks.map(k=>"A reviewer wrote: "+k.quote)).map(n=>String(n??"").replace(/^\s*a reviewer wrote:\s*/i,"Someone told me: "));
  return {id:String(p.id),name:short(p.name,80),coord:lngLat(p.location),category:short(p.category,40),progress:byIndex(f),address:short(p.address,160),image_url:typeof p.image_url==="string"&&p.image_url.startsWith("https://")?p.image_url:"",picks,context:notes.slice(0,3).map(n=>short(n,220)).join("\n")};
 });
 if(!pois.length||!pois[0].name)throw Error("no POIs");
 return {origin:lngLat(row.origin),destination:{id:String(row.id),name:short(row.meta?.destination_name||row.destination?.name,80)||"Σύνταγμα",coord:lngLat(row.destination)},geometry,pois,source:"supabase"};
}
// stops (optional): keep only n of the route's stops (src/stops.mjs: the n best, or the ride's rotation `sel`), the same ones the driver talks at.
const trim=(row,stops,sel)=>stops==null?row:routeWithStops(row,stops,sel);
async function supabaseRoute(stops,sel){
 if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY)return null;
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),4000);
 try{const row=await fetchRoute(env.AUA_ROUTE_ID||"suihub-parliament-v1",abort.signal);if(!row)throw Error("route not found");return routeFromSupabase(trim(row,stops,sel));}
 catch(e){console.warn("Supabase route unavailable, using the built-in route: "+(abort.signal.aborted?"timeout":e?.message||"error"));return null;}
 finally{clearTimeout(timer);}
}
// The real route shipped in the repo (same shape as the Supabase row), used when Supabase is not configured.
export function builtinRoute(stops,sel=null){
 try{return {...routeFromSupabase(trim(JSON.parse(readFileSync(new URL("../data/routes/suihub_to_parliament.json",import.meta.url),"utf8")),stops,sel)),source:"builtin"};}
 catch(e){console.warn("Built-in route unavailable: "+(e?.message||"error"));return null;}
}
// With a rotation `sel` the builder is asked for every stop the road fits, and n of them are picked (the same way src/driver/http.mjs does).
async function customRoute(dest,stops,sel){
 const d=await parseDestination(dest),raw=await buildCustomRoute(d,{stops:sel?MAX_STOPS:stops});let route;
 try{route=routeFromSupabase(routeWithStops(raw,stops,sel));}catch(e){console.warn("Custom route unusable: "+(e?.message||"error"));throw new DestinationError("no_route");}
 return {...route,destination:{id:d.id,name:d.name,coord:route.destination.coord},source:"custom"};
}
// The route for a ride: a preset id or a custom {lat,lng,name}. stops: what the booker asked for (parseStops: 1..10,
// default 4). The route holds exactly the stops the driver talks at; a short custom road may fit fewer.
// seed/avoid (optional, src/stops.mjs parseSelection): the ride's rotation, so consecutive rides get other stops;
// without them the n best stops, as before. Every request of one ride must send the same values.
export async function makeRoute(destinationId,{stops,seed,avoid}={}){
 const n=parseStops(stops),sel=parseSelection({seed,avoid});
 if(destinationId!==null&&typeof destinationId==="object")return customRoute(destinationId,n,sel);
 const destination=destinations.find(d=>d.id===destinationId);if(!destination)throw new DestinationError("invalid_destination");
 const stored=await supabaseRoute(n,sel);if(stored)return stored;
 const local=builtinRoute(n,sel);if(local)return local;
 const cut=list=>sel?pickStops(list,n,sel):list.slice(0,n);
 const coords=[origin,...waypointList.map(p=>p.coord),destination.coord];
 const fixture={origin:coords[0],destination,geometry:coords,pois:cut(waypointList.map((p,i)=>({...p,progress:(i+1)/(coords.length-1)}))),source:"fixture"};
 const token=env.MAPBOX_SERVER_TOKEN||env.MAPBOX_PUBLIC_TOKEN;if(!token)return fixture;
 try{
  const path=coords.map(c=>c.join(",")).join(";");
  const q=new URLSearchParams({geometries:"geojson",overview:"full",access_token:token});
  const response=await fetch("https://api.mapbox.com/directions/v5/mapbox/driving/"+path+"?"+q,{signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error("Directions unavailable");const json=await response.json();const g=json.routes?.[0]?.geometry?.coordinates;if(!Array.isArray(g)||g.length<5)throw Error("No route");
  let previous=0;
  const pois=waypointList.map((p,i)=>{let nearest=previous+1,best=Infinity;const limit=g.length-1-(waypointList.length-i);for(let n=previous+1;n<=limit;n++){const d=(g[n][0]-p.coord[0])**2+(g[n][1]-p.coord[1])**2;if(d<best){best=d;nearest=n;}}previous=nearest;return {...p,progress:nearest/(g.length-1)};});
  if(pois.some(p=>p.progress<=0||p.progress>=1))throw Error("Invalid waypoint order");
  return {...fixture,geometry:g,pois:cut(pois),source:"mapbox"};
 }catch{return fixture;}
}
// Driver dialogue is produced by the driver agent (src/driver/agent.mjs, workstream C).
// The driver uses gpt-6-luna: natural Greek and fast (~2 s per line; gpt-6.2-astra is a bit better but ~3x slower).
// DRIVER_MODEL (story, stops) and DRIVER_FAST_MODEL (replies to the passenger) override it.
// ElevenLabs request: Greek text; models that support language enforcement (v2.5 Turbo/Flash, v3) are told it is Greek.
// The driver gets livelier settings than the ElevenLabs defaults (less monotone, more character);
// ELEVENLABS_DRIVER_SETTINGS (JSON, e.g. {"stability":0.3,"style":0.5}) overrides them.
const driverSettings=()=>{let extra={};try{extra=JSON.parse(env.ELEVENLABS_DRIVER_SETTINGS||"{}");}catch{/* keep defaults */}return {stability:0.4,similarity_boost:0.8,style:0.35,use_speaker_boost:true,...extra};};
// Greek writes "?" as ";" but ElevenLabs reads it as a semicolon (no rising tone), so a ";" ending a Greek question becomes "?" for TTS only.
// One character for one, so the length is kept; ttsBody's respelling and breaks change it, and nothing maps the alignment back onto line.text.
const GREEK_Q=/(?<=[\u0370-\u03FF\u1F00-\u1FFF][»"'”’)\]}›…]*)[;\u037E](?=[\s»"'”’)\]}›]|$)/g;
export const ttsText=text=>String(text??"").replace(GREEK_Q,"?");
// Names the Greek voice should say the Greek way, in the request only; captions keep the Latin spelling. A question ending on one
// then ends on a Greek word, so it still gets its "?" («Τι έκανες στο SuiHub;» is sent as «Τι έκανες στο Σούι Χαμπ?»).
const SPOKEN=[[/\bSui\s?Hub\b/gi,"Σούι Χαμπ"]];
const spoken=text=>SPOKEN.reduce((t,[from,to])=>t.replace(from,to),String(text??""));
// The driver voice barely pauses at a full stop, so in the request only (never in line.text) each sentence end that is not the last
// gets a <break>: ELEVENLABS_SENTENCE_BREAK seconds (default 0.4, max 3, 0 turns it off), at most 6 per request (more make the voice
// unstable). Only the v2/v2.5 models support break tags; v3 and later read them aloud or ignore them.
const BREAK_MODELS=/^eleven_(multilingual_v2|turbo_v2|turbo_v2_5|flash_v2|flash_v2_5)$/,MAX_BREAKS=6;
const sentenceBreak=()=>{const s=Number(env.ELEVENLABS_SENTENCE_BREAK||0.4);return Number.isNaN(s)?0.4:Math.min(3,Math.max(0,s));};
const withBreaks=(text,seconds)=>{let n=0;return text.replace(/[.!?…]+[»"'”’)]*(?=\s+\S)/g,end=>++n<=MAX_BREAKS?end+` <break time="${seconds}s" />`:end);};
export const ttsBody=(text,role)=>{const model=(env.ELEVENLABS_MODEL_ID||"").trim()||"eleven_multilingual_v2",pause=role==="driver"&&BREAK_MODELS.test(model)?sentenceBreak():0;const said=ttsText(spoken(text));return {text:pause?withBreaks(said,pause):said,model_id:model,...(/_v2_5$|^eleven_v3/.test(model)?{language_code:"el"}:{}),...(role==="driver"?{voice_settings:driverSettings()}:{})};};
export const driverAgent=createDriverAgent({
 complete:openAIChat({apiKey:env.OPENAI_API_KEY,model:env.DRIVER_MODEL||"gpt-6-luna",timeoutMs:20000}),
 completeFast:openAIChat({apiKey:env.OPENAI_API_KEY,model:env.DRIVER_FAST_MODEL||"gpt-6-luna",timeoutMs:12000}),
 logger:console});
export function fallbackLine(kind,room){return fallbackText(kind,{placeName:kind==="poi"?room?.route?.pois?.[room.index]?.name:null,seed:room?.index??0,destination:room?.route?.destination?.name??null,customDestination:room?.route?.source==="custom"});}
export async function driverLine(kind,room){
 // During "answer" the room index has already moved past the POI the question was asked at.
 const poiIndex=kind==="answer"?room.index-1:room.index;
 const poi=kind==="poi"||kind==="answer"?room.route.pois[poiIndex]??null:null;
 const line=await driverAgent.generate({kind,place:poi,comments:kind==="poi"?(poi?.picks??poi?.comments??poi?.reviews??[]):[],question:kind==="answer"?room.selected?.text:null,destination:room.route.destination?.name??null,customDestination:room.route?.source==="custom",recent:room.previous.slice(-4).map(p=>(p.kind==="passenger"?"Επιβάτης: ":"Οδηγός: ")+p.text),seed:room.index});
 return {text:line.text,source:line.source==="llm"?"openai":line.source==="mock"?"mock":"mock-fallback",contextType:line.contextType,usedCommentIds:line.usedCommentIds};
}
export async function speech(line, timed = false){
 const voice=line.role==="passenger"?env.ELEVENLABS_PASSENGER_VOICE_ID:env.ELEVENLABS_DRIVER_VOICE_ID;
 if(!voice||!env.ELEVENLABS_API_KEY)return null;
 try{const res=await fetch("https://api.elevenlabs.io/v1/text-to-speech/"+encodeURIComponent(voice)+(timed ? "/with-timestamps" : "")+"?output_format=mp3_44100_128",{method:"POST",headers:{"xi-api-key":env.ELEVENLABS_API_KEY,"Content-Type":"application/json"},body:JSON.stringify(ttsBody(line.text,line.role)),signal:AbortSignal.timeout(10000)});if(!res.ok)return null;return timed ? await res.json() : Buffer.from(await res.arrayBuffer());}catch{return null;}
}
