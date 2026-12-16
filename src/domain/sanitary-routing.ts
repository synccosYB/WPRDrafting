import { worldToSheet } from './calibration.ts';
import type { Calibration, Point } from './calibration.ts';
import { maxCoordinateMm, maxDrawingPoints } from './drawing.ts';
import type { CalibrationSource } from './floor-setup.ts';

export function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

export function onRoutingSheet(point: Point, source: CalibrationSource, calibration: Calibration): boolean {
  if (![point.x, point.y].every((value) => Number.isFinite(value) && Math.abs(value) <= maxCoordinateMm)) return false;
  const sheet = worldToSheet(point, calibration);
  // A picked point is stored on the drawing's 0.01 mm grid.
  const edgeTolerance = 0.01 / calibration.scale;
  return sheet.x >= -edgeTolerance && sheet.y >= -edgeTolerance &&
    sheet.x <= source.widthPoints + edgeTolerance && sheet.y <= source.heightPoints + edgeTolerance;
}

export function preliminaryBends(start: Point, riser: Point, firstAxis: 'x' | 'y'): Point[] {
  if (start.x === riser.x || start.y === riser.y) return [];
  return [firstAxis === 'x' ? { x: riser.x, y: start.y } : { x: start.x, y: riser.y }];
}

export function sanitaryPath(start: Point, riser: Point, bends: readonly Point[], source: CalibrationSource,
  calibration: Calibration): { points: Point[]; issue: string | null } {
  const points = [start, ...bends, riser];
  if (samePoint(start, riser)) return { points, issue: 'The fixture and riser are at the same position.' };
  if (points.length > maxDrawingPoints || points.some((point) => !onRoutingSheet(point, source, calibration))) {
    return { points, issue: 'Every point must be within the calibrated sheet.' };
  }
  if (points.some((point, index) => index > 0 && samePoint(point, points[index - 1]!))) {
    return { points, issue: 'Remove the duplicate consecutive point.' };
  }
  return { points, issue: null };
}
