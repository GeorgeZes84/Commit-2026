// Drives one host/solo ride through the driver story API (docs/DRIVER_API.md).
// One request at a time: /ask jumps the queue, /next never runs while /ask is pending.
export function createStory({fetchJson,speak,onEnd=()=>{}}){
 let rideId=null,done=false,chain=Promise.resolve(),pendingAsk=0,stopped=false;
 const run=task=>(chain=chain.then(task).catch(()=>{}));
 const say=async line=>{if(line&&!stopped)await speak(line);};
 const step=()=>run(async()=>{if(stopped||pendingAsk)return;if(done){stopped=true;return onEnd();}const r=await fetchJson("/api/driver/rides/"+rideId+"/next");done=r.done;if(!r.line){stopped=true;return onEnd();}await say(r.line);if(!pendingAsk)step();});
 return{
  async start(){const r=await fetchJson("/api/driver/rides",{});rideId=r.rideId;done=r.done;run(async()=>{await say(r.line);step();});return r;},
  ask(text){pendingAsk++;return run(async()=>{try{const r=await fetchJson("/api/driver/rides/"+rideId+"/ask",{text});await say(r.line);}finally{pendingAsk--;}if(!pendingAsk)step();});},
  get rideId(){return rideId;},get done(){return done;},stop(){stopped=true;}
 };
}
