import {endpointMatches,systems,type Answers,type Branch,type routeNetworks} from './trade-routing.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import type {Geometry} from './trade-drawing.ts';

type Network=ReturnType<typeof routeNetworks>[number];
type Mark=Geometry['marks'][number];
export function serviceTrace(g:Geometry,marks:Mark[],answers:Answers,{id,route}:Network){
  const system=systems[id]!;
  const byId=new Map(marks.map(m=>[m.handle,m]));
  const parents=new Map<string,Branch>();
  const ambiguous=new Set<string>();
  for(const branch of route.branches){
    if(parents.has(branch.to))ambiguous.add(branch.to);
    parents.set(branch.to,branch);
  }
  return (m:Mark)=>{
      const issues=new Set<string>();
      const seen=new Set<string>();
      let current:Mark|undefined=m;
      let length=0;
      let proposed=false;
      while(current){
        if(seen.has(current.handle)){issues.add('Resolve a cyclic connection');current=undefined;break}
        seen.add(current.handle);
        if(current.mode!=='block')proposed=true;
        if(current.code===system.root)break;
        const b:Branch|undefined=parents.get(current.handle);
        const from:Mark|undefined=b&&byId.get(b.from);
        if(ambiguous.has(current.handle)||!b||!from||b.points.length<2||!endpointMatches(g,answers,id,current,b.points.at(-1)!)||!endpointMatches(g,answers,id,from,b.points[0]!)){
          issues.add('Confirm '+system.supply+' and endpoints within 2 mm');current=undefined;break;
        }
        if(b.coordinationHold)issues.add('Review discipline clashes');
        if(b.crossings.length||b.wallEnds?.length||b.nearWallMm!==undefined||b.interiorHold)issues.add('Resolve wall contacts');
        for(let i=1;i<b.points.length;i++){
          const p=b.points[i-1]!,q=b.points[i]!;
          const mm=Math.hypot(p.x-q.x,p.y-q.y)*g.mmPerPoint;
          if(!Number.isFinite(mm)||mm<=gridToleranceMm)issues.add('Review degenerate duct or pipe segment');
          length+=mm;
        }
        current=from;
      }
      return {current,length,proposed,issues,seen};
  };
}
