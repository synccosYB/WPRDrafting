import {trades} from './architecture.ts';
import {planDrop,acceptable,boreMm,fields,resolveStudies,inputs,roomDecision,type Study,type Field} from './engineering.ts';
import type {assemble} from './dwg-building.ts';
import type {DraftStage} from './trade-drawing.ts';

type Level=ReturnType<typeof assemble>['levels'][number];

// One calculation per room and discipline, even when several services visit
// the same device. A room load is never copied onto each downstream branch.
export function sizingSchedule(level:Level,drawings:DraftStage[],studies:Study[]){
  const resolve=resolveStudies(level,studies);
  const seen=new Set<string>();
  return level.spaces.flatMap(room=>{
    const handle=room.handles[0];
    if(!handle||seen.has(handle)||room.kind)return [];
    seen.add(handle);
    const {study,shared,conflicts,own}=resolve(room);
    const decisions=roomDecision(level,room,study,shared);
    return decisions.flatMap((r,i)=>{
      const trade=trades[i]!,sheet=drawings[i];
      const owned=new Set(level.assignments.filter(a=>a.owner===handle&&a.trade===trade&&!a.held).map(a=>a.handle));
      const terminals=sheet?.connections.terminals.filter(t=>owned.has(t.cad))??[];
      const concepts=new Set(room.requirements[i]!.concepts);
      const applicable=fields[i]!;
      if(i===0&&!owned.size&&!concepts.size&&!room.water&&!room.requirements[i]!.candidates.length&&
         !applicable.some(k=>own?.basis.values[k]!==undefined))return [];
      const holds=new Set([...r.reasons,...r.missing]);
      const values:Record<string,number>={};
      const v=r.effective;
      if(r.automatic.includes('bore')&&v.other===undefined)holds.add('Confirm additional fixture units before using the calculated bore');
      if(concepts.size)holds.add('Review proposed devices and connection points');
      if(concepts.size&&!r.geometryHeld)values['Concepts for review']=concepts.size;
      for(const k of conflicts)if(applicable.includes(k))holds.add('Resolve conflicting shared criteria · '+inputs[k]);
      if(trade==='P'&&sheet?.plumbing?.groups.some(group=>group.rows.some(row=>row.owner===handle&&row.checks.length)))
        holds.add('Review the plumbing connection schedule');
      if(!sheet)holds.add('Resolve missing or ambiguous sheet symbols');
      if(!terminals.length)holds.add('Confirm physical terminals and room ownership');
      if(sheet?.connections.outside.some(h=>owned.has(h)))holds.add('Review devices outside routing scope');
      const services=new Set(terminals.map(t=>t.service));
      if(trade==='FP'&&!services.has('FP'))holds.add('Confirm sprinkler heads before evaluating coverage');
      if(trade==='M'&&!services.has('M'))holds.add('Confirm supply air distribution');
      if(trade==='E'&&!services.has('E')&&!services.has('E-POWER'))holds.add('Confirm panel circuits');
      if(trade==='P'&&!services.has('P'))holds.add('Confirm domestic water connections');
      const need=(key:Field)=>{
        const n=v[key];
        if(n!==undefined&&acceptable(key,n))return n;
        holds.add('Enter '+inputs[key]);
        return undefined;
      };
      for(const id of services){
        const group=terminals.filter(t=>t.service===id);
        if(group.some(t=>!t.linked||t.lengthMm===null)){
          holds.add(id+' · trace every terminal to a verified source');
          continue;
        }
        if(r.geometryHeld)continue;
        const length=Math.max(...group.map(t=>t.lengthMm!));
        values[id+' · longest plan run · m']=length/1000;
        if(id==='P-SAN'||id==='P-STORM'){
          const grade=need(id==='P-SAN'?'sanitarySlope':'stormSlope');
          if(grade)values[id+' · required fall on longest run · mm']=length*grade/100;
        }
        if(id==='M-RETURN'||id==='M-EXHAUST'){
          const flow=need(id==='M-RETURN'?'returnAir':'exhaustAir'),speed=need('ductSpeed');
          if(flow&&speed)values[id+' · room equivalent round duct · mm']=Math.ceil(boreMm(flow,speed));
        }
        if(id==='E'||id==='E-POWER'||id==='E-EQUIP'){
          const rate=need('dropRate'),limit=need('dropLimit');
          const rating=need('rating'),volts=need('volts');
          if(rate&&limit&&rating&&volts){
            // Cable schedule coefficient includes phase configuration. Use the
            // entered usable circuit rating, never divide a room load evenly.
            const drop=planDrop(rate,rating,length);
            values[id+' · plan drop at usable rating · V']=drop;
            const percent=100*drop/volts;
            values[id+' · plan drop · %']=percent;
            if(percent>limit)holds.add(id+' · review cable size or shorten run');
          }
        }
        if(id==='FP'){
          need('fireSpeed');
          if(group.length<r.layoutPoints.length)holds.add('Compare installed head count with the proposed grid');
        }
      }
      if(Object.values(values).some(n=>!Number.isFinite(n)||n>Number.MAX_SAFE_INTEGER)){
        holds.add('Check route units and calculation range');
        for(const key of Object.keys(values))delete values[key];
      }
      return [{trade,handle,room:[room.number,room.name].filter(Boolean).join(' '),
        revision:own?.version??0,reference:study?.basis.reference??'',
        automatic:r.automatic.map(k=>inputs[k]),shared:r.shared.map(k=>inputs[k]),
        calculated:r.calculated,
        checks:[...holds],values:{...(r.geometryHeld?{}:r.output),...values}}];
    });
  });
}
