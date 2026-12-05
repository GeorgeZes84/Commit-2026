import test from "node:test";
import assert from "node:assert/strict";
import {ttsText,ttsBody} from "../src/providers.mjs";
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
 assert.equal(ttsBody("Πού πας; Στο Σύνταγμα.","driver").text,"Πού πας? Στο Σύνταγμα.");
 assert.equal(ttsBody("Έτοιμοι;","passenger").text,"Έτοιμοι?");
});
test("in a mostly Greek line a ; after a Latin word is a question too",()=>{
 assert.equal(ttsText("Τι έκανες στο SuiHub;"),"Τι έκανες στο SuiHub?");
 assert.equal(ttsText("Από το SuiHub; Hackathon; Άσ' τα, αρχηγέ. Στην εποχή μου, όταν κάτι χαλούσε, το φτιάχναμε."),"Από το SuiHub? Hackathon? Άσ' τα, αρχηγέ. Στην εποχή μου, όταν κάτι χαλούσε, το φτιάχναμε."); // the canned intro
 assert.equal(ttsText("Πήγες με «Uber»; Καλά έκανες."),"Πήγες με «Uber»? Καλά έκανες.");
 for(const s of ["Τι έκανες στο SuiHub;","Από το SuiHub; Hackathon; Άσ' τα, αρχηγέ. Στην εποχή μου, όταν κάτι χαλούσε, το φτιάχναμε."])assert.equal(ttsText(s).length,s.length);
});
