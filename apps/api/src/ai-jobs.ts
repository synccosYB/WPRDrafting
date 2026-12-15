import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { fixtureTypes } from '../../../src/domain/ai-drafting.ts';
import type { DraftingPin } from '../../../src/domain/ai-drafting.ts';
import { sheetToWorld } from '../../../src/domain/calibration.ts';
import { sameCalibration } from '../../../src/domain/drawing.ts';
import { RevisionConflict } from '../../../src/domain/revisions.ts';
import type { DrawingObject, Edit } from '../../../src/domain/revisions.ts';
import { uuid } from './accounts.ts';
import { AiProviderError, parseDetection } from './ai-provider.ts';
import { getAiReferenceScope, loadAiReferences, maxAiImageBytes } from './ai-references.ts';
import { customerCharge } from './ai-pricing.ts';
import type { AiProvider } from './ai-provider.ts';
import type { Database } from './db.ts';
import { renderPlanPage } from './plan-pdf.ts';
import type { PlanStorage } from './plan-storage.ts';
import { aiDecisions, aiJobs, aiUsage, floorCalibrations, floorRevisions, floors, planFiles, planSets, planSheets } from './schema.ts';

export type AiRuntime = { provider: AiProvider; release: string };
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Connection = Database | Transaction;

const index = z.number().int().nonnegative();
export const fixtureReview = z.strictObject({
  fixtures: z.array(z.strictObject({ index, type: z.enum(fixtureTypes).nullable() })).max(40),
  questions: z.array(z.strictObject({ index, resolution: z.string().trim().min(1).max(500) })).max(54),
  note: z.string().trim().min(1).max(500),
});
export const aiSaveInput = z.strictObject({ jobId: uuid, review: fixtureReview });

async function getPlan(db: Connection, projectId: string, pin: Pick<DraftingPin, 'sourcePageId' | 'sourceVersion' | 'checksum'>) {
  const [plan] = await db.select({
    setId: planSets.id, page: planSheets.page, widthPoints: planSheets.widthPoints, heightPoints: planSheets.heightPoints, key: planFiles.storageKey,
    floorRange: planSheets.floorRange, title: planSheets.title,
  }).from(planSheets).innerJoin(planSets, eq(planSets.id, planSheets.planSetId))
    .innerJoin(planFiles, eq(planFiles.id, planSets.fileId)).where(and(
      eq(planSets.projectId, projectId), eq(planFiles.projectId, projectId),
      eq(planSheets.id, pin.sourcePageId), eq(planSets.indexVersion, pin.sourceVersion), eq(planFiles.sha256, pin.checksum),
    ));
  return plan;
}

export async function currentAiPin(db: Connection, floor: typeof floors.$inferSelect, runtime?: AiRuntime): Promise<DraftingPin | null> {
  if (!runtime || !floor.sourcePageId || !floor.sourceVersion || !floor.sourceChecksum) return null;
  const source = { sourcePageId: floor.sourcePageId, sourceVersion: floor.sourceVersion, checksum: floor.sourceChecksum };
  const [revision] = await db.select({
    number: floorRevisions.number, mappingVersion: floorRevisions.mappingVersion, transform: floorRevisions.transform,
  }).from(floorRevisions).where(eq(floorRevisions.floorId, floor.id)).orderBy(desc(floorRevisions.number)).limit(1);
  const [verified] = await db.select({ id: floorCalibrations.id, transform: floorCalibrations.transform })
    .from(floorCalibrations).where(and(eq(floorCalibrations.floorId, floor.id),
      eq(floorCalibrations.mappingVersion, floor.mappingVersion))).orderBy(desc(floorCalibrations.id)).limit(1);
  const plan = await getPlan(db, floor.projectId, source);
  const calibration = verified?.transform ?? (revision?.mappingVersion === floor.mappingVersion ? revision.transform : null);
  if (!plan || calibration?.status !== 'confirmed' || calibration.sourcePageId !== source.sourcePageId ||
    calibration.sourceVersion !== source.sourceVersion) return null;
  return {
    ...source, mappingVersion: floor.mappingVersion, baseRevision: revision?.number ?? 0, calibrationId: verified?.id ?? null,
    calibration, widthPoints: plan.widthPoints, heightPoints: plan.heightPoints, model: runtime.provider.model, release: runtime.release,
    referenceScope: await getAiReferenceScope(db, floor.projectId, source.sourcePageId, plan.floorRange ?? plan.title ?? floor.name),
  };
}

export function sameAiPin(a: DraftingPin, b: DraftingPin | null) {
  return b !== null && a.baseRevision === b.baseRevision && a.mappingVersion === b.mappingVersion &&
    a.calibrationId === b.calibrationId && a.sourcePageId === b.sourcePageId && a.sourceVersion === b.sourceVersion &&
    a.checksum === b.checksum && a.widthPoints === b.widthPoints && a.heightPoints === b.heightPoints &&
    a.model === b.model && a.release === b.release &&
    a.referenceScope?.fingerprint === b.referenceScope?.fingerprint && sameCalibration(a.calibration, b.calibration);
}

export async function aiEvidenceUrl(db: Database, projectId: string, pin: DraftingPin) {
  const plan = await getPlan(db, projectId, pin);
  return plan ? `/api/projects/${projectId}/plan-sets/${plan.setId}/pages/${plan.page}/image?width=2000` : '';
}

function stableFixtureId(jobId: string, ordinal: number) {
  const hex = createHash('sha256').update(`${jobId}:${ordinal}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function reviewedFixtures(tx: Transaction, floor: typeof floors.$inferSelect, actorId: string,
  input: z.infer<typeof aiSaveInput>, runtime?: AiRuntime) {
  const [job] = await tx.select().from(aiJobs).where(and(eq(aiJobs.id, input.jobId), eq(aiJobs.floorId, floor.id), eq(aiJobs.actorId, actorId)))
    .for('update');
  if (!job || job.status !== 'succeeded' || !job.result) throw new RevisionConflict('This fixture analysis is unavailable.');
  const [decision] = await tx.select({ id: aiDecisions.jobId }).from(aiDecisions).where(eq(aiDecisions.jobId, job.id));
  if (decision) throw new RevisionConflict('This fixture analysis has already been resolved.');
  if (!sameAiPin(job.pin, await currentAiPin(tx, floor, runtime))) throw new RevisionConflict('The saved drawing, selected sheets, or AI model changed. Run a fresh analysis.');
  const choices = new Map(input.review.fixtures.map((choice) => [choice.index, choice.type]));
  const required = job.result.questions.length;
  if (choices.size !== job.result.fixtures.length || input.review.fixtures.length !== choices.size) {
    throw new RangeError('Review each fixture before applying.');
  }
  const resolutions = new Set(input.review.questions.map((question) => question.index));
  if (input.review.questions.length !== required || resolutions.size !== required ||
    job.result.questions.some((_, i) => !resolutions.has(i))) {
    throw new RangeError('Resolve every open question before applying.');
  }
  const edits: { type: 'add'; object: DrawingObject }[] = [];
  for (const [i, suggestion] of job.result.fixtures.entries()) {
    if (!choices.has(i)) throw new RangeError('Review each fixture before applying.');
    const type = choices.get(i);
    if (!type) continue;
    const point = sheetToWorld({ x: suggestion.point.x * job.pin.widthPoints, y: suggestion.point.y * job.pin.heightPoints }, job.pin.calibration);
    if (Math.hypot(point.x, point.y) > 200_000) throw new RangeError('Exclude fixture positions outside the 200 m drawing limit.');
    edits.push({ type: 'add', object: { id: stableFixtureId(job.id, i), kind: 'fixture', discipline: 'Plumbing', points: [point], label: type } });
  }
  if (!edits.length) throw new RangeError('Keep at least one fixture to apply, or discard this analysis.');
  return edits;
}

export function matchesSeedEdits(seed: readonly { type: 'add'; object: DrawingObject }[], edits: readonly Edit[]) {
  return seed.every(({ object }) => edits.some((edit) => edit.type === 'add' && edit.object.id === object.id &&
    edit.object.kind === 'fixture' && edit.object.discipline === 'Plumbing' && edit.object.label === object.label &&
    !edit.object.material && !edit.object.nominalSize && edit.object.points.length === 1 &&
    edit.object.points[0]?.x === object.points[0]?.x && edit.object.points[0]?.y === object.points[0]?.y));
}

export async function runAiJob(db: Database, storage: PlanStorage, runtime: AiRuntime) {
  // A dead worker loses its lease. A stale worker cannot publish over the new token.
  await db.execute(sql`
    update ai_jobs set status = 'failed', completed_at = now(), charge_nano_usd = 0, lease_until = null, fencing_token = null, error = 'The job timed out after three attempts.'
    where status = 'running' and lease_until <= now() and attempts >= 3
  `);
  const token = randomUUID();
  const [candidate] = (await db.execute<{ id: string }>(sql`
    with next_job as (
      select id from ai_jobs where attempts < 3 and (
        (status = 'queued' and available_at <= now()) or (status = 'running' and lease_until <= now())
      ) order by created_at, id for update skip locked limit 1
    )
    update ai_jobs as j set status = 'running', attempts = j.attempts + 1, fencing_token = ${token},
      lease_until = now() + interval '30 minutes', error = null
    from next_job where j.id = next_job.id returning j.id
  `)).rows;
  if (!candidate) return false;
  const [row] = await db.select({ job: aiJobs, floor: floors }).from(aiJobs)
    .innerJoin(floors, eq(floors.id, aiJobs.floorId)).where(and(eq(aiJobs.id, candidate.id), eq(aiJobs.fencingToken, token)));
  if (!row) return true;
  const { job, floor } = row;
  const fence = and(eq(aiJobs.id, job.id), eq(aiJobs.fencingToken, token), eq(aiJobs.status, 'running'));
  try {
    if (!sameAiPin(job.pin, await currentAiPin(db, floor, runtime))) {
      throw new AiProviderError('The drawing or selected sheets changed. Run a fresh analysis.');
    }
    const plan = await getPlan(db, floor.projectId, job.pin);
    const bytes = plan && await storage.read(plan.key);
    if (!plan || !bytes || createHash('sha256').update(bytes).digest('hex') !== job.pin.checksum) {
      throw new AiProviderError('The saved plan page is unavailable.');
    }
    const image = await renderPlanPage(bytes, plan.page, 2000);
    if (image.length > maxAiImageBytes) throw new AiProviderError('The selected plan image exceeds the analysis size limit.');
    const { coverage, inputs } = await loadAiReferences(storage, floor.projectId, job.pin.referenceScope,
      { key: plan.key, checksum: job.pin.checksum, bytes, imageSize: image.length });
    const response = await runtime.provider.detect({ image, references: [...inputs.values()],
      prompt: job.prompt, signal: AbortSignal.timeout(120_000) });
    const parsed = parseDetection(response.output);
    const skipped = coverage.selected - coverage.sheets.length;
    const unavailable = coverage.sheets.length - inputs.size;
    for (const [i, fixture] of parsed.fixtures.entries()) {
      fixture.referenceEvidence = fixture.referenceEvidence?.filter(({ reference }) => inputs.has(reference)) ?? [];
      if (inputs.size && fixture.referenceEvidence.length === 0 && !fixture.uncertainty) {
        fixture.uncertainty = 'The supplied reference sheets did not corroborate this fixture. Verify its type and location.';
        if (fixture.confidence === 'high') fixture.confidence = 'medium';
      }
      const point = sheetToWorld({ x: fixture.point.x * job.pin.widthPoints, y: fixture.point.y * job.pin.heightPoints }, job.pin.calibration);
      if (Math.hypot(point.x, point.y) > 200_000) {
        fixture.uncertainty = 'Outside the 200 m drawing limit. Exclude this fixture.';
      }
      if (fixture.uncertainty) parsed.questions.push(`Fixture ${i + 1} (${fixture.type}): ${fixture.uncertainty}`);
    }
    if (skipped) parsed.questions.push(`${skipped} selected reference page(s) exceeded the per-run page limit. Narrow the selection or verify those pages manually.`);
    if (unavailable) parsed.questions.push(`${unavailable} reference page(s) could not be sent. Check the reference list for details.`);
    if (!coverage.selected) parsed.questions.push('No reference sheets were selected. Verify these findings against the plumbing plans and schedules.');
    const providerCost = response.usage?.complete === false ? null : response.usage?.providerCostNanoUsd;
    const incomplete = Boolean(response.partial || skipped || unavailable);
    const chargeNanoUsd = incomplete ? 0 : providerCost == null ? null : customerCharge(providerCost);
    await db.transaction(async (tx) => {
      const [saved] = await tx.update(aiJobs).set({ status: 'succeeded', result: { ...parsed, references: coverage }, completedAt: new Date(),
        chargeNanoUsd, leaseUntil: null, fencingToken: null })
        .where(fence).returning({ id: aiJobs.id });
      if (saved && response.usage) {
        const { complete = true, ...usage } = response.usage;
        await tx.insert(aiUsage).values({ jobId: saved.id, ...usage, complete: complete && !incomplete });
      }
    });
  } catch (error) {
    const retry = error instanceof AiProviderError && error.retryable && job.attempts < 3;
    await db.update(aiJobs).set({
      status: retry ? 'queued' : 'failed', completedAt: retry ? null : new Date(),
      chargeNanoUsd: retry ? null : 0, availableAt: new Date(Date.now() + 10_000),
      leaseUntil: null, fencingToken: null,
      error: error instanceof AiProviderError ? error.message : 'The plan analysis returned unusable data.',
    }).where(fence);
  }
  return true;
}

export function startAiWorker(db: Database, storage: PlanStorage, runtime: AiRuntime, onError: () => void) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void runAiJob(db, storage, runtime).catch(onError).finally(() => { running = false; });
  }, 2500);
  timer.unref();
  return () => clearInterval(timer);
}
