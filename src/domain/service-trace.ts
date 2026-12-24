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
          if(!Number.isFinite(mm)||mm<=gridToleranceMm)issues.add('Review degenerate route segment');
          length+=mm;
        }
        current=from;
      }
      return {current,length,proposed,issues,seen};
  };
}

// Follow service dependencies using the same coordinated branches as the drawings.
export function sourceConnections(g:Geometry,answers:Answers,sheets:{trade:string;networks:Network[]}[]){
 const rows=new Map<string,{trade:string;service:string;handle:string;chain:string;issues:string[];proposed:boolean;point:Mark['point']}>();
 for(const {trade,networks} of sheets){
 const marks=g.marks.filter(m=>m.trade===trade);
 const seen=new Set<string>(),duplicates=new Set<string>();
 for(const m of marks){if(seen.has(m.handle))duplicates.add(m.handle);seen.add(m.handle)}
 const traces=new Map(networks.map(n=>[n.id,serviceTrace(g,marks,answers,n)]));
 for(const {id} of networks){
 const system=systems[id]!;
 for(const m of marks){
 if(!system.codes.includes(m.code)||!system.root)continue;
 const key=JSON.stringify([trade,id,m.handle]);
 if(rows.has(key))continue;
 const issues=new Set<string>(),chain=new Set<string>(),visited=new Set<string>();
 let proposed=false;
 function follow(service:string,terminal:Mark){
 const spec=systems[service],trace=traces.get(service);
 if(!spec||!trace){issues.add('Check upstream service '+service);return}
 if(visited.has(service)){issues.add('Review repeated service '+service);return}
 visited.add(service);
 if(duplicates.has(terminal.handle)){issues.add('Resolve duplicate handle '+terminal.handle);return}
 if(!marks.some(x=>x.code===spec.root&&(x.mode==='block'||x.design))){
 issues.add('Locate '+spec.supply+' ('+spec.root+') on the source plan');return;
 }
 const result=trace(terminal);
 for(const issue of result.issues)issues.add(issue);
 if([...result.seen].some(h=>duplicates.has(h))){issues.add('Resolve duplicate CAD handles');return}
 if(!result.current)return;
 proposed ||= result.proposed;
 chain.add(result.current.code+' '+result.current.handle);
 for(const upstream of spec.upstream??[])follow(upstream,result.current);
 }
 follow(id,m);
 rows.set(key,{trade,service:id,handle:m.handle,chain:[...chain].join(' → '),issues:[...issues],proposed,point:m.point});
 }
 }
 }
 return [...rows.values()];
}
