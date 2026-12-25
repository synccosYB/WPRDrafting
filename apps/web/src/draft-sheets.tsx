import {Overlay} from "./overlay.tsx";
import {fireColors} from '../../../src/domain/fire-design.ts';
import {electricalColors} from '../../../src/domain/electrical-design.ts';
import {airColors} from '../../../src/domain/mechanical-design.ts';
import {plumbingColors,plumbingLine} from '../../../src/domain/plumbing-design.ts';
import {coordinationStatus} from '../../../src/domain/route-coordination.ts';
import {SymbolReview} from './symbol-review.tsx';
import {TradeProgress} from './building-run.tsx';
import {generateView} from './generate-view.ts';
import {Engineering} from './engineering.tsx';
import {resolveStudies,type Study} from '../../../src/domain/engineering.ts';
import {BuildingIntelligence} from './building-intelligence.tsx';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import {assemble} from '../../../src/domain/dwg-building.ts';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import type {Register} from '../../../src/domain/clarifications.ts';
import {Clarifications} from './clarifications.tsx';
import {clarificationQueue} from '../../../src/domain/clarifications.ts';
import {api,ApiError} from './api.ts';
import type {Question} from '../../../src/domain/clarifications.ts';
import {preliminaryHtml,drawable,type DraftPackage} from '../../../src/domain/trade-drawing.ts';
import {Icon} from './shell.tsx';

type Level=ReturnType<typeof assemble>['levels'][number];
import {engineeringReview} from '../../../src/domain/engineering-review.ts';
function QualityReview({set}:{set:DraftPackage}){
 const audit=useMemo(()=>engineeringReview(set),[set]);
 const [filter,search]=useState('');
 const quality=audit.groups.find(g=>g.name==='Drawing quality');
 const query=filter.trim().toLowerCase();
 const groups=[...(quality?[quality]:[]),...audit.groups.filter(g=>g!==quality)].map(g=>query?{...g,details:g.details.filter(d=>(g.name+' '+d).toLowerCase().includes(query))}:g).filter(g=>g.details.length);
 return <details className="panel"  style={{overflowWrap:'anywhere'}}>
 <summary>Construction drawing QC · {quality?.details.length??0} drawing flags · {audit.count} total review items</summary>
 <p>Revision {set.revision} · {set.checked} checkpoints {set.warning?`· ${set.warning.text}`:`· maximum error ${set.maxError.toFixed(3)} mm · 2 mm limit`}</p>
 <p>Next · {quality?.details[0]??audit.next}</p>
 <small>Check suspected label overlaps visually. Review only · Approval and engineering holds remain in effect.</small>
 {!!audit.count&&<label className="form-field">Find a review item<input type="search" value={filter} placeholder="Room, discipline, tag or issue" onChange={e=>search(e.target.value)}/></label>}
 {query&&<p role="status">{groups.reduce((sum,g)=>sum+g.details.length,0)} of {audit.count} match · <button className="text" type="button" onClick={()=>search('')}>Clear search</button></p>}
 {groups.map((g,i)=><QualityGroup key={g.name+':'+query} group={g} expanded={!!query||i===0}/>)}
 </details>
}
function QualityGroup({group,expanded}:{expanded:boolean;group:{name:string;details:string[]}}){
 const [limit,show]=useState(12);
 return <details open={expanded}><summary>{group.name} · {group.details.length}</summary>
 <ol>{group.details.slice(0,limit).map(d=><li key={d}>{d}</li>)}</ol>
 {group.details.length>limit&&<button type="button" onClick={()=>show(limit+12)}>Show more checks</button>}</details>
}
import {useWrite} from './api.ts';
import {evidenceKey,evidenceProblem,type Evidence} from '../../../src/domain/evidence.ts';
function EvidenceForm({level,path,register,update,base}:{level:Level;path:string;register:Register;update:(r:Register)=>void;base:Evidence}){
 const writer=useWrite();
 const key=evidenceKey(base);
 const prior=register.answers[key];
 const old=prior?.evidence;
 const [first,setFirst]=useState(old?String(old.reading):'');
 const [second,setSecond]=useState(old?String(old.check):'');
 const [room,setRoom]=useState(old?.room??'');
 const [ref,setRef]=useState(prior?.reference??'');
 const evidence={...base,room,reading:Number(first),check:Number(second)};
 const problem=!first.trim()||!second.trim()?'Enter both readings.':evidenceProblem(evidence,level);
 const unchanged=old&&old.room===room&&old.reading===evidence.reading&&old.check===evidence.check&&ref.trim()===prior?.reference;
 function submit(clear:boolean){
 if(writer.busy||!register.canEdit||(!clear&&(problem||unchanged||!ref.trim())))return;
 void writer.run<Register>(path+'/clarifications',{source:register.source,version:register.version,question:key,decision:clear?null:{xMm:0,yMm:0,zMm:0,reference:ref.trim(),evidence}},update);
 }
 const label=base.kind==='ownership'?'Symbol center offset':base.kind==='elevation'?'Finished floor elevation':'Edge length';
 return <fieldset disabled={!register.canEdit||writer.busy} style={{minWidth:0,display:'grid',gap:8}}>
 <legend>{prior?'Recorded · '+prior.reference:'Awaiting evidence'}</legend>
 {base.kind==='ownership'&&<label>Proposed room<select style={{width:'100%'}} value={room} onChange={e=>setRoom(e.target.value)}><option value="">Choose room</option>{level.spaces.filter(r=>!r.kind&&r.outline.length).map(r=><option key={r.handles[0]} value={r.handles[0]}>{r.name} · {r.handles[0]}</option>)}</select></label>}
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,175px),1fr))',gap:8}}>
 {([ [label,first,setFirst],['Independent check',second,setSecond] ] as const).map(([name,value,set])=><label key={name}>{name} (mm)<input style={{width:'100%'}} type="number" step="any" value={value} onChange={e=>set(e.target.value)}/></label>)}
 </div>
 <label>Source and independent reference<input style={{width:'100%'}} maxLength={500} value={ref} onChange={e=>setRef(e.target.value)}/></label>
 <small role="status">{problem||(!ref.trim()?'Identify both sources.':unchanged?'Evidence saved.':'Within 2 mm.')} Engineering holds remain in effect.</small>
 <button type="button" disabled={!!problem||!ref.trim()||!!unchanged} onClick={()=>submit(false)}>{prior?'Update evidence':'Save evidence'}</button>
 {prior&&<button type="button" onClick={()=>submit(true)}>Reopen clarification</button>}
 {writer.error&&<p role="alert">{writer.error}</p>}
 </fieldset>
}
function FloorCoverage({level,path,register,update}:{level:Level;path:string;register:Register;update:(r:Register)=>void}){
 const [edge,choose]=useState(0);

  const [selected,select]=useState('');
 const [symbol,pick]=useState('');
  const {coverage:c,spaces,assignments}=level;
  const g=level.source.geometry;
  if(!g?.walls.length)return null;
  const rooms=spaces.filter(r=>r.outline.length&&!r.kind);
  const byHandle=new Map(assignments.map(a=>[a.handle,a]));
  const objects=g.marks?.filter(m=>m.mode==='block')??[];
  const issues=[...new Map(objects.filter(m=>!byHandle.has(m.handle)||byHandle.get(m.handle)?.held).map(m=>[m.handle,m])).values()];
 const flagged=rooms.filter(r=>r.flags.length||r.recovered);
 const target=issues.find(m=>m.handle===symbol);
 const owner=target&&byHandle.get(target.handle)?.owner;
 const active=rooms.find(r=>r.handles[0]===(target?owner:selected));
  const index=active&&edge<active.outline.length?edge:0;
 const aPoint=active?.outline[index],bPoint=active?.outline[(index+1)%active.outline.length];
 const base:Evidence={kind:target?'ownership':active?'boundary':'elevation',handle:target?.handle??active?.handles[0]??'floor',edge:target?0:index,room:'',reading:0,check:0};
 const points=target?[...(active?.outline??g.walls.flat()),target.point]:active?.outline??g.walls.flat();
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;
  const pad=Math.max(w,h,1)*.04;
  const assigned=assignments.filter(a=>a.owner===active?.handles[0]&&!!active);
  return <details className="panel" style={{overflowWrap:'anywhere'}}>
    <summary>Room coverage · {c.enclosed} enclosed · {c.owned} assigned · {c.unassigned+c.review} objects to check</summary>
    <p>{c.recovered} reconstructed · {c.open} open outlines · {c.skipped} skipped enclosures. Check shaded rooms against the DWG. Blank areas have no accepted room outline.</p>
    <section aria-label="Interactive engineering review">
 <strong>Engineering review · {issues.length} symbols · {flagged.length} rooms</strong>
 <label style={{display:'block'}}>Locate issue
 <select style={{width:'100%',minWidth:0}} value={target?'s'+symbol:active&&flagged.includes(active)?'r'+selected:''}
 onChange={e=>{const v=e.target.value;pick(v.startsWith('s')?v.slice(1):'');select(v.startsWith('r')?v.slice(1):'');}}>
 <option value="">Whole floor</option>
 {issues.map(m=><option key={'s'+m.handle} value={'s'+m.handle}>{m.code} · {m.handle} · {byHandle.get(m.handle)?.owner?'Verify ownership':'No confirmed room'}</option>)}
 {flagged.map(r=><option key={'r'+r.handles[0]} value={'r'+r.handles[0]}>{r.name} · {r.handles[0]} · {r.flags.join(', ')||'Verify room use'}</option>)}
 </select></label>
 <p role="status">{target?target.code+' '+symbol+' · '+(owner?'Check proposed room '+owner:'Identify the enclosing room')+'. Compare the circled center with wall faces on the source plan.':active?active.name+' · '+(active.flags.join(' · ')||'Check the room use and perimeter')+'. Verify the highlighted outline against the source plan.':'Select an issue or a marked location to inspect it.'}</p>
 <small>Keep unresolved items on hold until independently verified within 2 mm.</small>
 </section>
 <label>Inspect room <select style={{maxWidth:'100%'}} value={selected} onChange={e=>{pick('');select(e.target.value);}}>
      <option value="">Whole floor</option>
      {rooms.map((r,i)=><option key={i} value={r.handles[0]}>{r.name} · {r.handles[0]}</option>)}
    </select></label>
    <svg role="img" aria-label="Room boundaries and CAD object ownership" viewBox={[x-pad,y-pad,w+2*pad,h+2*pad].join(' ')}
      style={{display:'block',width:'100%',height:'clamp(220px,40vh,460px)',background:'#f8fafc'}}>
      {rooms.map((r,i)=><path key={i} style={{cursor:"pointer"}} onClick={()=>{pick("");select(r.handles[0]??"");}} fillRule="evenodd" opacity={active&&active!==r ? .15 : .75}
        d={(r.region?.rings??[r.outline]).map(ring=>'M'+ring.map(p=>p.x+','+p.y).join('L')+'Z').join(' ')}
        fill={r.flags.length?'#fed7aa':r.recovered?'#99f6e4':'#bfdbfe'} stroke={active===r?"#1d4ed8":"#64748b"} strokeWidth={active===r?pad/7:pad/30}>
        <title>{r.name} · {r.handles[0]}</title></path>)}
      <path d={g.walls.map(([a,b])=>'M'+a.x+','+a.y+'L'+b.x+','+b.y).join(' ')} stroke="#475569" strokeWidth={pad/40}/>
      {objects.map((m,i)=>{
        const a=byHandle.get(m.handle);
        const ok=a&&!a.held;
        return <g key={i} style={{cursor:ok?"default":"pointer"}} onClick={()=>{if(!ok){select("");pick(m.handle);}}} transform={'translate('+m.point.x+' '+m.point.y+')'}>
          <title>{m.code} · {m.handle} · {a?.owner??'No room'}</title>
          {ok?<circle r={pad/7} fill="#164e63"/>:<path d={'M-'+pad/5+',0h'+2*pad/5+'M0,-'+pad/5+'v'+2*pad/5} stroke="#be123c" strokeWidth={pad/9}/>}
        </g>;
      })}
     {!target&&aPoint&&bPoint&&<line x1={aPoint.x} y1={aPoint.y} x2={bPoint.x} y2={bPoint.y} stroke="#be123c" strokeWidth={pad/5} pointerEvents="none"/>}
 {target&&<circle cx={target.point.x} cy={target.point.y} r={pad*.78} fill="none" stroke="#be123c" strokeWidth={pad/6} pointerEvents="none"/>}
 </svg>
    <small>Blue rooms · Teal reconstructed · Orange boundary review · Dots assigned · Red crosses need review</small>
    {active&&<p>{active.recovered?'Confirm room use. ':''}{active.flags.join(' · ')} {assigned.map(a=>a.code+' '+a.handle+(a.held?' (check)':'')).join(' · ')||'No CAD objects assigned.'}</p>}
    {!!(c.unassigned+c.review)&&<p>Check symbol centers and wall faces in the source drawing before accepting room assignments.</p>}
  <details key={base.kind+base.handle} open>
 <summary>Clarify {target?'fixture ownership':active?'boundary and measurement':'floor elevation'} · {target?.code??active?.name??level.title}</summary>
 {active&&!target&&<label>Highlighted edge<select style={{width:'100%'}} value={index} onChange={e=>choose(Number(e.target.value))}>{active.outline.map((a,i)=>{const b=active.outline[(i+1)%active.outline.length]!;return <option key={i} value={i}>Edge {i+1} · {(Math.hypot(a.x-b.x,a.y-b.y)*g.mmPerPoint).toFixed(2)} mm</option>})}</select></label>}
 {!register.canEdit&&<p>Reviewer access required.</p>}
 <EvidenceForm key={evidenceKey(base)+register.version} {...{path,level,register,update,base}}/>
 </details>
 </details>;
}

const svgUrl=(svg:string)=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
const count=(n:number,one:string)=>n+' '+one+(n===1?'':'s');

/** The four first-draft sheets of one floor, next to the things a person still has to check. */
export function DraftSheets({onStudy,remember,model:initialModel,progress,failed:scanFailures,retryScan,enableScan,level:initialLevel,register,primary,path,prompts,resume,project,picker}:{
  onStudy:(s:Study)=>void;remember:(register:Register)=>void;model:ReturnType<typeof assemble>;progress:string;failed:string[];retryScan:()=>void;enableScan:(value:boolean)=>void;
  level:Level;register:Register;primary:boolean;path:string;prompts:Question[];resume:boolean;project:string;picker:ReactNode
}){
  const [answers,save]=useState(register);
  const recognize=useRef(false);
  const [stages,updateStages]=useState<boolean[]>([]);
  const cards=useRef<HTMLDivElement>(null);
  const jump=useRef(false);
 const guide=useRef<HTMLDivElement>(null);
 const questionPanel=useRef<HTMLDivElement>(null);
 const conflictsPanel=useRef<HTMLDetailsElement>(null);
  const [running,start]=useState(resume);
  useEffect(()=>{if(running)enableScan(true)},[running,enableScan]);
  const [attempt,retry]=useState(0);
  const [result,finish]=useState<DraftPackage>();
  const [phase,notify]=useState('');
  const [blocked,block]=useState(false);
  const [error,fail]=useState('');
  const viewport=initialLevel.source.geometry?.viewport;
  const version=primary?answers.version:0;
  const set=result?.revision===version?result:undefined;
  const model=useMemo(()=>{
    const marks=set?.recognizedMarks;
    if(!marks)return initialModel;
    return assemble(initialModel.levels.map(l=>l.id===initialLevel.id&&l.source.geometry?
      {...l.source,geometry:{...l.source.geometry,marks}}:l.source));
  },[initialModel,initialLevel.id,set]);
  const level=model.levels.find(l=>l.id===initialLevel.id)??initialLevel;
  const geometry=level.source.geometry;
  const queue=clarificationQueue(primary?set?.activeQuestions??prompts:[],answers);
  const open=queue.ready;
  const [amend,chooseDecision]=useState('');
  const selectedDecision=set?.activeQuestions.find(q=>q.key===amend&&answers.answers[q.key]);
  const display=selectedDecision?[selectedDecision]:open;
  const supplied=useRef<number|undefined>(undefined);
  const editing=useRef(false);
  const [changed,markChanged]=useState(false);
  const [refresh,checkAgain]=useState(0);
  const [syncError,syncFail]=useState('');
  useEffect(()=>{
    if(!running||!viewport||!primary)return;
    const controller=new AbortController();
    const signal=controller.signal;
    let busy=false;
    async function sync(){
      if(busy||signal.aborted||document.hidden)return;
      busy=true;
      try{
        const latest=await api<{version:number}>(path+'/revision?source='+encodeURIComponent(answers.source),{signal,cache:'no-store'});
        if(signal.aborted)return;
        syncFail('');
        if(latest.version<=version)return;
        if(editing.current){markChanged(true);return;}
        const fresh=await api<{register:Register}>(path,{signal,cache:'no-store'});
        if(signal.aborted)return;
        if(fresh.register.source!==answers.source){syncFail('DWG changed. Reload the floor before continuing.');return;}
        if(editing.current){markChanged(true);return;}
        if(fresh.register.version>version){
          markChanged(false);save(fresh.register);remember(fresh.register);
        }
      }catch{
        if(!signal.aborted)syncFail('Reviewer sync interrupted. Retrying automatically.');
      }finally{busy=false}
    }
    const timer=window.setInterval(sync,20000);
    window.addEventListener('focus',sync);
    if(refresh)void sync();
    return ()=>{controller.abort();window.clearInterval(timer);window.removeEventListener('focus',sync)};
  },[running,path,answers.source,version,viewport,primary,refresh]);
  useEffect(()=>{
    if(!running||!viewport)return;
    if(supplied.current===version){supplied.current=undefined;return;}
    const controller=new AbortController();
    fail('');
    updateStages([]);block(false);
    void generateView(path,answers.source,version,viewport,controller.signal,updateStages,notify,recognize.current).then(data=>{
      if(!controller.signal.aborted){recognize.current=false;finish(data);remember(answers)}
    }).catch(e=>{
      if(controller.signal.aborted)return;
      block(e instanceof ApiError&&e.status<500&&![408,429].includes(e.status));
      if(e instanceof ApiError&&e.status===409)checkAgain(v=>v+1);
      fail(e instanceof Error?e.message:'Could not generate sheets.');
    });
    return ()=>controller.abort();
  },[running,path,answers.source,version,viewport,attempt]);
  useEffect(()=>{
    if(set&&jump.current&&cards.current){
      jump.current=false;guide.current?.scrollIntoView({block:'start'});guide.current?.focus({preventScroll:true});
    }
  },[set]);
  const assets=useMemo(()=>set?.drawings.map(item=>item?{svg:svgUrl(item.plan.svg),dxf:'data:text/plain;charset=utf-8,'+encodeURIComponent(item.plan.dxf)}:null),[set]);
 function downloadSet(){
 if(!set)return;
 const url=URL.createObjectURL(new Blob([preliminaryHtml(set)],{type:'text/html;charset=utf-8'}));
 const link=document.createElement('a');
 link.href=url;link.download=stem+'.html';
 try{link.click()}finally{setTimeout(()=>URL.revokeObjectURL(url),60000)}
 }
  const [large,enlarge]=useState<number>();
  const [focus,locate]=useState<string>();
  const [filter,search]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const held=level.spaces.filter(s=>s.flags.length);
  const matches=held.filter(s=>[s.name,...s.handles,s.unit?.handle,s.unit?.label,s.number,s.apartment].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const unsure=level.assignments.filter(a=>a.held);
  const symbols=level.unassigned.length+unsure.length;
  const {failed,unknown,checked}=level.review;
  const generated=set?.drawings.filter(Boolean).length??0;
  const paths=set?.drawings.reduce((n,d)=>n+(d?.plan.checks.length??0),0)??0;
  const connectionHolds=set?.drawings.some(d=>d&&(d.fire?.held||d.electrical?.held||d.mechanical?.held||d.plumbing?.held||d.services.some(s=>!s.sources)||d.connections.outside.length||d.connections.terminals.some(t=>!t.linked)));
  const engineeringPanel=useRef<HTMLDetailsElement>(null);
  const [initialTrade,startTrade]=useState(0);
  const [selected,selectRoom]=useState('');
  const room=selected?level.spaces.find(r=>r.handles[0]===selected):undefined;
  const pending=set?.schedule?.filter(row=>row.checks.length).length??0;
  const coordination=set?.coordination;
  const [page,pageTo]=useState(0);
  const total=coordination?.contacts.length??0;
  const size=20;
  const startRow=Math.min(page,Math.max(0,Math.ceil(total/size)-1))*size;
  const todo=[set?.recognition?.pending,queue.blocked.length,queue.waiting.length,coordination?.incomplete||coordination?.contacts.length,pending,connectionHolds,held.length,symbols,failed.length,unknown.length,open.length,paths,set?disciplines.length-generated:0].filter(Boolean).length;
  const stem=set?set.source.replace(/[^A-Za-z0-9_-]+/g,'-')+'-R'+set.revision+'-PRELIMINARY':'';
  const opened=large===undefined?undefined:set?.drawings[large];
  const conflict=coordination?.contacts.find(c=>c.key===focus);
  const detail=conflict&&opened?.plan.svg.replace(/viewBox="[^"]+"/,
    'viewBox="'+[conflict.point.x-80,conflict.point.y-80,160,160].join(' ')+'"');
  const ask=!!(running&&primary&&display.length&&drawable(geometry));
 const inspect=!!(coordination?.incomplete||coordination?.contacts.length);
 function advanceReview(){
   const target=ask?questionPanel.current:inspect?conflictsPanel.current:cards.current;
   if(target instanceof HTMLDetailsElement)target.open=true;
   target?.scrollIntoView({block:'start'});
   target?.focus({preventScroll:true});
 }
 return <section aria-label="First drafts"  className="drafts">
    <div className="drafts-head"><h2>{level.title}</h2>{picker}
      {!running&&<button type="button" disabled={!viewport} onClick={()=>{recognize.current=answers.canEdit;jump.current=true;start(true)}}>Generate this floor</button>}
      {!!generated&&<button type="button" className="secondary" onClick={downloadSet}><Icon k="download"/>Download preliminary set</button>}</div>
    <div className="panel" aria-live="polite" style={{overflowWrap:'anywhere'}}>
      {!viewport?'No usable DWG viewport. Check the source sheet.':error?<><span role="alert">{error}</span> {!blocked&&<button onClick={()=>{fail('');retry(n=>n+1)}}>Retry connection</button>} <a href={project}>Floor setup</a> <a href={project+'/plans'}>Review plans</a></>:
        !running?'Draws plumbing, mechanical, electrical and sprinkler for this floor only.':
        !set?(phase||'Reading drawing…'):
        <strong>{generated} of {disciplines.length} preliminary sheets · {paths} paths to check · {open.length} open questions · R{version}</strong>}
    </div>
    {running&&!set&&!error&&viewport&&stages.length>0&&<TradeProgress stages={stages}/>}
    {error&&blocked&&!!(failed.length+unknown.length)&&<details><summary>Review dimension holds</summary>
      {[...failed,...unknown].map((c,i)=><p key={i}>CAD {c.handle} · {c.label} · {c.delta===null?'Unreadable':c.delta.toFixed(3)+' mm difference'}</p>)}
    </details>}
 {set&&!error&&<div className="draft-guide" ref={guide} tabIndex={-1}>
 <div><strong>{ask?'Next · Answer a routing question':inspect?'Next · Check route crossings':'Next · Review the drawings'}</strong>
 <p>{ask?display[0]?.title:inspect?'Plan crossings need elevation and clearance checks. They are not confirmed 3D clashes.':todo?'Review the remaining holds before submitting drawings.':'Verify the preliminary sheets before submitting them for approval.'}</p>
 {ask&&inspect&&<small>{coordination?.contacts.length} plan crossings flagged for later clearance review</small>}</div>
 <button type="button" onClick={advanceReview}>{ask?'Answer question':inspect?'Compare routes':'View sheets'}</button>
 <a href="#building-run">Back to building</a></div>}
 {set&&<QualityReview key={level.id+':'+version} set={set}/>}
 {drawable(geometry)&&<Overlay key={level.id+":"+version+":"+Boolean(set)} g={geometry} answers={primary?answers.answers:undefined} generated={!!set} verified={level.checksOk&&!!level.floorTransform}/>}
    {<FloorCoverage key={level.id} level={level} path={path} register={primary?answers:{...answers,canEdit:false}} update={next=>{if(next.version!==version)supplied.current=next.version;save(next);remember(next);}}/>}
    {set?.recognition&&viewport&&drawable(geometry)&&<>
      <SymbolReview path={path} viewport={viewport} data={set.recognition} g={geometry} canEdit={answers.canEdit}
        refresh={()=>{finish(undefined);retry(n=>n+1)}}/>
      {set.recognition.state==='available'&&answers.canEdit&&<button type="button" onClick={()=>{
        recognize.current=true;finish(undefined);retry(n=>n+1);
      }}>Recognize unmatched symbols · billable AI</button>}
    </>}
    {running&&primary&&<div aria-live="polite">
      {syncError&&<p>{syncError}</p>}
      {changed&&<p>Another reviewer saved changes. Your unsaved input is still here. <button type="button"
        onClick={()=>{editing.current=false;checkAgain(n=>n+1)}}>Discard unsaved input and resume</button></p>}
      {set&&<div className="panel" style={{overflowWrap:'anywhere'}}>
        {set.design&&<p>{set.design.message}</p>}
        <strong>Routing decisions · R{version} · {Object.keys(answers.answers).length} recorded</strong>
        {!!queue.deferred&&<p>{queue.deferred} crossing questions will be reassessed after inlet placement.</p>}
        {!!queue.waiting.length&&<p>{queue.waiting.length} openings await independent review. Drafting resumes when the decision arrives.</p>}
        {!!queue.blocked.length&&<p>{queue.blocked.length} crossings need identifiable DWG wall handles. Review the source drawing.</p>}
        {!open.length&&!queue.waiting.length&&!queue.blocked.length&&<p>No routing questions remain. Review the sheet holds below.</p>}
        {!!answers.history?.length&&<details><summary>Decision history</summary>
          {set.activeQuestions.filter(q=>answers.answers[q.key]).map(q=><button type="button" key={q.key} onClick={()=>chooseDecision(q.key)}>Review {q.title}</button>)}
          {[...answers.history].reverse().map(h=><div key={h.version}>R{h.version} · {h.key} · {h.action} · {new Date(h.at).toLocaleString()}</div>)}
        </details>}
        {selectedDecision&&<button type="button" onClick={()=>chooseDecision("")}>Return to current questions</button>}
        {drawable(geometry)&&!!display.length&&<div ref={questionPanel} tabIndex={-1} style={{scrollMarginTop:86}} onChangeCapture={()=>{editing.current=true}} onClickCapture={e=>{
          if((e.target as Element).closest('svg,button[type="submit"]')||(e.target as Element).textContent==='Preview suggested point')editing.current=true;
        }}>
          <Clarifications guided path={path} g={geometry} register={answers} prompts={display} onSave={(next,_,resumed)=>{
            chooseDecision("");editing.current=false;markChanged(false);fail('');
            if(resumed&&next.version!==version){supplied.current=next.version;finish(resumed)}
            remember(next);save(next);enlarge(undefined);
          }}/>
        </div>}
      </div>}
    </div>}
    {running&&<BuildingIntelligence model={model} level={level} progress={progress} failed={scanFailures} retry={retryScan} set={set}/>}
    {coordination&&<details ref={conflictsPanel} tabIndex={-1} className="panel" style={{scrollMarginTop:86,overflowWrap:'anywhere'}}>
      <summary>Plan coordination · {coordinationStatus(coordination)}</summary>
      {coordination.incomplete&&<p role="alert">Coordination stopped. {coordination.reason} Counts are partial. All paths remain held.</p>}
      <p>Orange diamonds mark centerlines crossing or within 2 mm. Check actual sizes, elevations and clearance before approval.</p>
      {total>size&&<div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
        <button type="button" className="secondary" disabled={!startRow} onClick={()=>pageTo(startRow/size-1)}>Previous</button>
        <span aria-live="polite">{startRow+1}–{Math.min(total,startRow+size)} of {total} conflicts</span>
        <button type="button" className="secondary" disabled={startRow+size>=total} onClick={()=>pageTo(startRow/size+1)}>Next</button>
      </div>}
      {coordination.contacts.slice(startRow,startRow+size).map(c=><div key={c.key} style={{marginBlock:10}}>
        <strong>{c.key} · {c.gapMm.toFixed(3)} mm</strong> · {c.paths.join(' / ')}
        <p>{c.review}</p>
        <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
          {c.pair.map(t=>{
            const i=trades.indexOf(t);
            return <button key={t} type="button" className="secondary" disabled={!set?.drawings[i]}
              onClick={()=>{locate(c.key);enlarge(i);dialog.current?.showModal()}}>View {disciplines[i]} · {c.key}</button>;
          })}
        </div>
      </div>)}
      {!!coordination.moved.length&&<details><summary>Automatic detours</summary>
        {coordination.moved.map((path,i)=><p key={i}>{path}</p>)}
      </details>}
    </details>}
    {set&&<details ref={engineeringPanel} className="panel"  style={{overflowWrap:'anywhere'}}>
      <summary>Engineering · {set.schedule?.length?(set.schedule.filter(r=>r.calculated).length+' calculated · '+pending+' need review'):'Confirm room assignments'}</summary>
      <p>Choose a room to enter its design basis. Saving recalculates all four sheets. Plan lengths exclude vertical runs and allowances.</p>
      <label>Room <select style={{maxWidth:'100%'}} value={selected} onChange={e=>selectRoom(e.target.value)}>
        <option value="">Select a room</option>
        {level.spaces.filter(r=>!r.kind&&r.handles[0]&&level.spaces.filter(x=>x.handles[0]===r.handles[0]).length===1)
          .map(r=><option key={r.handles[0]} value={r.handles[0]}>{r.number} {r.name} · {r.handles[0]}</option>)}
      </select></label>
      {room&&<div ref={questionPanel} tabIndex={-1} style={{scrollMarginTop:86}} onChangeCapture={()=>{editing.current=true}}><Engineering resolve={resolveStudies(level,set.studies??[])} initialTrade={initialTrade} key={selected+'-'+initialTrade} level={level} room={room} path={path} source={answers.source}
        canEdit={answers.canEdit} saved={set.studies?.find(s=>s.handle===selected)}
        onSave={s=>{editing.current=false;onStudy(s);finish(undefined);fail('');retry(n=>n+1)}}/></div>}
    </details>}
    {running&&!primary&&<p>Secondary viewport · review only. Routing answers apply to the primary view.</p>}
    {running&&
    <div className="drafts-grid">
      {set?<div className="draft-cards" ref={cards} tabIndex={-1} style={{scrollMarginTop:80}}>{disciplines.map((name,i)=>{
        const item=set.drawings[i];
        const schedule=item?.fire??item?.electrical??item?.mechanical;
        const label=item?.fire?'Fire protection':item?.electrical?'Electrical':'HVAC';
        return <article key={name} className="draft-card" aria-label={name+' sheet'}>
          <header><h3>{name}</h3>{item?<span className={'chip '+('warning')}>{item.plan.checks.length?count(item.plan.checks.length,'path')+' to check':'Review connections'}</span>:<span className="chip">Not drawn</span>}</header>
          {item?<>
            <button className="draft-image" aria-label={'Enlarge the '+name+' sheet'} onClick={()=>{enlarge(i);dialog.current?.showModal()}}><img loading="lazy" decoding="async" alt={item.plan.routing.name+' automatic sheet'} src={assets?.[i]?.svg}/></button>
            <p>{item.summary}. {item.assigned} of {item.physical} CAD blocks matched to a room.</p>
            {schedule&&<details style={{overflowWrap:'anywhere'}}>
              <summary>{label} · {schedule.rows.length} entries · {schedule.held} to check</summary>
              <p>{item.fire?'Preliminary velocity sizing for traced heads only. Confirm hazard, obstructions and full hydraulic calculations.':item.electrical?'Proposed circuits use connected loads. Panel totals include reconciled rooms only. Check protection and vertical runs.':'Arrows show airflow. Plan lengths exclude vertical runs. Diameters are velocity minimums.'}</p>
              {schedule.services.map(s=><div key={s.id} style={{color:(item.fire?fireColors:item.electrical?electricalColors:airColors)[s.id]}}>{s.name} · {s.metres} m</div>)}
              {schedule.rows.map(row=><details key={row.owner??row.name}>
                <summary>{row.name} · {row.checks.length?row.checks.length+' checks':'Review sizing'}</summary>
                {row.values.map((v,j)=><div key={j}>{v}</div>)}
                {!!row.checks.length&&<ul>{row.checks.map(c=><li key={c}>{c}</li>)}</ul>}
                {row.owner&&<button type="button" className="secondary" onClick={()=>{
                  if(!editing.current){startTrade(item.fire?3:item.electrical?2:1);selectRoom(row.owner!)}
                  else fail('Save your changes before switching rooms.');
                  if(engineeringPanel.current){
                    engineeringPanel.current.open=true;
                    engineeringPanel.current.scrollIntoView({block:'start'});
                  }
                }}>Review {label} inputs</button>}
              </details>)}
            </details>}
            {item.plumbing?<details style={{overflowWrap:'anywhere'}}>
              <summary>Plumbing connections · {item.plumbing.terminals} required · {item.plumbing.held} to check</summary>
              <p>Arrows show proposed direction. Lengths count shared segments once per service and exclude vertical runs. Check sizes and elevations in Engineering.</p>
              {item.plumbing.groups.map(group=><details key={group.id}>
                <summary><strong style={{color:plumbingColors[group.id]}}>{group.name}</strong> · {(group.uniqueMm/1000).toFixed(2)} m · {group.rows.filter(r=>r.traced).length}/{group.rows.length} traced</summary>
                {group.stacks.map(stack=><p key={stack}>{stack}</p>)}
                {group.rows.map(row=><details key={row.handle}>
                  <summary>{plumbingLine(group,row)} · {row.checks.length?'Check':'Review'}</summary>
                  {row.reference&&<p>{row.reference}</p>}
                  {!!row.checks.length&&<ul>{row.checks.map(reason=><li key={reason}>{reason}</li>)}</ul>}
                  {row.owner&&<button type="button" className="secondary" onClick={()=>{
                    startTrade(0);selectRoom(row.owner!);
                    if(engineeringPanel.current){
                      engineeringPanel.current.open=true;
                      engineeringPanel.current.scrollIntoView({block:'start'});
                    }
                  }}>Review room inputs</button>}
                </details>)}
              </details>)}
            </details>:item.services.map(s=>{
              const {gaps,total}=s;
              return <p key={s.id}><strong>{s.name}</strong> · {s.paths} paths · {total-gaps}/{total} CAD terminals traced
                <br/>{!s.sources?'Locate the '+s.source:s.sources>1&&gaps?'Confirm which '+s.source+' serves each terminal':gaps?'Review route gaps':'Verify assignments and sizing'}</p>;
            })}
            <details style={{overflowWrap:'anywhere'}}><summary>Room sizing · {set.schedule?.filter(r=>r.trade===item.plan.trade&&r.calculated).length??0} calculated · {set.schedule?.filter(r=>r.trade===item.plan.trade&&r.checks.length).length??0} need review</summary>
              <p>Room estimates only. Verify actual routing, elevations and shared mains.</p>
              {set.schedule?.filter(r=>r.trade===item.plan.trade).map(r=><details key={r.handle}>
                <summary>{r.room} · {r.handle} · {r.checks.length?'Held':'Review'} · R{r.revision}</summary>
                <p>{r.reference||'Enter a design basis'}</p>
                {!!r.automatic.length&&<p>Calculated inputs · {r.automatic.join(' · ')}</p>}
                {!!r.shared.length&&<p>Shared criteria · {r.shared.join(' · ')}</p>}
                {!!r.checks.length&&<p>{r.checks.join(' · ')}</p>}
                {Object.entries(r.values).map(([k,n])=><div key={k}>{k} <strong>{Number(n.toPrecision(7))}</strong></div>)}
              </details>)}
            </details>
            <details><summary>What is on hold</summary><p>{item.plan.routing.holds.join(' ')||'Nothing on this sheet.'}</p></details>
            <footer><a download={stem+'-'+item.plan.trade+'.dxf'} href={assets?.[i]?.dxf}>DXF</a>
              <a download={stem+'-'+item.plan.trade+'.svg'} href={assets?.[i]?.svg}>SVG</a></footer>
          </>:<p>Check for missing symbols or ambiguous CAD handles on this sheet.</p>}
        </article>;
      })}</div>:
      !error?null:<div className="panel draft-blocked"><h3>The sheets are on hold</h3><p>Verify the floor, grid, wall geometry and at least three distinct dimensions within 2 mm. The list beside this shows what is missing.</p></div>}
      <aside>
        <div className="panel todo"><h3>{todo?count(todo,'thing')+(todo===1?' needs':' need')+' a person':'Review the building checks above'}</h3>
          <p>Clear these before you rely on the sheets.</p>
          {(coordination?.incomplete||!!coordination?.contacts.length)&&<p>Open Plan coordination to compare affected sheets.</p>}
          {!!set?.recognition?.pending&&<p>Open Symbol recognition to review unmatched DWG blocks.</p>}
          {!!pending&&<p>Open Engineering above to resolve {pending} held room and discipline checks.</p>}
          {!!paths&&<p>{paths} paths need review. Open the holds on each sheet.</p>}
          {set&&generated<disciplines.length&&<p>Missing sheets · {disciplines.filter((_,i)=>!set.drawings[i]).join(', ')}</p>}
          {!!open.length&&<p>Open Engineering clarifications above to answer {open.length} questions.</p>}
          {!!held.length&&<details><summary>{count(held.length,'room')} held</summary>
            <p>Their outline or label is not certain in the DWG.</p>
            <label>Find a room or apartment<input value={filter} onChange={e=>search(e.target.value)}/></label>
            <ul>{matches.map(s=><li key={s.handles[0]}><b>{s.number} {s.name}</b><small>{s.flags.join('. ')}. CAD {s.handles[0]}</small></li>)}</ul>
            {!matches.length&&<p>No held rooms match this search.</p>}
          </details>}
          {!!symbols&&<details><summary>{count(symbols,'symbol')} to verify</summary>
            <p>Check the insertion point and the wall face.</p>
            <ul>{unsure.map(a=><li key={a.handle}><b>{a.trade} {a.code}</b><small>CAD {a.handle}. Possibly in {level.spaces.find(s=>s.handles[0]===a.owner)?.name} ({a.owner})</small></li>)}</ul>
            {!!level.unassigned.length&&<p>No room found for CAD {level.unassigned.join(', ')}</p>}
          </details>}
          {!!failed.length&&<p><b>{count(failed.length,'dimension')} over 2 mm.</b> Check the drawing against the printed value.</p>}
          {!!unknown.length&&<p><b>{count(unknown.length,'dimension')} unreadable.</b> Read them from the architect’s plan.</p>}
          <p className="row"><a href={project+'/plans'}>Check plan sheets</a><a href={project}>Open floors</a></p>
        </div>
        <div className="panel largest">
          {set&&(set.warning?<p role="note" className="floor-warning"><strong>Drawn with a warning.</strong> {set.warning.text}</p>:<div><span className="mono">{set.maxError.toFixed(3)} mm</span> largest error</div>)}
          <p>{count(checked,'readable dimension')} on the plan. The limit is 2 mm.</p>
        </div>
        <div className="panel"><p>Blue is a CAD origin and orange is a concept. Red touches a wall and purple is within 2 mm of one. Dashed routes need review.</p>
        <p>Not for construction. Verify sizes, coverage, openings, elevations and three independent checkpoints before approval. Only saved routing answers are used. Save a clarification above to regenerate the set. Review engineering holds on the <a href={project}>Building</a> page.</p></div>
      </aside>
    </div>}
    <dialog className="draft-large" ref={dialog} aria-label="Enlarged sheet" onClose={()=>{enlarge(undefined);locate(undefined)}}>
      <button className="dismiss" aria-label="Close" onClick={()=>dialog.current?.close()}>×</button>
      {opened&&<><h2>{conflict&&conflict.key+' · '}{opened.plan.routing.name}</h2>
        {conflict&&<><p>{conflict.paths.join(' / ')} · Check elevations and outside clearances.</p>
          {conflict.pair.map(t=><button type="button" className="secondary" key={t}
            disabled={!set?.drawings[trades.indexOf(t)]} aria-pressed={large===trades.indexOf(t)}
            onClick={()=>enlarge(trades.indexOf(t))}>{disciplines[trades.indexOf(t)]}</button>)}
          <button type="button" className="secondary" onClick={()=>locate(undefined)}>Full sheet</button></>}
        <div><img alt={opened.plan.routing.name+' enlarged'} style={detail?{width:'100%',height:'min(60dvh,90vw)',objectFit:'contain'}:undefined}
          src={svgUrl(detail??opened.plan.svg)}/></div></>}
    </dialog>
  </section>;
}
