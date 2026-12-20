import {HtmlDownload} from './interactive-proof.tsx';
import { useState } from 'react';
import type { RiserSchedule as Schedule } from '../../../src/domain/riser-schedule.ts';
import { useLoad } from './api.ts';
const units=(value:number|null)=>value===null?'Incomplete':String(value);
export function RiserSchedule({projectId,version}:{projectId:string;version?:number}){
 const [open,setOpen]=useState(false);
 return <section className="panel data-panel" aria-label="Riser schedule"><div className="floor-table-heading"><h2>Riser schedule</h2><button className="secondary" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Hide schedule':'Open riser schedule'}</button></div>{open&&<ScheduleView projectId={projectId} version={version}/>}</section>;
}
export function ScheduleView({projectId,version}:{projectId:string;version?:number}){
 const path='/projects/'+projectId+'/riser-schedule';
 const state=useLoad<Schedule>(path+(version===undefined?'':'?version='+version));
 if(!state.data)return <p role={state.error?'alert':'status'}>{state.error?.message??'Loading riser schedule…'} {state.error&&<button onClick={state.reload}>Retry</button>}</p>;
 const s=state.data,params='?version='+s.version+'&format=';
 return <><strong className="scheduleVersion">Riser draft version {s.version}</strong><div className="actions"><a className="primary-link" href={'/api'+path+params+'pdf'}>Download schedule PDF</a><HtmlDownload url={'/api'+path+params+'pdf'}/><a className="secondary" href={'/api'+path+params+'xlsx'}>Download Excel schedule</a>{version===undefined&&<button className="secondary" onClick={state.reload}>Refresh schedule</button>}</div>
 <div className="usage-totals"><dl><dt>Risers</dt><dd>{s.totals.risers}</dd></dl><dl><dt>Unique floor fixtures</dt><dd>{s.totals.fixtures}</dd></dl><dl><dt>Cold WSFU</dt><dd>{units(s.totals.cold)}</dd></dl><dl><dt>Hot WSFU</dt><dd>{units(s.totals.hot)}</dd></dl>{s.totals.hwr>0&&<dl><dt>HWR risers (separate)</dt><dd>{s.totals.hwr}</dd></dl>}</div>
 <p className="subtle">Engineering review required. Fixture counts are deduplicated by tag per floor; cold and hot supply loads are separate. HWR is excluded from supply totals.</p>
 {s.issues.length>0&&<ul className="status-warning">{s.issues.map(i=><li key={i}>{i}</li>)}</ul>}
 {s.rows.length===0?<p className="info">No risers are saved in this schedule. Proposed groups remain separate until reviewed and saved.</p>:<table className="responsive-table" role="table"><thead role="rowgroup"><tr role="row"><th>Riser / pair</th><th>System / zone</th><th>Floors / fixtures / WSFU</th><th>Totals</th><th>Review</th></tr></thead><tbody role="rowgroup">{s.rows.map(r=><tr role="row" key={r.id}><td className="primary-cell">{r.name}<span className="cell-secondary">Pair: {r.pair}</span></td><td data-label="System / zone">{r.system} / {r.zone}</td><td data-label="Floors">{r.floors.map(l=><div key={l.floorId}>{l.floor}: {l.fixtures} fixtures · {l.system==='HWR'?'HWR review':l.system==='Cold'?units(l.cold)+' cold WSFU':units(l.hot)+' hot WSFU'}</div>)}</td><td data-label="Totals">{r.fixtures} fixtures<br/>Cold: {units(r.cold)}<br/>Hot: {units(r.hot)}</td><td data-label="Review">{r.issues.length?r.issues.join('; '):'No flags'}</td></tr>)}</tbody></table>}</>;
}
