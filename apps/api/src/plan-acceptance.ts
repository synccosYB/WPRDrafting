import { and, desc, eq, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { Point } from '../../../src/domain/calibration.ts';
import { maxCoordinateMm } from '../../../src/domain/drawing.ts';
import { acceptanceBlocker, checkpointError, maximumAcceptanceChecks } from '../../../src/domain/plan-acceptance.ts';
import { requestSchema, RequestError, uuid } from './accounts.ts';
import type { Database } from './db.ts';
import { floorCalibrations, floorRevisions, planAcceptance, planFiles, planSets, planSheets, reviewDecisions, reviewSubmissions } from './schema.ts';

const axis = z.number().min(-maxCoordinateMm).max(maxCoordinateMm);
const point = z.object({ x: axis, y: axis });
const check = z.object({ reference: z.string().trim().min(1).max(240), sheet: point });
const checkpoint = z.discriminatedUnion('kind', [
  check.extend({ kind: z.literal('point'), expected: point }),
  check.extend({ kind: z.literal('distance'), end: point, expectedMm: z.number().positive().max(maxCoordinateMm) }),
]);
export const acceptanceInput = requestSchema.extend({
  baseVersion: uuid.nullable(),
  checks: z.array(checkpoint).max(maximumAcceptanceChecks),
});

type SavedRevision = typeof floorRevisions.$inferSelect;
type AcceptanceRevision = Pick<SavedRevision, 'id' | 'transform' | 'sourceChecksum'>;
type Store = Pick<Database, 'select'>;

export async function readAcceptance(store: Store, revision: AcceptanceRevision, decided = false) {
  const [record] = await store.select().from(planAcceptance).where(eq(planAcceptance.floorRevisionId, revision.id));
  const transform = revision.transform;
  const calibrated = transform?.status === 'confirmed' && Boolean(revision.sourceChecksum);
  const checks = calibrated && transform ? (record?.checks ?? []).map((entry) => ({
    ...entry, errorMm: checkpointError(entry, transform),
  })) : [];
  return {
    version: record?.version ?? null, checks, editable: calibrated && !decided,
    blocker: calibrated ? acceptanceBlocker(checks) : 'Save a drawing with confirmed plan calibration before approval.',
  };
}

export async function saveAcceptance(db: Database, revision: SavedRevision, projectId: string, actorId: string,
  input: z.infer<typeof acceptanceInput>) {
  const transform = revision.transform;
  if (transform?.status !== 'confirmed' || !revision.sourceChecksum) {
    throw new RequestError(409, 'Save a drawing with confirmed plan calibration before recording checkpoints.');
  }
  const [sheet] = await db.select({ width: planSheets.widthPoints, height: planSheets.heightPoints }).from(planSheets)
    .innerJoin(planSets, eq(planSets.id, planSheets.planSetId)).innerJoin(planFiles, eq(planFiles.id, planSets.fileId))
    .where(and(eq(planSheets.id, transform.sourcePageId), eq(planSets.projectId, projectId),
      eq(planSets.indexVersion, transform.sourceVersion), eq(planFiles.sha256, revision.sourceChecksum)));
  if (!sheet) throw new RequestError(409, 'The original plan for this revision is unavailable.');
  const [calibration] = await db.select({ inputs: floorCalibrations.inputs }).from(floorCalibrations)
    .where(and(eq(floorCalibrations.floorId, revision.floorId), eq(floorCalibrations.mappingVersion, revision.mappingVersion),
      eq(floorCalibrations.sourcePageId, transform.sourcePageId), eq(floorCalibrations.transform, transform),
      lte(floorCalibrations.createdAt, revision.createdAt))).orderBy(desc(floorCalibrations.id)).limit(1);
  const inputs = calibration?.inputs;
  const controls = inputs ? [inputs.sheetAnchor, inputs.check.sheet, ...(inputs.method === 'distance' ? [inputs.sheetEnd] : [])] : [];
  const previousPoints: { sheet: Point; expected: Point }[] = [];
  const previousSpans: { start: Point; end: Point }[] = [];
  const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 0.01;
  for (const entry of input.checks) {
    const points = entry.kind === 'point' ? [entry.sheet] : [entry.sheet, entry.end];
    if (points.some(({ x, y }) => x < 0 || y < 0 || x > sheet.width || y > sheet.height)) {
      throw new RequestError(422, 'Checkpoint locations must be on the saved plan.');
    }
    if (points.some((p) => controls.some((control) => near(p, control)))) {
      throw new RequestError(422, 'Use locations separate from the points used to set or verify calibration.');
    }
    if (entry.kind === 'point') {
      if (previousPoints.some(({ sheet, expected }) => near(sheet, entry.sheet) || near(expected, entry.expected))) {
        throw new RequestError(422, 'Each checkpoint needs a distinct plan location and expected position.');
      }
      previousPoints.push(entry);
    } else {
      if (near(entry.sheet, entry.end) || previousSpans.some(({ start, end }) =>
        (near(start, entry.sheet) && near(end, entry.end)) || (near(end, entry.sheet) && near(start, entry.end)))) {
        throw new RequestError(422, 'Use two different endpoints and record each dimension only once.');
      }
      previousSpans.push({ start: entry.sheet, end: entry.end });
    }
  }
  return db.transaction(async (tx) => {
    // Approval takes this same lock before reading the checks.
    await tx.select({ id: floorRevisions.id }).from(floorRevisions).where(eq(floorRevisions.id, revision.id)).for('update');
    const current = await readAcceptance(tx, revision);
    if (current.version === input.requestId) {
      const [saved] = await tx.select().from(planAcceptance).where(eq(planAcceptance.floorRevisionId, revision.id));
      if (saved?.recordedBy === actorId && JSON.stringify(input.checks) === JSON.stringify(saved.checks.map(
        (entry) => checkpoint.parse(entry),
      ))) return current;
      throw new RequestError(409, 'This save request was already used.');
    }
    const [decision] = await tx.select({ id: reviewDecisions.id }).from(reviewDecisions)
      .innerJoin(reviewSubmissions, eq(reviewSubmissions.id, reviewDecisions.submissionId))
      .where(eq(reviewSubmissions.floorRevisionId, revision.id));
    if (decision) throw new RequestError(409, 'Checkpoints are locked after a review decision.');
    if (current.version !== input.baseVersion) throw new RequestError(409, 'Checkpoints changed. Reload the revision before saving.');
    const values = { version: input.requestId, checks: input.checks, recordedBy: actorId, recordedAt: new Date() };
    await tx.insert(planAcceptance).values({ floorRevisionId: revision.id, ...values })
      .onConflictDoUpdate({ target: planAcceptance.floorRevisionId, set: values });
    return readAcceptance(tx, revision);
  });
}
