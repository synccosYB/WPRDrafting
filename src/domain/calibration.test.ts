import assert from 'node:assert/strict';
import test from 'node:test';
import { fromKnownDistance, fromPrintedScale, sheetToWorld, worldToSheet, worldPoint } from './calibration.ts';

const setup = {
  sourcePageId: 'sheet-a', sourceVersion: 1, sheetAnchor: { x: 10, y: 20 },
  worldAnchor: { x: 125.25, y: -350.25 }, rotation: Math.PI / 2, handedness: -1 as const,
};

test('known distance confirms scale and places an independent point on the generated plan', () => {
  const transform = fromKnownDistance(setup, { x: 210, y: 20 }, 4000);
  assert.equal(transform.status, 'confirmed');
  assert.deepEqual(sheetToWorld(setup.sheetAnchor, transform), setup.worldAnchor);
  assert.deepEqual(sheetToWorld({ x: 110, y: 70 }, transform), { x: 1125.25, y: 1649.75 });
});

test('printed PDF point scale is unconfirmed until applied explicitly', () => {
  const transform = fromPrintedScale(setup, 96);
  assert.equal(transform.status, 'unconfirmed');
  assert.ok(Math.abs(transform.scale * 9 - 304.8) < 0.1);
  assert.equal(fromPrintedScale(setup, 96, 'confirmed').status, 'confirmed');
});

test('rotated transforms round-trip within a tenth of a millimetre for either handedness', () => {
  const sheet = { x: 153.275, y: 726.329 };
  for (const handedness of [1, -1] as const) {
    const transform = fromPrintedScale({ ...setup, rotation: 0.347, handedness }, 100);
    const roundTrip = worldToSheet(sheetToWorld(sheet, transform), transform);
    assert.ok(Math.hypot(roundTrip.x - sheet.x, roundTrip.y - sheet.y) * transform.scale <= 0.1);
  }
  assert.deepEqual(worldPoint({ x: -0.001, y: 25.126 }), { x: 0, y: 25.13 });
});

test('degenerate scales, points and orientations are rejected', () => {
  assert.throws(() => fromKnownDistance(setup, setup.sheetAnchor, 100), /two different/);
  assert.throws(() => fromKnownDistance(setup, { x: 40, y: 60 }, -1), /positive/);
  assert.throws(() => fromPrintedScale(setup, Infinity), /finite/);
  assert.throws(() => fromPrintedScale({ ...setup, rotation: NaN }, 100), /orientation/);
});
