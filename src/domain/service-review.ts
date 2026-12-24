import {quantizeMm} from './calibration.ts';
import type {CoordinatedBuilding} from './coordination.ts';
import {gridToleranceMm as band} from './grid-alignment.ts';

type P={x:number;y:number;z:number};
type Run={id:string;label:string;points:P[];pad:P;movable:boolean;duct?:boolean;ends?:Map<string,number>};
const axes=['x','y','z'] as const;
const zero={x:0,y:0,z:0};

// Clip the two segment parameters against the six faces of the combined
// rectangular clearance volume. Both parameters must satisfy every axis.
function intersects(a:P,b:P,c:P,d:P,r:P,s:P){
  let region=[[0,0],[1,0],[1,1],[0,1]];
  for(const k of axes)for(const sign of [-1,1]){
    const gap=([u,v]:number[])=>sign*(a[k]-c[k]+u!*(b[k]-a[k])-v!*(d[k]-c[k]))-r[k]-s[k]-band;
    const next:number[][]=[];
    for(let i=0;i<region.length;i++){
      const p=region[i]!,q=region[(i+1)%region.length]!;
      const x=gap(p),y=gap(q);
      if(x<=0)next.push(p);
      if((x<=0)!==(y<=0))next.push(p.map((v,j)=>v+(q[j]!-v)*x/(x-y)));
    }
    if(!next.length)return false;
    region=next;
  }
  return true;
}
function clash(a:Run,b:Run){
  for(const k of axes){
    const gap=a.pad[k]+b.pad[k]+band;
    const x=a.points.map(p=>p[k]),y=b.points.map(p=>p[k]);
    if(Math.max(...x)+gap<Math.min(...y)||Math.max(...y)+gap<Math.min(...x))return false;
  }
  return a.points.some((p,i)=>b.points.some((q,j)=>
    intersects(p,a.points[i+1]??p,q,b.points[j+1]??q,a.pad,b.pad)));
}
const flat=(a:P,b:P)=>Math.hypot(b.x-a.x,b.y-a.y);
const length=(a:P,b:P)=>Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z);
const legs=(points:P[])=>points.slice(1).map((b,i)=>[points[i]!,b] as const);
const cost=(points:P[])=>legs(points).reduce((n,[a,b])=>n+length(a,b),0);
function simple(run:Run){
  const segments=legs(run.points);
  for(const [i,[a,b]] of segments.entries()){
    if(length(a,b)<=band)return false;
    const c=segments[i+1]?.[1];
    if(c&&length(a,c)<Math.abs(length(a,b)-length(b,c))+1e-7)return false;
    for(let j=i+2;j<segments.length;j++){
      const [p,q]=segments[j]!;
      if(intersects(a,b,p,q,run.pad,run.pad))return false;
    }
  }
  return true;
}

// Preserve each measured grade break. A constant-grade section can spend
// only its original horizontal travel between the two fixed inverts.
function graded(points:P[]){
  const a=points[0]!,b=points[points.length-1]!,direct=flat(a,b);
  const spans=legs(points),travel=spans.reduce((n,[p,q])=>n+flat(p,q),0);
  if(direct<=band||travel-direct<1e-7||a.z===b.z)return [];
  const grade=(b.z-a.z)/travel;
  if(spans.some(([p,q])=>flat(p,q)<=band||Math.abs(q.z-p.z-grade*flat(p,q))>1e-7))return [];
  const ux=(b.x-a.x)/direct,uy=(b.y-a.y)/direct;
  const point=(s:number,t:number)=>({x:a.x+ux*s-uy*t,y:a.y+uy*s+ux*t,z:a.z});
  const options:P[][]=[];
  for(const sign of [-1,1]){
    // Diagonal entries, a parallel bypass and diagonal exit. Solve for
    // transverse distance from the remaining horizontal length.
    for(const fraction of [0,0.125,0.25,0.375,0.5]){
      const lead=direct*fraction,diagonal=lead+(travel-direct)/2;
      const shift=sign*Math.sqrt((diagonal-lead)*(diagonal+lead));
      const p=point(lead,shift),q=point(direct-lead,shift);
      options.push(fraction===0.5?[a,p,b]:[a,p,q,b]);
    }
  }
  // Reflect the original bends across the endpoint axis.
  options.push([a,...points.slice(1,-1).map(p=>{
    const x=p.x-a.x,y=p.y-a.y;
    return point(x*ux+y*uy,x*uy-y*ux);
  }),b]);
  return options.filter(path=>{
    let distance=0;
    for(const [p,q] of legs(path)){
      distance+=flat(p,q);
      if(q!==b)q.z=a.z+grade*distance;
      if((q.z-p.z)*grade<=0||Math.abs(q.z-p.z-grade*flat(p,q))>1e-7)return false;
    }
    return Math.abs(distance-travel)<1e-7;
  });
}

// Search the Cartesian grid of expanded obstacle faces. Retain the incoming
// direction in the search state so short zigzags do not dominate straight paths.
function bypass(a:P,b:P,run:Run,others:Run[],budget:{left:number}){
  if(a.z!==b.z)return;
  const directions=run.duct?axes:axes.slice(0,2);
  const values={x:new Set([a.x,b.x]),y:new Set([a.y,b.y]),z:new Set([a.z])};
  const direct={...run,points:[a,b]};
  const near=others.filter(o=>clash(direct,o));
  for(const o of near)for(const k of directions){
    const v=o.points.map(p=>p[k]),gap=o.pad[k]+run.pad[k]+band;
    values[k].add(Math.floor(Math.min(...v)-gap)-1);
    values[k].add(Math.ceil(Math.max(...v)+gap)+1);
  }
  type State={p:P;path:P[];g:number;rank:number;axis:string};
  const queue:State[]=[{p:a,path:[a],g:0,rank:0,axis:''}];
  const best=new Map<string,number>();
  const seen=new Set(near);
  while(queue.length&&budget.left>0){
    queue.sort((x,y)=>y.rank-x.rank);
    const current=queue.pop()!,p=current.p;
    if(length(p,b)===0){
      if(simple({...run,points:current.path}))return current.path;
      continue;
    }
    expand: for(const k of directions)for(const value of values[k]){
      if(--budget.left<0)return;
      const q={...p,[k]:value},step=length(p,q);
      if(step<=band)continue;
      const same=current.axis===k;
      const path=same?current.path.slice(0,-1):current.path;
      if(same&&(p[k]-path[path.length-1]![k])*(value-p[k])<0)continue;
      const g=current.g+step+(same||!current.axis?0:band);
      const key=[q.x,q.y,q.z,k].join('/');
      if(g>=(best.get(key)??Infinity))continue;
      const obstacle=others.find(o=>clash({...run,points:[p,q]},o));
      if(obstacle){
        if(!seen.has(obstacle)){
          seen.add(obstacle);
          for(const axis of directions){
            const coords=obstacle.points.map(t=>t[axis]),gap=obstacle.pad[axis]+run.pad[axis]+band;
            values[axis].add(Math.floor(Math.min(...coords)-gap)-1);
            values[axis].add(Math.ceil(Math.max(...coords)+gap)+1);
          }
          // Revisit earlier nodes when a secondary obstruction adds lanes.
          queue.splice(0,queue.length,{p:a,path:[a],g:0,rank:0,axis:''});
          best.clear();
          break expand;
        }
        continue;
      }
      best.set(key,g);
      queue.push({p:q,path:[...path,q],axis:k,g,rank:g+length(q,b)});
    }
  }
}

function solve(run:Run,others:Run[],budget:{left:number}){
  if(!run.movable||run.points.length<2)return;
  const original=run.points;
  let points=[...original];
  // Work backwards so replacing a later section leaves earlier indices intact.
  for(let end=original.length-1;end>0;){
    const b=original[end]!,prev=original[end-1]!;
    let start=end-1;
    const grade=(p:P,q:P)=>(q.z-p.z)/flat(p,q);
    const slope=grade(prev,b);
    if(!Number.isFinite(slope)){end--;continue}
    while(start>0&&(slope!==0||original[start-1]!.z===b.z)&&Math.abs(grade(original[start-1]!,original[start]!)-slope)<1e-12)start--;
    const section=original.slice(start,end+1),a=section[0]!;
    if(others.some(o=>clash({...run,points:section},o))){
      const choices=slope===0?[bypass(a,b,run,others,budget)]:graded(section);
      // Coordinate on the same precision that the revision store persists.
      const stored=choices.map(path=>path?.map(p=>({x:quantizeMm(p.x),y:quantizeMm(p.y),z:quantizeMm(p.z)})));
      const next=stored.filter((p):p is P[]=>!!p&&p.length>1)
        .sort((x,y)=>cost(x)-cost(y)||x.length-y.length)
        .find(p=>(slope===0||legs(p).every(([u,v])=>flat(u,v)>band&&
          (v.z-u.z)*slope>0&&Math.abs(v.z-u.z-slope*flat(u,v))<1e-7))&&simple({...run,points:p})&&!others.some(o=>clash({...run,points:p},o)));
      if(!next)return;
      points.splice(start,end-start+1,...next);
    }
    end=start;
  }
  const candidate={...run,points};
  if(!simple(candidate)||others.some(o=>clash(candidate,o)))return;
  return candidate;
}

export type Reroute={key:string;label:string;points:P[]};
export type ClearanceReport={changes:Reroute[];pin?:string;summary:string;holds:string[];proposals:string[];resolved:string[]};
export const heldReview=(reason:string):ClearanceReport=>({
  changes:[],summary:'3D review held',holds:[reason],proposals:[],resolved:[]
});
export const reviewNotice='Saved paths only. Review previews together. Confirm joints, fitting space, floor limits, required grades and missing obstacles before use.';
export function clearanceLines(r:ClearanceReport){
  return [r.summary,...r.holds,...r.proposals,...r.resolved,reviewNotice];
}
function contacts(scene:Run[],count:number){
  const pairs=new Map<string,[Run,Run]>();
  for(let i=0;i<count;i++)for(let j=i+1;j<scene.length;j++){
    const a=scene[i]!,b=scene[j]!;
    if(a.id===b.id)continue;
    const vertex=b.ends?.get(a.id);
    // Allow the intended end connection only for a horizontal or graded
    // approach. Retain checks on the remaining legs and vertical overlaps.
    let points=a.points;
    if(vertex!==undefined){
      const neighbour=points[vertex===0?1:vertex-1];
      if(neighbour&&flat(points[vertex]!,neighbour)>band)
        points=vertex===0?points.slice(1):points.slice(0,-1);
    }
    if(clash({...a,points},b))pairs.set(JSON.stringify([a.id,b.id].sort()),[a,b]);
  }
  return pairs;
}
export function review3D(model:CoordinatedBuilding):ClearanceReport{
  const runs:Run[]=[],fixed:Run[]=[];
  if(model.floors.some(f=>f.status!=='registered')||model.gridStatus!=='confirmed'||model.coordination.status!=='current')
    return heldReview('Confirm grids and refresh coordination evidence.');
  const evidence=new Map(model.coordination.draft.elevations.map(e=>[e.key,e.envelope]));
  const linked=new Set(model.links.flatMap(l=>[l.from.key,l.to.key]));
  let unknown=0,unsized=0;
  for(const floor of model.floors)for(const o of floor.objects){
    const label=[floor.name,o.object.discipline,o.object.label?o.object.label+' ('+o.object.id+')':o.object.id].join(' / ');
    const service=['pipe','duct'].includes(o.object.kind);
    if(!service&&!o.envelope&&o.object.kind!=='note')unknown++;
    if(service){
      if(o.needsReview||!o.points||o.points.length<2){unknown++;continue}
      const padding=evidence.get(o.key)?.padding;
      const pad={x:padding?.[0].valueMm??0,y:padding?.[1].valueMm??0,z:padding?.[2].valueMm??0};
      if(axes.some(k=>pad[k]<=0))unsized++;
      runs.push({id:o.key,label,points:o.points as P[],pad,duct:o.object.kind==='duct',movable:!linked.has(o.key)});
    }
    if(!service&&o.envelope){
      const {min,max}=o.envelope.bounds;
      fixed.push({id:o.key,label,movable:false,
        points:[{x:(min.x+max.x)/2,y:(min.y+max.y)/2,z:(min.z+max.z)/2}],
        pad:{x:(max.x-min.x)/2,y:(max.y-min.y)/2,z:(max.z-min.z)/2}});
    }
  }
  // Identical geometry may represent two competing source records. Keep
  // both visible as a hold and never propose moving one to hide the overlap.
  const geometry=new Map<string,Run>();
  for(const r of runs){
    const xyz=r.points.map(p=>[p.x,p.y,p.z]);
    const key=[JSON.stringify(xyz),JSON.stringify([...xyz].reverse())].sort()[0]!;
    const prior=geometry.get(key);
    if(prior){prior.movable=false;r.movable=false}
    else geometry.set(key,r);
  }
  const byId=new Map(runs.map(r=>[r.id,r]));
  for(const l of model.links){
    const a=byId.get(l.from.key),b=byId.get(l.to.key);
    if(!a||!b){unknown++;continue}
    const pad={...zero};
    for(const k of axes)pad[k]=Math.max(a.pad[k],b.pad[k]);
    runs.push({id:JSON.stringify([l.from,l.to]),label:a.label+' ↔ '+b.label,points:l.points,pad,movable:false,ends:new Map([[a.id,l.from.vertex],[b.id,l.to.vertex]])});
  }
  if(!runs.length&&!unknown)return heldReview('Add verified service paths.');

  const original=[...runs,...fixed],before=contacts(original,runs.length);
  const changes:Reroute[]=[];
  const holds:string[]=[],resolved:string[]=[],proposals:string[]=[];
  const budget={left:30000};
  if(unknown||unsized)holds.push('Proposals held · Verify '+unknown+' missing paths or obstacle measurements and '+unsized+' service envelopes.');
  for(const r of runs)if(!r.ends&&!simple(r))holds.push('Check short segments or self-contact · '+r.label);
  const affected=new Set([...before.values()].flat().filter(r=>r.movable));
  // Compare two orders without mixing proposals from different scenes.
  function plan(order:Run[],joint=false){
    const scene=[...original];
    const pending=new Set(order);
    for(const run of order){
      const i=original.indexOf(run);
      // In joint planning, reserve fixed geometry and earlier paths first.
      // Restore every deferred path before the final whole-scene check.
      const others=scene.filter(o=>o.id!==run.id&&(!joint||!pending.has(o)));
      pending.delete(run);
      if(!others.some(o=>clash(run,o)))continue;
      const proposal=solve(run,others,budget);
      if(proposal)scene[i]=proposal;
    }
    const after=contacts(scene,runs.length);
    return {scene,after,total:scene.slice(0,runs.length).reduce((n,r)=>n+cost(r.points),0)};
  }
  const order=unknown||unsized?[]:[...affected].sort((a,b)=>a.id.localeCompare(b.id));
  let best=plan(order);
  if(best.after.size&&order.length>1&&budget.left>0){
    const alternative=plan(order.reverse());
    if(alternative.after.size<best.after.size||
      (alternative.after.size===best.after.size&&alternative.total<best.total))best=alternative;
  }
  if(best.after.size&&order.length>1){
    const priority=[...order].sort((a,b)=>Number(!!a.duct)-Number(!!b.duct)||b.points.length-a.points.length);
    for(let i=0;i<Math.min(8,priority.length)&&budget.left>0&&best.after.size;i++){
      const alternative=plan(priority,true);
      if([...alternative.after.keys()].every(k=>before.has(k))&&alternative.after.size<best.after.size)best=alternative;
      priority.push(priority.shift()!);
    }
  }
  if(budget.left<=0&&best.after.size)holds.push('Search limit reached · Review remaining contacts manually.');
  for(const [key,[a,b]] of before){
    if(!best.after.has(key))resolved.push('Clear in preview · '+a.label+' × '+b.label);
  }
  for(const [a,b] of best.after.values()){
    const sloped=[a,b].some(r=>r.movable&&legs(r.points).some(([p,q])=>p.z!==q.z&&flat(p,q)>band));
    holds.push((sloped?'Check grade and fixed endpoints':'Check clearance or joint')+' · '+a.label+' × '+b.label);
  }
  for(const [i,r] of runs.entries()){
    const proposed=best.scene[i]!;
    if(proposed===r)continue;
    changes.push({key:r.id,label:r.label,points:proposed.points});
    proposals.push(r.label+' · Preview XYZ mm · '+proposed.points.map(p=>[p.x,p.y,p.z].join(', ')).join(' → '));
  }
  const summary='3D review · '+runs.length+' paths · '+resolved.length+' of '+before.size+' contacts clear in preview · '+holds.length+' holds';
  return {summary,holds,proposals,resolved,changes};
}
