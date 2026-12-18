import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { savedBuildingSnapshot } from '../../../src/domain/saved-building.ts';
import { coordinatedBuilding } from '../../../src/domain/coordination.ts';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
import { readInput, writeInput, RequestError, requireUser, uuid } from './accounts.ts';
import type { Database } from './db.ts';
import { floorCalibrations, floorRevisions, floors, projectGrids, projects, projectCoordinationRevisions } from './schema.ts';
import { projectVisibility } from './workspace.ts';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
async function snapshot(tx: Tx, id: string) {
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
}
async function latest(tx: Tx, id: string) {
  const [record]=await tx.select().from(projectCoordinationRevisions)
    .where(eq(projectCoordinationRevisions.projectId,id)).orderBy(desc(projectCoordinationRevisions.version)).limit(1);
  return record??null;
}
const evidence=z.object({valueMm:z.number(),checkMm:z.number(),source:z.string().trim().min(1).max(500),
  checkSource:z.string().trim().min(1).max(500)});
const objectKey=z.string().min(1).max(2000);
const endpoint=z.object({key:objectKey,vertex:z.number().int().nonnegative()});
const draft=z.object({
  datums:z.array(z.object({floorId:uuid,evidence})).max(500),
  elevations:z.array(z.object({key:objectKey,vertices:z.array(evidence).min(1).max(10000),
    envelope:z.object({kind:z.enum(['structure','shaft','slab','opening','equipment','clearance-zone']),
      padding:z.tuple([evidence,evidence,evidence])}).optional()})).max(5000),
  links:z.array(z.object({from:endpoint,to:endpoint})).max(5000),
});
const writeSchema=z.object({requestId:uuid,baseVersion:z.number().int().nonnegative(),sourceSnapshotKey:z.string().min(1).max(500000),draft});

export function registerBuildingModel(app: FastifyInstance, db: Database) {
  app.get('/api/projects/:id/building-model', async request => {
    const actor=await requireUser(db,request);
    const {id}=readInput(z.object({id:uuid}),request.params);
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects)
        .where(and(eq(projects.id,id),projectVisibility(db,actor)));
      if(!project) throw new RequestError(404,'Project was not found.');
      return coordinatedBuilding(await snapshot(tx,id),await latest(tx,id));
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });
  app.post('/api/projects/:id/building-model',async request=>{
    const actor=await requireUser(db,request);
    const {id}=readInput(z.object({id:uuid}),request.params);
    const input=writeInput(writeSchema,request);
    const hash=createHash('sha256').update(JSON.stringify([id,input])).digest('hex');
    try {
      return await db.transaction(async tx=>{
        const [project]=await tx.select({id:projects.id}).from(projects)
          .where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
        if(!project) throw new RequestError(404,'Project was not found.');
        const [receipt]=await tx.select().from(projectCoordinationRevisions)
          .where(and(eq(projectCoordinationRevisions.actorId,actor.id),eq(projectCoordinationRevisions.requestId,input.requestId)));
        if(receipt){
          if(receipt.projectId!==id||receipt.payloadHash!==hash) throw new RequestError(409,'Request ID was already used.');
          return {version:receipt.version};
        }
        const source=await snapshot(tx,id);
        const previous=await latest(tx,id);
        if(source.snapshotKey!==input.sourceSnapshotKey||(previous?.version??0)!==input.baseVersion)
          throw new RequestError(409,'Building source or coordination revision changed. Refresh before saving.');
        const next={version:input.baseVersion+1,sourceSnapshotKey:source.snapshotKey,draft:input.draft};
        try { coordinatedBuilding(source,next); }
        catch(error){ if(error instanceof RangeError) throw new RequestError(400,error.message); throw error; }
        if(previous?.sourceSnapshotKey===source.snapshotKey&&isDeepStrictEqual(previous.draft,input.draft))
          return {version:previous.version};
        await tx.insert(projectCoordinationRevisions).values({...next,projectId:id,actorId:actor.id,requestId:input.requestId,payloadHash:hash});
        return {version:next.version};
      },{isolationLevel:'serializable'});
    } catch(error){
      const err=error as {code?:string;cause?:{code?:string}};
      if(['40001','23505','40P01'].includes(err.code??err.cause?.code??''))
        throw new RequestError(409,'Another coordination edit was saved. Retry the same request or refresh.');
      throw error;
    }
  });
}
