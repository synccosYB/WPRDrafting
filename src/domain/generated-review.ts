import {disciplines,trades} from './architecture.ts';
import type {clarificationQueue} from './clarifications.ts';
import {engineeringReview} from './engineering-review.ts';
import {checkpointPasses,minimumAcceptancePoints} from './plan-acceptance.ts';
import type {ReviewStatus} from './review.ts';
import type {DraftPackage} from './trade-drawing.ts';

export type PackageSheet=ReturnType<typeof packageSheets>[number];
/** What the reviewer sees and what an approved download contains. Later generations never change it. */
export type GeneratedSnapshot={source:string;revision:number;maxError:number;checked:number;crossings:number;
  sheets:PackageSheet[];items:{name:string;details:string[]}[];/** Why the sender says this floor has no plumbing. */noPlumbing?:string;
  /** The sender's answer when returned drawings are sent again. */reply?:string;
  /** Printed dimensions over the 2 mm rule. */ warning?:string};
export type GeneratedRow={id:string;projectId:string;projectName:string;title:string;source:string;revision:number;
  submittedBy:string;date:string;status:ReviewStatus;current:boolean};
export type GeneratedDetail=GeneratedRow&{reason:string|null;reviewer:string|null;canDecide:boolean;maxError:number;checked:number;
  crossings:number;openItems:number;warning:string|null;noPlumbing:string|null;reply:string|null;
  sheetId:string;viewport:string;/** Returned, unchanged and not sent again yet. */canResend:boolean;/** Who else can approve. */approvers:string[];items:GeneratedSnapshot['items'];sheets:{id:string;trade:string;svg:string}[]};

export function packageSheets(set:DraftPackage,fingerprint:string){
  return set.drawings.flatMap(stage=>stage?[{id:stage.plan.sheetId,trade:stage.plan.trade,revision:set.revision,source:set.source,sha:set.sha,
    fingerprint,...(set.warning?{warning:set.warning.text}:{}),error:set.maxError,controls:set.controls,dxf:stage.plan.dxf,svg:stage.plan.svg,
    dimensions:stage.plan.dimensionRows,devices:stage.plan.devices}]:[]);
}

/** Only a floor where no plumbing was found can be sent without its plumbing sheet. */
const plumbingFound=(set:DraftPackage)=>!!set.drawings[0]||!!set.recognizedMarks?.some(m=>m.trade===trades[0]);

/** The first thing to finish before one floor's sheets can go to a reviewer. */
export function submissionBlocker(set:DraftPackage,queue:ReturnType<typeof clarificationQueue>,noPlumbing=''):string|null{
  if(noPlumbing&&plumbingFound(set))return 'This floor has plumbing, so it cannot be sent as a floor without it. Generate it again.';
  const missing=disciplines.filter((_,i)=>!set.drawings[i]&&!(i===0&&noPlumbing));
  if(missing.length)return 'Generate every sheet first. Missing: '+missing.join(', ')+'.';
  if(set.checked<minimumAcceptancePoints||!checkpointPasses(set.maxError))return 'Recheck three dimensions within 2 mm.';
  const open=queue.ready.length+queue.deferred;
  if(open)return 'Answer the '+open+' open '+(open===1?'question':'questions')+' on this floor, then generate again.';
  if(queue.waiting.length)return queue.waiting.length+' wall '+(queue.waiting.length===1?'opening is':'openings are')+' waiting for another reviewer.';
  if(queue.blocked.length)return queue.blocked.length+' wall '+(queue.blocked.length===1?'crossing has':'crossings have')+' no identifiable wall in the DWG. Check the source drawing.';
  return null;
}

export function generatedSnapshot(set:DraftPackage,fingerprint:string,noPlumbing=''):GeneratedSnapshot{
  const {groups}=engineeringReview(set);
  return {source:set.source,revision:set.revision,maxError:set.maxError,checked:set.checked,crossings:set.coordination.contacts.length,
    sheets:packageSheets(set,fingerprint),...(set.warning?{warning:set.warning.text}:{}),
    // As an open item it needs the reviewer's note and stays listed in the download.
    ...(noPlumbing?{noPlumbing,items:[{name:'No plumbing on this floor',details:['Sender: '+noPlumbing]},...groups.filter(g=>g.name!==disciplines[0])]}:{items:groups})};
}
export const openItems=(s:Pick<GeneratedSnapshot,'items'>)=>s.items.reduce((n,g)=>n+g.details.length,0);

/** Open items never disappear on approval. The reviewer has to say in writing why they are acceptable. */
export function decisionBlocker(decision:'approved'|'rejected',reason:string,items:number,current:boolean):string|null{
  if(decision==='rejected')return reason?null:'Enter a reason before returning these drawings.';
  if(!current)return 'A newer version of this floor was generated. Return this one and review the latest.';
  return items&&!reason?'Enter a note that covers the '+items+' open review items before approving.':null;
}
