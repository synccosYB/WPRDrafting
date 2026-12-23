import { acceptanceToleranceMm } from './plan-acceptance.ts';
import { sheetToWorldRaw, worldPoint } from './calibration.ts';
import type { Calibration, Point } from './calibration.ts';
import { floorCalibrationTransform } from './floor-setup.ts';
import type { CalibrationSource, FloorCalibrationInput, VerifiedCalibration } from './floor-setup.ts';

export const gridToleranceMm = acceptanceToleranceMm;
export type GridMatch = { reference: Point; target: Point };
export type GridEvidence = { referenceFloorId: string; referenceCalibrationId: number; rootCalibrationId: number; matches: GridMatch[]; errorsMm: number[] };
export type GridResult = VerifiedCalibration & { inputs: FloorCalibrationInput; errorsMm: number[] };

function distance(a: Point, b: Point) { return Math.hypot(a.x - b.x, a.y - b.y); }
function inBounds(p: Point, s: CalibrationSource) {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= s.widthPoints && p.y >= 0 && p.y <= s.heightPoints;
}
function height(a: Point, b: Point, c: Point) {
  return Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x))/distance(a,b);
}
export function alignGrid(reference: Calibration, referenceSource: CalibrationSource, source: CalibrationSource, matches: GridMatch[], printedScale?: number): GridResult {
  if (reference.status !== 'confirmed' || reference.sourcePageId !== referenceSource.sourcePageId || reference.sourceVersion !== referenceSource.sourceVersion) throw new RangeError('Reference calibration is not current.');
  if (matches.length !== 3 || matches.some(p => !inBounds(p.reference, referenceSource) || !inBounds(p.target, source))) throw new RangeError('Enter three matching points on both sheets.');
  const [a,b,c] = matches as [GridMatch, GridMatch, GridMatch];
  const [wa,wb,wc] = [a,b,c].map(p => worldPoint(sheetToWorldRaw(p.reference, reference))) as [Point,Point,Point];
  if (distance(wa,wb) < 100 || height(wa,wb,wc) < 100 || distance(a.target,b.target) < 1 || height(a.target,b.target,c.target) < 1) throw new RangeError('Select widely spaced non-collinear building points.');
  const hand = reference.handedness;
  const rotation = Math.atan2(wb.y-wa.y,wb.x-wa.x)-Math.atan2((b.target.y-a.target.y)*hand,b.target.x-a.target.x);
  const common = { sheetAnchor:a.target, worldAnchor:wa, rotationDegrees:rotation*180/Math.PI, handedness:hand, check:{sheet:c.target,expected:wc} };
  const inputs: FloorCalibrationInput = printedScale ? {...common,method:'printed',scaleText:'1:'+printedScale} : {...common,method:'distance',sheetEnd:b.target,distanceMm:distance(wa,wb)};
  const transform = floorCalibrationTransform(source,inputs);
  const errorsMm = [a,b,c].map((p,i)=>distance(sheetToWorldRaw(p.target,transform),[wa,wb,wc][i]!));
  const passed = errorsMm.every(e=>e <= gridToleranceMm);
  return {inputs, transform:{...transform,status:passed?'confirmed':'unconfirmed'},verification:{actual:worldPoint(sheetToWorldRaw(c.target,transform)),expected:wc,errorMm:Math.max(...errorsMm),passed},errorsMm};
}

// The selected reference may change. The original coordinate frame stays fixed.
type Member = { id:number; gridEvidence:GridEvidence|null };
export function gridFrame(c:Member) { return c.gridEvidence?.rootCalibrationId ?? c.id; }
export function inFrame(c:Member, frame:number) {
  const e=c.gridEvidence;
  return gridFrame(c)===frame && (!e || (e.matches.length===3 && e.errorsMm.length===3 &&
    e.errorsMm.every(n=>n>=0 && n<=gridToleranceMm)));
}
