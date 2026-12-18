import { useState } from 'react';
import type { CoordinationProposal } from '../../../src/domain/coordination-proposals.ts';
import { useLoad, useWrite } from './api.ts';

type ProposalResponse={
  sourcePin:string;baseVersion:number;limited:boolean;canReview:boolean;
  proposals:(CoordinationProposal & {id:string})[];
  history:{id:string;decision:'apply'|'dismiss';reason:string;baseVersion:number;appliedVersion:number|null;title:string;createdAt:string}[];
};
const kinds:Record<CoordinationProposal['kind'],string>={
  'verify-grid':'Grid review','verify-datum':'Datum evidence','verify-elevation':'Elevation evidence',
  'review-blocked':'Recorded conflict','review-ambiguous':'Engineering review','connect':'Link proposal',
};
function ProposalReview({projectId,reloadModel}:{projectId:string;reloadModel:()=>void}) {
  const path='/projects/'+encodeURIComponent(projectId)+'/coordination-proposals';
  const state=useLoad<ProposalResponse>(path);
  const write=useWrite();
  const [selected,setSelected]=useState('');
  const [reason,setReason]=useState('');
  const data=state.data;
  const proposal=data?.proposals.find(p=>p.id===selected);
  const review=(decision:'apply'|'dismiss')=>{
    if(!data||!proposal||!reason.trim())return;
    void write.run<{appliedVersion:number|null}>(path,{sourcePin:data.sourcePin,baseVersion:data.baseVersion,proposalId:proposal.id,
      decision,reason:reason.trim()},result=>{
        setSelected('');setReason('');
        if(result.appliedVersion!==null)reloadModel();else state.reload();
      });
  };
  if(state.error)return <><p role="alert">{state.error.message}</p><button className="secondary" onClick={state.reload}>Retry</button></>;
  if(!data)return <p>Loading proposals…</p>;
  return <div className="stack">
    <div className="actions"><strong>{data.proposals.length} pending · Coordination revision {data.baseVersion||'—'}</strong>
      <button className="secondary" disabled={write.busy} onClick={state.reload}>Refresh proposals</button></div>
    <p>Constraint-based agent suggestions from the current saved model. Review links before applying; evidence tasks never write measurements. No external AI call or usage charge.</p>
    {data.limited&&<p role="alert">Analysis limit reached. Review the displayed tasks; this is not a complete clash or route analysis.</p>}
    {data.proposals.length===0?<p>No pending proposals for this revision.</p>:<table className="responsive-table" aria-label="Coordination proposals">
      <thead><tr><th>Proposal</th><th>Evidence and required action</th>{data.canReview&&<th>Review</th>}</tr></thead>
      <tbody>{data.proposals.map(p=><tr key={p.id}><td data-label="Proposal"><strong>{p.title}</strong><br/>{kinds[p.kind]}</td><td data-label="Evidence">{p.detail}</td>
        {data.canReview&&<td data-label="Review"><button className="secondary" disabled={write.busy} onClick={()=>{setSelected(p.id);setReason('')}}>Review</button></td>}</tr>)}</tbody>
    </table>}
    {!data.canReview&&<p>Only an administrator or assigned drawing reviewer may decide proposals.</p>}
    {data.canReview&&proposal&&<form onSubmit={e=>{e.preventDefault();review('dismiss')}}>
      <h3>{proposal.title}</h3><p>{proposal.detail}</p>
      <label>Review reason<textarea required value={reason} maxLength={1000} onChange={e=>setReason(e.target.value)}/></label>
      <div className="actions">{proposal.kind==='connect'&&<button type="button" disabled={write.busy||!reason.trim()} onClick={()=>review('apply')}>Apply verified link</button>}
        <button type="submit" className="secondary" disabled={write.busy||!reason.trim()}>Dismiss proposal</button>
        <button type="button" className="secondary" disabled={write.busy} onClick={()=>{setSelected('');setReason('')}}>Cancel review</button></div>
    </form>}
    {write.error&&<p role="alert">{write.error}</p>}
    {data.history.length>0&&<details><summary>Review history ({data.history.length} recent)</summary><table className="responsive-table" aria-label="Coordination proposal history">
      <thead><tr><th>Proposal</th><th>Decision</th><th>Reason</th></tr></thead><tbody>{data.history.map(h=><tr key={h.id}>
      <td>{h.title}<br/>Model R{h.baseVersion} · {new Date(h.createdAt).toLocaleDateString('en-US',{month:'2-digit',day:'2-digit',year:'numeric'})}</td>
      <td>{h.decision==='apply'?'Applied as R'+h.appliedVersion:'Dismissed'}</td><td>{h.reason}</td></tr>)}</tbody></table></details>}
  </div>;
}
export function CoordinationProposalPanel({projectId,reloadModel}:{projectId:string;reloadModel:()=>void}) {
  const [open,setOpen]=useState(false);
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>Coordination proposals</summary>
    {open&&<ProposalReview projectId={projectId} reloadModel={reloadModel}/>}
  </details>;
}
