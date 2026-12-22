import {buildingReview,disciplines,checkedRectangle,type Assessment,type BuildingEvidence,type Label} from './architecture.ts';
import {sheetToWorldRaw,type Point} from './calibration.ts';
import {gridToleranceMm as tolerance} from './grid-alignment.ts';
import {domesticRules} from './domestic.ts';

type Unit={handle:string;label:string;rooms:string[];rings:Point[][]};
export type DrawingView=Assessment & {geometry?:{
  viewport?:string;title?:string;mmPerPoint:number;building?:BuildingEvidence;
  units?:Unit[];coordination?:string[];walls:[Point,Point][];wallHandles?:string[];
  marks?:{trade:string;mode:string;code:string;point:Point;handle:string}[];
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
function inside(p:Point,ring:Point[],scale:number){
  if(!finite(p)||!Number.isFinite(scale)||scale<=0)return false;
  let hit=false;
  for(const [i,a] of ring.entries()){
    const b=ring[(i+1)%ring.length]!;
    const d=minus(b,a),v=minus(p,a);
    const t=Math.max(0,Math.min(1,(v.x*d.x+v.y*d.y)/(d.x*d.x+d.y*d.y||1)));
    if(distance(p,{x:a.x+t*d.x,y:a.y+t*d.y})*scale<=tolerance)return false;
    if((a.y>p.y)!==(b.y>p.y)&&p.x<a.x+d.x*(p.y-a.y)/d.y)hit=!hit;
  }
  return hit;
}

const tradeCodes=['P','M','E','FP'] as const;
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
  if(!grid)holds.push('Unique confirmed floor grid required');
  const anchors=new Set(evidence?.checks.map(c=>c.handle).filter(Boolean));
  if(anchors.size<3)holds.push('Three distinct dimension references required');
  const checksOk=anchors.size>=3&&review.checked>=3&&!review.failed.length&&!review.unknown.length&&scale>0&&Number.isFinite(scale);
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
  const spaces=boundaries.flatMap((group,boundary)=>group.map(tag=>{
    const handles=[tag.handle];
    const categories=v.areas.filter(a=>a.evidence.includes(tag));
    const region=tag.region;
    const envelope=tag.room;
    const flags:string[]=[];
    if(group.length>1)flags.push('Shared outline');
    const owners=units.filter(u=>handles.some(h=>u.rooms.includes(h)));
    const unit=owners.length===1&&handles.every(h=>owners[0]!.rooms.includes(h))?owners[0]:undefined;
    if(owners.length&&!unit)flags.push('Conflicting apartment limits');
    const name=tag.reason;
    const opening=/\b(SHAFT|RISER|OPENING|ELEVATOR|ELEV|FSAE)\b/i.exec(name);
    const kind=opening&&!/\b(LOBBY|ROOM|CONTROL|MACHINE|EQUIPMENT)\b/i.test(name)?
      opening[0].toUpperCase().replace(/^(ELEV|FSAE)$/,'ELEVATOR'):'';
    let outline:Point[]=[];
    if(region){
      if(region.supplemental||region.curved||region.doors.length||!region.walls.length)flags.push('Verify boundary evidence');
      if(region.printed.length>1||region.printed.some(t=>Math.round(region.area/0.09290304)!==t.sqft))flags.push('Check area label');
      if(region.rings.length===1&&region.area>0)outline=region.rings[0]!;
      else flags.push('Compound or invalid outline');
    }else if(envelope&&envelope.walls.length>=4&&valid(envelope.gap)&&envelope.edgeGaps.every(valid)&&
      checkedRectangle(envelope,grid?p=>sheetToWorldRaw(p,grid.transform):mm)){
      outline=envelope.points;
      flags.push('Rectangular recovery needs review');
    }else flags.push('Missing wall closure');
    if(envelope&&![envelope.gap,...envelope.edgeGaps].every(valid))flags.push('Wall gaps outside tolerance');
    if(outline.length<3||!outline.every(finite)||!inside(tag.point,outline,scale))flags.push('No usable polygon');
    const requirements=disciplines.map((discipline,i)=>({
      discipline,marks:[] as string[],candidates:[] as string[],concepts:[] as string[],actions:unique(categories.map(a=>a.tasks[i]!)),
      basis:categories.map(a=>a.name)
    }));
    const water=flags.length?undefined:categories.some(a=>a.name==='Kitchen')?domesticRules.kitchen:
      /\bBATH(?:ROOM)?\b/i.test(name)?domesticRules.bathroom:undefined;
    return {boundary,handles,name,unit,kind,flags,outline,requirements,water,region};
  }));
  const unassigned:string[]=[];
  for(const mark of g?.marks??[]){

    const index=tradeCodes.findIndex(code=>code===mark.trade);
    if(mark.mode==='concept'){
      const owners=spaces.filter(s=>s.handles.includes(mark.handle));
      if(owners.length===1)owners[0]!.requirements[index]?.concepts.push(mark.code+' · '+mark.handle);
      continue;
    }
    const matches=spaces.filter(s=>s.outline.length&&inside(mark.point,s.outline,scale));
    const row=matches.length===1?matches[0]?.requirements[index]:undefined;
    if(!row||matches[0]!.flags.length||!checksOk||!grid){
      if(row)row.candidates.push(mark.code+' · '+mark.handle);
      unassigned.push(mark.handle);
      continue;
    }
    row.marks.push(mark.code+' · '+mark.handle);
  }
  if(unassigned.length)holds.push(unassigned.length+' CAD symbols need room assignment');
  const title=g?.title||(g?.viewport?'Untitled '+g.viewport:v.sheet.floor||v.sheet.number);
  if(!g?.title&&g?.viewport)holds.push('Verify viewport floor assignment');
  const notes=evidence?.notes??[];
  const elevations=notes.map(n=>{
    const match=/^\s*(FFE|TOS|SLAB|CEILING|CLG|BEAM)\s*[:=]?\s*([+-]?\d+(?:\.\d+)?)\s*(MM|M)\s*$/i.exec(n.text);
    return {...n,datum:match?.[1]?.toUpperCase(),mm:match?Number(match[2])*(match[3]!.toUpperCase()==='M'?1000:1):null};
  });
  const heights=unique(elevations.filter(e=>e.datum==='FFE'&&e.mm!==null&&Number.isFinite(e.mm)).map(e=>e.mm!));
  const z=heights.length===1?heights[0]:undefined;
  if(z===undefined)holds.push('Missing or conflicting finished floor elevation');
  if(!spaces.length)holds.push('No classified rooms');
  const unresolved=spaces.filter(s=>s.flags.length);
  if(unresolved.length)holds.push(unresolved.length+' room outlines need review');
  const projectPoint=(p:Point)=>grid?sheetToWorldRaw(p,grid.transform):mm(p);
  const geometry={frame:grid?'Project grid':'Local millimetres',zMm:z??null,
    walls:g?.walls.map(([a,b],i)=>({handle:g.wallHandles?.[i],a:projectPoint(a),b:projectPoint(b)}))??[],
    outlines:boundaries.map((group,i)=>({handles:group.map(t=>t.handle),
      points:spaces.find(s=>s.boundary===i)!.outline.map(projectPoint)}))};
  return {id,title,geometry,unassigned,grid,mm,columns,spaces,units,structural,holds:unique(holds),checksOk,review,elevations,z,source:v};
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
  return {from:a.title,to:b.title,registered,candidate,pairs,repeats,
    unmatched:left.length+right.length-2*pairs.length,checked:registered&&a.checksOk&&b.checksOk};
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
    return {floor:l.title,source:s.handles,aligned,hasLevels};
  }));
  return {levels,floors,comparisons,questions,shafts,hold:true as const};
}
