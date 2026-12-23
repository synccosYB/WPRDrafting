import {checkedRectangle,disciplines} from './architecture.ts';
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
  supply:'Available pressure at demand · bar',
  ductSpeed:'Design duct velocity limit · m/s',
  circuits:'Usable circuits reserved for this room',
  sanitarySlope:'Sanitary grade · %',stormSlope:'Storm grade · %',
  returnAir:'Room return · L/s',exhaustAir:'Room exhaust · L/s',
  dropRate:'Cable drop including phase and power factor · mV/A/m',dropLimit:'Voltage drop limit · %',
  fireSpeed:'Fire pipe velocity limit · m/s',
  spacing:'Maximum sprinkler spacing · mm',wallDistance:'Maximum head to wall · mm'
};
export type Field=keyof typeof inputs;
export type Basis={reference:string;values:Partial<Record<Field,number>>};
export type Study={version:number;basis:Basis;viewport:string;handle:string};
const core:Field[][]=[
  ['baths','kitchens','other','row','flow','velocity','bore'],
  ['heat','cool','delta','capacity','outside'],
  ['watts','factor','pf','volts','phases','rating'],
  ['coverage','density','remote','coefficient','loss','lift','supply']
];
const decisions:Field[][]=[[],['ductSpeed'],['circuits'],['spacing','wallDistance']];
export const routeFields:Field[][]=[['sanitarySlope','stormSlope'],['returnAir','exhaustAir'],['dropRate','dropLimit'],['fireSpeed']];
export const fields=core.map((keys,i)=>[...keys,...decisions[i]!,...routeFields[i]!]);
export const operatingFlowLabel="Operating flow · L/min";
export function boreMm(lps:number,speed:number){
  return 1000*Math.sqrt(4*lps/1000/(Math.PI*speed));
}
export function acceptable(k:Field,n:number){
  if(!Object.hasOwn(inputs,k)||!Number.isFinite(n)||n>1e9||n<0)return false;
  if(k==='dropLimit'||k==='sanitarySlope'||k==='stormSlope')return n>0&&n<100;
  if(k==='circuits')return Number.isSafeInteger(n)&&n>0;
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


  // Compare the extreme points, even when the first vertex is near the center.
  const bounds=ring.reduce((b,p)=>[Math.min(b[0]!,p.x),Math.min(b[1]!,p.y),Math.max(b[2]!,p.x),Math.max(b[3]!,p.y)],[Infinity,Infinity,-Infinity,-Infinity]);
  const span=Math.hypot(bounds[2]!-bounds[0]!,bounds[3]!-bounds[1]!);
  const drift=scale&&level.floorTransform?Math.abs(scale-level.floorTransform.scale)*span:Infinity;
  const polygonArea=(ring:Room['outline'])=>Math.abs(ring.reduce((sum,p,i)=>{
    const q=ring[(i+1)%ring.length]!;
    return sum+p.x*q.y-q.x*p.y;
  },0));
  const holes=room.region?.rings.slice(1)??[];
  const net=polygonArea(ring)-holes.reduce((sum,r)=>sum+polygonArea(r),0);
  const measured=scale?net*scale**2/2e6:0;
  const perimeter=ring.reduce((n,p,i)=>{
    const q=ring[(i+1)%ring.length]!;
    return n+Math.hypot(p.x-q.x,p.y-q.y);
  },0)*(scale??0);
  const area=room.region&&measured>0&&Math.abs(measured-room.region.area)*1e6<=perimeter*gridToleranceMm&&
    level.checksOk&&level.floorTransform&&drift<=gridToleranceMm&&room.flags.length===0&&
    room.region&&Number.isFinite(room.region.area)&&room.region.area>0?room.region.area:null;
  const geometry:string[]=[];
  if(!level.checksOk)geometry.push('Require three distinct readable CAD dimensions and every check within '+gridToleranceMm+' mm');
  if(!level.floorTransform)geometry.push('Confirm a unique floor grid');
  else if(!Number.isFinite(drift)||drift>gridToleranceMm)geometry.push('Scale drift exceeds '+gridToleranceMm+' mm');
  if(!level.source.geometry?.title&&level.source.geometry?.viewport)geometry.push('Confirm the viewport floor');
  if(!room.handles[0]||level.spaces.filter(s=>s.handles[0]===room.handles[0]).length!==1)geometry.push('Resolve ambiguous CAD reference');
  if(room.kind)geometry.push('Vertical opening requires coordination');
  geometry.push(...room.flags);
  if(!area)geometry.push('Verified individual area unavailable');
  const reviews=disciplines.map((discipline,i)=>{
    const missing=core[i]!.filter(k=>!acceptable(k,v[k]??NaN)).map(k=>inputs[k]);
    if(!basis.reference.trim())missing.unshift('Design basis or reference');
    const reasons:string[]=[];
    const output:Record<string,number>={};
    const requirement=room.requirements[i]!;
    if(requirement.candidates.length)reasons.push('Confirm candidate symbols for this room');
    const points:{x:number;y:number}[]=[];
    if(!missing.length){
      // All branch-specific values have passed the same validation used on save.
      const x=v as Record<Field,number>;
      if(i===0){
        const fu=x.baths*domesticRules.bathroom.fixtureUnits+x.kitchens*domesticRules.kitchen.fixtureUnits+x.other;
        output['Combined FU']=fu;
        if(fu<=0)reasons.push('Confirm fixture demand before sizing');
        if(Math.abs(fu-x.row)>1e-9)reasons.push('Provide an exact matching WPR demand row');
        else{
          output['Demand · L/s']=x.flow;
          output['Minimum bore by velocity · mm']=boreMm(x.flow,x.velocity);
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
        const supply=Math.max(air,x.outside);
        output['Minimum supply with outdoor air floor · L/s']=supply;
        if(acceptable('ductSpeed',x.ductSpeed))
          output['Minimum round duct inside diameter · mm']=Math.ceil(boreMm(supply,x.ductSpeed));
      }
      if(i===2){
        const load=x.watts*x.factor;
        const current=load/(x.volts*x.pf*Math.sqrt(x.phases));
        output['Demand · W']=load;
        output['Apparent demand · VA']=load/x.pf;
        output['Balanced current · A']=current;
        const count=Math.ceil(current/x.rating);
        output['Minimum circuits by usable capacity']=count;
        if(acceptable('circuits',x.circuits)){
          output['Reserved circuits remaining']=x.circuits-count;
          if(count>x.circuits)reasons.push('Insufficient reserved circuits');
        }
      }
      if(i===3){
        const flow=x.density*x.coverage;
        const pressure=(flow/x.coefficient)**2;
        if(area)output['Minimum heads by area only']=Math.ceil(area/x.coverage);
        output['Flow per head at area limit · L/min']=flow;
        output[operatingFlowLabel]=flow*x.remote;
        output['Required head pressure · bar']=pressure;
        output['Supply margin · bar']=x.supply-pressure-x.loss-x.lift;
        if(area&&scale&&acceptable('spacing',x.spacing)&&acceptable('wallDistance',x.wallDistance)){
          const limit=Math.min(x.spacing,2*x.wallDistance,1000*Math.sqrt(x.coverage));
          const [a,b,c,d]=ring;
          const length=(u:typeof ring[number],w:typeof ring[number])=>Math.hypot(u.x-w.x,u.y-w.y)*scale;
          const width=a&&b?length(a,b):0,depth=a&&d?length(a,d):0;
          if(holes.length||!a||!b||!c||!d||!checkedRectangle({points:ring,width,depth,gap:0,edgeGaps:[0,0,0,0],walls:[]},p=>level.mm(p)))
            reasons.push('Review nonrectangular sprinkler coverage');
          else {
            const nx=Math.ceil(Math.max(width,length(c,d))/limit),ny=Math.ceil(Math.max(depth,length(b,c))/limit);
            if(nx*ny>2000)reasons.push('Review sprinkler layout density');
            else {
              output['Proposed head count']=nx*ny;
              output['Grid columns']=nx;
              output['Grid rows']=ny;
              for(let j=0;j<ny;j++)for(let k=0;k<nx;k++){
                const u=(k+.5)/nx,v=(j+.5)/ny;
                points.push({x:a.x+(b.x-a.x)*u+(d.x-a.x)*v,y:a.y+(b.y-a.y)*u+(d.y-a.y)*v});
              }
            }
          }
        }
        if(x.supply<pressure+x.loss+x.lift)reasons.push('Insufficient pressure for entered demand');
      }
      if(Object.values(output).some(n=>!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)){
        for(const key of Object.keys(output))delete output[key];
        reasons.push('Result outside numerical range');
      }
    }
    for(const k of decisions[i]!)if(!acceptable(k,v[k]??NaN))missing.push(inputs[k]);
    reasons.unshift(...geometry);
    const hold=!!(missing.length||reasons.length||!Object.keys(output).length);
    return {discipline,missing,reasons,output,hold,geometryHeld:geometry.length>0,points:hold?[]:points,marks:requirement.marks};

  });
  return {area,reviews,hold:reviews.some(r=>r.hold),geometry};
}

// Only persisted, source-scoped studies may supply a downstream sizing proposal.
// Recompute against the current geometry on each read. Never store a second verdict.
export function roomDecision(level:Level,room:Room,study?:Study){
  const handle=room.handles[0];
  const viewport=level.source.geometry?.viewport;
  const valid=study&&study.version>0&&viewport&&study.viewport===viewport&&handle&&study.handle===handle;
  const result=engineering(level,room,valid?study.basis:{reference:'',values:{}});
  return result.reviews.map(r=>({...r,proposal:!valid||r.hold?null:{
    source:level.source.sheet.sha,viewport,handle,revision:study.version,reference:study.basis.reference,
    discipline:r.discipline,values:r.output,points:r.points,marks:r.marks
  }}));
}
