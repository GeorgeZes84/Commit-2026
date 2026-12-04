import test from "node:test";
import assert from "node:assert/strict";
import {createTranslator, MAX_TRANSLATE_CHARS} from "../src/translate.mjs";

const okFetch = (en, calls = []) => async (url, init) => {
  calls.push(JSON.parse(init.body));
  return {ok: true, json: async () => ({choices: [{message: {content: JSON.stringify({en})}}]})};
};

test("translate returns 204 without an OpenAI key", async () => {
  const translate = createTranslator({apiKey: ""});
  assert.deepEqual(await translate("Καλησπέρα"), {status: 204});
});

test("translate rejects missing and oversized text", async () => {
  const translate = createTranslator({apiKey: "k", fetchImpl: okFetch("x")});
  assert.equal((await translate(undefined)).status, 400);
  assert.equal((await translate("   ")).status, 400);
  assert.equal((await translate("α".repeat(MAX_TRANSLATE_CHARS + 1))).status, 400);
});

test("translate returns English, sends the text as data and caches it", async () => {
  const calls = [];
  const translate = createTranslator({apiKey: "k", fetchImpl: okFetch("Good evening, mate.", calls)});
  assert.deepEqual(await translate("Καλησπέρα, φίλε μου."), {status: 200, body: {en: "Good evening, mate."}});
  assert.deepEqual(await translate("Καλησπέρα, φίλε μου."), {status: 200, body: {en: "Good evening, mate."}});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages[1].content, JSON.stringify({text: "Καλησπέρα, φίλε μου."}));
});

test("translate answers 502 on upstream failure and does not throw", async () => {
  const failing = createTranslator({apiKey: "k", fetchImpl: async () => ({ok: false, status: 500})});
  assert.equal((await failing("Γεια")).status, 502);
  const broken = createTranslator({apiKey: "k", fetchImpl: async () => { throw Error("network"); }});
  assert.equal((await broken("Γεια")).status, 502);
  const empty = createTranslator({apiKey: "k", fetchImpl: okFetch("")});
  assert.equal((await empty("Γεια")).status, 502);
});
