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

test("after each stop the passenger gets a chat pause; a message ends it and the story continues", async()=>{
 const spoken=[],pauses=[];let n=0;
 const fetchJson=async(path,data)=>{
  if(path==="/api/driver/rides")return{rideId:"r1",line:{kind:"intro",text:"intro"},done:false,state:"s0"};
  if(path.endsWith("/ask"))return{line:{kind:"answer",text:"answer:"+data.state},done:false,state:"s2"};
  n++;if(n===2)assert.equal(data.state,"s2");return n>2?{line:null,done:true}:{line:{kind:n===2?"arrival":"poi",text:"stop"+n},done:n===2,state:"s"+n};};
 let ended;const finished=new Promise(r=>ended=r);
 const s=createStory({fetchJson,pauseMs:60000,onPause:ms=>{pauses.push(ms);setTimeout(()=>s.ask("hi"),5);},speak:async l=>{spoken.push(l.text);},onEnd:ended});
 await s.start();await finished;
 assert.deepEqual(spoken,["intro","answer:s0","stop1","answer:s1","stop2"]);
 assert.deepEqual(pauses,[60000,60000]); // after the intro and the stop, none after the arrival; each message cut it short
});

test("waiting for the passenger has no time limit; skip() continues without an answer", async()=>{
 const spoken=[];let n=0;
 const fetchJson=async path=>{if(path==="/api/driver/rides")return{rideId:"r",line:{kind:"intro",text:"intro"},done:false};n++;return{line:{kind:n===1?"poi":"arrival",text:"l"+n},done:n===2};};
 let ended;const finished=new Promise(r=>ended=r);
 const s=createStory({fetchJson,pauseMs:Infinity,onPause:()=>setTimeout(()=>s.skip(),5),speak:async l=>{spoken.push(l.text);},onEnd:ended});
 await s.start();await finished;
 assert.deepEqual(spoken,["intro","l1","l2"]);
});

test("start(body) posts the body to /api/driver/rides, and no body posts {}",async()=>{
 const sent=[];
 const fetchJson=async(path,data)=>{sent.push([path,data]);return{rideId:"r",line:null,done:true};};
 const dest={destination:{lat:37.975,lng:23.734,name:"Ερμού 20"}};
 await createStory({fetchJson,speak:async()=>{}}).start(dest);
 await createStory({fetchJson,speak:async()=>{}}).start();
 assert.deepEqual(sent[0],["/api/driver/rides",dest]);
 assert.deepEqual(sent[1],["/api/driver/rides",{}]);
});
