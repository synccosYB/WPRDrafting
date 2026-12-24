import {gridToleranceMm as band} from './grid-alignment.ts';
import type {CoordinatedBuilding} from './coordination.ts';
import type {PlanLine} from './plan-lines.ts';

export function millimetres(raw:string):number|null{
  const s=raw.trim().replace(/[′’]/g,"'").replace(/[″”]/g,'"');
  const wholeFeet=/^([+-]?\d+(?:\.\d+)?)\s*'$/.exec(s);
  if(wholeFeet&&Math.abs(Number(wholeFeet[1])*304.8)<=1e8)return Number(wholeFeet[1])*304.8;
  const metric=/^([+-]?\d+(?:\.\d+)?)\s*(mm|cm|m|ft|in)$/i.exec(s);
  if(metric){
    const factor=({mm:1,cm:10,m:1000,ft:304.8,in:25.4} as Record<string,number>)[metric[2]!.toLowerCase()]!;
    const n=Number(metric[1])*factor;
    return Math.abs(n)<=1e8?n:null;
  }
  const feet=/^([+-]?)(?:(\d+)\s*'\s*-?\s*)?(\d+)(?:\s+(\d+)\/(\d+))?\s*"$/.exec(s);
  if(!feet)return null;
  const inches=Number(feet[3]),fraction=Number(feet[4]??0)/Number(feet[5]??1);
  if(!(fraction<1)||feet[2]&&inches>=12)return null;
  const n=(Number(feet[2]??0)*12+inches+fraction)*25.4;
  return n<=1e8?(feet[1]==='-'?-n:n):null;
}
export function levelNote(text:string){
  const m=/^\s*(FFE|FINISHED FLOOR ELEVATION|TOS|SLAB|CEILING|CLG|BEAM)\s*[:=]?\s*([^:]+)$/i.exec(text);
  const mm=m?millimetres(m[2]!):null;
  return {datum:mm===null?undefined:m![1]!.toUpperCase().replace('FINISHED FLOOR ELEVATION','FFE'),mm};
}
export type Annotation={confidence?:number;preview?:string;text:string;ref:string;x?:number;y?:number};
export type Dimension={ref:string;mm:number;error:number|null};
export type PlanRead={previewHash?:string;sheetNumber?:string;pin?:string;peers?:{id:string;title:string}[];sheetTitle?:string;ocr?:string;source:string;revision:number;calibration:number;notes:Annotation[];dimensions:Dimension[]};
export function pdfDimensions(notes:Annotation[],lines:PlanLine[],scale:number){
  const result:Dimension[]=[];
  const seen=new Set<string>();
  for(const note of notes){
    const mm=millimetres(note.text);
    if(mm===null||mm<=0||note.x===undefined||note.y===undefined)continue;
    const id=JSON.stringify([note.ref,mm]);
    if(seen.has(id))continue;
    seen.add(id);
    const candidates=new Map<string,number>();
    for(const [x,y,u,v] of lines){
      if(Math.abs((x+u)/2-note.x)>12||Math.abs((y+v)/2-note.y)>12)continue;
      if(Math.abs(x-u)>0.1&&Math.abs(y-v)>0.1)continue;
      candidates.set([Math.min(x,u),Math.min(y,v),Math.max(x,u),Math.max(y,v)].join(','),Math.hypot(x-u,y-v)*scale);
    }
    result.push({ref:note.ref,mm,error:candidates.size===1?Math.abs([...candidates.values()][0]!-mm):null});
    if(result.length>=500)break;
  }
  return result;
}
export function inspectMeasurements(model:CoordinatedBuilding,floorId:string,scan:PlanRead){
  const floor=model.floors.find(f=>f.floorId===floorId);
  if(!floor||floor.mappingVersion!==scan.revision||floor.calibrationId!==scan.calibration)return null;
  const identifiers=new Map<string,Set<string>>();
  for(const o of floor.objects)for(const name of [o.object.id,o.object.label]){
    if(!name)continue;
    const id=name.trim().toUpperCase();
    if(!identifiers.has(id))identifiers.set(id,new Set());
    identifiers.get(id)!.add(o.key);
  }
  type Reading={mm:number;ref:string;key?:string;field:string;note:Annotation};
  const groups=new Map<string,Reading[]>();
  const ambiguous:{note:Annotation;keys:string[];field:string;mm:number|null}[]=[];
  for(const note of scan.notes){
    const level=levelNote(note.text);
    let key:string|undefined,field='Absolute Z',mm=level.mm;
    if(level.datum!=='FFE'){
      const m=/^(.{1,120}?)\s+(?:Z\s*#?(\d+)(?=\s|[:=])|PAD(?:DING)?\s+([XYZ]))\s*[:=]?\s*(.+)$/i.exec(note.text.trim());
      if(!m){
        if(/\b(FFE|FINISHED FLOOR ELEVATION|PADDING|PAD|Z\s*#?\d+)\b/i.test(note.text))
          ambiguous.push({note,keys:[],field,mm:null});
        continue;
      }
      const names=identifiers.get(m[1]!.toUpperCase());
      field=m[2]?'Z '+Number(m[2]):'Padding '+m[3]!.toUpperCase();
      mm=millimetres(m[4]!);
      if(names?.size!==1||mm===null){
        ambiguous.push({note,keys:[...(names??[])],field,mm});
        continue;
      }
      key=[...names][0]!;
    }
    if(mm===null)continue;
    const id=JSON.stringify([key,field]);
    if(!groups.has(id))groups.set(id,[]);
    const group=groups.get(id)!;
    if(!group.some(r=>r.mm===mm))group.push({key,field,mm,ref:note.ref,note});
  }
  const saved=new Map(model.coordination.draft.elevations.map(e=>[e.key,e]));
  const matches=[...groups.values()].map(rows=>{
    const r=rows[0]!,entry=r.key?saved.get(r.key):undefined;
    const prior=!r.key?model.coordination.draft.datums.find(d=>d.floorId===floorId)?.evidence:
      r.field.startsWith('Z ')?entry?.vertices[Number(r.field.slice(2))-1]:
      entry?.envelope?.padding['XYZ'.indexOf(r.field.slice(-1))];
    const values=[...new Set(rows.map(x=>x.mm))];
    if(prior)values.push(prior.valueMm,prior.checkMm);
    const spread=Math.max(...values)-Math.min(...values);
    const conflict=spread>band;
    const sameSource=prior&&[prior.source,prior.checkSource].some(v=>sameEvidence(v,scan.source));
    return {...r,rows,conflict,spread,sameSource,matched:!!prior&&!sameSource&&!conflict&&rows.length===1,unique:rows.length===1};
  });
  return {matches,ambiguous};
}
export function measurementMatches(...args:Parameters<typeof inspectMeasurements>){
  return inspectMeasurements(...args)?.matches??null;
}
export function sameEvidence(a:string,b:string){
  const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
  const hash=(s:string):string[]=>s.toLowerCase().match(/[a-f0-9]{64}/g)??[];
  return normalize(a)===normalize(b)||hash(a).some(h=>hash(b).includes(h));
}

type Found={sheetNumber?:string;previewHash?:string;key?:string;field:string;mm:number;note:Annotation;source:string;title:string};
export function crossSheet(model:CoordinatedBuilding,floorId:string,plans:PlanRead[]){
  const groups=new Map<string,Found[]>(),unclear=new Set<string>(),blocked=new Set<string>();
  const identity=(key:string|undefined,field:string)=>JSON.stringify([key,field]);
  for(const plan of plans){
    const review=inspectMeasurements(model,floorId,plan);
    if(!review)return [];
    for(const a of review.ambiguous){
      if(a.keys.length>1)for(const key of a.keys)blocked.add(identity(key,a.field));
      else if(a.keys.length===1||a.field==='Absolute Z')unclear.add(identity(a.keys[0],a.field));
    }
    for(const match of review.matches){
      const id=identity(match.key,match.field);
      if(match.conflict||!match.unique)blocked.add(id);
      const list=groups.get(id)??[];
      for(const row of match.rows){
        if(list.some(x=>x.source===plan.source&&x.note.ref===row.note.ref&&x.mm===row.mm))continue;
        list.push({...row,previewHash:plan.previewHash,sheetNumber:plan.sheetNumber,source:plan.source,title:plan.sheetTitle??plan.source});
        if(row.note.confidence!==undefined)unclear.add(id);
      }
      groups.set(id,list);
    }
  }
  return [...groups].map(([id,list])=>{
    const {key,field}=list[0]!;
    const spread=Math.max(...list.map(r=>r.mm))-Math.min(...list.map(r=>r.mm));
    const conflict=spread>band||blocked.has(id);
    const trusted=list.filter(r=>r.note.confidence===undefined||r.note.confidence>=90)
      .sort((a,b)=>(b.note.confidence??101)-(a.note.confidence??101));
    const first=trusted[0];
    const second=first&&trusted.find(r=>!sameEvidence(first.source,r.source)&&
      (!first.previewHash||first.previewHash!==r.previewHash)&&
      (!first.sheetNumber||first.sheetNumber!==r.sheetNumber)&&
      (first.note.confidence===undefined||r.note.confidence===undefined));
    const proof=!conflict&&first&&second?{
      valueMm:first.mm,checkMm:second.mm,
      source:first.source+' · annotation '+first.note.ref,
      checkSource:second.source+' · annotation '+second.note.ref
    }:undefined;
    return {key,field,proof,conflict,spread,list,ocr:unclear.has(id)};
  });
}
