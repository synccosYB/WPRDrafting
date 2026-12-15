import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePrintedScale, verifyFloorCalibration } from './floor-setup.ts';
import type { FloorCalibrationInput } from './floor-setup.ts';
import { snapToPlanLine } from './plan-lines.ts';

const source = { sourcePageId: 'page', sourceVersion: 1, widthPoints: 612, heightPoints: 792 };

test('printed ratios and architectural fractional scales require an independent check', () => {
  assert.equal(parsePrintedScale('1:100'), 100);
  assert.equal(parsePrintedScale('1/8″ = 1′-0″'), 96);
  assert.throws(() => parsePrintedScale('as noted'), /printed scale/);
  const input: FloorCalibrationInput = {
    method: 'printed', scaleText: '1:100', sheetAnchor: { x: 0, y: 0 },
    worldAnchor: { x: 100, y: 200 }, rotationDegrees: 0, handedness: -1,
    check: { sheet: { x: 72, y: 36 }, expected: { x: 2640, y: -1070 } },
  };
  const verified = verifyFloorCalibration(source, input);
  assert.equal(verified.transform.status, 'confirmed');
  assert.deepEqual(verified.verification.actual, input.check.expected);
  assert.equal(verifyFloorCalibration(source, { ...input, check: { ...input.check, expected: { x: 2640.5, y: -1070 } } }).verification.passed, true);
  assert.equal(verifyFloorCalibration(source, { ...input, check: { ...input.check, expected: { x: 2640.51, y: -1070 } } }).verification.passed, false);
  assert.throws(() => verifyFloorCalibration(source, { ...input, check: { ...input.check, sheet: input.sheetAnchor } }), /independent/);
});

test('known-distance calibration respects origin, rotation and Y direction', () => {
  const input: FloorCalibrationInput = {
    method: 'distance', distanceMm: 1000, sheetAnchor: { x: 50, y: 20 }, sheetEnd: { x: 150, y: 20 },
    worldAnchor: { x: 500, y: 600 }, rotationDegrees: 90, handedness: -1,
    check: { sheet: { x: 80, y: 40 }, expected: { x: 700, y: 900 } },
  };
  const verified = verifyFloorCalibration(source, input);
  assert.deepEqual(verified.verification, { actual: { x: 700, y: 900 }, expected: { x: 700, y: 900 }, errorMm: 0, passed: true });
  assert.equal(verified.transform.scale, 10);
  assert.throws(() => verifyFloorCalibration(source, { ...input, check: { ...input.check, sheet: input.sheetEnd } }), /independent/);
  assert.throws(() => verifyFloorCalibration(source, { ...input, sheetEnd: { x: 613, y: 20 } }), /linked sheet/);
});


test('snapping projects to the nearest vector segment and honors the pick radius', () => {
  const lines = [[5, 10, 20, 10], [50, 0, 50, 30]] as const;
  assert.deepEqual(snapToPlanLine({ x: 12, y: 12 }, lines, 3), { x: 12, y: 10 });
  assert.deepEqual(snapToPlanLine({ x: 49, y: 14 }, lines, 3), { x: 50, y: 14 });
  assert.deepEqual(snapToPlanLine({ x: 21, y: 12 }, lines, 3), { x: 20, y: 10 });
  assert.deepEqual(snapToPlanLine({ x: 12, y: 14 }, lines, 3), { x: 12, y: 14 });
});
