import {gridToleranceMm} from './grid-alignment.ts';
import type {XY} from './trade-drawing.ts';

// Never move a native insert or assume that an off-grid head covers a cell.
export function matchFireGrid(points:XY[],heads:{handle:string;point:XY}[],scale:number){
  const used=new Set<number>(),ids=new Set<string>();
  const checks=new Set<string>();
  for(const h of heads){
    if(ids.has(h.handle)){checks.add('Resolve duplicate head identifiers');continue}
    ids.add(h.handle);
    const hits:number[]=[];
    points.forEach((p,i)=>{
      if(Math.hypot(p.x-h.point.x,p.y-h.point.y)*scale<=gridToleranceMm)hits.push(i);
    });
    if(hits.length!==1||used.has(hits[0]!)){
      checks.add('Resolve off-grid or overlapping heads before filling gaps');
      continue;
    }
    used.add(hits[0]!);
  }
  return {checks,matched:used.size,missing:points.filter((_,i)=>!used.has(i))};
}
