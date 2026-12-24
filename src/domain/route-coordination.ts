import {trades} from './architecture.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {systems,atPoint,pathIsClear,clearPath,entryKey,routeNetworks,type Answers,type PreviewPoints} from './trade-routing.ts';
import {dropReachMm,heightFor,rangesApart,type ServiceHeights} from './service-heights.ts';
import type {Geometry,XY} from './trade-drawing.ts';

type Trade=typeof trades[number];
type Segment=[XY,XY];
type Network=ReturnType<typeof routeNetworks>[number];
type Run={trade:Trade;id:string;b:Network['route']['branches'][number]};
type HeightIssue='unset'|'overlap'|'drop';
type Contact={height?:HeightIssue;review?:string;key:string;pair:[Trade,Trade];paths:string[];point:XY;gapMm:number};
type CoordinationSummary={attempts?:number;contacts:Contact[];moved:string[];incomplete:boolean;reason?:string;before?:number;limited?:boolean;
  // Present only when WPR has set service heights.
  heights?:{separated:number;unset:number}};

export function coordinationStatus(s:CoordinationSummary){
  const final=s.contacts.length;
  const resolved=s.before!==undefined&&!s.incomplete?s.before-final:undefined;
  const change=resolved===undefined?'':resolved+' of '+s.before+' plan conflicts cleared · ';
  return change+s.moved.length+' paths rerouted · '+final+
    (s.incomplete?' conflicts recorded · Check incomplete':final===1?' conflict remaining':' conflicts remaining')+
    (s.limited&&final?' · Search limit reached':'')+
    (s.heights?' · '+s.heights.separated+' crossings separated by height'+
      (s.heights.unset?' · '+s.heights.unset+' need service heights':''):'');
}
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

// Compare two touching segments in height. Two services pass each other only
// when both ranges are known and apart, and neither run drops at the contact.
type Clash=(a:Run,s:Segment,b:Run,t:Segment)=>{hit:NonNullable<ReturnType<typeof contact>>;issue?:HeightIssue;separated?:true}|null;
function clashTest(scale:number,heights?:ServiceHeights,entry:(r:Run)=>XY|undefined=()=>undefined):Clash{
  return (a,s,b,t)=>{
    const hit=contact(s,t,scale);
    if(!hit||!heights)return hit&&{hit};
    const p=heightFor(heights,a.id),q=heightFor(heights,b.id);
    if(!p||!q)return {hit,issue:'unset'};
    if(!rangesApart(p,q,heights.gapMm))return {hit,issue:'overlap'};
    const reach=dropReachMm(p,q,heights.gapMm);
    const drops=(r:Run,[c,d]:Segment)=>[r.b.points[0]!,r.b.points.at(-1)!,entry(r)].some(v=>v&&
      Math.hypot(closest(v.x,v.x,c.x,d.x).gap,closest(v.y,v.y,c.y,d.y).gap)*scale<reach);
    return drops(a,t)||drops(b,s)?{hit,issue:'drop'}:{hit,separated:true};
  };
}
const heightReview:Record<HeightIssue,(a:string,b:string)=>string>={
  unset:(a,b)=>'Set the heights of '+a+' and '+b+' in WPR Rules.',
  overlap:(a,b)=>'The height ranges of '+a+' and '+b+' overlap.',
  drop:(a,b)=>'A drop of '+a+' or '+b+' is too close to the other service.'
};

export function coordinateRoutes(g:Geometry,answers:Answers={},preview:PreviewPoints={}){
  const sheets=trades.map(trade=>({trade,networks:routeNetworks(g,trade,answers,preview)}));
  const runs:Run[]=sheets.flatMap(({trade,networks})=>networks.flatMap(({id,route})=>
    route.branches.map(b=>({trade,id,b}))));
  const moved:string[]=[],contacts:Contact[]=[];
  const summary:CoordinationSummary={contacts,moved,incomplete:false};
  const scale=g.mmPerPoint;
  const spans=runs.flatMap(segments);
  // A reviewed entry can sit at its own height, so treat it like a drop.
  const clash=clashTest(scale,g.heights,({id,b})=>{
    const key=entryKey(id,b.from,b.to),p=answers[key]??preview[key];
    return p&&atPoint(p,g);
  });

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

  if(new Set(runs.map(r=>r.trade)).size<2)return {sheets,summary};
  // Count with the same service identities and tolerance used for final
  // markers. Do not leave holds from the original geometry on solved paths.
  const initial=registerContacts(runs,scale,false,clash);
  if(!initial.incomplete)summary.before=initial.contacts.length;
  if(initial.incomplete)return holdAll('Split this view to verify all cross-trade contacts.');
  const baseline=runs.map(r=>r.b.points);
  let selected=baseline,best=initial.contacts.length;
  const blockSize=12;
  const attempts=new Set<string>();
  const fixedReasons=new Map<string,string>();
  function trial(priority:string[],reverse:boolean){
  const originals=new Map<Run,XY[]>();
  const index=new Map(runs.map(r=>[r,segments(r)] as const));

  const touches=(a:Run,s:Segment,b:Run,t:Segment)=>{const c=clash(a,s,b,t);return !!c&&!c.separated};
  const passes=(a:Run,b:Run)=>{
    const p=g.heights&&heightFor(g.heights,a.id),q=g.heights&&heightFor(g.heights,b.id);
    return !!(p&&q&&rangesApart(p,q,g.heights!.gapMm));
  };
  const eligible=runs.filter(run=>{
    const {id,b}=run;
    const key=entryKey(id,b.from,b.to);
    const reason=answers[key]||preview[key]||b.approvedOpening?'Keep the reviewed entry fixed.':
      systems[id]?.gravity||id==='P-VENT'||id==='P-DW'?'Check drainage or vent elevations before changing this path.':
      b.crossings.length||b.nearWallMm!==undefined||b.interiorHold||b.wallEnds?.length?
        'Review wall contacts and terminal locations.':'';
    if(reason)fixedReasons.set(label(run),reason);
    return !reason;
  });
  if(reverse)eligible.reverse();
  let count=spans.length;
  const restricted:Segment[]=(g.building?.restrictions??[]).map(r=>[r.start,r.end]);
  const fixed=[...g.walls,...restricted];
  // A later move can free a corridor for an earlier branch. Revisit
  // unresolved runs only while a pass makes progress.
  for(let pass=0;pass<3;pass++){
    let changed=false;
    const queue=eligible.map(run=>{
      const own=index.get(run)!;
      const hits=own.filter(s=>runs.some(r=>r.trade!==run.trade&&index.get(r)!.some(t=>touches(run,s,r,t))));
      return {run,hits};
    }).filter(item=>item.hits.length).sort((a,b)=>b.hits.length-a.hits.length||
      priority.indexOf(a.run.trade)-priority.indexOf(b.run.trade));
    // Restart search budgets per block. The index always spans all trades.
      for(let offset=0;offset<queue.length;offset+=blockSize){
      const limits={steps:3000000,searches:2};
      for(const {run} of queue.slice(offset,offset+blockSize)){
      if(limits.steps<=0){summary.limited=true;break}
      const {b}=run;
      const own=index.get(run)!;
      const peers:Segment[]=[],siblings:Segment[]=[],adjacent:Segment[]=[];
      const blocked:Segment[][]=own.map(()=>[]);
      for(const other of runs)if(other!==run){
        const free=other.trade!==run.trade&&passes(run,other);
        for(const s of index.get(other)!){
          if(other.trade!==run.trade){
            const hits=own.flatMap((o,i)=>touches(run,o,other,s)?[i]:[]);
            for(const i of hits)blocked[i]!.push(s);
            // A service at another height blocks a detour only where a drop meets it.
            if(!free||hits.length)peers.push(s);
            continue;
          }
          const shared=[b.from,b.to].some((handle,i)=>{
            const node=i?b.points.at(-1)!:b.points[0]!;
            return (other.b.from===handle||other.b.to===handle)&&s.some(v=>!gap(v,node));
          });
          (shared?adjacent:siblings).push(s);
        }
      }
      if(!blocked.some(row=>row.length))continue;
      const obstacles=[...fixed,...peers,...siblings];
      const local={steps:Math.floor(limits.steps/(Math.min(blockSize,queue.length-offset))),searches:0};
        const allowance=local.steps;
        const partial=localBypass(b.points,blocked,obstacles,adjacent,g,local);
        limits.steps-=allowance-Math.max(0,local.steps);
        const path=partial??reroute(b.points,blocked,obstacles,adjacent,g,limits);
      if(!path)continue;
      const next=count-own.length+path.length-1;
      if(next>4500){summary.limited=true;continue}
      if(!originals.has(run))originals.set(run,b.points);
      b.points=path;
      count=next;
      index.set(run,segments(run));
      changed=true;
    }
      if(limits.steps<=0||limits.searches===0)summary.limited=true;
      }
      if(!changed)break;
  }

  const after=originals.size?registerContacts(runs,scale,false,clash):initial;
  if(!after.incomplete&&after.contacts.length<best){
    selected=runs.map(r=>r.b.points);
    best=after.contacts.length;
  }
  runs.forEach((r,i)=>{r.b.points=baseline[i]!});
  }
  // Each trial starts with the same generated geometry and reviewed answers.
  // Only the winning paths reach sizing, service tracing, diagrams and exports.
  const order=['E','FP','M','P'];
  for(let i=0;i<order.length&&best>0;i++){
    const priority=order.slice(i).concat(order.slice(0,i));
    const key=priority.filter(t=>runs.some(r=>r.trade===t)).join('/');
    if(attempts.has(key))continue;
    attempts.add(key);
    trial(priority,i%2===1);
  }
  summary.attempts=attempts.size;
  runs.forEach((r,i)=>{r.b.points=selected[i]!});
  const result=registerContacts(runs,scale,true,clash);
  if(result.incomplete||result.contacts.length!==best){
    runs.forEach((r,i)=>{r.b.points=baseline[i]!});
    return holdAll('Recheck the complete route set before accepting detours.');
  }
  runs.forEach((run,i)=>{
    if(run.b.points===baseline[i])return;
    run.b.alternative='Automatic coordination detour';
    if(!moved.includes(label(run)))moved.push(label(run));
  });
  if(g.heights)summary.heights={separated:result.separated,unset:result.contacts.filter(c=>c.height==='unset').length};
  summary.limited=!!summary.limited&&best>0;
  for(const c of result.contacts){
    const reasons=new Set(c.paths.map(path=>fixedReasons.get(path)).filter(Boolean));
    const [a,b]=c.paths.map(path=>systems[path.split(' ')[0]!]?.name??path);
    c.review=[c.height&&heightReview[c.height](a!,b!),
      ...reasons.size?reasons:c.height?[]:['Compare both routes and verify elevations or select a different corridor.']].filter(Boolean).join(' ');
    contacts.push(c);
  }
  if(result.incomplete)return holdAll('Split this view. The unique contact limit was exceeded.');
  for(const {trade,networks} of sheets){
    const count=contacts.filter(c=>c.pair.includes(trade)).length;
    if(count)networks[0]!.route.holds.push(count+' plan conflicts. Verify elevations and outside clearances.');
  }
  return {sheets,summary};
}

// Replace an interior portion only. Cuts are outside the blocking span.
 // All original legs remain available for self-intersection checks.
function localBypass(points:XY[],hits:Segment[][],obstacles:Segment[],adjacent:Segment[],
  g:Geometry,limits:{steps:number;searches:number}){
  const scale=g.mmPerPoint;
  for(const [i,row] of hits.entries()){
    const a=points[i]!,b=points[i+1]!;
    const axis=a.x===b.x?'y':'x';
    const dir=Math.sign(b[axis]-a[axis]);
    for(const [c,d] of row){
      if(limits.steps<=0)return;
      const edges=[c[axis],d[axis]].sort((u,v)=>dir*(u-v));
      for(const margin of [25,gridToleranceMm*2,100]){
        const u=edges[0]!-dir*margin/scale,v=edges[1]!+dir*margin/scale;
        if(Math.min(dir*(u-a[axis]),dir*(b[axis]-v))*scale<=gridToleranceMm)continue;
        const left={...a,[axis]:u},right={...a,[axis]:v};
        const split=[...points.slice(0,i+1),left,right,...points.slice(i+1)];
        const barriers=row.filter(t=>contact([left,right],t,scale));
        const mask=split.slice(1).map((_,j)=>j===i+1?barriers:[]);
        const path=reroute(split,mask,obstacles,adjacent,g,limits,i+1);
        if(path)return path;
      }
    }
  }
}

// Try the whole branch, then replace just one conflicting leg at a time.
// The untouched prefix and suffix retain their original coordinates.
// Candidate offsets are search distances only, never clearance approvals.
function reroute(points:XY[],hits:Segment[][],obstacles:Segment[],adjacent:Segment[],
  g:Geometry,limits:{steps:number;searches:number},cut?:number):XY[]|undefined{
  const scale=g.mmPerPoint;
  const windows:[number,number][]=cut===undefined?[[0,points.length-1]]:[[cut,cut+1]];
  if(cut===undefined&&points.length>2){
    const blocked=hits.flatMap((row,i)=>row.length?[i]:[]);
    const first=blocked[0],last=blocked.at(-1);
    const addWindow=(start:number,end:number)=>{
      if(!windows.some(([a,b])=>a===start&&b===end))windows.push([start,end]);
    };
    if(first!==undefined&&last!==undefined){
      addWindow(first,last+1);
      addWindow(Math.max(0,first-1),Math.min(points.length-1,last+2));
      for(const i of blocked)addWindow(i,i+1);
    }
  }
  const length=(path:XY[])=>path.slice(1).reduce((n,p,i)=>n+gap(path[i]!,p),0);
  const originalLength=length(points);
  for(const [start,end] of windows){
    const a=points[start]!,b=points[end]!;
    if(!gap(a,b))continue;
    const prefix=points.slice(0,start),suffix=points.slice(end+1);
    const seen=new Set<string>();
    let best:XY[]|undefined,bestScore=Infinity;
    function consider(raw:XY[]){
      const path=raw.filter((p,i)=>!i||gap(p,raw[i-1]!)>0);
      if(path.length<2||path[0]!==a||path.at(-1) !== b)return;
      const key=JSON.stringify(path);
      if(seen.has(key))return;
      seen.add(key);
      const candidate=[...prefix,...path,...suffix];
      const score=length(candidate);
      if(!(score<=originalLength*7)||candidate.length>32||score>=bestScore)return;
      const legs:Segment[]=candidate.slice(1).map((p,i)=>[candidate[i]!,p]);
      if(legs.some(([p,q])=>p.x!==q.x&&p.y!==q.y||gap(p,q)*scale<=gridToleranceMm))return;
      const changed=legs.slice(start,start+path.length-1);
      if((limits.steps-=changed.length*(obstacles.length+adjacent.length+legs.length))<0)return;
      if(obstacles.some(t=>(t[0].x===t[1].x||t[0].y===t[1].y)&&changed.some(s=>contact(s,t,scale))))return;
      if(!pathIsClear(path,obstacles,scale))return;
      for(const [i,s] of legs.entries()){
        if(i<start||i>=start+changed.length)continue;
        // No self-crossings or backtracking. Adjacent legs may meet
        // only at the bend, and sibling routes only at shared devices.
        for(const [j,t] of legs.entries()){
          if(i===j)continue;
          const hit=contact(s,t,scale);
          if(hit&&(Math.abs(i-j)!==1||gap(hit.point,s[j<i?0:1])!==0))return;
        }
        for(const t of adjacent){
          const hit=contact(s,t,scale);
          if(hit&&![points[0]!,points.at(-1)!].some(node=>
            !gap(node,hit.point)&&s.includes(node)&&t.some(v=>!gap(node,v))))return;
        }
      }
      best=candidate;bestScore=score;
    }
    if(a.x!==b.x&&a.y!==b.y){
      consider([a,{x:a.x,y:b.y},b]);
      consider([a,{x:b.x,y:a.y},b]);
    }
    const barriers=hits.slice(start,end).flat();
    for(const axis of ['x','y'] as const){
      const other=axis==='x'?'y':'x';
      if(a[other]===b[other])continue;
      const offsets=new Set<number>([(a[axis]+b[axis])/2]);
      // Search on either side of the actual blocking extents, including
      // narrow corridors which the coarser grid search can miss.
      for(const [p,q] of barriers.slice(0,12)){
        for(const step of [100,25,gridToleranceMm*2]){
          offsets.add(Math.min(p[axis],q[axis])-step/scale);
          offsets.add(Math.max(p[axis],q[axis])+step/scale);
        }
      }
      for(const v of [...offsets].sort((x,y)=>Math.abs(x-a[axis])+Math.abs(x-b[axis])-Math.abs(y-a[axis])-Math.abs(y-b[axis]))){
        if(limits.steps<=0)break;
        if(v!==a[axis]&&v!==b[axis])consider([a,{...a,[axis]:v},{...b,[axis]:v},b]);
      }
    }
    if(!best&&limits.steps>0&&limits.searches>0&&start===0&&end===points.length-1&&
      pathIsClear([a,a],obstacles,scale)&&pathIsClear([b,b],obstacles,scale)){
      limits.searches--;
      const path=clearPath(a,b,{...g,walls:obstacles});
      if(path)consider(path);
    }
    if(best)return best;
    if(limits.steps<=0)break;
  }
}

// Sweep the final centerlines in X. Only overlapping envelopes reach the
// exact distance test. Canonical trade order keeps service pairs stable
// when the direction of a segment or the sweep order changes.
export function registerContacts(runs:Run[],scale:number,apply=true,clash:Clash=clashTest(scale)){
  const contacts:Contact[]=[];
  // Crossings separated by height merge at the same 2 mm, but need no marker or review item.
  const passed=new Map<string,XY[]>();
  let separated=0;
  const cells=new Map<string,Contact[]>();
  const band=gridToleranceMm/scale;
  const spans=runs.flatMap(r=>segments(r).map(s=>({
    r,s,left:Math.min(s[0].x,s[1].x),right:Math.max(s[0].x,s[1].x),
    top:Math.min(s[0].y,s[1].y),bottom:Math.max(s[0].y,s[1].y)
  }))).sort((a,b)=>a.left-b.left);
  let active:typeof spans=[];
  // Each span owns comparisons with earlier spans. Keep the active frontier
  // and global 2 mm index across blocks, including long shared trunks.
  const blockSize=128;
  for(let start=0;start<spans.length;start+=blockSize){
    for(const current of spans.slice(start,start+blockSize)){
      active=active.filter(other=>current.left-other.right<=band);
      for(const other of active){
        if(other.r.trade===current.r.trade||current.top-other.bottom>band||other.top-current.bottom>band)continue;
        const found=clash(other.r,other.s,current.r,current.s);
        if(!found)continue;
        const [a,b]=trades.indexOf(other.r.trade)<trades.indexOf(current.r.trade)?
          [other.r,current.r]:[current.r,other.r];
        const {hit}=found;
        const x=Math.floor(hit.point.x/band),y=Math.floor(hit.point.y/band);
        const key=(dx:number,dy:number)=>[a.id,b.id,x+dx,y+dy].join('/');
        if(found.separated){
          if([-1,0,1].some(dx=>[-1,0,1].some(dy=>passed.get(key(dx,dy))?.some(p=>gap(p,hit.point)*scale<=gridToleranceMm))))continue;
          passed.set(key(0,0),[...passed.get(key(0,0))??[],hit.point]);
          separated++;
          continue;
        }
        if(apply)a.b.coordinationHold=b.b.coordinationHold=true;
        let existing:Contact|undefined;
        for(const dx of [-1,0,1])for(const dy of [-1,0,1]){
          existing??=cells.get(key(dx,dy))?.find(row=>gap(row.point,hit.point)*scale<=gridToleranceMm);
        }
        if(existing){
          existing.gapMm=Math.min(existing.gapMm,hit.gapMm);
          for(const r of [a,b])if(!existing.paths.includes(label(r)))existing.paths.push(label(r));
        }else{
          if(contacts.length>=50000)return {contacts,separated,incomplete:true};
          const row:Contact={key:'C'+(contacts.length+1),pair:[a.trade,b.trade],
            paths:[label(a),label(b)],...hit,...(found.issue?{height:found.issue}:{})};
          const bucket=key(0,0);
          const rows=cells.get(bucket)??[];
          rows.push(row);cells.set(bucket,rows);contacts.push(row);
        }
      }
      active.push(current);
    }
  }
  return {contacts,separated,incomplete:false};
}
