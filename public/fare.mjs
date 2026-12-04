// The joke receipt shown on arrival. Built only from the route and the ride, so everyone in the room sees the same bill.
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
