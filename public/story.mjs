// Drives one host/solo ride through the driver story API (docs/DRIVER_API.md).
// A conversation: intro → (your turn) → stop 1 → (your turn) → … → arrival. The driver ends the intro with a
// question and asks again at some stops, never two in a row; after the intro and every stop the ride waits
// `pauseMs` (Infinity = until you answer or call skip()) for the passenger. An answer gets a short reaction,
// then the story moves to the next stop.
// One request at a time: /ask jumps the queue, /next never runs while /ask is pending.
// Every reply carries a signed `state` that is sent back with the next call (needed on Vercel).
export function createStory({fetchJson,speak,onEnd=()=>{},onPause=()=>{},pauseMs=0}){
 let rideId=null,state=null,done=false,chain=Promise.resolve(),pendingAsk=0,stopped=false,wake=null;
 const run=task=>(chain=chain.then(task).catch(()=>{}));
 const say=async line=>{if(line&&!stopped)await speak(line);};
 // Chat window after a stop: ends after pauseMs, or as soon as the passenger sends a message.
 const pause=()=>{if(!pauseMs||stopped||done)return;onPause(pauseMs);return new Promise(r=>{const t=Number.isFinite(pauseMs)?setTimeout(()=>{wake=null;r();},pauseMs):0;wake=()=>{clearTimeout(t);wake=null;r();};});};
 const turn=async line=>{await say(line);if((line?.kind==="poi"||line?.kind==="intro")&&!pendingAsk)await pause();};
 const step=()=>run(async()=>{if(stopped||pendingAsk)return;if(done){stopped=true;return onEnd();}const r=await fetchJson("/api/driver/rides/"+rideId+"/next",{state});state=r.state??state;done=r.done;if(!r.line){stopped=true;return onEnd();}await turn(r.line);if(!pendingAsk)step();});
 return{
  async start(body){const r=await fetchJson("/api/driver/rides",body??{});rideId=r.rideId;state=r.state??null;done=r.done;run(async()=>{await turn(r.line);if(!pendingAsk)step();});return r;},
  ask(text){pendingAsk++;wake?.();return run(async()=>{try{const r=await fetchJson("/api/driver/rides/"+rideId+"/ask",{text,state});state=r.state??state;await say(r.line);}finally{pendingAsk--;}if(!pendingAsk)step();});},
  get rideId(){return rideId;},get state(){return state;},get done(){return done;},skip(){wake?.();},get waiting(){return wake!=null;},stop(){stopped=true;wake?.();}
 };
}
