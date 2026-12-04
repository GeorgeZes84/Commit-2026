import {readFileSync} from "node:fs";
import {randomInt} from "node:crypto";
import QRCode from "qrcode";

const catalog=JSON.parse(readFileSync(new URL("../data/sessions.json",import.meta.url),"utf8"));
const byCode=new Map(catalog.sessions.map(s=>[s.code.toUpperCase(),s]));

export function listSessions(){return catalog.sessions.map(({id,code,label,joinPath})=>({id,code,label,joinPath}));}
export function sessionByCode(code){return byCode.get(String(code||"").toUpperCase())||null;}
export function isKnownSession(code){return byCode.has(String(code||"").toUpperCase());}

/** Pick a random free predefined session. occupied = Set/array of active codes. */
export function claimSession(occupied){
  const busy=new Set([...occupied].map(c=>String(c).toUpperCase()));
  const free=catalog.sessions.filter(s=>!busy.has(s.code));
  if(!free.length)throw Object.assign(Error("Όλα τα δωμάτια είναι γεμάτα. Δοκίμασε σε λίγο."),{status:503});
  return free[randomInt(free.length)];
}

export async function joinAssets(code,origin){
  const session=sessionByCode(code);
  if(!session)throw Object.assign(Error("Άγνωστος κωδικός δωματίου"),{status:404});
  const base=String(origin||"").replace(/\/$/,"");
  const joinUrl=base+session.joinPath;
  // Prefer live QR for the current public origin; fall back to the baked QR for the catalog base.
  const qr=base?await QRCode.toDataURL(joinUrl,{margin:2,width:256}):session.qr;
  return {code:session.code,label:session.label,joinPath:session.joinPath,joinUrl,qr};
}
