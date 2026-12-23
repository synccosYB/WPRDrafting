import {acceptable,electricLoads,inputs,planDrop,lightingCountLabel,resolveStudies,roomDecision,type Study,type Field} from './engineering.ts';
import {systems,type Answers,type routeNetworks} from './trade-routing.ts';
import {serviceTrace} from './service-trace.ts';
import type {assemble} from './dwg-building.ts';
import type {Geometry} from './trade-drawing.ts';

export const electricalColors:Record<string,string>={E:'#966100','E-POWER':'#2546a2','E-SW':'#70499b','E-FEED':'#994535','E-EQUIP':'#00665e'};
type Floor=ReturnType<typeof assemble>['levels'][number];
type Row={name:string;owner?:string;values:string[];checks:string[]};
type Circuit={panel:string;code:string;watts:number;run:number;devices:string[];owner:string;volts:number;phases:number;pf:number;factor:number};
const fmt=(n:number)=>Number(n.toFixed(3));
export function electricalPlan(level:Floor,g:Geometry,networks:ReturnType<typeof routeNetworks>,answers:Answers,studies:Study[],lengths:Map<string,number>){
  const resolve=resolveStudies(level,studies);
  const marks=g.marks.filter(m=>m.trade==='E');
  const owners=new Map(level.assignments.filter(a=>a.trade==='E'&&!a.held).map(a=>[a.handle,a.owner]));
  for(const m of marks){
    const owner=m.design&&level.proposedOwners.get(m.handle);
    if(owner)owners.set(m.handle,owner);
  }
  const traces=new Map(networks.map(n=>[n.id,serviceTrace(g,marks,answers,n)]));
  const rows:Row[]=[],circuits:Circuit[]=[];
  const assigned=new Set<string>(),usedSwitches=new Set<string>();
  const feeders=new Map<string,Circuit[]>();
  const va=(c:Circuit)=>c.watts*c.factor/c.pf;
  const totals=(list:Circuit[])=>[
    list.length+' proposed circuits',
    fmt(list.reduce((a,c)=>a+c.watts,0))+' W connected',
    fmt(list.reduce((a,c)=>a+va(c),0))+' VA demand'
  ];
  function trace(id:string,m:typeof marks[number],checks:Set<string>){
    const path=traces.get(id)?.(m);
    if(!path?.current)checks.add('Connect '+m.handle+' to '+systems[id]!.supply);
    path?.issues.forEach(c=>checks.add(c));
    if(path?.proposed)checks.add('Confirm proposed devices and routes');
    return path?.current&&Number.isFinite(path.length)&&path.length>0?{root:path.current.handle,run:path.length}:undefined;
  }
  for(const room of level.spaces){
    const owner=room.handles[0];
    if(!owner||room.kind||level.spaces.filter(r=>r.handles[0]===owner).length!==1)continue;
    const local=marks.filter(m=>owners.get(m.handle)===owner);
    const devices=local.filter(m=>electricLoads[m.code]).sort((a,b)=>a.handle.localeCompare(b.handle));
    const {study,shared}=resolve(room);
    const r=roomDecision(level,room,study,shared)[2]!;
    const checks=new Set([...r.reasons,...r.missing]),values:string[]=[];
    const valid=!r.geometryHeld&&!!study?.basis.reference.trim();
    function need(k:Field){
      const n=r.effective[k];
      if(valid&&n!==undefined&&acceptable(k,n))return n;
      checks.add('Enter '+inputs[k]);
      return undefined;
    }
    if(valid)values.push(study!.basis.reference);
    const count=r.output[lightingCountLabel];
    if(!count)checks.add('Confirm lighting target and maintained lumens');
    else if(devices.filter(m=>m.code==='LT').length<count)checks.add('Provide at least '+count+' lights and check distribution');
    if(!devices.some(m=>m.code==='RE'))checks.add('Check receptacle coverage');
    if(r.effective.equipmentWatts&&!devices.some(m=>m.code==='EQ'))checks.add('Locate dedicated connection');
    const volts=need('volts'),phases=need('phases'),pf=need('pf'),factor=need('factor'),rating=need('rating');
    const limit=need('dropLimit'),rate=need('dropRate'),reserved=need('circuits');
    const bins:Circuit[]=[];
    let connected=0;
    for(const m of devices){
      assigned.add(m.handle);
      const spec=electricLoads[m.code]!;
      const path=trace(spec.service,m,checks);
      if(m.code==='LT'){
        const control=trace('E-SW',m,checks);
        if(control){
          usedSwitches.add(control.root);
          values.push(m.handle+' · switch '+control.root);
          if(owners.get(control.root)!==owner)checks.add('Verify switch zone for '+m.handle);
        }
      }
      const watts=need(spec.field);
      if(!watts)continue;
      connected+=watts;
      if(!path||!volts||!phases||!pf||!factor||!rating)continue;
      // Use full connected load for branch grouping. Demand factors apply to totals only.
      const capacity=rating*volts*pf*Math.sqrt(phases);
      if(watts>capacity){checks.add(m.handle+' exceeds usable circuit capacity');continue}
      let bin=m.code==='EQ'?undefined:bins.find(b=>b.panel===path.root&&b.code===m.code&&b.watts+watts<=capacity);
      if(!bin){
        bin={panel:path.root,owner,code:m.code,watts:0,run:0,devices:[],volts,phases,pf,factor};
        bins.push(bin);
      }
      bin.devices.push(m.handle);bin.watts+=watts;bin.run=Math.max(bin.run,path.run);
    }
    const total=need('watts');
    if(!total||Math.abs(connected-total)>1e-6)checks.add('Excluded from panel totals · reconcile device watts with the room total');
    else if(bins.reduce((n,b)=>n+b.devices.length,0)===devices.length)circuits.push(...bins);
    else checks.add('Excluded from panel totals · resolve missing paths or ratings');
    if(reserved&&bins.length>reserved)checks.add('Reserve at least '+bins.length+' circuits for separate services');
    for(const b of bins){
      const amps=b.watts/(b.volts*b.pf*Math.sqrt(b.phases));
      const drop=rate?100*planDrop(rate,amps,b.run)/b.volts:undefined;
      if(limit&&drop!==undefined&&drop>limit)checks.add('Review cable or route for '+b.devices[0]);
      values.push(b.panel+' / '+b.devices[0]+' · '+systems[electricLoads[b.code]!.service]!.name+' · '+b.devices.join(', ')+
        ' · '+fmt(amps)+' A · '+fmt(b.run/1000)+' m longest'+(drop===undefined?'':' · '+fmt(drop)+'% plan drop'));
    }
    rows.push({owner,name:[room.number,room.name,owner].filter(Boolean).join(' · '),values,checks:[...checks]});
  }
  for(const m of marks){
    if(m.code==='PN'){
      const checks=new Set(['Verify bus capacity, phase allocation, grounding and protection']);
      const list=circuits.filter(c=>c.panel===m.handle);
      const values=totals(list);
      if(!list.length)checks.add('No reconciled circuits');
      if(list.length&&list.every(c=>c.volts===list[0]!.volts&&c.phases===list[0]!.phases)){
        values.push(fmt(list.reduce((n,c)=>n+va(c),0)/(list[0]!.volts*Math.sqrt(list[0]!.phases)))+' A at common branch voltage');
      }else if(list.length)checks.add('Verify mixed voltage and phase configuration');
      const feed=trace('E-FEED',m,checks);
      if(feed){
        values.push('Transformer '+feed.root+' · '+fmt(feed.run/1000)+' m feeder');
        const prior=feeders.get(feed.root)??[];prior.push(...list);feeders.set(feed.root,prior);
      }
      values.push(...list.map(c=>c.panel+' / '+c.devices[0]+' · room '+c.owner+' · '+fmt(va(c))+' VA'));
      rows.push({name:'Panel '+m.handle+' · reconciled loads only',values,checks:[...checks]});
    }else if(m.code==='XF'){
      const list=feeders.get(m.handle)??[];
      rows.push({name:'Transformer '+m.handle+' · traced feeders only',values:totals(list),
        checks:['Confirm utility supply, transformer rating and fault current']});
    }else if(!assigned.has(m.handle)&&!usedSwitches.has(m.handle)){
      rows.push({name:m.code+' '+m.handle,values:[],checks:[electricLoads[m.code]?'Resolve room ownership':m.code==='SW'?'Confirm switch assignment':'Verify service requirements and connection location']});
    }
  }
  const services=networks.map(n=>({id:n.id,name:systems[n.id]!.name,metres:fmt((lengths.get(n.id)??0)/1000)}));
  return {rows,services,held:rows.filter(r=>r.checks.length).length};
}
