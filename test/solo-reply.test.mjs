import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/index.mjs";
import {demoApi} from "../public/demo.mjs";

test("solo ride sends the selected question to the model once and plays its answer",async t=>{
  process.env.OPENAI_API_KEY="test-key";
  process.env.HOST_ACCESS_CODE="test-code";
  delete process.env.BLOB_READ_WRITE_TOKEN;
  let now=1000, calls=0;
  t.mock.method(Date,"now",()=>now);
  const question="Πού πάμε μετά;",answer="Στο Μοναστηράκι πάμε!";
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const payload=JSON.parse(options.body);
    if(url==="/api/reply"){
      let status=200,result;
      await handler({method:"POST",url,body:payload},{status(s){status=s;return this;},setHeader(){},json(data){result=data;}});
      return Response.json(result,{status});
    }
    assert.equal(url,"https://api.openai.com/v1/chat/completions");
    calls++;
    const context=JSON.parse(payload.messages[1].content);
    assert.equal(context.question,question);
    assert.equal(context.destination,"Μοναστηράκι");
    return Response.json({choices:[{message:{content:answer}}]});
  });
  const act=(action,data)=>demoApi("/api/rooms/DEMO/"+action,data,"test-code");
  await demoApi("/api/rooms",{destinationId:"monastiraki"});
  let state=await act("start");
  await act("ack",{lineId:state.line.id});
  now+=6001;
  state=await act("state");
  state=await act("ack",{lineId:state.line.id});
  await act("host-question",{windowId:state.windowId,text:question});
  now+=10001;
  state=await act("state");
  assert.equal(state.line.text,question);
  await act("ack",{lineId:state.line.id});
  await act("state");
  await new Promise(resolve=>setImmediate(resolve));
  state=await act("state");
  assert.equal(state.line.text,answer);
  assert.equal(state.line.source,"openai");
  assert.equal(calls,1);
});
