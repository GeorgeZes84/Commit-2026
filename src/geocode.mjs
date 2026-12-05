// Address search limited to the SuiHub zone. Mapbox when a token is set, else Nominatim (also when Mapbox fails or finds nothing in the zone); results cached in memory.
import {cleanName,loadZone} from "./destination.mjs";
// Nominatim policy: at most one request per second per application, so the gate is shared by every geocoder in the process.
const sharedGate={last:-Infinity};
const TTL=600000,MAX_CACHE=200,HEADERS={"User-Agent":"aua-taxi",Accept:"application/json"};
// HTTP answer for a geocoder failure: 429 when the Nominatim gate refused, else 502.
export function geocodeErrorResponse(e){
 if(e?.status===429)return {status:429,body:{error:"geocode_busy",message:"Πολλές αναζητήσεις μαζί· δοκίμασε ξανά σε λίγο."}};
 return {status:502,body:{error:"geocode_unavailable",message:"Η αναζήτηση διεύθυνσης δεν είναι διαθέσιμη τώρα."}};
}
// A house result has no name: build "street number" from the address details, else from the first two display_name parts.
const nominatimName=i=>{
 if(i.name)return i.name;
 const a=i.address||{},built=[a.road,a.house_number].filter(Boolean).join(" ");if(built)return built;
 const parts=String(i.display_name??"").split(",").map(x=>x.trim());
 return /^\d+$/.test(parts[0])&&parts[1]?parts[1]+" "+parts[0]:parts[0];
};
export function createGeocoder({fetch=globalThis.fetch,env=process.env,now=Date.now,timeoutMs=3000,minIntervalMs=1000,gate=sharedGate}={}){
 const cache=new Map(),inflight=new Map();
 const getJson=async url=>{const r=await fetch(url,{headers:HEADERS,signal:AbortSignal.timeout(timeoutMs)});if(!r.ok)throw Error("geocoder "+r.status);return r.json();};
 const lookup=async(q,key)=>{
  const zone=await loadZone(),[lng,lat]=zone.CENTER,dLat=zone.RADIUS_M/111320,dLng=zone.RADIUS_M/(111320*Math.cos(lat*Math.PI/180));
  const [minLng,minLat,maxLng,maxLat]=[lng-dLng,lat-dLat,lng+dLng,lat+dLat];
  const mapbox=async()=>{const token=env.MAPBOX_SERVER_TOKEN||env.MAPBOX_PUBLIC_TOKEN;if(!token)return null;
   const qs=new URLSearchParams({proximity:lng+","+lat,bbox:[minLng,minLat,maxLng,maxLat].join(","),limit:"10",language:"el",country:"gr",types:"poi,address,neighborhood,locality,place",access_token:token});
   const j=await getJson("https://api.mapbox.com/geocoding/v5/mapbox.places/"+encodeURIComponent(q)+".json?"+qs);
   return (j.features||[]).map(f=>({name:f.address?f.text+" "+f.address:f.text,lng:Number(f.center?.[0]),lat:Number(f.center?.[1])}));};
  const nominatim=async()=>{
   const t=now(),d=t-gate.last;if(d>=0&&d<minIntervalMs)throw Object.assign(Error("geocode busy"),{status:429,code:"geocode_busy"});gate.last=t;
   const qs=new URLSearchParams({format:"jsonv2",q,viewbox:[minLng,maxLat,maxLng,minLat].join(","),bounded:"1",addressdetails:"1",limit:"10","accept-language":"el"});
   const j=await getJson("https://nominatim.openstreetmap.org/search?"+qs);
   return (Array.isArray(j)?j:[]).map(i=>({name:nominatimName(i),lat:Number(i.lat),lng:Number(i.lon)}));};
  const inZone=raw=>{const seen=new Set(),results=[];
   for(const x of raw){
    const name=cleanName(x.name);if(!name||!Number.isFinite(x.lat)||!Number.isFinite(x.lng))continue;
    const la=Math.round(x.lat*1e5)/1e5,ln=Math.round(x.lng*1e5)/1e5;if(!zone.inZone([ln,la]))continue;
    const k=name+"|"+la+"|"+ln;if(seen.has(k))continue;seen.add(k);results.push({name,lat:la,lng:ln});if(results.length>=5)break;
   }
   return results;};
  let raw=null,results=null,mapboxOk=false;
  // Logs only the HTTP status or error name: never the URL (it carries the token) or the query.
  try{raw=await mapbox();mapboxOk=raw!==null;}catch(e){raw=null;const s=/^geocoder (\d+)$/.exec(e?.message||"");console.warn("Mapbox geocoding failed ("+(s?"HTTP "+s[1]:String(e?.name||"error").slice(0,40))+"), using Nominatim");}
  if(raw)results=inZone(raw);
  if(!raw){try{results=inZone(await nominatim());}catch(e){if(e?.code==="geocode_busy")throw e;throw Object.assign(Error("geocode unavailable"),{status:502,code:"geocode_unavailable"});}}
  else if(!results.length){
   // Mapbox answered but knows nothing in the zone (it misses some landmarks): ask Nominatim too. Its busy or failed answer is not an error, and the empty result is not cached.
   try{results=inZone(await nominatim());}catch{return [];}
  }
  if(cache.size>=MAX_CACHE&&!cache.has(key))cache.delete(cache.keys().next().value);
  cache.delete(key);cache.set(key,{at:now(),results});
  return results;
 };
 return function geocode(q){
  q=Array.from(String(q??"").replace(/\s+/g," ").trim()).slice(0,100).join("");if(q.length<2)return Promise.resolve([]);
  const key=q.toLowerCase(),hit=cache.get(key);if(hit&&now()-hit.at<TTL)return Promise.resolve(hit.results);
  if(inflight.has(key))return inflight.get(key);
  const p=lookup(q,key).finally(()=>inflight.delete(key));inflight.set(key,p);return p;
 };
}
