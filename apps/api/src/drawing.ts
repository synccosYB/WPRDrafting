import { createHash } from 'node:crypto';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { PDFDocument, PrintScaling } from 'pdf-lib';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { worldPoint } from '../../../src/domain/calibration.ts';
import { disciplines, drawingKinds, isLine, maxCoordinateMm, maxDrawingEdits, maxDrawingObjects, maxDrawingPoints, sameCalibration } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import { drawingSetTakeoff, materialTakeoff, maximumExportSheets, takeoffCsv } from '../../../src/domain/revision-output.ts';
import type { RevisionOutput } from '../../../src/domain/revision-output.ts';
import { riserSchedule } from '../../../src/domain/riser-schedule.ts';
import { schedulePdf, scheduleXlsx } from './riser-schedule-export.ts';
import { effectiveLayout } from '../../../src/domain/risers.ts';
import { buildRevision, RevisionConflict } from '../../../src/domain/revisions.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { calibrationSource, linkedSheet } from './floor-setup.ts';
import { acceptanceInput, saveAcceptance } from './plan-acceptance.ts';
import { decisionStatus, getRevisionReview, submitRevision } from './drawing-review.ts';
import { aiSaveInput } from './ai-jobs.ts';
import type { AiRuntime } from './ai-jobs.ts';
import { drawingPdf } from './drawing-pdf.ts';
import { planPlot } from './plan-plots.ts';
import type { PlanStorage } from './plan-storage.ts';
import { saveRevision } from './revision-store.ts';
import { drawingPackages, floorCalibrations, floorDetailConfirmations, floorRevisions, floors, planFiles, planSets, planSheets, projectRiserDrafts, projects, users } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const route = '/api/projects/:projectId/floors/:floorId';
const params = z.object({ projectId: uuid, floorId: uuid });
const revisionNumber = z.object({ number: z.coerce.number().int().positive().max(2147483647) });
const revisionPage = z.object({ page: z.coerce.number().int().positive().max(1_000_000).default(1) });
const exportParams = z.object({ projectId: uuid, format: z.enum(['pdf', 'csv']) });
const exportQuery = z.object({
  sheet: z.preprocess((input) => typeof input === 'string' ? [input] : input,
    z.array(z.string().regex(/^[a-f0-9-]{36}:\d{1,10}$/i)).min(1).max(maximumExportSheets)),
  discipline: z.enum(disciplines).optional(),
});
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

const objectEdit = z.object({ type: z.literal(['add', 'replace']), object });
const edits = z.array(z.discriminatedUnion('type', [
  objectEdit,
  z.object({ type: z.literal('delete'), id: uuid }),
  z.object({ type: z.literal('underlay'), value: z.object({ visible: z.boolean(), opacity: z.number().min(0).max(1) }) }),
])).max(maxDrawingEdits);
const saveInput = requestSchema.extend({
  baseRevision: version, mappingVersion: version, setupCalibrationId: version.nullable().optional(),
  packageVersion: uuid.nullable().optional(),
  plotVersionId: uuid.nullable().optional(),
  riserDraftId: uuid.optional(),
  aiReview: aiSaveInput.optional(), edits,
});
const packageInput = requestSchema.extend({
  expectedVersion: uuid.nullable(),
  drawing: z.object({
    baseRevision: version, mappingVersion: version, setupCalibrationId: version.nullable(),
    edits, redo: edits, aiStage: aiSaveInput.extend({ edits: z.array(objectEdit).max(maxDrawingEdits) }).optional(),
  }).nullable(),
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
    const { project, floorId, projectId, actor } = await access(request);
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
      const [workingPackage] = await tx.select({ version: drawingPackages.version, drawing: drawingPackages.drawing })
        .from(drawingPackages).where(and(eq(drawingPackages.floorId, floorId), eq(drawingPackages.actorId, actor.id)));
      const source = await linkedSheet(tx, floor);
      const plot = source ? await planPlot(tx, source.file) : null;
      const plotVersionId = plot?.id ?? null;
      const savedTransform = revision?.mappingVersion === floor.mappingVersion ? revision.transform : null;
      return {
        projectName: project.name, floorName: details?.name ?? floor.name,
        mapping: { version: floor.mappingVersion, sourcePageId: floor.sourcePageId, sourceVersion: floor.sourceVersion, sourceChecksum: floor.sourceChecksum },
        source: source ? { ...calibrationSource(floor, source), imageUrl: calibrationSource(floor, source).imageUrl + '&plot=' + (plotVersionId ?? 'original') } : null,
        plotVersionId,
        pendingPlot: Boolean(plotVersionId && revision && revision.mappingVersion === floor.mappingVersion && revision.plotVersionId !== plotVersionId),
        calibration: verified?.transform ?? savedTransform,
        calibrationId: verified?.id ?? null,
        pendingCalibration: Boolean(verified && !sameCalibration(savedTransform, verified.transform)),
        revision: revision ?? null, workingPackage: workingPackage ?? null,
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  app.post(route + '/drawing/package', { bodyLimit: 8 * 1024 * 1024 }, async (request) => {
    const { actor, floorId } = await access(request);
    const { drawing, expectedVersion, requestId } = writeInput(packageInput, request);
    return db.transaction(async (tx) => {
      const [floor] = await tx.select().from(floors)
        .where(eq(floors.id, floorId)).for('update');
      if (!floor) throw new RequestError(404, 'Floor was not found.');
      const key = and(eq(drawingPackages.floorId, floorId), eq(drawingPackages.actorId, actor.id));
      const [current] = await tx.select({ version: drawingPackages.version }).from(drawingPackages).where(key);
      if (drawing && current?.version === requestId) {
        const [match] = await tx.select({ version: drawingPackages.version }).from(drawingPackages)
          .where(and(key, sql`${drawingPackages.drawing} = ${JSON.stringify(drawing)}::jsonb`));
        if (!match) throw new RequestError(409, 'This autosave request already saved different edits.');
        return { version: requestId };
      }
      if (!drawing && !current) return { version: null };
      if ((current?.version ?? null) !== expectedVersion) {
        throw new RequestError(409, 'This drawing package changed in another window. Reopen the drawing before replacing it.');
      }
      if (!drawing) {
        await tx.delete(drawingPackages).where(key);
        return { version: null };
      }
      const [latest] = await tx.select().from(floorRevisions)
        .where(eq(floorRevisions.floorId, floorId)).orderBy(desc(floorRevisions.number)).limit(1);
      const [calibration] = await tx.select({ id: floorCalibrations.id }).from(floorCalibrations)
        .where(and(eq(floorCalibrations.floorId, floorId), eq(floorCalibrations.mappingVersion, floor.mappingVersion)))
        .orderBy(desc(floorCalibrations.id)).limit(1);
      if (drawing.baseRevision !== (latest?.number ?? 0) || drawing.mappingVersion !== floor.mappingVersion ||
          drawing.setupCalibrationId !== (calibration?.id ?? null)) {
        throw new RequestError(409, 'The revision or floor setup changed. Reopen the drawing before autosaving.');
      }
      const pending = [...drawing.edits, ...drawing.redo];
      if (pending.length > maxDrawingEdits) throw new RequestError(422, 'The drawing package contains too many edits.');
      if (pending.length) {
        try {
          const reopened = buildRevision(latest ?? null, {
            version: floor.mappingVersion, sourcePageId: floor.sourcePageId,
            sourceVersion: floor.sourceVersion, sourceChecksum: floor.sourceChecksum,
          }, { ...drawing, edits: pending });
          if (reopened.objects.length > Math.max(maxDrawingObjects, latest?.objects.length ?? 0)) {
            throw new RangeError('The drawing package contains too many objects.');
          }
        } catch (error) {
          if (error instanceof RangeError) throw new RequestError(422, error.message);
          throw error;
        }
      }
      await tx.insert(drawingPackages).values({ floorId, actorId: actor.id, version: requestId, drawing })
        .onConflictDoUpdate({ target: [drawingPackages.floorId, drawingPackages.actorId], set: { version: requestId, drawing } });
      return { version: requestId };
    });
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

  async function revisionFor(floorId: string, number: number) {
    const [revision] = await db.select().from(floorRevisions)
      .where(and(eq(floorRevisions.floorId, floorId), eq(floorRevisions.number, number)));
    if (!revision) throw new RequestError(404, 'Revision was not found.');
    return revision;
  }

  async function authorizedRevision(request: FastifyRequest) {
    const accessResult = await access(request);
    const { number } = readInput(revisionNumber, request.params);
    return { ...accessResult, revision: await revisionFor(accessResult.floorId, number) };
  }

  app.get(route + '/revisions/:number', async (request) => (await authorizedRevision(request)).revision);

  async function outputFor({ revision, floorId, project, projectId, actor }: Awaited<ReturnType<typeof authorizedRevision>>) {
    const transform = revision.transform;
    const checksum = revision.sourceChecksum;
    const [source, details, review, drafter] = await Promise.all([
      transform && checksum ? db.select({
        setId: planSets.id, sheet: planSheets, file: planFiles,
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
    const plot = source ? await planPlot(db, source.file, revision.plotVersionId ?? null) : null;
    const underlay = source && plot ? { ...source, storageKey: plot.storageKey, checksum: plot.sha256, plotId: plot.id } : null;
    const [riserEvent] = revision.riserDraftId ? await db.select().from(projectRiserDrafts).where(and(eq(projectRiserDrafts.id,revision.riserDraftId),eq(projectRiserDrafts.projectId,projectId))) : [];
    const riserSnapshot=riserEvent?{version:riserEvent.version,layout:effectiveLayout(riserEvent.draft,floorId),draft:riserEvent.draft}:undefined;
    const output: RevisionOutput = {
      revision, riserSnapshot, review, savedBy: drafter?.name ?? 'Unknown', createdAt: revision.createdAt.toISOString(),
      projectName: project.name, floorName: details?.decisions.floorName?.value || project.floorName,
      sheetNumber: details?.decisions.sheetNumber?.value || underlay?.sheet.sheetNumber || null,
      takeoff: materialTakeoff(revision),
      source: underlay && transform ? {
        sourcePageId: transform.sourcePageId, sourceVersion: transform.sourceVersion,
        widthPoints: underlay.sheet.widthPoints, heightPoints: underlay.sheet.heightPoints,
        imageUrl: `/api/projects/${projectId}/plan-sets/${underlay.setId}/pages/${underlay.sheet.page}/image?width=2000&plot=${underlay.plotId ?? 'original'}`,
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

  type SourceCopy = { key: string; checksum: string; bytes: Buffer };

  async function exportSheet(saved: Awaited<ReturnType<typeof authorizedRevision>>, previous?: SourceCopy) {
    if (saved.revision.transform?.status !== 'confirmed') throw new RequestError(409, 'Confirm the scale before exporting.');
    const { output, underlay } = await outputFor(saved);
    const checksum = underlay?.checksum;
    if (!underlay || !planStorage || !checksum) throw new RequestError(503, 'The original plan for this revision is unavailable.');
    if (previous?.key === underlay.storageKey && previous.checksum === checksum) {
      return { output, page: underlay.sheet.page, source: previous };
    }
    const bytes = await planStorage.read(underlay.storageKey);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== checksum) {
      throw new RequestError(503, 'The original plan for this revision is unavailable.');
    }
    return { output, page: underlay.sheet.page, source: { key: underlay.storageKey, checksum, bytes } };
  }

  async function renderSheet(output: RevisionOutput, source: SourceCopy, page: number, discipline?: string) {
    try { return await drawingPdf(output, source.bytes, page, discipline); }
    catch (error) {
      if (error instanceof RangeError) throw new RequestError(422, error.message);
      throw error;
    }
  }

  app.get(route + '/revisions/:number/pdf', { config: { rateLimit: { max: 24, timeWindow: '1 minute' } } }, async (request, reply) => {
    const saved = await authorizedRevision(request);
    const { output, page, source } = await exportSheet(saved);
    const bytes = await renderSheet(output, source, page);
    const { preview } = readInput(z.object({ preview: z.literal('1').optional() }), request.query);
    const filename = [filenamePart(saved.project.code, 'WPR'), filenamePart(output.floorName, 'Floor'), filenamePart(output.sheetNumber, 'Sheet'),
      'R' + saved.revision.number, ...(output.review.status === 'approved' ? [] : ['NOT-APPROVED']),
      dayFormat.format(saved.revision.createdAt)].join('_') + '.pdf';
    return reply.header('Content-Disposition', `${preview ? 'inline' : 'attachment'}; filename="${filename}"`)
      .header('X-Content-Type-Options', 'nosniff').type('application/pdf').send(bytes);
  });

  app.get('/api/projects/:projectId/riser-schedule',async (request,reply)=>{
    const actor=await requireUser(db,request);
    const {projectId}=readInput(z.object({projectId:uuid}),request.params);
    const {version,format}=readInput(z.object({version:z.coerce.number().int().nonnegative().optional(),format:z.enum(['json','pdf','xlsx']).default('json')}),request.query);
    const [project]=await db.select({name:projects.name,code:projects.code}).from(projects).where(and(eq(projects.id,projectId),projectVisibility(db,actor)));
    if(!project)throw new RequestError(404,'Project was not found.');
    const [event]=await db.select().from(projectRiserDrafts).where(and(eq(projectRiserDrafts.projectId,projectId),version===undefined?undefined:eq(projectRiserDrafts.version,version))).orderBy(desc(projectRiserDrafts.version)).limit(1);
    if(version!==undefined&&version!==0&&!event)throw new RequestError(404,'Riser draft version was not found.');
    const projectFloors=await db.select({id:floors.id,name:floors.name}).from(floors).where(eq(floors.projectId,projectId));
    const schedule=riserSchedule(event?.draft??{layouts:[],feeds:[],units:[],rangeLinks:[]},projectFloors,event?.version??0);
    if(format==='json')return schedule;
    const filename=filenamePart(project.code,'WPR')+'_Riser-schedule_v'+schedule.version+'.'+format;
    return reply.header('Content-Disposition','attachment; filename="'+filename+'"').header('X-Content-Type-Options','nosniff').type(format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(format==='pdf'?await schedulePdf(schedule,project.name):scheduleXlsx(schedule,project.name));
  });

  app.get('/api/projects/:projectId/drawing-set/:format', {
    config: { rateLimit: {
      max: 6,
      timeWindow: '1 minute',
      keyGenerator(request) {
        const project = uuid.safeParse((request.params as { projectId?: string } | undefined)?.projectId);
        return project.success ? `${request.ip}:${project.data.toLowerCase()}` : request.ip;
      },
    } },
  }, async (request, reply) => {
    const { projectId, format } = readInput(exportParams, request.params);
    const { sheet, discipline } = readInput(exportQuery, request.query);
    const actor = await requireUser(db, request);
    const [project] = await db.select({ name: projects.name, code: projects.code }).from(projects)
      .where(and(eq(projects.id, projectId), projectVisibility(db, actor)));
    if (!project) throw new RequestError(404, 'Project was not found.');
    const entries = sheet.map((value) => {
      const [floorId, number] = value.split(':');
      return { floorId: readInput(uuid, floorId), ...readInput(revisionNumber, { number }) };
    });
    if (new Set(entries.map(({ floorId }) => floorId)).size !== entries.length) {
      throw new RequestError(400, 'Select one saved revision per floor.');
    }
    const projectFloors = await db.select({ id: floors.id, name: floors.name }).from(floors).where(eq(floors.projectId, projectId));
    const names = new Map(projectFloors.map(({ id, name }) => [id, name]));
    const selected = await Promise.all(entries.map(async ({ floorId, number }) => {
      const floorName = names.get(floorId);
      if (!floorName) throw new RequestError(404, 'A selected floor was not found in this project.');
      return { actor, project: { ...project, floorName }, projectId, floorId, revision: await revisionFor(floorId, number) };
    }));
    const pdf = format === 'pdf' ? await PDFDocument.create() : null;
    pdf?.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
    pdf?.setTitle(`${project.name} · ${discipline ?? 'All disciplines'} · Drawing set`);
    const takeoff: Parameters<typeof drawingSetTakeoff>[0][number][] = [];
    let source: SourceCopy | undefined;
    let notApproved = false;
    let renderedBytes = 0;
    for (const entry of selected) {
      try {
        const rendered = await exportSheet(entry, source);
        source = rendered.source;
        const { output, page } = rendered;
        notApproved ||= output.review.status !== 'approved';
        const revision = discipline
          ? { ...output.revision, objects: output.revision.objects.filter((object) => object.discipline === discipline) }
          : output.revision;
        if (pdf) {
          const bytes = await renderSheet({ ...output, revision }, source, page, discipline);
          renderedBytes += bytes.length;
          if (renderedBytes > 48 * 1024 * 1024) throw new RequestError(422, 'The PDF set is too large. Export fewer sheets at once.');
          const [pageCopy] = await pdf.copyPages(await PDFDocument.load(bytes), [0]);
          pdf.addPage(pageCopy!);
        } else {
          takeoff.push({ floorName: output.floorName, sheetNumber: output.sheetNumber, revision: revision.number,
            rows: discipline ? materialTakeoff(revision) : output.takeoff });
        }
      } catch (error) {
        if (error instanceof RequestError) {
          throw new RequestError(error.statusCode, `${entry.project.floorName} · Revision ${entry.revision.number}: ${error.message}`);
        }
        throw error;
      }
    }
    const filename = [filenamePart(project.code, 'WPR'), filenamePart(discipline ?? 'All-disciplines', 'Drawing'),
      'drawing-set', ...(notApproved ? ['NOT-APPROVED'] : [])].join('_');
    reply.header('X-Content-Type-Options', 'nosniff');
    if (pdf) {
      return reply.header('Content-Disposition', `attachment; filename="${filename}.pdf"`)
        .type('application/pdf').send(Buffer.from(await pdf.save()));
    }
    return reply.header('Content-Disposition', `attachment; filename="${filename}_takeoff.csv"`)
      .type('text/csv; charset=utf-8').send(drawingSetTakeoff(takeoff));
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
