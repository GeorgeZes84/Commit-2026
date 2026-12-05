// Custom taxi destinations: validation, name cleaning, error codes. The zone (src/geo) and route builder (src/route) load lazily.
export const DEST_CODES=["out_of_zone","off_road","no_route","too_short","invalid_destination"];
export const MAX_NAME_CHARS=60;
export const DEFAULT_NAME="Προορισμός";
const MESSAGES={
 out_of_zone:"Ο προορισμός είναι εκτός ζώνης: διάλεξε σημείο έως 1,5 χλμ. από το SuiHub.",
 off_road:"Δεν υπάρχει δρόμος κοντά σε αυτό το σημείο· διάλεξε κάπου αλλού.",
 no_route:"Δεν βρέθηκε διαδρομή ως εκεί.",
 too_short:"Ο προορισμός είναι πολύ κοντά στο SuiHub· διάλεξε κάτι πιο μακριά.",
 invalid_destination:"Μη έγκυρος προορισμός."
};
export class DestinationError extends Error{constructor(code,message=MESSAGES[code]){super(message);this.name="DestinationError";this.code=code;this.status=400;}}
export const destinationErrorBody=e=>DEST_CODES.includes(e?.code)?{error:e.code,message:MESSAGES[e.code]}:null;
export function cleanName(v){
 if(typeof v!=="string")return "";
 const s=v.normalize("NFC").replace(/[\s\p{Zl}\p{Zp}]/gu," ").replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu,"").replace(/[<>{}`]/g,"").replace(/ +/g," ").trim();
 return Array.from(s).slice(0,MAX_NAME_CHARS).join("").trim();
}
let override={},cachedZone=null;
export function setGeoDeps({zone,buildRoute,importZone}={}){override={zone,buildRoute,importZone};cachedZone=null;}
export async function loadZone(){if(override.zone)return override.zone;if(cachedZone)return cachedZone;try{return cachedZone=await(override.importZone||(()=>import("./geo/zone.mjs")))();}catch(e){throw unavailable(e);}}
export async function zoneInfo(){const z=await loadZone();return {center:z.CENTER,radiusM:z.RADIUS_M};}
// For /api/config: the zone, or null (warned once) when the geo module is unavailable; the frontend then uses its default zone.
let zoneWarned=false;
export async function zoneInfoOrNull(){try{return await zoneInfo();}catch(e){if(!zoneWarned){zoneWarned=true;console.warn("Zone unavailable for /api/config: "+(e?.message||"error"));}return null;}}
const num=v=>(typeof v==="number"||(typeof v==="string"&&v.trim()!==""))?Number(v):NaN;
export async function parseDestination(input){
 if(input===null||typeof input!=="object")throw new DestinationError("invalid_destination");
 const lat=num(input.lat),lng=num(input.lng);
 if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)throw new DestinationError("invalid_destination");
 const lat5=Math.round(lat*1e5)/1e5,lng5=Math.round(lng*1e5)/1e5;
 const zone=await loadZone();
 if(!zone.inZone([lng5,lat5]))throw new DestinationError("out_of_zone");
 return {id:`custom:${lat5.toFixed(5)},${lng5.toFixed(5)}`,name:cleanName(input.name)||DEFAULT_NAME,coord:[lng5,lat5]};
}
function unavailable(cause){console.error("Custom destination module unavailable:",cause);return Object.assign(Error("Η διαδρομή δεν είναι διαθέσιμη αυτή τη στιγμή."),{status:503});}
// stops: the most stops the rider wants (1..10); the builder gives fewer when the road is short. Omitted: up to 10.
export async function buildCustomRoute(dest,{stops}={}){
 let build=override.buildRoute;
 if(!build){try{build=(await import("./route/builder.mjs")).buildRoute;}catch(e){throw unavailable(e);}}
 try{return await build({coord:dest.coord,name:dest.name,id:dest.id,...(stops!=null?{maxStops:stops}:{})});}
 catch(e){if(DEST_CODES.includes(e?.code))throw new DestinationError(e.code);throw unavailable(e);}
}
