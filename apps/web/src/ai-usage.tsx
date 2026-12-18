import { agentNames } from '../../../src/domain/synccos-agents.ts';
import type { AiUsageView } from '../../../src/domain/ai-drafting.ts';
import { useLoad } from './api.ts';
import { dateFormat, LoadState } from './projects.tsx';
import { SettingsTabs } from './settings-tabs.tsx';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 9 });
const numbers = new Intl.NumberFormat('en-US');
export const formatAiCharge = (nanoUsd: number) => currency.format(nanoUsd / 1_000_000_000);

export function AiUsage({ admin = false,internal=false,superAdmin=false }: { admin?: boolean;internal?:boolean;superAdmin?:boolean }) {
  const usage = useLoad<AiUsageView>(internal?'/settings/synccos-agents/usage':admin ? '/settings/ai-usage' : '/ai-usage');
  const data = usage.data;
  return <>
    <div className="page-title"><h1>{internal?'Internal AI Costs':'AI Usage'}</h1></div>
    {admin && <SettingsTabs active={internal?"private-usage":"usage"} superAdmin={superAdmin}/>}
    {!data ? <LoadState {...usage} /> : <>
      <section className="panel" aria-label="Usage totals">
        <dl className="usage-totals">
          <div><dt>Analyses</dt><dd>{numbers.format(data.totals.analyses)}</dd></div>
          {internal&&<><div><dt>Recorded provider costs</dt><dd>{formatAiCharge(data.totals.providerCostNanoUsd??0)}</dd></div>
          <div><dt>Recorded input tokens</dt><dd>{numbers.format(data.totals.inputTokens??0)}</dd></div>
          <div><dt>Recorded output tokens</dt><dd>{numbers.format(data.totals.outputTokens??0)}</dd></div></>}
          <div><dt>{internal?'Total WPR charges':'Total charges'}</dt><dd>{formatAiCharge(data.totals.chargeNanoUsd)}</dd></div>
        </dl>
        {internal&&Boolean(data.totals.unknownProviderCost)&&<p>{data.totals.unknownProviderCost} analyses have no verified provider cost. Unknown costs are excluded from the recorded total.</p>}
        {data.totals.unpriced > 0 && <p>{numbers.format(data.totals.unpriced)} analyses have no verified cost or recorded charge.</p>}
      </section>
      <section className="panel">
        <h2>Recent analyses</h2>
        {!data.requests.length ? <p>No completed or failed analyses yet.</p> :
          <ul className="usage-list">{data.requests.map((row) => <li key={row.id}>
            <div><strong>{row.project}</strong>
              <p>{dateFormat.format(new Date(row.date))}{admin && ` · ${row.user}`} · {row.status === 'succeeded' ? 'Completed' : row.status === 'running' ? 'Outcome unconfirmed' : 'Failed'}</p>
              <small>{agentNames[row.agent]}{internal&&row.model&&` · ${row.model}`}</small>
            </div>
            <div><strong>{row.chargeNanoUsd === null ? row.status === 'failed' && row.kind !== 'coordination' ? 'No charge' : 'Cost unavailable' : formatAiCharge(row.chargeNanoUsd)}</strong>
              {internal&&<><p>Provider cost: {row.providerCostNanoUsd==null?'Unavailable':formatAiCharge(row.providerCostNanoUsd)}</p><p>{row.inputTokens == null || row.outputTokens == null ? 'Token count unavailable' :
                `${numbers.format(row.inputTokens)} input · ${numbers.format(row.outputTokens)} output${row.complete ? '' : ' (partial)'}`}</p></>}
            </div>
          </li>)}</ul>}
      </section>
    </>}
  </>;
}
