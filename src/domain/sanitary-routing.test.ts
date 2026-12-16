import assert from 'node:assert/strict';
import test from 'node:test';
import { preliminaryBends, sanitaryPath } from './sanitary-routing.ts';

const source = { sourcePageId: 'first-floor', sourceVersion: 1, widthPoints: 500, heightPoints: 300 };
const calibration = { ...source, status: 'confirmed', scale: 10, origin: { x: 0, y: 0 }, rotation: 0, handedness: -1 } as const;

test('preliminary routing preserves the fixture and riser endpoints and offers either elbow', () => {
  const fixture = { x: 100, y: -200 };
  const riser = { x: 600, y: -400 };
  assert.deepEqual(preliminaryBends(fixture, { x: fixture.x, y: riser.y }, 'x'), []);
  assert.deepEqual(sanitaryPath(fixture, riser, preliminaryBends(fixture, riser, 'x'), source, calibration),
    { points: [fixture, { x: 600, y: -200 }, riser], issue: null });
  assert.deepEqual(sanitaryPath(fixture, riser, preliminaryBends(fixture, riser, 'y'), source, calibration),
    { points: [fixture, { x: 100, y: -400 }, riser], issue: null });
  assert.match(sanitaryPath(fixture, fixture, [], source, calibration).issue!, /same position/);
  assert.match(sanitaryPath(fixture, riser, [fixture], source, calibration).issue!, /duplicate/);
  assert.match(sanitaryPath(fixture, riser, [{ x: 50, y: 1 }], source, calibration).issue!, /calibrated sheet/);
  assert.match(sanitaryPath(fixture, riser, [{ x: 50, y: NaN }], source, calibration).issue!, /calibrated sheet/);
});
