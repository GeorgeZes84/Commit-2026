import test from "node:test";
import assert from "node:assert/strict";
import {claimSession,isKnownSession,listSessions,sessionByCode} from "../src/sessions.mjs";

test("catalog has twenty unique four-letter codes",()=>{
  const sessions=listSessions();
  assert.equal(sessions.length,20);
  const codes=sessions.map(s=>s.code);
  assert.equal(new Set(codes).size,20);
  for(const code of codes)assert.match(code,/^[A-Z]{4}$/);
});

test("claimSession picks a free predefined room",()=>{
  const first=claimSession([]);
  assert.equal(isKnownSession(first.code),true);
  const second=claimSession([first.code]);
  assert.notEqual(second.code,first.code);
  assert.equal(sessionByCode(first.code).joinPath,"/?join="+first.code);
});

test("claimSession fails when the pool is exhausted",()=>{
  const all=listSessions().map(s=>s.code);
  assert.throws(()=>claimSession(all),/γεμάτα/);
});
