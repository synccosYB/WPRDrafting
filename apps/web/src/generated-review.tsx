import {useState} from 'react';
import {disciplines,trades} from '../../../src/domain/architecture.ts';
import {decisionBlocker,type GeneratedDetail,type GeneratedRow} from '../../../src/domain/generated-review.ts';
import {reviewLabels} from '../../../src/domain/review.ts';
import {useLoad,useWrite} from './api.ts';
import {LoadState} from './projects.tsx';
import './generated-review.css';

const dateFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'short'});
const tone={draft:'',submitted:' info',approved:' success',rejected:' danger'} as const;
const svgUrl=(svg:string)=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
const plural=(n:number,one:string)=>n+' '+one+(n===1?'':'s');
export const generatedUrl=(projectId:string,id:string)=>'/projects/'+encodeURIComponent(projectId)+'?'+new URLSearchParams({tab:'export',generated:id});

/** Sends one generated floor to a reviewer. The server names whatever is still missing. */
export function SendForReview({projectId,pin,disabled}:{projectId:string;pin:{sheetId:string;viewport:string;source:string;version:number};disabled:boolean}){
  const write=useWrite();
  const [sent,mark]=useState<string>();
  if(sent)return <p role="status">Sent for review. <a href={generatedUrl(projectId,sent)}>Open the review</a></p>;
  return <>
    <button type="button" disabled={disabled||write.busy} onClick={()=>void write.run<{id:string}>('/projects/'+projectId+'/generated-reviews',pin,r=>mark(r.id))}>
      {write.busy?'Sending…':'Send for review'}</button>
    {write.error&&<p role="alert" className="error">{write.error}</p>}
  </>;
}

export function GeneratedList({projectId,open}:{projectId:string;open:string|undefined}){
  const list=useLoad<{submissions:GeneratedRow[]}>('/projects/'+projectId+'/generated-reviews');
  if(!list.data)return list.error?<LoadState {...list}/>:null;
  if(!list.data.submissions.length)return null;
  return <section className="saved-drawings generated-list" aria-label="Generated drawings">
    <h2>Generated drawings</h2>
    <ul>{list.data.submissions.map(row=><li key={row.id} aria-current={open===row.id?'true':undefined}><div>
      <a href={generatedUrl(projectId,row.id)}><b>{row.title}</b><small>Four disciplines, sent {dateFormat.format(new Date(row.date))}{row.current?'':', older version'}</small></a>
      <span className={'chip'+tone[row.status]}>{reviewLabels[row.status]}</span></div></li>)}</ul>
  </section>;
}

export function GeneratedReview({id,decided}:{id:string;decided:()=>void}){
  const load=useLoad<GeneratedDetail>('/generated-reviews/'+encodeURIComponent(id),true);
  const [sheet,show]=useState(0);
  if(!load.data)return <section className="revision-history"><LoadState {...load}/></section>;
  const d=load.data,current=d.sheets[sheet]??d.sheets[0];
  const name=(trade:string)=>disciplines[trades.findIndex(t=>t===trade)]??trade;
  const file='/api/generated-reviews/'+d.id+'/';
  return <section className="revision-history" aria-label={d.title+' generated drawings'}>
    <header className="revision-bar"><div><h2>{d.title}, generated drawings</h2>
      <p>Sent by {d.submittedBy} on {dateFormat.format(new Date(d.date))}. {d.source}</p></div>
      {d.status==='approved'&&<div className="actions"><a className="button-link primary" href={file+'pdf'}>Download approved PDF</a><a className="button-link" href={file+'cad'}>CAD and PDF</a></div>}
    </header>
    <div className="revision-grid">
      <div className="revision-drawing">
        <div className="actions generated-tabs" role="group" aria-label="Discipline">{d.sheets.map((s,i)=>
          <button key={s.id} type="button" aria-pressed={s===current} onClick={()=>show(i)}>{name(s.trade)}</button>)}</div>
        {current&&<div className="generated-sheet"><img src={svgUrl(current.svg)} alt={name(current.trade)+' sheet for '+d.title}/></div>}
      </div>
      <aside className="revision-checks" aria-label="Checks and decision">
        <h2>Checks</h2>
        <p>{plural(d.checked,'dimension')} checked. Largest error {d.maxError.toFixed(3)} mm, limit 2 mm.</p>
        <p>{plural(d.crossings,'plan crossing')} to check for height.</p>
        <details><summary>{plural(d.openItems,'open review item')}</summary>
          {d.items.map(g=><details key={g.name}><summary>{g.name} · {g.details.length}</summary><ul>{g.details.map(line=><li key={line}>{line}</li>)}</ul></details>)}
        </details>
        <Decision detail={d} refresh={()=>{load.reload();decided()}}/>
      </aside>
    </div>
  </section>;
}

function Decision({detail:d,refresh}:{detail:GeneratedDetail;refresh:()=>void}){
  const write=useWrite();
  const [note,setNote]=useState('');
  const send=(decision:'approved'|'rejected')=>void write.run('/generated-reviews/'+d.id+'/decision',{decision,reason:note},refresh);
  const blocked=(decision:'approved'|'rejected')=>decisionBlocker(decision,note.trim(),d.openItems,d.current);
  return <section className="revision-review" aria-label="Review status">
    <strong>{reviewLabels[d.status]}{d.reviewer?' by '+d.reviewer:''}</strong>
    {d.reason&&<p>{d.reason}</p>}
    {!d.current&&<p>A newer version of this floor was generated after this one was sent.</p>}
    {d.status==='submitted'&&!d.canDecide&&<p>Waiting for a drawing reviewer other than the sender.</p>}
    {d.canDecide&&<div className="form-stack">
      <label className="form-field">Reviewer note<textarea rows={3} maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></label>
      {d.openItems>0&&<p>To approve, say how the open items are covered. They stay listed in the download, which remains marked not for construction.</p>}
      <div className="actions">
        <button type="button" disabled={write.busy||!!blocked('approved')} onClick={()=>send('approved')}>Approve</button>
        <button type="button" className="secondary" disabled={write.busy||!!blocked('rejected')} onClick={()=>send('rejected')}>Return drawings</button>
      </div>
    </div>}
    {write.error&&<p role="alert" className="error">{write.error}</p>}
  </section>;
}

/** Generated floors waiting for this reviewer. */
export function GeneratedQueue(){
  const queue=useLoad<{submissions:GeneratedRow[]}>('/generated-reviews');
  if(!queue.data)return queue.error?<LoadState {...queue}/>:null;
  if(!queue.data.submissions.length)return null;
  return <div className="panel revision-panel"><table className="responsive-table" role="table">
    <thead role="rowgroup"><tr role="row"><th role="columnheader">Generated drawings</th><th role="columnheader">Submitted by</th><th role="columnheader">Date</th></tr></thead>
    <tbody role="rowgroup">{queue.data.submissions.map(row=><tr key={row.id} role="row">
      <td role="cell" className="primary-cell"><a href={generatedUrl(row.projectId,row.id)}>{row.projectName} · {row.title} · Four disciplines</a></td>
      <td role="cell" data-label="Submitted by">{row.submittedBy}</td><td role="cell" data-label="Date">{dateFormat.format(new Date(row.date))}</td></tr>)}</tbody>
  </table></div>;
}
