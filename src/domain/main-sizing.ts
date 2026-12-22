import type {demandReview} from './demand.ts';
import type {domesticPlan} from './domestic.ts';
import type {proposeRoutes} from './trade-routing.ts';
import type {Geometry,XY} from './trade-drawing.ts';

export type SizingInput={sheet:string;groups:Record<string,string>};
type Row={fu:number;flow:number;nominal:number;bore:number};
export function parseSheet(source:string){
  const rows=new Map<number,Row>();
  for(const [i,line] of source.split(/\r?\n/).entries()){
    if(!line.trim())continue;
    const cells=line.trim().split(/[,\t]/).map(v=>v.trim());
    const [fu,flow,nominal,bore]=cells.map(Number) as [number,number,number,number];
    if(cells.length!==4||cells.some(v=>!/^\d*\.?\d+$/.test(v)||Number(v)<=0||Number(v)>1e6)||rows.has(fu)||bore>nominal+0.125)
      return {rows:new Map<number,Row>(),error:'Check row '+(i+1)+'. Use four positive decimal values and one row per FU total.'};
    rows.set(fu,{fu,flow,nominal,bore});
  }
  return {rows,error:null};
}
// Domestic Water 4a–c and 7e–f. Never interpolate the manual's worked example.
export function lookup(rows:Map<number,Row>,fu:number){
  const row=rows.get(fu);
  if(!row)return {size:null,speed:null,reason:'No exact sizing row'};
  const speed=row.flow*231/60/(Math.PI*row.bore**2/4)/12;
  if(!Number.isFinite(speed)||speed<5||speed>10)return {size:null,speed,reason:'Velocity outside 5–10 ft/s'};
  return {size:row.nominal,speed,reason:'Trial only'};
}
const key=(p:XY)=>p.x+','+p.y;
export function sizeMains(d:ReturnType<typeof demandReview>,plan:ReturnType<typeof domesticPlan>,
  route:ReturnType<typeof proposeRoutes>,marks:Geometry['marks'],input:SizingInput){
  const {rows,error}=parseSheet(input.sheet);
  const directed=d.unknown===0&&d.arrows.length>0&&d.arrows.every(a=>a.basis==='service');
  const parent=new Map(d.arrows.map(a=>[key(a.to),a]));
  const points=new Map<string,XY>();
  for(const b of route.branches){
    points.set(b.from,b.points[0]!);points.set(b.to,b.points.at(-1)!);
  }
  const toilets=new Map(marks.filter(m=>m.trade==='P'&&m.mode==='block'&&m.code==='WC'&&points.has(m.handle)).map(m=>[m.handle,points.get(m.handle)!]));
  const extra=new Map<string,number>(),used=new Set<string>();
  let bath=0;
  for(const group of plan.bathrooms){
    const id=input.groups[group.handle];
    if(!id||!toilets.has(id)||used.has(id))continue;
    const start=toilets.get(id)!;
    if(!directed||!parent.has(key(start)))continue;
    used.add(id);
    const units=Math.round(group.fixtureUnits*10);
    bath+=units;
    let edge=parent.get(key(start));
    while(edge){
      extra.set(edge.id,(extra.get(edge.id)??0)+units);
      edge=parent.get(key(edge.from));
    }
  }
  const connected=(Math.round(d.traced*10)+bath)/10;
  const complete=directed&&used.size===plan.bathrooms.length&&d.kitchen===d.traced;
  const branch=new Set(plan.kitchens.flatMap(k=>k.spans));
  const evaluate=(fu:number)=>!directed?'Select supply':!complete?'Incomplete allocation':!fu?'Demand unknown':error?'Invalid sizing sheet':null;
  function calculate(fu:number){
    const hold=evaluate(fu);
    const result=hold?{size:null,speed:null,reason:hold}:lookup(rows,fu);
    const row=rows.get(fu);
    const text=fu+' FU / '+(result.speed!==null&&row?row.flow+' GPM / '+result.speed.toFixed(3)+' FT/S / ':'')+
      (result.size===null?'SIZE TBD':result.size+' IN')+' / '+result.reason+' / HOLD';
    return {...result,text,fu};
  }
  const spans=d.arrows.filter(a=>directed&&!branch.has(a.id)).map(a=>({
    id:a.id,...calculate((Math.round(a.combined*10)+(extra.get(a.id)??0))/10)
  }));
  const feed=calculate(connected);
  return {feed,spans,assigned:used.size,toilets:[...toilets.keys()],directed,error,count:rows.size,approved:false as const};
}
