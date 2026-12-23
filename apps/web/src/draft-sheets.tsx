import {BuildingIntelligence} from './building-intelligence.tsx';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {assemble} from '../../../src/domain/dwg-building.ts';
import {disciplines} from '../../../src/domain/architecture.ts';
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
export function DraftSheets({remember,model,progress,failed:scanFailures,retryScan,enableScan,level,register,primary,path,prompts,resume,project,picker}:{
  remember:(register:Register)=>void;model:ReturnType<typeof assemble>;progress:string;failed:string[];retryScan:()=>void;enableScan:(value:boolean)=>void;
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
  const todo=[connectionHolds,held.length,symbols,failed.length,unknown.length,open.length,paths,set?disciplines.length-generated:0].filter(Boolean).length;
  const stem=set?set.source.replace(/[^A-Za-z0-9_-]+/g,'-')+'-R'+set.revision+'-PRELIMINARY':'';
  const opened=large===undefined?undefined:set?.drawings[large];
  return <section aria-label="First drafts" className="drafts">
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
    <dialog className="draft-large" ref={dialog} aria-label="Enlarged sheet" onClose={()=>enlarge(undefined)}>
      <button className="dismiss" aria-label="Close" onClick={()=>dialog.current?.close()}>×</button>
      {opened&&<><h2>{opened.plan.routing.name}</h2><div><img alt={opened.plan.routing.name+' enlarged'} src={svgUrl(opened.plan.svg)}/></div></>}
    </dialog>
  </section>;
}
