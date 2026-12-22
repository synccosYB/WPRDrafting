import {useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {assemble} from '../../../src/domain/dwg-building.ts';
import {disciplines} from '../../../src/domain/architecture.ts';
import type {Register} from '../../../src/domain/clarifications.ts';
import {preliminaryHtml,preliminarySet} from '../../../src/domain/trade-drawing.ts';
import {Icon} from './shell.tsx';

type Level=ReturnType<typeof assemble>['levels'][number];
const svgUrl=(svg:string)=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
const count=(n:number,one:string)=>n+' '+one+(n===1?'':'s');

/** The four first-draft sheets of one floor, next to the things a person still has to check. */
export function DraftSheets({level,register,project,picker}:{level:Level;register:Register|undefined;project:string;picker:ReactNode}){
  const set=useMemo(()=>preliminarySet(level,register?.answers,register?.version),[level,register]);
  const file=useMemo(()=>set?'data:text/html;charset=utf-8,'+encodeURIComponent(preliminaryHtml(set)):'',[set]);
  const [large,enlarge]=useState<number>();
  const [filter,search]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const held=level.spaces.filter(s=>s.flags.length);
  const matches=held.filter(s=>[s.name,...s.handles,s.unit?.handle,s.unit?.label,s.number,s.apartment].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const unsure=level.assignments.filter(a=>a.held);
  const symbols=level.unassigned.length+unsure.length;
  const {failed,unknown,checked}=level.review;
  const todo=[held.length,symbols,failed.length,unknown.length].filter(Boolean).length;
  const stem=set?set.source.replace(/[^A-Za-z0-9_-]+/g,'-')+'-R'+set.revision+'-PRELIMINARY':'';
  const opened=large===undefined?undefined:set?.drawings[large];
  return <section aria-label="First drafts" className="drafts">
    <div className="drafts-head"><h2>{level.title}</h2>{picker}
      {set&&<a className="button-link" download={stem+'.html'} href={file}><Icon k="download"/>Download all four</a>}</div>
    <div className="drafts-grid">
      {set?<div className="draft-cards">{disciplines.map((name,i)=>{
        const item=set.drawings[i];
        return <article key={name} className="draft-card" aria-label={name+' sheet'}>
          <header><h3>{name}</h3>{item?<span className={'chip '+(item.plan.checks.length?'warning':'success')}>{item.plan.checks.length?count(item.plan.checks.length,'path')+' to check':'No held paths'}</span>:<span className="chip">Not drawn</span>}</header>
          {item?<>
            <button className="draft-image" aria-label={'Enlarge the '+name+' sheet'} onClick={()=>{enlarge(i);dialog.current?.showModal()}}><img alt={item.plan.routing.name+' automatic sheet'} src={svgUrl(item.plan.svg)}/></button>
            <p>{item.summary}. {item.assigned} of {item.physical} CAD blocks matched to a room.</p>
            <details><summary>What is on hold</summary><p>{item.plan.routing.holds.join(' ')||'Nothing on this sheet.'}</p></details>
            <footer><a download={stem+'-'+item.plan.trade+'.dxf'} href={'data:text/plain;charset=utf-8,'+encodeURIComponent(item.plan.dxf)}>DXF</a>
              <a download={stem+'-'+item.plan.trade+'.svg'} href={svgUrl(item.plan.svg)}>SVG</a></footer>
          </>:<p>This DWG has no symbols the app can use for this sheet.</p>}
        </article>;
      })}</div>:
      <div className="panel draft-blocked"><h3>The sheets are on hold</h3><p>Verify the floor, grid, wall geometry and at least three distinct dimensions within 2 mm. The list beside this shows what is missing.</p></div>}
      <aside>
        <div className="panel todo"><h3>{todo?count(todo,'thing')+(todo===1?' needs':' need')+' a person':'Nothing is waiting'}</h3>
          <p>Clear these before you rely on the sheets.</p>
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
        <p className="subtle">Blue is a CAD origin and orange is a concept. Red touches a wall and purple is within 2 mm of one. Dashed routes need review.</p>
        <p className="subtle">Not for construction. Verify sizes, coverage, openings, elevations and three independent checkpoints before approval. Only saved routing answers are used. To answer routing questions, open Building model on the <a href={project}>Building</a> page.</p>
      </aside>
    </div>
    <dialog className="draft-large" ref={dialog} aria-label="Enlarged sheet" onClose={()=>enlarge(undefined)}>
      <button className="dismiss" aria-label="Close" onClick={()=>dialog.current?.close()}>×</button>
      {opened&&<><h2>{opened.plan.routing.name}</h2><div><img alt={opened.plan.routing.name+' enlarged'} src={svgUrl(opened.plan.svg)}/></div></>}
    </dialog>
  </section>;
}
