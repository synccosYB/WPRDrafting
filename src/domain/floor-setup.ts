import { fromKnownDistance, fromPrintedScale, sheetToWorld, worldPoint } from './calibration.ts';
import type { Calibration, Handedness, Point } from './calibration.ts';
import type { SheetEvidence } from './plan-sheets.ts';

export const floorFields = [
  ['floorName', 'Floor name', 120],
  ['scale', 'Printed scale', 60],
  ['sheetNumber', 'Sheet number', 40],
  ['discipline', 'Discipline', 80],
  ['elevation', 'Elevation and datum', 100],
] as const;
export type FloorField = (typeof floorFields)[number][0];
export type FloorSuggestion = { value: string; evidence: SheetEvidence };
export type FloorSuggestions = Partial<Record<FloorField, FloorSuggestion>>;
export type FloorDecision = { choice: 'confirmed'; value: string } | { choice: 'corrected'; value: string } | { choice: 'unknown'; value: null };
export type FloorDecisions = Record<FloorField, FloorDecision>;

export type CalibrationSource = {
  sourcePageId: string;
  sourceVersion: number;
  widthPoints: number;
  heightPoints: number;
};

type CalibrationInputs = {
  sheetAnchor: Point;
  worldAnchor: Point;
  rotationDegrees: number;
  handedness: Handedness;
} & (
  { method: 'printed'; scaleText: string } |
  { method: 'distance'; sheetEnd: Point; distanceMm: number }
);
export type FloorCalibrationDraft = CalibrationInputs;
export type FloorCalibrationInput = FloorCalibrationDraft & { check: { sheet: Point; expected: Point } };
export type CalibrationCheck = { actual: Point; expected: Point; errorMm: number; passed: boolean };
export type VerifiedCalibration = { transform: Calibration; verification: CalibrationCheck };

export const verificationToleranceMm = 0.5;

export function parsePrintedScale(text: string): number {
  const scale = text.trim().replace(/[″“”]/g, '"').replace(/[′‘’]/g, "'").replace(/[–−]/g, '-');
  const metric = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(scale);
  const imperial = /^(?:(\d+(?:\.\d+)?)\s*(?:"|in)|(?:(\d+)\s+)?(\d+)\/(\d+)\s*")\s*=\s*(\d+)\s*'\s*(?:-?\s*(\d+(?:\.\d+)?)\s*")?$/.exec(scale);
  let ratio = NaN;
  if (metric) ratio = Number(metric[2]) / Number(metric[1]);
  if (imperial) {
    const printedInches = imperial[1] ? Number(imperial[1]) : Number(imperial[2] ?? 0) + Number(imperial[3]) / Number(imperial[4]);
    ratio = (Number(imperial[5]) * 12 + Number(imperial[6] ?? 0)) / printedInches;
  }
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 10_000) {
    throw new RangeError('Enter a printed scale like 1:100 or 1/8" = 1\'-0".');
  }
  return ratio;
}

function checkBounds(point: Point, source: CalibrationSource) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 ||
      point.x > source.widthPoints || point.y > source.heightPoints) {
    throw new RangeError('Calibration points must be on the linked sheet.');
  }
}

function separation(left: Point, right: Point) {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

export function floorCalibrationTransform(source: CalibrationSource, input: FloorCalibrationDraft): Calibration {
  checkBounds(input.sheetAnchor, source);
  if (!Number.isFinite(input.rotationDegrees) || Math.abs(input.rotationDegrees) > 360) {
    throw new RangeError('Rotation must be between -360 and 360 degrees.');
  }
  if (input.method === 'distance') {
    checkBounds(input.sheetEnd, source);
    if (separation(input.sheetAnchor, input.sheetEnd) < 0.01) throw new RangeError('Select two different plan points.');
  }
  const origin = {
    sourcePageId: source.sourcePageId, sourceVersion: source.sourceVersion, sheetAnchor: input.sheetAnchor,
    worldAnchor: input.worldAnchor, rotation: input.rotationDegrees * Math.PI / 180, handedness: input.handedness,
  };
  return input.method === 'printed' ? fromPrintedScale(origin, parsePrintedScale(input.scaleText)) :
    { ...fromKnownDistance(origin, input.sheetEnd, input.distanceMm), status: 'unconfirmed' };
}

export function verifyFloorCalibration(source: CalibrationSource, input: FloorCalibrationInput): VerifiedCalibration {
  const candidate = floorCalibrationTransform(source, input);
  checkBounds(input.check.sheet, source);
  if (separation(input.sheetAnchor, input.check.sheet) < 0.01 ||
      (input.method === 'distance' && separation(input.sheetEnd, input.check.sheet) < 0.01)) {
    throw new RangeError('Use an independent check point, separate from the calibration points.');
  }
  const actual = sheetToWorld(input.check.sheet, candidate);
  const expected = worldPoint(input.check.expected);
  const delta = worldPoint({ x: actual.x - expected.x, y: actual.y - expected.y });
  const errorMm = Math.hypot(delta.x, delta.y);
  const passed = errorMm <= verificationToleranceMm + Number.EPSILON;
  return {
    transform: { ...candidate, status: passed ? 'confirmed' : 'unconfirmed' },
    verification: { actual, expected, errorMm, passed },
  };
}

type DwgDimension={lengthMm:number;start?:Point;end?:Point};
/** The scale a DWG layout was plotted at, checked against the longest dimension measured in the DWG itself. */
export function dwgCalibration(source:CalibrationSource,cad:{scale:number;dimensions:readonly DwgDimension[]}):FloorCalibrationInput|null{
  for(const {start,end,lengthMm} of [...cad.dimensions].sort((a,b)=>b.lengthMm-a.lengthMm)){
    if(!start||!end)continue;
    const dx=end.x-start.x,dy=end.y-start.y,drawn=Math.hypot(dx,dy);
    if(!drawn)continue;
    const input:FloorCalibrationInput={method:'printed',scaleText:'1:'+cad.scale,sheetAnchor:start,worldAnchor:{x:0,y:0},rotationDegrees:0,handedness:-1,
      check:{sheet:end,expected:{x:lengthMm*dx/drawn,y:-lengthMm*dy/drawn}}};
    // The longest dimension decides. A shorter one that happens to fit proves less.
    try{return verifyFloorCalibration(source,input).verification.passed?input:null}catch{return null}
  }
  return null;
}
