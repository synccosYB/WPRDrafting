import assert from 'node:assert/strict';
import test from 'node:test';
import { crossCheckFixtures, fixtureModels } from '../../apps/api/src/ai-cross-check.ts';
import { AiProviderError, parseDetection } from '../../apps/api/src/ai-provider.ts';
import type { AiProvider } from '../../apps/api/src/ai-provider.ts';
import type { FixtureSuggestion } from './ai-drafting.ts';

const input = { image: Buffer.alloc(0), prompt: 'Check fixtures', signal: new AbortController().signal };
const sink: FixtureSuggestion = { type: 'Sink', room: 'Kitchen', confidence: 'high', evidence: 'Oval plumbing symbol', uncertainty: null,
  box: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 }, point: { x: 0.125, y: 0.125 } };

function model(name: string, ...fixtures: FixtureSuggestion[]): AiProvider {
  return { model: name, async detect() {
    return { output: { fixtures, questions: [] }, usage: { providerRequestId: name, inputTokens: 30, outputTokens: 10, providerCostNanoUsd: 2_050 } };
  } };
}

test('configured models are distinct, limited, and corroborate the same fixture only once', async () => {
  assert.deepEqual(fixtureModels(' first ', 'second, first, ,third,fourth'), ['first', 'second', 'third']);
  const consensus = crossCheckFixtures(model('first', sink), [model('second', { ...sink, room: 'kitchen' }), model('third', sink)]);
  const result = await consensus.detect(input);
  assert.equal(consensus.model, 'first + second + third');
  assert.deepEqual(parseDetection(result.output).fixtures, [sink]);
  assert.deepEqual(result.usage, { providerRequestId: 'first, second, third', inputTokens: 90, outputTokens: 30, complete: true, providerCostNanoUsd: 6_150 });
});

test('conflicting types, unreadable labels and uncorroborated fixtures require review', async () => {
  const nearby = { ...sink, box: { ...sink.box, x: 0.165 }, point: { ...sink.point, x: 0.19 } };
  const review = crossCheckFixtures(model('first', sink, nearby), [model('second', { ...sink, type: 'Toilet', room: null })]);
  const { fixtures } = parseDetection((await review.detect(input)).output);
  assert.equal(fixtures.length, 2);
  assert.equal(fixtures[0]?.room, null);
  assert.match(fixtures[0]?.uncertainty ?? '', /Sink, Toilet/);
  assert.match(fixtures[1]?.uncertainty ?? '', /1 of 2/);
});

test('a missing cross-check is visible and all-provider failures surface for retry', async () => {
  const offline = { model: 'offline', async detect() { throw new AiProviderError('unavailable', true); } };
  const partial = await crossCheckFixtures(model('first', sink), [offline]).detect(input);
  assert.equal(partial.partial, true);
  assert.equal(partial.usage?.complete, false);
  assert.equal(partial.usage?.providerCostNanoUsd, 2050);
  assert.match(parseDetection(partial.output).questions[0] ?? '', /analysis pass/);
  assert.doesNotMatch(parseDetection(partial.output).questions[0] ?? '', /offline/);
  await assert.rejects(crossCheckFixtures(offline, [offline]).detect(input),
    (error) => error instanceof AiProviderError && error.retryable);
});

test('invalid evidence keeps its verified receipt without an automatic paid retry',async()=>{
  const bad=model('malformed',{...sink,point:{x:1,y:1}});
  await assert.rejects(crossCheckFixtures(bad,[bad]).detect(input),
    (e)=>e instanceof AiProviderError && !e.retryable && e.usage?.providerCostNanoUsd===4100);
});
