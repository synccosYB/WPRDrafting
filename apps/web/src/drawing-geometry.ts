import { sheetToWorldRaw, worldPoint } from '../../../src/domain/calibration.ts';
import type { Calibration, Point } from '../../../src/domain/calibration.ts';
import { isLine, maxCoordinateMm } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';

export type View = { x: number; y: number; scale: number };
export type Size = { width: number; height: number };
export type Tool = 'select' | 'pan' | DrawingObject['kind'];
export type Mark = 'added' | 'changed' | 'removed';
export const ink: Record<DrawingObject['discipline'], string> = {
  Plumbing: '#1f6fb2', Mechanical: '#2e8b57', Sprinkler: '#c62828', Electrical: '#e0a800', BIM: '#6a4c93',
};
export const markColor: Record<Mark, string> = { added: '#2e7d32', changed: '#b26a00', removed: '#c62828' };

export function toScreen(point: Point, view: View): Point {
  return { x: view.x + point.x * view.scale, y: view.y - point.y * view.scale };
}

export function toWorld(point: Point, view: View): Point {
  return { x: (point.x - view.x) / view.scale, y: (view.y - point.y) / view.scale };
}

export function zoomAt(view: View, point: Point, factor: number): View {
  const scale = Math.max(0.00000001, Math.min(100, view.scale * factor));
  const world = toWorld(point, view);
  return { x: point.x - world.x * scale, y: point.y + world.y * scale, scale };
}

export function fitView(size: Size, objects: readonly DrawingObject[], source: DraftSession['source'], calibration: Calibration | null): View {
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  function include({ x, y }: Point) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  for (const object of objects) for (const point of object.points) include(point);
  if (source && calibration) {
    for (const x of [0, source.widthPoints]) for (const y of [0, source.heightPoints]) include(sheetToWorldRaw({ x, y }, calibration));
  }
  if (!Number.isFinite(left)) {
    include({ x: -2500, y: -2500 });
    include({ x: 2500, y: 2500 });
  }
  const scale = Math.max(0.00000001, Math.min(
    Math.max(16, size.width - 72) / Math.max(500, right - left),
    Math.max(16, size.height - 72) / Math.max(500, top - bottom),
  ));
  return { x: size.width / 2 - (left + right) / 2 * scale, y: size.height / 2 + (bottom + top) / 2 * scale, scale };
}

export function closestOnSegment(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function hitObject(point: Point, objects: readonly DrawingObject[], radius: number) {
  let closest: DrawingObject | undefined;
  let distance = radius;
  for (const object of objects) {
    const points = object.points;
    for (const [index, current] of points.entries()) {
      if (index === 0 && isLine(object.kind)) continue;
      const prior = points[index - 1];
      const target = prior ? closestOnSegment(point, prior, current) : current;
      const error = Math.hypot(point.x - target.x, point.y - target.y);
      if (error <= distance) {
        distance = error;
        closest = object;
      }
    }
  }
  return closest;
}

export function objectEndpoint(point: Point, objects: readonly DrawingObject[], radius: number) {
  let result: Point | undefined;
  for (const object of objects) {
    if (object.kind !== 'pipe') continue;
    for (const end of [object.points[0], object.points.at(-1)]) {
      if (!end) continue;
      const error = Math.hypot(point.x - end.x, point.y - end.y);
      if (error <= radius) {
        radius = error;
        result = end;
      }
    }
  }
  return result;
}

export function editablePoint(point: Point) {
  return worldPoint({
    x: Math.max(-maxCoordinateMm, Math.min(maxCoordinateMm, point.x)),
    y: Math.max(-maxCoordinateMm, Math.min(maxCoordinateMm, point.y)),
  });
}

export function translateObject(object: DrawingObject, delta: Point): DrawingObject {
  return { ...object, points: object.points.map((point) => worldPoint({ x: point.x + delta.x, y: point.y + delta.y })) };
}
