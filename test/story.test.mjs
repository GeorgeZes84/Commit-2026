import test from "node:test";
import assert from "node:assert/strict";
import {createStory} from "../public/story.mjs";

test("story plays intro, stops in order, and an ask before continuing", async()=>{
 const calls=[],spoken=[];let n=0;
 const fetchJson=async(path,data)=>{calls.push(path.split("/").pop());await new Promise(r=>setTimeout(r,1));
  if(path==="/api/driver/rides")return{rideId:"r1",plan:{title:"t"},line:{text:"intro"},done:false};
  if(path.endsWith("/ask"))return{line:{text:"answer:"+data.text},done:false};
  n++;return n>3?{line:null,done:true}:{line:{text:"stop"+n},done:n===3};};
 let ended;const finished=new Promise(r=>ended=r);
 const s=createStory({fetchJson,speak:async l=>{spoken.push(l.text);if(l.text==="stop1")s.ask("why");},onEnd:ended});
 await s.start();await finished;
 assert.deepEqual(spoken,["intro","stop1","answer:why","stop2","stop3"]);
 assert.deepEqual(calls,["rides","next","ask","next","next"]);
});
