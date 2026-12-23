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
  const summary:{contacts:Contact[];moved:string[];incomplete:boolean;reason?:string}={contacts,moved,incomplete:false};
  const scale=g.mmPerPoint;
  const spans=runs.flatMap(segments);
  if(new Set(runs.map(r=>r.trade)).size<2)return {sheets,summary};
  const ambiguous=trades.some(t=>{
    const marks=g.marks.filter(m=>m.trade===t);
    return marks.length!==new Set(marks.map(m=>m.handle)).size;
  });
  // An incomplete check must never release a connection or silently drop a conflict.
  function holdAll(reason:string){
    summary.reason=reason;
    summary.incomplete=true;
    for(const r of runs)r.b.coordinationHold=true;
    for(const {networks} of sheets)for(const n of networks)
      n.route.holds.push('Coordination incomplete. '+reason);
    return {sheets,summary};
  }
  if(ambiguous)return holdAll('Resolve duplicate CAD handles.');
  if(!Number.isFinite(scale)||scale<=0||spans.some(([a,b])=>
    ![a.x,a.y,b.x,b.y].every(Number.isFinite)||a.x!==b.x&&a.y!==b.y))
    return holdAll('Check floor scale and route geometry.');
  if(spans.length>3500)return holdAll('Split this view. More than 3,500 route segments need review.');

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
  if(runs.reduce((n,r)=>n+index.get(r)!.length,0)>4500)
    return holdAll('Split this view. Detours produced more than 4,500 segments.');
  const result=registerContacts(runs,scale);
  contacts.push(...result.contacts);
  if(result.incomplete)return holdAll('Split this view. More than 10,000 segment contacts need review.');
  for(const {trade,networks} of sheets){
    const count=contacts.filter(c=>c.pair.includes(trade)).length;
    if(count)networks[0]!.route.holds.push(count+' plan conflicts. Verify elevations and outside clearances.');
  }
  return {sheets,summary};
}

// Sweep the final centerlines in X. Only overlapping envelopes reach the
// exact distance test. Canonical trade order keeps service pairs stable
// when the direction of a segment or the sweep order changes.
export function registerContacts(runs:Run[],scale:number){
  const contacts:Contact[]=[];
  const cells=new Map<string,Contact[]>();
  const band=gridToleranceMm/scale;
  const spans=runs.flatMap(r=>segments(r).map(s=>({
    r,s,left:Math.min(s[0].x,s[1].x),right:Math.max(s[0].x,s[1].x),
    top:Math.min(s[0].y,s[1].y),bottom:Math.max(s[0].y,s[1].y)
  }))).sort((a,b)=>a.left-b.left);
  let active:typeof spans=[];
  let hits=0;
  for(const current of spans){
    active=active.filter(other=>current.left-other.right<=band);
    for(const other of active){
      if(other.r.trade===current.r.trade||current.top-other.bottom>band||other.top-current.bottom>band)continue;
      const hit=contact(other.s,current.s,scale);
      if(!hit)continue;
      if(++hits>10000)return {contacts,incomplete:true};
      const [a,b]=trades.indexOf(other.r.trade)<trades.indexOf(current.r.trade)?
        [other.r,current.r]:[current.r,other.r];
      a.b.coordinationHold=b.b.coordinationHold=true;
      const x=Math.floor(hit.point.x/band),y=Math.floor(hit.point.y/band);
      const key=(dx:number,dy:number)=>[a.id,b.id,x+dx,y+dy].join('/');
      let existing:Contact|undefined;
      for(const dx of [-1,0,1])for(const dy of [-1,0,1]){
        existing??=cells.get(key(dx,dy))?.find(row=>gap(row.point,hit.point)*scale<=gridToleranceMm);
      }
      if(existing){
        existing.gapMm=Math.min(existing.gapMm,hit.gapMm);
        for(const r of [a,b])if(!existing.paths.includes(label(r)))existing.paths.push(label(r));
      }else{
        const row:Contact={key:'C'+(contacts.length+1),pair:[a.trade,b.trade],
          paths:[label(a),label(b)],...hit};
        const bucket=key(0,0);
        const rows=cells.get(bucket)??[];
        rows.push(row);cells.set(bucket,rows);contacts.push(row);
      }
    }
    active.push(current);
  }
  return {contacts,incomplete:false};
}
