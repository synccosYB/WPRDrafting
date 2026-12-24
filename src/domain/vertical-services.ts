import {modelItems} from './takeoff.ts';
import {penetrationRegister} from './penetrations.ts';
import {review3D} from './service-review.ts';
import {disciplines,trades} from './architecture.ts';
import {sheetToWorldRaw,type Point} from './calibration.ts';
import {hits,type CoordinatedBuilding} from './coordination.ts';
import {gridToleranceMm as tolerance} from './grid-alignment.ts';
import {atPoint,inletKey,systems,type Answers,type routeNetworks} from './trade-routing.ts';
import type {assemble} from './dwg-building.ts';
import type {Geometry} from './trade-drawing.ts';

export const riserSymbols:Record<string,{service:string;name:string;route:string}>={};
for(const [route,s] of Object.entries(systems))if(s.verticalOf)
  for(const code of s.codes)riserSymbols[code]={service:s.verticalOf,name:s.name,route};
type Level=ReturnType<typeof assemble>['levels'][number];
type Port=Point&{service:string;handle:string;proposed:boolean;equipment:boolean;connected:boolean};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const roots:Record<string,string>={SS:'P-SAN',VS:'P-VENT',ST:'P-STORM',FR:'FP',WS:'P',WH:'P-HW',HR:'P-HWR',AH:'M',EF:'M-EXHAUST',PN:'E-FEED'};
export function verticalFloor(level:Level,g:Geometry,answers:Answers,sheets:{networks:ReturnType<typeof routeNetworks>}[]){
  const grid=level.grid;
  const ports:Port[]=[];
  const networks=sheets.flatMap(s=>s.networks);
  const explicit=new Set(g.marks.filter(m=>m.mode==='block'||m.design).map(m=>riserSymbols[m.code]?.service));
  if(grid)for(const m of g.marks){
    const service=riserSymbols[m.code]?.service??roots[m.code];
    if(!service||service.split('-')[0]!==m.trade||(!m.design&&m.mode!=='block'))continue;
    if(!riserSymbols[m.code]&&explicit.has(service))continue;
    const route=riserSymbols[m.code]?.route??service;
    const d=answers[inletKey(route,m.handle)];
    const p=sheetToWorldRaw(d?atPoint(d,g):m.point,grid.transform);
    if(!Number.isFinite(p.x)||!Number.isFinite(p.y))continue;
    const connected=!!networks.find(n=>n.id===route)?.route.branches.some(b=>
      (b.from===m.handle||b.to===m.handle)&&!b.coordinationHold&&!b.crossings.length&&!b.wallEnds?.length&&b.nearWallMm===undefined&&!b.interiorHold);
    ports.push({...p,service,handle:m.handle,proposed:!!m.design,connected,
      equipment:!riserSymbols[m.code]&&!['SS','VS','ST','FR'].includes(m.code)});
  }
  return {floor:grid?.floorId,root:grid?.root,calibration:grid?.calibration,z:level.z,
    conflicting:level.z===undefined&&level.elevations.some(e=>e.datum==='FFE'),ports};
}
// Expose only geometry required for coordination, never editable floor objects.
export function verticalContext(model:CoordinatedBuilding){
  const penetrations=penetrationRegister(model);
  return {penetrations,materials:modelItems(model,penetrations),review:review3D(model),status:model.coordination.status,grid:model.gridStatus,
    floors:model.floors.map(f=>({id:f.floorId,calibration:f.calibrationId,z:f.floorElevationMm})),
    links:model.links.map(l=>({discipline:l.discipline,points:l.points})),
    blockers:model.floors.flatMap(f=>f.objects.flatMap(o=>o.envelope&&
      ['structure','slab','equipment','clearance-zone'].includes(o.envelope.kind)?[o.envelope.bounds]:[]))};
}
export type VerticalContext=ReturnType<typeof verticalContext>;
export type VerticalInput=ReturnType<typeof verticalFloor>&{id:string;name:string;sheet:string;viewport:string};
type XYZ=Point&{z:number};
type Span={discipline:string;service:string;from:XYZ;to:XYZ;lower:string;upper:string;handles:string[];
  error:number;length:number;checks:string[]};
export function coordinateVertical(inputs:VerticalInput[],context:VerticalContext,missing:boolean){
  const checks=new Set<string>(),spans:Span[]=[];
  if(missing||context.floors.length!==inputs.length)checks.add('Resolve incomplete floors before joining levels');
  if(inputs.length<2)checks.add('Link at least two distinct floors');
  if(context.grid!=='confirmed')checks.add('Confirm the project reference grid');
  if(context.status==='stale')checks.add('Refresh stale building coordination');
  if(new Set(inputs.map(i=>i.root)).size!==1)checks.add('Align all levels to one project grid');
  const levels=inputs.map(i=>{
    const current=context.floors.find(f=>f.id===i.id);
    if(!current||i.floor!==i.id||i.root==null||current.calibration!==i.calibration||
       inputs.filter(j=>j.id===i.id).length!==1)checks.add(i.name+' · confirm a unique current grid and floor link');
    const z=current?.z??i.z;
    if(i.conflicting||z==null||!Number.isFinite(z)||Math.abs(z)>1e8||
      (i.z!=null&&Math.abs(i.z-z)>tolerance))checks.add(i.name+' · resolve missing or conflicting finished floor elevation');
    return {...i,z:z!,verified:current?.z!=null};
  }).sort((a,b)=>a.z-b.z);
  for(let i=1;i<levels.length;i++)if(levels[i]!.z-levels[i-1]!.z<=tolerance)
    checks.add('Resolve duplicate or indistinguishable floor elevations');
  const blocked=checks.size>0;
  const origins=new Map<Port,Port[]>();
  const above=new Set<Port>(),below=new Set<Port>();
  if(!blocked)for(let i=1;i<levels.length;i++){
    const a=levels[i-1]!,b=levels[i]!;
    const start=spans.length;
    const candidates=(p:Port,ports:Port[])=>ports.filter(q=>p.service===q.service&&distance(p,q)<=tolerance);
    for(const p of a.ports){
      const matches=candidates(p,b.ports),q=matches[0];
      if(!q)continue;
      if(matches.length!==1||candidates(q,a.ports).length!==1||candidates(p,a.ports).length!==1||candidates(q,b.ports).length!==1){
        checks.add(a.name+' / '+b.name+' · resolve overlapping '+systems[p.service]!.name+' anchors');continue;
      }
      const chain=origins.get(p)??[p];
      if(chain.some(r=>distance(r,q)>tolerance)){
        checks.add(b.name+' · '+q.handle+' exceeds 2 mm across the stack');continue;
      }
      origins.set(q,[...chain,q]);
      const from={x:p.x,y:p.y,z:a.z},to={x:q.x,y:q.y,z:b.z};
      const discipline=disciplines[trades.findIndex(t=>t===p.service.split('-')[0])]!;
      const issues:string[]=[];
      if(context.links.some(l=>l.discipline===discipline&&l.points.some(end=>Math.min(distance(end,p),distance(end,q))<=tolerance)&&
        Math.min(...l.points.map(v=>v.z))<b.z-tolerance&&Math.max(...l.points.map(v=>v.z))>a.z+tolerance)){
        checks.add(a.name+' / '+b.name+' · reconcile existing '+discipline+' link at '+p.handle);
        above.add(p);below.add(q);continue;
      }
      if(!a.verified||!b.verified)issues.push('Verify DWG floor elevations');
      if(p.proposed||q.proposed)issues.push('Confirm proposed locations');
      if(p.equipment||q.equipment)issues.push('Equipment alignment only · locate actual riser');
      if(!p.connected||!q.connected)issues.push('Connect or resolve floor branches');
      if(context.blockers.some(box=>hits(from,to,box)))issues.push('Resolve model intersection');
      for(let j=start;j<spans.length;j++){
        const other=spans[j]!;
        const dx=from.x-other.from.x,dy=from.y-other.from.y;
        const vx=to.x-other.to.x-dx,vy=to.y-other.to.y-dy;
        const t=Math.min(1,Math.max(0,-(dx*vx+dy*vy)/(vx*vx+vy*vy||1)));
        if(Math.hypot(dx+t*vx,dy+t*vy)<=tolerance){
          const warning='Resolve overlapping vertical services';
          if(!other.checks.includes(warning))other.checks.push(warning);
          if(!issues.includes(warning))issues.push(warning);
        }
      }
      const error=distance(p,q);
      spans.push({discipline,service:systems[p.service]!.name,from,to,lower:a.id,upper:b.id,
        handles:[p.handle,q.handle],error,length:Math.hypot(error,b.z-a.z),checks:issues});
      above.add(p);below.add(q);
    }
  }
  if(!blocked)for(const [index,l] of levels.entries()){
    for(const [i,t] of trades.entries()){
      const ports=l.ports.filter(p=>p.service.split('-')[0]===t);
      const unmatched=ports.filter(p=>(index>0&&!below.has(p))||(index<levels.length-1&&!above.has(p)));
      if(!ports.length||unmatched.length)checks.add(l.name+' · '+disciplines[i]+' · '+
        (!ports.length?'locate riser':unmatched.length+' unmatched · check terminations or offsets '+unmatched.slice(0,4).map(p=>p.handle).join(', ')));
    }
  }
  return {penetrations:context.penetrations,review:context.review,spans,checks:[...checks],blocked,held:spans.filter(s=>s.checks.length).length};
}

export function spanLine(s:Span,floors:{id:string;name:string}[]){
  const label=(id:string)=>floors.find(f=>f.id===id)?.name??id;
  return s.discipline+' · '+s.service+' · '+label(s.lower)+' to '+label(s.upper)+' · '+s.handles.join(' / ')+
    ' · '+(s.length/1000).toFixed(3)+' m · XY '+s.error.toFixed(3)+' mm';
}

// Diagram columns follow the same matched endpoints as the schedule.
export function riserDiagram(spans:Span[],floors:{id:string;name:string}[]){
  const ordered=[...spans].sort((a,b)=>a.from.z-b.from.z);
  const levels=new Map<string,number>(),columns=new Map<string,number>();
  const labels:string[]=[];
  const segments=ordered.map(s=>{
    levels.set(s.lower,s.from.z);levels.set(s.upper,s.to.z);
    const key=(floor:string,handle:string)=>JSON.stringify([s.service,floor,handle]);
    let column=columns.get(key(s.lower,s.handles[0]!));
    if(column===undefined){column=labels.length;labels.push(s.service)}
    columns.set(key(s.upper,s.handles[1]!),column);
    return {s,column};
  });
  const rows=[...levels.entries()].sort((a,b)=>b[1]-a[1]);
  const y=new Map(rows.map(([id],i)=>[id,52+42*i]));
  const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const width=180+labels.length*155,height=52+rows.length*42;
  return '<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Preliminary riser diagram" width="'+width+'" height="'+height+'" style="min-width:'+width+'px;width:'+width+'px;font:12px system-ui" fill="#183346">'+
    rows.map(([id])=>'<text x="4" y="'+y.get(id)+'">'+escape((floors.find(f=>f.id===id)?.name??id).slice(0,20))+'</text><path stroke="#cedae3" d="M158 '+y.get(id)+' H'+width+'"/>').join('')+
    labels.map((label,i)=>'<text x="'+(170+i*155)+'" y="19">'+escape(label)+'</text>').join('')+
    segments.map(({s,column})=>{
      const x=182+column*155,a=y.get(s.lower)!,b=y.get(s.upper)!;
      return '<g><title>'+escape(spanLine(s,floors))+'</title><path stroke="'+(s.checks.length?'#ad4a10" stroke-dasharray="5 3':'#116778')+
        '" stroke-width="3" d="M'+x+' '+a+' V'+b+'"/><text x="'+(x+7)+'" y="'+((a+b)/2)+'">'+(s.length/1000).toFixed(3)+' m</text></g>';
    }).join('')+'</svg>';
}
