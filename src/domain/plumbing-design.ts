import {atPoint,inletKey,systems,type Answers,type Branch,type routeNetworks} from './trade-routing.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {acceptable,inputs,resolveStudies,roomDecision,type Field,type Study} from './engineering.ts';
import type {assemble} from './dwg-building.ts';
import type {Geometry,XY} from './trade-drawing.ts';

type Floor=ReturnType<typeof assemble>['levels'][number];
type Network=ReturnType<typeof routeNetworks>[number];
type Mark=Geometry['marks'][number];
type Evidence={id:string;terminals:{handle:string;linked:boolean;lengthMm:number|null}[]};
export const plumbingColors:Record<string,string>={
  P:'#0369a1','P-FEED':'#0369a1','P-HW':'#bc4518','P-HWR':'#9b2878',
  'P-SAN':'#724623','P-VENT':'#6843ab','P-STORM':'#047857','P-DW':'#985720'
};
// Report each terminal once per required service. Always read the final
// coordinated vertices. Never promote a drawn path to a verified connection.
export function plumbingPlan(level:Floor,g:Geometry,networks:Network[],answers:Answers,
  studies:Study[],evidence:Evidence[],lengths:Map<string,number>){
  const resolve=resolveStudies(level,studies);
  const marks=g.marks.filter(m=>m.trade==='P');
  const byId=new Map(marks.map(m=>[m.handle,m]));
  const owners=new Map(level.assignments.filter(a=>a.trade==='P'&&!a.held).map(a=>[a.handle,a.owner]));
  const rooms=new Map(level.spaces.map(r=>[r.handles[0],r]));
  function criteria(handle:string){
    const room=rooms.get(handle);
    if(!room)return;
    const {study,shared}=resolve(room);
    const review=roomDecision(level,room,study,shared)[0]!;
    if(review.geometryHeld||!study?.basis.reference.trim())return;
    return {review,reference:study.basis.reference};
  }
  const cache=new Map<string,ReturnType<typeof criteria>>();
  function endpoint(mark:Mark,id:string,p:XY){
    const d=answers[inletKey(id,mark.handle)];
    const q=d?atPoint(d,g):mark.point;
    return Math.hypot(q.x-p.x,q.y-p.y)*g.mmPerPoint<=gridToleranceMm;
  }
  const groups=networks.map(({id,route})=>{
    const system=systems[id]!;
    const parents=new Map(route.branches.map(b=>[b.to,b]));
    const terminals=marks.filter(m=>system.codes.includes(m.code));
    const physical=evidence.find(e=>e.id===id)?.terminals??[];
    const rows=terminals.map(m=>{
      const issues=new Set<string>();
      const seen=new Set<string>();
      let current:Mark|undefined=m;
      let length=0;
      let proposed=false;
      while(current){
        if(seen.has(current.handle)){issues.add('Resolve a cyclic connection');current=undefined;break}
        seen.add(current.handle);
        if(current.mode!=='block')proposed=true;
        if(current.code===system.root)break;
        const b:Branch|undefined=parents.get(current.handle);
        const from:Mark|undefined=b&&byId.get(b.from);
        if(!b||!from||b.points.length<2||!endpoint(current,id,b.points.at(-1)!)||!endpoint(from,id,b.points[0]!)){
          issues.add('Confirm '+system.supply+' and endpoints within 2 mm');current=undefined;break;
        }
        if(b.coordinationHold)issues.add('Review discipline clashes');
        if(b.crossings.length||b.wallEnds?.length||b.nearWallMm!==undefined||b.interiorHold)issues.add('Resolve wall contacts');
        for(let i=1;i<b.points.length;i++){
          const p=b.points[i-1]!,q=b.points[i]!;
          length+=Math.hypot(p.x-q.x,p.y-q.y)*g.mmPerPoint;
        }
        current=from;
      }
      const traced=physical.some(t=>t.handle===m.handle&&t.linked);
      for(const upstream of system.upstream??[]){
        if(!evidence.find(s=>s.id===upstream)?.terminals.some(t=>t.handle===current?.handle&&t.linked))
          issues.add('Verify upstream '+systems[upstream]!.name+' connection');
      }
      if(proposed)issues.add('Confirm proposed devices and source');
      if(!traced&&!issues.size)issues.add('Verify physical connection');
      const owner=owners.get(m.handle)??(m.design?level.proposedOwners.get(m.handle):undefined);
      if(!owner)issues.add('Resolve room ownership');
      if(owner&&!cache.has(owner))cache.set(owner,criteria(owner));
      const context=owner?cache.get(owner):undefined;
      const planMm=current&&Number.isFinite(length)&&length>0?length:null;
      const values:string[]=[];
      const need=(key:Field)=>{
        const n=context?.review.effective[key];
        if(n!==undefined&&acceptable(key,n))return n;
        issues.add('Enter '+inputs[key]);return undefined;
      };
      if(system.gravity){
        const sanitary=id==='P-SAN';
        const grade=need(sanitary?'sanitarySlope':'stormSlope');
        const invert=need(sanitary?'sanitaryInvert':'stormInvert');
        if(planMm!==null&&grade){
          const fall=planMm*grade/100;
          values.push(grade+'% · '+fall.toFixed(2)+' mm fall');
          if(invert!==undefined)values.push('Upstream invert '+(invert+fall).toFixed(2)+' mm');
        }
        if(sanitary){need('drainageUnits');need('wasteCapacity')}
        else{need('rain');need('catchment');need('stormCapacity');issues.add('Check drainage area, overflow and low points')}
      }
      if(id==='P-VENT'){
        need('drainageUnits');need('ventCapacity');
        const limit=need('ventLimit');
        if(limit&&planMm!==null&&planMm>limit*1000)issues.add('Plan run exceeds vent length limit');
        issues.add('Check trap arm, vertical rise and developed length');
      }
      if(id==='P-SAN')issues.add('Confirm trap, cleanout and stack connection');
      if(id==='P-DW')issues.add('Verify appliance receptor and air gap');
      if(id==='P-FEED')issues.add('Verify equipment flow, isolation and backflow protection');
      if(id==='P-HWR')issues.add('Confirm pump and balancing');
      const trial=id==='P-SAN'?need('wasteBore'):id==='P-VENT'?need('ventBore'):
        id==='P-STORM'?need('stormBore'):undefined;
      if(trial)values.push('Trial '+trial+' mm');
      if(id==='P'||id==='P-HW'||id==='P-HWR'){
        const size=context?.review.output[id==='P'?'Proposed inside diameter · mm':
          id==='P-HW'?'Hot water minimum bore · mm':'Return minimum bore · mm'];
        if(size)values.push('Room bore '+size+' mm');
        else issues.add('Confirm room flow and velocity criteria');
      }
      if(id==='P'||id==='P-HW')issues.add('Check shared mains, pressure and vertical runs');
      if(!context)issues.add('Check room geometry and engineering reference');
      else for(const reason of context.review.reasons)issues.add(reason);
      return {handle:m.handle,code:m.code,owner,root:current?.handle,planMm,traced,values,
        checks:[...issues],reference:context?.reference};
    });
    // A room load belongs to one stack only. If branches split, require
    // allocation rather than summing that room once at every destination.
    const stacks:string[]=[];
    if(system.gravity||id==='P-VENT'){
      const destinations=new Map<string,Set<string>>();
      for(const row of rows)if(row.owner){
        const group=destinations.get(row.owner)??new Set<string>();
        group.add(row.root??'');destinations.set(row.owner,group);
      }
      for(const root of new Set(rows.flatMap(row=>row.root?[row.root]:[]))){
        const served=rows.filter(r=>r.root===root);
        const roomIds=new Set(served.flatMap(row=>row.owner?[row.owner]:[]));
        const storm=id==='P-STORM';
        const inverts=new Set<number>();
        let demand=0;
        let complete=served.every(r=>r.owner);
        for(const owner of roomIds){
          const review=cache.get(owner)?.review;
          const v=review?.effective;
          const load=storm?review?.output['Roof runoff at full collection · L/s']:v?.drainageUnits;
          const invert=storm?v?.stormInvert:v?.sanitaryInvert;
          if(system.gravity&&invert!==undefined)inverts.add(invert);
          if(!load||destinations.get(owner)?.size!==1)complete=false;
          else demand+=load;
        }
        const conflict=inverts.size>1;
        for(const row of served){
          if(conflict){
            row.values=row.values.filter(v=>!v.startsWith('Upstream invert'));
            row.checks.push('Reconcile conflicting stack invert elevations');
          }
          if(!complete)row.checks.push('Confirm room allocations to this stack');
          row.checks.push('Verify stack capacity and continuity across floors');
        }
        stacks.push(root+' · '+roomIds.size+' rooms · '+(complete?
          Number(demand.toPrecision(7))+(storm?' L/s':' DFU')+' floor subtotal':'Load allocation pending')+
          (conflict?' · Conflicting inverts':''));
      }
    }
    return {id,name:system.name,reverse:!!system.reverse,uniqueMm:lengths.get(id)??0,rows,stacks};
  }).filter(group=>group.rows.length);
  const rows=groups.flatMap(s=>s.rows);
  return {groups,terminals:rows.length,held:rows.filter(r=>r.checks.length).length};
}

export function plumbingLine(group:ReturnType<typeof plumbingPlan>['groups'][number],
  row:ReturnType<typeof plumbingPlan>['groups'][number]['rows'][number]){
  const ends=[row.root??'Unconnected',row.code+' '+row.handle];
  return [(group.reverse?ends.reverse():ends).join(' → '),row.owner?'Room '+row.owner:'',
    row.planMm===null?'No complete path':(row.planMm/1000).toFixed(3)+' m',
    row.traced?'CAD path traced':'Unverified',...row.values].filter(Boolean).join(' · ');
}
