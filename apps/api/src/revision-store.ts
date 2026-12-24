import { gridFrame, inFrame } from '../../../src/domain/grid-alignment.ts';
import {aiJobs} from './schema.ts';
import { verifyAutoEdits } from '../../../src/domain/auto-fixtures.ts';
import type { FixtureReview } from '../../../src/domain/ai-drafting.ts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { maxDrawingObjects, sameCalibration } from '../../../src/domain/drawing.ts';
import { buildRevision, RevisionConflict } from '../../../src/domain/revisions.ts';
import type { Edit } from '../../../src/domain/revisions.ts';
import { matchesSeedEdits, reviewedFixtures } from './ai-jobs.ts';
import type { AiRuntime } from './ai-jobs.ts';
import type { Database } from './db.ts';
import { linkedSheet } from './floor-setup.ts';
import { latestPlot } from './plan-plots.ts';
import { aiDecisions, drawingPackages, floorCalibrations, floorRevisions, floors, projectGrids, projectRiserDrafts, projects, requestReceipts } from './schema.ts';

type SaveRequest = Readonly<{
  requestId: string;
  baseRevision: number;
  mappingVersion: number;
  packageVersion?: string | null;
  plotVersionId?: string | null;
  riserDraftId?: string;
  setupCalibrationId?: number | null;
  edits: readonly Edit[];
  aiReview?: { jobId: string; review: FixtureReview };
}>;

export async function saveRevision(db: Database, actorId: string, floorId: string, request: SaveRequest, ai?: AiRuntime) {
  return db.transaction(tx=>saveRevisionInTransaction(tx,actorId,floorId,request,ai));
}

type RevisionTx=Parameters<Parameters<Database['transaction']>[0]>[0];
export async function saveRevisionInTransaction(tx:RevisionTx,actorId:string,floorId:string,request:SaveRequest,ai?:AiRuntime){
  const actor = actorId.toLowerCase();
  const floorKey = floorId.toLowerCase();
  const requestId = request.requestId.toLowerCase();

    const payload = JSON.stringify({
      action: 'saveRevision', floorId: floorKey, baseRevision: request.baseRevision,
      mappingVersion: request.mappingVersion, riserDraftId:request.riserDraftId, plotVersionId: request.plotVersionId, packageVersion: request.packageVersion, setupCalibrationId: request.setupCalibrationId, edits: request.edits, aiReview: request.aiReview,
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

    if(request.riserDraftId){
      const [target]=await tx.select({projectId:floors.projectId}).from(floors).where(eq(floors.id,floorKey));
      if(!target)throw new RangeError('Floor was not found');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:'+target.projectId},0))`);
      await tx.select({id:projects.id}).from(projects).where(eq(projects.id,target.projectId)).for('update');
    }
    const [floor] = await tx.select().from(floors).where(eq(floors.id, floorKey)).for('update');
    if (!floor) throw new RangeError('Floor was not found');
    const [previous] = await tx.select().from(floorRevisions)
      .where(eq(floorRevisions.floorId, floorKey)).orderBy(desc(floorRevisions.number)).limit(1);
    const [verified] = await tx.select({ id: floorCalibrations.id, transform: floorCalibrations.transform,gridEvidence:floorCalibrations.gridEvidence }).from(floorCalibrations)
      .where(and(eq(floorCalibrations.floorId, floorKey), eq(floorCalibrations.mappingVersion, floor.mappingVersion)))
      .orderBy(desc(floorCalibrations.id)).limit(1);
    if (request.setupCalibrationId !== undefined && request.mappingVersion === floor.mappingVersion &&
        request.setupCalibrationId !== (verified?.id ?? null)) {
      throw new RevisionConflict('The floor calibration changed. Reload the drawing before saving your edits.');
    }
    let autoSeed: Awaited<ReturnType<typeof reviewedFixtures>> | undefined;
    if (request.aiReview) {
      const seed = await reviewedFixtures(tx, floor, actor, request.aiReview, ai);
      const [analysis]=await tx.select({pin:aiJobs.pin}).from(aiJobs).where(eq(aiJobs.id,request.aiReview.jobId));
      if (analysis?.pin.auto) autoSeed=seed;
      if (!matchesSeedEdits(seed, request.edits)) throw new RangeError('The fixture edits do not match the reviewed analysis.');
    }
    const source = await linkedSheet(tx, floor);
    const plot = source ? await latestPlot(tx, source.file.id) : null;
    const plotVersionId = plot?.id ?? null;
    if ((request.plotVersionId ?? null) !== plotVersionId) throw new RevisionConflict('The CAD plot changed. Reload the drawing before saving.');
    const edits = [...request.edits];
    if(request.riserDraftId){
      const [riserEvent]=await tx.select().from(projectRiserDrafts).where(eq(projectRiserDrafts.projectId,floor.projectId)).orderBy(desc(projectRiserDrafts.version)).limit(1);
      if(!riserEvent||riserEvent.id!==request.riserDraftId)throw new RevisionConflict('The riser draft changed. Reload before saving a drawing revision.');
      if(!riserEvent.draft.layouts.some(row=>row.floorId===floor.id)&&!previous?.riserDraftId)throw new RangeError('No riser draft for this floor.');
      const [grid]=await tx.select().from(projectGrids).where(eq(projectGrids.projectId,floor.projectId));
      const [root]=grid?await tx.select().from(floors).where(eq(floors.id,grid.referenceFloorId)):[];
      const [rootCalibration]=root?await tx.select().from(floorCalibrations).where(and(eq(floorCalibrations.floorId,root.id),eq(floorCalibrations.mappingVersion,root.mappingVersion))).orderBy(desc(floorCalibrations.id)).limit(1):[];
      if(!grid||rootCalibration?.id!==grid.referenceCalibrationId||verified?.transform.status!=='confirmed'||!rootCalibration||!inFrame(verified,gridFrame(rootCalibration)))throw new RangeError('Confirm the common building grid before saving riser geometry.');
      if(previous?.riserDraftId!==riserEvent.id&&!edits.length)edits.push({type:'underlay',value:previous?.underlay??{visible:true,opacity:0.35}});
    }
    if (!edits.length && previous && previous.mappingVersion === floor.mappingVersion && plotVersionId && previous.plotVersionId !== plotVersionId) {
      // A plot-only draft revision pins the new visual underlay without altering linework or calibration.
      edits.push({ type: 'underlay', value: previous.underlay });
    }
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
    if(autoSeed) verifyAutoEdits(revision.objects,autoSeed.map(e=>e.object));
    if (revision.objects.length > maxDrawingObjects && revision.objects.length > (previous?.objects.length ?? 0)) {
      throw new RangeError(`A drawing can contain at most ${maxDrawingObjects.toLocaleString('en-US')} objects.`);
    }
    if (request.packageVersion !== undefined) {
      const [workingPackage] = await tx.select({ version: drawingPackages.version }).from(drawingPackages)
        .where(and(eq(drawingPackages.floorId, floorKey), eq(drawingPackages.actorId, actor)));
      if ((workingPackage?.version ?? null) !== request.packageVersion) {
        throw new RevisionConflict('This drawing package changed in another window. Reopen the drawing before saving a revision.');
      }
    }
    const [saved] = await tx.insert(floorRevisions).values({ ...revision, plotVersionId, riserDraftId:request.riserDraftId??previous?.riserDraftId??null, floorId: floorKey, savedBy: actor })
      .returning({ revisionId: floorRevisions.id, number: floorRevisions.number });
    if (!saved) throw new Error('Revision insert did not return a result');
    if (request.aiReview) await tx.insert(aiDecisions).values({
      jobId: request.aiReview.jobId, review: request.aiReview.review, decision: 'applied', revisionId: saved.revisionId,
    });
    if (request.packageVersion) await tx.delete(drawingPackages).where(and(
      eq(drawingPackages.floorId, floorKey), eq(drawingPackages.actorId, actor),
      eq(drawingPackages.version, request.packageVersion),
    ));
    await tx.insert(requestReceipts).values({
      requestId, actorId: actor, payloadHash: fingerprint.hash, result: saved,
    });
    return saved;
}
