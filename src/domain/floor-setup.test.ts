import assert from 'node:assert/strict';
import test from 'node:test';
import { dwgCalibration, parsePrintedScale, verifyFloorCalibration } from './floor-setup.ts';
import type { FloorCalibrationInput } from './floor-setup.ts';
import { resolveDrawingSnap, snapToPlanLine } from './plan-lines.ts';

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

test('pipe ends acquire within nine pixels and store the target at any zoom', () => {
  const origin = { x: 0, y: 0 };
  const at = (x: number, scale: number) => resolveDrawingSnap({ x, y: 0 }, scale, () => origin).point;
  assert.deepEqual(at(2, 0.01), origin);
  assert.deepEqual(at(319, 0.01), origin);
  assert.deepEqual(at(900, 0.01), origin);
  assert.deepEqual(at(900.01, 0.01), { x: 900.01, y: 0 });
  assert.deepEqual(at(1, 10), { x: 1, y: 0 });
  assert.deepEqual(resolveDrawingSnap(origin, 1, () => ({ x: 1.415, y: 1.41 })).point, {x:1.42,y:1.41});
});

test('a second distinct pick survives a shared endpoint or plan projection', () => {
  const origin = { x: 0, y: 0 };
  const first = { x: 0, y: 1 };
  const other = { x: 0, y: -1 };
  const project = (p: typeof first) => (radius: number) => snapToPlanLine(p, [[-10, 0, 10, 0]], radius);
  const anchor = resolveDrawingSnap(first, 1, project(first)).point;
  assert.deepEqual(anchor, origin);
  assert.deepEqual(resolveDrawingSnap(origin, 1, () => origin, anchor, first), { point: origin, start: first });
  assert.deepEqual(resolveDrawingSnap(other, 1, project(other), anchor, first).point, other);
  assert.deepEqual(resolveDrawingSnap(other, 1, () => origin, anchor, first).point, other);
  assert.deepEqual(resolveDrawingSnap(first, 1, project(first), anchor, first).point, anchor);
  assert.deepEqual(resolveDrawingSnap(other, 1, () => ({ x: 1, y: -1 }), anchor, first).point, { x: 1, y: -1 });
});

test('the DWG scale is offered only when its longest dimension agrees', () => {
  const at = (x: number, lengthMm: number) => ({ start: { x: 100, y: 400 }, end: { x, y: 400 }, lengthMm });
  // At 1:100, 283.46 points on paper are 100 mm, which is 10 m.
  const good = at(100 + 72 / 25.4 * 100, 10_000), bad = at(500, 20_000);
  const input = dwgCalibration(source, { scale: 100, dimensions: [good] });
  assert.ok(input);
  assert.equal(verifyFloorCalibration(source, input).verification.passed, true);
  assert.equal(dwgCalibration(source, { scale: 100, dimensions: [good, bad] }), null);
  assert.equal(dwgCalibration(source, { scale: 100, dimensions: [] }), null);
});
