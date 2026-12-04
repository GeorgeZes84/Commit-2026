// Drives one host/solo ride through the driver story API (docs/DRIVER_API.md).
// intro → stop 1 → (chat pause) → stop 2 → … → arrival. After every stop the passenger gets
// `pauseMs` to type; a message is answered at once and then the story moves to the next stop.
// One request at a time: /ask jumps the queue, /next never runs while /ask is pending.
// Every reply carries a signed `state` that is sent back with the next call (needed on Vercel).
export function createStory({fetchJson,speak,onEnd=()=>{},onPause=()=>{},pauseMs=0}){
 let rideId=null,state=null,done=false,chain=Promise.resolve(),pendingAsk=0,stopped=false,wake=null;
 const run=task=>(chain=chain.then(task).catch(()=>{}));
 const say=async line=>{if(line&&!stopped)await speak(line);};
 // Chat window after a stop: ends after pauseMs, or as soon as the passenger sends a message.
 const pause=()=>{if(!pauseMs||stopped||done)return;onPause(pauseMs);return new Promise(r=>{const t=setTimeout(()=>{wake=null;r();},pauseMs);wake=()=>{clearTimeout(t);wake=null;r();};});};
 const step=()=>run(async()=>{if(stopped||pendingAsk)return;if(done){stopped=true;return onEnd();}const r=await fetchJson("/api/driver/rides/"+rideId+"/next",{state});state=r.state??state;done=r.done;if(!r.line){stopped=true;return onEnd();}await say(r.line);if(r.line.kind==="poi"&&!pendingAsk)await pause();if(!pendingAsk)step();});
 return{
  async start(){const r=await fetchJson("/api/driver/rides",{});rideId=r.rideId;state=r.state??null;done=r.done;run(async()=>{await say(r.line);step();});return r;},
  ask(text){pendingAsk++;wake?.();return run(async()=>{try{const r=await fetchJson("/api/driver/rides/"+rideId+"/ask",{text,state});state=r.state??state;await say(r.line);}finally{pendingAsk--;}if(!pendingAsk)step();});},
  get rideId(){return rideId;},get state(){return state;},get done(){return done;},stop(){stopped=true;wake?.();}
 };
}
