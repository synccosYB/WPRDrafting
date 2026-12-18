import { agentNames } from '../../../src/domain/synccos-agents.ts';
import { useState } from 'react';
import type { CoordinationProposal } from '../../../src/domain/coordination-proposals.ts';
import { useLoad, useWrite } from './api.ts';

type ProposalResponse={
  sourcePin:string;candidatePin:string;baseVersion:number;limited:boolean;canReview:boolean;
  proposals:(CoordinationProposal & {id:string})[];
  history:{id:string;decision:'apply'|'dismiss';reason:string;baseVersion:number;appliedVersion:number|null;title:string;createdAt:string}[];
};
const kinds:Record<CoordinationProposal['kind'],string>={
  'verify-grid':'Grid review','verify-datum':'Datum evidence','verify-elevation':'Elevation evidence',
  'review-blocked':'Recorded conflict','review-ambiguous':'Engineering review','connect':'Link proposal',
};
type AiRun={id:string;agent:'coordination';createdAt:string;baseVersion:number;prompt:string;stale:boolean;
  status:'running'|'succeeded'|'failed';advice:{summary:string;recommendations:{proposalId:string;priority:'high'|'medium'|'low';explanation:string}[]}|null};
type AiReview={available:boolean;agent:'coordination';sourcePin:string;candidatePin:string;baseVersion:number;runs:AiRun[]};
function GenerativeReview({projectId,data,refresh}:{projectId:string;data:ProposalResponse;refresh:()=>void}) {
  const path='/projects/'+encodeURIComponent(projectId)+'/coordination-ai';
  const state=useLoad<AiReview>(path);
  const write=useWrite();
  const [prompt,setPrompt]=useState('Prioritize missing evidence and coordination conflicts.');
  const result=state.data;
  const synchronized=result?.sourcePin===data.sourcePin&&result?.candidatePin===data.candidatePin&&result?.baseVersion===data.baseVersion;
  const titles=new Map(data.proposals.map(p=>[p.id,p.title]));
  return <section className="stack" aria-label="SyncCOS Coordination Specialist">
    <h3>Generative AI assistant</h3>
    <p>Ask AI to prioritize and explain the verified proposal list. Advice cannot create measurements, approve changes or edit drawings. Independent evidence must still meet 2 mm accuracy.</p>
    {state.error?<p role="alert">{state.error.message}</p>:!result?<p>Loading AI reviews…</p>:<>
      {!result.available&&<p>AI is not configured.</p>}
      {result.available&&data.canReview&&<form onSubmit={e=>{e.preventDefault();
        void write.run<AiRun>(path,{sourcePin:data.sourcePin,baseVersion:data.baseVersion,candidatePin:data.candidatePin,prompt:prompt.trim()},()=>{state.reload();refresh()});
      }}>
        <label>Review instructions<textarea value={prompt} maxLength={500} required onChange={e=>setPrompt(e.target.value)}/></label>
        <div className="actions"><button type="submit" disabled={write.busy||!synchronized||!prompt.trim()||!data.proposals.length}>
          {write.busy?'Generating review…':'Generate AI review'}</button>
          <span>Uses {agentNames[result.agent]}. Only explicit new requests incur AI usage; review identical requests without calling the model again.</span></div>
      </form>}
      {!synchronized&&<p role="alert">Proposal list changed. Refresh before requesting AI guidance.</p>}
      {result.runs.map(run=><details key={run.id} open={run.id===result.runs[0]?.id}>
        <summary>{run.status==='succeeded'?'AI review':run.status==='failed'?'AI review unsuccessful':'AI review outcome unconfirmed'} · Coordination revision {run.baseVersion||'—'}{run.stale||!synchronized?' · Outdated':''}</summary>
        <p>{run.prompt} · {agentNames[run.agent]} · {new Date(run.createdAt).toLocaleString('en-US')}</p>
        {run.stale||!synchronized?<p>This advice no longer matches the current saved proposals. Generate a new review for the current revision.</p>:
          run.advice?<><p><strong>AI guidance — not verified evidence:</strong> {run.advice.summary}</p>
            <table className="responsive-table" aria-label="AI review recommendations"><thead><tr><th>Current proposal</th><th>AI guidance</th></tr></thead>
            <tbody>{run.advice.recommendations.map(r=><tr key={r.proposalId}><td>{titles.get(r.proposalId)}<br/>{r.priority} priority</td><td>{r.explanation}</td></tr>)}</tbody></table></>:
          <p>{run.status==='failed'?'No validated advice was returned. Any recorded usage is in AI Usage. Change the instructions to intentionally request a new review.':'Refresh to check the saved result. No automatic paid retry.'}</p>}
      </details>)}
    </>}
    {write.error&&<p role="alert">{write.error}</p>}
    <button type="button" className="secondary" disabled={write.busy} onClick={()=>{state.reload();refresh()}}>Refresh AI reviews</button>
  </section>;
}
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
    <p>SyncCOS Clash Detection Specialist and coordination checks derive proposals from the saved model. Reviewing these proposals does not incur AI usage.</p>
    {data.limited&&<p role="alert">Analysis limit reached. Review the displayed tasks; this is not a complete clash or route analysis.</p>}
    {data.proposals.length===0?<p>No pending proposals for this revision.</p>:<table className="responsive-table" aria-label="Coordination proposals">
      <thead><tr><th>Proposal</th><th>Evidence and required action</th>{data.canReview&&<th>Review</th>}</tr></thead>
      <tbody>{data.proposals.map(p=><tr key={p.id}><td data-label="Proposal"><strong>{p.title}</strong><br/>{kinds[p.kind]}</td><td data-label="Evidence">{p.detail}</td>
        {data.canReview&&<td data-label="Review"><button className="secondary" disabled={write.busy} onClick={()=>{setSelected(p.id);setReason('')}}>Review</button></td>}</tr>)}</tbody>
    </table>}
    <GenerativeReview key={data.candidatePin} projectId={projectId} data={data} refresh={state.reload}/>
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
