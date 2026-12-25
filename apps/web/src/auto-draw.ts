import {useEffect,useRef,useState} from 'react';
import type {Sheet} from '../../../src/domain/architecture.ts';
import {buildingSources,floorLabel,sourceKey} from '../../../src/domain/building-generation.ts';
import type {Register} from '../../../src/domain/clarifications.ts';
import {unconfirmedSheets,type FlowDraft,type FlowFacts} from '../../../src/domain/project-flow.ts';
import {detectedFloors} from '../../../src/domain/detected-floors.ts';
import type {DraftPackage} from '../../../src/domain/trade-drawing.ts';
import {viewMatcher} from '../../../src/domain/view-match.ts';
import {api} from './api.ts';
import type {Manifest} from './building-run.tsx';
import {confirmFloor,readRows,tidy,type FloorRow} from './confirm-floors.tsx';
import {generateView,recover} from './generate-view.ts';
import type {PlanIndex} from './plans.tsx';
import type {ProjectDetails} from './projects.tsx';

/** The exact version of one drawn floor, with what is still open on it. */
export type FloorWork={source:string;version:number;primary:boolean;register:Register;set:DraftPackage};
export type Failure={label:string;reason:string;sheetId:string;viewport?:string};
export type Step={name:string;detail?:string;state:'done'|'now'|'next'};
export const draftKey=(d:Pick<FlowDraft,'sheetId'|'viewport'>)=>d.sheetId+'|'+d.viewport;
const text=(e:unknown)=>e instanceof Error?e.message:'Something went wrong. Try again.';

// A dropped DWG draws by itself, and carries on after a reload or a closed page. Older projects wait for a click.
const pendingKey=(id:string)=>'wpr-draw:'+id;
export function askToDraw(id:string){try{localStorage.setItem(pendingKey(id),'1')}catch{/* The project then shows a Draw button. */}}
const asked=(id:string)=>{try{return localStorage.getItem(pendingKey(id))==='1'}catch{return false}};
const settled=(id:string)=>{try{localStorage.removeItem(pendingKey(id))}catch{/* Nothing was saved. */}};

const otherPlan=/\b(?:CEILING|RCP|SITE|PLOT|ENLARGED|PARTIAL|DETAILS?|FRAMING|FOUNDATION|DEMO(?:LITION)?|KEY|SAFETY|EGRESS|FINISH|FURNITURE|SCHEDULE|LANDSCAPE)\b/i;
/** Pages titled as a plan whose floor was not recognized. Without this a missed floor would go unnoticed. */
async function unplacedPlans(base:string,facts:FlowFacts):Promise<FloorRow[]>{
  const sets=facts.plans.filter(p=>/\.dwg$/i.test(p.name));
  const found=await Promise.all(sets.map(async set=>{
    const index=await api<PlanIndex>(base+'/plan-sets/'+set.id+'/sheets');
    return index.sheets.filter(p=>p.purpose==='unknown'&&!p.reviewedAt&&!p.excludedFromDrafting&&/\bPLAN\b/i.test(p.title??'')&&!otherPlan.test(p.title??'')).map((page):FloorRow=>{
      const names=detectedFloors(page.title??'').map(tidy);
      return {page,sheet:{id:page.id,setId:set.id,number:page.sheetNumber??'page '+page.page,page:page.page},path:base+'/plan-sets/'+set.id+'/sheets/'+page.page,plot:index.plotVersionId,linked:[],
        shared:names.length>1?names:[],suggested:names[0]??'',certain:!!names.length};
    });
  }));
  return found.flat();
}

/** Reads one saved floor again. Finished trades are reused, so nothing is drawn twice. */
async function openFloor(base:string,sheetId:string,viewport:string,signal:AbortSignal):Promise<FloorWork>{
  const url=base+'/architecture/'+encodeURIComponent(sheetId);
  const scan=await recover(signal,()=>{},attempt=>api<Manifest>(url+'?manifest=1',{signal:attempt,cache:'no-store'}));
  const primary=!!scan.views.find(v=>v.viewport===viewport)?.primary,version=primary?scan.version:0;
  return {source:scan.source,version,primary,register:scan.register,set:await generateView(url,scan.source,version,viewport,signal)};
}

export function useAutoDraw({details,facts,reload}:{details:ProjectDetails;facts:FlowFacts;reload:()=>void}){
  const id=details.project.id,base='/projects/'+id;
  const [steps,show]=useState<Step[]>([]),[running,run]=useState(false);
  const [questions,ask]=useState<FloorRow[]>([]),[failures,fail]=useState<Failure[]>([]);
  const [work,keep]=useState<Record<string,FloorWork>>({}),[unread,miss]=useState<Record<string,string>>({});
  const active=useRef<AbortController|null>(null),started=useRef(false);
  const waiting=unconfirmedSheets(facts.sheets,details.floors);
  const drawn=new Set(facts.drafts.map(d=>d.sheetId));
  const sources=buildingSources(facts.sheets,details.floors);
  const undrawn=sources.filter(s=>!drawn.has(s.sheet.id)).length;
  const remember=(key:string,value:FloorWork)=>keep(all=>({...all,[key]:value}));

  async function draw(only?:string){
    if(active.current)return;
    const controller=new AbortController(),{signal}=controller;
    active.current=controller;
    run(true);fail([]);ask([]);
    const list:Step[]=[{name:'Read the DWG',detail:facts.plans.filter(p=>/\.dwg$/i.test(p.name)).map(p=>p.name).join(', '),state:'done'},{name:'Find the floors',state:'now'}];
    const say=()=>{if(!signal.aborted)show(list.map(s=>({...s})))};
    const failed:Failure[]=[];
    say();
    try{
      // Always start from what is saved now. The page may be behind.
      const latest=()=>Promise.all([api<ProjectDetails>(base,{signal}),api<FlowFacts[]>('/project-flow?project='+encodeURIComponent(id),{signal})]);
      const [before,[saved]]=await latest(),unnamed=saved?unconfirmedSheets(saved.sheets,before.floors):[];
      const rows=[...unnamed.length?await readRows(base,unnamed,before.floors):[],...saved?await unplacedPlans(base,saved):[]];
      const name=(r:FloorRow)=>floorLabel(r.suggested);
      const sure=rows.filter(r=>r.certain&&(r.linked.length||r.shared.length||rows.filter(o=>name(o)===name(r)).length===1&&
        !before.floors.some(f=>f.linkedSheet&&floorLabel(f.name)===name(r))));
      for(const row of sure)await confirmFloor(base,row,row.suggested,before.floors);
      const unsure=rows.filter(r=>!sure.includes(r));
      const [project,now]=await latest();
      const {floors}=project,sheets=now[0]?.sheets??[],done=new Set(now[0]?.drafts.map(d=>d.sheetId));
      ask(unsure);reload();
      const named=(s:Sheet)=>floors.filter(f=>f.linkedSheet===s.id).map(f=>f.name).join(' and ')||s.floor;
      const plans=buildingSources(sheets,floors).filter(s=>s.sheet.confirmedFloor);
      for(const s of plans.filter(p=>p.ambiguous))failed.push({label:named(s.sheet),sheetId:s.sheet.id,reason:'This sheet was added more than once, for different floors. Keep one copy.'});
      const todo=plans.filter(s=>!s.ambiguous&&(only?s.sheet.id===only:!done.has(s.sheet.id)));
      list[1]={name:'Found '+plans.length+(plans.length===1?' floor':' floors'),detail:plans.map(s=>named(s.sheet)).join(', '),state:'done'};
      list.push(...todo.map((s):Step=>({name:'Draw '+named(s.sheet),state:'next'})),{name:'Check the sizes',detail:'Against the architect’s dimensions',state:'next'});
      say();
      const matcher=viewMatcher(floors);
      for(const [i,{sheet}] of todo.entries()){
        const row=list[i+2]!,label=named(sheet),url=base+'/architecture/'+encodeURIComponent(sheet.id);
        const update=(change:Partial<Step>)=>{Object.assign(row,change);say()};
        update({name:'Drawing '+label,detail:'Reading the plan',state:'now'});
        let count=0;
        try{
          const scan=await recover(signal,()=>{},attempt=>api<Manifest>(url+'?manifest=1',{signal:attempt,cache:'no-store'}));
          if(sourceKey(scan.sheet)!==sourceKey(sheet))throw Error('The plan changed while it was being read. Try again.');
          if(!scan.views.length)failed.push({label,sheetId:sheet.id,reason:'No floor plan was found on this sheet.'});
          for(const view of matcher.match(sheet,scan.views)){
            const at=view.viewport?{viewport:view.viewport}:{};
            if(view.reason||!view.viewport){failed.push({label:scan.views.length>1?view.label:label,sheetId:sheet.id,...at,reason:view.reason??'No floor plan was found on this sheet.'});continue}
            const version=view.primary?scan.version:0;
            try{
              const set=await generateView(url,scan.source,version,view.viewport,signal,s=>update({detail:s.length>=4?'Putting the sheets together':s.length+' of 4 trades'}),()=>{},scan.register.canEdit);
              remember(draftKey({sheetId:sheet.id,viewport:view.viewport}),{source:scan.source,version,primary:view.primary,register:scan.register,set});
              count++;
            }catch(e){if(signal.aborted)return;failed.push({label,sheetId:sheet.id,...at,reason:text(e)})}
          }
        }catch(e){if(signal.aborted)return;failed.push({label,sheetId:sheet.id,reason:text(e)})}
        update(count?{name:'Drew '+label,detail:'',state:'done'}:{name:label+' could not be drawn',detail:'See why when this finishes',state:'done'});
      }
      if(signal.aborted)return;
      settled(id);
    }catch(e){if(!signal.aborted)failed.push({label:'This project',sheetId:'',reason:text(e)})}
    finally{
      if(active.current===controller)active.current=null;
      if(!signal.aborted){fail(failed);run(false);reload()}
    }
  }
  useEffect(()=>()=>active.current?.abort(),[]);
  useEffect(()=>{
    if(started.current||!asked(id))return;
    started.current=true;
    void draw();
  });

  // Until everything is sent, ask about plans whose floor is still unknown.
  const looking=!running&&!asked(id)&&(!facts.drafts.length||facts.drafts.some(d=>d.status==='draft')),plans=facts.plans.map(p=>p.id).join();
  useEffect(()=>{
    if(!looking||!plans)return;
    let current=true;
    unplacedPlans(base,facts).then(rows=>{if(current&&rows.length)ask(now=>[...now,...rows.filter(r=>!now.some(n=>n.sheet.id===r.sheet.id))])},()=>{/* The rest of the screen still works. */});
    return ()=>{current=false};
    // Only new files can bring new pages.
  },[base,looking,plans]);

  // Floors that are not sent yet: read what is still open on them.
  const next=running?undefined:facts.drafts.find(d=>d.status==='draft'&&!work[draftKey(d)]&&!unread[draftKey(d)]);
  const nextKey=next&&draftKey(next);
  useEffect(()=>{
    if(!next||!nextKey)return;
    const controller=new AbortController();
    openFloor(base,next.sheetId,next.viewport,controller.signal).then(
      value=>{if(!controller.signal.aborted)remember(nextKey,value)},
      (e:unknown)=>{if(!controller.signal.aborted)miss(all=>({...all,[nextKey]:text(e)}))});
    return ()=>controller.abort();
    // The key names the floor. A refreshed list must not restart the read.
  },[base,nextKey]);
  const forget=(key:string)=>{const drop=<T,>(all:Record<string,T>)=>Object.fromEntries(Object.entries(all).filter(([k])=>k!==key));keep(drop);miss(drop)};
  return {steps,running,questions,failures,work,unread,reading:!!next,waiting:waiting.length,undrawn,draw,remember,forget};
}
export type AutoDraw=ReturnType<typeof useAutoDraw>;
