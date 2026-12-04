// Passengers type their own questions, so give them time; once everyone has asked, wrap up quickly.
export const QUESTION_WINDOW_MS=30000, ALL_ASKED_GRACE_MS=3000;
export class Room {
  constructor(code, hostToken, route, now=Date.now()) {
    this.code=code;this.hostToken=hostToken;this.route=route;this.phase="lobby";this.created=now;this.touched=now;this.players=new Map();this.questions=[];this.index=0;this.progress=0;this.line=null;this.pending=null;this.seq=0;this.selected=null;this.previous=[];this.windowId=0;this.windowEnd=0;this.deadline=0;
  }
  addPlayer(id,name){if(this.players.size>=50)throw Error("Το ταξί είναι γεμάτο");this.players.set(id,name);}
  request(kind,now){this.phase="generating";this.line=null;this.pending={id:++this.seq,kind};this.deadline=now+12000;return this.pending;}
  resolve(id,text,source,now){if(this.pending?.id!==id)return false;const {kind}=this.pending;this.pending=null;this.line={id,kind,role:kind==="passenger"?"passenger":"driver",text,source};this.phase="speaking";this.deadline=now+35000;this.previous.push({kind,text});return true;}
  start(now){if(this.phase!=="lobby")throw Error("Η διαδρομή έχει ήδη ξεκινήσει");this.request("intro",now);}
  drive(now){this.phase="driving";this.line=null;this.from=this.progress;this.to=this.route.pois[this.index]?.progress??1;this.driveStart=now;this.deadline=now+6000;}
  ack(id,now){if(this.phase!=="speaking"||this.line?.id!==id)return false;const kind=this.line.kind;this.line=null;if(kind==="intro"||kind==="answer"){this.drive(now);}else if(kind==="poi"){this.phase="window";this.windowId++;this.windowEnd=now+QUESTION_WINDOW_MS;this.questions=[];this.selected=null;}else if(kind==="passenger"){this.request("answer",now);}else if(kind==="arrival"){this.phase="done";this.progress=1;}return true;}
  submit(player,id,text,now){if(!this.players.has(player))throw Error("Μπες πρώτα στο ταξί");if(this.phase!=="window"||now>=this.windowEnd||id!==this.windowId)throw Error("Οι ερωτήσεις έκλεισαν");if(this.questions.some(q=>q.player===player))throw Error("Μία ερώτηση ανά επιβάτη σε κάθε στάση");if(this.questions.length>=50)throw Error("Η λίστα ερωτήσεων είναι γεμάτη");const q={id:this.windowId+":"+this.questions.length,player,name:this.players.get(player),text};this.questions.push(q);if(this.questions.length>=this.players.size)this.windowEnd=Math.min(this.windowEnd,now+ALL_ASKED_GRACE_MS);return q.id;}
  select(id){if(this.phase!=="window")throw Error("Οι ερωτήσεις έκλεισαν");const q=this.questions.find(q=>q.id===id);if(!q)throw Error("Η ερώτηση δεν βρέθηκε");this.selected=q;}
  // Host skips the question stop: drive on to the next destination without answering anything.
  next(now){if(this.phase!=="window")throw Error("Δεν περιμένουμε ερωτήσεις αυτή τη στιγμή");this.selected=null;this.index++;this.drive(now);}
  closeWindow(now){if(this.phase!=="window")return;const q=this.selected??this.questions[0];this.selected=q??null;this.index++;if(q){const pending=this.request("passenger",now);this.resolve(pending.id,q.text,"passenger",now);}else this.drive(now);}
  tick(now){if(this.phase==="driving"){this.progress=this.from+(this.to-this.from)*Math.min(1,Math.max(0,(now-this.driveStart)/6000));if(now>=this.deadline){this.progress=this.to;this.request(this.index<this.route.pois.length?"poi":"arrival",now);}}else if(this.phase==="window"&&now>=this.windowEnd)this.closeWindow(now);else if(this.phase==="speaking"&&now>=this.deadline)this.ack(this.line.id,now);}
  // All joined members see the shared question queue so anyone can steer the driver.
  view(member=false,player=null){return {code:this.code,phase:this.phase,route:this.route,progress:this.progress,line:this.line,windowId:this.windowId,windowEnd:this.windowEnd,serverNow:Date.now(),playerCount:this.players.size,hasSubmitted:this.questions.some(q=>q.player===player),questions:member?this.questions.map(({id,name,text})=>({id,name,text})):[],selected:member?this.selected?.id:null,currentPoi:this.route.pois[Math.min(this.index,this.route.pois.length-1)]?.name??null};}
}
