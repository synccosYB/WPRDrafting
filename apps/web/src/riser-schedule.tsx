import {HtmlDownload} from './interactive-proof.tsx';
import { useState } from 'react';
import type { RiserSchedule as Schedule } from '../../../src/domain/riser-schedule.ts';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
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
 const page=version===undefined,{risers,fixtures,cold,hot}=s.totals;
 const runs=(r:Row)=>r.floors.length>1?r.floors[0]!.floor+' to '+r.floors.at(-1)!.floor:r.floors[0]?.floor??'';
 return <>
 <div className="page-head"><div>{page?<h1>Riser schedule</h1>:null}
   <p>{s.rows.length?<><strong>{risers} {risers===1?'riser serves':'risers serve'} {fixtures} {fixtures===1?'fixture':'fixtures'}.</strong> Hot water return is left out of the totals.</>:<>No risers saved. <a href={'/projects/'+projectId}>Choose a floor</a>, open its drawing and add risers.</>} <span className="scheduleVersion">Riser draft version {s.version}</span></p></div>
   <div className="actions">{page&&<button className="secondary" onClick={state.reload}>Refresh</button>}
     <HtmlDownload url={'/api'+path+params+'pdf'}/>
     <a className="button-link secondary-link" aria-label="Download schedule PDF" href={'/api'+path+params+'pdf'}>PDF</a><a className="primary-link" aria-label="Download Excel schedule" href={'/api'+path+params+'xlsx'}>Excel</a></div></div>
 <div className="schedule-scroll">
 {s.issues.length>0&&<ul className="status-warning issues">{s.issues.map(i=><li key={i}>{i}</li>)}</ul>}
 {s.rows.length>0&&<>
 <section className="diagram" aria-label="Riser diagram"><RiserDiagram rows={s.rows}/></section>
 <div className="sheet-table"><table className="responsive-table" role="table"><thead role="rowgroup"><tr role="row"><th>Riser</th><th>System</th><th>Zone</th><th>Runs</th><th>Floor by floor</th><th>Fixtures</th><th>WSFU</th><th>To check</th></tr></thead><tbody role="rowgroup">{s.rows.map(r=><tr role="row" key={r.id}>
   <td className="primary-cell"><strong style={{color:tone(r.system)}}>{r.name}</strong></td><td data-label="System">{r.system}{r.pair&&r.pair!=='—'&&', with '+r.pair}</td><td data-label="Zone">{r.zone}</td><td data-label="Runs">{runs(r)}</td>
   <td data-label="Floor by floor">{r.floors.map(l=><div key={l.floorId}>{l.floor}: {l.system==='HWR'?'return':units(l.system==='Cold'?l.cold:l.hot)}</div>)}</td>
   <td data-label="Fixtures" className="mono-cell">{r.fixtures}</td><td data-label="WSFU" className="mono-cell">{r.system==='HWR'?'—':r.system==='Cold'?units(r.cold):r.system==='Hot'?units(r.hot):units(r.cold)+' cold, '+units(r.hot)+' hot'}</td><td data-label="To check">{r.issues.length?r.issues.join('; '):'Nothing'}</td></tr>)}</tbody></table>
   <div className="totals"><span>Cold WSFU<b style={{color:tone('Cold')}}>{units(cold)}</b></span><span>Hot WSFU<b style={{color:tone('Hot')}}>{units(hot)}</b></span>{s.totals.hwr>0&&<span>Hot water return risers<b>{s.totals.hwr}</b></span>}</div></div></>}
 <p className="subtle">An engineer must review this schedule. Fixtures are counted once per tag on each floor, and cold and hot loads are kept apart.</p>
 </div></>;
}

type Row=Schedule['rows'][number];
const tone=(system:string)=>system==='Cold'?'var(--cold)':system==='Hot'?'var(--hot)':'var(--muted)';
/** Every riser as a vertical line, lowest floor at the bottom. */
function RiserDiagram({rows}:{rows:Row[]}){
 const names=new Map<string,string>();
 for(const r of rows)for(const l of r.floors)names.set(l.floorId,l.floor);
 const floors=[...names].map(([id,name])=>({id,name})).sort(compareFloorNames).reverse();
 const height=78,left=150,step=Math.max(96,Math.min(150,1190/rows.length)),width=Math.max(900,left+step*rows.length+20),bottom=50+floors.length*height;
 const y=(id:string)=>50+floors.findIndex(f=>f.id===id)*height+height/2;
 return <svg role="img" aria-label={`Riser diagram, ${rows.length} risers across ${floors.length} floors`} viewBox={`0 0 ${width} ${bottom+8}`} style={{minWidth:Math.min(width,rows.length*70+150)}}>
   {floors.map((f,i)=><g key={f.id}><rect x="0" y={50+(i+1)*height-6} width={width} height="6" fill="var(--slab)"/><text x="4" y={y(f.id)+5} fontSize="15" fontWeight="600" fill="var(--ink)">{f.name.length>18?f.name.slice(0,17)+'…':f.name}</text></g>)}
   {rows.map((r,i)=>{
     const x=left+step*(i+.35),served=r.floors.map(l=>y(l.floorId)),color=tone(r.system);
     return <g key={r.id}><title>{r.name+', '+r.system}</title><path d={`M${x} 40V${Math.max(...served)+height/2-6}`} stroke={color} strokeWidth="4" fill="none"/>
       {r.floors.map(l=><g key={l.floorId}><path d={`M${x} ${y(l.floorId)}h16`} stroke={color} strokeWidth="2.5"/><rect x={x+16} y={y(l.floorId)-13} width="34" height="26" rx="3" fill="#F2F6F8" stroke="#AEBBC4"/>
         <text x={x+33} y={y(l.floorId)+5} textAnchor="middle" fontSize="14" fontWeight="600" fill="var(--ink)" style={{fontFamily:'var(--mono)'}}>{l.fixtures}</text></g>)}
       <rect x={x-26} y="8" width="52" height="28" rx="14" fill={color}/><text x={x} y="27" textAnchor="middle" fontSize="13" fontWeight="600" fill="#fff" style={{fontFamily:'var(--mono)'}}>{r.name.length>5?r.name.slice(0,5):r.name}</text></g>;
   })}
 </svg>;
}
