import {compareFloorNames} from '../../../src/domain/sheet-order.ts';
import {floorSetup,type ProjectDetails} from './projects.tsx';

export type ProgressFloor=ProjectDetails['floors'][number];
export type NextStep={text:string;href:string;floorId?:string};

/** Lowest floor first. */
export function inBuildingOrder<T extends {name:string}>(floors:readonly T[]){return [...floors].sort(compareFloorNames)}

export type FloorStage='approved'|'drafting'|'setup'|'none';
export function floorStage(floor:ProgressFloor):FloorStage{
  if(!floor.linkedSheet)return 'none';
  if(floorSetup(floor)!=='Ready')return 'setup';
  return floor.number&&floor.reviewStatus==='approved'?'approved':'drafting';
}
export function setupLink(projectId:string,floor:ProgressFloor){
  const setup=floorSetup(floor);
  return '/projects/'+projectId+'/floors/'+floor.id+'/setup'+(setup==='Needs review'?'?step=2':setup==='Needs calibration'?'?step=3':'');
}
/** The one thing that moves this project forward. */
export function nextStep(projectId:string,all:readonly ProgressFloor[]):NextStep{
  const floors=inBuildingOrder(all),base='/projects/'+projectId;
  const revision=(f:ProgressFloor)=>base+'/floors/'+f.id+'/revisions?revision='+f.number;
  if(!floors.length)return {text:'Add the plans',href:base+'/plans'};
  const pending=floors.find(f=>f.linkedSheet&&floorSetup(f)!=='Ready')??floors.find(f=>!f.linkedSheet);
  if(pending){
    const setup=floorSetup(pending);
    return {floorId:pending.id,href:setupLink(projectId,pending),
      text:setup==='Sheet missing'?'Link a sheet to '+pending.name:setup==='Needs calibration'?'Set the scale on '+pending.name:'Check the details of '+pending.name};
  }
  const returned=floors.find(f=>f.number&&f.reviewStatus==='rejected');
  if(returned)return {floorId:returned.id,href:revision(returned),text:'Read the notes on '+returned.name};
  const empty=floors.find(f=>!f.number);
  if(empty)return {floorId:empty.id,href:base+'/floors/'+empty.id+'/draft',text:'Draw '+empty.name};
  const draft=floors.find(f=>f.reviewStatus==='draft');
  if(draft)return {floorId:draft.id,href:revision(draft),text:'Send '+draft.name+' for review'};
  const waiting=floors.find(f=>f.reviewStatus==='submitted');
  if(waiting)return {floorId:waiting.id,href:revision(waiting),text:waiting.name+' is waiting for review'};
  return {text:'Export the drawing set',href:base+'?tab=export'};
}
const when=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric'}),time=new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit'}),withYear=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
export function savedAt(value:string|number){
  const date=new Date(value),now=new Date(),yesterday=new Date(now);
  yesterday.setDate(now.getDate()-1);
  if(date.toDateString()===now.toDateString())return 'Today, '+time.format(date);
  if(date.toDateString()===yesterday.toDateString())return 'Yesterday';
  return (date.getFullYear()===now.getFullYear()?when:withYear).format(date);
}
