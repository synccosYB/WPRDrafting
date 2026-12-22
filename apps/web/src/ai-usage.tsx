import { agentNames } from '../../../src/domain/synccos-agents.ts';
import type { AiUsageView } from '../../../src/domain/ai-drafting.ts';
import { useLoad } from './api.ts';
import { dateFormat, LoadState } from './projects.tsx';
import { SettingsTabs } from './settings-tabs.tsx';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 9 });
const numbers = new Intl.NumberFormat('en-US');
export const formatAiCharge = (nanoUsd: number) => currency.format(nanoUsd / 1_000_000_000);

const cents = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
function amount(value:number){
  return value!==0 && Math.abs(value)<10_000_000 ? formatAiCharge(value) : cents.format(value/1_000_000_000);
}
function InternalTotals({totals:t}:{totals:AiUsageView['totals']}){
  const r=t.reconciliation;
  const cost=t.providerCostNanoUsd??0, markup=t.chargeNanoUsd-cost, unknown=t.unknownProviderCost??0;
  return <>
    <strong>{r?.syncedAt?'WPR Drafting · OpenAI key costs since 12/15/2026':'Awaiting OpenAI reconciliation · local estimates only'}</strong>
    {r?.issue&&<p role="alert">{r.issue}. {r.syncedAt?'Last verified total retained.':'No provider adjustment applied.'}</p>}
    <dl className="usage-totals reseller-totals">
      <div><dt>SyncCOS provider cost</dt><dd>{amount(cost)}</dd></div>
      <div><dt>SyncCOS markup ({t.markupPercent}%)</dt><dd>{amount(markup)}</dd></div>
      <div><dt>WPR usage charge</dt><dd>{amount(t.chargeNanoUsd)}</dd></div>
    </dl>
    {r?.syncedAt&&<>
      <p>Original WPR key {formatAiCharge(cost-(r.connectionCost??0))} · WPR Connection Key {r.connectionSync?formatAiCharge(r.connectionCost??0):'awaiting sync'}</p>
      <p>Last sync {new Date(r.syncedAt).toLocaleString('en-US')} · WPR adjustment <strong>{amount(r.adjustmentNanoUsd)}</strong> included above</p>
      <p>Local usage {formatAiCharge(t.chargeNanoUsd-r.adjustmentNanoUsd)} + adjustment {formatAiCharge(r.adjustmentNanoUsd)} = WPR {formatAiCharge(t.chargeNanoUsd)}</p>
      <p>{r.requests==null?'Request count pending':numbers.format(r.requests)+' provider requests'} · {numbers.format(t.analyses)} local analyses · {unknown} without local cost</p>
    </>}
    <p>SyncCOS adds {t.markupPercent}% once to the key total. Local estimates are shown for comparison only. Charges do not indicate payment.</p>
    <details><summary>Exact amounts and token counts</summary>
      <p>Provider cost {formatAiCharge(cost)} + markup {formatAiCharge(markup)} = WPR charge {formatAiCharge(t.chargeNanoUsd)}</p>
      {r&&<p>Local estimated cost {formatAiCharge(r.localCostNanoUsd??0)} · Provider difference {formatAiCharge(cost-(r.localCostNanoUsd??0))}</p>}
      {r?.inputs!=null&&r.outputs!=null&&<p>OpenAI · {numbers.format(r.inputs)} input tokens · {numbers.format(r.outputs)} output tokens</p>}
      <p>Local · {numbers.format(t.inputTokens??0)} input tokens · {numbers.format(t.outputTokens??0)} output tokens</p>
    </details>
  </>;
}

function InternalAmounts({row}:{row:AiUsageView['requests'][number]}){
  const cost=row.providerCostNanoUsd, charge=row.chargeNanoUsd;
  return <div className="reseller-row">
    <strong>WPR estimate {charge==null||charge===0&&cost==null?'· No local estimate':amount(charge)}</strong>
    <p>{cost==null?'Provider cost unknown':'Cost '+amount(cost)+(charge==null?'':' · Markup '+amount(charge-cost))}</p>
    {row.inputTokens!=null&&row.outputTokens!=null&&<details>
      <summary>Usage details</summary>
      {cost!=null&&charge!=null&&<p>{formatAiCharge(cost)} + {formatAiCharge(charge-cost)} = {formatAiCharge(charge)}</p>}
      <p>{numbers.format(row.inputTokens)} input · {numbers.format(row.outputTokens)} output tokens</p>
    </details>}
  </div>;
}

export function AiUsage({ admin = false,internal=false,superAdmin=false }: { admin?: boolean;internal?:boolean;superAdmin?:boolean }) {
  const usage = useLoad<AiUsageView>(internal?'/settings/synccos-agents/usage':admin ? '/settings/ai-usage' : '/ai-usage');
  const data = usage.data;
  return <>
    <div className="page-title"><h1>{internal?'Internal AI Costs':'AI Usage'}</h1></div>
    {admin && <SettingsTabs active={internal?"private-usage":"usage"} superAdmin={superAdmin}/>}
    {!data ? <LoadState {...usage} /> : <>
      <section className="panel" aria-label="Usage totals">
        {internal?<InternalTotals totals={data.totals}/>:<>
          <dl className="usage-totals">
            <div><dt>Analyses</dt><dd>{numbers.format(data.totals.analyses)}</dd></div>
            <div><dt>{data.totals.reconciliation?.syncedAt?'Total charges':'Estimated charges'}</dt><dd>{formatAiCharge(data.totals.chargeNanoUsd)}</dd></div>
          </dl>
          {data.totals.reconciliation?.syncedAt&&<p>Includes a usage adjustment of {formatAiCharge(data.totals.reconciliation.adjustmentNanoUsd)} · Updated {new Date(data.totals.reconciliation.syncedAt).toLocaleString('en-US')}</p>}
          {data.totals.unpriced>0&&<p>{numbers.format(data.totals.unpriced)} analyses have no verified cost or recorded charge.</p>}
        </>}
      </section>
      <section className="panel">
        <h2>Recent analyses</h2>
        {data.requests.length>0&&<div className="workflow-note">{internal?'Compare recorded provider costs and WPR charges with the reconciliation above.':'Check each analysis and its charge below.'} <a href="/projects">Return to projects →</a></div>}
        <p>Individual estimates are included in the usage breakdown. Do not add them to the total.</p>
        {!data.requests.length ? <p>No completed or failed analyses yet.</p> :
          <ul className="usage-list">{data.requests.map((row) => <li key={row.id}>
            <div><strong>{row.project}</strong>
              <p>{dateFormat.format(new Date(row.date))}{admin && ` · ${row.user}`} · {row.status === 'succeeded' ? internal && row.complete===false ? 'Partial' : 'Completed' : row.status === 'running' ? 'Outcome unconfirmed' : 'Failed'}</p>
              <small>{agentNames[row.agent]}{internal&&row.model&&` · ${row.model}`}</small>
            </div>
            {internal?<InternalAmounts row={row}/>:<div><strong>{row.chargeNanoUsd === null ? row.status === 'failed' && row.kind !== 'coordination' ? 'No charge' : 'Cost unavailable' : formatAiCharge(row.chargeNanoUsd)}</strong></div>}
          </li>)}</ul>}
      </section>
    </>}
  </>;
}
