import {useEffect,useEffectEvent,useRef,useState} from 'react';
import {projectFlow,type FlowFacts} from '../../../src/domain/project-flow.ts';
import {useLoad} from './api.ts';
import {Architecture} from './architecture.tsx';
import {draftKey} from './auto-draw.ts';
import {BuildingPage} from './building.tsx';
import {DrawingEditor} from './drawing-editor.tsx';
import {FloorSetup} from './floor-setup.tsx';
import {PlanSets} from './plans.tsx';
import {drawingsSaved} from './generate-view.ts';
import {OneScreen} from './one-screen.tsx';
import {inBuildingOrder} from './progress.ts';
import {LoadState,floorSetup,type ProjectDetails} from './projects.tsx';
import {ExportPage,ReviewPage} from './review-export.tsx';
import {ScheduleView} from './riser-schedule.tsx';
import {Icon,ProjectBar,Shell,type ProjectTab,type Props} from './shell.tsx';
import './project-detail.css';

export type ProjectView='setup'|'draft'|'revisions'|'plans'|undefined;
const queryTabs:Record<string,ProjectTab>={drafting:'Generate',risers:'Riser schedule',review:'Review',export:'Export',plans:'Plans',floors:'Check floors'};

export function ProjectHome({id,view,floorId,...props}:Props&{id:string;view:ProjectView;floorId?:string|undefined}){
  const base='/projects/'+encodeURIComponent(id);
  const state=useLoad<ProjectDetails>(base,true);
  const upload=useRef<HTMLDialogElement>(null);
  const [drawer,setDrawer]=useState(false);
  const details=state.data;
  const facts=useLoad<FlowFacts[]>('/project-flow?project='+encodeURIComponent(id),true);
  const refresh=useEffectEvent(()=>facts.reload());
  useEffect(()=>{
    const listen=()=>refresh();
    window.addEventListener(drawingsSaved,listen);
    return ()=>window.removeEventListener(drawingsSaved,listen);
  },[]);
  const query=new URLSearchParams(location.search);
  // Links to a review sent before Review and Export were separate pages still open it.
  const tab:ProjectTab=view==='plans'?'Plans':view==='revisions'||query.has('generated')?'Review':view?'Check floors':queryTabs[query.get('tab')??'']??'Check floors';
  const known=facts.data?.[0],floors=inBuildingOrder(details?.floors??[]);
  const flow=details&&known?projectFlow(known,floors):undefined;
  // A project with a DWG, or with nothing in it yet, lives on one screen. PDF plans are drawn by hand, step by step.
  const single=!!known&&(!!known.sheets.length||known.plans.some(p=>/\.dwg$/i.test(p.name))||!known.plans.length&&!floors.length);
  const wanted=query.get('generated')??(query.has('sheet')&&query.has('viewport')&&query.get('tab')==='review'?query.get('sheet')+'|'+query.get('viewport'):undefined);
  const home=single&&!view&&(!query.has('tab')||!!wanted&&known.drafts.some(d=>d.submissionId===wanted||draftKey(d)===wanted));
  const manual=floors.find(f=>floorSetup(f)==='Ready');
  const floor=details?.floors.find(f=>f.id===floorId);
  const missing=details&&floorId&&!floor;
  if(view==='draft'&&details&&floor)return <Shell {...props} section="projects" bare footer={false} className="project-dashboard editing">
    {props.error&&<p role="alert" className="error">{props.error}</p>}
    <DrawingEditor projectId={id} floorId={floor.id} project={details.project} floors={floors}
      sharedAnchor={floor.linkedSheet&&details.floors.some(f=>f.id!==floor.id&&f.linkedSheet===floor.linkedSheet)?floor.anchor??null:null}/>
  </Shell>;
  if(home&&details)return <Shell {...props} section="projects" footer={false} className="project-dashboard"
    project={<ProjectBar id={id} name={details.project.name} code={details.project.code} single="home" editor={manual&&base+'/floors/'+manual.id+'/draft'}/>}>
    {props.error&&<p role="alert" className="error">{props.error}</p>}
    <OneScreen details={details} facts={known} actor={props.actor} focus={wanted} reload={()=>{state.reload();facts.reload()}}/>
  </Shell>;
  const split=!missing&&(tab==='Plans'||view==='setup');
  return <Shell {...props} section="projects" footer={!split} className={'project-dashboard'+(split?' split-page':'')}
    project={<ProjectBar id={id} name={details?.project.name} code={details?.project.code} current={tab} flow={single?undefined:flow} single={single?'tools':undefined} editor={manual&&base+'/floors/'+manual.id+'/draft'}>
      {tab==='Plans'&&details&&<><button className="secondary narrow-only" aria-expanded={drawer} onClick={()=>setDrawer(!drawer)}>Sheets</button>
        <button aria-label="Upload plans" onClick={()=>upload.current?.showModal()}><Icon k="upload"/>Add plans</button></>}
    </ProjectBar>}>
    {props.error&&<p role="alert" className="error">{props.error}</p>}
    {!details||!known&&!facts.error&&!view&&!query.has('tab')?<main id="main-content"><LoadState {...state}/></main>:
      missing?<main id="main-content"><p role="alert">Floor was not found.</p></main>:
      floor&&view==='setup'?<FloorSetup key={floor.id} base={base} floor={floor} floors={floors} reloadProject={state.reload}/>:
      tab==='Review'||tab==='Export'?!known?<main id="main-content"><LoadState {...facts}/></main>:
        tab==='Review'?<ReviewPage key={floorId??''} projectId={id} floors={floors} floorId={floorId} facts={known} reload={facts.reload}/>:<ExportPage projectId={id} floors={floors} facts={known}/>:
      tab==='Plans'?<main id="main-content"><PlanSets id={id} project={details.project} floors={details.floors} refreshProject={()=>{state.reload();facts.reload()}} drawer={drawer} close={()=>setDrawer(false)} upload={upload}/></main>:
      tab==='Generate'?<main id="main-content" className="auto-drafting">
        <div className="page-head"><div><h1>Generate</h1><p>Draw all four trades for the whole building, or one floor at a time. Drawings are saved and show in Review.</p></div></div>
        <Architecture key={id} projectId={id} guided floors={floors}/></main>:
      tab==='Riser schedule'?<main id="main-content" className="schedule-page"><ScheduleView projectId={id}/></main>:
      <BuildingPage details={details} actor={props.actor} facts={known} now={flow?.next.floorId} reload={()=>{state.reload();facts.reload()}}/>}
  </Shell>;
}
