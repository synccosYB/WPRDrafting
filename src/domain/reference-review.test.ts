import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceReviewNote } from './ai-drafting.ts';

test('only supersede batch-local coverage warnings after every named sheet was reviewed', () => {
  const q = 'R5 and R6 were not supplied in this batch. R4 is obscured.';
  const refs = { selected: 3, sheets: ['R4','R5','R6'].map(reference =>
    ({ reference, reviewed:true, sent:true, label:reference, href:'/' })) };
  assert.match(referenceReviewNote(q, refs) ?? '', /All 3/);
  assert.equal(referenceReviewNote('R5 has no reliable point anchor.', refs), undefined);
  assert.equal(referenceReviewNote('R8 missing from this batch', refs), undefined);
  refs.sheets[0]!.reviewed = false;
  assert.equal(referenceReviewNote(q, refs), undefined);
});
