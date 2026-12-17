import { quantizeMm, worldPoint } from './calibration.ts';
import type { Point } from './calibration.ts';
import { RevisionConflict } from './revisions.ts';
import type { Revision, Mapping } from './revisions.ts';

// Floor objects already use calibrated millimetres. This is the separate
// registration from those floor coordinates into the building grid.
export type Registration = Readonly<{
  origin: Point;
  rotationRadians: number;
  floorElevationMm: number | null;
}>;

export type BuildingFloor = Readonly<{
  floorId: string;
  mapping: Mapping;
  revision: Revision;
  registration: Registration | null;
  // One vertical offset per vertex. Missing data is deliberately not zero.
  offsetsRevision: number | null;
  offsets: ReadonlyMap<string, readonly (number | null)[]>;
}>;

export function projectPoint(p: Point, grid: Registration, offsetMm: number | null) {
  const c = Math.cos(grid.rotationRadians);
  const s = Math.sin(grid.rotationRadians);
  const xy = worldPoint({
    x: grid.origin.x + p.x * c - p.y * s,
    y: grid.origin.y + p.x * s + p.y * c,
  });
  const elevation = grid.floorElevationMm;
  if (offsetMm !== null) quantizeMm(offsetMm);
  if (elevation !== null) quantizeMm(elevation);
  return { ...xy, z: elevation === null || offsetMm === null ? null : quantizeMm(elevation + offsetMm) };
}

// Derived on demand, never a second editable object store.
export function buildingView(projectId: string, floors: readonly BuildingFloor[]) {
  if (!projectId) throw new RangeError('Missing project ID');
  const seen = new Set<string>();
  return floors.flatMap(({ floorId, mapping, revision, registration, offsetsRevision, offsets }) => {
    if (!floorId || seen.has(floorId)) throw new RangeError('Missing or duplicate floor ID');
    seen.add(floorId);
    const transform = revision.transform;
    if (revision.mappingVersion !== mapping.version || revision.sourceChecksum !== mapping.sourceChecksum ||
        (transform && (transform.sourcePageId !== mapping.sourcePageId || transform.sourceVersion !== mapping.sourceVersion))) {
      throw new RevisionConflict('Floor mapping changed. Reload before projecting.');
    }
    if (offsets.size && offsetsRevision !== revision.number) {
      throw new RevisionConflict('Elevation data belongs to another drawing revision.');
    }
    const ids = new Set(revision.objects.map(o => o.id));
    if (ids.size !== revision.objects.length || ids.has('') || [...offsets.keys()].some(id => !ids.has(id))) {
      throw new RangeError('Duplicate or missing drawing object');
    }
    return revision.objects.map(object => {
      const heights = offsets.get(object.id);
      if (heights && heights.length !== object.points.length) throw new RangeError('Vertex count changed');
      const points = transform?.status === 'confirmed' && registration
        ? object.points.map((point, i) => projectPoint(point, registration, heights?.[i] ?? null))
        : null;
      return {
        key: JSON.stringify([projectId, floorId, object.id]),
        floorId, object, revisionNumber: revision.number, mappingVersion: mapping.version,
        sourceChecksum: revision.sourceChecksum, points,
        needsReview: !points?.length || points.some(p => p.z === null),
      };
    });
  });
}
