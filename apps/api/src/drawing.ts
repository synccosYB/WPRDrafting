import { createHash } from 'node:crypto';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { worldPoint } from '../../../src/domain/calibration.ts';
import { disciplines, drawingKinds, isLine, maxCoordinateMm, maxDrawingEdits, maxDrawingPoints, sameCalibration } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import { materialTakeoff, takeoffCsv } from '../../../src/domain/revision-output.ts';
import type { RevisionOutput } from '../../../src/domain/revision-output.ts';
import { RevisionConflict } from '../../../src/domain/revisions.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { calibrationSource, linkedSheet } from './floor-setup.ts';
import { acceptanceInput, saveAcceptance } from './plan-acceptance.ts';
import { decisionStatus, getRevisionReview, submitRevision } from './drawing-review.ts';
import { aiSaveInput } from './ai-jobs.ts';
import type { AiRuntime } from './ai-jobs.ts';
import { drawingPdf } from './drawing-pdf.ts';
import type { PlanStorage } from './plan-storage.ts';
import { saveRevision } from './revision-store.ts';
import { floorCalibrations, floorDetailConfirmations, floorRevisions, floors, planFiles, planSets, planSheets, projects, users } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const route = '/api/projects/:projectId/floors/:floorId';
const params = z.object({ projectId: uuid, floorId: uuid });
const revisionNumber = z.object({ number: z.coerce.number().int().positive().max(2147483647) });
const revisionPage = z.object({ page: z.coerce.number().int().positive().max(1_000_000).default(1) });
const revisionPageSize = 50;
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', dateStyle: 'short' });

function filenamePart(value: string | null, fallback: string) {
  return value?.normalize('NFKD').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || fallback;
}

const version = z.number().int().nonnegative().max(2147483647);
const axis = z.number().min(-maxCoordinateMm).max(maxCoordinateMm);
const object = z.object({
  id: uuid, kind: z.enum(drawingKinds.map(([kind]) => kind)), discipline: z.enum(disciplines),
  points: z.array(z.object({ x: axis, y: axis })).min(1).max(maxDrawingPoints),
  label: z.string().trim().max(180).optional(), material: z.string().trim().max(80).optional(),
  nominalSize: z.string().trim().max(40).optional(),
}).refine(({ kind, points }) => {
  if (!isLine(kind)) return points.length === 1;
  const [first, ...rest] = points.map(worldPoint);
  return Boolean(first && rest.some(({ x, y }) => x !== first.x || y !== first.y));
}, { message: 'Linework needs two distinct points. A symbol or note uses one point.', path: ['points'] });

const saveInput = requestSchema.extend({
  baseRevision: version, mappingVersion: version, setupCalibrationId: version.nullable().optional(),
  aiReview: aiSaveInput.optional(),
  edits: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal(['add', 'replace']), object }),
    z.object({ type: z.literal('delete'), id: uuid }),
    z.object({ type: z.literal('underlay'), value: z.object({ visible: z.boolean(), opacity: z.number().min(0).max(1) }) }),
  ])).max(maxDrawingEdits),
});

export function registerDrawing(app: FastifyInstance, db: Database, planStorage?: PlanStorage, ai?: AiRuntime) {
  async function access(request: FastifyRequest) {
    const { projectId, floorId } = readInput(params, request.params);
    const actor = await requireUser(db, request);
    const [project] = await db.select({ name: projects.name, code: projects.code, floorName: floors.name }).from(projects)
      .innerJoin(floors, eq(floors.projectId, projects.id)).where(and(
        eq(projects.id, projectId), eq(floors.id, floorId), projectVisibility(db, actor),
      ));
    if (!project) throw new RequestError(404, 'Floor was not found.');
    return { actor, project, projectId, floorId };
  }

  app.get(route + '/drawing', async (request): Promise<DraftSession> => {
    const { project, floorId, projectId } = await access(request);
    return db.transaction(async (tx) => {
      const [floor] = await tx.select().from(floors).where(and(eq(floors.id, floorId), eq(floors.projectId, projectId)));
      if (!floor) throw new RequestError(404, 'Floor was not found.');
      const [revision] = await tx.select().from(floorRevisions).where(eq(floorRevisions.floorId, floorId))
        .orderBy(desc(floorRevisions.number)).limit(1);
      const [verified] = await tx.select({ id: floorCalibrations.id, transform: floorCalibrations.transform })
        .from(floorCalibrations).where(and(eq(floorCalibrations.floorId, floorId), eq(floorCalibrations.mappingVersion, floor.mappingVersion)))
        .orderBy(desc(floorCalibrations.id)).limit(1);
      const [details] = await tx.select({ name: sql<string | null>`${floorDetailConfirmations.decisions} -> 'floorName' ->> 'value'` })
        .from(floorDetailConfirmations).where(and(eq(floorDetailConfirmations.floorId, floorId), eq(floorDetailConfirmations.mappingVersion, floor.mappingVersion)))
        .orderBy(desc(floorDetailConfirmations.id)).limit(1);
      const source = await linkedSheet(tx, floor);
      const savedTransform = revision?.mappingVersion === floor.mappingVersion ? revision.transform : null;
      return {
        projectName: project.name, floorName: details?.name ?? floor.name,
        mapping: { version: floor.mappingVersion, sourcePageId: floor.sourcePageId, sourceVersion: floor.sourceVersion, sourceChecksum: floor.sourceChecksum },
        source: source ? calibrationSource(floor, source) : null,
        calibration: verified?.transform ?? savedTransform,
        calibrationId: verified?.id ?? null,
        pendingCalibration: Boolean(verified && !sameCalibration(savedTransform, verified.transform)),
        revision: revision ?? null,
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.get(route + '/revisions', async (request) => {
    const { floorId, project } = await access(request);
    const { page } = readInput(revisionPage, request.query);
    const rows = await db.select({
      number: floorRevisions.number,
      savedBy: users.name,
      createdAt: floorRevisions.createdAt,
      objectCount: sql<number>`jsonb_array_length(${floorRevisions.objects})`,
      reviewStatus: decisionStatus(),
      calibrated: sql<boolean>`coalesce(${floorRevisions.transform}->>'status' = 'confirmed', false)`,
    }).from(floorRevisions).innerJoin(users, eq(users.id, floorRevisions.savedBy))
      .where(eq(floorRevisions.floorId, floorId)).orderBy(desc(floorRevisions.number))
      .offset((page - 1) * revisionPageSize).limit(revisionPageSize + 1);
    const latest = page === 1 ? rows[0] : (await db.select({ number: floorRevisions.number }).from(floorRevisions)
      .where(eq(floorRevisions.floorId, floorId)).orderBy(desc(floorRevisions.number)).limit(1))[0];
    return {
      projectName: project.name, floorName: project.floorName, page, latestNumber: latest?.number ?? null,
      revisions: rows.slice(0, revisionPageSize), hasNext: rows.length > revisionPageSize,
    };
  });

  async function authorizedRevision(request: FastifyRequest) {
    const { actor, floorId, project, projectId } = await access(request);
    const { number } = readInput(revisionNumber, request.params);
    const [revision] = await db.select().from(floorRevisions)
      .where(and(eq(floorRevisions.floorId, floorId), eq(floorRevisions.number, number)));
    if (!revision) throw new RequestError(404, 'Revision was not found.');
    return { revision, floorId, project, projectId, actor };
  }

  app.get(route + '/revisions/:number', async (request) => (await authorizedRevision(request)).revision);

  async function outputFor({ revision, floorId, project, projectId, actor }: Awaited<ReturnType<typeof authorizedRevision>>) {
    const transform = revision.transform;
    const checksum = revision.sourceChecksum;
    const [underlay, details, review, drafter] = await Promise.all([
      transform && checksum ? db.select({
        setId: planSets.id, sheet: planSheets, storageKey: planFiles.storageKey,
      }).from(planSheets).innerJoin(planSets, eq(planSets.id, planSheets.planSetId))
        .innerJoin(planFiles, eq(planFiles.id, planSets.fileId)).where(and(
          eq(planSets.projectId, projectId), eq(planFiles.projectId, projectId), eq(planSheets.id, transform.sourcePageId),
          eq(planSets.indexVersion, transform.sourceVersion), eq(planFiles.sha256, checksum),
        )).limit(1).then(([row]) => row) : undefined,
      db.select({ decisions: floorDetailConfirmations.decisions }).from(floorDetailConfirmations)
        .where(and(eq(floorDetailConfirmations.floorId, floorId), eq(floorDetailConfirmations.mappingVersion, revision.mappingVersion),
          lte(floorDetailConfirmations.createdAt, revision.createdAt)))
        .orderBy(desc(floorDetailConfirmations.id)).limit(1).then(([row]) => row),
      getRevisionReview(db, revision, actor),
      db.select({ name: users.name }).from(users).where(eq(users.id, revision.savedBy)).then(([user]) => user),
    ]);
    const output: RevisionOutput = {
      revision, review, savedBy: drafter?.name ?? 'Unknown', createdAt: revision.createdAt.toISOString(),
      projectName: project.name, floorName: details?.decisions.floorName?.value || project.floorName,
      sheetNumber: details?.decisions.sheetNumber?.value || underlay?.sheet.sheetNumber || null,
      takeoff: materialTakeoff(revision),
      source: underlay && transform ? {
        sourcePageId: transform.sourcePageId, sourceVersion: transform.sourceVersion,
        widthPoints: underlay.sheet.widthPoints, heightPoints: underlay.sheet.heightPoints,
        imageUrl: `/api/projects/${projectId}/plan-sets/${underlay.setId}/pages/${underlay.sheet.page}/image?width=2000`,
      } : null,
    };
    return { output, underlay };
  }

  app.post(route + '/revisions/:number/submit', async (request, reply) => {
    const { revision, actor } = await authorizedRevision(request);
    const { requestId } = writeInput(requestSchema, request);
    return reply.code(201).send(await submitRevision(db, revision.id, actor.id, requestId));
  });

  app.post(route + '/revisions/:number/acceptance', { bodyLimit: 64 * 1024 }, async (request) => {
    const { revision, actor, projectId } = await authorizedRevision(request);
    return saveAcceptance(db, revision, projectId, actor.id, writeInput(acceptanceInput, request));
  });

  app.get(route + '/revisions/:number/output', async (request) => {
    return (await outputFor(await authorizedRevision(request))).output;
  });

  app.get(route + '/revisions/:number/takeoff.csv', async (request, reply) => {
    const { project, revision } = await authorizedRevision(request);
    const file = `${filenamePart(project.code, 'WPR')}_R${revision.number}_takeoff.csv`;
    return reply.header('Content-Disposition', `attachment; filename="${file}"`).header('X-Content-Type-Options', 'nosniff')
      .type('text/csv; charset=utf-8').send(takeoffCsv(materialTakeoff(revision)));
  });

  app.get(route + '/revisions/:number/pdf', { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (request, reply) => {
    const saved = await authorizedRevision(request);
    if (saved.revision.transform?.status !== 'confirmed') throw new RequestError(409, 'Confirm the scale before exporting.');
    const { output, underlay } = await outputFor(saved);
    const original = underlay && planStorage && await planStorage.read(underlay.storageKey);
    if (!original || !underlay || createHash('sha256').update(original).digest('hex') !== saved.revision.sourceChecksum) {
      throw new RequestError(503, 'The original plan for this revision is unavailable.');
    }
    let bytes: Buffer;
    try { bytes = await drawingPdf(output, original, underlay.sheet.page); }
    catch (error) {
      if (error instanceof RangeError) throw new RequestError(422, error.message);
      throw error;
    }
    const { preview } = readInput(z.object({ preview: z.literal('1').optional() }), request.query);
    const filename = [filenamePart(saved.project.code, 'WPR'), filenamePart(output.floorName, 'Floor'), filenamePart(output.sheetNumber, 'Sheet'),
      'R' + saved.revision.number, ...(output.review.status === 'approved' ? [] : ['NOT-APPROVED']),
      dayFormat.format(saved.revision.createdAt)].join('_') + '.pdf';
    return reply.header('Content-Disposition', `${preview ? 'inline' : 'attachment'}; filename="${filename}"`)
      .header('X-Content-Type-Options', 'nosniff').type('application/pdf').send(bytes);
  });

  app.post(route + '/revisions', { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const { actor, floorId } = await access(request);
    const input = writeInput(saveInput, request);
    try {
      const { number, revisionId } = await saveRevision(db, actor.id, floorId, input, ai);
      const [revision] = await db.select().from(floorRevisions).where(eq(floorRevisions.id, revisionId));
      if (!revision) throw new Error('Saved revision was not found.');
      return reply.code(201).send({ number, revisionId, revision });
    } catch (error) {
      if (error instanceof RevisionConflict) throw new RequestError(409, error.message);
      if (error instanceof RangeError) throw new RequestError(422, error.message);
      throw error;
    }
  });
}
