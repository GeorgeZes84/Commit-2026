// Shared room storage for the Vercel API. Upstash Redis (free tier) when its REST keys are set, Vercel Blob otherwise.
// Both expose get(code) -> {text, etag} | null and put(code, text, etag|null) -> true, or false when someone else wrote first.
import {randomBytes} from "node:crypto";
import {get,put,BlobPreconditionFailedError} from "@vercel/blob";

export const ROOM_TTL_MS=7500000; // rooms expire after two hours; keep the key a little longer
export const redisEnv=env=>{const url=env.UPSTASH_REDIS_REST_URL||env.KV_REST_API_URL,token=env.UPSTASH_REDIS_REST_TOKEN||env.KV_REST_API_TOKEN;return url&&token?{url:url.replace(/\/+$/,""),token}:null;};
// Write only if the stored version still matches the one we read ("" = the room must not exist yet).
export const CAS=`local v=redis.call('HGET',KEYS[1],'v')
if not v then v='' end
if v~=ARGV[1] then return 0 end
redis.call('HSET',KEYS[1],'v',ARGV[2],'d',ARGV[3])
redis.call('PEXPIRE',KEYS[1],ARGV[4])
return 1`;

export function redisStore({url,token},fetchImpl=fetch){
 const key=code=>"aua:room:"+code;
 async function call(command){
  const res=await fetchImpl(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(command),signal:AbortSignal.timeout(5000)});
  const body=await res.json().catch(()=>({}));
  if(!res.ok||body.error)throw Error("Redis: "+(body.error||res.status));
  return body.result;
 }
 return {
  kind:"redis",
  async get(code){const [v,d]=await call(["HMGET",key(code),"v","d"])??[];return d?{text:d,etag:v||""}:null;},
  async put(code,text,etag){const next=randomBytes(8).toString("hex");return Number(await call(["EVAL",CAS,"1",key(code),etag||"",next,text,String(ROOM_TTL_MS)]))===1;}
 };
}

export function blobStore(){
 const pathname=code=>"aua/rooms/"+code+".json";
 return {
  kind:"blob",
  async get(code){const x=await get(pathname(code),{access:"private",useCache:false});if(!x?.stream)return null;return {text:await new Response(x.stream).text(),etag:x.blob.etag};},
  async put(code,text,etag){try{await put(pathname(code),text,{access:"private",addRandomSuffix:false,contentType:"application/json",...(etag?{allowOverwrite:true,ifMatch:etag}:{allowOverwrite:false})});return true;}catch(e){if(e instanceof BlobPreconditionFailedError)return false;throw e;}}
 };
}

export function roomStore(env=process.env){
 const redis=redisEnv(env);
 if(redis)return redisStore(redis);
 if(env.BLOB_READ_WRITE_TOKEN)return blobStore();
 return null;
}
