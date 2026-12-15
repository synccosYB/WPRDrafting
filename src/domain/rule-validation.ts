import type { DrawingObject } from './revisions.ts';

export const minimumValidationCases = 3;
export const validationToleranceMm = 2;

function sameObject(a: DrawingObject, b: DrawingObject) {
  if (a.kind !== b.kind || a.discipline !== b.discipline || (a.label ?? '') !== (b.label ?? '') ||
    a.points.length !== b.points.length) return false;
  const near = (reverse: boolean) => a.points.every((point, index) => {
    const other = b.points[reverse ? b.points.length - 1 - index : index]!;
    return Math.hypot(point.x - other.x, point.y - other.y) <= validationToleranceMm;
  });
  return near(false) || near(true);
}

export function matchValidationDrawing(actual: readonly DrawingObject[], expected: readonly DrawingObject[]) {
  if (actual.length !== expected.length) return false;
  const candidates = actual.map((object) => expected.flatMap((target, index) => sameObject(object, target) ? [index] : []));
  const matched = new Map<number, number>();
  function assign(index: number, visited: Set<number>): boolean {
    for (const target of candidates[index]!) {
      if (visited.has(target)) continue;
      visited.add(target);
      const prior = matched.get(target);
      if (prior === undefined || assign(prior, visited)) { matched.set(target, index); return true; }
    }
    return false;
  }
  return candidates.every((_, index) => assign(index, new Set()));
}
