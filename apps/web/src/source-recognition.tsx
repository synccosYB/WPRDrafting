import {useState} from 'react';
import {useWrite} from './api.ts';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import type {Geometry} from '../../../src/domain/trade-drawing.ts';
import type {Recognition} from '../../../src/domain/symbol-recognition.ts';
type Audit={report?:Recognition;marks:Geometry['marks'];maxError:number};
export function SourceRecognition({path,viewport,title,marks,canEdit,source,version}:{
  path:string;viewport:string;title:string;marks:Geometry['marks'];canEdit:boolean;source:string;version:number
}){
  const recognition=useWrite();
  const [current,showAudit]=useState<Audit>();
  return <section aria-label="Source recognition" className="panel">
    <strong>Source recognition · {title} · {viewport}</strong>
    <p>Check DWG symbols without generating or saving a drawing. New unmatched symbols use billable AI.</p>
    {canEdit&&<button type="button" disabled={recognition.busy} onClick={()=>{
      void recognition.run<Audit>(path+'/recognition',{viewport,source,version},showAudit);
    }}>{recognition.busy?'Checking symbols…':'Check all four disciplines'}</button>}
    {recognition.error&&<p role="alert">{recognition.error}</p>}
    {current&&<p role="status">Maximum error {current.maxError.toFixed(3)} mm · AI {current.report?.state??'not needed'} · {current.report?.pending??0} pending</p>}
    {trades.map((t,i)=>{
      const physical=(current?.marks??marks).filter(m=>m.trade===t&&m.mode==='block');
      const candidates=current?.report?.rows.filter(r=>r.trade===t&&!['Excluded','Confirmed','Duplicate','Invalid anchor'].includes(r.status))??[];
      return <details key={t}><summary>{disciplines[i]} · {physical.length} physical · {candidates.length} AI candidates</summary>
        {physical.map(m=><p key={m.handle}>{m.handle} · {m.code} · {m.source}</p>)}
        {candidates.map(r=><p key={r.handle}>{r.handle} · {r.name} · {r.layer} · {r.code} · {r.certainty} · {r.status}</p>)}
      </details>
    })}
    {current?.report&&<details><summary>Unclassified sources · {current.report.overflow} omitted</summary>
      {[...new Set(current.report.rows.filter(r=>r.status==='Unknown').map(r=>r.layer+' · '+r.name))].map(n=><p key={n}>{n}</p>)}</details>}
  </section>;
}
