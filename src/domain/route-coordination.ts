import {trades} from './architecture.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {clearPath,entryKey,routeNetworks,type Answers,type PreviewPoints} from './trade-routing.ts';
import type {Geometry,XY} from './trade-drawing.ts';

type Trade=typeof trades[number];
type Segment=[XY,XY];
type Network=ReturnType<typeof routeNetworks>[number];
type Run={trade:Trade;id:string;b:Network['route']['branches'][number]};
type Contact={key:string;pair:[Trade,Trade];paths:string[];point:XY;gapMm:number};
const segments=(r:Run):Segment[]=>r.b.points.slice(1).map((p,i)=>[r.b.points[i]!,p]);
const label=(r:Run)=>r.id+' '+r.b.from+' → '+r.b.to;
const gap=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y);

// All generated runs are rectilinear. The closest points on two closed
// intervals also cover touches, coincident runs and perpendicular crossings.
function closest(a:number,b:number,c:number,d:number){
  const low=Math.max(Math.min(a,b),Math.min(c,d));
  const high=Math.min(Math.max(a,b),Math.max(c,d));
  return {value:(low+high)/2,gap:Math.max(0,low-high)};
}
function contact([a,b]:Segment,[c,d]:Segment,scale:number){
  const x=closest(a.x,b.x,c.x,d.x),y=closest(a.y,b.y,c.y,d.y);
  const gapMm=Math.hypot(x.gap,y.gap)*scale;
  return gapMm<=gridToleranceMm?{point:{x:x.value,y:y.value},gapMm}:null;
}

export function coordinateRoutes(g:Geometry,answers:Answers={},preview:PreviewPoints={}){
  const sheets=trades.map(trade=>({trade,networks:routeNetworks(g,trade,answers,preview)}));
  const runs:Run[]=sheets.flatMap(({trade,networks})=>networks.flatMap(({id,route})=>
    route.branches.map(b=>({trade,id,b}))));
  const moved:string[]=[],contacts:Contact[]=[];
  const summary={contacts,moved,incomplete:false};
  const scale=g.mmPerPoint;
  const spans=runs.flatMap(segments);
  if(new Set(runs.map(r=>r.trade)).size<2)return {sheets,summary};
  const ambiguous=trades.some(t=>{
    const marks=g.marks.filter(m=>m.trade===t);
    return marks.length!==new Set(marks.map(m=>m.handle)).size;
  });
  // An incomplete check must never release a connection or silently drop a conflict.
  function holdAll(){
    summary.incomplete=true;
    for(const r of runs)r.b.coordinationHold=true;
    for(const {networks} of sheets)for(const n of networks)
      n.route.holds.push('Coordination incomplete. Check handles and split large views.');
    return {sheets,summary};
  }
  if(ambiguous||!Number.isFinite(scale)||scale<=0||spans.length>3500||
    spans.some(([a,b])=>a.x!==b.x&&a.y!==b.y))return holdAll();

  // Try electrical first, then sprinkler, air and water. Every accepted
  // path becomes an obstacle for the next search. Gravity and signed entries stay fixed.
  const priority=['E','FP','M','P'];
  let budget=32;
  // Keep the segment index current as each accepted detour replaces its run.
  const index=new Map(runs.map(r=>[r,segments(r)] as const));
  for(const run of [...runs].sort((a,b)=>priority.indexOf(a.trade)-priority.indexOf(b.trade))){
    if(!budget)break;
    const {id,b}=run;
    const key=entryKey(id,b.from,b.to);
    if(answers[key]||preview[key]||b.approvedOpening||b.crossings.length||b.nearWallMm!==undefined||
      b.interiorHold||b.wallEnds?.length||['P-SAN','P-STORM','P-VENT'].includes(id))continue;
    const own=index.get(run)!;
    if(!runs.some(r=>r.trade!==run.trade&&own.some(s=>index.get(r)!.some(t=>contact(s,t,scale)))))continue;
    const others=runs.filter(r=>r.trade!==run.trade).flatMap(r=>index.get(r)!);
    const p=b.points[0]!,q=b.points.at(-1)!;
    // Existing shared nodes are allowed. Reject any new intersection away
    // from those nodes, including a new overlap on a sibling branch.
    const adjacent:Segment[]=[],obstacles:Segment[]=[...g.walls,...others];
    for(const peer of runs)if(peer!==run&&peer.trade===run.trade){
      for(const s of index.get(peer)!){
        const shared=peer.id===id&&s.some(v=>!gap(v,p)||!gap(v,q));
        (shared?adjacent:obstacles).push(s);
      }
    }
    budget--;
    const path=clearPath(p,q,{...g,walls:obstacles});
    if(!path||path[0]!==p||path.at(-1)!==q||!path.every(v=>Number.isFinite(v.x)&&Number.isFinite(v.y)))continue;
    const legs:Segment[]=path.slice(1).map((v,i)=>[path[i]!,v]);
    if(legs.some(s=>s[0].x!==s[1].x&&s[0].y!==s[1].y||adjacent.some(t=>{
      const hit=contact(s,t,scale);
      return hit&&gap(hit.point,p)>0&&gap(hit.point,q)>0;
    })))continue;
    index.set(run,legs);
    b.points=path;
    b.alternative='Automatic coordination detour';
    moved.push(label(run));
  }

  // Rebuild the register from final geometry only. Shared trunks may be
  // visited by multiple terminal paths but receive one marker per location.
  const final=runs.flatMap(r=>index.get(r)!.map(s=>({r,s})));
  if(final.length>4500)return holdAll();
  const groups=new Map<string,Contact[]>();
  let hits=0;
  for(let i=0;i<final.length;i++){
    const a=final[i]!;
    for(let j=i+1;j<final.length;j++){
      const b=final[j]!;
      if(a.r.trade===b.r.trade)continue;
      const hit=contact(a.s,b.s,scale);
      if(!hit)continue;
      if(++hits>10000)return holdAll();
      a.r.b.coordinationHold=b.r.b.coordinationHold=true;
      const group=a.r.id+'/'+b.r.id;
      const rows=groups.get(group)??[];
      const existing=rows.find(row=>gap(row.point,hit.point)*scale<=gridToleranceMm);
      if(existing){
        existing.gapMm=Math.min(existing.gapMm,hit.gapMm);
        for(const r of [a.r,b.r])if(!existing.paths.includes(label(r)))existing.paths.push(label(r));
      }else{
        if(contacts.length>=500)return holdAll();
        const row:Contact={key:'C'+(contacts.length+1),pair:[a.r.trade,b.r.trade],
          paths:[label(a.r),label(b.r)],...hit};
        rows.push(row);groups.set(group,rows);contacts.push(row);
      }
    }
  }
  for(const {trade,networks} of sheets){
    const count=contacts.filter(c=>c.pair.includes(trade)).length;
    if(count)networks[0]!.route.holds.push(count+' plan conflicts. Verify elevations and outside clearances.');
  }
  return {sheets,summary};
}
