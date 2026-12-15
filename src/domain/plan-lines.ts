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
