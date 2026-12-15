import type { Calibration } from './calibration.ts';
import type { CalibrationSource } from './floor-setup.ts';
import type { DrawingObject, Mapping, Revision } from './revisions.ts';

export const drawingKinds = [
  ['pipe', 'Pipe'], ['duct', 'Duct'], ['fixture', 'Fixture'], ['head', 'Sprinkler head'], ['note', 'Note'],
] as const;
export const disciplines = ['Plumbing', 'Mechanical', 'Sprinkler', 'Electrical', 'BIM'] as const;
export const maxDrawingObjects = 10_000;
export const maxDrawingPoints = 128;
export const maxDrawingEdits = 20_000;
export const maxCoordinateMm = 1e10;
export const defaultUnderlay = { visible: true, opacity: 0.35 } as const;

export type DraftSession = {
  projectName: string;
  floorName: string;
  mapping: Mapping;
  source: (CalibrationSource & { imageUrl: string }) | null;
  calibration: Calibration | null;
  calibrationId: number | null;
  pendingCalibration: boolean;
  revision: Revision | null;
};

export function isLine(kind: DrawingObject['kind']) {
  return kind === 'pipe' || kind === 'duct';
}

export function sameCalibration(left: Calibration | null, right: Calibration | null) {
  return left === right || Boolean(left && right && left.sourcePageId === right.sourcePageId &&
    left.sourceVersion === right.sourceVersion && left.scale === right.scale && left.rotation === right.rotation &&
    left.handedness === right.handedness && left.status === right.status &&
    left.origin.x === right.origin.x && left.origin.y === right.origin.y);
}
