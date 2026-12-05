import test from "node:test";
import assert from "node:assert/strict";
import {ttsText,ttsBody} from "../src/providers.mjs";
// Run fn with these env vars (undefined = unset), then put the old values back.
const withEnv=(vars,fn)=>{const old={};for(const k in vars){old[k]=process.env[k];if(vars[k]===undefined)delete process.env[k];else process.env[k]=vars[k];}try{return fn();}finally{for(const k in old){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}};
test("Greek ; ending a question is read as ? by TTS",()=>{
 assert.equal(ttsText("Έτοιμοι;"),"Έτοιμοι?");
 assert.equal(ttsText("Πού πας; Στο Σύνταγμα."),"Πού πας? Στο Σύνταγμα.");
 assert.equal(ttsText("«Κάρτα;»"),"«Κάρτα?»");
 assert.equal(ttsText("Είπε «Κάρτα»; Όχι."),"Είπε «Κάρτα»? Όχι.");
 assert.equal(ttsText("Τι ώρα είναι;"),"Τι ώρα είναι?");
 assert.equal(ttsText("Τι λες;\nΚαλά."),"Τι λες?\nΚαλά.");
});
test("other semicolons are left alone",()=>{
 for(const s of ["Uber; Bolt","line 2; next","a;b","Αθήνα;Πειραιάς","3;"])assert.equal(ttsText(s),s);
});
test("ttsText keeps the length so timestamp alignment still maps onto the text",()=>{
 for(const s of ["Έτοιμοι;","Πού πας; Στο Σύνταγμα.","«Κάρτα;»","ἆρα;","Τι;","Uber; Bolt; Πάμε;"])assert.equal(ttsText(s).length,s.length);
});
test("ttsBody sends the converted text",()=>{
 assert.equal(withEnv({ELEVENLABS_SENTENCE_BREAK:"0"},()=>ttsBody("Πού πας; Στο Σύνταγμα.","driver").text),"Πού πας? Στο Σύνταγμα.");
 assert.equal(ttsBody("Έτοιμοι;","passenger").text,"Έτοιμοι?");
});
test("a ; after a Latin word is left alone, but SuiHub is sent the Greek way so its question still gets a ?",()=>{
 assert.equal(ttsText("Τι έκανες στο SuiHub;"),"Τι έκανες στο SuiHub;");
 assert.equal(ttsText("Πήγες με «Uber»; Καλά έκανες."),"Πήγες με «Uber»; Καλά έκανες.");
 assert.equal(ttsBody("Τι έκανες στο SuiHub;","passenger").text,"Τι έκανες στο Σούι Χαμπ?");
 assert.equal(ttsBody("Από το Sui Hub; Hackathon; Άσ' τα.","passenger").text,"Από το Σούι Χαμπ? Hackathon; Άσ' τα.");
});
const v2={ELEVENLABS_MODEL_ID:undefined,ELEVENLABS_SENTENCE_BREAK:undefined}; // the default model, multilingual v2
test("ttsBody puts a break between the driver's sentences, none after the last, at most 6, in the request only",()=>withEnv(v2,()=>{
 const line="Καλώς τον, αρχηγέ. Η κίνηση έχει γίνει χάλια. Τι έκανες στο SuiHub;";
 assert.equal(ttsBody(line,"driver").text,'Καλώς τον, αρχηγέ. <break time="0.4s" /> Η κίνηση έχει γίνει χάλια. <break time="0.4s" /> Τι έκανες στο Σούι Χαμπ?');
 assert.equal(ttsBody("Έτοιμοι; ","driver").text,"Έτοιμοι? ");
 assert.equal(ttsBody("Ένα. Δύο. Τρία. Τέσσερα. Πέντε. Έξι. Επτά. Οχτώ. Εννιά.","driver").text.match(/<break /g).length,6);
 assert.doesNotMatch(ttsBody(line,"passenger").text,/<break/);
}));
test("no breaks on v3 or with ELEVENLABS_SENTENCE_BREAK=0",()=>{
 assert.equal(withEnv({...v2,ELEVENLABS_MODEL_ID:"eleven_v3"},()=>ttsBody("Ένα. Δύο.","driver").text),"Ένα. Δύο.");
 assert.equal(withEnv({...v2,ELEVENLABS_SENTENCE_BREAK:"0"},()=>ttsBody("Ένα. Δύο.","driver").text),"Ένα. Δύο.");
});
test("ttsBody trims the model id from the env, so a stray newline does not turn the breaks off",()=>withEnv({...v2,ELEVENLABS_MODEL_ID:"eleven_multilingual_v2\n"},()=>{
 const body=ttsBody("Ένα. Δύο.","driver");
 assert.equal(body.model_id,"eleven_multilingual_v2");
 assert.equal(body.text,'Ένα. <break time="0.4s" /> Δύο.');
}));
