import { buildingView } from './building-model.ts';
import type { Calibration } from './calibration.ts';
import { gridToleranceMm } from './grid-alignment.ts';
import type { GridEvidence } from './grid-alignment.ts';
import type { Mapping, Revision } from './revisions.ts';

export type SavedBuildingFloor = Readonly<{
  floorId: string;
  name: string;
  mapping: Mapping;
  revision: Revision | null;
  calibration: Readonly<{
    id: number;
    mappingVersion: number;
    sourcePageId: string;
    transform: Calibration;
    verification: { passed: boolean; errorMm: number };
    gridEvidence: GridEvidence | null;
  }> | null;
}>;
export type BuildingGrid = Readonly<{ referenceFloorId: string; referenceCalibrationId: number }>;
export type BuildingFloorStatus = 'no-revision' | 'stale-revision' | 'unregistered' | 'registered';

function sameTransform(a: Calibration, b: Calibration) {
  return a.status === 'confirmed' && b.status === 'confirmed' &&
    a.sourcePageId === b.sourcePageId && a.sourceVersion === b.sourceVersion &&
    a.scale === b.scale && a.rotation === b.rotation && a.handedness === b.handedness &&
    a.origin.x === b.origin.x && a.origin.y === b.origin.y;
}

function currentCalibration(floor: SavedBuildingFloor) {
  const { mapping, calibration: c } = floor;
  return !!c && Boolean(mapping.sourceChecksum) && c.mappingVersion === mapping.version &&
    c.sourcePageId === mapping.sourcePageId && c.transform.sourcePageId === mapping.sourcePageId &&
    c.transform.sourceVersion === mapping.sourceVersion && c.transform.status === 'confirmed' &&
    c.verification.passed && Number.isFinite(c.verification.errorMm) &&
    c.verification.errorMm >= 0 && c.verification.errorMm <= gridToleranceMm;
}

function currentRevision(floor: SavedBuildingFloor) {
  const { mapping, revision: r } = floor;
  return !!r && r.mappingVersion === mapping.version && r.sourceChecksum === mapping.sourceChecksum &&
    (!r.transform || (r.transform.sourcePageId === mapping.sourcePageId && r.transform.sourceVersion === mapping.sourceVersion));
}

export function onGrid(floor: SavedBuildingFloor, grid: BuildingGrid) {
  const c = floor.calibration;
  if (!c || !currentCalibration(floor)) return false;
  if (floor.floorId === grid.referenceFloorId) return c.id === grid.referenceCalibrationId;
  const evidence = c.gridEvidence;
  return Boolean(evidence && evidence.rootCalibrationId === grid.referenceCalibrationId &&
    evidence.matches.length === 3 && evidence.errorsMm.length === 3 &&
    evidence.errorsMm.every(e => Number.isFinite(e) && e >= 0 && e <= gridToleranceMm));
}

// A snapshot of saved floor revisions. The existing grid calibration directly
// yields building XY; applying the sheet transform again would move the drawing.
// Missing height evidence deliberately stays null. This is never an editable
// copy of a plan, nor a certification of construction readiness.
export function savedBuildingSnapshot(projectId: string, grid: BuildingGrid | null, floors: readonly SavedBuildingFloor[]) {
  if (!projectId || new Set(floors.map(f => f.floorId)).size !== floors.length || floors.some(f => !f.floorId))
    throw new RangeError('Missing or duplicate building floor ID');
  const root = grid && floors.find(f => f.floorId === grid.referenceFloorId);
  const registeredGrid = Boolean(grid && root && onGrid(root, grid));
  const gridStatus = !grid ? 'not-configured' as const : registeredGrid ? 'confirmed' as const : 'stale' as const;
  const rows = floors.map(floor => {
    const { floorId, name, mapping, revision, calibration } = floor;
    let status: BuildingFloorStatus = !revision ? 'no-revision' : currentRevision(floor) ? 'unregistered' : 'stale-revision';
    if (status === 'unregistered' && grid && registeredGrid && revision?.transform && calibration &&
      onGrid(floor, grid) && sameTransform(revision.transform, calibration.transform)) status = 'registered';
    const objects = revision && (status === 'registered' || status === 'unregistered')
      ? buildingView(projectId, [{ floorId, mapping, revision,
        registration: status === 'registered' ? { origin: { x: 0, y: 0 }, rotationRadians: 0, floorElevationMm: null } : null,
        offsetsRevision: null, offsets: new Map() }]) : [];
    return { floorId, name, status, revisionNumber: revision?.number ?? null, mappingVersion: mapping.version,
      sourceChecksum: mapping.sourceChecksum, calibrationId: calibration?.id ?? null,
      objectCount: revision?.objects.length ?? 0, unresolvedElevationCount: revision?.objects.length ?? 0, objects };
  });
  const snapshotKey = JSON.stringify([projectId, grid?.referenceCalibrationId ?? null,
    [...rows].sort((a, b) => a.floorId.localeCompare(b.floorId)).map(r =>
      [r.floorId, r.revisionNumber, r.mappingVersion, r.sourceChecksum, r.calibrationId, r.status])]);
  return { projectId, gridStatus, snapshotKey, floors: rows };
}
export type SavedBuildingSnapshot = ReturnType<typeof savedBuildingSnapshot>;
