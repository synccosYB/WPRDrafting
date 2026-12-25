import {useState} from 'react';
import {useLoad} from './api.ts';
import {DropDwg} from './drop-dwg.tsx';
import {LoadState,ProjectForm,type ProjectDetails} from './projects.tsx';
import {ProjectArchiveOpen} from './project-archive.tsx';
import {Icon,Shell,type Props} from './shell.tsx';
import {projectFlow,type FlowFacts} from '../../../src/domain/project-flow.ts';
import {inBuildingOrder,savedAt} from './progress.ts';
import './dashboard.css';

type Floor=ProjectDetails['floors'][number]&{lastSaved:string|null};
type Project=ProjectDetails['project']&{floors:Floor[]};
type Row=ProjectDetails['project']&{floor:Floor|null};
function group(rows:Row[]){
  const projects=new Map<string,Project>();
  for(const {floor,...project} of rows){
    const p:Project=projects.get(project.id)??{...project,floors:[]};
    if(floor?.id)p.floors.push(floor);
    projects.set(p.id,p);
  }
  return [...projects.values()].map(p=>({...p,floors:inBuildingOrder(p.floors)}));
}
type Chip={text:string;tone:''|' info'|' success'|' danger'|' warning';/** Lower comes first in the list. */order:number};
/** Where the project stands, in the words its own screen uses. */
export function projectChip(facts:FlowFacts,floors:readonly Floor[]):Chip{
  const {drafts}=facts,has=(status:string)=>drafts.some(d=>d.status===status);
  if(!facts.sheets.length){
    if(facts.plans.length||floors.length){const {next}=projectFlow(facts,floors);return {text:next.text,tone:'',order:4}}
    return {text:'Add the DWG',tone:'',order:4};
  }
  if(has('rejected'))return {text:'Sent back',tone:' danger',order:0};
  const drawn=new Set(drafts.map(d=>d.sheetId));
  if(facts.sheets.some(s=>!drawn.has(s.id)))return {text:drafts.length?'Some floors not drawn':'Not drawn yet',tone:' warning',order:1};
  if(has('draft'))return {text:'Ready for you to check',tone:' warning',order:1};
  if(has('submitted'))return {text:'Waiting for approval',tone:' info',order:2};
  return {text:'Approved, ready to download',tone:' success',order:3};
}
const pageSize=24;

export function Dashboard(props:Props){
  const {actor,error}=props,admin=actor.role==='admin';
  const request=useLoad<Row[]>('/project-dashboard'),flows=useLoad<FlowFacts[]>('/project-flow');
  const facts=new Map(flows.data?.map(f=>[f.projectId,f]));
  const [query,search]=useState(''),[create,creating]=useState(false),[shown,more]=useState(pageSize);
  const chip=(p:Project)=>{const f=facts.get(p.id);return f&&projectChip(f,p.floors)};
  const saved=(p:Project)=>Math.max(0,...p.floors.map(f=>f.lastSaved?Date.parse(f.lastSaved):0));
  const projects=group(request.data??[]);
  const found=projects.filter(p=>[p.code,p.name,p.address].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a,b)=>(chip(a)?.order??5)-(chip(b)?.order??5)||saved(b)-saved(a)||a.name.localeCompare(b.name,undefined,{numeric:true}));
  return <><Shell {...props} section="projects" className="project-dashboard projects-page">
    <main id="main-content" className="start-page">
      {error&&<p role="alert">{error}</p>}
      {admin?<DropDwg title="Drop in the architect’s DWG. Get the drawings."/>:<section className="drop-dwg"><h1>Open a project to see its drawings</h1><p>An administrator starts new projects by dropping in the architect’s DWG.</p></section>}
      {!request.data?<LoadState {...request}/>:<section className="project-list" aria-label="Project list">
        <header><h2>{admin?'Your projects':'Projects'}</h2>
          {!!projects.length&&<div className="search"><Icon k="search"/><input type="search" aria-label="Search projects" placeholder="Search by name, code or address" value={query} onChange={e=>{search(e.target.value);more(pageSize)}}/></div>}
          <div className="actions"><ProjectArchiveOpen admin={admin}/>{admin&&<button className="secondary" onClick={()=>creating(true)}>Start without a DWG</button>}</div></header>
        {found.length?<ul className="project-cards">{found.slice(0,shown).map(p=>{
          const f=facts.get(p.id),state=chip(p),sheet=f?.sheets[0],last=saved(p);
          return <li key={p.id}><a href={'/projects/'+p.id}>
            <Preview src={sheet&&`/api/projects/${p.id}/plan-sets/${sheet.setId}/pages/${sheet.page}/image?width=800&plot=original`}/>
            <b>{p.name}</b><small>{[p.code,p.floors.length?p.floors.length+(p.floors.length===1?' floor':' floors'):'',p.address,last?savedAt(last):''].filter(Boolean).join(' · ')}</small>
            {state?<span className={'chip'+state.tone}>{state.text}</span>:<span className="chip">{flows.error?'Open to see':'Checking…'}</span>}</a></li>;})}</ul>:
          <p>{query?<>No projects match that search. <button className="text" onClick={()=>search('')}>Clear search</button></>:admin?'Your first project shows here once you add a DWG.':'No projects yet. Ask your administrator to add you to one.'}</p>}
        {found.length>shown&&<button onClick={()=>more(shown+pageSize)}>Show more projects</button>}
      </section>}
    </main></Shell>{create&&<ProjectForm close={()=>creating(false)}/>}</>;
}
function Preview({src}:{src:string|undefined}){
  const [failed,fail]=useState(false);
  return <span className="card-plan">{src&&!failed?<img alt="" loading="lazy" src={src} onError={()=>fail(true)}/>:<Icon k="building"/>}</span>;
}
