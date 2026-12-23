import {useRef,useState} from 'react';
import {useLoad} from './api.ts';
import {Architecture} from './architecture.tsx';
import {BuildingPage} from './building.tsx';
import {DrawingEditor} from './drawing-editor.tsx';
import {FloorSetup} from './floor-setup.tsx';
import {PlanSets} from './plans.tsx';
import {inBuildingOrder} from './progress.ts';
import {LoadState,type ProjectDetails} from './projects.tsx';
import {ReviewExport} from './review-export.tsx';
import {ScheduleView} from './riser-schedule.tsx';
import {Icon,ProjectBar,Shell,type ProjectTab,type Props} from './shell.tsx';
import './project-detail.css';

export type ProjectView='setup'|'draft'|'revisions'|'plans'|undefined;
const queryTabs:Record<string,ProjectTab>={drafting:'Auto drafting',risers:'Riser schedule',export:'Review and export',plans:'Plans'};

export function ProjectHome({id,view,floorId,...props}:Props&{id:string;view:ProjectView;floorId?:string|undefined}){
  const base='/projects/'+encodeURIComponent(id);
  const state=useLoad<ProjectDetails>(base,true);
  const upload=useRef<HTMLDialogElement>(null);
  const [drawer,setDrawer]=useState(false);
  const details=state.data;
  const tab:ProjectTab=view==='plans'?'Plans':view==='revisions'?'Review and export':view?'Building':queryTabs[new URLSearchParams(location.search).get('tab')??'']??'Building';
  const floor=details?.floors.find(f=>f.id===floorId);
  const missing=details&&floorId&&!floor;
  if(view==='draft'&&details&&floor)return <Shell {...props} section="projects" bare footer={false} className="project-dashboard editing">
    {props.error&&<p role="alert" className="error">{props.error}</p>}
    <DrawingEditor projectId={id} floorId={floor.id} project={details.project} floors={inBuildingOrder(details.floors)}
      sharedAnchor={floor.linkedSheet&&details.floors.some(f=>f.id!==floor.id&&f.linkedSheet===floor.linkedSheet)?floor.anchor??null:null}/>
  </Shell>;
  const split=!missing&&(tab==='Plans'||view==='setup');
  return <Shell {...props} section="projects" footer={!split} className={'project-dashboard'+(split?' split-page':'')}
    project={<ProjectBar id={id} name={details?.project.name} code={details?.project.code} current={tab}>
      {tab==='Plans'&&details&&<><button className="secondary narrow-only" aria-expanded={drawer} onClick={()=>setDrawer(!drawer)}>Sheets</button>
        <button aria-label="Upload plans" onClick={()=>upload.current?.showModal()}><Icon k="upload"/>Add plans</button></>}
    </ProjectBar>}>
    {props.error&&<p role="alert" className="error">{props.error}</p>}
    {!details?<main id="main-content"><LoadState {...state}/></main>:
      missing?<main id="main-content"><p role="alert">Floor was not found.</p></main>:
      floor&&view==='setup'?<FloorSetup key={floor.id} base={base} floor={floor} floors={inBuildingOrder(details.floors)} reloadProject={state.reload}/>:
      tab==='Review and export'?<ReviewExport key={floorId??''} projectId={id} floors={inBuildingOrder(details.floors)} floorId={floorId}/>:
      tab==='Plans'?<main id="main-content"><PlanSets id={id} project={details.project} floors={details.floors} refreshProject={state.reload} drawer={drawer} close={()=>setDrawer(false)} upload={upload}/></main>:
      tab==='Auto drafting'?<main id="main-content" className="auto-drafting">
        <div className="page-head"><div><h1>Auto drafting</h1><p>First drafts of the plumbing, mechanical, electrical and sprinkler sheets, made from the architect’s DWG. They are for review only and do not change your saved drawings.</p></div></div>
        <Architecture key={id} projectId={id} guided floors={inBuildingOrder(details.floors)}/></main>:
      tab==='Riser schedule'?<main id="main-content" className="schedule-page"><ScheduleView projectId={id}/></main>:
      <BuildingPage details={details} actor={props.actor}/>}
  </Shell>;
}
