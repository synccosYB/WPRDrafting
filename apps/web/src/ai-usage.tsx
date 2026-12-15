import type { AiUsageView } from '../../../src/domain/ai-drafting.ts';
import { useLoad } from './api.ts';
import { dateFormat, LoadState } from './projects.tsx';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const numbers = new Intl.NumberFormat('en-US');
export const formatAiCharge = (cents: number) => currency.format(cents / 100);

export function AiUsage({ admin = false }: { admin?: boolean }) {
  const usage = useLoad<AiUsageView>(admin ? '/settings/ai-usage' : '/ai-usage');
  const data = usage.data;
  return <>
    <div className="page-title"><h1>AI Usage</h1></div>
    {admin && <nav aria-label="Settings tabs" className="actions settings-tabs">
      <a href="/settings">Users</a><a href="/settings/ai-usage" aria-current="page">AI Usage</a>
    </nav>}
    {!data ? <LoadState {...usage} /> : <>
      <section className="panel" aria-label="Usage totals">
        <p>{data.priceCents === null ? 'AI pricing is off.' :
          `Current rate: ${formatAiCharge(data.priceCents)} per completed plan analysis, including model cross-checks.`}</p>
        <dl className="usage-totals">
          <div><dt>Analyses</dt><dd>{numbers.format(data.totals.analyses)}</dd></div>
          <div><dt>Recorded input tokens</dt><dd>{numbers.format(data.totals.inputTokens)}</dd></div>
          <div><dt>Recorded output tokens</dt><dd>{numbers.format(data.totals.outputTokens)}</dd></div>
          <div><dt>Total charges</dt><dd>{formatAiCharge(data.totals.chargeCents)}</dd></div>
        </dl>
        {data.totals.unpriced > 0 && <p>{numbers.format(data.totals.unpriced)} completed analyses had no rate.</p>}
      </section>
      <section className="panel">
        <h2>Recent analyses</h2>
        {!data.requests.length ? <p>No completed or failed analyses yet.</p> :
          <ul className="usage-list">{data.requests.map((row) => <li key={row.id}>
            <div><strong>{row.project}</strong>
              <p>{dateFormat.format(new Date(row.date))}{admin && ` · ${row.user}`} · {row.status === 'succeeded' ? 'Completed' : 'Failed'}</p>
              <small>{row.model}</small>
            </div>
            <div><strong>{row.chargeCents === null ? row.status === 'failed' ? 'No charge' : 'No rate' : formatAiCharge(row.chargeCents)}</strong>
              <p>{row.inputTokens === null || row.outputTokens === null ? 'Token count unavailable' :
                `${numbers.format(row.inputTokens)} input · ${numbers.format(row.outputTokens)} output${row.complete ? '' : ' (partial)'}`}</p>
            </div>
          </li>)}</ul>}
      </section>
    </>}
  </>;
}
