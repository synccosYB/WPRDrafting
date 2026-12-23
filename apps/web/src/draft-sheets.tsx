import {Engineering} from './engineering.tsx';
import type {Study} from '../../../src/domain/engineering.ts';
import {BuildingIntelligence} from './building-intelligence.tsx';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {assemble} from '../../../src/domain/dwg-building.ts';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import type {Register} from '../../../src/domain/clarifications.ts';
import {Clarifications} from './clarifications.tsx';
import {api} from './api.ts';
import type {Question} from '../../../src/domain/clarifications.ts';
import {preliminaryHtml,drawable,type DraftPackage} from '../../../src/domain/trade-drawing.ts';
import {Icon} from './shell.tsx';

type Level=ReturnType<typeof assemble>['levels'][number];
const svgUrl=(svg:string)=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
const count=(n:number,one:string)=>n+' '+one+(n===1?'':'s');

/** The four first-draft sheets of one floor, next to the things a person still has to check. */
export function DraftSheets({onStudy,remember,model,progress,failed:scanFailures,retryScan,enableScan,level,register,primary,path,prompts,resume,project,picker}:{
  onStudy:(s:Study)=>void;remember:(register:Register)=>void;model:ReturnType<typeof assemble>;progress:string;failed:string[];retryScan:()=>void;enableScan:(value:boolean)=>void;
  level:Level;register:Register;primary:boolean;path:string;prompts:Question[];resume:boolean;project:string;picker:ReactNode
}){
  const [answers,save]=useState(register);
  const [running,start]=useState(resume);
  useEffect(()=>{if(running)enableScan(true)},[running,enableScan]);
  const [attempt,retry]=useState(0);
  const [result,finish]=useState<DraftPackage>();
  const [error,fail]=useState('');
  const viewport=level.source.geometry?.viewport;
  const version=primary?answers.version:0;
  const set=result?.revision===version?result:undefined;
  const geometry=level.source.geometry;
  const open=primary?prompts.filter(q=>{
    const d=answers.answers[q.key];
    return !d || (d.opening && d.opening.state!=='approved');
  }):[];
  useEffect(()=>{
    if(!running||!viewport)return;
    const controller=new AbortController();
    fail('');
    void api<DraftPackage>(path+'/generate',{
      method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json','X-WPR-Request':'1'},
      body:JSON.stringify({requestId:crypto.randomUUID(),source:answers.source,version,viewport}),
    }).then(data=>{if(!controller.signal.aborted){finish(data);remember(answers)}}).catch(e=>{
      if(!controller.signal.aborted)fail(e instanceof Error?e.message:'Could not generate sheets.');
    });
    return ()=>controller.abort();
  },[running,path,answers.source,version,viewport,attempt]);
  const file=useMemo(()=>set?'data:text/html;charset=utf-8,'+encodeURIComponent(preliminaryHtml(set)):'',[set]);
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
  const connectionHolds=set?.drawings.some(d=>d&&(d.services.some(s=>s.sources!==1)||d.connections.outside.length||d.connections.terminals.some(t=>!t.linked)));
  const [selected,selectRoom]=useState('');
  const room=selected?level.spaces.find(r=>r.handles[0]===selected):undefined;
  const pending=set?.schedule?.filter(row=>row.checks.length).length??0;
  const coordination=set?.coordination;
  const todo=[coordination?.incomplete||coordination?.contacts.length,pending,connectionHolds,held.length,symbols,failed.length,unknown.length,open.length,paths,set?disciplines.length-generated:0].filter(Boolean).length;
  const stem=set?set.source.replace(/[^A-Za-z0-9_-]+/g,'-')+'-R'+set.revision+'-PRELIMINARY':'';
  const opened=large===undefined?undefined:set?.drawings[large];
  const conflict=coordination?.contacts.find(c=>c.key===focus);
  const detail=conflict&&opened?.plan.svg.replace(/viewBox="[^"]+"/,
    'viewBox="'+[conflict.point.x-80,conflict.point.y-80,160,160].join(' ')+'"');
  return <section aria-label="First drafts"  className="drafts">
    <div className="drafts-head"><h2>{level.title}</h2>{picker}
      {!running&&<button type="button" disabled={!viewport} onClick={()=>start(true)}>Generate all 4 disciplines</button>}
      {!!generated&&<a className="button-link" download={stem+'.html'} href={file}><Icon k="download"/>Download preliminary set</a>}</div>
    <div className="panel" aria-live="polite" style={{overflowWrap:'anywhere'}}>
      {!viewport?'No usable DWG viewport. Check the source sheet.':error?<><span role="alert">{error}</span> <button onClick={()=>{fail('');retry(n=>n+1)}}>Resume</button> <a href={project+'/plans'}>Review plans</a></>:
        !running?'Generate plumbing, mechanical, electrical and sprinkler sheets together. Saved drawing revisions stay unchanged.':
        !set?'Checking dimensions and preparing four disciplines. Completed stages are saved automatically.':
        <strong>{generated} of {disciplines.length} preliminary sheets · {paths} paths to check · {open.length} open questions · R{version}</strong>}
    </div>
    {running&&<BuildingIntelligence model={model} level={level} progress={progress} failed={scanFailures} retry={retryScan} set={set}/>}
    {coordination&&<details className="panel" style={{overflowWrap:'anywhere'}}>
      <summary>Plan coordination · {coordination.moved.length} rerouted · {coordination.contacts.length} conflicts{coordination.incomplete?' · Incomplete':''}</summary>
      {coordination.incomplete&&<p role="alert">Coordination stopped. Resolve duplicate handles or split this view before relying on the paths.</p>}
      <p>Orange diamonds mark centerlines crossing or within 2 mm. Check actual sizes, elevations and clearance before approval.</p>
      {coordination.contacts.map(c=><div key={c.key} style={{marginBlock:10}}>
        <strong>{c.key} · {c.gapMm.toFixed(3)} mm</strong> · {c.paths.join(' / ')}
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
    {set&&<details className="panel"  style={{overflowWrap:'anywhere'}}>
      <summary>Engineering · {set.schedule?.length?pending+' room and discipline checks held':'Confirm room assignments'}</summary>
      <p>Choose a room to enter its design basis. Saving recalculates all four sheets. Plan lengths exclude vertical runs and allowances.</p>
      <label>Room <select style={{maxWidth:'100%'}} value={selected} onChange={e=>selectRoom(e.target.value)}>
        <option value="">Select a room</option>
        {level.spaces.filter(r=>!r.kind&&r.handles[0]&&level.spaces.filter(x=>x.handles[0]===r.handles[0]).length===1)
          .map(r=><option key={r.handles[0]} value={r.handles[0]}>{r.number} {r.name} · {r.handles[0]}</option>)}
      </select></label>
      {room&&<Engineering key={selected} level={level} room={room} path={path} source={answers.source}
        canEdit={answers.canEdit} saved={set.studies?.find(s=>s.handle===selected)}
        onSave={s=>{onStudy(s);finish(undefined);fail('');retry(n=>n+1)}}/>}
    </details>}
    {running&&set&&primary&&drawable(geometry)&&open.length>0&&
      <Clarifications path={path} g={geometry} register={answers} prompts={open} onSave={next=>{remember(next);save(next);enlarge(undefined);}}/>}
    {running&&!primary&&<p>Secondary viewport · review only. Routing answers apply to the primary view.</p>}
    {running&&
    <div className="drafts-grid">
      {set?<div className="draft-cards">{disciplines.map((name,i)=>{
        const item=set.drawings[i];
        return <article key={name} className="draft-card" aria-label={name+' sheet'}>
          <header><h3>{name}</h3>{item?<span className={'chip '+('warning')}>{item.plan.checks.length?count(item.plan.checks.length,'path')+' to check':'Review connections'}</span>:<span className="chip">Not drawn</span>}</header>
          {item?<>
            <button className="draft-image" aria-label={'Enlarge the '+name+' sheet'} onClick={()=>{enlarge(i);dialog.current?.showModal()}}><img alt={item.plan.routing.name+' automatic sheet'} src={svgUrl(item.plan.svg)}/></button>
            <p>{item.summary}. {item.assigned} of {item.physical} CAD blocks matched to a room.</p>
            {item.services.map(s=>{
              const {gaps,total}=s;
              return <p key={s.id}><strong>{s.name}</strong> · {s.paths} paths · {total-gaps}/{total} CAD terminals traced
                <br/>{!s.sources?'Locate the '+s.source:s.sources>1?'Confirm which '+s.source+' serves each terminal':gaps?'Review route gaps':'Verify assignments and sizing'}</p>;
            })}
            <details style={{overflowWrap:'anywhere'}}><summary>Room sizing · {set.schedule?.filter(r=>r.trade===item.plan.trade&&!r.checks.length).length??0} proposals for review</summary>
              <p>Room estimates only. Verify actual routing, elevations and shared mains.</p>
              {set.schedule?.filter(r=>r.trade===item.plan.trade).map(r=><details key={r.handle}>
                <summary>{r.room} · {r.handle} · {r.checks.length?'Held':'Review'} · R{r.revision}</summary>
                <p>{r.reference||'Enter a design basis'}</p>
                {!!r.checks.length&&<p>{r.checks.join(' · ')}</p>}
                {Object.entries(r.values).map(([k,n])=><div key={k}>{k} <strong>{Number(n.toPrecision(7))}</strong></div>)}
              </details>)}
            </details>
            <details><summary>What is on hold</summary><p>{item.plan.routing.holds.join(' ')||'Nothing on this sheet.'}</p></details>
            <footer><a download={stem+'-'+item.plan.trade+'.dxf'} href={'data:text/plain;charset=utf-8,'+encodeURIComponent(item.plan.dxf)}>DXF</a>
              <a download={stem+'-'+item.plan.trade+'.svg'} href={svgUrl(item.plan.svg)}>SVG</a></footer>
          </>:<p>Check for missing symbols or ambiguous CAD handles on this sheet.</p>}
        </article>;
      })}</div>:
      !error?null:<div className="panel draft-blocked"><h3>The sheets are on hold</h3><p>Verify the floor, grid, wall geometry and at least three distinct dimensions within 2 mm. The list beside this shows what is missing.</p></div>}
      <aside>
        <div className="panel todo"><h3>{todo?count(todo,'thing')+(todo===1?' needs':' need')+' a person':'Review the building checks above'}</h3>
          <p>Clear these before you rely on the sheets.</p>
          {(coordination?.incomplete||!!coordination?.contacts.length)&&<p>Open Plan coordination to compare affected sheets.</p>}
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
          {set&&<div><span className="mono">{set.maxError.toFixed(3)} mm</span> largest error</div>}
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
