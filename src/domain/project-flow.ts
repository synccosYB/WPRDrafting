import type {Sheet} from './architecture.ts';
import {buildingSources} from './building-generation.ts';
import {setupGuide} from './guided-setup.ts';
import type {ReviewStatus} from './review.ts';

/** The one path through a project. Every page shows these steps in this order. */
export const flowSteps=['Plans','Check floors','Generate','Review','Export'] as const;
export type FlowStep=typeof flowSteps[number];
/** A floor's saved generated drawings and where the review of that exact version stands. */
export type FlowDraft={sheetId:string;viewport:string;title:string;/** Trades that were drawn. */trades:string[];status:ReviewStatus;submissionId:string|null};
export type FlowFacts={projectId:string;plans:{id:string;name:string}[];sheets:Sheet[];drafts:FlowDraft[]};
export type FlowFloor={id:string;name:string;linkedSheet:string|null;detailsConfirmed:boolean;calibrated:boolean;number:number|null;reviewStatus:ReviewStatus};
export type NextAction={step:FlowStep;text:string;why:string;href:string;button:string;floorId?:string;other?:{text:string;href:string}};
export type Flow={next:NextAction;done:FlowStep[]};

export type FloorSetup='Sheet missing'|'Needs review'|'Needs calibration'|'Ready';
export function floorSetupState(f:FlowFloor):FloorSetup{
  return !f.linkedSheet?'Sheet missing':!f.detailsConfirmed?'Needs review':!f.calibrated?'Needs calibration':'Ready';
}
export function setupHref(projectId:string,f:FlowFloor){
  const state=floorSetupState(f);
  return '/projects/'+projectId+'/floors/'+f.id+'/setup'+(state==='Needs review'?'?step=2':state==='Needs calibration'?'?step=3':'');
}
export function draftHref(projectId:string,d:Pick<FlowDraft,'sheetId'|'viewport'|'submissionId'>){
  return '/projects/'+projectId+'?'+new URLSearchParams(d.submissionId?{tab:'review',generated:d.submissionId}:{tab:'review',sheet:d.sheetId,viewport:d.viewport});
}
/** Generated drawings speak for a floor before any drawing made by hand. */
export function floorReview(f:FlowFloor,drafts:readonly FlowDraft[]):{draft?:FlowDraft;status:ReviewStatus|null}{
  const own=f.linkedSheet?drafts.filter(d=>d.sheetId===f.linkedSheet):[];
  const draft=own.find(d=>d.title===f.name)??own[0];
  return draft?{draft,status:draft.status}:{status:f.number?f.reviewStatus:null};
}

/** DWG floor plans that nobody has tied to a floor yet, in sheet order. */
export function unconfirmedSheets(sheets:readonly Sheet[],floors:readonly {id:string;name:string;linkedSheet:string|null}[]):Sheet[]{
  const linked=new Set(floors.map(f=>f.linkedSheet));
  return buildingSources([...sheets],[...floors]).map(s=>s.sheet).filter(s=>!linked.has(s.id)||!s.confirmedFloor);
}

const lines=(n:number,one:string)=>n+' '+one+(n===1?'':'s');

/** Floors are expected lowest first. */
export function projectFlow(facts:FlowFacts,floors:readonly FlowFloor[]):Flow{
  const base='/projects/'+facts.projectId,done:FlowStep[]=[];
  const answer=(next:NextAction):Flow=>({next,done});
  const setup=(f:FlowFloor):NextAction=>{
    const state=floorSetupState(f);
    return {step:'Check floors',floorId:f.id,href:setupHref(facts.projectId,f),button:'Open '+f.name,
      ...(state==='Sheet missing'?{text:'Link a sheet to '+f.name,why:'This floor has no plan yet.'}:
        state==='Needs calibration'?{text:'Set the scale on '+f.name,why:'Lengths are only right once the scale is confirmed.'}:
        {text:'Check the details of '+f.name,why:'Confirm what was read from the sheet.'})};
  };
  const sources=buildingSources(facts.sheets,[...floors]);
  if(!facts.plans.length&&!sources.length&&!floors.some(f=>f.linkedSheet))
    return answer({step:'Plans',text:'Add the plans',why:'Upload the architect’s DWG. All four trades are drawn from it.',href:base+'/plans?upload=1',button:'Add plans'});

  if(!sources.length&&!facts.plans.some(p=>/\.dwg$/i.test(p.name))){
    if(!floors.length)return answer({step:'Plans',text:'Add the architect’s DWG',
      why:'This project only has PDF plans. Drawings can only be generated from a DWG, so ask the architect for it.',
      href:base+'/plans?upload=1',button:'Add the DWG',other:{text:'Draw by hand from the PDF',href:base+'/plans'}});
    return byHand();
  }
  if(!sources.length||sources.some(s=>s.ambiguous)){
    const guide=setupGuide(facts.sheets,[...floors],facts.plans);
    return answer({step:'Plans',text:guide.title,why:guide.text,href:base+guide.href,button:'Open plans'});
  }
  done.push('Plans');
  // Generated drawings take their scale from the DWG. They only need to know which floor each sheet shows.
  // Floor details, calibration and the building grid belong to drawing by hand and risers.
  const waiting=unconfirmedSheets(facts.sheets,floors).length;
  if(waiting)return answer({step:'Check floors',text:'Confirm the floors',why:lines(waiting,'sheet')+' in the DWG '+(waiting===1?'needs':'need')+' a floor name.',href:base+'?tab=floors',button:'Confirm the floors'});
  const ids=new Set(sources.map(s=>s.sheet.id));
  done.push('Check floors');

  const drafts=facts.drafts.filter(d=>ids.has(d.sheetId));
  const returned=drafts.find(d=>d.status==='rejected');
  if(returned)return answer({step:'Review',text:'Read the notes on '+returned.title,why:'The reviewer sent these drawings back.',href:draftHref(facts.projectId,returned),button:'Read the notes'});
  const drawn=new Set(drafts.map(d=>d.sheetId)).size;
  if(drawn<ids.size)return answer({step:'Generate',href:base+'?tab=drafting',button:'Generate',
    text:drawn?'Generate the remaining plans':'Generate the drawings',
    why:drawn?drawn+' of '+lines(ids.size,'plan')+' drawn so far.':'Plumbing, mechanical, electrical and sprinkler sheets for '+lines(ids.size,'plan')+'.'});
  done.push('Generate');
  const unsent=drafts.find(d=>d.status==='draft');
  if(unsent)return answer({step:'Review',text:'Check '+unsent.title+' and send it for review',why:drafts.filter(d=>d.status==='draft').length+' of '+drafts.length+' not sent yet.',href:draftHref(facts.projectId,unsent),button:'Open the drawings'});
  const sent=drafts.find(d=>d.status==='submitted');
  if(sent)return answer({step:'Review',text:sent.title+' is waiting for review',why:'A reviewer other than the sender has to approve it.',href:draftHref(facts.projectId,sent),button:'Open the review'});
  done.push('Review');
  return answer({step:'Export',text:'Export the drawing set',why:'Every generated floor is approved.',href:base+'?tab=export',button:'Export'});

  /** PDF plans: every floor is drawn in the editor and reviewed as a saved revision. */
  function byHand():Flow{
    const revision=(f:FlowFloor)=>base+'/floors/'+f.id+'/revisions?revision='+f.number;
    const unlinked=floors.find(f=>f.linkedSheet&&floorSetupState(f)!=='Ready')??floors.find(f=>!f.linkedSheet);
    if(unlinked){
      if(unlinked.linkedSheet)done.push('Plans');
      return answer(setup(unlinked));
    }
    done.push('Plans','Check floors');
    const back=floors.find(f=>f.number&&f.reviewStatus==='rejected');
    if(back)return answer({step:'Review',floorId:back.id,text:'Read the notes on '+back.name,why:'The reviewer sent this drawing back.',href:revision(back),button:'Read the notes'});
    const empty=floors.find(f=>!f.number);
    if(empty)return answer({step:'Generate',floorId:empty.id,text:'Draw '+empty.name+' by hand',why:'This project only has PDF plans. To generate drawings instead, add the architect’s DWG.',
      href:base+'/floors/'+empty.id+'/draft',button:'Open the editor',other:{text:'Add the DWG',href:base+'/plans?upload=1'}});
    done.push('Generate');
    const draft=floors.find(f=>f.reviewStatus==='draft');
    if(draft)return answer({step:'Review',floorId:draft.id,text:'Send '+draft.name+' for review',why:'The drawing is saved but nobody has checked it.',href:revision(draft),button:'Open the drawing'});
    const sent=floors.find(f=>f.reviewStatus==='submitted');
    if(sent)return answer({step:'Review',floorId:sent.id,text:sent.name+' is waiting for review',why:'A reviewer has to approve it.',href:revision(sent),button:'Open the review'});
    done.push('Review');
    return answer({step:'Export',text:'Export the drawing set',why:'Every floor is approved.',href:base+'?tab=export',button:'Export'});
  }
}
