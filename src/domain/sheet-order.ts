import type { SheetPurpose } from './plan-sheets.ts';

const unknownLevel = 10001;
const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });

/** Presentation order only. Unknown levels are never inferred from sheet numbers. */
export function levelOrder(value: string | null | undefined): number {
  const label = value?.trim().toUpperCase() ?? '';
  if (!label) return unknownLevel;
  if (/\b(?:SUB[ -]?CELLAR|SUB[ -]?BASEMENT)\b/.test(label)) return -1000;
  const basement = /\b(?:BASEMENT|B)\s*([1-9]\d?)\b/.exec(label);
  if (basement) return -10 * Number(basement[1]);
  if (/\b(?:CELLAR|BASEMENT)\b/.test(label)) return -10;
  if (/\b(?:ROOF|ROOFTOP)\b/.test(label)) return 10000;
  if (/\b(?:PENTHOUSE|PH)\b/.test(label)) return 9999;
  if (/^(?:GROUND|GRADE|STREET)$/.test(label) || /\b(?:GROUND|GRADE|STREET)\s+(?:FLOOR|LEVEL|LVL|FLR)\b/.test(label)) return 0;
  if (/\bMEZZ(?:ANINE)?\b/.test(label)) return 0.5;
  const prefix = /\b(?:FLOOR|LEVEL|LVL|FLR)\s*([0-9]{1,3})(?:ST|ND|RD|TH)?\b/.exec(label);
  const suffix = /\b([0-9]{1,3})(?:ST|ND|RD|TH)?(?:\s*(?:[-–]|TO)\s*[0-9]{1,3}(?:ST|ND|RD|TH)?)?\s*(?:FLOOR|LEVEL|LVL|FLR)\b/.exec(label)
    ?? /^([0-9]{1,3})(?:ST|ND|RD|TH)(?:\s*(?:[-–]|TO)\s*[0-9]{1,3}(?:ST|ND|RD|TH)?)?$/.exec(label);
  const numbered = /\b([0-9]{1,3})\s*(?:FLOOR|LEVEL|LVL|FLR)\b/.exec(label);
  const range = /^([0-9]{1,3})(?:\s*(?:[-–]|TO)\s*[0-9]{1,3})?$/.exec(label);
  const match = prefix ?? suffix ?? numbered ?? range;
  if (match) return Number(match[1]);
  const words = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH', 'NINTH', 'TENTH'];
  const wordIndex = words.findIndex((word) => new RegExp(`\\b${word}\\s*(?:FLOOR|LEVEL|LVL|FLR)\\b`).test(label));
  return wordIndex >= 0 ? wordIndex + 1 : unknownLevel;
}

const groups = [
  ['floor_plan', 'Floor plans'], ['reflected_ceiling', 'Reflected ceiling plans'],
  ['section', 'Sections'], ['detail', 'Details'], ['schedule', 'Schedules'],
  ['cover', 'Cover sheets'], ['other', 'Other sheets'], ['unknown', 'Unclassified sheets'],
  ['mixed', 'Multi-purpose plan sets'],
] as const;
export type SheetGroup = (typeof groups)[number][0];
export type SheetOrder = { group: SheetGroup; level: number };
export type SheetOrderInput = { purpose: SheetPurpose; floorRange: string | null; title: string | null; sheetNumber: string | null; page: number };

function sheetOrder(sheet: SheetOrderInput): SheetOrder {
  const group = sheet.purpose;
  if (group !== 'floor_plan' && group !== 'reflected_ceiling') return { group, level: unknownLevel };
  const declared = levelOrder(sheet.floorRange);
  return { group, level: declared === unknownLevel ? levelOrder(sheet.title) : declared };
}

export function compareFloorNames(a: { name: string }, b: { name: string }): number {
  return levelOrder(a.name) - levelOrder(b.name) || collator.compare(a.name, b.name);
}

export function planSetOrder(sheets: readonly SheetOrderInput[]): SheetOrder {
  const ordered = sheets.map(sheetOrder);
  const first = ordered[0];
  if (!first) return { group: 'unknown', level: unknownLevel };
  const group = first.group;
  if (ordered.some((entry) => entry.group !== group)) return { group: 'mixed', level: unknownLevel };
  return { group, level: Math.min(...ordered.map((entry) => entry.level)) };
}

export function groupedSheets<T extends SheetOrderInput>(sheets: readonly T[]) {
  const entries = sheets.map((sheet) => ({ sheet, order: sheetOrder(sheet) }));
  return groups.flatMap(([group, label]) => {
    const items = entries.filter((entry) => entry.order.group === group)
      .sort((a, b) => a.order.level - b.order.level || collator.compare(a.sheet.sheetNumber ?? '', b.sheet.sheetNumber ?? '') || a.sheet.page - b.sheet.page)
      .map((entry) => entry.sheet);
    return items.length ? [{ group, label, items }] : [];
  });
}

export function groupedPlanSets<T extends { id: string; name: string; organization: SheetOrder }>(sets: readonly T[]) {
  return groups.flatMap(([group, label]) => {
    const items = sets.filter((set) => set.organization.group === group)
      .sort((a, b) => a.organization.level - b.organization.level || collator.compare(a.name, b.name) || collator.compare(a.id, b.id));
    return items.length ? [{ group, label, items }] : [];
  });
}
