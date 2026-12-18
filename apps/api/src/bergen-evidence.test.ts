import assert from 'node:assert/strict';
import test from 'node:test';
import { batchContext, combineAiBatches } from './ai-batches.ts';
import { sharedWaterPlan } from './ai-references.ts';
import { refineDrainLocations } from './fixture-centers.ts';
import type { DraftingPin, FixtureSuggestion } from '../../../src/domain/ai-drafting.ts';
import type { AiBatch } from './ai-batches.ts';

test('first-floor selection includes possible shared domestic water details', () => {
  const s = { file: 'Pl.pdf', number: 'P-100.00', title: 'CELLAR FLOOR DOMESTIC WATER PLAN', purpose: 'floor_plan' };
  assert.ok(sharedWaterPlan(s, '1'));
  assert.ok(!sharedWaterPlan(s, '2'));
  assert.ok(!sharedWaterPlan({ ...s, title: 'CELLAR SANITARY PLAN' }, '1'));
  assert.ok(!sharedWaterPlan({ ...s, title: 'CELLAR DEMOLITION DOMESTIC WATER PLAN' }, '1'));
});

const drain: FixtureSuggestion = { type: 'Other fixture', room: 'Parking', evidence: 'Trench drain',
  confidence: 'medium', uncertainty: 'Check schedule', point: { x: 0.11, y: 0.45 },
  box: { x: 0.09, y: 0.05, width: 0.2, height: 0.9 }, referenceEvidence: [{ reference: 'R5', evidence: 'Parking grate' }] };

test('new supported locations survive once, while unreviewed locations stay questions', () => {
  const first: AiBatch = { incomplete: false, references: [], output: { fixtures: [], questions: ['Confirm tag'] } };
  const later: AiBatch = { incomplete: false, references: [{ reference: 'R5', sent: true, reviewed: true, label: 'P-201', href: '/' }],
    output: { fixtures: [drain], questions: [] } };
  const result = combineAiBatches([first,later,later], 5);
  assert.equal(result?.fixtures.length, 1);
  assert.equal(result?.fixtures[0]?.confidence, 'low');
  assert.equal(combineAiBatches([first,{...later, references: []}], 5)?.fixtures.length, 0);
  const context = batchContext({ referenceScope: { total: 5, fingerprint: 'v', sheets:
    Array.from({ length: 5 }, () => ({ id:'a', setId:'b', page:1, label:'x · Page 7 · P-201', storageKey:'private', checksum:'abc' })) } } as DraftingPin, [first,later]);
  assert.match(context,/P-201.*reviewed.*Confirm tag/);
  assert.doesNotMatch(context,/private/);
});

test('only a unique primary grate supplies a center and conflicts remain open', () => {
  const bars = (x: number) => Array.from({length: 5}, (_,i): [number,number,number,number] => [x+i*20,100,x+i*20,900]);
  const f = structuredClone(drain);
  refineDrainLocations([f], bars(100), 1000, 1000, 1);
  assert.deepEqual(f.point, { x: 0.14, y: 0.5 });
  assert.equal(f.uncertainty, drain.uncertainty);
  const g = structuredClone(drain);
  refineDrainLocations([g], [], 1000, 1000, 1);
  assert.deepEqual(g.point, drain.point);
  assert.equal(g.confidence, 'low');
});
