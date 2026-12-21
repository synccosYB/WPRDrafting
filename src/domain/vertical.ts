import {domesticRules} from './domestic.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import type {copperReview} from './fabrication.ts';

export const envelopeFields={
  base:'Lower pipe centre above floor',limit:'Clear upper boundary above floor',
  od:'Maximum bare outside diameter',insulation:'Maximum radial insulation',
  gap:'Required clear gap',reach:'Offset fitting length per side'
};
export type Envelope=Partial<Record<keyof typeof envelopeFields | "slab",number>>;
type Review=ReturnType<typeof copperReview>;

// Coordinate local bridges. Spans linked through repeated crossings must
// receive consistent levels. Neither a crossing nor an offset creates a tee.
export function verticalPlan(review:Review,scale:number,input:Envelope={}){
  const {base,limit,od,insulation,gap,reach}=input;
  const valid=(v:number|undefined):v is number=>v!==undefined&&Number.isFinite(v)&&v>=0&&v<=1e6;
  const diameter=valid(od)&&od>0&&valid(insulation)?od+2*insulation:null;
  const tolerance=gridToleranceMm;
  // Allow both centrelines to deviate toward one another.
  const rise=diameter!==null&&valid(gap)?diameter+gap+2*tolerance:null;
  const slab=valid(input.slab)&&input.slab>domesticRules.slabOffsetMm[1]?input.slab:null;
  const lower=slab!==null&&rise!==null?slab-domesticRules.slabOffsetMm[0]-rise:valid(base)?base:null;
  const upper=lower!==null&&rise!==null?lower+rise:null;
  const headroom=upper!==null&&valid(limit)&&diameter!==null?limit-upper-diameter/2-tolerance:null;
  const required=diameter!==null&&valid(reach)&&reach>0&&valid(gap)?reach+diameter/2+gap+2*tolerance:null;
  const pipes=new Map(review.pipes.map(p=>[p.id,p]));
  const links=new Map<string,Set<string>>(),room=new Map<string,number>();
  const rows=review.topology.crossings;
  for(const c of rows){
    for(const id of [c.horizontal,c.vertical]){
      const p=pipes.get(id)!;
      const distance=Math.min(...[p.a,p.b].map(q=>Math.hypot(q.x-c.point.x,q.y-c.point.y)*scale));
      room.set(id,Math.min(room.get(id)??Infinity,distance));
      const adjacent=links.get(id)??new Set<string>();
      adjacent.add(id===c.horizontal?c.vertical:c.horizontal);
      links.set(id,adjacent);
    }
  }
  const raised=new Set<string>(),seen=new Set<string>();
  for(const c of rows){
    if(seen.has(c.horizontal))continue;
    const sides:[string[],string[]]=[[],[]];
    const queue:[string,0|1][]=[[c.horizontal,0]];
    for(const [id,side] of queue){
      if(seen.has(id))continue;
      seen.add(id);
      sides[side].push(id);
      for(const peer of links.get(id)!)queue.push([peer,side===0?1:0]);
    }
    // Prefer the option with the most space for the two transitions.
    const margin=(ids:string[])=>ids.reduce((m,id)=>Math.min(m,room.get(id)!),Infinity);
    for(const id of margin(sides[0])>=margin(sides[1])?sides[0]:sides[1])raised.add(id);
  }
  return rows.map((c,i)=>{
    const over=raised.has(c.horizontal)?c.horizontal:c.vertical;
    const under=over===c.horizontal?c.vertical:c.horizontal;
    const available=room.get(over)!;
    const holds:string[]=[];
    if(headroom===null||required===null)holds.push('Missing or invalid dimensions');
    if(headroom!==null&&headroom<0)holds.push('Insufficient overhead space');
    if(required!==null&&available<required)holds.push('Insufficient offset length');
    if(diameter!==null&&lower!==null&&lower<diameter/2+tolerance)holds.push('Below floor envelope');
    if(diameter!==null&&valid(gap)&&room.get(under)!<diameter/2+gap+2*tolerance)holds.push('Check nearby fitting');
    const mm=(n:number|null)=>n===null?'TBD':String(Number(n.toFixed(3)));
    const clear=rise!==null&&diameter!==null?rise-diameter:null;
    const label='PX-'+(i+1)+' / '+over+' OVER '+under+' / QA MM: CL '+mm(upper)+' OVER '+mm(lower)+
      ' / RISE '+mm(rise)+' / NOMINAL GAP '+mm(clear)+' / HEADROOM '+mm(headroom)+
      ' / OFFSET SPACE '+mm(available)+' NEED '+mm(required)+' / HOLD - '+(holds.join(', ')||'Verify field levels and fittings');
    return {...c,over,under,lower,upper,rise,clear,headroom,available,required,holds,label,approved:false as const};
  });
}
