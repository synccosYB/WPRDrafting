import type { ProviderUsage } from './ai-provider.ts';

// OpenAI Standard USD rates for token-only Responses API calls.
// https://developers.openai.com/api/docs/pricing
// Amounts are in billionths of a dollar per token.
type Rates = { input: number; cached: number; write30m: number; output: number; longContext?: boolean };
const rates = new Map<string, Rates>([
  ['gpt-6.1-terra', { input: 1000, cached: 50, write30m: 1250, output: 5000, longContext: true }],
  ['gpt-6.1-sol', { input: 2000, cached: 100, write30m: 2500, output: 10000, longContext: true }],
  ['gpt-6-luna', { input: 100, cached: 10, write30m: 125, output: 500, longContext: true }],
  ['gpt-5.4-mini', { input: 750, cached: 75, write30m: 0, output: 4500 }],
  ['gpt-5.4-mini-2026-03-17', { input: 750, cached: 75, write30m: 0, output: 4500 }],
]);

export function standardProviderCost(model: string | undefined, tier: string | undefined, usage: {
  input_tokens: number;
  output_tokens: number;
  input_tokens_details?: {
    cached_tokens?: number;
    cache_write_tokens?: number;
    cache_write_tokens_details?: { ttl_12h_tokens?: number; ttl_30m_tokens?: number } | null;
  } | null;
}) {
  const rate = model && rates.get(model);
  if (!rate || tier !== 'default') return null;
  const details = usage.input_tokens_details;
  const cached = details?.cached_tokens;
  if (cached === undefined) return null;
  const write = details?.cache_write_tokens ?? 0;
  const written12h = details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
  const written30m = details?.cache_write_tokens_details?.ttl_30m_tokens ?? write - written12h;
  const ordinary = usage.input_tokens - cached - write;
  if (ordinary < 0 || written30m < 0 || written30m + written12h !== write || (write && !rate.write30m)) return null;

  const input = ordinary * rate.input + cached * rate.cached + (written30m + 2 * written12h) * rate.write30m;
  const output = usage.output_tokens * rate.output;
  return rate.longContext && usage.input_tokens > 272_000 ? 2 * input + (3 * output) / 2 : input + output;
}

export const customerMarkupPercent = 30;

export function customerCharge(providerCostNanoUsd: number) {
  return Math.round((providerCostNanoUsd * (100 + customerMarkupPercent)) / 100);
}


// Completeness describes coverage. Only verified amounts contribute to the
// subtotal, and markup is applied once after all passes and batches are combined.
export function aggregateUsage(parts: (ProviderUsage | undefined)[], complete: boolean) {
  const receipts = parts.filter((p): p is ProviderUsage => p !== undefined);
  if (!receipts.length) return undefined;
  const priced = receipts.flatMap(r => r.providerCostNanoUsd == null ? [] : [r.providerCostNanoUsd]);
  return {
    providerRequestId: receipts.map(r => r.providerRequestId).join(', '),
    inputTokens: receipts.reduce((sum,r) => sum + r.inputTokens,0),
    outputTokens: receipts.reduce((sum,r) => sum + r.outputTokens,0),
    providerCostNanoUsd: priced.length ? priced.reduce((sum,cost) => sum + cost,0) : null,
    complete: complete && receipts.length === parts.length && receipts.every(r => r.complete !== false)
      && (priced.length === 0 || priced.length === parts.length),
  };
}
