import {disciplines} from './architecture.ts';
import {domesticRules} from './domestic.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import type {assemble} from './dwg-building.ts';

type Level=ReturnType<typeof assemble>['levels'][number];
type Room=Level['spaces'][number];
export const inputs={
  baths:'Bathroom groups',kitchens:'Kitchen groups',other:'Other combined FU',row:'WPR table row · combined FU',
  flow:'Flow at that row · L/s',velocity:'Velocity limit · m/s',bore:'Proposed inside diameter · mm',
  heat:'Heating intensity · W/m²',cool:'Sensible cooling intensity · W/m²',delta:'Supply temperature difference · K',
  capacity:'Volumetric heat capacity · J/(m³·K)',outside:'Outdoor air requirement · L/s',
  watts:'Connected load · W',factor:'Demand factor (0–1]',pf:'Power factor (0–1]',volts:'Supply voltage · V',
  phases:'Phases (1 or 3)',rating:'Usable current per circuit · A',
  coverage:'Area limit per head · m²',density:'Design density · L/min/m²',remote:'Operating heads',
  coefficient:'Head K · L/min/√bar',loss:'Friction loss · bar',lift:'Elevation pressure allowance · bar',
  supply:'Available pressure at demand · bar'
};
export type Field=keyof typeof inputs;
export type Basis={reference:string;values:Partial<Record<Field,number>>};
export type Study={version:number;basis:Basis;viewport:string;handle:string};
export const fields:Field[][]=[
  ['baths','kitchens','other','row','flow','velocity','bore'],
  ['heat','cool','delta','capacity','outside'],
  ['watts','factor','pf','volts','phases','rating'],
  ['coverage','density','remote','coefficient','loss','lift','supply']
];
export function acceptable(k:Field,n:number){
  if(!Object.hasOwn(inputs,k)||!Number.isFinite(n)||n>1e9||n<0)return false;
  if(k==='phases')return n===1||n===3;
  if(k==='factor'||k==='pf')return n>0&&n<=1;
  if(k==='baths'||k==='kitchens'||k==='remote')return Number.isSafeInteger(n)&&(k!=='remote'||n>0);
  return n>0||['other','outside','loss','lift'].includes(k);
}

export function engineering(level:Level,room:Room,basis:Basis){
  const v=basis.values;
  // Never infer an individual area from a shared footprint, unverified
  // dimension, unregistered grid or geometry that fails the physical scale.
  const ring=room.outline;
  const scale=level.source.geometry?.mmPerPoint;
  const extent=ring.reduce((n,p)=>Math.max(n,Math.hypot(p.x-ring[0]!.x,p.y-ring[0]!.y)),0);
  const difference=scale&&level.grid?Math.abs(scale-level.grid.transform.scale)*extent:Infinity;
  const polygonArea=ring.reduce((sum,p,i)=>{
    const q=ring[(i+1)%ring.length]!;
    return sum+p.x*q.y-q.x*p.y;
  },0);
  const measured=scale?Math.abs(polygonArea)*scale**2/2e6:0;
  const perimeter=ring.reduce((n,p,i)=>{
    const q=ring[(i+1)%ring.length]!;
    return n+Math.hypot(p.x-q.x,p.y-q.y);
  },0)*(scale??0);
  const area=room.region&&measured>0&&Math.abs(measured-room.region.area)*1e6<=perimeter*gridToleranceMm&&
    level.checksOk&&level.grid&&difference<=gridToleranceMm&&room.flags.length===0&&
    room.region&&Number.isFinite(room.region.area)&&room.region.area>0?room.region.area:null;
  const reviews=disciplines.map((discipline,i)=>{
    const missing=fields[i]!.filter(k=>!acceptable(k,v[k]??NaN)).map(k=>inputs[k]);
    if(!basis.reference.trim())missing.unshift('Design basis or reference');
    const reasons:string[]=[];
    const output:Record<string,number>={};
    if((i===1||i===3)&&!area)reasons.push('Verified individual area unavailable');
    if(!missing.length){
      // All branch-specific values have passed the same validation used on save.
      const x=v as Record<Field,number>;
      if(i===0){
        const fu=x.baths*domesticRules.bathroom.fixtureUnits+x.kitchens*domesticRules.kitchen.fixtureUnits+x.other;
        output['Combined FU']=fu;
        if(Math.abs(fu-x.row)>1e-9)reasons.push('Provide an exact matching WPR demand row');
        else{
          output['Demand · L/s']=x.flow;
          output['Minimum bore by velocity · mm']=1000*Math.sqrt(4*x.flow/1000/(Math.PI*x.velocity));
          const speed=4*x.flow*1000/(Math.PI*x.bore**2);
          output['Pipe velocity · m/s']=speed;
          if(speed>x.velocity)reasons.push('Proposed bore exceeds the velocity limit');
        }
      }
      if(i===1&&area){
        output['Heating · W']=area*x.heat;
        output['Sensible cooling · W']=area*x.cool;
        const air=1000*area*x.cool/(x.capacity*x.delta);
        output['Sensible supply · L/s']=air;
        output['Minimum supply with outdoor air floor · L/s']=Math.max(air,x.outside);
      }
      if(i===2){
        const load=x.watts*x.factor;
        const current=load/(x.volts*x.pf*Math.sqrt(x.phases));
        output['Demand · W']=load;
        output['Apparent demand · VA']=load/x.pf;
        output['Balanced current · A']=current;
        output['Minimum circuits by usable capacity']=Math.ceil(current/x.rating);
      }
      if(i===3){
        const flow=x.density*x.coverage;
        const pressure=(flow/x.coefficient)**2;
        if(area)output['Minimum heads by area only']=Math.ceil(area/x.coverage);
        output['Flow per head at area limit · L/min']=flow;
        output['Operating flow · L/min']=flow*x.remote;
        output['Required head pressure · bar']=pressure;
        output['Supply margin · bar']=x.supply-pressure-x.loss-x.lift;
        if(x.supply<pressure+x.loss+x.lift)reasons.push('Insufficient pressure for entered demand');
      }
      if(Object.values(output).some(n=>!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)){
        for(const key of Object.keys(output))delete output[key];
        reasons.push('Result outside numerical range');
      }
    }
    return {discipline,missing,reasons,output};
  });
  return {area,reviews,hold:true as const};
}
