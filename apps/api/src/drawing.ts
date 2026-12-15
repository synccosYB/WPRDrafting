import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { worldPoint } from '../../../src/domain/calibration.ts';
import { disciplines, drawingKinds, isLine, maxCoordinateMm, maxDrawingEdits, maxDrawingPoints, sameCalibration } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import { RevisionConflict } from '../../../src/domain/revisions.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { calibrationSource, linkedSheet } from './floor-setup.ts';
import { saveRevision } from './revision-store.ts';
import { floorCalibrations, floorDetailConfirmations, floorRevisions, floors, projects } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const route = '/api/projects/:projectId/floors/:floorId';
const params = z.object({ projectId: uuid, floorId: uuid });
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
  edits: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal(['add', 'replace']), object }),
    z.object({ type: z.literal('delete'), id: uuid }),
    z.object({ type: z.literal('underlay'), value: z.object({ visible: z.boolean(), opacity: z.number().min(0).max(1) }) }),
  ])).max(maxDrawingEdits),
});

export function registerDrawing(app: FastifyInstance, db: Database) {
  async function access(request: FastifyRequest) {
    const { projectId, floorId } = readInput(params, request.params);
    const actor = await requireUser(db, request);
    const [project] = await db.select({ name: projects.name }).from(projects)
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

  app.get(route + '/revisions/:number', async (request) => {
    const { floorId } = await access(request);
    const { number } = readInput(z.object({ number: z.coerce.number().int().positive().max(2147483647) }), request.params);
    const [revision] = await db.select().from(floorRevisions).where(and(eq(floorRevisions.floorId, floorId), eq(floorRevisions.number, number)));
    if (!revision) throw new RequestError(404, 'Revision was not found.');
    return revision;
  });

  app.post(route + '/revisions', { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const { actor, floorId } = await access(request);
    const input = writeInput(saveInput, request);
    try {
      const { number, revisionId } = await saveRevision(db, actor.id, floorId, input);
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
