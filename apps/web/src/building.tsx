import {BuildingLauncher} from './building-run.tsx';
import {useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {useWrite,type Account} from './api.ts';
import {effectiveLayout} from '../../../src/domain/risers.ts';
import {reviewLabels} from '../../../src/domain/review.ts';
import {BuildingInventory} from './building-model.tsx';
import {HeatingSystemControl} from './heating-system.tsx';
import {Units,useRiserWorkspace} from './riser-workspace.tsx';
import {ProjectForm,floorSetup,type ProjectDetails} from './projects.tsx';
import {Icon} from './shell.tsx';
import {inBuildingOrder,nextStep,setupLink} from './progress.ts';
import './building.css';

type Floor=ProjectDetails['floors'][number];
const reviewTone={draft:'',submitted:' info',approved:' success',rejected:' danger'} as const;
const count=(n:number,one:string)=>n+' '+(n===1?one:one+'s');

export function BuildingPage({details,actor}:{details:ProjectDetails;actor:Account}){
  const {project,members,floors}=details,base='/projects/'+project.id;
  const newFloor=useRef<HTMLDialogElement>(null);
  const [edit,setEdit]=useState(false),[panel,open]=useState<'units'|'model'>();
  const write=useWrite();
  const [heating,refresh]=useState(0);
  const risers=useRiserWorkspace(project.id);
  const order=inBuildingOrder(floors).reverse();
  const step=nextStep(project.id,floors);
  const ready=floors.filter(f=>floorSetup(f)==='Ready').length;
  const approved=floors.filter(f=>f.number&&f.reviewStatus==='approved').length;
  const pipes=(f:Floor)=>{
    const list=risers.state?effectiveLayout(risers.state.draft,f.id).risers:[];
    return {cold:list.some(r=>r.system==='Cold'),hot:list.some(r=>r.system==='Hot')};
  };
  const needsGrid=order.find(f=>f.calibrated&&risers.state?.floors.some(row=>row.id===f.id&&!row.aligned));
  const aligned=risers.state?.floors.filter(f=>f.aligned).length;
  return <main id="main-content" className="building">
          <div className="building-launch"><BuildingLauncher projectId={project.id} floors={order}/></div>
<div className="page-head"><div>
        <h1>Building · Floor progress</h1>
        <p>{floors.length?<>{ready} of {count(floors.length,'floor')} ready for manual editing · {floors.filter(f=>f.number).length} with saved revisions · {approved} approved.</>:'Upload the architect’s PDF or DWG, then turn its sheets into floors.'}</p></div>
        <div className="actions">{!!floors.length&&<a className="quiet-link" href={step.href}>Floor tools · {step.text}</a>}
 <button className="secondary" onClick={()=>newFloor.current?.showModal()}><Icon k="plus"/>New floor</button></div></div>

    <section aria-label="Floors" className="building-floors">
      {!floors.length?<p className="stack-note">Floors show here once a sheet is linked.</p>:<><table className="stack">
        <thead><tr><th scope="col">Floor</th><th scope="col">Sheet</th><th scope="col">Setup</th><th scope="col">Drawing</th><th scope="col">Review</th><th><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{order.map(f=>{
          const url=base+'/floors/'+f.id,setup=floorSetup(f),now=step.floorId===f.id,p=pipes(f);
          return <tr key={f.id} className={now?'now':undefined}>
            <th scope="row"><div><span className="floor-name">{f.name}</span><span className="floor-pipes" aria-hidden="true"><i className={p.cold?'cold':undefined}/><i className={p.hot?'hot':undefined}/></span></div></th>
            <td data-label="Sheet">{f.linkedSheet&&f.source?<a className="mono" href={base+'/plans?set='+f.source.setId+'&page='+f.source.page}>{f.source.sheetNumber??'Page '+f.source.page}</a>:<span className="none">No sheet</span>}</td>
            <td data-label="Setup"><a className={setup==='Ready'?'done':'chip warning'} href={setupLink(project.id,f)} aria-label={'Set up '+f.name+' · '+setup}>{setup==='Ready'?<><Icon k="tick"/>Ready</>:setup}</a>
      {f.calibrated&&risers.state?.floors.some(row=>row.id===f.id&&!row.aligned)&&<div><a href={url+'/setup?step=3&grid=1'}>Align for risers</a></div>}</td>
            <td data-label="Drawing">{f.number?<a className="quiet-link" href={url+'/revisions?revision='+f.number}>Revision {f.number}</a>:<span className="none">Not started</span>}</td>
            <td data-label="Review">{f.number?<span className={'chip'+reviewTone[f.reviewStatus]}>{f.reviewStatus==='draft'?'Not sent':reviewLabels[f.reviewStatus]}</span>:<span className="none">No revision</span>}</td>
            <td>{setup==='Ready'?now&&step.href!==url+'/draft'?<div className="actions"><a className="quiet-link" aria-label={'Open drawing for '+f.name} href={url+'/draft'}>Drawing</a><a className="button-link primary" href={step.href}>Open revision {f.number}</a></div>:
              <a className='button-link' aria-label={'Open drawing for '+f.name} href={url+'/draft'}>Manual editor</a>:
              <div className="actions"><a className="quiet-link" aria-label={'Open drawing for '+f.name} href={url+'/draft'}>Drawing</a><a className='button-link' href={setupLink(project.id,f)}>{setup==='Sheet missing'?'Link a sheet':setup==='Needs calibration'?'Set the scale':'Check details'}</a></div>}</td>
          </tr>;
        })}</tbody></table>
        <p className="stack-note">The blue and red lines are cold and hot risers. They are grey on floors with no risers yet.</p></>}
    </section>
    <aside className="facts" aria-label="Project details">
      <div className="facts-head"><h2>Project details</h2>{actor.role==='admin'&&<button className="text" onClick={()=>setEdit(true)}>Edit project</button>}</div>
      <Fact label="Address">{project.address||'Not provided'}</Fact>
      <Fact label="Team">{members.map(m=>m.name).join(', ')||'Unassigned'}</Fact>
      <Fact label="Heating system"><HeatingSystemControl key={heating} projectId={project.id} compact summary onSaved={()=>{refresh(n=>n+1);risers.reload()}}/></Fact>
      <Fact label="Fixture units (WSFU)" action={<button className="text" onClick={()=>open('units')}>Open table</button>}>
        {risers.state?count(risers.state.draft.units.length,'fixture type')+' set':risers.error?'Unavailable':'Loading…'}</Fact>
      <Fact label="Building grid" action={floors.length?<button className="text" onClick={()=>open('model')}>Building model</button>:undefined}>
        {aligned===undefined?risers.error?'Unavailable':'Loading…':aligned+' of '+count(floors.length,'floor')+' aligned'}
      {needsGrid&&<p><a href={base+'/floors/'+needsGrid.id+'/setup?step=3&grid=1'}>{aligned?'Align ':'Confirm reference · '}{needsGrid.name}</a> · Scale saved. Grid confirmation enables risers.</p>}</Fact>
      <Fact label="Project file" action={<button className="text" onClick={()=>location.assign('/api'+base+'/project-file')}>Save project file</button>}>Plans, floors and drawings</Fact>
    </aside>
    {edit&&<ProjectForm initial={details} close={()=>setEdit(false)}/>}
    {panel==='units'&&<SidePanel title="Fixture units (WSFU)" close={()=>open(undefined)}>
      {risers.error&&<p role="alert" className="error">{risers.error} <button onClick={risers.reload}>Retry</button></p>}
      {risers.state?<Units embedded key={risers.state.version} draft={risers.state.draft} apply={risers.apply} busy={risers.busy}/>:!risers.error&&'Loading…'}</SidePanel>}
    {panel==='model'&&<SidePanel title="Building model" wide close={()=>open(undefined)}><BuildingInventory projectId={project.id}/></SidePanel>}
    <dialog ref={newFloor} className="project-dialog" aria-label="New floor" onCancel={e=>{if(write.busy)e.preventDefault()}}>
      <div className="dialog-header"><h2>New floor</h2></div>
      <form onSubmit={event=>{
        event.preventDefault();
        const name=new FormData(event.currentTarget).get('name');
        void write.run<{floorId:string}>(base+'/floors',{name},({floorId})=>location.assign(base+'/floors/'+floorId+'/setup'));
      }}>
        <div className="dialog-body"><label>Floor name<input name="name" maxLength={120} required autoFocus/></label>
          {write.error&&<p role="alert" className="error">{write.error}</p>}</div>
        <div className="actions dialog-actions"><button type="button" disabled={write.busy} onClick={()=>newFloor.current?.close()}>Cancel</button>
          <button className="primary" disabled={write.busy}>Create floor</button></div>
      </form>
    </dialog>
  </main>;
}

function Fact({label,action,children}:{label:string;action?:ReactNode;children:ReactNode}){
  return <div className="fact"><div><span>{label}</span><div className="fact-value">{children}</div></div>{action}</div>;
}
export function SidePanel({title,wide=false,close,children}:{title:string;wide?:boolean;close:()=>void;children:ReactNode}){
  return <dialog className={'side-panel'+(wide?' wide':'')} aria-label={title} ref={node=>{if(node&&!node.open)node.showModal()}} onClose={close}
    onClick={e=>{if(e.target===e.currentTarget)e.currentTarget.close()}}>
    <div className="side-panel-body"><header><h2>{title}</h2><button className="plain" aria-label={'Close '+title} onClick={e=>e.currentTarget.closest('dialog')?.close()}><Icon k="x"/></button></header>{children}</div>
  </dialog>;
}
