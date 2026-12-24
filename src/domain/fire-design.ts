import {boreMm,headFlowLabel,resolveStudies,roomDecision,sourceFlowLabel,type Study} from './engineering.ts';
import {matchFireGrid} from './fire-grid.ts';
import {serviceTrace} from './service-trace.ts';
import {systems,type Answers,type routeNetworks} from './trade-routing.ts';
import type {assemble} from './dwg-building.ts';
import type {Geometry} from './trade-drawing.ts';

export const fireColors:Record<string,string>={FP:'#b32635','FP-MAIN':'#753374'};
export const fireAccessories:Record<string,string>={
  FDC:'Fire department connection',FCV:'Control valve',FWS:'Waterflow switch',FTS:'Tamper switch',
  FTD:'Test and drain',FPU:'Fire pump',FSP:'Standpipe',FBF:'Backflow preventer'
};
type Floor=ReturnType<typeof assemble>['levels'][number];
type Row={name:string;owner?:string;values:string[];checks:string[]};
type Load={flow?:number;speed?:number;remote?:number;source?:number;run:number};
const fmt=(n:number)=>Number(n.toFixed(3));
export function firePlan(level:Floor,g:Geometry,networks:ReturnType<typeof routeNetworks>,answers:Answers,studies:Study[],lengths:Map<string,number>){
  const resolve=resolveStudies(level,studies);
  const marks=g.marks.filter(m=>m.trade==='FP');
  const owners=new Map(level.assignments.filter(a=>a.trade==='FP'&&!a.held).map(a=>[a.handle,a.owner]));
  const traces=new Map(networks.map(n=>[n.id,serviceTrace(g,marks,answers,n)]));
  const main=systems.FP!.upstream![0]!;
  const loads=new Map<string,Map<string,Load>>();
  const rows:Row[]=[];
  const assigned=new Set<string>();
  const add=(key:string,h:string,load:Load)=>{
    const group=loads.get(key)??new Map<string,Load>();
    group.set(h,load);loads.set(key,group);
  };
  const feeders=new Map(marks.filter(m=>m.code==='FR').map(m=>[m.handle,traces.get(main)?.(m)]));
  for(const room of level.spaces){
    const owner=room.handles[0];
    if(!owner||room.kind||level.spaces.filter(r=>r.handles[0]===owner).length!==1)continue;
    const {study,shared}=resolve(room);
    const r=roomDecision(level,room,study,shared)[3]!;
    const checks=new Set([...r.reasons,...r.missing]);
    const values:string[]=[];
    const referenced=!!study?.basis.reference.trim()&&!r.geometryHeld;
    const heads=marks.filter(m=>m.code==='SP'&&(m.design?level.proposedOwners.get(m.handle):owners.get(m.handle))===owner);
    const grid=matchFireGrid(r.layoutPoints,heads,g.mmPerPoint);
    if(!r.layoutPoints.length)checks.add('Confirm a supported ceiling layout and coverage criteria');
    else{
      values.push(grid.matched+' / '+r.layoutPoints.length+' proposed centers matched within 2 mm');
      grid.checks.forEach(c=>checks.add(c));
      if(grid.missing.length)checks.add('Resolve '+grid.missing.length+' missing head locations');
    }
    const {minSpacing:min,fireSpeed:speed,remote}=r.effective;
    const flow=referenced?r.output[headFlowLabel]:undefined;
    const source=referenced?r.output[sourceFlowLabel]:undefined;
    if(!heads.length)checks.add('Confirm sprinkler protection or documented exclusion');
    if(referenced)values.push(study!.basis.reference);
    if(flow)values.push(fmt(flow)+' L/min per head at area limit');
    if(source)values.push(fmt(source)+' L/min operating group plus hose');
    if(r.output['Supply margin · bar']!==undefined)values.push(fmt(r.output['Supply margin · bar']!)+' bar margin using entered losses');
    for(const m of heads){
      if(assigned.has(m.handle)){checks.add('Resolve duplicate head ownership');continue}
      assigned.add(m.handle);
      if(min&&heads.some(other=>other!==m&&Math.hypot(m.point.x-other.point.x,m.point.y-other.point.y)*g.mmPerPoint<min))
        checks.add('Check actual head separation');
      const path=traces.get('FP')?.(m);
      path?.issues.forEach(c=>checks.add(c));
      if(path?.proposed)checks.add('Confirm proposed heads and riser');
      if(!path?.current||!Number.isFinite(path.length)||path.length<=0){checks.add('Trace '+m.handle+' to a riser');continue}
      const root=path.current.handle;
      const feed=feeders.get(root);
      const load={flow,speed,remote,source,run:path.length};
      for(const node of path.seen)add(node,m.handle,load);
      if(!feed?.current||!Number.isFinite(feed.length)||feed.length<=0)checks.add('Connect riser '+root+' to fire service');
      else{
        if(feed.proposed)checks.add('Verify proposed service location');
        feed.issues.forEach(c=>checks.add(c));
        add(feed.current.handle,m.handle,{...load,run:path.length+feed.length});
      }
      values.push(m.handle+' → riser '+root+' · '+fmt(path.length/1000)+' m plan run');
    }
    rows.push({name:[room.number,room.name,owner].filter(Boolean).join(' · '),owner,values,checks:[...checks]});
  }
  // A head without a room still contributes unknown demand to its ancestors.
  for(const m of marks)if(m.code==='SP'&&!assigned.has(m.handle)){
    const path=traces.get('FP')?.(m);
    if(!path?.current)continue;
    for(const key of path.seen)add(key,m.handle,{run:path.length});
    const feed=feeders.get(path.current.handle);
    if(feed?.current)add(feed.current.handle,m.handle,{run:path.length+feed.length});
  }
  // Bound a tree edge by the largest N downstream head flows. Do not
  // add overlapping room operating groups or count hose flow per branch.
  for(const m of marks){
    const list=[...(loads.get(m.handle)?.values()??[])];
    if(m.code==='SP'&&!assigned.has(m.handle)){
      rows.push({name:'Head '+m.handle,values:[],checks:['Resolve ownership and trace before sizing']});continue;
    }
    if(m.code==='SP'&&!list.length)continue;
    if(fireAccessories[m.code])continue;
    if(!['SP','FR','FS'].includes(m.code))continue;
    const checks=new Set<string>(),values:string[]=[];
    if(!list.length)checks.add('No traced downstream heads');
    else{
      values.push(list.length+' downstream · '+fmt(Math.max(...list.map(x=>x.run))/1000)+' m longest plan run to '+(m.code==='FS'?'service':'riser'));
      const n=list[0]!.remote;
      if(!n||list.some(x=>x.remote!==n||!x.flow||!x.speed))checks.add('Resolve missing or inconsistent operating criteria');
      else{
        const flow=list.map(x=>x.flow!).sort((a,b)=>b-a).slice(0,n).reduce((a,b)=>a+b,0);
        const speed=Math.min(...list.map(x=>x.speed!));
        const diameter=Math.ceil(boreMm(flow/60,speed));
        if(Number.isSafeInteger(diameter)&&diameter>0&&Number.isSafeInteger(Math.ceil(flow)))
          values.push(fmt(flow)+' L/min · minimum bore by velocity '+diameter+' mm before hose allowance');
        else checks.add('Review numerical range of sizing inputs');
        if(m.code!=='SP'&&n>list.length)checks.add('Operating group extends beyond traced heads');
      }
    }
    if(m.code==='FR'){
      const feed=feeders.get(m.handle);
      if(feed?.current)values.push('Service '+feed.current.handle+' · '+fmt(feed.length/1000)+' m main');
      else checks.add('Confirm main connection');
      checks.add('Verify floor control assembly, alarm supervision and test drain');
    }
    if(m.code==='FS'){
      if(assigned.size!==list.length||marks.some(h=>h.code==='SP'&&!assigned.has(h.handle)))
        checks.add('Partial service schedule · resolve other supplies and unassigned heads');
      if(list.length&&list.every(x=>x.source))values.push(fmt(Math.max(...list.map(x=>x.source!)))+' L/min largest individual scenario including hose');
      checks.add('Verify simultaneous demands, water test, remote area, vertical losses and pump duty');
    }
    rows.push({name:({SP:'Branch to ',FR:'Riser ',FS:'Fire service '} as Record<string,string>)[m.code]+m.handle,values,checks:[...checks]});
  }
  const accessories=marks.filter(m=>fireAccessories[m.code]);
  rows.push({name:'Fire protection equipment',values:accessories.map(m=>fireAccessories[m.code]+' · '+m.handle+' · '+m.mode),
    checks:['Review hazard classification, head type, obstructions and ceiling coverage','Confirm backflow, fire department connection, standpipe and alarm interfaces']});
  const services=networks.map(n=>({id:n.id,name:systems[n.id]!.name,metres:fmt((lengths.get(n.id)??0)/1000)}));
  return {rows,services,held:rows.filter(r=>r.checks.length).length};
}
