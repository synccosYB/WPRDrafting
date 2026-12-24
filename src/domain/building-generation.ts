import {engineeringReview} from './engineering-review.ts';
import {checkpointPasses,minimumAcceptancePoints} from './plan-acceptance.ts';
import {coordinationStatus} from './route-coordination.ts';
import {disciplines,type Grid,type Sheet} from './architecture.ts';
import type {DraftPackage} from './trade-drawing.ts';
import {gridToleranceMm} from './grid-alignment.ts';

// Only normalize a single explicit floor label. Never expand a typical-floor
// range or infer a floor from the sheet number.
export function floorLabel(value:string){
  const name=value.trim().toUpperCase().replace(/\s+/g,' ');
  const numeric=/^(?:(?:FLOOR|LEVEL) )?(\d+)(?:ST|ND|RD|TH)?(?: (?:FLOOR|LEVEL))?(?: PLAN)?$/.exec(name);
  return numeric?'FLOOR '+Number(numeric[1]):name;
}

export function viewGrids(grids:Grid[],titles:string[],index:number){
  if(titles.length===1&&grids.length<=1)return grids;
  const title=floorLabel(titles[index]??'');
  if(!title||titles.filter(t=>floorLabel(t)===title).length!==1)return [];
  const matches=grids.filter(g=>floorLabel(g.name)===title);
  return matches.length===1?matches:[];
}

export type BuildingFloor={id:string;name:string;linkedSheet:string|null};
export type ViewInfo={primary?:boolean;dimensions?:number;walls?:number;viewport?:string;title?:string};
export const sourceKey=(s:Sheet)=>JSON.stringify([s.sha,s.layout]);

// Prefer a linked copy over a repeated upload. Keep independent mappings
// visible so a duplicate can never silently take another floor's place.
export function buildingSources(sheets:Sheet[],floors:BuildingFloor[]){
  const groups=new Map<string,Sheet[]>();
  for(const sheet of sheets){
    const key=sourceKey(sheet);
    const rows=groups.get(key)??[];
    rows.push(sheet);
    groups.set(key,rows);
  }
  const linked=new Set(floors.map(f=>f.linkedSheet));
  return [...groups.values()].map(rows=>{
    const assigned=rows.filter(s=>linked.has(s.id));
    return {sheet:assigned[0]??rows[0]!,copies:rows.length-1,ambiguous:assigned.length>1};
  });
}

export function describeDraft(set:DraftPackage){
  if(set.drawings.length!==disciplines.length||!Number.isInteger(set.checked)||set.checked<minimumAcceptancePoints||!checkpointPasses(set.maxError))throw Error('Recheck three dimensions within '+gridToleranceMm+' mm.');
  const missing=disciplines.filter((_,i)=>!set.drawings[i]);
  return {audit:engineeringReview(set),design:set.design?.message,count:disciplines.length-missing.length,missing,revision:set.revision,
    coordinationStatus:coordinationStatus(set.coordination),conflicts:set.coordination.contacts.length,incomplete:set.coordination.incomplete,
    paths:set.drawings.reduce((n,d)=>n+(d?.plan.checks.length??0),0),
    calculated:set.schedule?.filter(s=>s.calculated).length??0,engineering:set.schedule?.filter(s=>s.checks.length).length??0};
}

// Keep secondary details available for inspection, but do not count them as floors.
export function resolvePlanViews<T extends {title?:string;viewport?:string;walls:unknown[];building?:{checks:unknown[]}}>(
  views:T[],linked:string[],sheetFloor:string){
  const candidates=views.filter(v=>v.viewport&&v.walls.length&&(v.building?.checks.length??0)>=3);
  const primary=candidates[0];
  const name=linked[0]?.trim();
  if(!primary||candidates.length!==1||linked.length!==1||!name||
     views.some(v=>v.title&&v!==primary)||views.some(v=>v!==primary&&v.building?.checks.length)||
     views.filter(v=>v.viewport===primary.viewport).length!==1||
     (sheetFloor!=='Floor unresolved'&&floorLabel(sheetFloor)!==floorLabel(name)))return views;
  if(primary.title&&floorLabel(primary.title)!==floorLabel(name))return views;
  if(!primary.title)primary.title=name;
  return [primary];
}
