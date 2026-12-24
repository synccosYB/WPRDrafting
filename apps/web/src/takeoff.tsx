import {useState} from 'react';
import {takeoffCsv,takeoffNote,type Item,summarize} from '../../../src/domain/takeoff.ts';

function download(rows:Item[],name:string){
  const url=URL.createObjectURL(new Blob([takeoffCsv(rows)],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;link.download='WPR-preliminary-'+name+'.csv';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function Takeoff({report,partial}:{report:ReturnType<typeof summarize>;partial:boolean}){
  const [floor,chooseFloor]=useState(''),[trade,chooseTrade]=useState(''),[basis,chooseBasis]=useState('');
  const match=(r:Item)=>(!floor||r.floor===floor)&&(!trade||r.trade===trade)&&(!basis||r.basis===basis);
  const [combined,combine]=useState(false);
  const details=report.details.filter(match);
  const totals=combined&&!floor?summarize(details,true).totals:report.totals.filter(match);
  const filters=[{key:'basis',title:'All schedules',value:basis,set:chooseBasis},
    {key:'floor',title:'All floors',value:floor,set:chooseFloor},
    {key:'trade',title:'All disciplines',value:trade,set:chooseTrade}] as const;
  return <details style={{overflowWrap:'anywhere'}}>
    <summary>Equipment &amp; takeoffs · {report.totals.length} groups · {partial?'Partial set':'Preliminary'}</summary>
    <p>{takeoffNote}</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
      {filters.map(f=><select key={f.key} aria-label={f.title} style={{maxWidth:'100%'}} value={f.value} onChange={e=>f.set(e.target.value)}>
        <option value="">{f.title}</option>
        {[...new Set(report.totals.map(r=>r[f.key]))].sort().map(v=><option key={v}>{v}</option>)}
      </select>)}
      {!floor&&<label><input type="checkbox" checked={combined} onChange={e=>combine(e.target.checked)}/> Combine floors</label>}
      <button type="button" className="secondary" disabled={!totals.length} onClick={()=>download(totals,partial?'partial-totals':'totals')}>Totals CSV</button>
      <button type="button" className="secondary" disabled={!details.length} onClick={()=>download(details,partial?'partial-detail':'detail')}>Source detail CSV</button>
    </div>
    {!totals.length&&<p>No matching quantities. Change a filter.</p>}
    {totals.map(r=><details key={r.id}>
      <summary>{r.floor} · {r.trade} · {r.basis} · {r.item} · {r.quantity===null?'Review':r.quantity.toFixed(r.unit==='m'?3:0)+' '+r.unit} · {r.state}</summary>
      <p>{[r.material,r.size,r.reference].filter(Boolean).join(' · ')}</p>
    </details>)}
  </details>;
}