import {gridToleranceMm} from './grid-alignment.ts';
import {systems} from './trade-routing.ts';

// WPR sets where each service runs. Depths are measured down from the slab
// above, or down from this floor for services below it, so one set of heights
// works for every storey height. No height is ever assumed.
export const heightPlaces={ceiling:'Below the slab above',floor:'Below this floor'} as const;
export type HeightRange={place:keyof typeof heightPlaces;fromMm:number;toMm:number;widthMm:number};
export type ServiceHeights={gapMm:number;services:Record<string,HeightRange>};
export const maxDepthMm=1500,maxWidthMm=5000,maxGapMm=500;

// A horizontal run to a riser follows the service that the riser carries.
export const heightService=(id:string)=>systems[id]?.verticalOf??id;
export const heightServices=Object.entries(systems).filter(([,s])=>!s.verticalOf).map(([id,s])=>({id,name:s.name}));
export const heightFor=(heights:ServiceHeights,id:string):HeightRange|undefined=>heights.services[heightService(id)];

export function heightsProblem({gapMm,services}:ServiceHeights){
  const within=(n:number,low:number,high:number)=>Number.isFinite(n)&&n>=low&&n<=high;
  if(!within(gapMm,0,maxGapMm))return 'Enter a clear gap from 0 to '+maxGapMm+' mm.';
  for(const [id,r] of Object.entries(services)){
    const service=heightServices.find(s=>s.id===id);
    if(!service)return 'Unknown service '+id+'.';
    if(!within(r.fromMm,0,maxDepthMm)||!within(r.toMm,0,maxDepthMm)||r.fromMm>=r.toMm)
      return service.name+': the top must be above the bottom, both from 0 to '+maxDepthMm+' mm.';
    if(!within(r.widthMm,1,maxWidthMm))return service.name+': enter the widest size, from 1 to '+maxWidthMm+' mm.';
  }
}

// Whole ranges are compared, so any slope or offset inside a range is covered.
// Depths stop at 1.5 m, which keeps ceiling services above the floor slab.
export function rangesApart(a:HeightRange,b:HeightRange,gapMm:number){
  return a.place!==b.place||Math.max(a.fromMm,b.fromMm)-Math.min(a.toMm,b.toMm)>=gapMm+gridToleranceMm;
}
// Each run drops or rises at its ends, outside its own height range.
export const dropReachMm=(a:HeightRange,b:HeightRange,gapMm:number)=>(a.widthMm+b.widthMm)/2+gapMm+gridToleranceMm;

export function heightLine(id:string,r:HeightRange|undefined){
  const name=systems[id]?.name??id;
  return name+' '+(r?r.fromMm+'-'+r.toMm+' mm '+heightPlaces[r.place].toLowerCase():'height not set');
}
