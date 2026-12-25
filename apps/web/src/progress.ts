import {compareFloorNames} from '../../../src/domain/sheet-order.ts';
import {floorReview,setupHref,type FlowDraft} from '../../../src/domain/project-flow.ts';
import {floorSetup,type ProjectDetails} from './projects.tsx';

export type ProgressFloor=ProjectDetails['floors'][number];

/** Lowest floor first. */
export function inBuildingOrder<T extends {name:string}>(floors:readonly T[]){return [...floors].sort(compareFloorNames)}

export type FloorStage='approved'|'drafting'|'setup'|'none';
export function floorStage(floor:ProgressFloor,drafts:readonly FlowDraft[]=[]):FloorStage{
  if(!floor.linkedSheet)return 'none';
  const {draft,status}=floorReview(floor,drafts);
  if(draft)return status==='approved'?'approved':'drafting';
  if(floorSetup(floor)!=='Ready')return 'setup';
  return status==='approved'?'approved':'drafting';
}
export const setupLink=(projectId:string,floor:ProgressFloor)=>setupHref(projectId,floor);
const when=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric'}),time=new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit'}),withYear=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
export function savedAt(value:string|number){
  const date=new Date(value),now=new Date(),yesterday=new Date(now);
  yesterday.setDate(now.getDate()-1);
  if(date.toDateString()===now.toDateString())return 'Today, '+time.format(date);
  if(date.toDateString()===yesterday.toDateString())return 'Yesterday';
  return (date.getFullYear()===now.getFullYear()?when:withYear).format(date);
}
