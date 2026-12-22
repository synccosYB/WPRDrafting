import { agentNames } from '../../../src/domain/synccos-agents.ts';
import type { SyncCosAgent } from '../../../src/domain/synccos-agents.ts';
import { useLoad } from './api.ts';
import { LoadState,dateFormat } from './projects.tsx';
import { SettingsTabs } from './settings-tabs.tsx';

type Configuration={assignments:{agent:SyncCosAgent;provider:string|null;model:string|null}[];
  validations:{id:string;model:string;status:string;createdAt:string}[];markupPercent:number};
export function SyncCosAgents(){
  const state=useLoad<Configuration>('/settings/synccos-agents');
  const data=state.data;
  return <><div className="page-title"><h1>SyncCOS Agents</h1></div><SettingsTabs active="agents" superAdmin/>
    {!data?<LoadState {...state}/>:<>
      <section className="panel"><h2>Private agent configuration</h2><div className="workflow-note">Check the current configuration before editing. Review validation history below for previous results.</div>
      <p>Only the SyncCOS Super Admin can view this information. Model assignments are managed by the deployment configuration; changes require the existing validation gates.</p>
      <table className="responsive-table" aria-label="Private agent assignments"><thead><tr><th>Specialist</th><th>Provider</th><th>Configured model</th></tr></thead>
      <tbody>{data.assignments.map(a=><tr key={a.agent}><td>{agentNames[a.agent]}</td><td>{a.provider??(a.agent==='clash-detection'?'Deterministic engine':'Unavailable')}</td><td>{a.model??'—'}</td></tr>)}</tbody></table>
      <p>Client charges include {data.markupPercent}% above recorded provider cost under the existing billing policy.</p>
      <a href="/settings/synccos-agents/usage">Open internal AI costs</a></section>
      <section className="panel"><h2>Accuracy Inspector validation history</h2><p>Historical rule validation costs were not recorded in the AI Usage ledger. No estimated costs or new charges are created here.</p>
      {data.validations.length?<table className="responsive-table" aria-label="Private validation history"><thead><tr><th>Date</th><th>Model</th><th>Outcome</th></tr></thead>
      <tbody>{data.validations.map(v=><tr key={v.id}><td>{dateFormat.format(new Date(v.createdAt))}</td><td>{v.model}</td><td>{v.status}</td></tr>)}</tbody></table>:<p>No validation runs.</p>}</section>
    </>}
  </>;
}
