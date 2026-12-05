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
test("ttsBody puts a break between the driver's sentences, in the request only",()=>{
 const line="Καλώς τον, αρχηγέ. Η κίνηση σήμερα έχει γίνει χάλια. Στον δρόμο θα δεις τι εννοώ. Τι έκανες στο SuiHub;";
 const said="Καλώς τον, αρχηγέ. Η κίνηση σήμερα έχει γίνει χάλια. Στον δρόμο θα δεις τι εννοώ. Τι έκανες στο Σούι Χαμπ?"; // what the voice gets, before breaks
 const v2={ELEVENLABS_MODEL_ID:undefined,ELEVENLABS_SENTENCE_BREAK:undefined};
 withEnv(v2,()=>{
  assert.equal(ttsBody(line,"driver").text,'Καλώς τον, αρχηγέ. <break time="0.4s" /> Η κίνηση σήμερα έχει γίνει χάλια. <break time="0.4s" /> Στον δρόμο θα δεις τι εννοώ. <break time="0.4s" /> Τι έκανες στο Σούι Χαμπ?');
  assert.equal(ttsBody("Έτοιμοι; ","driver").text,"Έτοιμοι? "); // never after the last sentence
  assert.equal(ttsBody("Είπε «Κάρτα»; Όχι!","driver").text,'Είπε «Κάρτα»? <break time="0.4s" /> Όχι!');
  assert.equal(ttsBody("Πρώτη στροφή... κάτω!","driver").text,'Πρώτη στροφή... <break time="0.4s" /> κάτω!');
  assert.equal(ttsBody(line,"passenger").text,ttsText(line.replace("SuiHub","Σούι Χαμπ")));
  assert.equal(ttsBody("Ένα. Δύο. Τρία. Τέσσερα. Πέντε. Έξι. Επτά. Οχτώ. Εννιά.","driver").text.match(/<break /g).length,6);
  assert.equal(ttsBody("Ένα. Δύο. Τρία. Τέσσερα. Πέντε. Έξι. Επτά. Οχτώ.","driver").text.endsWith('Έξι. <break time="0.4s" /> Επτά. Οχτώ.'),true);
 });
 for(const model of ["eleven_turbo_v2","eleven_turbo_v2_5","eleven_flash_v2","eleven_flash_v2_5"])withEnv({...v2,ELEVENLABS_MODEL_ID:model},()=>assert.match(ttsBody(line,"driver").text,/<break time="0.4s" \/>/,model));
 for(const model of ["eleven_v3","eleven_v3_alpha","eleven_v4"])withEnv({...v2,ELEVENLABS_MODEL_ID:model},()=>assert.equal(ttsBody(line,"driver").text,said,model));
 const pause=v=>withEnv({...v2,ELEVENLABS_SENTENCE_BREAK:v},()=>ttsBody("Ένα. Δύο.","driver").text);
 assert.equal(pause("1.5"),'Ένα. <break time="1.5s" /> Δύο.');
 assert.equal(pause("9"),'Ένα. <break time="3s" /> Δύο.');
 assert.equal(pause("abc"),'Ένα. <break time="0.4s" /> Δύο.');
 for(const off of ["0","-1"])assert.equal(pause(off),"Ένα. Δύο.",off);
 assert.equal(ttsText(line).length,line.length);
});
test("ttsBody trims the model id from the env, so a stray space or newline does not turn the breaks off",()=>{
 for(const model of ["eleven_multilingual_v2 ","eleven_multilingual_v2\n"," eleven_turbo_v2_5\r\n","  "])withEnv({ELEVENLABS_MODEL_ID:model,ELEVENLABS_SENTENCE_BREAK:undefined},()=>{
  const body=ttsBody("Ένα. Δύο.","driver");
  assert.equal(body.model_id,model.trim()||"eleven_multilingual_v2",JSON.stringify(model));
  assert.equal(body.text,'Ένα. <break time="0.4s" /> Δύο.',JSON.stringify(model));
 });
});
