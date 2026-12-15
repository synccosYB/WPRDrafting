import assert from 'node:assert/strict';
import test from 'node:test';
import { compareRevisions, materialTakeoff, takeoffCsv } from './revision-output.ts';
import type { DrawingObject, Revision } from './revisions.ts';

const pipe: DrawingObject = {
  id: 'pipe-a', kind: 'pipe', discipline: 'Plumbing',
  points: [{ x: 0, y: 0 }, { x: 300, y: 400 }, { x: 300, y: 500 }], label: '  =FORMULA()', material: '+PVC',
};
const revision: Revision = {
  number: 1, objects: [pipe, { ...pipe, id: 'pipe-b' }, { ...pipe, id: 'pipe-c', nominalSize: '25 mm' },
    { id: 'note', kind: 'note', discipline: 'BIM', points: [{ x: 0, y: 0 }] },
  ],
  mappingVersion: 1, sourceChecksum: 'abc', underlay: { visible: false, opacity: 0.4 },
  transform: { status: 'confirmed', sourcePageId: 'page', sourceVersion: 1, origin: { x: 0, y: 0 }, scale: 35, rotation: 0, handedness: -1 },
};

test('takeoff groups entered properties, measures polylines only with confirmed calibration, and escapes formulas', () => {
  const rows = materialTakeoff(revision);
  assert.equal(rows.length, 2);
  const common = rows.find((row) => !row.nominalSize)!;
  assert.equal(common.count, 2);
  assert.equal(common.lengthMm, 1200);
  assert.equal(materialTakeoff({ ...revision, transform: null }).every((row) => row.lengthMm === null), true);
  const csv = takeoffCsv([common, { ...common, description: 'Pipe, "east"' }]);
  assert.ok(csv.includes(`"'+PVC","","'  =FORMULA()"`));
  assert.ok(csv.includes(`"Pipe, ""east"""`));
  assert.match(csv, /1200\.00/);
});

test('compare matches stable IDs and checks actual geometry and properties', () => {
  const unchanged = { ...pipe, id: 'unchanged' };
  assert.deepEqual(compareRevisions([pipe, unchanged, { ...pipe, id: 'removed' }],
    [unchanged, { ...pipe, material: 'Copper' }, { ...pipe, id: 'added' }]).map(({ kind, object }) => [kind, object.id]),
  [['changed', 'pipe-a'], ['added', 'added'], ['removed', 'removed']]);
});
