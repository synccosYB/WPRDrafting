import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { indexPlanPdf } from '../../apps/api/src/plan-pdf.ts';

test('indexes real-world title block layouts without using callouts as the title', async () => {
  const pdf = await PDFDocument.create();
  const architectural = pdf.addPage([2592, 1728]);
  architectural.drawText('DRAWING TITLE:', { x: 2363, y: 857, size: 9 });
  architectural.drawText('PROPOSED FLOOR PLAN - 1ST FLOOR', { x: 2386, y: 840, size: 9 });
  architectural.drawText('A-101.00', { x: 2476, y: 198, size: 22 });
  architectural.drawText('A-200.00', { x: 750, y: 198, size: 18 });
  const plumbing = pdf.addPage([2592, 1728]);
  plumbing.drawText('1ST & 2ND FLOOR', { x: 2326, y: 498, size: 20 });
  plumbing.drawText('SANITARY & STORM PLAN', { x: 2327, y: 475, size: 18 });
  plumbing.drawText('P-201.00', { x: 2466, y: 97, size: 22 });
  plumbing.drawText('P-201.00', { x: 2466, y: 97, size: 22 });
  const structural = pdf.addPage([2592, 1728]);
  structural.drawText('1ST FLOOR FRAMING PLAN', { x: 2375, y: 814, size: 13 });
  structural.drawText('S-101.00', { x: 2438, y: 156, size: 22 });
  const ambiguous = pdf.addPage([2592, 1728]);
  ambiguous.drawText('TITLE: FLOOR PLAN', { x: 2360, y: 550, size: 10 });
  ambiguous.drawText('TITLE: DOOR SCHEDULE', { x: 2360, y: 500, size: 10 });
  ambiguous.drawText('PROPOSED FLOOR PLAN - 1ST FLOOR', { x: 2360, y: 445, size: 10 });
  ambiguous.drawText('A-102.00', { x: 2476, y: 155, size: 22 });
  ambiguous.drawText('A-103.00', { x: 2476, y: 108, size: 22 });
  pdf.addPage([2592, 1728]);

  const [a, p, s, ambiguousSheet, blank] = await indexPlanPdf(Buffer.from(await pdf.save()));
  assert.deepEqual([a?.sheetNumber, a?.title, a?.purpose, a?.floorRange], ['A-101.00', 'PROPOSED FLOOR PLAN - 1ST FLOOR', 'floor_plan', '1ST FLOOR']);
  assert.deepEqual([p?.sheetNumber, p?.title, p?.purpose, p?.floorRange], ['P-201.00', '1ST & 2ND FLOOR SANITARY & STORM PLAN', 'floor_plan', '1ST & 2ND FLOOR']);
  assert.deepEqual([s?.sheetNumber, s?.purpose, s?.floorRange], ['S-101.00', 'other', null]);
  assert.deepEqual([ambiguousSheet?.sheetNumber, ambiguousSheet?.title, ambiguousSheet?.purpose], [null, null, 'unknown']);
  assert.deepEqual([blank?.sheetNumber, blank?.purpose], [null, 'unknown']);
  assert.equal(p?.readFromPlan.title?.page, 2);
  assert.ok((p?.readFromPlan.title?.box[3] ?? 0) > 0.02);
});
