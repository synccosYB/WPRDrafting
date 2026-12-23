import {disciplines,trades,uncertainDoor} from './architecture.ts';
import type {assemble} from './dwg-building.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {systems,atPoint,inletKey,type Answers,type proposeRoutes} from './trade-routing.ts';
import type {Geometry,XY} from './trade-drawing.ts';

type Model=ReturnType<typeof assemble>;
type Level=Model['levels'][number];
type Room=Level['spaces'][number];
type Trade=typeof trades[number];
type Mark=Geometry['marks'][number];

// Follow only unambiguous physical endpoints. A provisional symbol, conflict
// or missing source anywhere upstream leaves the entire downstream path held.
export function connectionEvidence(g:Geometry,trade:Trade,answers:Answers,route:ReturnType<typeof proposeRoutes>,service:string=trade){
  const system=systems[service]!;
  const blocks=g.marks.filter(m=>m.trade===trade&&m.mode==='block');
  const ids=new Map<string,Mark>();
  const ambiguous=new Set<string>();
  for(const m of g.marks.filter(m=>m.trade===trade)){
    if(ids.has(m.handle))ambiguous.add(m.handle);
    ids.set(m.handle,m);
  }
  const edges=new Map<string,Map<string,number>>();
  function matches(handle:string,p:XY|undefined){
    const mark=ids.get(handle);
    if(!p||!mark||mark.mode!=='block'||ambiguous.has(handle))return false;
    const input=answers[inletKey(service,handle)];
    const end=input?atPoint(input,g):mark.point;
    return Math.hypot(p.x-end.x,p.y-end.y)*g.mmPerPoint<=gridToleranceMm;
  }
  for(const b of route.branches){
    if(b.coordinationHold||b.crossings.length||b.nearWallMm!==undefined||b.interiorHold||b.wallEnds?.length||
      !matches(b.from,b.points[0])||!matches(b.to,b.points.at(-1)))continue;
    const children=edges.get(b.from)??new Map<string,number>();
    const mm=b.points.slice(1).reduce((sum,p,i)=>{
      const a=b.points[i]!;
      return sum+Math.hypot(p.x-a.x,p.y-a.y)*g.mmPerPoint;
    },0);
    if(!Number.isFinite(mm)||mm<=0)continue;
    children.set(b.to,mm);edges.set(b.from,children);
  }
  const roots=blocks.filter(m=>m.code===system.root&&!ambiguous.has(m.handle));
  const reached=new Map<string,number>(roots.map(m=>[m.handle,0]));
  for(const [key,length] of reached)for(const [child,mm] of edges.get(key)??[]){
    if(!reached.has(child))reached.set(child,length+mm);
  }
  return {source:system.supply,roots:roots.map(r=>r.handle),
    terminals:blocks.filter(m=>system.codes.includes(m.code)).map(m=>({
      handle:m.handle,linked:reached.has(m.handle),lengthMm:reached.get(m.handle)??null,code:m.code
    })),outside:route.skipped.filter(h=>ids.get(h)?.mode==='block')};
}

function areaName(room:Room){
  if(room.kind)return room.kind;
  if(room.unit)return room.unit.label;
  if(room.apartment)return 'Apartment '+room.apartment+' · tag only';
  if(/\b(CORRIDOR|LOBBY|STAIRS?|COMMON AREA|HALLWAY)\b/i.test(room.name))return 'Circulation';
  return 'Unit or common use unconfirmed';
}

// Review cues, never instructions to place an object or a code compliance claim.
function expected(room:Room,trade:Trade){
  const uses=room.requirements[0]?.basis??[];
  if(room.kind||uses.includes('Exterior space'))return [];
  switch(trade){
    case 'P':
      if(/\b(BATH(ROOM)?|POWDER ROOM|RESTROOM)\b/i.test(room.name))return ['WC','SK'];
      if(/\bKITCHEN(ETTE)?\b/i.test(room.name))return ['SK'];
      if(uses.includes('Laundry'))return ['WM'];
      return [];
    case 'M':
      if(uses.includes('Wet area')||uses.includes('Refuse'))return ['EX'];
      return uses.includes('Occupied area')?['SA']:[];
    case 'E':return ['LT'];
    case 'FP':return uses.includes('Roof')?[]:['SP'];
  }
}

export function buildingIntelligence(model:Model,level:Level){
  const byRoom=new Map<string,Level['assignments']>();
  for(const a of level.assignments){
    const list=byRoom.get(a.owner)??[];
    list.push(a);byRoom.set(a.owner,list);
  }
  const doors=new Map<string,boolean>();
  for(const room of level.spaces)for(const d of room.region?.doors??[]){
    if(d.handle)doors.set(d.handle,!!doors.get(d.handle)||uncertainDoor(d));
  }
  const rooms=level.spaces.map(room=>{
    const key=room.handles[0]!;
    const devices=byRoom.get(key)??[];
    const checks=trades.map((trade,i)=>{
      const assigned=devices.filter(d=>d.trade===trade&&!d.held);
      const pending=room.requirements[i]!;
      const gaps=expected(room,trade).filter(code=>!assigned.some(d=>d.code===code));
      return {trade,discipline:disciplines[i]!,assigned,gaps,candidates:pending.candidates,concepts:pending.concepts};
    });
    return {key,area:areaName(room),name:room.name,number:room.number,flags:room.flags,checks};
  });
  const links=model.comparisons.filter(c=>c.fromId===level.id||c.toId===level.id);
  const shafts=model.shafts.filter(s=>s.levelId===level.id);
  return {rooms,links,shafts,doors:doors.size,uncertainDoors:[...doors.values()].filter(Boolean).length,
    missing:rooms.reduce((n,r)=>n+r.checks.reduce((sum,c)=>sum+c.gaps.length,0),0)};
}
