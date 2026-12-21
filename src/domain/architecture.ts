import type { Point,Calibration } from './calibration.ts';
import { sheetToWorldRaw } from './calibration.ts';
import { gridToleranceMm } from './grid-alignment.ts';
export type Envelope={points:Point[];width:number;depth:number;gap:number;edgeGaps:number[];walls:string[]};
export type Grid={name:string;floorId:string;root:number;calibration:number;transform:Calibration};
// Advisory prompts only. No object placement, code determination or approval.
export const disciplines = ['Plumbing','Mechanical','Electrical','Sprinkler'] as const;
type Tasks = readonly [string,string,string,string];
const common: Tasks = [
  'Establish fixture demand, drainage destinations, vents and stack continuity',
  'Confirm use, ventilation loads, outside air and exhaust paths',
  'Confirm loads, distribution, lighting and emergency supply',
  'Confirm hazard classification, water supply, obstructions and coverage'
];
const rules: [string,RegExp,Tasks][] = [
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
  ['Wet area',/\b(WC|TOILET|BATH(?:ROOM)?|LAVATORY|RESTROOM|SHOWER|LAUNDRY|WASHER)\b/,[
    'Locate fixtures and verify water, traps, vents and waste paths',
    'Check exhaust discharge and make-up air',
    'Review wet-area protection and appliance circuits',
    'Review partitions, coverage and any proposed omissions']],
  ['Kitchen',/\b(KITCHEN(?:ETTE)?|PANTRY|DISHWASHER)\b/,[
    'Check sink, dishwasher, waste, vent and hot water demand',
    'Confirm cooking equipment, hood and replacement air',
    'Review appliance loads and counter circuits',
    'Check cooking hazards and hood coordination']],
  ['Circulation',/\b(STAIR(?:S|WELL)?|LOBBY|HALLWAY|CORRIDOR|FOYER|ELEVATOR|ELEV)\b/,[
    'Review pit drainage, riser access and cleanout locations',
    'Review smoke control and shaft pressure boundaries',
    'Review exit signs, egress lighting and elevator power',
    'Review landing, shaft and lobby protection']],
  ['Occupied area',/\b(BEDROOM|LIVING|OFFICE|GYM|LOUNGE|RETAIL|RECREATION|COMMERCIAL|AMENITY)\b/,[
    'Check occupant demand and fixture access',
    'Determine occupancy, heating, cooling and ventilation inputs',
    'Review receptacles, lighting and connected loads',
    'Check occupancy hazard and partition coverage']],
  ['Water detention',/\bDETENTION TANK\b/,[
    'Confirm storm storage, controlled discharge, overflow and maintenance access',
    'Review enclosure ventilation and access',
    'Check monitoring, pump loads and controls if applicable',
    'Review access and separation from fire water storage']],
  ['Storage',/\b(STORAGE|MAIL ROOM)\b/,[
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
  ['Service space',/\b(SHAFT|MECH(?:ANICAL)?|ELECTRICAL|MEP|HWH|IT CL|BOILER|UTILITY|CELLAR)\b/,[
    'Review equipment drains, risers, valves and service clearances',
    'Check equipment access, combustion air and penetrations',
    'Check distribution, clearances and equipment feeds',
    'Review equipment hazards, penetrations and riser access']]
];
export type Sheet = {id:string;number:string;floor:string;layout:string;sha:string;page:number};
export function architectural(number:string|null,name:string,sha:string|null,purpose:string){
  return !!sha && /^[a-f0-9]{64}$/i.test(sha) && /^A-?\d{2,4}(?:\.\d+)?$/i.test(number?.trim()??'')
    && purpose==='floor_plan' && /\.dwg$/i.test(name)
    && /(?:\bARCH(?:ITECTURAL)?\b|\bA-?\d{2,4}\b)/i.test(name)
    && !/\b(?:PLUMBING|MECHANICAL|ELECTRICAL|SPRINKLER|MEP|[MPES]-?\d{2,4})\b/i.test(name);
}
export type Region={supplemental?:boolean;layers?:string[];printed:{handle:string;sqft:number}[];rings:Point[][];area:number;curved:boolean;doors:{handle:string;width:number}[];walls:string[]};
export type Label = {region?:Region|null;room?:Envelope|null;layout:string;handle:string;reason:string;point:{x:number;y:number}};
export function assess(sheet:Sheet,labels:Label[]){
  const areas=rules.map(([name,pattern,tasks])=>{
    const evidence=labels.filter(l=>l.layout===sheet.layout && pattern.test(l.reason.toUpperCase().replace(/[_-]/g,' ')));
    return {name,tasks,evidence};
  }).filter(a=>a.evidence.length);
  const matched=new Set(areas.flatMap(a=>a.evidence));
  return {sheet,areas,common,disciplines,hold:true as const,
    unmatched:labels.filter(l=>l.layout===sheet.layout&&!matched.has(l)).length};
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
  if(room.points.length!==4||grid.transform.status!=='confirmed')return null;
  const p=room.points.map(v=>sheetToWorldRaw(v,grid.transform));
  for(let i=0;i<4;i++){
    const a=p[i]!, b=p[(i+1)%4]!;
    const delta=Math.abs(Math.hypot(a.x-b.x,a.y-b.y)-(i%2===0?room.width:room.depth));
    if(!Number.isFinite(delta)||delta>gridToleranceMm)return null;
  }
  return p;
}

export function registeredOutline(room:Envelope,grid:Grid){
  return room.gap>gridToleranceMm?null:projected(room,grid);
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
    pairs.push({shafts:shaftChecks(a,b,g,h),walls,name:g.name+' ↔ '+h.name,matches,blocked:[...left,...right].filter(r=>!r.xy).length});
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

export function shaftChecks(a:Assessment,b:Assessment,g:Grid,h:Grid){
  if(g.root!==h.root||g.floorId===h.floorId)return [];
  const result:string[]=[];
  for(const type of ['Elevator','Shaft']){
    const x=tags(a).filter(e=>shaftType(e.reason)===type);
    const y=tags(b).filter(e=>shaftType(e.reason)===type);
    if(!x.length&&!y.length)continue;
    if(x.length!==1||y.length!==1){
      result.push(type+' · '+x.length+' ↔ '+y.length+' tags. Missing or ambiguous pairing.');continue;
    }
    const l=x[0]!.room,r=y[0]!.room;
    const p=l&&projected(l,g),q=r&&projected(r,h);
    if(!p||!q){result.push(type+' · Insufficient registered wall evidence.');continue;}
    const errors=p.map(v=>Math.min(...q.map(w=>Math.hypot(v.x-w.x,v.y-w.y))));
    const worst=Math.max(...errors,...q.map(v=>Math.min(...p.map(w=>Math.hypot(v.x-w.x,v.y-w.y)))));
    const status=worst>gridToleranceMm?'Exceeds 2 mm':l!.gap>gridToleranceMm||r!.gap>gridToleranceMm?'Opening unresolved':'Within 2 mm · review required';
    result.push(type+' · '+x[0]!.handle+' ↔ '+y[0]!.handle+' · max XY corner difference '+worst.toFixed(3)+' mm · '+status);
  }
  if(!result.length)result.push('No shaft tags identified. Verify shaft locations.');
  return result;
}
