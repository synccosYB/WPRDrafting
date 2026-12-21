import { useState } from 'react';
import type { Assessment, Sheet } from '../../../src/domain/architecture.ts';
import { useLoad } from './api.ts';

export function Architecture({projectId}:{projectId:string}){
  const path='/projects/'+encodeURIComponent(projectId)+'/architecture';
  const list=useLoad<Sheet[]>(path);
  const [id,select]=useState('');
  const selected=list.data?.find(s=>s.id===id);
  return <section aria-label="Architectural requirements">
    <h3>Architectural DWGs · Engineering review</h3>
    {list.error?<p role="alert">{list.error.message}</p>:!list.data?<p role="status">Reading sheet index…</p>:
      !list.data.length?<p>No eligible architectural floor DWGs. Check sheet classification in Plan Sets.</p>:
      <label className="form-field">Source floor
        <select value={id} onChange={e=>select(e.target.value)}>
          <option value="">Choose a DWG to scan</option>
          {list.data.map(s=><option key={s.id} value={s.id}>{s.number} · {s.floor} · {s.sha.slice(0,8)}</option>)}
        </select>
      </label>}
    {selected&&<Review key={id} path={path+'/'+id}/>}
  </section>;
}

function Review({path}:{path:string}){
  const state=useLoad<Assessment>(path);
  const [trade,choose]=useState(0);
  if(state.error)return <div role="alert">{state.error.message} <button onClick={state.reload}>Retry</button></div>;
  if(!state.data)return <p role="status">Scanning original DWG labels…</p>;
  const {sheet,areas,common,disciplines,unmatched}=state.data;
  return <>
    <p><strong>On hold · Review only</strong> — {sheet.layout} · page {sheet.page} · {areas.length} use categories · {unmatched} unclassified labels</p>
    <p>Labels suggest uses. Confirm room boundaries and missing spaces. No position is verified. The 2 mm check and engineering review remain required.</p>
    <div className="actions" style={{flexWrap:'wrap'}}>{disciplines.map((name,i)=>
      <button type="button" key={name} className={trade===i?'primary':'secondary'} aria-pressed={trade===i} onClick={()=>choose(i)}>{name}</button>)}</div>
    <p><strong>Inputs needed</strong> · {common[trade]}</p>
    {!areas.length&&<p role="alert">No recognized room labels. Inspect the DWG for outlined text, nested blocks or missing references.</p>}
    <div style={{maxHeight:'34vh',overflowY:'auto',overflowWrap:'anywhere'}}>
      {areas.map(a=><details key={a.name}>
        <summary>{a.name} ({a.evidence.length}) · {a.tasks[trade]}</summary>
        {a.evidence.map((e,i)=><p key={i}>{e.reason} · CAD {e.handle} · sheet X {e.point.x.toFixed(1)} Y {e.point.y.toFixed(1)} pt</p>)}
      </details>)}
    </div>
    <button className="secondary" onClick={state.reload}>Rescan source</button>
  </>;
}
