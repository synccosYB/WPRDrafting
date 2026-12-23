import {acceptable,boreMm,resolveStudies,roomDecision,supplyLabel,type Field,type Study} from './engineering.ts';
import {serviceTrace} from './service-trace.ts';
import {systems,type Answers,type routeNetworks} from './trade-routing.ts';
import type {assemble} from './dwg-building.ts';
import type {Geometry} from './trade-drawing.ts';

export const airColors:Record<string,string>={M:'#0369a1','M-RETURN':'#7547a3','M-EXHAUST':'#a54717','M-OA':'#047857','M-DISCHARGE':'#964063'};
type Row={name:string;owner?:string;values:string[];checks:string[]};
type Floor=ReturnType<typeof assemble>['levels'][number];
const fmt=(x:number)=>Number(x.toFixed(2));
export function mechanicalPlan(level:Floor,g:Geometry,networks:ReturnType<typeof routeNetworks>,answers:Answers,studies:Study[],lengths:Map<string,number>){
  const resolve=resolveStudies(level,studies);
  const marks=[...new Map(g.marks.filter(m=>m.trade==='M').map(m=>[m.handle,m])).values()];
  const owners=new Map(level.assignments.filter(a=>a.trade==='M'&&!a.held).map(a=>[a.handle,a.owner]));
  const paths=new Map<string,ReturnType<ReturnType<typeof serviceTrace>>>();
  for(const network of networks){
    const trace=serviceTrace(g,marks,answers,network);
    for(const m of marks)if(systems[network.id]!.codes.includes(m.code))paths.set(m.handle,trace(m));
  }
  const rows:Row[]=[];
  type Load={id:string;flow?:number;speed?:number;heat?:number;cool?:number;outside?:number;owner:string};
  const loads=new Map<string,Load[]>();
  const assigned=new Set<string>();
  for(const room of level.spaces){
    const owner=room.handles[0];
    if(!owner||room.kind||level.spaces.filter(r=>r.handles[0]===owner).length!==1)continue;
    const local=marks.filter(m=>(owners.get(m.handle)??(m.design?level.proposedOwners.get(m.handle):undefined))===owner);
    const {study,shared}=resolve(room);
    const r=roomDecision(level,room,study,shared)[1]!;
    const checks=new Set([...r.reasons,...r.missing]);
    const values:string[]=[];
    const valid=!r.geometryHeld&&!!study?.basis.reference.trim();
    function input(k:Field){
      const n=r.effective[k];
      return valid&&n!==undefined&&acceptable(k,n)?n:undefined;
    }
    const speed=input('ductSpeed'),supply=valid?r.output[supplyLabel]:undefined;
    const unit=local.find(m=>['PTAC','FC'].includes(m.code));
    if(unit)checks.add(unit.code+' · confirm capacity, ventilation, condensate and utility connections');
    if(local.some(m=>m.code==='DB'))checks.add('Confirm dedicated dryer vent path and termination');
    const has=(code:string)=>local.some(m=>m.code===code);
    if(!has('SA')&&!unit&&!has('EX'))checks.add('Confirm room use and supply coverage');
    if(has('SA')&&!input('heatingDelta'))checks.add('Confirm heating temperature difference or separate heating source');
    const exhaust=input('exhaustAir')??(has('EX')?undefined:0);
    const delivered=has('SA')?supply:0;
    const returned=input('returnAir')??(has('RA')?undefined:0);
    if(has('RA')&&has('EX'))checks.add('Verify return air is permitted in this exhaust zone');
    if(delivered!==undefined&&returned!==undefined&&exhaust!==undefined){
      const net=delivered-returned-exhaust;
      if(Math.abs(net)>1e-6)checks.add('Confirm '+fmt(Math.abs(net))+' L/s '+(net<0?'makeup air':'relief or transfer out'));
      if(has('RA')&&r.automatic.includes('returnAir'))values.push('Return proposed by room balance');
    }
    if(!has('SA')&&input('outside'))checks.add('Identify outdoor air delivery path');
    for(const [id,flow] of [['M',delivered],['M-RETURN',returned],['M-EXHAUST',exhaust]] as const){
      const system=systems[id]!;
      const terminals=local.filter(m=>system.codes.includes(m.code));
      if(!terminals.length){if(flow)checks.add('Locate '+system.name);continue}
      if(!flow)checks.add('Confirm '+system.name+' flow');
      if(terminals.length>1)checks.add('Verify equal '+system.name.toLowerCase()+' split and throw');
      if(id==='M'&&terminals.length<(r.output['Minimum supply diffusers']??1))checks.add('Add supply diffusers or revise outlet limit');
      const part=flow?flow/terminals.length:undefined;
      for(const m of terminals){
        assigned.add(m.handle);
        const path=paths.get(m.handle);
        const root=path?.current?.handle;
        if(!path||!root)checks.add('Connect '+m.handle+' to '+system.supply);
        path?.issues.forEach(issue=>checks.add(issue));
        if(path?.proposed)checks.add('Confirm proposed devices and routes');
        const run=root&&path&&Number.isFinite(path.length)?path.length/1000:undefined;
        const rate=input('frictionRate');
        values.push([m.code+' '+m.handle,root&&'via '+root,part&&fmt(part)+' L/s',
          part&&speed&&'Ø ≥ '+Math.ceil(boreMm(part,speed))+' mm',run&&fmt(run)+' m',
          run&&rate&&fmt(run*rate)+' Pa straight only'].filter(Boolean).join(' · '));
        if(!root)continue;
        const share=(n?:number)=>n===undefined?undefined:n/terminals.length;
        const list=loads.get(root)??[];
        list.push({id,owner,flow:part,speed,heat:share(r.output['Heating · W']),cool:share(r.output['Sensible cooling · W']),outside:share(input('outside'))});
        loads.set(root,list);
      }
    }
    if(valid)values.push(study!.basis.reference);
    rows.push({name:[room.number,room.name].filter(Boolean).join(' ')+' · '+owner,owner,values,checks:[...checks]});
  }
  for(const m of marks){
    if(!['AH','EF'].includes(m.code)){
      if(!assigned.has(m.handle)&&['SA','RA','EX'].includes(m.code))
        rows.push({name:m.code+' '+m.handle,values:[],checks:['Resolve room ownership before counting duty']});
      continue;
    }
    const fan=m.code==='EF',id=fan?'M-EXHAUST':'M';
    const list=loads.get(m.handle)??[],main=list.filter(x=>x.id===id);
    const values:string[]=[],checks=new Set<string>();
    const path=paths.get(m.handle);
    if(!path?.current)checks.add(fan?'Locate exterior discharge':'Locate outdoor intake');
    else values.push(systems[systems[id]!.upstream![0]!]!.name+' · '+path.current.handle+' · '+fmt(path.length/1000)+' m');
    path?.issues.forEach(s=>checks.add(s));
    if(path?.proposed||m.mode!=='block')checks.add('Confirm proposed equipment and connections');
    if(!main.length)checks.add('Connect served rooms');
    const total=(items:Load[],key:'flow'|'heat'|'cool'|'outside')=>items.length&&items.every(x=>x[key]!==undefined)?
      items.reduce((n,x)=>n+x[key]!,0):undefined;
    for(const service of new Set(list.map(x=>x.id))){
      const items=list.filter(x=>x.id===service);
      const flow=total(items,'flow');
      if(!flow){checks.add('Complete '+systems[service]!.name+' loads');continue}
      const speed=Math.min(...items.map(x=>x.speed??0));
      values.push(systems[service]!.name+' · '+fmt(flow)+' L/s'+(speed?' · equivalent Ø ≥ '+Math.ceil(boreMm(flow,speed))+' mm':''));
    }
    if(!fan){
      for(const [key,label] of [['heat','Heating W'],['cool','Sensible cooling W'],['outside','Outdoor L/s']] as const){
        const n=total(main,key);
        if(n===undefined)checks.add('Complete '+label);else values.push(label+' · '+fmt(n));
      }
      if(list.some(x=>!list.some(y=>y.owner===x.owner&&y.id!==x.id)))checks.add('Confirm return zoning and transfer paths');
    }else if(new Set(main.map(x=>x.owner)).size>1)checks.add('Verify exhaust compatibility and separate incompatible uses');
    checks.add('Verify equipment selection, fittings, static pressure and exterior clearances');
    rows.push({name:m.code+' '+m.handle+' · connected duty only',values,checks:[...checks]});
  }
  const services=networks.map(n=>({id:n.id,name:systems[n.id]!.name,metres:fmt((lengths.get(n.id)??0)/1000)}));
  return {rows,services,held:rows.filter(r=>r.checks.length).length};
}
