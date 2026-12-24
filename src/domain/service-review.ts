import type {CoordinatedBuilding} from './coordination.ts';
import {gridToleranceMm as band} from './grid-alignment.ts';

type P={x:number;y:number;z:number};
type Run={id:string;label:string;points:P[];pad:P;movable:boolean};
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
function offset(run:Run,others:Run[]){
  if(!run.movable||run.points.length!==2)return;
  const [a,b]=run.points as [P,P];
  if(a.z!==b.z||Math.hypot(a.x-b.x,a.y-b.y)<=band)return;
  const heights=new Set<number>();
  for(const o of others)if(clash(run,o)){
    const zs=o.points.map(p=>p.z),margin=o.pad.z+run.pad.z+band;
    heights.add(Math.ceil(Math.max(...zs)+margin)+1);
    heights.add(Math.floor(Math.min(...zs)-margin)-1);
  }
  for(const z of [...heights].sort((x,y)=>Math.abs(x-a.z)-Math.abs(y-a.z))){
    const candidate={...run,points:[a,{...a,z},{...b,z},b]};
    if(!others.some(o=>clash(candidate,o)))return candidate;
  }
}

export function review3D(model:CoordinatedBuilding){
  const rows:string[]=[],runs:Run[]=[],fixed:Run[]=[];
  if(model.floors.some(f=>f.status!=='registered')||model.gridStatus!=='confirmed'||model.coordination.status!=='current')
    return ['3D review held · Confirm grids and refresh coordination evidence.'];
  const evidence=new Map(model.coordination.draft.elevations.map(e=>[e.key,e.envelope]));
  const linked=new Set(model.links.flatMap(l=>[l.from.key,l.to.key]));
  let unknown=0,unsized=0;
  for(const floor of model.floors)for(const o of floor.objects){
    const label=[floor.name,o.object.discipline,o.object.label||o.object.id].join(' / ');
    const service=['pipe','duct'].includes(o.object.kind);
    if(service){
      if(o.needsReview||!o.points?.length){unknown++;continue}
      const padding=evidence.get(o.key)?.padding;
      const pad={x:padding?.[0].valueMm??0,y:padding?.[1].valueMm??0,z:padding?.[2].valueMm??0};
      if(axes.some(k=>pad[k]<=0))unsized++;
      runs.push({id:o.key,label,points:o.points as P[],pad,movable:!linked.has(o.key)});
    }
    if(o.envelope&&['structure','slab','equipment','clearance-zone'].includes(o.envelope.kind)){
      const {min,max}=o.envelope.bounds;
      fixed.push({id:o.key,label,movable:false,
        points:[{x:(min.x+max.x)/2,y:(min.y+max.y)/2,z:(min.z+max.z)/2}],
        pad:{x:(max.x-min.x)/2,y:(max.y-min.y)/2,z:(max.z-min.z)/2}});
    }
  }
  const byId=new Map(runs.map(r=>[r.id,r]));
  for(const l of model.links){
    const a=byId.get(l.from.key),b=byId.get(l.to.key);
    if(!a||!b){unknown++;continue}
    const pad={...zero};
    for(const k of axes)pad[k]=Math.max(a.pad[k],b.pad[k]);
    runs.push({id:JSON.stringify([l.from,l.to]),label:a.label+' ↔ '+b.label,points:l.points,pad,movable:false});
  }
  if(!runs.length&&!unknown)return ['3D review held · Add verified service paths.'];
  const scene=[...runs,...fixed],affected=new Set<Run>();
  for(const [i,a] of runs.entries())for(let j=i+1;j<scene.length;j++){
    const b=scene[j]!;
    if(a.id===b.id||!clash(a,b))continue;
    rows.push('Check contact · '+a.label+' × '+b.label);
    affected.add(a);
    if(b.movable)affected.add(b);
  }
  const count=rows.length;
  if(unknown||unsized)rows.unshift('Offsets held · Verify '+unknown+' missing elevations or paths and '+unsized+' service clearance envelopes.');
  else for(const a of affected){
    const i=scene.indexOf(a);
    if(i<0||!a.movable)continue;
    const others=scene.filter(o=>o.id!==a.id);
    if(!others.some(b=>clash(a,b)))continue;
    const proposal=offset(a,others);
    if(!proposal)continue;
    scene[i]=proposal;
    rows.push('Proposed offset · '+a.label+' · XYZ mm '+proposal.points.map(p=>[p.x,p.y,p.z].join(', ')).join(' → '));
  }
  return ['Saved 3D model · '+runs.length+' paths · '+fixed.length+' obstacles · '+count+' contacts',
    ...rows,'Review connections, slopes, fittings, floor limits and unrecorded obstacles before accepting any offset.'];
}
