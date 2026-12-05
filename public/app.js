import { animate, rest } from "./kostas.mjs";
import { talk, hush } from "./driver-cam.mjs";
import { createStory } from "./story.mjs";
import { newSeed, recentStops, rememberStops } from "./rotation.mjs";
import { buildFare, euros, cardExcuses, zoneFrom, IMAGE_BOUNDS, inZone, distanceM, zoneBBox, circleRing, makeProjection, rideBounds, destinationPayload, destinationError, DEFAULT_DESTINATION_NAME, round5 } from "./fare.mjs";
let customDest=null,zone=zoneFrom(null),picked=null,nameAuto=true,pmap=null,pmarker=null,porigin=null,pickProj=null,pickerTried=false,submitting=false,mapTried=false,story=null,storyProgress=0,storyEnded=false,taxiAnim=0,chatTimer=0;
const MAP_LOCALE={"ScrollZoomBlocker.CtrlMessage":"Ctrl + κύλιση για ζουμ στον χάρτη","ScrollZoomBlocker.CmdMessage":"⌘ + κύλιση για ζουμ στον χάρτη","TouchPanBlocker.Message":"Μετακίνησε τον χάρτη με δύο δάχτυλα"};
const $=id=>document.getElementById(id);
// rideSeed/rideAvoid: this ride's stop rotation (public/rotation.mjs), fixed when it is booked and sent with every request that picks its stops.
let rideSeed=null,rideAvoid=[];
let soloCode="",askShownFor=0,fareShown=false,storyAnswers=0,excuse=0,rideStops=4,mapLoaded=false,mapboxKey="",mapMarkers=[];const answered=new Set();
let cfg,mode="home",code="",auth="",state=null,joinUrl="",qrData="",polling=false,activeLine=null,playedId=0,sound=null,speechTimeout=null,map=null,mapRoute=null,mapXY=null,marker=null,scanStream=null,scanTimer=0,jsqrLoader=null;
const show=screen=>{mode=screen;for(const x of ["home","join","host","passenger"])$(x).hidden=x!==screen;if(screen!=="home")dropPicker();else if($("destination").value==="custom")initPickerMap();};
const error=e=>{$("error").textContent=e?.message||String(e||"");};
const apiError=j=>Object.assign(Error(j.message||j.error||"Το αίτημα απέτυχε"),{code:j.error});
const api=async(path,{method="GET",data,authenticated=true}={})=>{
 if(cfg?.sharedStorage===false && path.startsWith("/api/rooms")){
   const {demoApi}=await import("./demo.mjs");
   return demoApi(path,data,cfg.soloReply && soloCode ? soloCode : null);
 }
 const headers={};if(data!==undefined)headers["Content-Type"]="application/json";if(authenticated&&auth)headers.Authorization="Bearer "+auth;const r=await fetch(path,{method,headers,body:data===undefined?undefined:JSON.stringify(data),cache:"no-store"});const j=await r.json().catch(()=>({}));if(!r.ok)throw apiError(j);return j;};
const endpoint=action=>"/api/rooms/"+code+"/"+action;
const busy=(form,on)=>{for(const el of form.querySelectorAll("button,input,select,textarea"))el.disabled=on;};
const parseJoinCode=raw=>{const text=String(raw||"").trim();try{const u=new URL(text);const join=u.searchParams.get("join");if(join)return join.toUpperCase().replace(/[^A-Z]/g,"").slice(0,4);}catch{/* plain code or relative */}const m=text.toUpperCase().match(/(?:JOIN[=/]|CODE[=/])?([A-Z]{4})\b/);return m?m[1]:"";};
async function loadJsQR(){if(window.jsQR)return window.jsQR;jsqrLoader??=import("https://esm.sh/jsqr@1.4.0").then(m=>m.default||m.jsQR||window.jsQR).then(fn=>{if(typeof fn!=="function")throw Error("jsQR unavailable");window.jsQR=fn;return fn;});return jsqrLoader;}
function stopScanner(){clearTimeout(scanTimer);scanTimer=0;if(scanStream){for(const t of scanStream.getTracks())t.stop();scanStream=null;}$("scanVideo").srcObject=null;}
function useScannedCode(raw){const found=parseJoinCode(raw);if(!found||found.length!==4)return false;stopScanner();$("scanner").close();$("code").value=found;error("");show("join");$("name").focus();$("scanStatus").textContent="Βρέθηκε ο κωδικός "+found;return true;}
async function decodeFrame(source){if("BarcodeDetector" in window){try{const detector=new BarcodeDetector({formats:["qr_code"]});const codes=await detector.detect(source);if(codes[0]?.rawValue&&useScannedCode(codes[0].rawValue))return true;}catch{/* fall through to jsQR */}}const canvas=$("scanCanvas"),ctx=canvas.getContext("2d",{willReadFrequently:true});const w=source.videoWidth||source.naturalWidth||source.width,h=source.videoHeight||source.naturalHeight||source.height;if(!w||!h)return false;canvas.width=w;canvas.height=h;ctx.drawImage(source,0,0,w,h);const image=ctx.getImageData(0,0,w,h);const jsQR=await loadJsQR();const result=jsQR(image.data,image.width,image.height,{inversionAttempts:"dontInvert"});return !!(result?.data&&useScannedCode(result.data));}
async function tickScan(){if(!$("scanner").open||!scanStream)return;const video=$("scanVideo");if(video.readyState>=2){try{if(await decodeFrame(video))return;}catch{/* keep scanning */}}$("scanStatus").textContent="Στόχευσε το QR…";scanTimer=setTimeout(tickScan,180);}
async function startScanner(){error("");$("scanStatus").textContent="Ζητάμε πρόσβαση στην κάμερα…";$("scanner").showModal();stopScanner();try{scanStream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720}}});$("scanVideo").srcObject=scanStream;await $("scanVideo").play();$("scanStatus").textContent="Στόχευσε το QR…";tickScan();}catch{stopScanner();$("scanStatus").textContent="Δεν άνοιξε η κάμερα. Διάλεξε φωτογραφία QR ή γράψε τον κωδικό.";} }
function openQrDialog(){if(!qrData&&!joinUrl){error("Δεν υπάρχει ακόμα QR για αυτή τη διαδρομή.");return;}error("");$("qrLarge").hidden=!qrData;if(qrData)$("qrLarge").src=qrData;$("qrDialogCode").textContent=code;$("qrDialogLink").textContent=joinUrl||"";$("qrDialog").showModal();}
async function init(){try{cfg=await api("/api/config",{authenticated:false});$("origin").textContent=cfg.originLabel.startsWith("Ενδεικτική παραλαβή")?"Κέντρο Αθήνας (ενδεικτικά)":cfg.originLabel.replace(/^Παραλαβή: /,"");$("setupStatus").textContent="AI: "+(cfg.llmConfigured?"OpenAI":"έτοιμες ατάκες")+" · Φωνή: "+(cfg.ttsConfigured?"ElevenLabs":"φωνή browser")+" · Χάρτης: "+(cfg.mapboxToken?"Mapbox":"σχηματικός")+" · Δωμάτια: "+(cfg.sessionCount||20);$("accessLabel").hidden=!cfg.hostCodeRequired;if(cfg.sharedStorage===false){
 $("setupStatus").textContent="Ατομική διαδρομή · "+(cfg.soloReply?"Με κωδικό οικοδεσπότη ενεργοποιούνται οι δυναμικές απαντήσεις.":"Έτοιμες ατάκες.");
 $("accessLabel").hidden=!(cfg.soloVoice||cfg.soloReply);
 $("accessLabel").firstChild.textContent="Κωδικός οικοδεσπότη (για ιστορία και φωνή του οδηγού)";
 $("joinInstead").hidden=true;$("scanQr").hidden=true;
 }
 for(const d of cfg.destinations){const opt=document.createElement("option");opt.value=d.id;opt.textContent=d.name;$("destination").append(opt);}setupPicker();const join=new URLSearchParams(location.search).get("join");if(join && cfg.sharedStorage!==false){$("code").value=join.toUpperCase();show("join");}else show("home");}catch(e){error(e);}}
$("joinInstead").onclick=()=>show("join");$("backHome").onclick=()=>show("home");
$("scanQr").onclick=()=>startScanner();$("scanFromJoin").onclick=()=>startScanner();
$("closeScanner").onclick=()=>{stopScanner();$("scanner").close();};
$("scanner").addEventListener("close",stopScanner);
$("scanFile").onchange=async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;$("scanStatus").textContent="Διαβάζουμε τη φωτογραφία…";try{const bmp=await createImageBitmap(file);if(!(await decodeFrame(bmp))){$("scanStatus").textContent="Δεν βρέθηκε QR. Δοκίμασε άλλη φωτογραφία ή γράψε τον κωδικό.";}bmp.close?.();}catch{$("scanStatus").textContent="Αποτυχία ανάγνωσης εικόνας.";} };
$("showQr").onclick=()=>openQrDialog();
$("closeQr").onclick=()=>$("qrDialog").close();
$("create").onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;busy(form,true);submitting=true;error("");$("destStatus").classList.remove("warning");try{
 customDest=null;rideStops=Number($("stops").value)||4;rideSeed=newSeed();rideAvoid=recentStops();if($("destination").value==="custom"){if(!picked)throw Error("Διάλεξε σημείο στον χάρτη ή ψάξε διεύθυνση.");const dp=destinationPayload({...picked,name:$("destName").value});if(!inZone(round5([dp.lng,dp.lat]),zone))throw Object.assign(Error(destinationError("out_of_zone",zone)),{code:"out_of_zone"});customDest=dp;}
 if(cfg.sharedStorage===false){
   soloCode=$("accessCode").value;
   if(soloCode && (cfg.soloReply||cfg.soloVoice))
     await api(cfg.soloReply?"/api/reply":"/api/speak",{method:"POST",data:{accessCode:soloCode,check:true}});
 }
 const r=await api("/api/rooms",{method:"POST",data:{...(customDest?{destination:customDest}:{destinationId:$("destination").value}),stops:rideStops,seed:rideSeed,avoid:rideAvoid,name:$("hostName").value,accessCode:$("accessCode").value},authenticated:false});code=r.code;auth=r.hostToken||r.playerToken;joinUrl=r.joinUrl||"";qrData=r.qr||"";state=r.state;$("qr").hidden=true;if(qrData)$("qr").src=qrData;$("showQr").hidden=!qrData&&!joinUrl;$("copyLink").hidden=!joinUrl;$("roomCode").textContent=cfg.sharedStorage===false?"":code;$("joinLink").textContent=joinUrl;$("voiceStatus").textContent=fewerStops(r.state?.route?.pois?.length);$("lanWarning").textContent=/localhost|127\.0\.0\.1/.test(joinUrl)?"Τα κινητά δεν βλέπουν το localhost. Άνοιξε τη σελίδα από την IP του τοπικού δικτύου ή όρισε PUBLIC_BASE_URL.":"";show("host");render();}catch(ex){const cu=$("destination").value==="custom",m=destinationError(ex.code,zone)||(!picked&&cu?ex.message:null);if(m&&cu){$("destPicker").hidden=false;destMsg(m,true);error("");}else error(m||ex);}finally{submitting=false;busy(form,false);}};
$("joinForm").onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;busy(form,true);error("");try{code=$("code").value.toUpperCase().trim();const r=await api(endpoint("join"),{method:"POST",data:{name:$("name").value},authenticated:false});auth=r.playerToken;state=r.state;$("passengerCode").textContent=code;$("passengerTitle").textContent="Καλώς ήρθες, "+$("name").value.trim()+".";show("passenger");render();}catch(ex){error(ex);}finally{busy(form,false);}};
$("copyLink").onclick=async()=>{try{await navigator.clipboard.writeText(joinUrl);$("copyLink").textContent="Αντιγράφηκε!";}catch{error("Αντίγραψε τον σύνδεσμο με το χέρι.");}};
$("start").onclick=async()=>{try{error("");unlockAudio();rememberStops(state?.route?.pois?.map(p=>p.id));if("speechSynthesis" in window)speechSynthesis.resume();$("start").disabled=true;if((cfg.sharedStorage!==false||soloCode)&&await startStory())return;state=await api(endpoint("start"),{method:"POST",data:{}});render();}catch(e){error(e);$("start").disabled=false;}};
$("skip").onclick=()=>{if(activeLine)finish(activeLine);};
$("nextStop").onclick=async()=>{if(story){$("nextStop").hidden=true;$("hostWindow").textContent="";story.skip();return;}const b=$("nextStop");b.disabled=true;error("");try{state=await api(endpoint("next"),{method:"POST",data:{}});render();}catch(e){error(e);}finally{b.disabled=false;}};
async function sendQuestion(text,form){if(story){text=String(text||"").trim();if(!text||storyEnded)return;story.ask(text);storyAnswers++;clearInterval(chatTimer);$("hostWindow").textContent="Ο οδηγός σε άκουσε…";$("phase").textContent="ΣΚΕΦΤΕΤΑΙ";$("nextStop").hidden=true;return;}busy(form,true);error("");try{await api(endpoint("question"),{method:"POST",data:{windowId:state.windowId,text}});state.hasSubmitted=true;render();}catch(ex){error(ex);}finally{busy(form,false);}}
$("ask").onsubmit=async e=>{e.preventDefault();const text=$("question").value;$("question").value="";$("sent").textContent="Η ερώτηση στάλθηκε. Ο οδηγός ίσως απαντήσει μόλις λήξει ο χρόνος.";await sendQuestion(text,e.currentTarget);};
$("hostAsk").onsubmit=async e=>{e.preventDefault();const text=$("hostQuestion").value;$("hostQuestion").value="";await sendQuestion(text,e.currentTarget);};
for(const id of ["hostQuestion","question"])$(id).addEventListener("keydown",e=>{if(e.key!=="Enter"||e.shiftKey)return;e.preventDefault();e.currentTarget.form.requestSubmit();});
async function poll(){if(!auth||polling||!["host","passenger"].includes(mode))return;polling=true;try{state=await api(endpoint("state"));render();}catch(e){error(e);}finally{polling=false;}}
setInterval(poll,700);
function seconds(){return Math.max(0,Math.ceil((state.windowEnd-state.serverNow)/1000));}
function render(){if(!state)return;if(story&&mode==="host")return renderStory();if(state.phase==="lobby"){fareShown=false;answered.clear();}if(state.line?.kind==="answer")answered.add(state.line.id);if(state.phase==="done")showFare();if(mode==="host"){$("rideDestination").textContent=state.route.destination.name;
$("speaker").textContent=state.line?.role==="passenger"?"Επιβάτης":"Κώστας";
$("host").classList.toggle("moving", !["lobby","done"].includes(state.phase));
renderMap(state.route,state.progress);$("progress").value=state.progress;$("phase").textContent={lobby:"ΑΝΑΜΟΝΗ",generating:"ΣΚΕΦΤΕΤΑΙ",speaking:"ΜΙΛΑΕΙ",driving:"ΟΔΗΓΕΙ",window:"ΕΡΩΤΗΣΕΙΣ",done:"ΦΤΑΣΑΜΕ"}[state.phase]||state.phase.toUpperCase();if(!story)$("caption").textContent=state.line?.text||({lobby:cfg.sharedStorage===false?"Έτοιμοι; Πάμε!":"Περιμένουμε τους επιβάτες… Σάρωσε το QR ή μοιράσου τον κωδικό.",driving:"Παίρνουμε τη γραφική διαδρομή…",window:"Ρωτήστε τον οδηγό ό,τι θέλετε — οι ερωτήσεις κατευθύνουν τη διαδρομή.",generating:"Ο οδηγός σκέφτεται…",done:"Ευχαριστούμε που διαλέξατε AUA!"}[state.phase]||"");$("start").hidden=state.phase!=="lobby";$("skip").hidden=!state.line;$("nextStop").hidden=story!=null||state.phase!=="window";$("hostAsk").hidden=state.phase!=="window"||state.hasSubmitted;if(!$("hostAsk").hidden&&askShownFor!==state.windowId){askShownFor=state.windowId;$("hostAsk").scrollIntoView({block:"nearest"});}$("passengerCount").textContent=state.playerCount+(state.playerCount===1?" επιβάτης":" επιβάτες");$("hostWindow").textContent=state.phase==="window"?"ΑΝΟΙΧΤΕΣ ΕΡΩΤΗΣΕΙΣ · "+seconds()+" δευτ.":"";const q=$("queue");q.replaceChildren();if(state.phase==="window"){for(const item of state.questions||[]){const b=document.createElement("button");b.className="question"+(state.selected===item.id?" selected":"");b.textContent=item.name+": "+item.text;b.onclick=async()=>{try{state=await api(endpoint("select"),{method:"POST",data:{id:item.id}});render();}catch(e){error(e);}};q.append(b);}if(!(state.questions||[]).length)q.textContent="Περιμένουμε ερωτήσεις…";}if(state.line&&state.line.id>playedId){play(state.line);}else if(!state.line&&activeLine){stopAudio();activeLine=null;}}
 else if(mode==="passenger"){$("passengerStatus").textContent=state.phase==="window"?"Ρώτα τον οδηγό — η ερώτησή σου κατευθύνει τη διαδρομή!":state.phase==="lobby"?"Περιμένουμε να ξεκινήσει η διαδρομή.":state.phase==="done"?"Φτάσατε. Πέντε αστέρια;":"Απόλαυσε τη διαδρομή — στην επόμενη στάση ανοίγουν ξανά οι ερωτήσεις.";$("countdown").textContent=state.phase==="window"?seconds():"";$("passengerCaption").textContent=state.line?.text||"";$("ask").hidden=state.phase!=="window"||state.hasSubmitted;if(state.phase==="window"&&state.hasSubmitted)$("sent").textContent="Η ερώτηση στάλθηκε. Άκου τι θα απαντήσει ο οδηγός.";else if(state.phase!=="window")$("sent").textContent="";}}
function renderStory(){$("host").classList.toggle("moving",!storyEnded);renderMap(state.route,storyProgress);$("progress").value=storyProgress;$("start").hidden=true;$("skip").hidden=true;$("nextStop").hidden=!story.waiting;$("hostAsk").hidden=storyEnded;$("queue").replaceChildren();}
// Taxi position for a story line: its stop on the map route (same POI id), else the stop's share of the ride.
function stopProgress(line){if(line.kind==="arrival")return 1;const s=line.stop;if(!s)return null;const poi=state?.route?.pois?.find(p=>p.id===s.placeId);if(poi&&poi.progress>0)return poi.progress;if(s.routeProgress>0)return s.routeProgress;return s.number/(s.of+1);}
// Drive the taxi smoothly to `target` over `ms`.
function driveTo(target,ms=4000){cancelAnimationFrame(taxiAnim);const from=storyProgress,t0=performance.now();const tick=now=>{const k=Math.min(1,(now-t0)/ms),e=k<.5?2*k*k:1-(-2*k+2)**2/2;storyProgress=from+(target-from)*e;if(state?.route){renderMap(state.route,storyProgress);$("progress").value=storyProgress;}if(k<1)taxiAnim=requestAnimationFrame(tick);};taxiAnim=requestAnimationFrame(tick);}
// Your turn: the ride waits for a message or "Συνέχισε". The driver asks only sometimes, so the label asks for an answer only when his line (still in the caption) ended with a question.
function storyPause(){clearInterval(chatTimer);const asked=/[;\u037E?][»"'”’)]*\s*$/.test($("caption").textContent);$("phase").textContent="ΣΕΙΡΑ ΣΟΥ";$("hostWindow").textContent=asked?"Ο ΟΔΗΓΟΣ ΠΕΡΙΜΕΝΕΙ ΤΗΝ ΑΠΑΝΤΗΣΗ ΣΟΥ":"ΠΕΣ ΚΑΤΙ ΣΤΟΝ ΟΔΗΓΟ Ή ΣΥΝΕΧΙΣΕ";$("hostAsk").hidden=false;$("nextStop").textContent="Συνέχισε τη διαδρομή →";$("nextStop").hidden=false;$("hostQuestion").placeholder=asked?"Απάντησε στον οδηγό…":"Πες κάτι στον οδηγό…";$("hostQuestion").focus({preventScroll:true});}
function pointAt(g,p){const i=Math.max(0,Math.min(g.length-1,p*(g.length-1))),lo=Math.floor(i),hi=Math.min(g.length-1,lo+1),t=i-lo;return [g[lo][0]+(g[hi][0]-g[lo][0])*t,g[lo][1]+(g[hi][1]-g[lo][1])*t];}
const routeEnd=route=>{const g=route.geometry;return Array.isArray(route.destination?.coord)&&route.destination.coord.every(Number.isFinite)?route.destination.coord:g[g.length-1];};
// Changes whenever the route or its stops change, so both map renderers redraw their stop markers.
const routeKey=(route,dc)=>[route.destination?.id,dc.join(),route.geometry[0].join(),route.geometry.length,route.pois.map(p=>p.id??p.name).join(",")].join("|");
// Mapbox route line and markers: one red marker per stop in route.pois (exactly the stops the driver talks at) and the destination. A new route replaces the old markers.
function drawMapbox(route,dc){const key=routeKey(route,dc);if(!map||mapboxKey===key)return;mapboxKey=key;const g=route.geometry;for(const m of mapMarkers)m.remove();mapMarkers=[];const data={type:"Feature",geometry:{type:"LineString",coordinates:g}};const src=map.getSource("route");if(src)src.setData(data);else{map.addSource("route",{type:"geojson",data});map.addLayer({id:"route",type:"line",source:"route",paint:{"line-color":"#1f3a8a","line-width":5}});}const bounds=new mapboxgl.LngLatBounds();g.forEach(c=>bounds.extend(c));bounds.extend(dc);route.pois.forEach(q=>q?.coord&&bounds.extend(q.coord));const box=map.getContainer();map.fitBounds(bounds,{padding:Math.max(4,Math.min(50,Math.floor(Math.min(box.clientWidth,box.clientHeight)/5))),duration:0});for(const poi of route.pois)if(poi?.coord)mapMarkers.push(new mapboxgl.Marker({color:"#dc1232"}).setLngLat(poi.coord).addTo(map));mapMarkers.push(new mapboxgl.Marker({color:"#1e2536"}).setLngLat(dc).addTo(map));}
// The booker asked for more stops than fit on this road: say how many the ride makes.
function fewerStops(got){return Number.isInteger(got)&&got<rideStops?(got===1?"Χωράει μόνο 1 στάση σε αυτή τη διαδρομή.":"Χωράνε μόνο "+got+" στάσεις σε αυτή τη διαδρομή."):"";}
function renderMap(route,progress){
 const g=route.geometry,pt=pointAt(g,progress),dc=routeEnd(route);$("mapStatus").textContent=["fixture","demo"].includes(route.source)?"ΣΧΗΜΑΤΙΚΗ ΔΙΑΔΡΟΜΗ":route.source==="mapbox"?"ΔΙΑΔΡΟΜΗ MAPBOX":"ΠΡΑΓΜΑΤΙΚΗ ΔΙΑΔΡΟΜΗ";
 if(cfg.mapboxToken&&window.mapboxgl&&!map&&!mapTried){mapTried=true;try{mapboxgl.accessToken=cfg.mapboxToken;map=new mapboxgl.Map({container:"map",style:"mapbox://styles/mapbox/streets-v12",center:g[0],zoom:13,cooperativeGestures:true,attributionControl:true,locale:MAP_LOCALE});map.on("load",()=>{mapLoaded=true;const r=state?.route||route;drawMapbox(r,routeEnd(r));const node=document.createElement("div");node.className="taxi-marker";marker=new mapboxgl.Marker({element:node}).setLngLat(pt).addTo(map);$("fallbackMap").toggleAttribute("hidden",true);});map.on("error",()=>{if(!marker)$("fallbackMap").toggleAttribute("hidden",false);});}catch{map=null;}}
 if(mapLoaded)drawMapbox(route,dc);
 if(marker)marker.setLngLat(pt);
 const rkey=routeKey(route,dc);
 if(mapRoute!==rkey||!mapXY){mapRoute=rkey;const xy=mapXY=makeProjection(rideBounds(route),640,300,40,48).toXY;
  // The bundled OSM map covers IMAGE_BOUNDS only; the cream grid backdrop shows around it.
  const [west,north]=xy([IMAGE_BOUNDS.west,IMAGE_BOUNDS.north]),[east,south]=xy([IMAGE_BOUNDS.east,IMAGE_BOUNDS.south]),basemap=$("routeBasemap");
  basemap.setAttribute("x",west);basemap.setAttribute("y",north);basemap.setAttribute("width",east-west);basemap.setAttribute("height",south-north);
  $("routePath").setAttribute("points",g.map(c=>xy(c).join(",")).join(" "));
  const [endX,endY]=xy(dc);$("destinationPin").setAttribute("transform",`translate(${endX} ${endY})`);
  $("poiDots").replaceChildren();for(const poi of route.pois){const [px,py]=xy(poi.coord),n=document.createElementNS("http://www.w3.org/2000/svg","circle");n.setAttribute("cx",px);n.setAttribute("cy",py);n.setAttribute("r",6);n.setAttribute("fill","#dc1232");n.setAttribute("stroke","#fffdf8");n.setAttribute("stroke-width",2);$("poiDots").append(n);}}
 const [x,y]=mapXY(pt);$("rideTaxi").setAttribute("transform",`translate(${x} ${y})`);
}
// The passenger voice (Maria) is much quieter than Kostas, so her clips go through a gain stage with a limiter.
// The context is unlocked on the Start click; if it is not running, clips play at normal volume rather than silently.
const PASSENGER_GAIN=2.4;let audioCtx=null;
function unlockAudio(){try{audioCtx??=new (window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==="suspended")audioCtx.resume();}catch{audioCtx=null;}}
function boost(el,gain){if(audioCtx?.state!=="running")return;try{const src=audioCtx.createMediaElementSource(el),amp=audioCtx.createGain(),limiter=audioCtx.createDynamicsCompressor();amp.gain.value=gain;limiter.threshold.value=-2;limiter.knee.value=0;limiter.ratio.value=20;limiter.attack.value=.002;limiter.release.value=.12;src.connect(amp).connect(limiter).connect(audioCtx.destination);}catch{/* normal volume */}}
function stopAudio(){rest();hush();clearTimeout(speechTimeout);if(sound){sound.pause();URL.revokeObjectURL(sound.src);sound=null;}if("speechSynthesis" in window)speechSynthesis.cancel();}
async function finish(id){if(activeLine!==id)return;activeLine=null;stopAudio();try{state=await api(endpoint("ack"),{method:"POST",data:{lineId:id}});render();}catch(e){error(e);}}
// A Greek system voice, if the device has one; otherwise the browser would read Greek with an English voice.
const greekVoice=()=>{try{return speechSynthesis.getVoices().find(v=>/^el|^el[-_]/i.test(v.lang))||null;}catch{return null;}};
try{speechSynthesis.getVoices();}catch{}
function browserVoice(line){if(activeLine!==line.id)return;$("voiceStatus").textContent="Εφεδρική φωνή browser · "+line.source;if("speechSynthesis" in window){const greek=greekVoice();if(!greek){$("voiceStatus").textContent="Μόνο υπότιτλοι (δεν υπάρχει ελληνική φωνή στον browser) · "+line.source;speechTimeout=setTimeout(()=>finish(line.id),Math.max(3500,Math.min(12000,line.text.length*65)));return;}const utterance=new SpeechSynthesisUtterance(line.text);utterance.voice=greek;utterance.lang=greek.lang||"el-GR";utterance.rate=1;utterance.pitch=line.role==="driver"?.85:1.15;utterance.onend=()=>finish(line.id);utterance.onerror=()=>{if(activeLine===line.id)$("voiceStatus").textContent="Μόνο υπότιτλοι · πάτα Παράλειψη αν χρειαστεί";};speechSynthesis.speak(utterance);if(line.role==="driver")talk();}else $("voiceStatus").textContent="Μόνο υπότιτλοι";speechTimeout=setTimeout(()=>finish(line.id),Math.max(3500,Math.min(12000,line.text.length*65)));}
async function play(line){stopAudio();playedId=line.id;activeLine=line.id;$("voiceStatus").textContent="Φόρτωση φωνής · "+line.source;if(cfg.sharedStorage===false && !(soloCode && cfg.soloVoice))return browserVoice(line);
 try{const r=cfg.sharedStorage===false?await fetch("/api/speak",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accessCode:soloCode,text:line.text,role:line.role,timing:line.role==="driver"})}):await fetch(endpoint("audio")+"?line="+line.id+(line.role==="driver"?"&timing=1":""),{headers:{Authorization:"Bearer "+auth}});if(activeLine!==line.id)return;if(r.status!==200)return browserVoice(line);let alignment,blob;
if(r.headers.get("content-type")?.includes("application/json")){
  const clip=await r.json();
  alignment=clip.normalized_alignment || clip.alignment;
  blob=new Blob([Uint8Array.from(atob(clip.audio_base64),c=>c.charCodeAt(0))],{type:"audio/mpeg"});
}else blob=await r.blob();if(activeLine!==line.id)return;sound=new Audio(URL.createObjectURL(blob));if(line.role==="passenger")boost(sound,PASSENGER_GAIN);sound.onended=()=>finish(line.id);sound.onerror=()=>{if(activeLine===line.id){stopAudio();browserVoice(line);}};await sound.play();if(activeLine!==line.id)return;if(line.role==="driver"){animate(sound,alignment,line.text);talk();}$("voiceStatus").textContent="ElevenLabs · "+line.source;speechTimeout=setTimeout(()=>finish(line.id),30000);}catch{if(activeLine===line.id){stopAudio();browserVoice(line);}}}
// Story API (/api/driver, Node server and Vercel): plays intro → stops → arrival, answers questions in between. Falls back to the room flow.
const storyFetch=async(path,data)=>{const headers={"Content-Type":"application/json"};const c=$("accessCode")?.value;if(c)headers["x-host-code"]=c;const r=await fetch(path,{method:"POST",headers,body:JSON.stringify(data??{}),cache:"no-store"});const j=await r.json().catch(()=>({}));if(!r.ok)throw apiError(j);return j;};
function storySpeak(line){return new Promise(async resolve=>{stopAudio();activeLine=null;clearInterval(chatTimer);$("hostWindow").textContent="";const to=stopProgress(line);if(to!=null)driveTo(to);$("speaker").textContent="Κώστας";$("caption").textContent=line.text;$("phase").textContent="ΜΙΛΑΕΙ";const done=()=>{clearTimeout(speechTimeout);rest();hush();resolve();};speechTimeout=setTimeout(done,Math.max(3000,line.text.length*70));try{const headers={"Content-Type":"application/json"};if($("accessCode")?.value)headers["x-host-code"]=$("accessCode").value;const r=await fetch("/api/driver/rides/"+story.rideId+"/lines/"+line.id+"/audio",{method:"POST",headers,body:JSON.stringify({state:story.state})});if(r.status!==200){$("voiceStatus").textContent="Μόνο υπότιτλοι · "+line.source;return;}if(!story)return;sound=new Audio(URL.createObjectURL(await r.blob()));sound.onended=done;await sound.play();talk();clearTimeout(speechTimeout);speechTimeout=setTimeout(done,60000);$("voiceStatus").textContent="ElevenLabs · "+line.source;}catch{$("voiceStatus").textContent="Μόνο υπότιτλοι · "+line.source;}});}
async function startStory(){fareShown=false;storyAnswers=0;try{storyProgress=0;storyEnded=false;story=createStory({fetchJson:storyFetch,speak:storySpeak,pauseMs:Infinity,onPause:storyPause,onEnd:()=>{storyEnded=true;clearInterval(chatTimer);$("hostWindow").textContent="";$("hostAsk").hidden=true;$("phase").textContent="ΦΤΑΣΑΜΕ";$("caption").textContent="Φτάσαμε! Ευχαριστούμε που διαλέξατε AUA!";showFare();}});$("caption").textContent="Ο οδηγός σκέφτεται…";const r=await story.start({...(customDest?{destination:customDest}:{}),stops:rideStops,seed:rideSeed,avoid:rideAvoid});if(!customDest&&r.plan?.title)$("rideDestination").textContent=r.plan.title;$("host").classList.add("moving");$("hostAsk").hidden=false;render();return true;}catch(e){story=null;$("voiceStatus").textContent="Συνεχίζουμε χωρίς την ιστορία του οδηγού.";return false;}}
// Full screen for the whole app: button, or F when not typing.
const page=document.documentElement,fsButton=$("fullscreen");
const fsActive=()=>document.fullscreenElement||document.webkitFullscreenElement;
function toggleFullscreen(){try{const r=fsActive()?(document.exitFullscreen||document.webkitExitFullscreen).call(document):(page.requestFullscreen||page.webkitRequestFullscreen).call(page);r?.catch?.(()=>error("Ο browser δεν επέτρεψε την πλήρη οθόνη."));}catch{error("Ο browser δεν επέτρεψε την πλήρη οθόνη.");}}
function syncFullscreen(){const on=Boolean(fsActive()),label=on?"Έξοδος από πλήρη οθόνη":"Πλήρης οθόνη";fsButton.setAttribute("aria-pressed",String(on));fsButton.setAttribute("aria-label",label);fsButton.title=label+" (F)";}
fsButton.hidden=!(page.requestFullscreen||page.webkitRequestFullscreen);
fsButton.onclick=toggleFullscreen;
document.addEventListener("fullscreenchange",syncFullscreen);document.addEventListener("webkitfullscreenchange",syncFullscreen);
document.addEventListener("keydown",e=>{if(e.code!=="KeyF"||e.repeat||e.ctrlKey||e.metaKey||e.altKey||fsButton.hidden||document.querySelector("dialog[open]")||e.target.closest?.("input,textarea,select,[contenteditable]"))return;e.preventDefault();toggleFullscreen();});
// Joke receipt on arrival, once per ride, for the host and every passenger.
function showFare(){if(fareShown||!state?.route)return;fareShown=true;const f=buildFare(state.route,{answers:Math.max(answered.size,storyAnswers)});
 $("fareMeta").textContent="Νο "+(code||"DEMO")+"-"+String(Date.now()%100000).padStart(5,"0")+" · "+new Date().toLocaleString("el-GR",{dateStyle:"short",timeStyle:"short"});
 $("fareRoute").textContent=($("origin").textContent||"Παραλαβή")+" → "+(state.route.destination?.name||"Προορισμός");
 $("fareItems").replaceChildren(...f.items.map(i=>{const li=document.createElement("li"),label=document.createElement("span"),amount=document.createElement("b");label.textContent=i.label;amount.textContent=euros(i.cents);li.append(label,amount);return li;}));
 $("fareTotal").textContent=euros(f.total);$("fareHonest").textContent=euros(f.honest);$("fareExcuse").textContent="Μόνο μετρητά.";excuse=0;
 const d=$("fareDialog");if(!d.open)setTimeout(()=>{if(!d.open)d.showModal();},1200);}
$("payCard").onclick=()=>{$("fareExcuse").textContent=cardExcuses[excuse++%cardExcuses.length];const b=$("payCard");b.classList.remove("nope");void b.offsetWidth;b.classList.add("nope");};
$("keepChange").onclick=()=>$("fareDialog").close();
// Custom destination picker (host setup form): address search + click-a-map, in Mapbox or the SVG fallback.
const NS="http://www.w3.org/2000/svg",sInput=$("destSearch"),sList=$("destResults"),sNote=t=>{$("destSearchNote").textContent=t||"";};
const distTxt=(c)=>Math.round(distanceM(c,zone.center))+" μ. από το SuiHub";
const SFAIL="Η αναζήτηση δεν απάντησε. Δοκίμασε ξανά ή πάτα στον χάρτη.";
let sTimer=0,sCtl=null,sRes=[],sAct=-1;
const destMsg=(t,warn)=>{$("destStatus").textContent=t||"";$("destStatus").classList.toggle("warning",!!warn);};
function padKey(ev){const d={ArrowUp:[0,1],ArrowDown:[0,-1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[ev.key];if(!d||ev.altKey||ev.ctrlKey||ev.metaKey)return;ev.preventDefault();ev.stopPropagation();const c=picked?[picked.lng,picked.lat]:zone.center,dLat=(ev.shiftKey?200:50)/1000/6371*180/Math.PI,dLng=dLat/Math.cos(c[1]*Math.PI/180);mapClick([c[0]+d[0]*dLng,c[1]+d[1]*dLat]);}
function setupPicker(){
 zone=zoneFrom(cfg);const opt=document.createElement("option");opt.value="custom";opt.textContent="Άλλο σημείο…";$("destination").append(opt);
 pickProj=makeProjection(zoneBBox(zone),400,300,24,48);const xy=pickProj.toXY,[w,n]=xy([IMAGE_BOUNDS.west,IMAGE_BOUNDS.north]),[e,so]=xy([IMAGE_BOUNDS.east,IMAGE_BOUNDS.south]),img=$("pickerBasemap");
 img.setAttribute("x",w);img.setAttribute("y",n);img.setAttribute("width",e-w);img.setAttribute("height",so-n);
 $("pickerZone").setAttribute("points",circleRing(zone).map(c=>xy(c).join(",")).join(" "));$("pickerOrigin").setAttribute("transform","translate("+xy(zone.center).join(" ")+")");
 $("pickerSvg").onclick=ev=>{const svg=$("pickerSvg"),m=svg.getScreenCTM();if(!m)return;const pt=svg.createSVGPoint();pt.x=ev.clientX;pt.y=ev.clientY;const q=pt.matrixTransform(m.inverse());mapClick(pickProj.toLngLat([q.x,q.y]));};
 $("pickerSvg").onkeydown=padKey;
 $("destination").onchange=()=>{const c=$("destination").value==="custom";$("destPicker").hidden=!c;if(c){initPickerMap();if(pmap){pmap.resize();if(!picked)fitZone();}}};
 $("destName").oninput=()=>{nameAuto=!$("destName").value.trim();};
 sInput.oninput=()=>{clearTimeout(sTimer);sCtl?.abort();sCtl=null;sClose();const q=sInput.value.trim();if(q.length<3){sClose();sNote("");return;}sTimer=setTimeout(()=>sFetch(q),600);};
 sInput.onkeydown=ev=>{const k=ev.key,c=sRes.length;if(k==="ArrowDown"||k==="ArrowUp"){ev.preventDefault();if(c)sActive(k==="ArrowDown"?(sAct+1)%c:sAct<0?c-1:(sAct-1+c)%c);}else if(k==="Enter"){if(ev.isComposing)return;ev.preventDefault();if(sAct>=0)sPick(sAct);}else if(k==="Escape"&&!sList.hidden){ev.preventDefault();ev.stopPropagation();sClose();}};
 $("destSearchWrap").addEventListener("focusout",ev=>{if(!$("destSearchWrap").contains(ev.relatedTarget))sClose();});
 document.addEventListener("click",ev=>{if(!$("destSearchWrap").contains(ev.target))sClose();});
}
function sClose(){sList.hidden=true;sList.replaceChildren();sRes=[];sAct=-1;sInput.setAttribute("aria-expanded","false");sInput.removeAttribute("aria-activedescendant");}
function sActive(i){sAct=i;[...sList.children].forEach((li,k)=>{li.setAttribute("aria-selected",String(k===i));li.classList.toggle("active",k===i);});if(i>=0){sInput.setAttribute("aria-activedescendant","destOpt"+i);sList.children[i].scrollIntoView?.({block:"nearest"});}else sInput.removeAttribute("aria-activedescendant");}
function sShow(list){sRes=list;sAct=-1;sInput.removeAttribute("aria-activedescendant");sList.replaceChildren(...list.map((r,i)=>{const li=document.createElement("li");li.id="destOpt"+i;li.setAttribute("role","option");li.setAttribute("aria-selected","false");const nm=document.createElement("span");nm.textContent=r.name;const ds=document.createElement("small");ds.textContent=distTxt([r.lng,r.lat]);li.append(nm,ds);li.onpointerdown=ev=>ev.preventDefault();li.onclick=()=>sPick(i);return li;}));sList.hidden=!list.length;sInput.setAttribute("aria-expanded",String(!!list.length));}
function sPick(i){const r=sRes[i];if(!r)return;clearTimeout(sTimer);sCtl?.abort();sCtl=null;sInput.value=r.name;sClose();sNote("");setPick(r.lng,r.lat,r.name);}
function sGone(){const f=document.activeElement===sInput;$("destSearchWrap").hidden=true;if(f)(pmap&&$("pickerSvg").hasAttribute("hidden")?pmap.getCanvas():$("pickerSvg")).focus();sClose();sNote("Η αναζήτηση διεύθυνσης δεν είναι διαθέσιμη· πάτα στον χάρτη.");}
async function sFetch(q,retry){
 sCtl?.abort();const ctl=sCtl=new AbortController(),dead=()=>ctl.signal.aborted||ctl!==sCtl;sNote("Ψάχνω…");
 try{const r=await fetch("/api/geocode?q="+encodeURIComponent(q),{signal:ctl.signal,cache:"no-store"});if(dead())return;
  if([404,405,501].includes(r.status))return sGone();const j=await r.json().catch(()=>null);if(dead())return;
  if(r.status===429&&j?.error==="geocode_busy"&&!retry){sTimer=setTimeout(()=>{if(!dead()&&sInput.value.trim()===q)sFetch(q,true);},1100);return;}
  if(!r.ok||!j||typeof j!=="object"){sClose();return sNote(typeof j?.message==="string"&&j.message||SFAIL);}
  const list=(Array.isArray(j.results)?j.results:[]).filter(x=>x&&typeof x.name==="string"&&inZone([x.lng,x.lat],zone)).slice(0,5);sShow(list);sNote(list.length?"":"Δεν βρέθηκε τίποτα στη ζώνη. Δοκίμασε άλλη διεύθυνση ή πάτα στον χάρτη.");
 }catch(e){if(e?.name==="AbortError"||dead())return;sClose();sNote(SFAIL);}
}
function mapClick(c){if(submitting)return;if(!inZone(round5(c),zone)){destMsg(destinationError("out_of_zone",zone),true);return;}setPick(c[0],c[1],null);}
// name: a search result's name, or null for a map click (keeps a name the host typed).
function setPick(lng,lat,name){
 picked={lat,lng};const nm=$("destName");if(name!=null){nm.value=name.slice(0,60);nameAuto=true;}else if(nameAuto||!nm.value.trim()){nm.value=DEFAULT_DESTINATION_NAME;nameAuto=true;if(sInput.value){clearTimeout(sTimer);sCtl?.abort();sCtl=null;sClose();sNote("");sInput.value="";}}
 const pin=$("pickerPin");pin.setAttribute("transform","translate("+pickProj.toXY([lng,lat]).join(" ")+")");pin.toggleAttribute("hidden",false);
 placeMarker(lng,lat,true);
 destMsg("Πινέζα στα "+distTxt([lng,lat]));
}
// Mapbox picker only: put the marker on the current pick (never touches the name field).
function placeMarker(lng,lat,ease){if(!pmap||!$("pickerSvg").hasAttribute("hidden"))return;if(!pmarker)pmarker=new mapboxgl.Marker({color:"#ce1436"}).setLngLat([lng,lat]).addTo(pmap);else pmarker.setLngLat([lng,lat]);if(ease)pmap.easeTo({center:[lng,lat],duration:400});}
function fitZone(){const bb=zoneBBox(zone);pmap.fitBounds([[bb.west,bb.south],[bb.east,bb.north]],{padding:20,duration:0});}
// Remove the picker's Mapbox map (and its WebGL context) and restore the SVG/credit state, so a later initPickerMap starts clean.
function dropPicker(){const m=pmap;pmap=null;pmarker=null;porigin=null;pickerTried=false;$("pickerSvg").toggleAttribute("hidden",false);$("pickerCredit").hidden=false;if(m)try{m.remove();}catch{/* already gone */}$("pickerMapbox").replaceChildren();}
function initPickerMap(){
 if(pickerTried||mode!=="home")return;pickerTried=true;if(!(cfg.mapboxToken&&window.mapboxgl))return;
 try{mapboxgl.accessToken=cfg.mapboxToken;let loaded=false;pmap=new mapboxgl.Map({container:"pickerMapbox",style:"mapbox://styles/mapbox/streets-v12",center:zone.center,zoom:13.5,cooperativeGestures:true,attributionControl:true,locale:MAP_LOCALE});
  pmap.on("load",()=>{loaded=true;pmap.addSource("zone",{type:"geojson",data:{type:"Feature",geometry:{type:"Polygon",coordinates:[circleRing(zone)]}}});pmap.addLayer({id:"zone-fill",type:"fill",source:"zone",paint:{"fill-color":"#dc1232","fill-opacity":.1}});pmap.addLayer({id:"zone-line",type:"line",source:"zone",paint:{"line-color":"#dc1232","line-width":2,"line-dasharray":[2,2]}});const sv=$("pickerSvg"),hadFocus=document.activeElement===sv;sv.toggleAttribute("hidden",true);$("pickerCredit").hidden=true;if(hadFocus)pmap.getCanvas().focus();const oe=document.createElement("div");oe.className="picker-origin";porigin=new mapboxgl.Marker({element:oe}).setLngLat(zone.center).addTo(pmap);fitZone();if(picked)placeMarker(picked.lng,picked.lat);});
  pmap.getCanvas().addEventListener("keydown",padKey);
  pmap.on("click",ev=>mapClick([ev.lngLat.lng,ev.lngLat.lat]));
  pmap.on("error",()=>{if(!loaded){$("pickerSvg").toggleAttribute("hidden",false);}});
 }catch{pmap=null;}
}
init();
