import { isDeepStrictEqual } from 'node:util';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { RequestError } from './accounts.ts';
import type { Database } from './db.ts';
import { digest } from './password.ts';
import { convertDwg, verifyCadPreview } from './plan-dwg.ts';
import { indexPlanPdf } from './plan-pdf.ts';
import type { PlanStorage } from './plan-storage.ts';
import { planFiles, planPlotVersions, planSets, planSheets } from './schema.ts';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Reader = Database | Transaction;
type PlanFile = typeof planFiles.$inferSelect;
export const cadRendererVersion = 'paper-mask-v1';

export async function latestPlot(db: Reader, fileId: string) {
  const [plot] = await db.select().from(planPlotVersions).where(eq(planPlotVersions.fileId, fileId))
    .orderBy(desc(planPlotVersions.createdAt), desc(planPlotVersions.id)).limit(1);
  return plot ?? null;
}

// Undefined means the current plot; null means the immutable original upload.
export async function planPlot(db: Reader, file: PlanFile, plotId?: string | null) {
  if (plotId === null) return { id: null, sha256: file.sha256, storageKey: file.storageKey };
  if (plotId === undefined) {
    const current = await latestPlot(db, file.id);
    return current ?? { id: null, sha256: file.sha256, storageKey: file.storageKey };
  }
  const [plot] = await db.select().from(planPlotVersions).where(and(
    eq(planPlotVersions.fileId, file.id), eq(planPlotVersions.id, plotId),
  ));
  if (!plot) throw new RequestError(404, 'The requested CAD plot version was not found.');
  return plot;
}

export async function regenerateDwgPlot(db: Database, storage: PlanStorage,
  input: { projectId: string; setId: string; actorId: string }, render = convertDwg) {
  return db.transaction(async (tx) => {
    const [set] = await tx.select({ plan: planSets, file: planFiles }).from(planSets)
      .innerJoin(planFiles, eq(planFiles.id, planSets.fileId))
      .where(and(eq(planSets.id, input.setId), eq(planSets.projectId, input.projectId),
        eq(planFiles.projectId, input.projectId))).for('update', { of: planFiles });
    if (!set) throw new RequestError(404, 'Plan set was not found.');
    const { file, plan } = set;
    if (!file.dwgSha256 || !file.cadSheets) throw new RequestError(422, 'Only original DWG plan sets can be regenerated.');
    const [existing] = await tx.select().from(planPlotVersions).where(and(eq(planPlotVersions.fileId, file.id),
      eq(planPlotVersions.rendererVersion, cadRendererVersion)));
    if (existing) return { plotVersionId: existing.id, created: false };
    // Share the import lock: only one CAD plot can be generated across replicas at once.
    const [slot] = (await tx.execute<{ available: boolean }>(sql`select pg_try_advisory_xact_lock(818224447) as available`)).rows;
    if (!slot?.available) throw new RequestError(409, 'A CAD plot is being generated. Try again.');
    const original = await storage.read(`plans/projects/${input.projectId}/cad/${file.dwgSha256}.dwg`);
    if (!original || digest(original) !== file.dwgSha256) throw new RequestError(503, 'The original DWG is unavailable or failed its checksum.');
    const regenerated = await render(original, file.dwgSha256);
    if (!isDeepStrictEqual(regenerated.sheets, file.cadSheets)) {
      throw new RequestError(409, 'CAD layout, scale or native dimensions changed. The existing source and revisions were preserved.');
    }
    const [indexed, sheets] = await Promise.all([
      indexPlanPdf(regenerated.bytes),
      tx.select().from(planSheets).where(eq(planSheets.planSetId, plan.id)).orderBy(asc(planSheets.page)),
    ]);
    verifyCadPreview(regenerated.sheets,indexed);
    if (indexed.length !== plan.pageCount || indexed.length !== sheets.length || indexed.some((page, index) =>
      page.page !== sheets[index]!.page || Math.abs(page.widthPoints - sheets[index]!.widthPoints) > 0.001 ||
      Math.abs(page.heightPoints - sheets[index]!.heightPoints) > 0.001)) {
      throw new RequestError(409, 'Plot page size or order changed. The existing source and revisions were preserved.');
    }
    const sha256 = digest(regenerated.bytes);
    const storageKey = `plans/projects/${input.projectId}/cad/${file.dwgSha256}/${sha256}.pdf`;
    if (sha256 !== file.sha256) await storage.write(storageKey, regenerated.bytes);
    const [version] = await tx.insert(planPlotVersions).values({
      fileId: file.id, sha256, storageKey, generatedBy: input.actorId, rendererVersion: cadRendererVersion,
    }).returning({ id: planPlotVersions.id });
    if (!version) throw new Error('Plot version was not recorded.');
    return { plotVersionId: version.id, created: true };
  });
}
