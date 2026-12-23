import {trades} from './architecture.ts';
import {acceptable,boreMm,fields,operatingFlowLabel,inputs,roomDecision,type Study,type Field} from './engineering.ts';
import type {assemble} from './dwg-building.ts';
import type {DraftStage} from './trade-drawing.ts';

type Level=ReturnType<typeof assemble>['levels'][number];

// One calculation per room and discipline, even when several services visit
// the same device. A room load is never copied onto each downstream branch.
export function sizingSchedule(level:Level,drawings:DraftStage[],studies:Study[]){
  const viewport=level.source.geometry?.viewport;
  const latest=new Map<string,Study>();
  for(const s of studies)if(s.viewport===viewport&&s.version>(latest.get(s.handle)?.version??0))latest.set(s.handle,s);
  const seen=new Set<string>();
  return level.spaces.flatMap(room=>{
    const handle=room.handles[0];
    if(!handle||seen.has(handle)||room.kind)return [];
    seen.add(handle);
    const study=latest.get(handle);
    const decisions=roomDecision(level,room,study);
    return decisions.flatMap((r,i)=>{
      const trade=trades[i]!,sheet=drawings[i];
      const owned=new Set(level.assignments.filter(a=>a.owner===handle&&a.trade===trade&&!a.held).map(a=>a.handle));
      const terminals=sheet?.connections.terminals.filter(t=>owned.has(t.cad))??[];
      const entered=fields[i]!.some(k=>study?.basis.values[k]!==undefined);
      if(!owned.size&&!room.requirements[i]!.candidates.length&&!entered)return [];
      const holds=new Set([...r.reasons,...r.missing]);
      const values:Record<string,number>={};
      const v=study?.basis.values??{};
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
        if(!r.proposal||!study)continue;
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
        if(id==='E'||id==='E-POWER'){
          const rate=need('dropRate'),limit=need('dropLimit');
          if(rate&&limit){
            // Cable schedule coefficient includes phase configuration. Use the
            // entered usable circuit rating, never divide a room load evenly.
            const drop=rate*v.rating!*length/1e6;
            values[id+' · plan drop at usable rating · V']=drop;
            const percent=100*drop/v.volts!;
            values[id+' · plan drop · %']=percent;
            if(percent>limit)holds.add(id+' · review cable size or shorten run');
          }
        }
        if(id==='FP'){
          const speed=need('fireSpeed');
          const flow=r.output[operatingFlowLabel]!;
          if(speed)values['Operating group minimum bore by velocity · mm']=Math.ceil(boreMm(flow/60,speed));
          if(group.length<r.points.length)holds.add('Compare installed head count with the proposed grid');
        }
      }
      if(Object.values(values).some(n=>!Number.isFinite(n)||n>Number.MAX_SAFE_INTEGER)){
        holds.add('Check route units and calculation range');
        for(const key of Object.keys(values))delete values[key];
      }
      return [{trade,handle,room:[room.number,room.name].filter(Boolean).join(' '),
        revision:study?.version??0,reference:study?.basis.reference??'',
        checks:[...holds],values:{...(r.proposal?.values??{}),...values}}];
    });
  });
}
