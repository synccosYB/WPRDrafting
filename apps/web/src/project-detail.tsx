import {DrawingEditor} from './drawing-editor.tsx';
import {useEffect,useRef,useState} from 'react';
import {useLoad,useWrite} from './api.ts';
import {Icon,ProjectShell,type Props} from './dashboard.tsx';
import {ProgressNote,LoadState,ProjectForm,floorSetup,type ProjectDetails} from './projects.tsx';
import {Units,useRiserWorkspace} from './riser-workspace.tsx';
import {HeatingSystemControl} from './heating-system.tsx';
import {Architecture} from './architecture.tsx';
import {BuildingInventory} from './building-model.tsx';
import {ScheduleView} from './riser-schedule.tsx';
import {DrawingSetExport} from './drawing-set-export.tsx';
import {FloorSetup} from './floor-setup.tsx';
import {PlanSets} from './plans.tsx';
import {reviewLabels} from '../../../src/domain/review.ts';
import './project-detail.css';

function capacity(){return innerWidth<=760?3:innerHeight>=970?5:innerHeight>=850?4:2}
const tabs=['Overview','Plan Sets','Floors','Riser Schedule','Export','Auto drafting'];
export function ProjectHome({id,plans,setupId,drawing,...props}:Props & {id:string;plans:boolean;drawing:boolean;setupId:string|undefined}){
  const base='/projects/'+encodeURIComponent(id);
  const urls=[base,base+'?tab=plans',base+'?tab=floors',base+'?tab=risers',base+'?tab=export',base+'?tab=drafting'];
  const current=setupId?2:plans?1:Math.max(0,urls.indexOf(base+location.search));
  const reviewDialog=useRef<HTMLDialogElement>(null);
  const upload=useRef<HTMLDialogElement>(null);
  const [drawer,setDrawer]=useState(false);
  const menu=useRef<HTMLDialogElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const [edit,setEdit]=useState(false);
  const [page,turn]=useState(0);
  const [size,resize]=useState(capacity);
  const [epoch,refresh]=useState(0);
  useEffect(()=>{
    function update(){resize(capacity());if(innerWidth>760)menu.current?.close()}
    window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  const state=useLoad<ProjectDetails>(base,true);
  const write=useWrite();
  const {project,members=[],floors=[]}=state.data??{};
  const [drawingName,setDrawingName]=useState('');
  const floorName=(f:ProjectDetails['floors'][number])=>drawing&&f.id===setupId&&drawingName?drawingName:f.name;
  const floor=floors.find(f=>f.id===setupId);
  const setupPath=(floorId:string)=>base+'/floors/'+floorId+'/setup';
  const status=floor&&floorSetup(floor);
  const start=Math.max(0,Math.min(page,Math.ceil(floors.length/size)-1))*size;
  const visible=floors.slice(start,start+size);
  const sources=new Map(floors.filter(f=>f.linkedSheet).map(f=>[f.linkedSheet,f.source]));
  urls[1]=base+'/plans';
  const sheet=sources.size===1?[...sources.values()][0]:null;
  const formats=new Set([...sources.values()].map(s=>s?.fileName?.split('.').pop()?.toUpperCase()));
  const format=formats.size===1?[...formats][0]:null;
  const ready=floors.filter(f=>floorSetup(f)==='Ready').length;
  const saved=floors.filter(f=>f.number);
  const approved=saved.filter(f=>f.reviewStatus==='approved').length;
  const pending=floors.find(f=>floorSetup(f)!=='Ready');
  const nextReview=saved.find(f=>f.reviewStatus==='rejected')??saved.find(f=>f.reviewStatus==='draft');
  const progress=<strong>{ready}/{floors.length} floors set up · {saved.length} with revisions · {approved} approved</strong>;
  const next=!floors.length?<a href={urls[1]}>Review plans and link a floor →</a>
    :pending?<a href={setupPath(pending.id)+(floorSetup(pending)==='Needs review'?'?step=2':floorSetup(pending)==='Needs calibration'?'?step=3':'')}>{pending.name} · {floorSetup(pending)} →</a>
    :nextReview?<a href={base+'/floors/'+nextReview.id+'/revisions?revision='+nextReview.number}>{nextReview.name} · {nextReview.reviewStatus==='rejected'?'Read return notes':'Check saved drawing'} →</a>
    :saved.length<floors.length?<a href={base+'/floors/'+floors.find(f=>!f.number)?.id+'/draft'}>Open an unsaved floor →</a>
    :approved<floors.length?'Awaiting review. Open a revision to check its status.':<a href={urls[4]}>Choose sheets for export →</a>;
  const context=project&&<>
    <section><label>Current project</label>
      <a className={current===0?'active':''} href={base}><Icon k="building"/>{project.name}</a>
      <a className={current===1?'active':''} href={urls[1]}><Icon k="layers"/>Plan Sets</a>
      <a className={current===5?'active':''} href={urls[5]}><Icon k="layers"/>Auto drafting</a>
      <a className={current===4?'active':''} href={urls[4]}><Icon k="arrow"/>Export</a>
    </section>
    {!!floors.length&&<section><label>Floors</label>
      {visible.map(f=><a key={f.id} className={setupId===f.id?'active':''} href={setupId&&!drawing?setupPath(f.id):base+'/floors/'+f.id+'/draft'}><Icon k="layers"/>{floorName(f)}</a>)}
      {floors.length>size&&<button onClick={()=>turn(start+size>=floors.length?0:start/size+1)}>More floors <Icon k="arrow"/></button>}
    </section>}
  </>;
  return <><ProjectShell {...props} menu={menu} variant={drawing?' project-detail plans setup editing':setupId?' project-detail plans setup':current===1?' project-detail plans':' project-detail'} crumb={floor?<><a aria-label={drawing?'Project overview':undefined} href={base}>{project?.name}</a> / {floorName(floor)}{drawing?' / Drawing':''}</>:project?.name??''} context={context}>
    <main id="main-content">
      {props.error&&<p role="alert">{props.error}</p>}
      {!project?<LoadState {...state}/>:<>
        {setupId?floor?<div className="titleLine">
          <div><h1>{drawing?'Drawing editor':'Floor setup'}</h1><p className="sub">{project.code}{floor.source?.sheetNumber&&' · '+floor.source.sheetNumber} · {status!=='Ready'?(drawing?'Finish floor setup before review':status==='Sheet missing'?'Link a reviewed sheet':status==='Needs calibration'?'Calibrate the linked sheet':'Confirm floor details'):drawing?'Save changes, then open Review':'Setup complete · Open drawing'}</p></div>
          <div className="tools">
            <select aria-label="Current floor" value={floor.id} onChange={e=>{const target=e.target.value;e.target.value=floor.id;location.assign(drawing?base+"/floors/"+target+"/draft":setupPath(target)+location.search)}}>
              {floors.map(f=><option key={f.id} value={f.id}>{floorName(f)}</option>)}
            </select>
            <span className={'chip dot '+(status==='Ready'?'success':'warning')}>{status}</span>
            {drawing?<><a className="draw" href={setupPath(floor.id)}>Floor setup</a><button className="draw primary" onClick={()=>reviewDialog.current?.showModal()}>Review</button></>:<a className="draw" href={base+'/floors/'+floor.id+'/draft'}><Icon k="layers"/>Open drawing</a>}
          </div>
        </div>:<p role="alert">Floor was not found.</p>:<div className="titleLine"><div><h1>{project.name}</h1><p className="sub">{project.code}{(format==='DWG'||format==='PDF')&&' · '+format+' only'}</p></div>
          {current===1?<div className="tools">
            <button className="onlySmall" aria-expanded={drawer} onClick={()=>setDrawer(!drawer)}>Sheets</button>
            <button className="primary" aria-label="Upload plans" onClick={()=>upload.current?.showModal()}><svg viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8"><path d="M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6"/></svg>Upload<span className="long">plans</span></button>
          </div>:<div className="tools">
            {props.actor.role==='admin'&&<button onClick={()=>setEdit(true)}><Icon k="settings"/>Edit project</button>}
            <button onClick={()=>location.assign('/api'+base+'/project-file')}><Icon k="folder"/>Save project file</button>
          </div>}
        </div>}
        <nav className="tabbar" aria-label="Project sections">{[0,1,2,5,3,4].map(i=><a key={i} href={urls[i]} aria-current={current===i?'page':undefined}>{tabs[i]}</a>)}</nav>
        <div id="view">
          {!setupId&&[2,3,4].includes(current)&&<ProgressNote>{progress} · {current===3?'Check riser connections by floor. Open Floors to correct the source drawing.':current===4&&saved.length?'Select saved revisions below and check their review status before export.':next}</ProgressNote>}
          {current===0&&<section aria-label="Drafting shortcuts" className="panel" style={{padding:'14px 18px',display:'flex',alignItems:'center',flexWrap:'wrap',gap:12,borderLeft:'4px solid #167b83'}}>
            <div style={{flex:'1 1 260px',minWidth:0}}>
              {progress}
              {!!floors.length&&<div style={{marginTop:5}}>Floor work · {next}</div>}
              <div style={{marginTop:4,lineHeight:1.45}}>{format==='PDF'?'Open a floor to draft manually. Auto drafting requires an architectural DWG.':sources.size?'Generate preliminary plumbing, mechanical, electrical and sprinkler sheets. Use “Open drawing” below for manual edits.':'Start by uploading a plan and linking its floor. Already uploaded a DWG? Open auto drafting to check it.'}</div>
            </div>
            {!sources.size&&<a className="draw primary" href={urls[1]}>Add plans</a>}
            <a className="draw primary" style={{display:'inline-flex',padding:'10px 15px',background:'#075b73',color:'white',borderRadius:7,textDecoration:'none',fontWeight:650}} href={urls[5]}>{sources.size?'Start auto drafting':'Open auto drafting'} →</a>
          </section>}
          {current===5&&<section className="panel auto-drafting" style={{padding:14,minWidth:0,overflowWrap:'anywhere'}}>
            <a href={base}>← Project overview</a>
            <Architecture projectId={id} guided/>
          </section>}
          {current===0&&<section className="panel summary">
            <div className="field"><small><Icon k="building"/>Address</small><b>{project.address||'Not provided'}</b></div>
            <div className="field"><small><Icon k="grid"/>Members</small><b>{members.map(m=>m.name).join(', ')||'Unassigned'}</b></div>
            <div className="field"><small><Icon k="settings"/>Heating system</small><HeatingSystemControl projectId={id} compact summary onSaved={()=>refresh(n=>n+1)}/></div>
            <div className="field"><small><Icon k="layers"/>Source sheet</small><b><a href={sheet?base+'/plans?set='+sheet.setId+'&page='+sheet.page:urls[1]}>{sheet?.sheetNumber||(sheet?'Page '+sheet.page:sources.size?sources.size+' linked':'Plan Sets')} <Icon k="arrow"/></a></b></div>
          </section>}
          {floor&&drawing&&<dialog className="planDialog" ref={reviewDialog} aria-label="Drawing review">
            <button className="dismiss" aria-label="Close" onClick={()=>reviewDialog.current?.close()}>×</button>
            <h2>Drawing review</h2>
            <p>{floorName(floor)} · {floor.source?.sheetNumber} · {status}</p>
            <p>Check flagged fixtures, outlets and fittings in the inspector. Proposed connections are for review only.</p>
            <p>Sign-off requires at least 3 independent checks. Any deviation over 2 mm blocks sign-off.</p>
            <div className="actions"><a href={setupPath(floor.id)+'?step=3'}>Review calibration</a>
              <a className="draw" href={base+'/floors/'+floor.id+'/revisions'}>Revisions and checks ↗</a></div>
          </dialog>}
          {floor&&drawing&&<DrawingEditor sharedAnchor={floor.linkedSheet&&floors.some(f=>f.id!==floor.id&&f.linkedSheet===floor.linkedSheet)?floor.anchor??null:null} onFloorName={setDrawingName} projectId={id} floorId={floor.id}/> }
          {floor&&!drawing&&<FloorSetup key={floor.id} base={base} floor={floor} reloadProject={state.reload}/>}
          {!setupId&&(current===0||current===2)&&<>
            <section className={'panel floorbox'+(current===0?' expands':'')}>
              <div className="sectionLine"><div className="entry"><h2>Floors</h2><span className="chip">{floors.length} total</span></div>
                <div className="tools">{floors.length>size&&<>
                  <button aria-label="Previous floors" disabled={!start} onClick={()=>turn(start/size-1)}>‹</button>
                  <button aria-label="Next floors" disabled={start+size>=floors.length} onClick={()=>turn(start/size+1)}>›</button></>}
                  <button className="primary" onClick={()=>dialog.current?.showModal()}><Icon k="plus"/>New floor</button>
                </div>
              </div>
              {!floors.length?<p>No floors yet. Add a floor to begin.</p>:<>
                <div className="linegrid th"><div>Floor</div><div>Setup</div><div>Latest revision</div><div>Status</div><div>Drawing</div></div>
                {visible.map(f=>{
                  const url=base+'/floors/'+f.id;
                  const setup=floorSetup(f);
                  return <div className="linegrid item" key={f.id} onClick={e=>{if(!(e.target as Element).closest('a'))location.assign(url+'/draft')}}>
                    <div className="entry"><span className="tile"><Icon k="layers"/></span>{f.name}</div>
                    <div><a className={'chip dot '+(setup==='Ready'?'success':'warning')} aria-label={'Set up '+f.name+' · '+setup} href={url+'/setup'}>{setup}</a></div>
                    <div>{f.number?<a href={url+'/revisions?revision='+f.number}>Revision {f.number}</a>:'—'}</div>
                    <div>{f.number?<span className="chip dot">{reviewLabels[f.reviewStatus]}</span>:'—'}</div>
                    <div><a aria-label={'Open drawing for '+f.name} href={url+'/draft'}>Open drawing <Icon k="arrow"/></a></div>
                  </div>
                })}
              </>}
            </section>
            <ProjectSettings key={epoch} id={id} overview={!current}/>
          </>}
          {current===1&&<PlanSets id={id} project={project} floors={floors} refreshProject={state.reload} drawer={drawer} close={()=>setDrawer(false)} upload={upload}/>}
          {current===3&&<section className="panel schedule" aria-label="Riser schedule"><h2>Riser schedule</h2><ScheduleView projectId={id}/></section>}
          {current===4&&<DrawingSetExport projectId={id} floors={floors}/>}
        </div>
      </>}
    </main>
  </ProjectShell>
  {edit&&state.data&&<ProjectForm initial={state.data} close={()=>setEdit(false)}/>}
  {!setupId&&(current===0||current===2)&&<dialog ref={dialog} className="project-dialog" aria-label="New floor" onCancel={e=>{if(write.busy)e.preventDefault()}}>
    <div className="dialog-header"><h2>New floor</h2></div>
    <form onSubmit={event=>{
      event.preventDefault();
      const name=new FormData(event.currentTarget).get('name');
      void write.run<{floorId:string}>(base+'/floors',{name},({floorId})=>location.assign(base+'/floors/'+floorId+'/setup'));
    }}>
      <div className="dialog-body"><label>Floor name<input name="name" maxLength={120} required autoFocus/></label>
        {write.error&&<p role="alert">{write.error}</p>}</div>
      <div className="actions dialog-actions"><button type="button" className="secondary" disabled={write.busy} onClick={()=>dialog.current?.close()}>Cancel</button>
        <button disabled={write.busy}>Create floor</button></div>
    </form>
  </dialog>}</>;
}

function ProjectSettings({id,overview}:{id:string;overview:boolean}){
  const [opened,open]=useState(-1);
  const w=useRiserWorkspace(id);
  const saved=w.state?.draft.layouts.some(l=>l.risers.length);
  return <>
    <section className="panel stack">
      {['Project WSFU settings','Building model'].map((title,i)=><div key={title}>
        <button className="expand" aria-expanded={opened===i} onClick={()=>open(opened===i?-1:i)}>
          <span className="tile"><Icon k={i?'building':'settings'}/></span>{title}
          <span className="tail">{i?'Floor coordination':'Fixture unit values'}</span><Icon k="down"/>
        </button>
        <div hidden={opened!==i} className="inside">
          {i===1?opened===1&&<BuildingInventory projectId={id}/>:<>
            {w.error&&<p role="alert">{w.error} <button onClick={w.reload}>Retry</button></p>}
            {w.state?<Units embedded key={w.state.version} draft={w.state.draft} apply={w.apply} busy={w.busy}/>:!w.error&&'Loading…'}
          </>}
        </div>
      </div>)}
    </section>
    {overview&&<section className="panel openrow"><button onClick={()=>location.assign('?tab=risers')}><Icon k="chart"/>Open riser schedule</button>
      {w.state&&<p>Draft v{w.state.version} · {saved?'Saved risers':'No saved risers'}</p>}</section>}
  </>;
}
