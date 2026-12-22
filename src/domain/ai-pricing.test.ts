import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateUsage, customerCharge, standardProviderCost } from '../../apps/api/src/ai-pricing.ts';
import { openAiFixtures } from '../../apps/api/src/ai-provider.ts';

test('adds 30 percent once to mixed model rates without losing subcent charges', () => {
  const terra = standardProviderCost('gpt-6.1-terra', 'default', {
    input_tokens: 10_000, output_tokens: 600,
    input_tokens_details: { cached_tokens: 2_000, cache_write_tokens: 4_000,
      cache_write_tokens_details: { ttl_30m_tokens: 3_000, ttl_12h_tokens: 1_000 } },
  });
  const mini = standardProviderCost('gpt-5.4-mini', 'default', {
    input_tokens: 10_000, output_tokens: 400, input_tokens_details: { cached_tokens: 2_000 },
  });
  assert.equal(terra, 13_350_000);
  assert.equal(mini, 7_950_000);
  assert.equal(customerCharge(terra + mini), 27_690_000);
});

test('handles long prompts and leaves unknown pricing uncharged', () => {
  const usage = { input_tokens: 272_001, output_tokens: 1, input_tokens_details: { cached_tokens: 1 } };
  assert.equal(standardProviderCost('gpt-6.1-terra', 'default', usage), 544_007_600);
  assert.equal(standardProviderCost('gpt-6.1-terra', 'priority', usage), null);
  assert.equal(standardProviderCost('unknown-model', 'default', usage), null);
  assert.equal(standardProviderCost('gpt-6.1-terra', 'default', { ...usage, input_tokens_details: undefined }), null);
  assert.equal(standardProviderCost('gpt-6.1-terra', 'default', {
    ...usage, input_tokens_details: { cached_tokens: 300_000 },
  }), null);
});

test('provider requests Standard pricing and reads the actual model and cache usage', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body));
    assert.equal(body.service_tier, 'default');
    const parts = body.input[0].content;
    assert.match(parts[1].text, /Primary image/);
    assert.equal(parts[2].image_url, 'data:image/png;base64,AA==');
    assert.equal(parts[3].text, 'Reference R1: P-601 Plumbing fixtures');
    assert.equal(parts[4].image_url, 'data:image/png;base64,AQ==');
    return Response.json({
      id: 'resp-fixture', status: 'completed', model: 'gpt-5.4-mini-2026-03-17', service_tier: 'default',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"fixtures":[],"questions":[]}' }] }],
      usage: { input_tokens: 2_048, output_tokens: 100, input_tokens_details: { cached_tokens: 1_024 } },
    });
  });
  const provider = openAiFixtures('test', 'gpt-5.4-mini');
  const result = await provider.detect({ image: Buffer.from([0]), prompt: 'Inspect', signal: new AbortController().signal,
    references: [{ reference: 'R1', label: 'P-601 Plumbing fixtures', image: Buffer.from([1]) }] });
  assert.equal(result.usage?.providerCostNanoUsd, 1_294_800);
});

test('verified amounts survive missing, incomplete and unpriced passes without compounding markup',()=>{
  const receipt={providerRequestId:'a',inputTokens:12,outputTokens:6,providerCostNanoUsd:10_000_001};
  const part=aggregateUsage([receipt,undefined,{...receipt,providerRequestId:'b',providerCostNanoUsd:null}],false);
  assert.equal(part?.complete,false);
  assert.equal(part?.providerCostNanoUsd,10_000_001);
  const job=aggregateUsage([part,{...receipt,providerRequestId:'c'}],true);
  assert.equal(job?.complete,false);
  assert.equal(customerCharge(job!.providerCostNanoUsd!),26_000_003);
  assert.equal(aggregateUsage([{...receipt,providerCostNanoUsd:null}],false)?.providerCostNanoUsd,null);
  assert.equal(aggregateUsage([{...receipt,providerCostNanoUsd:0}],false)?.providerCostNanoUsd,0);
  assert.equal(aggregateUsage([undefined],false),undefined);
});
