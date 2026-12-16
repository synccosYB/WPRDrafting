import { worldPoint } from './calibration.ts';
import type { Point } from './calibration.ts';

export const riserSystems = ['Cold', 'Hot', 'HWR'] as const;
export const riserZones = ['Low', 'High'] as const;
export const tagShapes = ['circle', 'square', 'diamond'] as const;
export type RiserSystem = typeof riserSystems[number];
export type RiserZone = typeof riserZones[number];
export type TagShape = typeof tagShapes[number];
export type HeatingMode = 'central' | 'individual';
export type Riser = { id: string; name: string; pair: string | null; point: Point; system: RiserSystem; zone: RiserZone; color: string; shape: TagShape; confirmed: boolean };
export type Fixture = { id: string; tag: string; type: string; point: Point; sourceObjectId: string | null };
export type FixtureCircle = { id: string; riserId: string; center: Point; radius: number; fixtures: Fixture[] };
export type Feed = { floorId: string; riserId: string; pipeId: string };
export type Layout = { floorId: string; follows: string | null; carryFixtures?: boolean; risers: Riser[]; circles: FixtureCircle[] };
export type FixtureUnit = { type: string; cold: number; hot: number };
export type RiserDraft = { layouts: Layout[]; feeds: Feed[]; units: FixtureUnit[] };
export const emptyRiserDraft: RiserDraft = { layouts: [], feeds: [], units: [] };
export type GridFloor = { id: string; name: string; aligned: boolean; gridKey: string | null; layoutKey: string | null };
export type RiserPatch = Partial<Pick<Riser,'name'|'system'|'zone'|'color'|'shape'|'confirmed'>>;
export type RiserOperation =
  | { type: 'place'; floorId: string; point: Point; ids: string[]; pair: string | null; system: RiserSystem; zone: RiserZone }
  | { type: 'edit'; floorId: string; ids: string[]; patch: RiserPatch }
  | { type: 'delete'; floorId: string; ids: string[] }
  | { type: 'circle'; floorId: string; circle: FixtureCircle }
  | { type: 'removeCircle'; floorId: string; id: string }
  | { type: 'follow'; floorId: string; targets: string[]; carryFixtures: boolean }
  | { type: 'activate'; floorId: string }
  | { type: 'reset'; floorId: string }
  | { type: 'feed'; floorId: string; riserId: string; pipeId: string | null }
  | { type: 'units'; units: FixtureUnit[] };

export function effectiveLayout(draft: RiserDraft, floorId: string): Layout {
  const seen = new Set<string>();
  let id = floorId;
  let carryFixtures=true;
  while (true) {
    if (seen.has(id)) throw new RangeError('A floor cannot follow itself or a cycle.');
    seen.add(id);
    const row = draft.layouts.find(floor => floor.floorId === id);
    if (!row) return {floorId:id,follows:null,risers:[],circles:[]};
    if (!row.follows) return carryFixtures?row:{...row,circles:[]};
    carryFixtures=carryFixtures && row.carryFixtures!==false;
    id = row.follows;
  }
}
export function riserLoad(draft: RiserDraft, layout: Layout, riserId: string) {
  const riser = layout.risers.find(row => row.id === riserId);
  const fixtures = new Map<string,Fixture>();
  for (const circle of layout.circles.filter(c => c.riserId === riserId)) for (const fixture of circle.fixtures) fixtures.set(fixture.tag.trim().toLowerCase(),fixture);
  let cold=0, hot=0; const missing=new Set<string>();
  for (const fixture of fixtures.values()) {
    const unit=draft.units.find(row=>row.type.toLowerCase()===fixture.type.toLowerCase());
    if (!unit) missing.add(fixture.type); else {cold+=unit.cold;hot+=unit.hot;}
  }
  return {count:fixtures.size,cold,hot,missing:[...missing],applicable:riser?.system==='Cold'?cold:riser?.system==='Hot'?hot:null,fixtures:[...fixtures.values()]};
}
function fail(message:string):never {throw new RangeError(message);}
function nextName(layout:Layout,system:RiserSystem) {
  const prefix=system==='Cold'?'C':system==='Hot'?'H':'HWR';
  let n=1;while(layout.risers.some(r=>r.name.toLowerCase()===(prefix+n).toLowerCase()))n++;
  return prefix+n;
}
export function applyRiserOperation(previous:RiserDraft, operation:RiserOperation, floors:readonly GridFloor[], heating:HeatingMode|null):RiserDraft {
  const draft=structuredClone(previous);
  if(operation.type==='units') {
    const types=operation.units.map(row=>row.type.trim().toLowerCase());
    if(new Set(types).size!==types.length || operation.units.some(row=>!row.type.trim()||!Number.isFinite(row.cold)||!Number.isFinite(row.hot)||row.cold<0||row.hot<0)) fail('Enter unique fixture types and nonnegative WSFU.');
    draft.units=operation.units.map(row=>({...row,type:row.type.trim()}));return draft;
  }
  const floor=floors.find(row=>row.id===operation.floorId);
  if(!floor?.aligned || !floor.gridKey) fail('Confirm this floor on the common building grid first.');
  let layout=draft.layouts.find(row=>row.floorId===floor.id);
  if(!layout){layout={floorId:floor.id,follows:null,risers:[],circles:[]};draft.layouts.push(layout);}
  if(operation.type==='reset') {
    if(draft.layouts.some(row=>row.floorId!==floor.id&&effectiveLayout(draft,row.floorId).floorId===floor.id))fail('Make following floors active before clearing the source.');
    draft.layouts=draft.layouts.filter(row=>row.floorId!==floor.id);draft.feeds=draft.feeds.filter(f=>f.floorId!==floor.id);return draft;
  }
  if(operation.type==='activate') {
    if(layout.follows){const source=effectiveLayout(draft,floor.id);layout.risers=structuredClone(source.risers);layout.circles=structuredClone(source.circles);layout.follows=null;delete layout.carryFixtures;}
    return draft;
  }
  if(operation.type==='follow') {
    if(layout.follows) fail('Make this floor active before copying it.');
    if(!layout.risers.length)fail('Place at least one riser first.');
    for(const id of new Set(operation.targets)) {
      const target=floors.find(row=>row.id===id);
      if(!target?.aligned||target.gridKey!==floor.gridKey||id===floor.id)fail('Copy only to different floors on the same confirmed grid.');
      const existing=draft.layouts.find(row=>row.floorId===id);
      if(existing?.follows===floor.id){existing.carryFixtures=operation.carryFixtures;continue;}
      if(existing && (existing.follows||existing.risers.length||existing.circles.length))fail('A target already has active risers or follows another floor. Make changes there separately.');
      // Geometry remains on the source; fixture inheritance is explicit.
      const next:Layout={floorId:id,follows:floor.id,carryFixtures:operation.carryFixtures,risers:[],circles:[]};
      if(existing)Object.assign(existing,next);else draft.layouts.push(next);
    }
    return draft;
  }
  if(operation.type==='feed') {
    if(!effectiveLayout(draft,floor.id).risers.some(r=>r.id===operation.riserId))fail('Riser not found.');
    draft.feeds=draft.feeds.filter(f=>f.floorId!==floor.id||f.riserId!==operation.riserId);
    if(operation.pipeId)draft.feeds.push({floorId:floor.id,riserId:operation.riserId,pipeId:operation.pipeId});
    return draft;
  }
  if(layout.follows)fail('Make active on this floor before editing inherited geometry.');
  switch(operation.type){
    case 'place': {
      if(!heating)fail('Select central or individual heating first.');
      const systems:RiserSystem[]=heating==='central'?['Cold','Hot']:[operation.system];
      if(operation.ids.length!==systems.length||new Set(operation.ids).size!==systems.length||operation.ids.some(id=>layout.risers.some(r=>r.id===id))||Boolean(operation.pair)!==(heating==='central'))fail('Invalid riser placement.');
      systems.forEach((system,index)=>{layout.risers.push({id:operation.ids[index]!,name:nextName(layout,system),pair:operation.pair,point:worldPoint(operation.point),system,zone:operation.zone,color:system==='Cold'?'#17628b':system==='Hot'?'#b42318':'#8237a5',shape:'circle',confirmed:false});});
      break;
    }
    case 'edit': {
      const ids=new Set(operation.ids);if(!ids.size||[...ids].some(id=>!layout.risers.some(r=>r.id===id)))fail('Select existing risers.');
      if(operation.patch.name&&ids.size!==1)fail('Rename one riser at a time.');
      const changedPairs=new Set(layout.risers.filter(r=>ids.has(r.id)&&r.pair&&operation.patch.system&&operation.patch.system!==r.system).map(r=>r.pair));
      layout.risers=layout.risers.map(r=>{const next=ids.has(r.id)?{...r,...operation.patch}:r;return changedPairs.has(next.pair)?{...next,pair:null}:next;});
      if(new Set(layout.risers.map(r=>r.name.toLowerCase())).size!==layout.risers.length)fail('Riser names must be unique on the floor.');
      break;
    }
    case 'delete': {
      const ids=new Set(operation.ids);if(!ids.size||[...ids].some(id=>!layout.risers.some(r=>r.id===id)))fail('Select existing risers.');
      const pairs=new Set(layout.risers.filter(r=>ids.has(r.id)&&r.pair).map(r=>r.pair));
      layout.risers=layout.risers.filter(r=>!ids.has(r.id)).map(r=>pairs.has(r.pair)?{...r,pair:null}:r);
      layout.circles=layout.circles.filter(c=>!ids.has(c.riserId));
      const affected=new Set(draft.layouts.filter(row=>effectiveLayout(draft,row.floorId).floorId===floor.id).map(row=>row.floorId));
      draft.feeds=draft.feeds.filter(f=>!affected.has(f.floorId)||!ids.has(f.riserId));break;
    }
    case 'circle': {
      const c=operation.circle;if(!layout.risers.some(r=>r.id===c.riserId)||c.radius<=0)fail('Choose a riser and positive circle radius.');
      if(c.fixtures.some(f=>Math.hypot(f.point.x-c.center.x,f.point.y-c.center.y)>c.radius+0.02))fail('Each marked fixture must be inside the circle.');
      const ids=new Set(c.fixtures.map(f=>f.tag.trim().toLowerCase()));if(ids.size!==c.fixtures.length)fail('A fixture appears more than once.');
      // One fixture per same system, but the cold and hot members of a pair may serve the same fixture.
      const system=layout.risers.find(r=>r.id===c.riserId)?.system;
      if(layout.circles.some(other=>other.id!==c.id&&other.riserId!==c.riserId&&layout.risers.find(r=>r.id===other.riserId)?.system===system&&other.fixtures.some(f=>ids.has(f.sourceObjectId??f.tag.toLowerCase()))))fail('A fixture is already assigned to another riser of this system.');
      layout.circles=layout.circles.filter(row=>row.id!==c.id);layout.circles.push({...c,center:worldPoint(c.center),fixtures:c.fixtures.map(f=>({...f,point:worldPoint(f.point)}))});break;
    }
    case 'removeCircle':layout.circles=layout.circles.filter(c=>c.id!==operation.id);break;
  }
  return draft;
}
