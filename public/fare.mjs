// The joke receipt shown on arrival. This file also holds the map/zone geometry helpers (below). Built only from the route and the ride, so everyone in the room sees the same bill.
// Amounts are in cents. Nothing here is a real Athens tariff, and the dialog says so.
const R=6371;
const rad=d=>d*Math.PI/180;
export function km(a,b){
 const dLat=rad(b[1]-a[1]),dLng=rad(b[0]-a[0]);
 const h=Math.sin(dLat/2)**2+Math.cos(rad(a[1]))*Math.cos(rad(b[1]))*Math.sin(dLng/2)**2;
 return 2*R*Math.asin(Math.sqrt(h));
}
export function routeKm(geometry){let total=0;for(let i=1;i<geometry.length;i++)total+=km(geometry[i-1],geometry[i]);return total;}
const FLAG=350,PER_KM=90,SCENIC_PER_KM=160,TOUR_PER_STOP=120,ADVICE_PER_ANSWER=200;
const one=x=>x.toFixed(1).replace(".",",");
export function buildFare(route,{answers=0}={}){
 const g=Array.isArray(route?.geometry)&&route.geometry.length>1?route.geometry:[route?.origin,route?.destination?.coord].filter(Boolean);
 const driven=g.length>1?routeKm(g):0;
 const direct=g.length>1?km(g[0],g[g.length-1]):0;
 // Scenic detour: at least a kilometre, because Kostas always finds one.
 const detour=Math.max(1,driven-direct);
 const stops=Array.isArray(route?.pois)?route.pois.length:0;
 const items=[
  {label:"Πτώση σημαίας",cents:FLAG},
  {label:"Διαδρομή · "+one(driven)+" χλμ",cents:Math.round(driven*PER_KM)},
  {label:"Γραφική παράκαμψη · +"+one(detour)+" χλμ «για να δεις την πόλη»",cents:Math.round(detour*SCENIC_PER_KM)},
  stops?{label:"Ξενάγηση που δεν ζήτησες · "+stops+(stops===1?" στάση":" στάσεις"),cents:stops*TOUR_PER_STOP}:null,
  answers>0?{label:"Συμβουλές ζωής · "+answers+(answers===1?" απάντηση":" απαντήσεις"),cents:answers*ADVICE_PER_ANSWER}:{label:"Ύποπτη σιωπή επιβατών",cents:100},
  {label:"Κλιματισμός (ανοιχτό παράθυρο)",cents:250},
  {label:"Νταλάρας στο ραδιόφωνο, χωρίς αίτημα",cents:180},
  {label:"Αποσκευές: καμία, αλλά υπήρχε χώρος",cents:150},
  {label:"Χρέωση «ξέρω εγώ τον δρόμο»",cents:300},
  {label:"Έκπτωση φιλίας",cents:-20}
 ].filter(Boolean);
 const total=items.reduce((s,i)=>s+i.cents,0);
 const honest=FLAG+Math.round(direct*PER_KM);
 return {items,total,honest,drivenKm:driven,directKm:direct};
}
export const euros=cents=>new Intl.NumberFormat("el-GR",{style:"currency",currency:"EUR"}).format(cents/100);
// Reasons the card machine does not work today. Cycled by the "pay by card" button.
export const cardExcuses=[
 "Το POS δεν πιάνει σήμα εδώ. Ούτε στη Σόλωνος, ούτε πουθενά.",
 "Το μηχάνημα είναι στο συνεργείο από το 2019.",
 "Κάρτα; Τι είναι, δάνειο; Μετρητά, φίλε μου.",
 "Μόλις χάλασε. Τώρα. Μπροστά στα μάτια σου.",
 "Κάρτα δέχομαι μόνο για ποσά πάνω από 500 ευρώ. Λυπάμαι."
];

// ---- Map and zone geometry for the destination picker and the ride map (pure, no DOM). Coordinates are [lng, lat]. ----
export const DEFAULT_ZONE={center:[23.729095,37.978615],radiusM:1500};
// Bounds of public/img/athens-map.webp.
export const IMAGE_BOUNDS={west:23.718,east:23.743,south:37.975,north:37.988};
const ok=n=>typeof n==="number"&&Number.isFinite(n);
const okCoord=c=>Array.isArray(c)&&ok(c[0])&&ok(c[1]);
export const zoneFrom=cfg=>{const z=cfg?.zone;return okCoord(z?.center)&&ok(z.radiusM)&&z.radiusM>0?{center:[z.center[0],z.center[1]],radiusM:z.radiusM}:DEFAULT_ZONE;};
export const distanceM=(a,b)=>km(a,b)*1000;
export const inZone=(coord,zone=DEFAULT_ZONE)=>okCoord(coord)&&distanceM(coord,zone.center)<=zone.radiusM;
const degLat=m=>m/1000/6371*180/Math.PI;
export function zoneBBox(zone=DEFAULT_ZONE){const [lng,lat]=zone.center,dLat=degLat(zone.radiusM),dLng=dLat/Math.cos(lat*Math.PI/180);return{west:lng-dLng,east:lng+dLng,south:lat-dLat,north:lat+dLat};}
export function circleRing(zone=DEFAULT_ZONE,steps=64){const [lng,lat]=zone.center,dLat=degLat(zone.radiusM),dLng=dLat/Math.cos(lat*Math.PI/180),ring=[];for(let i=0;i<steps;i++){const a=2*Math.PI*i/steps;ring.push([lng+dLng*Math.cos(a),lat+dLat*Math.sin(a)]);}ring.push([...ring[0]]);return ring;}
// Equirectangular and aspect-preserving: fits `bounds` into width x height minus `pad` (`padTop` at the top), centered in what remains.
export function makeProjection(bounds,width,height,pad=0,padTop=pad){
 const mx=(bounds.west+bounds.east)/2,my=(bounds.south+bounds.north)/2,c=Math.cos(my*Math.PI/180);
 const dx=Math.max((bounds.east-bounds.west)*c,1e-9),dy=Math.max(bounds.north-bounds.south,1e-9);
 const availH=height-padTop-pad,cy=padTop+availH/2,scale=Math.min((width-2*pad)/dx,availH/dy);
 return{scale,toXY:([lng,lat])=>[width/2+(lng-mx)*c*scale,cy-(lat-my)*scale],toLngLat:([x,y])=>[mx+(x-width/2)/(c*scale),my-(y-cy)/scale]};
}
export function rideBounds(route,minSpanDeg=0.006){
 const pts=[...(Array.isArray(route?.geometry)?route.geometry:[]),route?.destination?.coord,route?.origin,...(Array.isArray(route?.pois)?route.pois.map(p=>p?.coord):[])].filter(okCoord);
 if(!pts.length)pts.push(DEFAULT_ZONE.center);
 let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
 for(const [x,y] of pts){west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);}
 const mx=(west+east)/2,my=(south+north)/2,h=Math.max(east-west,minSpanDeg)/2,v=Math.max(north-south,minSpanDeg)/2;
 return{west:mx-h,east:mx+h,south:my-v,north:my+v};
}
export const DEFAULT_DESTINATION_NAME="Σημείο στον χάρτη";
// The server rounds to 5 decimals before its zone check; check the same coordinates.
export const round5=c=>[Math.round(Number(c[0])*1e5)/1e5,Math.round(Number(c[1])*1e5)/1e5];
export function destinationPayload({lat,lng,name}={}){
 const r=n=>Math.round(Number(n)*1e6)/1e6;
 const clean=Array.from(String(name??"").replace(/\s+/g," ").trim()).slice(0,60).join("").trim().trim();
 return{lat:r(lat),lng:r(lng),name:clean||DEFAULT_DESTINATION_NAME};
}
export const DESTINATION_ERRORS={
 out_of_zone:"Εκτός ζώνης: ο Κώστας πάει μέχρι 1,5 χλμ. από το SuiHub. Διάλεξε κάτι πιο κοντά.",
 off_road:"Εκεί δεν φτάνει αυτοκίνητο. Διάλεξε σημείο πάνω ή κοντά σε δρόμο.",
 no_route:"Δεν βρέθηκε διαδρομή ως εκεί. Δοκίμασε λίγο πιο δίπλα.",
 too_short:"Τόσο κοντά; Αυτό πάει και με τα πόδια. Διάλεξε κάτι πιο μακριά από το SuiHub.",
 invalid_destination:"Ο προορισμός δεν είναι έγκυρος. Διάλεξε ξανά στον χάρτη ή ψάξε διεύθυνση."
};
const greekKm=m=>(m/1000).toFixed(m%1000?1:0).replace(".",",");
// Message for a server error code, or null. With a zone, out_of_zone names the real radius.
export function destinationError(code,zone){
 const m=Object.hasOwn(DESTINATION_ERRORS,code)?DESTINATION_ERRORS[code]:null;
 return m&&code==="out_of_zone"&&ok(zone?.radiusM)?m.replace("1,5",greekKm(zone.radiusM)):m;
}
