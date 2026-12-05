import {setGeoDeps} from "../src/destination.mjs";
const CENTER=[23.729095,37.978615],RADIUS_M=1500;
export const distanceM=(a,b)=>{const R=6371008.8,r=x=>x*Math.PI/180,dLat=r(b[1]-a[1]),dLng=r(b[0]-a[0]);const h=Math.sin(dLat/2)**2+Math.cos(r(a[1]))*Math.cos(r(b[1]))*Math.sin(dLng/2)**2;return 2*R*Math.asin(Math.sqrt(h));};
export const fakeZone={CENTER,RADIUS_M,inZone:c=>distanceM(CENTER,c)<=RADIUS_M};
// Deterministic raw route (Supabase row shape) ending at the requested coord; records the args it was called with.
export function installFakes(calls=[],impl){
 const buildRoute=impl||(async args=>{
  calls.push(args);const [lng,lat]=args.coord,o={lat:37.978615,lng:23.729095},d={lat,lng},tag=args.id.replace(/\W/g,"");
  return {id:args.id,origin:o,destination:d,geometry:[o,{lat:(o.lat+lat)/2,lng:(o.lng+lng)/2+0.0003},d],
   pois:[{id:tag+"-1",name:"Stop 1",location:{lat:(o.lat*3+lat)/4,lng:(o.lng*3+lng)/4},routeProgress:0.3,picks:[]},{id:tag+"-2",name:"Stop 2",location:{lat:(o.lat+lat*3)/4,lng:(o.lng+lng*3)/4},routeProgress:0.7,picks:[]}],meta:{destination_name:args.name}};
 });
 setGeoDeps({zone:fakeZone,buildRoute});return calls;
}
