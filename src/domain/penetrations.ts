import {clipBox,verify,validServicePadding,type CoordinatedBuilding,type PenetrationDecision} from './coordination.ts';
import {gridToleranceMm as band} from './grid-alignment.ts';

type P={x:number;y:number;z:number};
const axes=['x','y','z'] as const;
type Row={key:string;hostKey:string;available:number[];nearby:{min:P;max:P}[];floor:string;service:string;host:string;center:P;axis:string;
  kind:'Sleeve'|'Opening';required:[number,number];depth:number;holds:string[];decision?:PenetrationDecision};
export type Register={rows:Row[];holds:string[]};
const distance=(a:P,b:P)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
export function penetrationRegister(model:CoordinatedBuilding):Register{
  const rows:Row[]=[],holds=new Set<string>();
  if(model.gridStatus!=='confirmed'||model.coordination.status!=='current'||model.floors.some(f=>f.status!=='registered'))
    return {rows,holds:['Confirm registered floors and current coordination measurements.']};
  const objects=model.floors.flatMap(f=>f.objects.map(o=>({...o,floor:f.name})));
  const byKey=new Map(objects.map(o=>[o.key,o]));
  const hosts=objects.filter(o=>o.envelope&&['slab','structure'].includes(o.envelope.kind)&&!['pipe','duct'].includes(o.object.kind));
  const openings=objects.filter(o=>o.envelope?.kind==='opening'&&!['pipe','duct'].includes(o.object.kind));
  if(!hosts.length)holds.add('Identify slab and structural envelopes before reviewing penetrations.');
  const evidence=new Map(model.coordination.draft.elevations.map(e=>[e.key,e.envelope?.padding]));
  const decisions=new Map(model.coordination.draft.penetrations?.map(d=>[d.key,d] as const));
  const groups=new Map<string,Row[]>();
  let budget=500000;
  function inspect(id:string,service:string,kind:Row['kind'],points:P[],keys:string[]){
    const padding=keys.map(k=>evidence.get(k));
    const known=padding.every(p=>p?.every(validServicePadding));
    const pad=axes.map((_,i)=>Math.max(...padding.map(p=>p?Math.max(p[i]!.valueMm,p[i]!.checkMm):0)));
    if(!known)holds.add(service+' · Verify service padding.');
    for(const host of hosts){
      const {min,max}=host.envelope!.bounds;
      const group=JSON.stringify([id,host.key]);
      const collected=groups.get(group)??[];
      for(let i=1;i<points.length;i++){
        if(--budget<0){holds.add('Incomplete structural scan. Reduce the model scope.');return}
        const a=points[i-1]!,b=points[i]!;
        const expanded={min:{...min},max:{...max}};
        axes.forEach((k,j)=>{expanded.min[k]-=pad[j]!;expanded.max[k]+=pad[j]!});
        if(!clipBox(a,b,expanded,band))continue;
        const raw=clipBox(a,b,{min,max},0);
        const range=raw??clipBox(a,b,expanded,band)!;
        const t=(range.low+range.high)/2;
        const center={x:a.x+t*(b.x-a.x),y:a.y+t*(b.y-a.y),z:a.z+t*(b.z-a.z)};
        const reasons:string[]=[];
        const axis=host.envelope!.kind==='slab'?'z':[...axes].sort((u,v)=>(max[u]-min[u])-(max[v]-min[v]))[0]!;
        const face=axes.filter(k=>k!==axis);
        const depth=max[axis]-min[axis];
        const required=face.map(k=>2*(pad[axes.indexOf(k)]!+band)) as [number,number];
        if(!known)reasons.push('Verify service envelope.');
        if(!raw||Math.min(a[axis],b[axis])>=min[axis]-band||Math.max(a[axis],b[axis])<=max[axis]+band)
          reasons.push('Check edge contact or partial crossing.');
        if(depth<=band||host.envelope!.kind==='structure'&&face.some(k=>max[k]-min[k]<=depth+band))
          reasons.push('Confirm host thickness and face orientation.');
        if(Math.hypot(...face.map(k=>a[k]-b[k]))>band)reasons.push('Review angled crossing.');
        if(face.some((k,j)=>center[k]-required[j]!/2<=min[k]||center[k]+required[j]!/2>=max[k]))
          reasons.push('Check host edge distance.');
        if(openings.some(o=>clipBox(center,center,o.envelope!.bounds,band)))
          reasons.push('Reconcile an existing opening before adding a new one.');
        const prior=collected.find(r=>distance(r.center,center)<=band);
        if(prior){prior.holds=[...new Set([...prior.holds,...reasons])];continue}
        const key=JSON.stringify([group,collected.length]);
        const row:Row={key,nearby:openings.flatMap(o=>{
          const box=o.envelope!.bounds;
          return box.min[axis]<=max[axis]+band&&box.max[axis]>=min[axis]-band?[box]:[];
        }),hostKey:host.key,available:face.map(k=>2*(Math.min(max[k]-center[k],center[k]-min[k])-band)),floor:host.floor,host:host.envelope!.kind+' '+host.object.id,service,kind,
          center,axis:axis.toUpperCase(),depth,required,holds:reasons,decision:decisions.get(key)};
        collected.push(row);rows.push(row);
      }
      if(collected.length)groups.set(group,collected);
    }
  }
  for(const o of objects){
    if(o.object.kind!=='pipe'&&o.object.kind!=='duct')continue;
    if(o.needsReview||!o.points||o.points.length<2){holds.add(o.floor+' / '+o.object.id+' · Verify elevations.');continue}
    inspect(o.key,o.object.discipline+' / '+o.object.id,o.object.kind==='pipe'?'Sleeve':'Opening',o.points as P[],[o.key]);
  }
  for(const link of model.links){
    const first=byKey.get(link.from.key)!,last=byKey.get(link.to.key)!;
    inspect(JSON.stringify([link.from,link.to]),link.discipline+' / '+first.object.id+' → '+last.object.id,
      first.object.kind==='pipe'?'Sleeve':'Opening',link.points,[first.key,last.key]);
  }
  return {rows,holds:[...holds]};
}

export function validateDetail(row:Row,d:PenetrationDecision,all:Row[]){
  if(row.holds.length||row.key!==d.key)throw new RangeError('Resolve the crossing evidence first.');
  if((row.kind==='Sleeve')!==!!d.sleeve)throw new RangeError('Match the service and sleeve type.');
  const opening=d.opening.map(e=>{verify(e);return Math.min(e.valueMm,e.checkMm)});
  const minimum=[...row.required];
  if(d.sleeve){
    const [inside,outside]=d.sleeve;
    verify(inside);verify(outside);
    if(Math.min(inside.valueMm,inside.checkMm)<Math.max(...minimum)||
      Math.min(outside.valueMm,outside.checkMm)<=Math.max(inside.valueMm,inside.checkMm))
      throw new RangeError('Check sleeve inside and outside diameters against service clearance.');
    minimum.fill(Math.max(outside.valueMm,outside.checkMm)+2*band);
  }
  const size=d.opening.map(e=>Math.max(e.valueMm,e.checkMm));
  if(size.some((v,i)=>v>row.available[i]!))throw new RangeError('Opening exceeds the host face. Review edge distances.');
  const face=axes.filter(k=>k.toUpperCase()!==row.axis);
  if(row.nearby.some(box=>face.every((k,i)=>box.min[k]<=row.center[k]+size[i]!/2+band&&box.max[k]>=row.center[k]-size[i]!/2-band)))
    throw new RangeError('Opening overlaps a recorded opening. Reconcile it before submitting.');
  for(const other of all){
    if(row.hostKey!==other.hostKey||other.key===row.key)continue;
    const otherSize=other.decision?.opening.map(e=>Math.max(e.valueMm,e.checkMm))??other.required;
    if(face.every((k,i)=>Math.abs(row.center[k]-other.center[k])<=(size[i]!+otherSize[i]!)/2+band))
      throw new RangeError('Coordinate adjacent services and shared openings before submission.');
  }
  if(opening.some((v,i)=>v<minimum[i]!))throw new RangeError('Opening is smaller than the required envelope.');
}

export function penetrationLine(r:Row){
  const d=r.decision,xyz=axes.map(k=>r.center[k].toFixed(2)).join(', ');
  return [r.floor,r.host,r.service,r.kind,'XYZ '+xyz+' mm',r.axis+' depth '+r.depth.toFixed(2)+' mm',
    'Service envelope with tolerance '+r.required.map(n=>Math.ceil(n*100)/100).join(' × ')+' mm',
    ...r.holds,d?.state??'Needs review',...(d?['Opening '+d.opening.map(e=>e.valueMm).join(' × ')+' mm',
    ...(d.sleeve?['Sleeve ID / OD '+d.sleeve.map(e=>e.valueMm).join(' / ')+' mm']:[]),d.detail,d.firestop,d.review??'']:[])].filter(Boolean).join(' · ');
}
