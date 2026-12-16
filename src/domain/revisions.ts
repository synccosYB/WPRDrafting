import { worldPoint } from './calibration.ts';
import type { Calibration, Point } from './calibration.ts';

export type DrawingObject = Readonly<{
  id: string;
  kind: 'pipe' | 'duct' | 'fixture' | 'head' | 'note';
  discipline: 'Plumbing' | 'Mechanical' | 'Sprinkler' | 'Electrical' | 'BIM';
  points: readonly Point[];
  label?: string;
  material?: string;
  nominalSize?: string;
}>;

export type Underlay = Readonly<{ visible: boolean; opacity: number }>;

export type Edit =
  | { type: 'add' | 'replace'; object: DrawingObject }
  | { type: 'delete'; id: string }
  | { type: 'underlay'; value: Underlay }
  | { type: 'calibration'; value: Calibration };

export type Mapping = Readonly<{
  version: number;
  sourcePageId: string | null;
  sourceVersion: number | null;
  sourceChecksum: string | null;
}>;

export type Revision = Readonly<{
  number: number;
  mappingVersion: number;
  sourceChecksum: string | null;
  plotVersionId?: string | null;
  riserDraftId?: string | null;
  objects: readonly DrawingObject[];
  underlay: Underlay;
  transform: Calibration | null;
}>;

export class RevisionConflict extends Error {}

export function buildRevision(
  previous: Revision | null,
  mapping: Mapping,
  request: Readonly<{ baseRevision: number; mappingVersion: number; edits: readonly Edit[] }>,
): Revision {
  const current = previous?.number ?? 0;
  if (current !== request.baseRevision) {
    throw new RevisionConflict(`This floor was saved as revision ${current} while you were editing revision ${request.baseRevision}. Reload to continue; your edits were not saved.`);
  }
  if (mapping.version !== request.mappingVersion) {
    throw new RevisionConflict('The linked plan page changed. Reload the floor before saving your edits.');
  }
  if (request.edits.length === 0) throw new RangeError('Make an edit before saving a revision');

  const objects = new Map(structuredClone(previous?.objects ?? []).map((object) => [object.id, object]));
  let underlay = structuredClone(previous?.underlay ?? { visible: true, opacity: 0.35 });
  let transform = previous?.mappingVersion === mapping.version ? structuredClone(previous.transform) : null;
  for (const edit of request.edits) {
    switch (edit.type) {
      case 'add':
      case 'replace': {
        const exists = objects.has(edit.object.id);
        if (!edit.object.id || exists !== (edit.type === 'replace')) {
          throw new RangeError('Drawing object ID does not match the requested edit');
        }
        objects.set(edit.object.id, { ...edit.object, points: edit.object.points.map(worldPoint) });
        break;
      }
      case 'delete':
        if (!objects.delete(edit.id)) throw new RangeError('Drawing object to delete was not found');
        break;
      case 'underlay':
        if (!Number.isFinite(edit.value.opacity) || edit.value.opacity < 0 || edit.value.opacity > 1) {
          throw new RangeError('Underlay opacity must be between zero and one');
        }
        underlay = { ...edit.value };
        break;
      case 'calibration':
        if (edit.value.sourcePageId !== mapping.sourcePageId || edit.value.sourceVersion !== mapping.sourceVersion) {
          throw new RevisionConflict('Calibration is for a different plan page version. Reload and calibrate the current page.');
        }
        transform = { ...edit.value, origin: worldPoint(edit.value.origin) };
        break;
    }
  }

  return {
    number: current + 1,
    mappingVersion: mapping.version,
    sourceChecksum: mapping.sourceChecksum,
    objects: [...objects.values()],
    underlay,
    transform,
  };
}
