import {useState} from 'react';
import {useLoad} from './api.ts';
import {LoadState,ProjectForm,floorSetup,type ProjectDetails} from './projects.tsx';
import {ProjectArchiveOpen} from './project-archive.tsx';
import {Icon,Shell,type Props} from './shell.tsx';
import {projectFlow,type FlowFacts} from '../../../src/domain/project-flow.ts';
import {floorStage,inBuildingOrder,savedAt,type FloorStage} from './progress.ts';
import './dashboard.css';

type Floor=ProjectDetails['floors'][number]&{lastSaved:string|null};
type Project=ProjectDetails['project']&{floors:Floor[];saved:number};
type Row=ProjectDetails['project']&{floor:Floor|null};
function group(rows:Row[]){
  const projects=new Map<string,Project>();
  for(const {floor,...project} of rows){
    const p:Project=projects.get(project.id)??{...project,floors:[],saved:0};
    if(floor?.id){
      p.floors.push(floor);
      if(floor.lastSaved)p.saved=Math.max(p.saved,Date.parse(floor.lastSaved));
    }
    projects.set(p.id,p);
  }
  return [...projects.values()].map(p=>({...p,floors:inBuildingOrder(p.floors)}));
}
const status=(p:Project)=>p.saved?'Drafting':'Setting up';
const columns={name:'Project',count:'Floors',status:'Next step',date:'Last saved'};
type Column=keyof typeof columns;
const stages:[FloorStage,string][]=[['approved','Approved'],['drafting','Drafting'],['setup','Needs setup'],['none','No sheet yet']];
const pageSize=20;

export function Dashboard(props:Props){
  const {actor,error}=props;
  const request=useLoad<Row[]>('/project-dashboard');
  const flows=useLoad<FlowFacts[]>('/project-flow');
  const facts=new Map(flows.data?.map(f=>[f.projectId,f]));
  const step=(p:Project)=>{const f=facts.get(p.id);return f&&projectFlow(f,p.floors).next};
  const [query,search]=useState(''),[state,filter]=useState(''),[setup,byFloor]=useState('');
  const [create,creating]=useState(false),[page,turn]=useState(0);
  const [sort,order]=useState<Column>('date'),[dir,direction]=useState(-1);
  const projects=group(request.data??[]);
  const recent=projects.flatMap(p=>p.floors.filter(f=>f.lastSaved).map(floor=>({project:p,floor})))
    .sort((a,b)=>Date.parse(b.floor.lastSaved!)-Date.parse(a.floor.lastSaved!))[0];
  const value=(p:Project)=>sort==='count'?p.floors.length:sort==='date'?p.saved:sort==='status'?step(p)?.text??'':p.name;
  const filtered=projects.filter(p=>(!state||status(p)===state)&&(!setup||p.floors.some(f=>floorSetup(f)===setup))&&
    [p.code,p.name,p.address].join(' ').toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a,b)=>dir*String(value(a)).localeCompare(String(value(b)),undefined,{numeric:true}));
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize)),index=Math.min(page,pages-1);
  const rows=filtered.slice(index*pageSize,index*pageSize+pageSize);
  function change(k:Column){order(k);direction(k===sort?-dir:k==='date'||k==='count'?-1:1);turn(0)}
  return <><Shell {...props} section="projects" className="project-dashboard projects-page">
    <main id="main-content">
      <div className="page-head"><h1>Projects</h1><div className="actions"><ProjectArchiveOpen admin={actor.role==='admin'}/>
        {actor.role==='admin'&&<button className="primary" onClick={()=>creating(true)}><Icon k="plus"/>New project</button>}</div></div>
      {error&&<p role="alert">{error}</p>}
      {!request.data?<LoadState {...request}/>:<>
      {recent&&<LastDrawing {...recent}/>}
      <section className="project-list" aria-label="Project list">
        <div className="toolbar">
          <div className="search"><Icon k="search"/><input type="search" aria-label="Search projects" placeholder="Search by name, code or address" value={query} onChange={e=>{search(e.target.value);turn(0)}}/></div>
          <select aria-label="Project status" value={state} onChange={e=>{filter(e.target.value);turn(0)}}><option value="">All statuses</option><option>Drafting</option><option>Setting up</option></select>
          <select aria-label="Floor setup" value={setup} onChange={e=>{byFloor(e.target.value);turn(0)}}><option value="">Any floor setup</option>{['Needs review','Needs calibration','Ready','Sheet missing'].map(t=><option key={t}>{t}</option>)}</select>
          <div className="key">{stages.map(([k,label])=><span key={k}><i className={'bar-'+k}/>{label}</span>)}</div>
        </div>
        {rows.length?<div className="table-scroll"><table>
          <thead><tr>{(Object.keys(columns) as Column[]).map(k=><th key={k} scope="col" aria-sort={sort===k?dir===1?'ascending':'descending':'none'} style={{width:{name:'34%',count:'24%',status:'25%',date:'17%'}[k]}}>
            <button onClick={()=>change(k)}>{columns[k]}{sort===k&&<Icon k={dir===1?'up':'down'}/>}</button></th>)}</tr></thead>
          <tbody>{rows.map(p=>{
            const next=step(p),stage=(f:Floor)=>floorStage(f,facts.get(p.id)?.drafts),approved=p.floors.filter(f=>stage(f)==='approved').length;
            return <tr key={p.id}>
              <th scope="row"><a className="name" href={'/projects/'+p.id+(!p.floors.length&&next?.step==='Plans'?'/plans':'')}>{p.name}</a><div className="meta"><span className="mono">{p.code}</span>{p.address}</div></th>
              <td>{p.floors.length?<div className="progress"><span className="floor-bars" aria-hidden="true">{p.floors.map(f=><i key={f.id} className={'bar-'+stage(f)}/>)}</span>
                <span>{approved} of {p.floors.length} approved</span></div>:<span className="date">No floors yet</span>}</td>
              <td>{next?<a className="next" href={next.href}>{next.text}</a>:flows.error?<button className="text" onClick={flows.reload}>Try again</button>:<span className="date">Checking…</span>}</td>
              <td className="date">{p.saved?savedAt(p.saved):'Not saved yet'}</td>
            </tr>;
          })}</tbody></table></div>:
          <p>{query||state||setup?'No projects match that search. ':actor.role==='admin'?'No projects yet. Create one, then add the plans.':'No projects yet. Ask your administrator to add you to one.'}
            {(query||state||setup)&&<button className="text" onClick={()=>{search('');filter('');byFloor('');turn(0)}}>Clear filters</button>}</p>}
        {filtered.length>pageSize&&<div className="pager"><span>{index*pageSize+1} to {index*pageSize+rows.length} of {filtered.length} projects</span>
          <div className="actions"><button disabled={!index} onClick={()=>turn(index-1)}>Previous</button><button disabled={index+1>=pages} onClick={()=>turn(index+1)}>Next</button></div></div>}
      </section></>}
    </main></Shell>{create&&<ProjectForm close={()=>creating(false)}/>}</>;
}

function LastDrawing({project,floor}:{project:Project;floor:Floor}){
  const details=useLoad<ProjectDetails>('/projects/'+project.id);
  const [failed,fail]=useState(false);
  const source=details.data?.floors.find(f=>f.id===floor.id)?.source;
  return <section className="last" aria-label="Last drawing">
    <div className="last-plan">{source&&!failed?<img alt={'Sheet '+(source.sheetNumber??source.page)+' for '+floor.name} onError={()=>fail(true)}
      src={`/api/projects/${project.id}/plan-sets/${source.setId}/pages/${source.page}/image?width=800&plot=original`}/>:
      <span>{failed||details.data?'No plan preview for this floor':details.error?'The plan preview could not load':'Loading plan…'}</span>}</div>
    <div className="last-text"><span>Last drawing saved by hand</span><h2>{floor.name}, {project.name}</h2>
      <p>{source?.sheetNumber&&<>Sheet <span className="mono">{source.sheetNumber}</span>. </>}Revision {floor.number}, saved {savedAt(floor.lastSaved!).replace(/^[TY]/,c=>c.toLowerCase())}.</p>
      <a className="button-link primary" href={'/projects/'+project.id+'/floors/'+floor.id+'/draft'}>Open drawing<Icon k="right"/></a></div>
  </section>;
}
