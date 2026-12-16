import { effectiveLayout, riserLoad } from './risers.ts';
import type { RiserDraft, RiserSystem } from './risers.ts';
import { compareFloorNames } from './sheet-order.ts';

export type ScheduleFloor={id:string;name:string};
export type ScheduleLine={floorId:string;floor:string;name:string;system:RiserSystem;zone:string;pair:string|null;fixtures:number;cold:number|null;hot:number|null;missing:string[];feed:string|null;confirmed:boolean};
export type ScheduleRow={id:string;name:string;pair:string;system:string;zone:string;floors:ScheduleLine[];fixtures:number;cold:number|null;hot:number|null;issues:string[]};
export type RiserSchedule={version:number;rows:ScheduleRow[];totals:{risers:number;fixtures:number;cold:number|null;hot:number|null;hwr:number};issues:string[]};
const total=(values:(number|null)[])=>values.some(v=>v===null)?null:Math.round(values.reduce<number>((sum,v)=>sum+(v??0),0)*100)/100;
const distinct=(values:string[])=>[...new Set(values)].join(' / ');
export function riserSchedule(draft:RiserDraft,floors:readonly ScheduleFloor[],version:number):RiserSchedule {
  const groups=new Map<string,ScheduleLine[]>();
  let physical=0;
  for(const floor of [...floors].sort(compareFloorNames)){
    const layout=effectiveLayout(draft,floor.id);
    const tags=new Set<string>();
    for(const r of layout.risers){
      const load=riserLoad(draft,layout,r.id);
      for(const fixture of load.fixtures)tags.add(fixture.tag.trim().toLowerCase());
      const paired=layout.risers.find(other=>other.id!==r.id&&r.pair&&r.pair===other.pair)??draft.layouts.flatMap(l=>l.risers).find(other=>other.id!==r.id&&r.pair&&r.pair===other.pair);
      const line:ScheduleLine={floorId:floor.id,floor:floor.name,name:r.name,system:r.system,zone:r.zone,pair:paired?.name??null,fixtures:load.count,cold:r.system==='Cold'?(load.missing.length?null:load.cold):0,hot:r.system==='Hot'?(load.missing.length?null:load.hot):0,missing:load.missing,feed:draft.feeds.find(feed=>feed.floorId===floor.id&&feed.riserId===r.id)?.pipeId??null,confirmed:r.confirmed};
      if(r.system==='HWR'){line.cold=null;line.hot=null;}
      groups.set(r.id,[...(groups.get(r.id)??[]),line]);
    }
    physical+=tags.size;
  }
  const rows=[...groups].map(([id,lines]):ScheduleRow=>{
    const systems=distinct(lines.map(l=>l.system)),zones=distinct(lines.map(l=>l.zone)),name=distinct(lines.map(l=>l.name)),pair=distinct(lines.map(l=>l.pair??'—'));
    const issues:string[]=[];
    if(new Set(lines.map(l=>[l.name,l.system,l.zone,l.pair].join('|'))).size>1)issues.push('Riser properties differ across floors');
    if(lines.some(l=>!l.feed))issues.push('Supply connection missing');
    if(lines.some(l=>!l.confirmed))issues.push('Placement not confirmed');
    const missing=distinct(lines.flatMap(l=>l.missing));if(missing)issues.push('Missing fixture-unit values: '+missing);
    if(lines.some(l=>l.system==='HWR'))issues.push('HWR load excluded; engineering review required');
    return {id,name,pair,system:systems,zone:zones,floors:lines,fixtures:lines.reduce((sum,l)=>sum+l.fixtures,0),cold:lines.every(l=>l.system==='HWR')?null:total(lines.filter(l=>l.system!=='HWR').map(l=>l.cold)),hot:lines.every(l=>l.system==='HWR')?null:total(lines.filter(l=>l.system!=='HWR').map(l=>l.hot)),issues};
  }).sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true})||a.id.localeCompare(b.id));
  const all=rows.flatMap(r=>r.floors);
  const issues=distinct(rows.flatMap(r=>r.issues));
  return {version,rows,totals:{risers:rows.length,fixtures:physical,cold:total(all.filter(l=>l.system!=='HWR').map(l=>l.cold)),hot:total(all.filter(l=>l.system!=='HWR').map(l=>l.hot)),hwr:rows.filter(r=>r.floors.some(l=>l.system==='HWR')).length},issues:issues?rows.flatMap(r=>r.issues).filter((x,i,a)=>a.indexOf(x)===i):[]};
}
