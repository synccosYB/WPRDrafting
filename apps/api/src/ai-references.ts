import { createHash } from 'node:crypto';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { Detection, ReferenceScope } from '../../../src/domain/ai-drafting.ts';
import type { Database } from './db.ts';
import { renderPlanPage } from './plan-pdf.ts';
import type { PlanStorage } from './plan-storage.ts';
import { planFiles, planSets, planSheets } from './schema.ts';

type Connection = Database | Parameters<Parameters<Database['transaction']>[0]>[0];
export const maxAiReferences = 12;
export const maxAiImageBytes = 5 * 1024 * 1024;
const maxAnalysisImageBytes = 24 * 1024 * 1024;

function referencePriority(sheet: { file: string; number: string | null; title: string | null; purpose: string }) {
  const plumbing = /\bplumbing\b/i.test(`${sheet.title ?? ''} ${sheet.file}`) ||
    /^(?:P|PL|PLBG)[\s.-]*\d/i.test(sheet.number ?? '') || /\bpl\s*[-.]?\.pdf$/i.test(sheet.file);
  const schedule = sheet.purpose === 'schedule' || /\bschedules?\b/i.test(sheet.title ?? '');
  if (plumbing && (schedule || sheet.purpose === 'floor_plan')) return 0;
  if (schedule || plumbing) return 1;
  if (sheet.purpose === 'floor_plan') return 2;
  return sheet.purpose === 'cover' ? 4 : 3;
}

export async function getAiReferenceScope(db: Connection, projectId: string, primaryId: string): Promise<ReferenceScope> {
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
  rows.sort((a, b) => referencePriority(a) - referencePriority(b));
  const fingerprint = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return {
    total: rows.length, fingerprint,
    sheets: rows.slice(0, maxAiReferences).map(({ id, setId, page, file, number, title, storageKey, checksum }) => ({
      id, setId, page, label: [file, `Page ${page}`, number, title].filter(Boolean).join(' · '), storageKey, checksum,
    })),
  };
}

export async function loadAiReferences(storage: PlanStorage, projectId: string, scope: ReferenceScope | undefined,
  primary: { key: string; checksum: string; bytes: Buffer; imageSize: number }) {
  const sheets = scope?.sheets ?? [];
  const entries = sheets.map((sheet, index) => ({
    reference: `R${index + 1}`, label: sheet.label,
    href: `/projects/${projectId}/plans?set=${sheet.setId}&page=${sheet.page}`, sent: false,
  }));
  const inputs = new Map<string, { reference: string; label: string; image: Buffer }>();
  let remaining = maxAnalysisImageBytes - primary.imageSize;
  let source: { key: string; checksum: string; bytes: Buffer | null } | undefined;
  // Preserve reference priority when filling the image budget. Keep at most one additional PDF in memory.
  for (const [index, sheet] of sheets.entries()) {
    if (remaining <= 0) break;
    const entry = entries[index]!;
    try {
      if (sheet.storageKey === primary.key && sheet.checksum === primary.checksum) {
        source = primary;
      } else if (source?.key !== sheet.storageKey || source.checksum !== sheet.checksum) {
        const bytes = await storage.read(sheet.storageKey);
        source = { key: sheet.storageKey, checksum: sheet.checksum,
          bytes: bytes && createHash('sha256').update(bytes).digest('hex') === sheet.checksum ? bytes : null };
      }
      if (!source?.bytes) continue;
      const image = await renderPlanPage(source.bytes, sheet.page, 1800);
      if (image.length > maxAiImageBytes || image.length > remaining) continue;
      remaining -= image.length;
      entry.sent = true;
      inputs.set(entry.reference, { reference: entry.reference, label: entry.label, image });
    } catch {
      // One unavailable reference does not prevent review of the primary sheet.
    }
  }
  const coverage: NonNullable<Detection['references']> = { selected: scope?.total ?? 0, sheets: entries };
  return { coverage, inputs };
}
