import {useState} from 'react';
import {decisionBlocker,type GeneratedDetail,type GeneratedRow} from '../../../src/domain/generated-review.ts';
import {reviewLabels} from '../../../src/domain/review.ts';
import {useLoad,useWrite} from './api.ts';
import {Approvers,generateUrl,SheetTabs,useSendDraft} from './draft-review.tsx';
import {LoadState} from './projects.tsx';
import './generated-review.css';

const dateFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',dateStyle:'short'});
const plural=(n:number,one:string)=>n+' '+one+(n===1?'':'s');
export const generatedUrl=(projectId:string,id:string)=>'/projects/'+encodeURIComponent(projectId)+'?'+new URLSearchParams({tab:'review',generated:id});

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

export function GeneratedReview({id,decided}:{id:string;decided:()=>void}){
  const load=useLoad<GeneratedDetail>('/generated-reviews/'+encodeURIComponent(id),true);
  if(!load.data)return <section className="revision-history"><LoadState {...load}/></section>;
  const d=load.data;
  const file='/api/generated-reviews/'+d.id+'/';
  return <section className="revision-history" aria-label={d.title+' generated drawings'}>
    <header className="revision-bar"><div><h2>{d.title}, generated drawings</h2>
      <p>Sent by {d.submittedBy} on {dateFormat.format(new Date(d.date))} from sheet {d.source.split(' · ')[0]}.</p></div>
      {d.status==='approved'&&<div className="actions"><a className="button-link primary" href={file+'pdf'}>Download approved PDF</a><a className="button-link" href={file+'cad'}>CAD and PDF</a></div>}
    </header>
    <div className="revision-grid">
      <SheetTabs sheets={d.sheets} title={d.title}/>
      <aside className="revision-checks" aria-label="Checks and decision">
        <h2>Checks</h2>
        {d.noPlumbing&&<p><strong>Sent without a plumbing sheet.</strong> {d.submittedBy} says: {d.noPlumbing}</p>}
        {d.reply&&<p><strong>Sent again.</strong> {d.submittedBy} says: {d.reply}</p>}
        {d.warning?<p role="note" className="nobody"><strong>Over the 2 mm rule.</strong> {d.warning} They are listed under Measurements below.</p>:
          <p>{plural(d.checked,'dimension')} checked. Largest error {d.maxError.toFixed(3)} mm, limit 2 mm.</p>}
        <p>{plural(d.crossings,'plan crossing')} to check for height.</p>
        <details><summary>{plural(d.openItems,'open review item')} in {plural(d.items.length,'group')}</summary>
          {d.items.map(g=><details key={g.name}><summary>{g.name} · {g.details.length}</summary><ul>{g.details.map(line=><li key={line}>{line}</li>)}</ul></details>)}
        </details>
        <Decision detail={d} refresh={()=>{load.reload();decided()}}/>
        {d.canResend&&<Returned detail={d}/>}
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
    {!d.current&&<p>A newer version of this floor was generated after this one was sent. <a href={'/projects/'+d.projectId+'?'+new URLSearchParams({tab:'review',sheet:d.sheetId,viewport:d.viewport})}>Open the newer version</a></p>}
    {d.status==='submitted'&&!d.canDecide&&<><p>Waiting for a drawing reviewer other than the sender.</p><Approvers names={d.approvers}/></>}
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

/** Two ways back to the reviewer: change the drawings, or answer the note. */
function Returned({detail:d}:{detail:GeneratedDetail}){
  const {send,busy,error}=useSendDraft(d.projectId,d.sheetId,d.viewport);
  const [reply,answer]=useState(''),[reason,because]=useState(d.noPlumbing??'');
  return <section className="revision-review" aria-label="Fix and send again">
    <strong>What to do now</strong>
    <p>If the drawings need to change, open the floor, make the changes and generate it again.</p>
    <div className="actions"><a className="button-link" href={generateUrl(d.projectId,d.sheetId,d.viewport)}>Open the floor to change it</a></div>
    <p>If they are right as they are, answer the note and send them again.</p>
    <div className="form-stack">
      {d.noPlumbing&&<label className="form-field">Why this floor has no plumbing<textarea rows={2} maxLength={500} value={reason} onChange={e=>because(e.target.value)}/></label>}
      <label className="form-field">Answer to the reviewer<textarea rows={3} maxLength={2000} value={reply} onChange={e=>answer(e.target.value)}/></label>
      <Approvers names={d.approvers}/>
      <div className="actions"><button type="button" disabled={busy||!reply.trim()||!!d.noPlumbing&&!reason.trim()} onClick={()=>void send({reply:reply.trim(),...(d.noPlumbing?{noPlumbing:reason.trim()}:{})})}>{busy?'Checking and sending…':'Send again'}</button></div>
      {error&&<p role="alert" className="error">{error}</p>}
    </div>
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
      <td role="cell" className="primary-cell"><a href={generatedUrl(row.projectId,row.id)}>{row.projectName} · {row.title}</a></td>
      <td role="cell" data-label="Submitted by">{row.submittedBy}</td><td role="cell" data-label="Date">{dateFormat.format(new Date(row.date))}</td></tr>)}</tbody>
  </table></div>;
}
