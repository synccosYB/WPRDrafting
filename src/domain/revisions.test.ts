import assert from 'node:assert/strict';
import test from 'node:test';
import { fromPrintedScale } from './calibration.ts';
import { buildRevision, RevisionConflict } from './revisions.ts';
import type { DrawingObject } from './revisions.ts';

const mapping = { version: 1, sourcePageId: 'sheet-a', sourceVersion: 1, sourceChecksum: 'checksum-a' };
const pipe: DrawingObject = {
  id: 'pipe-a', kind: 'pipe', discipline: 'Plumbing', points: [{ x: 11.234, y: 16 }, { x: 200, y: 101.239 }],
};
const calibration = fromPrintedScale({
  sourcePageId: 'sheet-a', sourceVersion: 1, rotation: 0.8, handedness: 1,
  sheetAnchor: { x: 1, y: 1 }, worldAnchor: { x: 0, y: 0 },
}, 100, 'confirmed');

test('save is one revision with isolated, grid-aligned drawing data', () => {
  const first = buildRevision(null, mapping, {
    baseRevision: 0, mappingVersion: 1, edits: [{ type: 'add', object: pipe }, { type: 'calibration', value: calibration }],
  });
  assert.equal(first.number, 1);
  assert.deepEqual(first.objects[0]?.points, [{ x: 11.23, y: 16 }, { x: 200, y: 101.24 }]);
  const before = structuredClone(first);
  const second = buildRevision(first, mapping, {
    baseRevision: 1, mappingVersion: 1, edits: [
      { type: 'calibration', value: { ...calibration, rotation: 0.2 } },
      { type: 'underlay', value: { visible: false, opacity: 0.8 } },
    ],
  });
  assert.equal(second.number, 2);
  assert.deepEqual(second.objects, first.objects);
  assert.notEqual(second.objects[0], first.objects[0]);
  assert.deepEqual(second.underlay, { visible: false, opacity: 0.8 });
  assert.deepEqual(first, before);

  const unlinked = buildRevision(second, {
    version: 2, sourcePageId: null, sourceVersion: null, sourceChecksum: null,
  }, { baseRevision: 2, mappingVersion: 2, edits: [{ type: 'underlay', value: second.underlay }] });
  assert.equal(unlinked.transform, null);
  assert.deepEqual(unlinked.objects, first.objects);
});

test('stale base revisions, stale mappings and mismatched calibration are rejected', () => {
  const edits = [{ type: 'calibration', value: calibration }] as const;
  assert.throws(() => buildRevision(null, mapping, { baseRevision: 1, mappingVersion: 1, edits }), RevisionConflict);
  assert.throws(() => buildRevision(null, mapping, { baseRevision: 0, mappingVersion: 2, edits }), RevisionConflict);
  assert.throws(() => buildRevision(null, { ...mapping, sourceVersion: 2 }, {
    baseRevision: 0, mappingVersion: 1, edits,
  }), RevisionConflict);
});
