import type { Point,Calibration } from './calibration.ts';
import { sheetToWorldRaw } from './calibration.ts';
import { gridToleranceMm } from './grid-alignment.ts';
export type Envelope={thresholds?:string[];points:Point[];width:number;depth:number;gap:number;edgeGaps:number[];walls:string[]};
export type Grid={name:string;floorId:string;root:number;calibration:number;transform:Calibration};
// Advisory prompts only. No object placement, code determination or approval.
export const trades=['P','M','E','FP'] as const;
export const disciplines = ['Plumbing','Mechanical','Electrical','Sprinkler'] as const;
type Tasks = readonly [string,string,string,string];
const common: Tasks = [
  'Establish fixture demand, drainage destinations, vents and stack continuity',
  'Confirm use, ventilation loads, outside air and exhaust paths',
  'Confirm loads, distribution, lighting and emergency supply',
  'Confirm hazard classification, water supply, obstructions and coverage'
];
const rules: [string,RegExp,Tasks][] = [
  ['Vertical opening',/\b(SHAFT|RISER|OPENING|FSAE)\b/,[
    'Check stack offsets, access and sleeve locations',
    'Identify duct risers, dampers and smoke boundaries',
    'Check riser feeders, separation and access',
    'Review standpipe, sprinkler risers and penetration protection']],
  ['Laundry',/\b(W\/D|WASHER|DRYER|LAUNDRY)\b/,[
    'Confirm washer supply, drainage and standpipe',
    'Confirm dryer type, exhaust termination and make-up air',
    'Obtain washer and dryer ratings and circuit requirements',
    'Review equipment obstructions and closet protection']],
  ['Parking',/\b(PARKING|GARAGE|CAR PARK|PARKING GARAGE)\b/,[
    'Review area and trench drains, grading, storm disposal and cleanouts',
    'Evaluate garage exhaust, make-up air and controls',
    'Evaluate vehicle charging, garage lighting and exhaust power',
    'Check garage hazards, beam obstructions and freeze exposure']],
  ['Refuse',/\b(REFUSE|TRASH|GARBAGE|COMPACTOR|RECYCLING)\b/,[
    'Check floor drain, trap seal, washdown and sanitary tie-in',
    'Check dedicated exhaust and pressure separation',
    'Check compactor supply, disconnect and lighting',
    'Review waste storage, chute and enclosure protection']],
  ['Wet area',/\b(WC|TOILET|POWDER|WET BAR|W\/D|BATH(?:ROOM)?|LAVATORY|RESTROOM|SHOWER|LAUNDRY|WASHER)\b/,[
    'Locate fixtures and verify water, traps, vents and waste paths',
    'Check exhaust discharge and make-up air',
    'Review wet-area protection and appliance circuits',
    'Review partitions, coverage and any proposed omissions']],
  ['Kitchen',/\b(KITCHEN(?:ETTE)?|PANTRY|DISHWASHER)\b/,[
    'Check sink, dishwasher, waste, vent and hot water demand',
    'Confirm cooking equipment, hood and replacement air',
    'Review appliance loads and counter circuits',
    'Check cooking hazards and hood coordination']],
  ['Circulation',/\b(STAIR(?:S|WELL)?|LOBBY|HALL|HALLWAY|COMMON AREA|PASSAGE|CORRIDOR|VESTIBULE|GALLERY|FOYER|ELEVATOR|ELEV)\b/,[
    'Review pit drainage, riser access and cleanout locations',
    'Review smoke control and shaft pressure boundaries',
    'Review exit signs, egress lighting and elevator power',
    'Review landing, shaft and lobby protection']],
  ['Occupied area',/\b(BEDROOM|DEN|DINING ROOM|STUDY|FAMILY|LIVING|OFFICE|GYM|LOUNGE|RETAIL|RECREATION|COMMERCIAL|AMENITY)\b/,[
    'Check occupant demand and fixture access',
    'Determine occupancy, heating, cooling and ventilation inputs',
    'Review receptacles, lighting and connected loads',
    'Check occupancy hazard and partition coverage']],
  ['Water detention',/\bDETENTION TANK\b/,[
    'Confirm storm storage, controlled discharge, overflow and maintenance access',
    'Review enclosure ventilation and access',
    'Check monitoring, pump loads and controls if applicable',
    'Review access and separation from fire water storage']],
  ['Storage',/\b(STORAGE|CL|WIC|CLOSET|DRESSING|MAIL ROOM)\b/,[
    'Check drainage exposure and overhead piping restrictions',
    'Check ventilation and stored materials',
    'Review lighting and any charging equipment',
    'Identify commodities and storage heights']],
  ['Exterior space',/\b(BALCONY|TERRACE)\b/,[
    'Review drainage, overflow and discharge below',
    'Check intake and exhaust clearances',
    'Check exterior lighting and weather exposure',
    'Check projections, construction and coverage']],
  ['Roof',/\bROOF\b/,[
    'Identify catchments, primary and overflow drains and storm leaders',
    'Check air intake and discharge separation',
    'Review rooftop equipment power and service access',
    'Check rooftop enclosures and freeze risk']],
  ['Service space',/\b(SHAFT|MECH(?:ANICAL)?|ELECTRICAL|MEP|HWH|IT CL|EQUIPMENT ROOM|PUMP ROOM|BOILER|UTILITY|CELLAR)\b/,[
    'Review equipment drains, risers, valves and service clearances',
    'Check equipment access, combustion air and penetrations',
    'Check distribution, clearances and equipment feeds',
    'Review equipment hazards, penetrations and riser access']]
];
export type Sheet = {id:string;setId?:string;confirmedFloor?:string|null;number:string;floor:string;layout:string;sha:string;page:number};
/** The sheet decides, not the file name. A floor plan that someone checked counts under any architectural number. */
export function architectural(number:string|null,name:string,sha:string|null,purpose:string,checked=false){
  if(!sha||!/^[a-f0-9]{64}$/i.test(sha)||purpose!=='floor_plan'||!/\.dwg$/i.test(name))return false;
  const sheet=number?.trim()??'';
  if(/^(?:M|P|E|S|FP|SP|FA|PL|ME|EL|MEP)[-. ]?\d/i.test(sheet))return false;
  return checked||/^A-?\d{2,4}(?:[.-]\d+)?$/i.test(sheet)
    && !/\b(?:PLUMBING|MECHANICAL|ELECTRICAL|SPRINKLER|MEP|[MPES]-?\d{2,4})\b/i.test(name);
}
export type Region={supplemental?:boolean;layers?:string[];printed:{handle:string;sqft:number}[];rings:Point[][];area:number;curved:boolean;curveError?:number;doors:{handle:string;width:number;error?:number}[];walls:string[]};
export type Label = {number?:string;annotation?:boolean;apartment?:string;bubble?:string;textPoint?:Point;jambVerified?:boolean;compartment?:boolean;anchor?:Point;tagHandle?:string;parts?:string[];region?:Region|null;room?:Envelope|null;layout:string;handle:string;reason:string;point:{x:number;y:number}};
export function assess(sheet:Sheet,labels:Label[]){
  labels=labels.filter(l=>!l.annotation);
  const areas=rules.map(([name,pattern,tasks])=>{
    const evidence=labels.filter(l=>l.layout===sheet.layout && pattern.test(l.reason.toUpperCase().replace(/[_-]/g,' ')));
    return {name,tasks,evidence};
  }).filter(a=>a.evidence.length);
  const matched=new Set(areas.flatMap(a=>a.evidence));
  // Preserve room geometry even when the usage text has no discipline rule.
  // A second label on an already classified face remains ambiguity evidence.
  const classified=new Set([...matched].map(t=>JSON.stringify(t.region?.rings)));
  const enclosures=labels.filter(t=>t.layout===sheet.layout&&t.region&&!matched.has(t)&&
    !classified.has(JSON.stringify(t.region.rings)));
  if(enclosures.length){
    areas.push({name:'Enclosed space',tasks:common,evidence:enclosures});
    for(const t of enclosures)matched.add(t);
  }
  return {sheet,areas,common,disciplines,hold:true as const,
    unmatched:labels.filter(l=>l.layout===sheet.layout&&!matched.has(l)).length,
    unknownLabels:labels.filter(l=>l.layout===sheet.layout&&!matched.has(l)).map(({handle,reason,region})=>({handle,reason,...(region?{region}:{})}))};
}
export type Assessment=ReturnType<typeof assess> & {grids:Grid[]};

export function rooms(a:Assessment){
  const seen=new Set<string>();
  return a.areas.flatMap(group=>group.evidence.flatMap(e=>{
    if(!e.room)return [];
    const key=JSON.stringify(e.room.points);
    if(seen.has(key))return [];
    seen.add(key);
    return [{name:e.reason+' · '+e.handle,room:e.room,category:group.name}];
  }));
}

function projected(room:Envelope,grid:Grid){
  if(grid.transform.status!=='confirmed'||!(grid.transform.scale>0))return null;
  return checkedRectangle(room,p=>sheetToWorldRaw(p,grid.transform));
}

export function checkedRectangle(room:Envelope,project:(p:Point)=>Point){
  if(room.points.length!==4||
    ![room.width,room.depth].every(v=>Number.isFinite(v)&&v>0)||
    room.edgeGaps.length!==4||![room.gap,...room.edgeGaps].every(v=>Number.isFinite(v)&&v>=0))return null;
  const p=room.points.map(project);
  for(let i=0;i<4;i++){
    const a=p[i]!, b=p[(i+1)%4]!;
    const delta=Math.abs(Math.hypot(a.x-b.x,a.y-b.y)-(i%2===0?room.width:room.depth));
    if(!Number.isFinite(delta)||delta>gridToleranceMm)return null;
  }
  // A skewed or self-crossing quadrilateral may have all four expected lengths.
  for(const i of [0,1]){
    const a=p[i]!,b=p[i+2]!;
    if(Math.abs(Math.hypot(a.x-b.x,a.y-b.y)-Math.hypot(room.width,room.depth))>gridToleranceMm)return null;
  }
  return p;
}

export function registeredOutline(room:Envelope,grid:Grid){
  return Math.max(room.gap,...room.edgeGaps)>gridToleranceMm?null:projected(room,grid);
}

function faces(room:Envelope,grid:Grid){
  const points=projected(room,grid);
  if(!points)return [];
  return points.flatMap((start,i)=>room.edgeGaps[i]!<=gridToleranceMm?[{start,end:points[(i+1)%4]!}]:[]);
}
const close=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y)<=gridToleranceMm;

// Separating axes of both rectangles. Edge contact alone is not shared floor area.
export function overlaps(a:Point[],b:Point[]){
  if(a.length!==4||b.length!==4)return false;
  return [a,b].every(poly=>poly.every((p,i)=>{
    const q=poly[(i+1)%4]!;
    const project=(v:Point)=>(q.x-p.x)*(v.y-p.y)-(q.y-p.y)*(v.x-p.x);
    const x=a.map(project),y=b.map(project);
    return Math.min(Math.max(...x),Math.max(...y))>Math.max(Math.min(...x),Math.min(...y));
  }));
}

export function compareRooms(a:Assessment,b:Assessment){
  const pairs=[];
  for(const g of a.grids)for(const h of b.grids){
    if(g.root!==h.root||g.floorId===h.floorId)continue;
    const left=rooms(a).map(r=>({...r,xy:registeredOutline(r.room,g)}));
    const right=rooms(b).map(r=>({...r,xy:registeredOutline(r.room,h)}));
    const matches=left.flatMap(r=>right.flatMap(s=>r.xy&&s.xy&&overlaps(r.xy,s.xy)?[r.name+' ↔ '+s.name]:[]));
    const walls=left.flatMap(r=>right.flatMap(s=>{
      const other=faces(s.room,h);
      const count=faces(r.room,g).filter(x=>other.some(y=>
        (close(x.start,y.start)&&close(x.end,y.end))||(close(x.start,y.end)&&close(x.end,y.start)))).length;
      return count?[r.name+' ↔ '+s.name+' · '+count+' aligned wall faces']:[];
    }));
    const repeated=left.flatMap(r=>{
      if(!r.xy)return [];
      const candidates=right.filter(s=>s.xy&&s.category===r.category&&cornerError(r.xy!,s.xy)<=gridToleranceMm);
      if(candidates.length!==1)return [];
      const target=candidates[0]!;
      if(left.filter(t=>t.xy&&t.category===target.category&&cornerError(t.xy,target.xy!)<=gridToleranceMm).length!==1)return [];
      return [r.name+' ↔ '+target.name];
    });
    pairs.push({repeated,shafts:shaftChecks(a,b,g,h),walls,name:g.name+' ↔ '+h.name,matches,blocked:[...left,...right].filter(r=>!r.xy).length});
  }
  return pairs;
}

function tags(a:Assessment){
  return [...new Map(a.areas.flatMap(group=>group.evidence.map(e=>[JSON.stringify([e.handle,e.point,e.reason]),e] as const))).values()];
}
export function areaReview(region:Region,names:string[]){
  if(names.length!==1||region.printed.length>1)return 'Shared or ambiguous outline. No individual area assigned.';
  const printed=region.printed[0];
  if(!printed)return 'No printed area inside this outline.';
  const delta=region.area/0.09290304-printed.sqft;
  const status=region.supplemental?'Supplementary outline · hold':Math.round(region.area/0.09290304)!==printed.sqft?'Area discrepancy · hold':'Check geometry · hold';
  return status+' · DWG '+printed.handle+' · '+printed.sqft+' ft² · difference '+(delta>0?'+':'')+delta.toFixed(2)+' ft² · verify tag and boundary';
}
export function spaces(a:Assessment){
  const regions=new Map<string,{region:Region;names:string[]}>();
  const unresolved:string[]=[];
  for(const e of tags(a)){
    const name=e.reason+' · '+e.handle;
    if(!e.region){unresolved.push(name);continue;}
    const key=JSON.stringify(e.region.rings);
    const entry=regions.get(key)??{region:e.region,names:[] as string[]};
    entry.names.push(name);
    regions.set(key,entry);
  }
  return {regions:[...regions.values()],unresolved};
}

function shaftType(label:string){
  if(/\b(CONTROL|LOBBY|MACHINE|EQUIPMENT|RM|ROOM)\b/i.test(label))return '';
  if(/\bELEV(?:ATOR)?\b/i.test(label))return 'Elevator';
  return /\bSHAFT\b/i.test(label)?'Shaft':'';
}

// Match corners in perimeter order, allowing a different start and winding.
function cornerError(a:Point[],b:Point[]){
  let best=Infinity;
  for(let start=0;start<4;start++)for(const direction of [1,-1]){
    let worst=0;
    for(let i=0;i<4;i++){
      const x=a[i]!,y=b[(start+direction*i+4)%4]!;
      worst=Math.max(worst,Math.hypot(x.x-y.x,x.y-y.y));
    }
    best=Math.min(best,worst);
  }
  return best;
}

export function uncertainDoor(d:Region['doors'][number]){
  return !d.handle||!Number.isFinite(d.width)||d.width<=0||d.error===undefined||!Number.isFinite(d.error)||d.error<0||d.error>gridToleranceMm;
}
export type BuildingEvidence={
  controls?:{vertical:string;horizontal:string;point:Point;model:Point}[];
  /** geometryDelta is set on a failed or unreadable caption: how far the linework itself is from its own scale. */
  checks:{captionDelta?:number;geometryDelta?:number;anchors?:{point:Point;model:Point}[];viewport?:string;handle:string;label:string;display?:string;measuredMm?:number;delta:number|null}[];
  restrictions:{handle:string;layer:string;start:Point;end:Point}[];
  notes:{handle:string;text:string;point:Point}[];
};
export function buildingReview(a:Assessment,e?:BuildingEvidence){
  const issues:string[]=[];
  const traced=spaces(a);
  if(a.unmatched)issues.push(a.unmatched+' unclassified labels. Check for missing rooms.');
  if(!traced.regions.length)issues.push('No traced spaces');
  for(const name of traced.unresolved)issues.push(name+' · missing boundary');
  for(const {region:r,names} of traced.regions){
    const flags=[];
    if(r.supplemental)flags.push('supplemental edges');
    if(names.length!==1)flags.push('shared outline');
    if(!r.walls.length)flags.push('no wall references');
    if(r.doors.some(uncertainDoor))flags.push('verify door bridges '+r.doors.map(d=>d.handle).join(', '));
    if(r.printed.length>1||r.printed.some(t=>Math.round(r.area/0.09290304)!==t.sqft))flags.push('check printed area');
    if(flags.length)issues.push(names.join(', ')+' · '+flags.join(', '));
  }
  const checks=e?.checks??[];
  const unknown=checks.filter(c=>c.delta===null||!Number.isFinite(c.delta)||c.delta<0);
  const failed=checks.filter(c=>c.delta!==null&&Number.isFinite(c.delta)&&c.delta>gridToleranceMm);
  if(!checks.length)issues.push('No visible linear dimensions to check');
  for(const c of unknown)issues.push((c.viewport?'View '+c.viewport+' · ':'')+c.handle+' · '+(c.label||'blank dimension')+' · verify manually');
  for(const c of failed)issues.push((c.viewport?'View '+c.viewport+' · ':'')+c.handle+' · '+c.label+' · '+c.delta!.toFixed(6)+' mm absolute difference');
  if(!a.grids.some(g=>g.transform.status==='confirmed'))issues.push('Confirm the floor grid before comparing levels');
  const layers=new Map<string,Set<string>>();
  for(const r of e?.restrictions??[]){
    const handles=layers.get(r.layer)??new Set<string>();
    handles.add(r.handle);
    layers.set(r.layer,handles);
  }
  if(!layers.size)issues.push('No structural linework identified. Obtain structural references.');
  if(!e?.notes.length)issues.push('No height notes found. Confirm ceiling, slab and beam elevations.');
  return {issues,failed,unknown,checked:checks.length-unknown.length,layers,hold:true as const};
}

export function shaftChecks(a:Assessment,b:Assessment,g:Grid,h:Grid){
  if(g.root!==h.root||g.floorId===h.floorId)return [];
  const result:string[]=[];
  for(const type of ['Elevator','Shaft']){
    const x=tags(a).filter(e=>shaftType(e.reason)===type);
    const y=tags(b).filter(e=>shaftType(e.reason)===type);
    if(!x.length&&!y.length)continue;
    const left=x.map(t=>t.room&&registeredOutline(t.room,g));
    const right=y.map(t=>t.room&&registeredOutline(t.room,h));
    const linked=new Set<number>();
    for(const [i,p] of left.entries()){
      const name=type+' · '+x[i]!.handle;
      if(!p){result.push(name+' · Opening or wall evidence unresolved.');continue;}
      const matches=right.flatMap((q,j)=>q&&cornerError(p,q)<=gridToleranceMm?[j]:[]);
      const j=matches[0];
      if(j===undefined||matches.length!==1||left.filter(v=>v&&cornerError(v,right[j]!)<=gridToleranceMm).length!==1){
        if(left.length===1&&right.length===1&&right[0]){
          result.push(name+' ↔ '+y[0]!.handle+' · Exceeds 2 mm · '+cornerError(p,right[0]).toFixed(3)+' mm');
          linked.add(0);
        }else result.push(name+' · Missing or ambiguous pairing.');
        continue;
      }
      linked.add(j);
      result.push(name+' ↔ '+y[j]!.handle+' · '+cornerError(p,right[j]!).toFixed(3)+' mm · Within 2 mm · review required');
    }
    y.forEach((t,j)=>{if(!linked.has(j))result.push(type+' · '+t.handle+' on second floor · Missing or ambiguous pairing.');});
  }
  if(!result.length)result.push('No shaft tags identified. Verify shaft locations.');
  return result;
}
