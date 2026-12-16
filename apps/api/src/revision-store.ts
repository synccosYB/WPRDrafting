import type { FixtureReview } from '../../../src/domain/ai-drafting.ts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { maxDrawingObjects, sameCalibration } from '../../../src/domain/drawing.ts';
import { buildRevision, RevisionConflict } from '../../../src/domain/revisions.ts';
import type { Edit } from '../../../src/domain/revisions.ts';
import { matchesSeedEdits, reviewedFixtures } from './ai-jobs.ts';
import type { AiRuntime } from './ai-jobs.ts';
import type { Database } from './db.ts';
import { aiDecisions, floorCalibrations, floorRevisions, floors, floorWorkingDrafts, requestReceipts } from './schema.ts';

type SaveRequest = Readonly<{
  requestId: string;
  baseRevision: number;
  mappingVersion: number;
  setupCalibrationId?: number | null;
  edits: readonly Edit[];
  workingDraftVersion?: string;
  aiReview?: { jobId: string; review: FixtureReview };
}>;

export async function saveRevision(db: Database, actorId: string, floorId: string, request: SaveRequest, ai?: AiRuntime) {
  const actor = actorId.toLowerCase();
  const floorKey = floorId.toLowerCase();
  const requestId = request.requestId.toLowerCase();
  return db.transaction(async (tx) => {
    const payload = JSON.stringify({
      action: 'saveRevision', floorId: floorKey, baseRevision: request.baseRevision,
      mappingVersion: request.mappingVersion, setupCalibrationId: request.setupCalibrationId, edits: request.edits, aiReview: request.aiReview, workingDraftVersion: request.workingDraftVersion,
    });
    const [fingerprint] = (await tx.execute<{ hash: string }>(sql`
      select encode(sha256(convert_to((${payload}::jsonb)::text, 'UTF8')), 'hex') as hash
    `)).rows;
    if (!fingerprint) throw new Error('Revision request fingerprint was not generated');

    // Serialize retries even when a request ID is accidentally reused for a different floor.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${actor + ':' + requestId}, 0))`);
    const [receipt] = await tx.select().from(requestReceipts).where(and(
      eq(requestReceipts.actorId, actor), eq(requestReceipts.requestId, requestId),
    ));
    if (receipt) {
      if (receipt.payloadHash !== fingerprint.hash) {
        throw new RevisionConflict('This request ID was already used for different changes. Retry with a new request ID.');
      }
      return receipt.result;
    }

    const [floor] = await tx.select().from(floors).where(eq(floors.id, floorKey)).for('update');
    if (!floor) throw new RangeError('Floor was not found');
    const [previous] = await tx.select().from(floorRevisions)
      .where(eq(floorRevisions.floorId, floorKey)).orderBy(desc(floorRevisions.number)).limit(1);
    const [verified] = await tx.select({ id: floorCalibrations.id, transform: floorCalibrations.transform }).from(floorCalibrations)
      .where(and(eq(floorCalibrations.floorId, floorKey), eq(floorCalibrations.mappingVersion, floor.mappingVersion)))
      .orderBy(desc(floorCalibrations.id)).limit(1);
    if (request.setupCalibrationId !== undefined && request.mappingVersion === floor.mappingVersion &&
        request.setupCalibrationId !== (verified?.id ?? null)) {
      throw new RevisionConflict('The floor calibration changed. Reload the drawing before saving your edits.');
    }
    if (request.aiReview) {
      const seed = await reviewedFixtures(tx, floor, actor, request.aiReview, ai);
      if (!matchesSeedEdits(seed, request.edits)) throw new RangeError('The fixture edits do not match the reviewed analysis.');
    }
    const edits = [...request.edits];
    if (verified && !edits.some(({ type }) => type === 'calibration') &&
        (previous?.mappingVersion !== floor.mappingVersion || !sameCalibration(previous.transform, verified.transform))) {
      edits.push({ type: 'calibration', value: verified.transform });
    }
    const revision = buildRevision(previous ?? null, {
      version: floor.mappingVersion,
      sourcePageId: floor.sourcePageId,
      sourceVersion: floor.sourceVersion,
      sourceChecksum: floor.sourceChecksum,
    }, { ...request, edits });
    if (revision.objects.length > maxDrawingObjects && revision.objects.length > (previous?.objects.length ?? 0)) {
      throw new RangeError(`A drawing can contain at most ${maxDrawingObjects.toLocaleString('en-US')} objects.`);
    }
    const [saved] = await tx.insert(floorRevisions).values({ ...revision, floorId: floorKey, savedBy: actor })
      .returning({ revisionId: floorRevisions.id, number: floorRevisions.number });
    if (!saved) throw new Error('Revision insert did not return a result');
    if (request.aiReview) await tx.insert(aiDecisions).values({
      jobId: request.aiReview.jobId, review: request.aiReview.review, decision: 'applied', revisionId: saved.revisionId,
    });
    if (request.workingDraftVersion) await tx.delete(floorWorkingDrafts).where(and(
      eq(floorWorkingDrafts.floorId, floorKey), eq(floorWorkingDrafts.actorId, actor),
      eq(floorWorkingDrafts.version, request.workingDraftVersion),
    ));
    await tx.insert(requestReceipts).values({
      requestId, actorId: actor, payloadHash: fingerprint.hash, result: saved,
    });
    return saved;
  });
}
