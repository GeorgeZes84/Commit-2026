// Optional read-only Supabase access (PostgREST over plain fetch, no dependency).
// Uses the anon key only: RLS allows select and nothing else. Used by makeRoute() in providers.mjs.
const base=()=>{const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_ANON_KEY;return url&&key?{url:url.replace(/\/+$/,""),key}:null;};
async function get(path,signal){
 const c=base();if(!c)return null;
 const response=await fetch(c.url+"/rest/v1/"+path,{headers:{apikey:c.key,Authorization:"Bearer "+c.key,Accept:"application/json"},signal});
 if(!response.ok)throw Error("Supabase "+response.status);
 return response.json();
}
// All places, each with `picks` (array ordered by rank). null when Supabase is not configured.
export async function fetchPlacesWithPicks(){return get("places_with_picks?select=*&order=distance_m.asc");}
// One route row ({id,origin,destination,geometry,pois,meta}), or null when not configured / not found.
export async function fetchRoute(id,signal){const rows=await get("routes?select=*&id=eq."+encodeURIComponent(id),signal);return rows?rows[0]??null:null;}
