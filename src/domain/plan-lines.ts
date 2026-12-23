import { worldPoint } from './calibration.ts';
import { checkpointPasses } from './plan-acceptance.ts';
import type { Point } from './calibration.ts';

export type PlanLine = readonly [x1: number, y1: number, x2: number, y2: number];

export function snapToPlanLine(point: Point, lines: readonly PlanLine[], radius: number): Point {
  let closest = point;
  let best = radius * radius;
  for (const [x1, y1, x2, y2] of lines) {
    if (point.x < Math.min(x1, x2) - radius || point.x > Math.max(x1, x2) + radius ||
        point.y < Math.min(y1, y2) - radius || point.y > Math.max(y1, y2) + radius) continue;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const along = Math.min(1, Math.max(0, ((point.x - x1) * dx + (point.y - y1) * dy) / (dx * dx + dy * dy)));
    const candidate = { x: x1 + along * dx, y: y1 + along * dy };
    const error = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
    if (error < best) {
      best = error;
      closest = candidate;
    }
  }
  return closest;
}

export const drawingSnapPixels = 9;

// Resolve both preview and committed points in model millimetres. Never invent
// an offset to turn an actual repeated click into a line.
export function resolveDrawingSnap(
  raw: Point, pixelsPerMm: number, find: (radiusMm: number) => Point | undefined,
  anchor?: Point | null, firstRaw?: Point,
): { point: Point; start?: Point; target?: Point } {
  const clicked = worldPoint(raw);
  if (anchor && firstRaw) {
    if (firstRaw.x === clicked.x && firstRaw.y === clicked.y) return { point: anchor };
    if (anchor.x === clicked.x && anchor.y === clicked.y) return { point: clicked, start: firstRaw };
  }
  const radius = drawingSnapPixels / pixelsPerMm;
  const candidate = find(radius);
  if (!candidate) return { point: clicked };
  const snapped = worldPoint(candidate);
  if (anchor && snapped.x === anchor.x && snapped.y === anchor.y) return { point: clicked };
  // Screen distance controls acquisition. Check the stored geometry against
  // the exact model target, independent of camera zoom and pointer offset.
  if (Math.hypot(candidate.x - raw.x, candidate.y - raw.y) > radius ||
      !checkpointPasses(Math.hypot(snapped.x - candidate.x, snapped.y - candidate.y))) return { point: clicked };
  return { point: snapped, target: candidate };
}
