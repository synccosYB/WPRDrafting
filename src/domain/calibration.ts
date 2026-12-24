export type Point = Readonly<{ x: number; y: number }>;
export type Handedness = 1 | -1;

export type Calibration = Readonly<{
  sourcePageId: string;
  sourceVersion: number;
  scale: number;
  origin: Point;
  rotation: number;
  handedness: Handedness;
  status: 'unconfirmed' | 'confirmed';
}>;

type Setup = {
  sourcePageId: string;
  sourceVersion: number;
  sheetAnchor: Point;
  worldAnchor: Point;
  rotation: number;
  handedness: Handedness;
};

// 25.4 mm / 72 points = 127 / 360. Divide last to avoid double rounding at the approval boundary.
const printedScale = (ratio: number) => (127 * ratio) / 360;
export const MM_PER_PDF_POINT = printedScale(1);

export function quantizeMm(value: number): number {
  const hundredths = Math.round(Math.abs(value) * 100);
  if (!Number.isSafeInteger(hundredths)) throw new RangeError('Invalid world coordinate');
  return hundredths === 0 ? 0 : Math.sign(value) * hundredths / 100;
}

export function worldPoint(point: Point): Point {
  return { x: quantizeMm(point.x), y: quantizeMm(point.y) };
}

function rotate(point: Point, angle: number): Point {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

function calibrate(setup: Setup, scale: number, status: Calibration['status']): Calibration {
  const { sourcePageId, sourceVersion, sheetAnchor, worldAnchor, rotation, handedness } = setup;
  if (!sourcePageId || !Number.isSafeInteger(sourceVersion) || sourceVersion < 1) {
    throw new RangeError('Select a saved plan page version');
  }
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('Scale must be positive and finite');
  if (!Number.isFinite(rotation) || ![1, -1].includes(handedness)) throw new RangeError('Invalid orientation');
  const anchor = worldPoint(worldAnchor);
  const offset = rotate({ x: sheetAnchor.x * scale, y: sheetAnchor.y * scale * handedness }, rotation);
  const origin = worldPoint({ x: anchor.x - offset.x, y: anchor.y - offset.y });
  return { sourcePageId, sourceVersion, scale, origin, rotation, handedness, status };
}

export function fromPrintedScale(setup: Setup, ratio: number, status: Calibration['status'] = 'unconfirmed'): Calibration {
  return calibrate(setup, printedScale(ratio), status);
}

export function fromKnownDistance(setup: Setup, sheetEnd: Point, distanceMm: number): Calibration {
  const sheetDistance = Math.hypot(sheetEnd.x - setup.sheetAnchor.x, sheetEnd.y - setup.sheetAnchor.y);
  if (!Number.isFinite(sheetDistance) || sheetDistance === 0) throw new RangeError('Select two different plan points');
  const distance = quantizeMm(distanceMm);
  if (distance <= 0) throw new RangeError('Known distance must be positive');
  return calibrate(setup, distance / sheetDistance, 'confirmed');
}

export function sheetToWorldRaw(point: Point, transform: Calibration): Point {
  const offset = rotate({ x: point.x * transform.scale, y: point.y * transform.scale * transform.handedness }, transform.rotation);
  return { x: offset.x + transform.origin.x, y: offset.y + transform.origin.y };
}

export function sheetToWorld(point: Point, transform: Calibration): Point {
  return worldPoint(sheetToWorldRaw(point, transform));
}

export function worldToSheet(point: Point, transform: Calibration): Point {
  const offset = rotate({ x: point.x - transform.origin.x, y: point.y - transform.origin.y }, -transform.rotation);
  return { x: offset.x / transform.scale, y: offset.y / transform.scale * transform.handedness };
}
