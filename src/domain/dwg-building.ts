import {levelNote} from './plan-measurements.ts';
import {uncertainDoor,buildingReview,trades as tradeCodes,disciplines,checkedRectangle,type Assessment,type BuildingEvidence,type Label} from './architecture.ts';
import {sheetToWorldRaw,type Point,type Calibration} from './calibration.ts';
import {gridToleranceMm as tolerance} from './grid-alignment.ts';
import {domesticRules} from './domestic.ts';

type Unit={handle:string;label:string;rooms:string[];rings:Point[][]};
export type DrawingView=Assessment & {geometry?:{
  viewport?:string;title?:string;skippedCells?:number;mmPerPoint:number;building?:BuildingEvidence;
  traces?:{name:string;cells:number;rooms:string[];parts:Point[][][]}[];
  units?:Unit[];coordination?:string[];walls:[Point,Point][];wallHandles?:string[];
  marks?:{trade:string;design?:true;mode:string;code:string;point:Point;strokeCenter?:Point;face?:Point;flush?:string;openFaceOwner?:string;wallOwner?:string;directTag?:string;partitions?:string[];zoneOwner?:string;pathOwner?:string;handle:string}[];
}};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const plus=(a:Point,b:Point)=>({x:a.x+b.x,y:a.y+b.y});
const minus=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const valid=(n:number)=>Number.isFinite(n)&&n>=0&&n<=tolerance;
const finite=(p:Point)=>Number.isFinite(p.x)&&Number.isFinite(p.y);
const unique=<T,>(values:T[])=>[...new Set(values)];
function center(points:Point[]){
  const sum=points.reduce(plus,{x:0,y:0});
  return {x:sum.x/points.length,y:sum.y/points.length};
}

// A translated layout is only a candidate. Match every column one-to-one,
// require distributed controls and decline ambiguous or partial patterns.
export function translation(reference:Point[],target:Point[]){
  if(reference.length<3||reference.length!==target.length||reference.length>500||
    !reference.every(finite)||!target.every(finite))return null;
  const a=reference[0]!;
  const b=reference.reduce((p,q)=>distance(a,p)>distance(a,q)?p:q);
  const span=distance(a,b);
  if(!(span>tolerance)||!reference.some(p=>Math.abs((b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x))/span>tolerance))return null;
  const shift=minus(center(reference),center(target));
  const used=new Set<Point>();
  let error=0;
  for(const p of target){
    const q=plus(p,shift);
    const hits=reference.filter(r=>valid(distance(r,q)));
    if(hits.length!==1||used.has(hits[0]!))return null;
    used.add(hits[0]!);
    error=Math.max(error,distance(hits[0]!,q));
  }
  return {shift,error,controls:used.size};
}

function sameRing(a:Point[],b:Point[]){
  if(a.length<3||a.length!==b.length||a.length>2000)return false;
  return b.some((p,i)=>valid(distance(a[0]!,p))&&[1,-1].some(dir=>
    a.every((q,j)=>valid(distance(q,b[(i+dir*j+b.length)%b.length]!)))));
}

// Do not associate a mark on a boundary or inside its uncertainty band.
export function inside(p:Point,ring:Point[],scale:number,includeEdge=false){
  if(!finite(p)||!Number.isFinite(scale)||scale<=0)return false;
  let hit=false;
  for(const [i,a] of ring.entries()){
    const b=ring[(i+1)%ring.length]!;
    const d=minus(b,a),v=minus(p,a);
    const t=Math.max(0,Math.min(1,(v.x*d.x+v.y*d.y)/(d.x*d.x+d.y*d.y||1)));
    if(distance(p,{x:a.x+t*d.x,y:a.y+t*d.y})*scale<=tolerance)return includeEdge;
    if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+d.x*(p.y-a.y)/d.y)hit=!hit;
  }
  return hit;
}

// Fit a sheet-to-model transform only within this DWG. A local frame cannot
// establish the common datum required for comparisons or riser alignment.
export function nativeFrame(controls:NonNullable<BuildingEvidence['controls']>,scale:number,sheet:string){
  if(!finiteScale(scale)||!sheet||controls.length<4||controls.length>4096)return;
  const keys=new Set<string>();
  const xs=new Map<string,number>(),ys=new Map<string,number>();
  for(const {vertical,horizontal,point,model} of controls){
    const k=JSON.stringify([vertical,horizontal]);
    if(!vertical||!horizontal||vertical===horizontal||!finite(point)||!finite(model)||keys.has(k))return;
    if(Math.abs((xs.get(vertical)??model.x)-model.x)>tolerance||Math.abs((ys.get(horizontal)??model.y)-model.y)>tolerance)return;
    xs.set(vertical,model.x);ys.set(horizontal,model.y);keys.add(k);
  }
  if(xs.size<2||ys.size<2||[...xs.keys()].some(h=>ys.has(h)))return;
  return fitControls(controls,scale,sheet,'grid');
}
function fitControls(controls:{point:Point;model:Point}[],scale:number,sheet:string,kind:'grid'|'dimensions'){
  if(!finiteScale(scale)||!sheet||controls.length<4||controls.some(c=>!finite(c.point)||!finite(c.model)))return;
  const start=controls[0]!;
  const far=controls.reduce((a,b)=>distance(a.model,start.model)>distance(b.model,start.model)?a:b);
  const u=minus(far.point,start.point),v=minus(far.model,start.model);
  const span=Math.hypot(v.x,v.y);
  if(span<=tolerance||!controls.some(c=>Math.abs(v.x*(c.model.y-start.model.y)-v.y*(c.model.x-start.model.x))/span>tolerance))return;
  const transform:Calibration={sourcePageId:sheet,sourceVersion:1,status:'unconfirmed',scale,handedness:-1,
    rotation:Math.atan2(v.y,v.x)-Math.atan2(-u.y,u.x),origin:{x:0,y:0}};
  const fitted={...transform,origin:minus(start.model,sheetToWorldRaw(start.point,transform))};
  const error=Math.max(...controls.map(c=>distance(c.model,sheetToWorldRaw(c.point,fitted))));
  if(valid(error))return {transform:fitted,error,count:controls.length,kind};
}
function finiteScale(scale:number){return Number.isFinite(scale)&&scale>0}


function level(v:DrawingView){
  const g=v.geometry;
  const scale=g?.mmPerPoint??0;
  const evidence=g?.building;
  const review=buildingReview(v,evidence);
  const id=JSON.stringify([v.sheet.id,v.sheet.sha,v.sheet.layout,g?.viewport]);
  const transform=v.grids[0]?.transform;
  const grid=v.grids.length===1&&transform?.status==='confirmed'&&transform.scale>0&&
    Number.isFinite(transform.scale)&&Number.isFinite(transform.rotation)&&finite(transform.origin)&&
    (transform.handedness===1||transform.handedness===-1)?v.grids[0]:undefined;
  const mm=(p:Point)=>({x:p.x*scale,y:p.y*scale});
  const holds=[...review.issues];
  if(!(scale>0&&Number.isFinite(scale)))holds.push('Invalid drawing scale');
  if(review.checked<3)holds.push('Fewer than three readable dimension checks');
  if(!grid)holds.push('Project grid required for cross-floor coordination');
  const anchors=new Set(evidence?.checks.map(c=>c.handle).filter(Boolean));
  if(anchors.size<3)holds.push('Three distinct dimension references required');
  const scaled=anchors.size>=3&&scale>0&&Number.isFinite(scale);
  // checksOk is evidence for sizing and for matching floors. Drawing goes on without it, with a warning on every sheet.
  const checksOk=scaled&&review.checked>=3&&!review.failed.length&&!review.unknown.length;
  const controls=evidence?.controls??[];
  // A wrong caption leaves the linework usable for registration. A dimension that is off its own scale does not.
  const offScale=new Set([...review.failed,...review.unknown].filter(c=>!(c.geometryDelta!==undefined&&c.geometryDelta<=tolerance)).map(c=>c.handle));
  const dimensions=evidence?.checks.filter(c=>!offScale.has(c.handle))??[];
  const independent=dimensions.filter(c=>c.captionDelta===undefined&&c.anchors?.length===2&&c.viewport===g?.viewport);
  const registration=!v.grids.length&&scaled&&g?.title&&g.viewport?
    (controls.length?nativeFrame(controls,scale,v.sheet.id):
      new Set(independent.map(c=>c.handle)).size>=3&&dimensions.every(c=>c.viewport===g.viewport&&c.anchors?.length===2)?
        fitControls(dimensions.flatMap(c=>c.anchors!),scale,v.sheet.id,'dimensions'):undefined):undefined;
  const floorTransform=grid?.transform??registration?.transform;
  const structural=new Map<string,{kind:string;points:Point[]}>();
  for(const e of evidence?.restrictions??[]){
    const kind=/COLS/.test(e.layer)?'Column':/BEAM|FRAM/.test(e.layer)?'Beam or framing':
      /SLAB/.test(e.layer)?'Slab':/WALL/.test(e.layer)?'Structural wall':'Unclassified';
    const item=structural.get(e.handle)??{kind,points:[]};
    item.points.push(mm(e.start),mm(e.end));
    structural.set(e.handle,item);
  }
  const columns=[...structural.values()].filter(x=>x.kind==='Column'&&x.points.length>=6).map(x=>center(x.points));
  const units=g?.units??[];
  const labels=new Map<string,Label>();
  for(const area of v.areas)for(const l of area.evidence)labels.set(JSON.stringify([l.handle,l.point,l.reason]),l);
  const groups=new Map<string,Label[]>();
  for(const l of labels.values()){
    const key=JSON.stringify(l.region?.rings??l.room?.points??[l.handle,l.point]);
    const list=groups.get(key)??[];
    list.push(l);groups.set(key,list);
  }
  const boundaries=[...groups.values()];
  const tagCount=new Map<string,number>();
  for(const tag of labels.values())tagCount.set(tag.handle,(tagCount.get(tag.handle)??0)+1);
  const otherLabels=new Set(v.unknownLabels?.flatMap(l=>l.region?[JSON.stringify(l.region.rings)]:[]));
  const spaces=boundaries.flatMap((group,boundary)=>group.map(tag=>{
    const handles=[tag.handle];
    const categories=v.areas.filter(a=>a.evidence.includes(tag));
    const region=tag.region;
    const envelope=tag.room;
    const flags:string[]=[];
    if(!tag.handle||tagCount.get(tag.handle)!==1)flags.push('Ambiguous CAD room handle');
    if(group.length>1||tag.region&&otherLabels.has(JSON.stringify(tag.region.rings)))flags.push(tag.compartment?'Separate fixture zone · shared area':'Shared outline');
    if(tag.textPoint&&!tag.jambVerified)flags.push('Check outline recovered from tag alone');
    const owners=units.filter(u=>handles.some(h=>u.rooms.includes(h)));
    const conflict=!!tag.bubble&&owners.some(u=>u.handle!==tag.bubble&&u.label.toUpperCase().replace(/^(UNIT|APARTMENT|APT)\s+/,'')!==tag.apartment);
    const unit=!conflict&&owners.length===1&&handles.every(h=>owners[0]!.rooms.includes(h))?owners[0]:undefined;
    if(owners.length&&!unit)flags.push('Conflicting apartment limits');
    const name=tag.reason;
    const opening=/\b(SHAFT|RISER|OPENING|ELEVATOR|ELEV|FSAE)\b/i.exec(name);
    const kind=opening&&!/\b(LOBBY|ROOM|CONTROL|MACHINE|EQUIPMENT)\b/i.test(name)?
      opening[0].toUpperCase().replace(/^(ELEV|FSAE)$/,'ELEVATOR'):'';
    let outline:Point[]=[];
    if(region){
      if(region.supplemental||(region.curved&&!valid(region.curveError??NaN))||region.doors.some(uncertainDoor)||!region.walls.length)flags.push('Verify boundary evidence');
      if(region.doors.length&&region.area<1)flags.push('Check small enclosed area');
      if(region.printed.length>1||region.printed.some(t=>Math.round(region.area/0.09290304)!==t.sqft))flags.push('Check area label');
      if(region.rings.length&&region.area>0&&region.rings.every(r=>r.length>=3&&r.every(finite))){
        outline=region.rings[0]!;
        if(region.rings.slice(1).some(r=>inside(tag.point,r,scale,true)))flags.push('Label at internal void');
        if(kind&&region.rings.length>1)flags.push('Verify compound opening');
      }
      else flags.push('Compound or invalid outline');
    }else if(envelope&&envelope.walls.length>=4&&valid(envelope.gap)&&envelope.edgeGaps.every(valid)&&
      checkedRectangle(envelope,grid?p=>sheetToWorldRaw(p,grid.transform):mm)){
      outline=envelope.points;
      flags.push('Rectangular recovery needs review');
    }else flags.push('Missing wall closure');
    const thresholds=envelope?.thresholds??[];
    const closed=!!region&&!region.supplemental&&thresholds.length>0&&new Set(thresholds).size===thresholds.length&&
      thresholds.every(handle=>region.doors.filter(d=>d.handle===handle&&!uncertainDoor(d)).length===1);
    if(envelope&&![envelope.gap,...envelope.edgeGaps].every(valid)&&!closed)flags.push('Wall gaps outside tolerance');
    if(outline.length<3||!outline.every(finite)||!inside(tag.point,outline,scale))flags.push('No usable polygon');
    const requirements=disciplines.map((discipline,i)=>({
      discipline,marks:[] as string[],candidates:[] as string[],concepts:[] as string[],actions:unique(categories.map(a=>a.tasks[i]!)),
      basis:categories.map(a=>a.name)
    }));
    const water=flags.length?undefined:categories.some(a=>a.name==='Kitchen')?domesticRules.kitchen:
      /\bBATH(?:ROOM)?\b/i.test(name)?domesticRules.bathroom:undefined;
    if(outline.length&&floorTransform){
      const xs=outline.map(p=>p.x),ys=outline.map(p=>p.y);
      const span=Math.hypot(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys));
      if(!valid(span*Math.abs(scale-floorTransform.scale)))flags.push('Room scale outside tolerance');
    }
    const recovered=tag.handle.startsWith('CELL_')&&name==='Unclassified enclosure';
    return {recovered,boundary,handles,number:tag.number,apartment:conflict?undefined:tag.apartment,bubble:tag.bubble,thresholds:closed?thresholds:[],compartment:tag.compartment,textPoint:tag.textPoint,parts:tag.parts,anchor:tag.anchor,tagHandle:tag.tagHandle,name,unit,kind,flags,outline,requirements,water,region,labelPoint:tag.point};
  }));
  const apartments=unique(spaces.flatMap(s=>s.apartment?[s.apartment]:[])).sort().map(name=>{
    const rooms=spaces.filter(s=>s.apartment===name);
    const first=rooms[0]!.unit;
    const options=g?.traces?.filter(t=>t.name===name&&t.parts.length&&t.rooms.length===rooms.length&&
      rooms.every(s=>t.rooms.includes(s.handles[0]!))&&t.parts.every(part=>part.length&&part.every(r=>r.length>=3&&r.every(finite))));
    const trace=scaled&&floorTransform&&options?.length===1?options[0]:undefined;
    return {name,rooms:rooms.length,trace,boundary:first&&rooms.every(s=>s.unit===first)?first.handle:undefined};
  });
  if(apartments.some(a=>!a.boundary))holds.push('Verify apartment perimeters against explicit unit outlines');
  const wallIds=new Set(g?.wallHandles??[]);
  const unassigned:string[]=[];
  const assignments:{handle:string;trade:string;code:string;owner:string;held:boolean;method:string;partitions?:string[]}[]=[];
  const seen=new Set<string>();
  const duplicate=new Set<string>();
  for(const m of g?.marks??[])if(m.mode!=='concept'){
    if(seen.has(m.handle))duplicate.add(m.handle);
    seen.add(m.handle);
  }
  const contains=(s:typeof spaces[number],point:Point)=>{
    const rings=s.region?.rings??[s.outline];
    if(!rings[0]?.length||!inside(point,rings[0],scale))return false;
    // Reject points in a void or within its tolerance band.
    return rings.slice(1).every(r=>r.length>=3&&!inside(point,r,scale,true));
  };
  const proposedOwners=new Map<string,string>();
  for(const mark of g?.marks??[]){

    const index=tradeCodes.findIndex(code=>code===mark.trade);
    if(mark.mode==='concept'){
      const owners=spaces.filter(s=>mark.design?contains(s,mark.point):s.handles.includes(mark.handle));
      if(owners.length===1){
        const owner=owners[0]!;
        owner.requirements[index]?.concepts.push(mark.code+' · '+mark.handle);
        const handle=owner.handles[0];
        if(mark.design&&handle&&tagCount.get(handle)===1&&!owner.kind&&!owner.flags.length)
          proposedOwners.set(mark.handle,handle);
      }
      continue;
    }
    if(!mark.handle||duplicate.has(mark.handle)||mark.mode!=='block'){
      if(!unassigned.includes(mark.handle))unassigned.push(mark.handle);
      continue;
    }
    const matches=spaces.filter(s=>contains(s,mark.point));
    let room=matches.length===1?matches[0]:undefined;
    let method='Insertion';
    // The insert can be on the wall. A visible symbol centre alone can
    // suggest an owner, never promote that candidate to measured evidence.
    if(!matches.length&&mark.strokeCenter&&!mark.face&&!mark.flush&&!mark.wallOwner&&!mark.openFaceOwner){
      const center=mark.strokeCenter;
      const options=spaces.filter(s=>contains(s,center)&&inside(mark.point,s.outline,scale,true)&&
        !s.region?.rings.slice(1).some(r=>inside(mark.point,r,scale,true)));
      if(options.length===1){room=options[0];method='Wall band · check symbol centre'}
    }
    let openContact=false;
    const owner=mark.pathOwner??mark.zoneOwner;
    if(matches.length>1&&owner&&(!mark.zoneOwner||matches.every(s=>s.compartment)&&(!mark.pathOwner||mark.pathOwner===mark.zoneOwner))&&matches.every(s=>s.boundary===matches[0]!.boundary&&
      s.anchor&&s.tagHandle&&contains(s,s.anchor)&&s.region&&!otherLabels.has(JSON.stringify(s.region.rings)))){
      const direct=matches.filter(s=>s.handles[0]===owner);
      if(direct.length===1){
        room=direct[0];
        method=mark.zoneOwner?(mark.pathOwner?'Fixture zone and clear tag path':'Fixture zone'):'Single clear path to room tag';
      }
    }
    if(!matches.length&&(mark.face||mark.flush)){
      const face=mark.face;
      const contacts=spaces.filter(s=>face?contains(s,face):s.handles[0]===mark.flush);
      if(contacts.length===1&&(!mark.flush||contacts[0]!.handles[0]===mark.flush)){
        room=contacts[0];
        method='Recessed block at wall';
      }
    }
    if(!matches.length&&!mark.face&&!mark.flush&&mark.openFaceOwner&&['PN','DB'].includes(mark.code)){
      const contacts=spaces.filter(s=>s.handles[0]===mark.openFaceOwner&&!s.region&&!s.outline.length);
      if(contacts.length===1){
        room=contacts[0];
        method='Recessed face · open outline';
        openContact=true;
      }
    }
    if(mark.wallOwner){
      if(room?.handles[0]!==mark.wallOwner)room=undefined;
      else method='Recessed face and room tag';
    }
    const row=room?.requirements[index];
    const centered=!mark.strokeCenter||(room&&contains(room,mark.strokeCenter));
    if(!room||tagCount.get(room.handles[0]!)!==1||!row||!centered||!scaled||!floorTransform||!openContact&&(!room.region||room.region.supplemental||
        room.region.doors.some(uncertainDoor)||!room.region.walls.length||!contains(room,room.labelPoint))){
      if(row)row.candidates.push(mark.code+' · '+mark.handle);
      unassigned.push(mark.handle);
      continue;
    }
    // A fixture can have one verified owner while the common floor area
    // still cannot be split. Never clear room flags or allocate shared area.
    const partitions=unique(mark.partitions??[]).filter(h=>room?.region?.walls.includes(h));
    const separated=matches.length>1&&mark.pathOwner===room.handles[0]&&(!mark.zoneOwner||mark.zoneOwner===mark.pathOwner)&&
      !mark.wallOwner&&!mark.face&&!mark.flush&&partitions.length>=2&&partitions.every(h=>!!h&&wallIds.has(h))&&
      !!room.apartment&&!!room.bubble&&new Set(matches.map(s=>s.number)).size===matches.length&&
      matches.every(s=>s.apartment===room!.apartment&&s.bubble===room!.bubble&&s.number?.startsWith(s.apartment!)&&
        !s.kind&&s.flags.length===1&&s.flags[0]===(mark.zoneOwner?'Separate fixture zone · shared area':'Shared outline'));
    if(separated)method='Verified wall separation';
    const direct=matches.length===1&&mark.directTag===room.handles[0]&&room.anchor&&contains(room,room.anchor)&&
      room.tagHandle&&room.number&&room.apartment&&room.flags.length===1&&
      ['Check outline recovered from tag alone','Wall gaps outside tolerance'].includes(room.flags[0]!)&&
      !room.kind&&!mark.wallOwner&&!mark.face&&!mark.flush&&method==='Insertion'&&
      apartments.some(a=>a.name===room!.apartment&&a.trace?.rooms.includes(mark.directTag!));
    if(direct)method='Clear wall path to numbered tag';
    const held=!direct&&!separated&&(!!room.flags.length||!!room.kind||method!=='Insertion');
    assignments.push({handle:mark.handle,code:mark.code,trade:mark.trade,owner:room.handles[0]!,held,method,...(separated?{partitions}:{})});
    (held?row.candidates:row.marks).push(mark.code+' · '+mark.handle);
  }
  const candidates=assignments.filter(a=>a.held);
  const coverage={
    enclosed:new Set(spaces.filter(r=>r.outline.length&&!r.kind).map(r=>r.boundary)).size,
    recovered:spaces.filter(r=>r.recovered).length,
    open:spaces.filter(r=>!r.outline.length).length,
    skipped:g?.skippedCells??0,
    owned:assignments.length-candidates.length,review:candidates.length,unassigned:unassigned.length
  };
  if(coverage.recovered)holds.push(coverage.recovered+' reconstructed spaces need use confirmation');
  if(coverage.skipped)holds.push(coverage.skipped+' wall enclosures need boundary review');
  if(candidates.length)holds.push(candidates.length+' CAD candidates need boundary review');
  if(unassigned.length)holds.push(unassigned.length+' CAD symbols need room assignment');
  const title=g?.title||(g?.viewport?'Untitled '+g.viewport:v.sheet.floor||v.sheet.number);
  if(!g?.title&&g?.viewport)holds.push('Verify viewport floor assignment');
  const notes=evidence?.notes??[];
  const elevations=notes.map(n=>({...n,...levelNote(n.text)}));
  const heights=unique(elevations.filter(e=>e.datum==='FFE'&&e.mm!==null&&Number.isFinite(e.mm)).map(e=>e.mm!));
  const z=heights.length===1?heights[0]:undefined;
  if(z===undefined)holds.push('Missing or conflicting finished floor elevation');
  if(!spaces.length)holds.push('No classified rooms');
  const unresolved=spaces.filter(s=>s.flags.length);
  if(unresolved.length)holds.push(unresolved.length+' room outlines need review');
  const projectPoint=(p:Point)=>floorTransform?sheetToWorldRaw(p,floorTransform):mm(p);
  const geometry={frame:grid?'Project grid':registration?'DWG model grid':'Local millimetres',zMm:z??null,
    walls:g?.walls.map(([a,b],i)=>({handle:g.wallHandles?.[i],a:projectPoint(a),b:projectPoint(b)}))??[],
    outlines:boundaries.map((group,i)=>({handles:group.map(t=>t.handle),
      points:spaces.find(s=>s.boundary===i)!.outline.map(projectPoint),
      voids:group[0]?.region?.rings.slice(1).map(r=>r.map(projectPoint))??[]}))};
  return {id,title,coverage,geometry,apartments,unassigned,assignments,proposedOwners,grid,registration,floorTransform,mm,columns,spaces,units,structural,holds:unique(holds),scaled,checksOk,review,elevations,z,source:v};
}

type Level=ReturnType<typeof level>;
function compare(a:Level,b:Level){
  const registered=!!(a.grid&&b.grid&&a.grid.root===b.grid.root&&a.grid.floorId!==b.grid.floorId);
  const candidate=!a.grid||!b.grid?translation(a.columns,b.columns):null;
  const world=(l:Level,p:Point)=>registered?sheetToWorldRaw(p,l.grid!.transform):
    plus(l.mm(p),l===b&&candidate?candidate.shift:{x:0,y:0});
  const openings=(l:Level)=>l.spaces.filter(s=>s.kind).map(s=>({kind:s.kind,handle:s.handles.join(', '),
    points:s.flags.length?[]:s.outline.map(p=>world(l,p))}));
  const left=openings(a),right=openings(b);
  const match=(x:typeof left[number],y:typeof left[number])=>
    (registered||candidate)&&x.kind===y.kind&&sameRing(x.points,y.points);
  const pairs=left.flatMap(x=>{
    const choices=right.filter(y=>match(x,y));
    const y=choices[0];
    return y&&choices.length===1&&left.filter(z=>match(z,y)).length===1?[x.handle+' ↔ '+y.handle]:[];
  });
  const repeats:string[]=[];
  for(const u of a.units)for(const v of b.units){
    if(u.rings.length!==1||v.rings.length!==1)continue;
    const x=u.rings[0]!.map(a.mm),y=v.rings[0]!.map(b.mm);
    const c=center(x),d=center(y);
    const modes=[[1,1],[-1,1],[1,-1]] as const;
    const fits=modes.filter(([i,j])=>sameRing(x,y.map(p=>({x:c.x+i*(p.x-d.x),y:c.y+j*(p.y-d.y)}))));
    if(fits.length)repeats.push(u.handle+' ↔ '+v.handle+' · '+(fits.length>1?'orientation ambiguous':fits[0]![0]===1&&fits[0]![1]===1?'translated':'mirrored'));
  }
  const checked=registered&&a.checksOk&&b.checksOk;
  // Only compare like spaces with unique complete outlines on a common grid.
  const eligible=(l:Level)=>l.spaces.filter(r=>!r.flags.length&&!r.kind&&r.region?.rings.length===1)
    .map(r=>({room:r,points:r.outline.map(p=>world(l,p))}));
  const roomsA=checked?eligible(a):[],roomsB=checked?eligible(b):[];
  const matches=new Map<string,string[]>(),reverse=new Map<string,number>();
  // Index the lower-left extent, then compare every vertex. Neighbor cells
  // prevent a bucket edge from rejecting an otherwise valid 2 mm match.
  function cell(r:typeof roomsA[number]){
    const [x,y]=r.points.reduce(([x,y],p)=>[Math.min(x,p.x),Math.min(y,p.y)] as const,
      [Infinity,Infinity] as readonly [number,number]);
    return [Math.floor(x/tolerance),Math.floor(y/tolerance)] as const;
  }
  const buckets=new Map<string,typeof roomsB>();
  for(const r of roomsB){
    const key=cell(r).join(',');
    const group=buckets.get(key)??[];
    group.push(r);buckets.set(key,group);
  }
  function nearby(r:typeof roomsA[number]){
    const [x,y]=cell(r);
    return [-1,0,1].flatMap(dx=>[-1,0,1].flatMap(dy=>buckets.get([x+dx,y+dy].join(','))??[]));
  }
  for(const x of roomsA)for(const y of nearby(x)){
    if(x.room.name.trim().toUpperCase()!==y.room.name.trim().toUpperCase()||
      !sameRing(x.points,y.points))continue;
    const l=x.room.handles[0]!,r=y.room.handles[0]!;
    matches.set(l,[...(matches.get(l)??[]),r]);
    reverse.set(r,(reverse.get(r)??0)+1);
  }
  function inventory(l:Level){
    const result=new Map<string,Map<string,number>>();
    for(const x of l.assignments){
      if(x.held)continue;
      const group=result.get(x.owner)??new Map<string,number>();
      const code=x.trade+' / '+x.code;
      group.set(code,(group.get(code)??0)+1);
      result.set(x.owner,group);
    }
    return result;
  }
  const first=inventory(a),second=inventory(b);
  const roomPairs=[...matches].flatMap(([from,targets])=>{
    const to=targets[0]!;
    if(targets.length!==1||reverse.get(to)!==1)return [];
    const x=first.get(from),y=second.get(to);
    const codes=new Set([...(x?.keys()??[]),...(y?.keys()??[])]);
    const differences=[...codes].flatMap(code=>{
      const left=x?.get(code)??0,right=y?.get(code)??0;
      return left===right?[]:[{code,left,right}];
    });
    return [{from,to,differences}];
  });
  return {roomPairs,fromId:a.id,toId:b.id,from:a.title,to:b.title,registered,candidate,pairs,repeats,
    unmatched:left.length+right.length-2*pairs.length,checked};
}
export function assemble(views:DrawingView[]){
  const levels=[...new Map(views.map(v=>{const l=level(v);return [l.id,l] as const})).values()];
  // Preserve empty viewport metadata without treating an empty paper detail as a floor.
  const floors=levels.filter(l=>l.spaces.length||l.geometry.walls.length||l.structural.size||
    l.source.geometry?.building?.checks.length||l.source.unmatched||l.units.length||l.source.geometry?.title||l.elevations.length||l.source.geometry?.marks?.length);
  const comparisons=floors.flatMap((a,i)=>floors.slice(i+1).map(b=>compare(a,b)));
  const questions=disciplines.map((discipline,i)=>({discipline,
    inputs:unique(levels.flatMap(l=>[l.source.common[i]!,...l.spaces.flatMap(s=>s.requirements[i]!.actions)]))}));
  const shafts=floors.flatMap(l=>l.spaces.filter(s=>s.kind).map(s=>{
    const trace=l.grid?s.outline.map(p=>sheetToWorldRaw(p,l.grid!.transform)):[];
    const matches=floors.map(other=>other.spaces.filter(t=>other.grid&&l.grid&&other.grid.root===l.grid.root&&
      other.checksOk&&t.kind===s.kind&&!t.flags.length&&sameRing(trace,t.outline.map(p=>sheetToWorldRaw(p,other.grid!.transform)))));
    const aligned=floors.length>1&&!s.flags.length&&new Set(floors.map(v=>v.grid?.floorId)).size===floors.length&&
      matches.every(m=>m.length===1);
    const elevations=floors.map(v=>v.z);
    const hasLevels=elevations.every(z=>z!==undefined)&&new Set(elevations).size===floors.length;
    return {levelId:l.id,floor:l.title,source:s.handles,aligned,hasLevels};
  }));
  return {levels,floors,comparisons,questions,shafts,hold:true as const};
}
