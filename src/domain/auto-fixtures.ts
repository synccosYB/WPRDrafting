import type { DraftingPin, FixtureSuggestion, FixtureType, Detection } from './ai-drafting.ts';
import { sheetToWorld, sheetToWorldRaw, worldToSheet } from './calibration.ts';
import type { Point } from './calibration.ts';
import type { DrawingObject } from './revisions.ts';
import { acceptanceToleranceMm } from './plan-acceptance.ts';

export const maxAutoFixtures = 500;
type Hit = { layout:string; handle:string; kind:string; point:Point; check:Point|null; method:string; reason:string };
const types = new Map<string, FixtureType>([['WC','Toilet'],['Lav','Sink'],['Sink','Sink'],['Tub','Bathtub'],
  ['Shower','Shower'],['DW','Dishwasher'],['Washer','Washing machine']]);
const distance = (a:Point,b:Point) => Math.hypot(a.x-b.x,a.y-b.y);
export function withinFixtureTolerance(a:Point,b:Point) {
  return distance(a,b) <= acceptanceToleranceMm;
}
export function fixturePosition(pin:Pick<DraftingPin,"widthPoints"|"heightPoints"|"calibration">,f:FixtureSuggestion) {
  return sheetToWorld({x:f.point.x*pin.widthPoints,y:f.point.y*pin.heightPoints},pin.calibration);
}
export function overlapsFixture(objects:readonly DrawingObject[],point:Point,except?:string) {
  return objects.some(o=>o.id!==except && o.kind==='fixture' && o.points[0] && withinFixtureTolerance(point,o.points[0]));
}
export function verifyAutoEdits(objects:readonly DrawingObject[],seed:readonly DrawingObject[]) {
  for (const item of seed) {
    const placed=objects.find(o=>o.id===item.id);
    if (!placed || placed.kind!=='fixture' || !placed.points[0] || !item.points[0] ||
        (placed.points[0].x!==item.points[0].x || placed.points[0].y!==item.points[0].y) || overlapsFixture(objects,placed.points[0],item.id))
      throw new RangeError('A detected fixture overlaps another fixture or moved from its verified location. Review before saving.');
  }
}

// One CAD insert can contain several different bathroom fixtures. Repeated
// curves of the same kind in that insert are evidence for one symbol.
export function insideFloor(pin:DraftingPin,p:Point){
  const a=pin.area;
  if(!a)return !pin.sharedSheet;
  return p.x>=a.left && p.x<=a.right && p.y>=a.top && p.y<=a.bottom;
}

export function scanFloor(pin:DraftingPin,hits:readonly Hit[],saved:readonly DrawingObject[]) {
  if(pin.sharedSheet&&!pin.area)throw new RangeError("Select this floor on the shared sheet.");
  const fixtures:FixtureSuggestion[]=[];
  const points:Point[]=[];
  const known=saved.filter(o=>o.kind==='fixture').flatMap(o=>o.points.slice(0,1));
  const groups=new Map<string, Hit[]>();
  let skipped=0, overflow=false;
  const {widthPoints:w,heightPoints:h,calibration:cal}=pin;
  for(const hit of hits) {
    if(!insideFloor(pin,{x:hit.point.x/w,y:hit.point.y/h}))continue;
    if(!pin.cad || hit.layout!==pin.cad.layout || !types.has(hit.kind)) continue;
    const key=hit.handle+'/'+hit.kind;
    const group=groups.get(key)??[];
    group.push(hit);
    groups.set(key,group);
  }
  for(const group of groups.values()) {
    const hit=group[0]!;
    const point={x:hit.point.x/w,y:hit.point.y/h};
    if(point.x<0||point.x>1||point.y<0||point.y>1) continue;
    const model=sheetToWorld(hit.point,cal);
    const checks=group.map(g=>g.check && sheetToWorldRaw(g.check,cal));
    const verified=Math.hypot(model.x,model.y)<=200000 && checks.every((c,i)=>c && withinFixtureTolerance(model,c) &&
      withinFixtureTolerance(model,sheetToWorldRaw(group[i]!.point,cal)) &&
      !/dryer|box location unverified|lettering only/i.test(group[i]!.method));
    const width=Math.min(.1,900/cal.scale/w),height=Math.min(.1,900/cal.scale/h);
    const box={x:Math.max(0,Math.min(point.x-width/2,1-width)),y:Math.max(0,Math.min(point.y-height/2,1-height)),width,height};
    const f:FixtureSuggestion={type:types.get(hit.kind)!,point,box,room:null,confidence:verified?'high':'low',
      evidence:hit.kind+' · '+hit.handle+' · '+hit.reason+' '+hit.method,uncertainty:null,
      origin:'DWG', verified};
    add(f);
  }
  function add(f:FixtureSuggestion) {
    if(!insideFloor(pin,f.point))return;
    const p=fixturePosition(pin,f);
    const match=(other:Point)=>{
      if(withinFixtureTolerance(p,other))return true;
      if(f.origin!=='AI')return false;
      const b=f.box;
      const sheet=worldToSheet(other,cal);
      return sheet.x>=b.x*w && sheet.y>=b.y*h && sheet.x<=(b.x+b.width)*w && sheet.y<=(b.y+b.height)*h;
    };
    if(known.some(match)||points.some(match)){skipped++;return;}
    if(fixtures.length>=maxAutoFixtures){overflow=true;return;}
    fixtures.push(f);
    points.push(p);
  }
  const covered=fixtures.map(({type,point})=>({type,point}));
  const existing=known.map(p=>worldToSheet(p,cal)).map(p=>({x:p.x/w,y:p.y/h})).filter(p=>insideFloor(pin,p)).slice(0,maxAutoFixtures);
  return { covered, existing, merge(ai:Detection, partial=false, geometry?:Detection):Detection {
    for(const [i,f] of ai.fixtures.entries()){
      const g=geometry?.fixtures[i];
      if(!insideFloor(pin,f.point))continue;
      const verified=!!g && insideFloor(pin,g.point) && !g.uncertainty && !f.uncertainty && g.type===f.type &&
        (f.type==='Toilet'||f.type==='Floor drain') && withinFixtureTolerance(fixturePosition(pin,f),fixturePosition(pin,g)) &&
        Math.hypot(fixturePosition(pin,g).x,fixturePosition(pin,g).y)<=200000;
      add({...f,origin:'AI',point:verified?g.point:f.point,verified});
    }
    return {...ai,fixtures,auto:{skipped,partial:partial||overflow,dwg:!!pin.cad}};
  }};
}
