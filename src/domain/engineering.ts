import {checkedRectangle,disciplines} from './architecture.ts';
import {domesticRules} from './domestic.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import type {assemble} from './dwg-building.ts';

type Level=ReturnType<typeof assemble>['levels'][number];
type Room=Level['spaces'][number];
export const inputs={
  baths:'Bathroom groups',kitchens:'Kitchen groups',other:'Other combined FU',row:'WPR table row · combined FU',
  flow:'Flow at that row · L/s',velocity:'Velocity limit · m/s',bore:'Proposed inside diameter · mm',
  outsideRate:'Outdoor air per area · L/s/m²',powerDensity:'Connected load density · W/m²',
  heat:'Heating intensity · W/m²',cool:'Sensible cooling intensity · W/m²',delta:'Supply temperature difference · K',
  capacity:'Volumetric heat capacity · J/(m³·K)',outside:'Outdoor air requirement · L/s',
  targetLux:'Target illuminance · lx',usefulLumens:'Maintained lumens reaching work plane per light',
  lightWatts:'Per light · W',outletWatts:'Per general receptacle · W',equipmentWatts:'Per dedicated connection · W',
  watts:'Total room connected load · W',factor:'Demand factor (0–1]',pf:'Power factor (0–1]',volts:'Supply voltage · V',
  phases:'Phases (1 or 3)',rating:'Usable current per circuit · A',
  coverage:'Area limit per head · m²',density:'Design density · L/min/m²',remote:'Operating heads',
  coefficient:'Head K · L/min/√bar',loss:'Friction loss · bar',lift:'Elevation pressure allowance · bar',
  supply:'Available pressure at demand · bar',
  heatingDelta:'Heating supply temperature difference · K',
  diffuserLimit:'Maximum per supply diffuser · L/s',
  frictionRate:'Straight duct friction · Pa/m',
  ductSpeed:'Design duct velocity limit · m/s',
  circuits:'Usable circuits reserved for this room',
  hotFlow:'Hot water design flow · L/s',returnFlow:'Recirculation flow · L/s',
  drainageUnits:'Room drainage fixture units',wasteBore:'Sanitary trial diameter · mm',
  wasteCapacity:'Sanitary capacity at selected grade · DFU',ventBore:'Vent trial diameter · mm',
  ventCapacity:'Vent capacity at developed length · DFU',ventLimit:'Vent length limit · m',
  sanitaryInvert:'Sanitary stack invert relative to floor · mm',
  stormInvert:'Storm leader invert relative to floor · mm',
  catchment:'Tributary roof area · m²',rain:'Design rainfall · mm/h',
  stormBore:'Storm trial diameter · mm',stormCapacity:'Storm capacity at selected grade · L/s',
  sanitarySlope:'Sanitary grade · %',stormSlope:'Storm grade · %',
  returnAir:'Room return · L/s',exhaustAir:'Room exhaust · L/s',
  dropRate:'Cable drop including phase and power factor · mV/A/m',dropLimit:'Voltage drop limit · %',
  hoseFlow:'Hose allowance · L/min',availableFlow:'Available flow at stated pressure · L/min',
  minSpacing:'Minimum head separation · mm',
  fireSpeed:'Fire pipe velocity limit · m/s',
  spacing:'Maximum sprinkler spacing · mm',wallDistance:'Maximum head to wall · mm'
};
export type Field=keyof typeof inputs;
export type Basis={reuse?:boolean;reference:string;values:Partial<Record<Field,number>>};
export type Study={version:number;basis:Basis;viewport:string;handle:string};
const core:Field[][]=[
  ['baths','kitchens','other','row','flow','velocity','bore'],
  ['heat','cool','delta','capacity','outside'],
  ['watts','factor','pf','volts','phases','rating'],
  ['coverage','density','remote','coefficient','loss','lift','supply']
];
const decisions:Field[][]=[[],['ductSpeed'],['circuits'],['spacing','wallDistance','minSpacing','fireSpeed','hoseFlow','availableFlow']];
export const plumbingFields:{name:string;keys:Field[]}[]=[
  {name:'Water supply',keys:[...core[0]!,'hotFlow','returnFlow']},
  {name:'Sanitary and vent',keys:['sanitarySlope','sanitaryInvert','drainageUnits','wasteBore','wasteCapacity','ventBore','ventCapacity','ventLimit']},
  {name:'Storm drainage',keys:['stormSlope','stormInvert','catchment','rain','stormBore','stormCapacity']}
];
export const routeFields:Field[][]=[plumbingFields.flatMap(g=>g.keys).filter(k=>!core[0]!.includes(k)),['returnAir','exhaustAir','heatingDelta','diffuserLimit','frictionRate'],['targetLux','usefulLumens','lightWatts','outletWatts','equipmentWatts','dropRate','dropLimit'],[]];
export const fields=core.map((keys,i):Field[]=>[...keys,...decisions[i]!,...routeFields[i]!]);
fields[1]!.push('outsideRate');
fields[2]!.push('powerDensity');
export const lightingCountLabel='Minimum lights by average illuminance';
export const electricLoads:Record<string,{field:Field;service:string}>={
  LT:{field:'lightWatts',service:'E'},RE:{field:'outletWatts',service:'E-POWER'},EQ:{field:'equipmentWatts',service:'E-EQUIP'}
};
export function planDrop(rate:number,amps:number,mm:number){return rate*amps*mm/1e6}
export const supplyLabel='Minimum supply with outdoor air floor · L/s';
export const headFlowLabel='Flow per head at area limit · L/min';
export const sourceFlowLabel='Operating group plus hose · L/min';
export const operatingFlowLabel="Operating flow · L/min";
export function boreMm(lps:number,speed:number){
  return 1000*Math.sqrt(4*lps/1000/(Math.PI*speed));
}
export function acceptable(k:Field,n:number){
  if(!Object.hasOwn(inputs,k)||!Number.isFinite(n)||Math.abs(n)>1e9)return false;
  if(k==='sanitaryInvert'||k==='stormInvert')return true;
  if(n<0)return false;
  if(k==='dropLimit'||k==='sanitarySlope'||k==='stormSlope')return n>0&&n<100;
  if(k==='circuits')return Number.isSafeInteger(n)&&n>0;
  if(k==='phases')return n===1||n===3;
  if(k==='factor'||k==='pf')return n>0&&n<=1;
  if(k==='baths'||k==='kitchens'||k==='remote')return Number.isSafeInteger(n)&&(k!=='remote'||n>0);
  return n>0||['other','outside','loss','lift','hoseFlow'].includes(k);
}

// Only opt-in design criteria can follow a room use. Never transfer
// equipment, reservations, measured supply, route losses or room totals.
const reusable:Field[]=['rain','velocity','sanitarySlope','stormSlope','heat','cool','capacity','delta','ductSpeed',
  'heatingDelta','diffuserLimit','frictionRate','outsideRate','targetLux','usefulLumens','lightWatts','outletWatts','powerDensity','factor','pf','volts','phases','rating','dropLimit',
  'coverage','density','coefficient','fireSpeed','minSpacing','spacing','wallDistance'];
export function resolveStudies(level:Level,studies:Study[]){
  const viewport=level.source.geometry?.viewport;
  const latest=new Map<string,Study>();
  for(const s of studies)if(viewport&&s.viewport===viewport&&s.version>(latest.get(s.handle)?.version??0))
    latest.set(s.handle,s);
  const use=(room:Room)=>room.name.trim().toUpperCase().replace(/\s+/g,' ');
  const templates=new Map<string,Study[]>();
  const usable=(r:Room)=>!r.kind&&!r.recovered&&!r.flags.length&&!!r.region&&!!r.handles[0]&&
    !!use(r)&&level.spaces.filter(s=>s.handles[0]===r.handles[0]).length===1;
  for(const room of level.spaces){
    const s=latest.get(room.handles[0]!);
    if(!s?.basis.reuse||!s.basis.reference.trim()||!usable(room))continue;
    const list=templates.get(use(room))??[];
    list.push(s);templates.set(use(room),list);
  }
  return (room:Room,override?:Basis)=>{
    const handle=room.handles[0]!;
    const own=latest.get(handle);
    const base=override??own?.basis;
    const values={...base?.values};
    const shared:Field[]=[],conflicts:Field[]=[];
    const sources=new Set<string>();
    const peers=usable(room)?(templates.get(use(room))??[]).filter(s=>s.handle!==handle):[];
    for(const k of reusable){
      if(values[k]!==undefined)continue;
      const candidates=peers.filter(s=>acceptable(k,s.basis.values[k]??NaN));
      if(!candidates.length)continue;
      if(new Set(candidates.map(s=>s.basis.values[k])).size>1){conflicts.push(k);continue}
      const selected=candidates[0]!;
      values[k]=selected.basis.values[k]!;
      shared.push(k);
      sources.add(selected.handle+' R'+selected.version+' · '+selected.basis.reference);
    }
    // A flow is inseparable from its exact referenced FU row.
    if(values.flow===undefined&&values.row===undefined){
      const target=room.water?.fixtureUnits;
      const rows=peers.filter(p=>target!==undefined&&p.basis.values.row===target&&
        acceptable('flow',p.basis.values.flow??NaN));
      if(rows.length&&new Set(rows.map(p=>p.basis.values.flow)).size===1){
        const peer=rows[0]!;
        values.row=peer.basis.values.row!;values.flow=peer.basis.values.flow!;
        shared.push('row','flow');
        sources.add(peer.handle+' R'+peer.version+' · '+peer.basis.reference);
      }else if(rows.length)conflicts.push('flow');
    }
    const reference=[base?.reference,...sources].filter(Boolean).join(' / ');
    const basis:Basis={reference,values};
    // Inherited inputs are computed on read. The originating revision stays
    // visible in the reference and is never saved as a target-room revision.
    const study=own||shared.length?{handle,viewport:viewport!,version:own?.version??0,basis}:undefined;
    return {basis,study,shared,conflicts,own};
  };
}

export function engineering(level:Level,room:Room,basis:Basis){
  const v={...basis.values};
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
  const automatic:Field[]=[];
  function derive(key:Field,n:number){
    if(v[key]===undefined&&acceptable(key,n)){v[key]=n;automatic.push(key)}
  }
  const group=room.water;
  if(!geometry.length&&area){
    const fixtures=level.assignments.filter(a=>a.owner===room.handles[0]&&a.trade==='P');
    const codes=fixtures.map(a=>a.code);
    if(group&&!fixtures.some(a=>a.held)&&codes.length===new Set(codes).size&&
      v.baths===undefined&&v.kitchens===undefined){
      derive('baths',group===domesticRules.bathroom?1:0);
      derive('kitchens',group===domesticRules.kitchen?1:0);
    }
    if(acceptable('outsideRate',v.outsideRate??NaN))derive('outside',area*v.outsideRate!);
    const electric=new Set(level.assignments.filter(a=>a.trade==='E'&&!a.held&&a.owner===room.handles[0]).map(a=>a.handle));
    const devices=level.source.geometry?.marks?.filter(m=>m.trade==='E'&&electricLoads[m.code]&&
      (electric.has(m.handle)||level.proposedOwners?.get(m.handle)===room.handles[0]))??[];
    if(devices.length&&new Set(devices.map(m=>m.handle)).size===devices.length&&devices.every(m=>{
      const k=electricLoads[m.code]!.field;return acceptable(k,v[k]??NaN);
    }))derive('watts',devices.reduce((sum,m)=>sum+v[electricLoads[m.code]!.field]!,0));
    if(acceptable('powerDensity',v.powerDensity??NaN))derive('watts',area*v.powerDensity!);
    const demand=(v.baths??NaN)*domesticRules.bathroom.fixtureUnits+
      (v.kitchens??NaN)*domesticRules.kitchen.fixtureUnits+(v.other??0);
    if(acceptable('flow',v.flow??NaN)&&acceptable('velocity',v.velocity??NaN)&&
      acceptable('row',v.row??NaN)&&Math.abs(demand-v.row!)<=1e-9)
      derive('bore',Math.ceil(boreMm(v.flow!,v.velocity!)));
  }
  const reviews=disciplines.map((discipline,i)=>{
    const missing=core[i]!.filter(k=>!acceptable(k,v[k]??NaN)).map(k=>inputs[k]);
    if(!basis.reference.trim())missing.unshift('Design basis or reference');
    const reasons:string[]=[];
    const output:Record<string,number>={};
    const requirement=room.requirements[i]!;
    if(room.recovered)reasons.push('Confirm use of reconstructed enclosure');
    if(requirement.candidates.length)reasons.push('Confirm candidate symbols for this room');
    const layoutBlocked=!!reasons.length;
    const points:{x:number;y:number}[]=[];
    if(!geometry.length&&area){
      if(i===0&&automatic.includes('baths'))
        reasons.push('Confirm the room fixture group and any additional fixture units');
      if(i===0&&group){
        output['WPR room group reference · FU']=group.fixtureUnits;
        output['WPR nominal group reference · in']=group.nominalInches;
      }
      if(i===1){
        if(acceptable('heat',v.heat??NaN))output['Heating · W']=area*v.heat!;
        if(acceptable('cool',v.cool??NaN))output['Sensible cooling · W']=area*v.cool!;
        if(acceptable('outside',v.outside??NaN))output['Outdoor air · L/s']=v.outside!;
      }
      if(i===2&&acceptable('watts',v.watts??NaN))output['Connected load · W']=v.watts!;
      if(i===3&&acceptable('coverage',v.coverage??NaN))output['Minimum heads by area only']=Math.ceil(area/v.coverage!);
    }
    const x=v as Record<Field,number>;
    const has=(...keys:Field[])=>keys.every(k=>acceptable(k,x[k]));
    if(basis.reference.trim()){
      if(i===0&&area&&!geometry.length){
        for(const [key,name] of [['hotFlow','Hot water'],['returnFlow','Return']] as const)
          if(has(key,'velocity'))output[name+' minimum bore · mm']=Math.ceil(boreMm(x[key],x.velocity));
        if(has('catchment','rain')){
          const runoff=x.catchment*x.rain/3600;
          output['Roof runoff at full collection · L/s']=runoff;
          if(has('stormCapacity','stormSlope','stormBore')){
            output['Storm capacity reserve · L/s']=x.stormCapacity-runoff;
            if(runoff>x.stormCapacity)reasons.push('Storm flow exceeds the referenced pipe capacity');
          }
        }
        if(has('drainageUnits','wasteCapacity','wasteBore','sanitarySlope')){
          output['Sanitary capacity reserve · DFU']=x.wasteCapacity-x.drainageUnits;
          if(x.wasteCapacity<x.drainageUnits)reasons.push('Sanitary load exceeds the referenced pipe capacity');
        }
        if(has('drainageUnits','ventCapacity','ventBore','ventLimit')){
          output['Vent capacity reserve · DFU']=x.ventCapacity-x.drainageUnits;
          if(x.ventCapacity<x.drainageUnits)reasons.push('Vent load exceeds the referenced pipe capacity');
        }
      }
      if(i===0&&has('baths','kitchens')){
        const groups=x.baths*domesticRules.bathroom.fixtureUnits+x.kitchens*domesticRules.kitchen.fixtureUnits;
        const fu=groups+(has('other')?x.other:0);
        output[has('other')?'Combined FU':'Group subtotal · FU']=fu;
        if(fu<=0)reasons.push('Confirm fixture demand before sizing');
        else if(has('row')&&Math.abs(fu-x.row)>1e-9)reasons.push('Provide an exact matching WPR demand row');
        else if(has('row','flow')&&has('other')){
          output['Demand · L/s']=x.flow;
          if(has('velocity'))output['Minimum bore by velocity · mm']=boreMm(x.flow,x.velocity);
          if(has('bore')){
            const speed=4*x.flow*1000/(Math.PI*x.bore**2);
            output['Proposed inside diameter · mm']=x.bore;
            output['Pipe velocity · m/s']=speed;
            if(has('velocity')&&speed>x.velocity)reasons.push('Proposed bore exceeds the velocity limit');
          }
        }
      }
      if(i===1&&area&&!geometry.length&&has('cool','capacity','delta')){
        const air=1000*output['Sensible cooling · W']!/(x.capacity*x.delta);
        output['Sensible supply · L/s']=air;
        if(has('outside')){
          const heating=has('heat','heatingDelta')?1000*output['Heating · W']!/(x.capacity*x.heatingDelta):0;
          if(heating)output['Heating supply · L/s']=heating;
          const supply=Math.max(air,x.outside,heating);
          if(has('diffuserLimit'))output['Minimum supply diffusers']=Math.ceil(supply/x.diffuserLimit);
          output[supplyLabel]=supply;
          const owned=new Set(level.assignments.filter(a=>!a.held&&a.trade==='M'&&a.owner===room.handles[0]).map(a=>a.handle));
          const devices=level.source.geometry?.marks?.filter(m=>m.trade==='M'&&
            (level.proposedOwners?.get(m.handle)===room.handles[0]||owned.has(m.handle)))??[];
          if(devices.some(m=>m.code==='RA')&&devices.some(m=>m.code==='SA')&&
             (!devices.some(m=>m.code==='EX')||has('exhaustAir')))
            derive('returnAir',supply-(x.exhaustAir??0));
          if(has('ductSpeed'))output['Minimum round duct inside diameter · mm']=Math.ceil(boreMm(supply,x.ductSpeed));
        }
      }
      if(i===2&&area&&!geometry.length&&has('targetLux','usefulLumens'))
        output[lightingCountLabel]=Math.ceil(area*x.targetLux/x.usefulLumens);
      if(i===2&&has('watts','factor','volts','pf','phases')){
        const load=x.watts*x.factor;
        const current=load/(x.volts*x.pf*Math.sqrt(x.phases));
        output['Demand · W']=load;
        output['Apparent demand · VA']=load/x.pf;
        output['Balanced current · A']=current;
        if(has('rating')){
          const count=Math.ceil(current/x.rating);
          output['Minimum circuits by usable capacity']=count;
          if(has('circuits')){
            output['Reserved circuits remaining']=x.circuits-count;
            if(count>x.circuits)reasons.push('Insufficient reserved circuits');
          }
        }
      }
      if(i===3&&has('density','coverage')){
        const flow=x.density*x.coverage;
        output[headFlowLabel]=flow;
        if(has('remote')){
          output[operatingFlowLabel]=flow*x.remote;
          if(has('hoseFlow')){
            const required=flow*x.remote+x.hoseFlow;
            output[sourceFlowLabel]=required;
            if(has('availableFlow')){
              output['Flow reserve · L/min']=x.availableFlow-required;
              if(required>x.availableFlow)reasons.push('Available flow below operating group plus hose allowance');
            }
          }
          if(has('fireSpeed'))output['Operating group minimum bore by velocity · mm']=Math.ceil(boreMm(flow*x.remote/60,x.fireSpeed));
        }
        if(has('coefficient')){
          const pressure=(flow/x.coefficient)**2;
          output['Required head pressure · bar']=pressure;
          if(has('supply','loss','lift','remote')){
            output['Supply margin · bar']=x.supply-pressure-x.loss-x.lift;
            if(x.supply<pressure+x.loss+x.lift)reasons.push('Insufficient pressure for entered demand');
          }
        }
      }
    }
    // Layout can proceed from sourced spacing limits while hydraulic
    // inputs remain open. Only a complete review releases proposal points.
    if(i===3&&!geometry.length&&basis.reference.trim()&&area&&scale&&has('coverage','spacing','wallDistance')){
      const limit=Math.min(x.spacing,2*x.wallDistance,1000*Math.sqrt(x.coverage));
      const [a,b,c,d]=ring;
      const length=(u:typeof ring[number],w:typeof ring[number])=>Math.hypot(u.x-w.x,u.y-w.y)*scale;
      const width=a&&b?length(a,b):0,depth=a&&d?length(a,d):0;
      if(holes.length||!a||!b||!c||!d||!checkedRectangle({points:ring,width,depth,gap:0,edgeGaps:[0,0,0,0],walls:[]},p=>level.mm(p)))
        reasons.push('Review nonrectangular sprinkler coverage');
      else {
        const nx=Math.ceil(Math.max(width,length(c,d))/limit),ny=Math.ceil(Math.max(depth,length(b,c))/limit);
        if(has('minSpacing')&&((nx>1&&Math.min(width,length(c,d))/nx<x.minSpacing)||
          (ny>1&&Math.min(depth,length(b,c))/ny<x.minSpacing)))reasons.push('Grid conflicts with minimum head separation');
        else if(nx*ny>2000)reasons.push('Review sprinkler layout density');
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
    if(Object.values(output).some(n=>!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)){
        for(const key of Object.keys(output))delete output[key];
        reasons.push('Result outside numerical range');
    }
    for(const k of decisions[i]!)if(!acceptable(k,v[k]??NaN))missing.push(inputs[k]);
    reasons.unshift(...geometry);
    const hold=!!(missing.length||reasons.length||!Object.keys(output).length);
    const calculated=geometry.length===0&&Object.keys(output).some(key=>
      !key.startsWith('WPR ')&&key!=='Connected load · W'&&key!=='Outdoor air · L/s');
    return {discipline,missing,reasons,output,hold,calculated,automatic:automatic.filter(k=>fields[i]!.includes(k)),geometryHeld:geometry.length>0,layoutPoints:layoutBlocked?[]:points,points:hold?[]:points,marks:requirement.marks};

  });
  return {area,automatic,values:v,reviews,hold:reviews.some(r=>r.hold),geometry};
}

// Only persisted, source-scoped studies may supply a downstream sizing proposal.
// Recompute against the current geometry on each read. Never store a second verdict.
export function roomDecision(level:Level,room:Room,study?:Study,shared:Field[]=[]){
  const handle=room.handles[0];
  const viewport=level.source.geometry?.viewport;
  const valid=study&&(study.version>0||study.version===0&&shared.length>0)&&viewport&&study.viewport===viewport&&handle&&study.handle===handle;
  const result=engineering(level,room,valid?study.basis:{reference:'',values:{}});
  return result.reviews.map((r,i)=>({...r,shared:shared.filter(k=>fields[i]!.includes(k)),effective:result.values,proposal:!valid||r.hold?null:{
    source:level.source.sheet.sha,viewport,handle,revision:study.version,reference:study.basis.reference,
    discipline:r.discipline,values:r.output,points:r.points,marks:r.marks
  }}));
}
