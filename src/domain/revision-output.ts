import type { Layout, RiserDraft } from './risers.ts';
import { isLine } from './drawing.ts';
import type { DraftSession } from './drawing.ts';
import type { RevisionReview, ReviewStatus } from './review.ts';
import type { DrawingObject, Revision } from './revisions.ts';

export type RevisionSummary = {
  number: number;
  savedBy: string;
  createdAt: string;
  objectCount: number;
  calibrated: boolean;
  reviewStatus: ReviewStatus;
};

export type TakeoffRow = {
  discipline: DrawingObject['discipline'];
  kind: DrawingObject['kind'];
  material: string;
  nominalSize: string;
  description: string;
  count: number;
  lengthMm: number | null;
};

export type RevisionOutput = {
  revision: Revision;
  riserSnapshot?: { version:number; layout:Layout; draft:RiserDraft };
  savedBy: string;
  createdAt: string;
  review: RevisionReview;
  source: DraftSession['source'];
  takeoff: TakeoffRow[];
  projectName: string;
  floorName: string;
  sheetNumber: string | null;
};

export type RevisionChange = { kind: 'added' | 'changed' | 'removed'; object: DrawingObject };

export function compareRevisions(before: readonly DrawingObject[], after: readonly DrawingObject[]): RevisionChange[] {
  const previous = new Map(before.map((object) => [object.id, object]));
  const changes: RevisionChange[] = [];
  for (const object of after) {
    const original = previous.get(object.id);
    previous.delete(object.id);
    if (!original) changes.push({ kind: 'added', object });
    else if (object.kind !== original.kind || object.discipline !== original.discipline ||
      object.label !== original.label || object.material !== original.material || object.nominalSize !== original.nominalSize ||
      object.points.length !== original.points.length || object.points.some((point, index) =>
        point.x !== original.points[index]?.x || point.y !== original.points[index]?.y)) {
      changes.push({ kind: 'changed', object });
    }
  }
  for (const object of previous.values()) changes.push({ kind: 'removed', object });
  return changes;
}

export function materialTakeoff(revision: Revision): TakeoffRow[] {
  const groups = new Map<string, TakeoffRow>();
  for (const object of revision.objects) {
    if (object.kind === 'note') continue;
    const entry = {
      discipline: object.discipline, kind: object.kind, material: object.material ?? '',
      nominalSize: object.nominalSize ?? '', description: object.label ?? '',
    };
    const key = JSON.stringify(entry);
    const row = groups.get(key) ?? {
      ...entry, count: 0, lengthMm: revision.transform?.status === 'confirmed' && isLine(object.kind) ? 0 : null,
    };
    row.count++;
    if (row.lengthMm !== null) {
      for (let index = 1; index < object.points.length; index++) {
        const a = object.points[index - 1]!;
        const b = object.points[index]!;
        row.lengthMm += Math.hypot(b.x - a.x, b.y - a.y);
      }
    }
    groups.set(key, row);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([, row]) => row);
}

function csvRows(headers: string, rows: readonly (readonly (string | number)[])[]): string {
  function cell(value: string | number) {
    if (typeof value === 'number') return String(value);
    const text = /^[\s\uFEFF]*[=+@-]/.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return [headers, ...rows.map((row) => row.map(cell).join(','))].join('\r\n') + '\r\n';
}

const takeoffColumns = 'Discipline,Kind,Material,Nominal size,Description,Count,Length (mm)';
function takeoffCells(row: TakeoffRow) {
  return [row.discipline, row.kind, row.material, row.nominalSize, row.description, row.count,
    row.lengthMm === null ? '' : row.lengthMm.toFixed(2)];
}

export function takeoffCsv(rows: readonly TakeoffRow[]): string {
  return csvRows(takeoffColumns, rows.map(takeoffCells));
}

export const maximumExportSheets = 25;

export function drawingSetTakeoff(sheets: readonly {
  floorName: string; sheetNumber: string | null; revision: number; rows: TakeoffRow[];
}[]): string {
  return csvRows('Floor,Sheet,Revision,' + takeoffColumns, sheets.flatMap(({ floorName, sheetNumber, revision, rows }) =>
    rows.map((row) => [floorName, sheetNumber ?? '', revision, ...takeoffCells(row)])));
}
