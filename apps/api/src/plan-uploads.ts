import { and, eq, sql } from 'drizzle-orm';
import { planChunkBytes } from '../../../src/domain/plan-sheets.ts';
import { RequestError } from './accounts.ts';
import type { Database } from './db.ts';
import { convertDwg, verifyCadPreview } from './plan-dwg.ts';
import { digest } from './password.ts';
import { indexPlanPdf, PlanPdfError } from './plan-pdf.ts';
import type { PlanStorage } from './plan-storage.ts';
import { planFiles, planSets, planSheets, planUploadChunks, planUploads } from './schema.ts';

type UploadIdentity = { requestId: string; projectId: string; actorId: string };
export type UploadState = { received: number; total: number; planSetId: string | null };
type Chunk = UploadIdentity & { name: string; total: number; offset: number; data: Buffer };
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

function uploadScope({ requestId, projectId, actorId }: UploadIdentity) {
  return and(eq(planUploads.id, requestId), eq(planUploads.projectId, projectId), eq(planUploads.actorId, actorId));
}

function stagingKey(projectId: string, requestId: string, offset: number) {
  return `plans/staging/${projectId}/${requestId}/${offset}`;
}

function state(upload: typeof planUploads.$inferSelect): UploadState {
  return { received: upload.received, total: upload.total, planSetId: upload.planSetId };
}

function chunkPositions(total: number) {
  return Array.from({ length: Math.ceil(total / planChunkBytes) }, (_, index) => index * planChunkBytes);
}

async function findUpload(tx: Transaction, input: UploadIdentity) {
  const [upload] = await tx.select().from(planUploads).where(uploadScope(input)).for('update');
  if (!upload) throw new RequestError(404, 'Plan upload was not found. Start with the first chunk.');
  return upload;
}

export async function planUploadStatus(db: Database, input: UploadIdentity) {
  const [upload] = await db.select().from(planUploads).where(uploadScope(input));
  if (!upload) throw new RequestError(404, 'Plan upload was not found.');
  return state(upload);
}

export async function savePlanChunk(db: Database, storage: PlanStorage, chunk: Chunk): Promise<UploadState> {
  const { requestId, projectId, actorId, name, offset, total, data } = chunk;
  if (offset % planChunkBytes !== 0 || offset >= total || data.length !== Math.min(planChunkBytes, total - offset)) {
    throw new RequestError(400, 'The upload chunk size or offset is invalid.');
  }
  if (offset === 0) {
    const dwg = /\.dwg$/i.test(name);
    if (dwg && !/^AC10[0-9]{2}$/.test(data.toString('ascii', 0, 6))) {
      throw new RequestError(422, 'Choose a valid DWG drawing.');
    }
    if (!dwg && !data.subarray(0, 1024).includes('%PDF-')) {
      throw new RequestError(422, 'Choose a valid PDF plan set.');
    }
  }

  return db.transaction(async (tx) => {
    if (offset === 0) await tx.insert(planUploads).values({ id: requestId, projectId, actorId, name, total }).onConflictDoNothing();
    const upload = await findUpload(tx, chunk);
    if (upload.total !== total || upload.name !== name) throw new RequestError(409, 'This upload belongs to a different file.');
    const sha256 = digest(data);
    if (offset < upload.received) {
      const [prior] = await tx.select().from(planUploadChunks)
        .where(and(eq(planUploadChunks.uploadId, requestId), eq(planUploadChunks.offset, offset)));
      if (prior?.sha256 !== sha256) throw new RequestError(409, 'The selected file does not match the saved upload.');
      return state(upload);
    }
    if (offset !== upload.received) throw new RequestError(409, 'An earlier part is missing. Retry from the saved progress.');
    await storage.write(stagingKey(projectId, requestId, offset), data);
    await tx.insert(planUploadChunks).values({ uploadId: requestId, offset, sha256 });
    const received = offset + data.length;
    await tx.update(planUploads).set({ received }).where(uploadScope(chunk));
    return { received, total, planSetId: null };
  });
}

export async function finishPlanUpload(db: Database, storage: PlanStorage, input: UploadIdentity) {
  const { requestId, projectId, actorId } = input;
  const result = await db.transaction(async (tx) => {
    const upload = await findUpload(tx, input);
    if (upload.planSetId) return { id: upload.planSetId, cleanup: [] };
    const isDwg = /\.dwg$/i.test(upload.name);
    // Bound plotting across replicas without making existing PDF indexing wait for a DWG.
    const lock = isDwg ? 818224447 : 818224446;
    const [slot] = (await tx.execute<{ available: boolean }>(sql`select pg_try_advisory_xact_lock(${lock}) as available`)).rows;
    if (!slot?.available) throw new RequestError(409, 'A plan set is indexing. Use Try again to resume from the saved upload.');
    if (upload.received !== upload.total) throw new RequestError(409, 'Upload the remaining parts before indexing.');
    const offsets = chunkPositions(upload.total);
    const original = Buffer.alloc(upload.total);
    for (const offset of offsets) {
      const data = await storage.read(stagingKey(projectId, requestId, offset));
      if (!data || data.length !== Math.min(planChunkBytes, upload.total - offset)) {
        throw new RequestError(503, 'A saved part could not be read. Try again to finish this upload.');
      }
      data.copy(original, offset);
    }
    const inputHash = digest(original);
    const [existing] = await tx.select({ id: planSets.id }).from(planFiles)
      .innerJoin(planSets, eq(planSets.fileId, planFiles.id))
      .where(and(eq(planFiles.projectId, projectId), eq(isDwg ? planFiles.dwgSha256 : planFiles.sha256, inputHash)));

    let id = existing?.id;
    if (!id) {
      const cad = isDwg ? await convertDwg(original, inputHash) : undefined;
      const pdfBytes = cad?.bytes ?? original;
      const sha256 = digest(pdfBytes);
      const sheets = await indexPlanPdf(pdfBytes).catch((error: unknown) => {
        if (error instanceof PlanPdfError) throw new RequestError(422, error.message);
        throw error;
      });
      if (cad) verifyCadPreview(cad.sheets,sheets);
      const storageKey = `plans/projects/${projectId}/${cad ? 'cad/' + inputHash + '/' : ''}${sha256}.pdf`;
      if (cad) await storage.write(`plans/projects/${projectId}/cad/${inputHash}.dwg`, original);
      await storage.write(storageKey, pdfBytes);
      const [file] = await tx.insert(planFiles).values({
        projectId, name: upload.name, sha256, storageKey, size: pdfBytes.length, uploadedBy: actorId,
        dwgSha256: cad ? inputHash : undefined, cadSheets: cad?.sheets,
      }).returning({ id: planFiles.id });
      if (!file) throw new Error('Plan file insert did not return an ID');
      const [planSet] = await tx.insert(planSets).values({
        projectId, fileId: file.id, pageCount: sheets.length,
      }).returning({ id: planSets.id });
      if (!planSet) throw new Error('Plan set insert did not return an ID');
      id = planSet.id;
      await tx.insert(planSheets).values(sheets.map((sheet) => ({ ...sheet, planSetId: id! })));
    }
    await tx.update(planUploads).set({ planSetId: id }).where(uploadScope(input));
    return { id, cleanup: offsets };
  });
  const cleanup = await Promise.allSettled(result.cleanup.map((offset) => storage.remove(stagingKey(projectId, requestId, offset))));
  return { id: result.id, cleanupFailures: cleanup.filter((entry) => entry.status === 'rejected').length };
}
