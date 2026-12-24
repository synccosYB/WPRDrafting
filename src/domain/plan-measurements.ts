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
export type Annotation={text:string;ref:string;x?:number;y?:number};
export type Dimension={ref:string;mm:number;error:number|null};
export type PlanRead={source:string;revision:number;calibration:number;notes:Annotation[];dimensions:Dimension[]};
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
export function measurementMatches(model:CoordinatedBuilding,floorId:string,scan:PlanRead){
  const floor=model.floors.find(f=>f.floorId===floorId);
  if(!floor||floor.mappingVersion!==scan.revision||floor.calibrationId!==scan.calibration)return null;
  const identifiers=new Map<string,Set<string>>();
  for(const o of floor.objects)for(const name of [o.object.id,o.object.label]){
    if(!name)continue;
    const id=name.trim().toUpperCase();
    if(!identifiers.has(id))identifiers.set(id,new Set());
    identifiers.get(id)!.add(o.key);
  }
  const groups=new Map<string,{mm:number;ref:string;key?:string;field:string}[]>();
  for(const note of scan.notes){
    const level=levelNote(note.text);
    let key:string|undefined,field='Absolute Z',mm=level.mm;
    if(level.datum!=='FFE'){
      const m=/^(.{1,120}?)\s+(?:Z\s*#?(\d+)|PAD(?:DING)?\s+([XYZ]))\s*[:=]?\s*(.+)$/i.exec(note.text.trim());
      if(!m)continue;
      const names=identifiers.get(m[1]!.toUpperCase());
      if(names?.size!==1)continue;
      key=[...names][0]!;
      field=m[2]?'Z '+Number(m[2]):'Padding '+m[3]!.toUpperCase();
      mm=millimetres(m[4]!);
    }
    if(mm===null)continue;
    const id=JSON.stringify([key,field]);
    if(!groups.has(id))groups.set(id,[]);
    groups.get(id)!.push({key,field,mm,ref:note.ref});
  }
  const saved=new Map(model.coordination.draft.elevations.map(e=>[e.key,e]));
  return [...groups.values()].map(rows=>{
    const r=rows[0]!,entry=r.key?saved.get(r.key):undefined;
    const prior=!r.key?model.coordination.draft.datums.find(d=>d.floorId===floorId)?.evidence:
      r.field.startsWith('Z ')?entry?.vertices[Number(r.field.slice(2))-1]:
      entry?.envelope?.padding['XYZ'.indexOf(r.field.slice(-1))];
    const values=[...new Set(rows.map(x=>x.mm))];
    if(prior)values.push(prior.valueMm,prior.checkMm);
    const spread=Math.max(...values)-Math.min(...values);
    const conflict=spread>band;
    return {...r,conflict,spread,matched:!!prior&&!conflict,unique:new Set(rows.map(x=>x.mm)).size===1};
  });
}
