import { sheetToWorldRaw } from './calibration.ts';
import type { Calibration, Point } from './calibration.ts';

export const acceptanceToleranceMm = 2;
export const minimumAcceptancePoints = 3;
export const maximumAcceptanceChecks = 50;

export type AcceptanceCheck = { reference: string; sheet: Point } & (
  { kind: 'point'; expected: Point } |
  { kind: 'distance'; end: Point; expectedMm: number }
);

export type PlanAcceptance = {
  version: string | null;
  editable: boolean;
  checks: (AcceptanceCheck & { errorMm: number })[];
  blocker: string | null;
};

export function checkpointError(check: AcceptanceCheck, transform: Calibration): number {
  if (check.kind === 'distance') {
    return Math.abs(Math.hypot(check.end.x - check.sheet.x, check.end.y - check.sheet.y) * transform.scale - check.expectedMm);
  }
  const actual = sheetToWorldRaw(check.sheet, transform);
  return Math.hypot(actual.x - check.expected.x, actual.y - check.expected.y);
}

export function checkpointPasses(errorMm: number): boolean {
  return Number.isFinite(errorMm) && errorMm >= 0 && errorMm <= acceptanceToleranceMm;
}

export function acceptanceBlocker(checks: PlanAcceptance['checks']): string | null {
  if (checks.some((check) => !checkpointPasses(check.errorMm))) {
    return 'At least one check exceeds the 2 mm tolerance.';
  }
  if (checks.filter(({ kind }) => kind === 'point').length < minimumAcceptancePoints) {
    return 'Record at least three independent coordinate checkpoints before approval.';
  }
  return null;
}
