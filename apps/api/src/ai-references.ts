import { createHash } from 'node:crypto';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { ReferenceScope } from '../../../src/domain/ai-drafting.ts';
import type { Database } from './db.ts';
import { renderAiPages } from './ai-pdf-renderer.ts';
import type { PlanStorage } from './plan-storage.ts';
import { planFiles, planSets, planSheets } from './schema.ts';

type Connection = Database | Parameters<Parameters<Database['transaction']>[0]>[0];
export const aiReferencesPerBatch = 4;
export const maxAiImageBytes = 5 * 1024 * 1024;
const maxAnalysisImageBytes = 24 * 1024 * 1024;

const writtenStoreys = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

function storeys(label: string) {
  return Array.from(label.toLowerCase().matchAll(
    /\b(\d+)(?:st|nd|rd|th)\b|\b(?:floor|level)\s+(\d+)\b|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/g,
  ), ([, ordinal, afterLevel, written]) => ordinal ?? afterLevel ?? String(writtenStoreys.indexOf(written!) + 1));
}

function referencePriority(sheet: { file: string; number: string | null; title: string | null; purpose: string }, storey?: string) {
  const plumbing = /\bplumbing\b/i.test(`${sheet.title ?? ''} ${sheet.file}`) ||
    /^(?:P|PL|PLBG)[\s.-]*\d/i.test(sheet.number ?? '') || /\bpl\s*[-.]?\.pdf$/i.test(sheet.file);
  const schedule = sheet.purpose === 'schedule' || /\bschedules?\b/i.test(sheet.title ?? '');
  const sameStorey = storey && storeys(sheet.title ?? '').includes(storey);
  if (plumbing && (schedule || sameStorey)) return 0;
  if (!plumbing && sameStorey && sheet.purpose === 'floor_plan') return 1;
  if (plumbing && sheet.purpose === 'floor_plan') return 2;
  if (schedule || plumbing) return 3;
  if (sheet.purpose === 'floor_plan') return 4;
  return sheet.purpose === 'cover' ? 6 : 5;
}

export async function getAiReferenceScope(db: Connection, projectId: string, primaryId: string,
  floorLabel: string): Promise<ReferenceScope> {
  const rows = await db.select({
    id: planSheets.id, setId: planSets.id, page: planSheets.page,
    file: planFiles.name, number: planSheets.sheetNumber, title: planSheets.title, purpose: planSheets.purpose,
    storageKey: planFiles.storageKey, checksum: planFiles.sha256,
    indexVersion: planSets.indexVersion, reviewVersion: planSheets.reviewVersion,
  }).from(planSheets).innerJoin(planSets, eq(planSets.id, planSheets.planSetId))
    .innerJoin(planFiles, eq(planFiles.id, planSets.fileId))
    .where(and(eq(planSets.projectId, projectId), eq(planFiles.projectId, projectId),
      eq(planSheets.excludedFromDrafting, false), ne(planSheets.id, primaryId)))
    .orderBy(asc(planFiles.name), asc(planSets.id), asc(planSheets.page));
  const [storey] = storeys(floorLabel);
  rows.sort((a, b) => referencePriority(a, storey) - referencePriority(b, storey));
  const fingerprint = createHash('sha256').update('reference-batches-v1').update(JSON.stringify(rows)).digest('hex');
  return {
    total: rows.length, fingerprint,
    sheets: rows.map(({ id, setId, page, file, number, title, storageKey, checksum }) => ({
      id, setId, page, label: [file, `Page ${page}`, number, title].filter(Boolean).join(' · '), storageKey, checksum,
    })),
  };
}

export function batchReferenceEntries(projectId: string, sheets: ReferenceScope['sheets'], offset: number) {
  return sheets.map((sheet, index) => ({
    reference: `R${offset + index + 1}`, label: sheet.label,
    href: `/projects/${projectId}/plans?set=${sheet.setId}&page=${sheet.page}`, sent: false,
  }));
}

export async function loadAiReferences(storage: PlanStorage, sheets: ReferenceScope['sheets'],
  entries: ReturnType<typeof batchReferenceEntries>, primaryImageSize: number) {
  const inputs = new Map<string, { reference: string; label: string; image: Buffer }>();
  let remaining = maxAnalysisImageBytes - primaryImageSize;
  const groups = new Map<string, { checksum: string; pages: Map<number, typeof entries[number]> }>();
  for (const [i, sheet] of sheets.entries()) {
    const group = groups.get(sheet.storageKey) ?? { checksum: sheet.checksum, pages: new Map() };
    groups.set(sheet.storageKey, group);
    group.pages.set(sheet.page, entries[i]!);
  }
  for (const [key, { checksum, pages }] of groups) {
    if (remaining <= 0) break;
    try {
      const bytes = await storage.read(key);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== checksum) continue;
      for (const { number, image } of await renderAiPages({ bytes, pages: [...pages.keys()], width: 1550 })) {
        if (!image || image.length > maxAiImageBytes || image.length > remaining) continue;
        remaining -= image.length;
        const entry = pages.get(number)!;
        entry.sent = true;
        inputs.set(entry.reference, { reference: entry.reference, label: entry.label, image });
      }
    } catch {
      // One unavailable reference does not prevent review of the primary sheet.
    }
  }
  const orderedInputs = new Map(entries.flatMap(({ reference, sent }) => sent ? [[reference, inputs.get(reference)!]] : []));
  return orderedInputs;
}
