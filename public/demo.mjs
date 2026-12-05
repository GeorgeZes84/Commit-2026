import {Room} from "./room.mjs";
let room,chosen={destinationId:"syntagma"}; // what the server needs to rebuild this ride: a preset id or the custom {lat,lng,name}, the stop count and the stop rotation
// The booker's stop count (1..10, default 4); the server validates it again. /api/route returns exactly that many stops
// (or fewer that fit), and /api/line gets the same count so its stop index points at the same place.
const stopCount=v=>{const n=v==null||v===""?NaN:Number(v);return Number.isInteger(n)?Math.min(10,Math.max(1,n)):4;};
// The ride's stop rotation (public/rotation.mjs): seed and recent stop ids, sent unchanged to /api/route and every
// /api/line so they pick the same stops (src/stops.mjs validates them again). Missing ones are left out.
const rotationOf=d=>({...(Number.isInteger(d?.seed)&&d.seed>=0?{seed:d.seed}:{}),...(Array.isArray(d?.avoid)&&d.avoid.some(x=>typeof x==="string")?{avoid:d.avoid.filter(x=>typeof x==="string")}:{})});
const rotationQuery=r=>({...(r.seed!=null?{seed:String(r.seed)}:{}),...(r.avoid?{avoid:r.avoid.join(",")}:{})});
const DEST_CODES=["out_of_zone","off_road","no_route","too_short","invalid_destination"];
const ROUTE_DOWN="Η διαδρομή δεν είναι διαθέσιμη αυτή τη στιγμή. Δοκίμασε ξανά.";
const code="DEMO";
const coords=[{name:"Κέντρο Αθήνας",coord:[23.7358,37.9792]},{name:"Περιοχή Πανεπιστημίου",coord:[23.7335,37.9820]},{name:"Ιστορικό κέντρο",coord:[23.7287,37.9802]}];
const destinations=[{id:"monastiraki",name:"Μοναστηράκι",coord:[23.7257,37.9763]},{id:"syntagma",name:"Πλατεία Συντάγματος",coord:[23.7348,37.9755]},{id:"omonia",name:"Πλατεία Ομονοίας",coord:[23.7281,37.9842]}];
export function line(kind,r){if(kind==="intro")return "Από το SuiHub; Hackathon; Άσ' τα, αρχηγέ. Στην εποχή μου, όταν κάτι χαλούσε, το φτιάχναμε. Τώρα το λέτε startup. Κάτσε άνετα, ξέρω εγώ τον δρόμο.";if(kind==="poi"&&r.route.pois[r.index]?.name&&r.route.source!=="demo")return "Εδώ είναι το «"+r.route.pois[r.index].name+"». "+["Όλοι βιάζονται και κανείς δεν ξέρει πού πάει, μεγάλε.","Ο χάρτης λέει στρίψε αριστερά. Εγώ κάνω πιάτσα εδώ τριάντα χρόνια, ρε συ.","Δεν είναι παράκαμψη αυτό, φίλε μου. Κόβω από μέσα, είναι πολιτιστική εκπαίδευση."][r.index%3];if(kind==="poi")return ["Βλέπεις αυτή τη γειτονιά, μεγάλε; Όλοι βιάζονται και κανείς δεν ξέρει πού πάει.","Ο χάρτης λέει στρίψε αριστερά. Εγώ κάνω πιάτσα εδώ τριάντα χρόνια, ρε συ. Ο χάρτης μένει εδώ τρία updates.","Δεν είναι παράκαμψη αυτό, φίλε μου. Κόβω από μέσα, είναι πολιτιστική εκπαίδευση."][r.index%3];if(kind==="answer")return "Καλή ερώτηση, λεβέντη. Θα σου εξηγούσα, αλλά θα καθόμασταν εδώ μέχρι αύριο και το ρολόι γράφει. Άντε, συνεχίζουμε!";if(r.route.source==="custom"&&r.route.destination?.name)return "Φτάσαμε στον προορισμό σου, «"+r.route.destination.name+"», αρχηγέ! Η γραφική διαδρομή είναι δώρο, η κούρσα όχι. Πέντε αστέρια, παρακαλώ.";return "Φτάσαμε, αρχηγέ! Η γραφική διαδρομή είναι δώρο, η κούρσα όχι. Πέντε αστέρια, παρακαλώ. Τα τέσσερα είναι προσωπική προσβολή.";}
const generating=new WeakSet();
function pump(accessCode){
 const current=room;
 const now=Date.now();
 current.tick(now);
 const pending=current.pending;
 if(!pending||generating.has(pending))return;
 if(accessCode==null){
   current.resolve(pending.id,line(pending.kind,current),"mock",now);
   return;
 }
 generating.add(pending);
 if(pending.kind==="answer")generateAnswer(current,pending,accessCode);
 else generateLine(current,pending,accessCode);
}
// Intro, stop and arrival lines from the real stop's reviews; canned line if the model is unavailable.
async function generateLine(current,pending,accessCode){
 let text=line(pending.kind,current),source="mock-fallback";
 try{
   const response=await fetch("/api/line",{method:"POST",headers:{"Content-Type":"application/json"},
     body:JSON.stringify({accessCode,kind:pending.kind,index:current.index,...chosen,recent:current.previous.slice(-4)}),
     signal:AbortSignal.timeout(15000)});
   if(response.ok){const result=await response.json();if(result.text){text=result.text;source=result.source||"openai";}}
 }catch{/* keep the canned line */}
 current.resolve(pending.id,text,source,Date.now());
}
async function realRoute(destinationId,stops,rotation={}){
 try{
   const response=await fetch("/api/route?"+new URLSearchParams({destinationId,stops:String(stops),...rotationQuery(rotation)}),{signal:AbortSignal.timeout(8000)});
   if(!response.ok)return null;
   const route=await response.json();
   return Array.isArray(route?.pois)&&route.pois.length&&Array.isArray(route.geometry)?route:null;
 }catch{return null;}
}
// Custom destination: the server builds the route; never fall back to the schematic one (it would not match the pick).
async function customRoute({lat,lng,name},stops,rotation={}){
 let response;
 try{response=await fetch("/api/route?"+new URLSearchParams({lat:String(lat),lng:String(lng),name:String(name??""),stops:String(stops),...rotationQuery(rotation)}),{signal:AbortSignal.timeout(10000)});}
 catch{throw Error(ROUTE_DOWN);}
 const body=await response.json().catch(()=>({}));
 if(!response.ok){const message=body?.message||(typeof body?.error==="string"&&body.error.includes(" ")?body.error:"")||ROUTE_DOWN;throw Object.assign(Error(message),response.status===400&&DEST_CODES.includes(body?.error)?{code:body.error}:{});}
 if(!(Array.isArray(body?.pois)&&body.pois.length&&Array.isArray(body.geometry)&&body.destination))throw Error(ROUTE_DOWN);
 return body;
}
export function resetDemo(){room=undefined;chosen={destinationId:"syntagma"};}
async function generateAnswer(current,pending,accessCode){
 let text="Για ξαναπές το, κόπηκε η σύνδεσή μου.",source="mock-fallback";
 try{
   const response=await fetch("/api/reply",{method:"POST",headers:{"Content-Type":"application/json"},
     body:JSON.stringify({accessCode,question:current.selected.text,...chosen,recent:current.previous.slice(-4)}),
     signal:AbortSignal.timeout(12000)});
   if(response.ok){
     const result=await response.json();
     if(result.source==="openai"&&result.text){text=result.text;source=result.source;}
   }
 }catch{/* The ride continues if the provider is unavailable. */}
 current.resolve(pending.id,text,source,Date.now());
}
export async function demoApi(path,data,accessCode=null){if(path==="/api/rooms"&&data?.destination&&typeof data.destination==="object"){const {lat,lng,name}=data.destination,stops=stopCount(data.stops),rotation=rotationOf(data);const route=await customRoute({lat,lng,name},stops,rotation);chosen={destination:{lat,lng,name},stops,...rotation};room=new Room(code,"demo",route);room.addPlayer("demo",data.name||"Επισκέπτης");return {code,hostToken:"demo",joinUrl:"",qr:"",state:room.view(true)};}if(path==="/api/rooms"){const d=destinations.find(d=>d.id===data.destinationId);if(!d)throw Error("Διάλεξε προορισμό");const origin=[23.737,37.977],geometry=[origin,...coords.map(p=>p.coord),d.coord],stops=stopCount(data.stops),rotation=rotationOf(data);chosen={destinationId:d.id,stops,...rotation};const route=await realRoute(d.id,stops,rotation)||{origin,destination:d,geometry,pois:coords.map((p,i)=>({...p,id:"p"+i,category:"neighborhood",progress:(i+1)/(geometry.length-1)})).slice(0,stops),source:"demo"};room=new Room(code,"demo",route);room.addPlayer("demo",data.name||"Επισκέπτης");return {code,hostToken:"demo",joinUrl:"",qr:"",state:room.view(true)};}if(!room)throw Error("Ξεκίνα πρώτα μια δοκιμαστική διαδρομή");pump(accessCode);const action=path.split("/").pop();if(action==="start")room.start(Date.now());else if(action==="ack")room.ack(data.lineId,Date.now());else if(action==="select")room.select(data.id);else if(action==="next")room.next(Date.now());else if(action==="question"){const q=room.submit("demo",data.windowId,String(data.text).trim().slice(0,180),Date.now());room.select(q);}else if(action!=="state")throw Error("Δεν έχει ρυθμιστεί κοινόχρηστη αποθήκευση");pump(accessCode);return room.view(true,"demo");}
