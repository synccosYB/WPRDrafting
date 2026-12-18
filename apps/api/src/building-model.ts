import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { savedBuildingSnapshot } from '../../../src/domain/saved-building.ts';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
import { readInput, RequestError, requireUser, uuid } from './accounts.ts';
import type { Database } from './db.ts';
import { floorCalibrations, floorRevisions, floors, projectGrids, projects } from './schema.ts';
import { projectVisibility } from './workspace.ts';

export function registerBuildingModel(app: FastifyInstance, db: Database) {
  app.get('/api/projects/:id/building-model', async request => {
    const actor = await requireUser(db, request);
    const { id } = readInput(z.object({ id: uuid }), request.params);
    return db.transaction(async tx => {
      const [project] = await tx.select({ id: projects.id }).from(projects)
        .where(and(eq(projects.id, id), projectVisibility(db, actor)));
      if (!project) throw new RequestError(404, 'Project was not found.');
      const [grid] = await tx.select().from(projectGrids).where(eq(projectGrids.projectId, id));
      const floorRows = await tx.select().from(floors).where(eq(floors.projectId, id));
      const revisions = await tx.selectDistinctOn([floorRevisions.floorId], { revision: floorRevisions })
        .from(floorRevisions).innerJoin(floors, eq(floors.id, floorRevisions.floorId))
        .where(eq(floors.projectId, id)).orderBy(asc(floorRevisions.floorId), desc(floorRevisions.number));
      const calibrations = await tx.selectDistinctOn([floorCalibrations.floorId], { calibration: floorCalibrations })
        .from(floorCalibrations).innerJoin(floors, and(eq(floors.id, floorCalibrations.floorId),
          eq(floors.mappingVersion, floorCalibrations.mappingVersion)))
        .where(eq(floors.projectId, id)).orderBy(asc(floorCalibrations.floorId), desc(floorCalibrations.id));
      const byFloorRevision = new Map(revisions.map(({ revision }) => [revision.floorId, revision]));
      const byFloorCalibration = new Map(calibrations.map(({ calibration }) => [calibration.floorId, calibration]));
      return savedBuildingSnapshot(id, grid ?? null, floorRows.sort(compareFloorNames).map(floor => ({
        floorId: floor.id, name: floor.name,
        mapping: { version: floor.mappingVersion, sourcePageId: floor.sourcePageId,
          sourceVersion: floor.sourceVersion, sourceChecksum: floor.sourceChecksum },
        revision: byFloorRevision.get(floor.id) ?? null,
        calibration: byFloorCalibration.get(floor.id) ?? null,
      })));
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });
}
