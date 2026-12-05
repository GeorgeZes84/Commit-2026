import test from "node:test";
import assert from "node:assert/strict";
// kostas.mjs draws on a canvas when it loads; these stubs are enough to import it without a browser.
globalThis.document ??= {getElementById:()=>({getContext:()=>({}),style:{}})};
globalThis.Image ??= class {};
const {tagged}=await import("../public/kostas.mjs");
test("the mouth stays closed on <break> tag characters in the alignment",()=>{
 const chars=[..."Ναι. <break time=\"0.4s\" /> Όχι."];
 const silent=tagged(chars);
 assert.deepEqual(chars.filter((c,i)=>silent[i]).join(""),"<break time=\"0.4s\" />");
 assert.deepEqual(tagged([..."Ναι. Όχι."]),Array(9).fill(false));
});
