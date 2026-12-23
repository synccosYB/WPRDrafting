import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sheetToWorld, worldToSheet, sheetToWorldRaw } from '../../../src/domain/calibration.ts';
import { maxCoordinateMm } from '../../../src/domain/drawing.ts';
import { alignGrid, gridFrame, inFrame, gridToleranceMm } from '../../../src/domain/grid-alignment.ts';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
import { floorFields, verifyFloorCalibration } from '../../../src/domain/floor-setup.ts';
import type { FloorDecisions, FloorSuggestions } from '../../../src/domain/floor-setup.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { digest } from './password.ts';
import { readFloorEvidence, readPlanLines } from './plan-pdf.ts';
import type { PlanStorage } from './plan-storage.ts';
import { drawingPackages, floorCalibrations, floorDetailConfirmations, floorRevisions, floors, floorSetupReceipts, planFiles, planSets, planSheets, projectGrids, projects } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const collection = '/api/projects/:projectId/floors';
const route = collection + '/:floorId';
const projectParams = z.object({ projectId: uuid });
const floorParams = projectParams.extend({ floorId: uuid });
const mappingVersion = z.number().int().nonnegative();
const versioned = requestSchema.extend({ mappingVersion });
const point = z.object({ x: z.number().min(-1e10).max(1e10), y: z.number().min(-1e10).max(1e10) });
const calibrationInput = z.object({
  sheetAnchor: point, worldAnchor: point, rotationDegrees: z.number().min(-360).max(360),
  handedness: z.union([z.literal(1), z.literal(-1)]),
  check: z.object({ sheet: point, expected: point }),
}).and(z.discriminatedUnion('method', [
  z.object({ method: z.literal('printed'), scaleText: z.string().trim().min(1).max(60) }),
  z.object({ method: z.literal('distance'), sheetEnd: point, distanceMm: z.number().positive().max(1e10) }),
]));
const gridInput = versioned.extend({
  reviewedOverlay:z.literal(true), priorId:z.number().int().positive().nullable(), baseRevision:z.number().int().nonnegative(),
  referenceFloorId: uuid, referenceCalibrationId: z.number().int().positive(),
  matches: z.array(z.object({ reference: point, target: point })).length(3),
});
const decisionInput = z.discriminatedUnion('choice', [
  z.object({ choice: z.literal('confirmed') }),
  z.object({ choice: z.literal('corrected'), value: z.string().trim().min(1).max(120) }),
  z.object({ choice: z.literal('unknown') }),
]);
const detailsInput = versioned.extend({
  decisions: z.object({
    floorName: decisionInput, scale: decisionInput, sheetNumber: decisionInput,
    discipline: decisionInput, elevation: decisionInput,
  }),
});
type Floor = typeof floors.$inferSelect;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

function forFloor(projectId: string, floorId: string) {
  return and(eq(floors.id, floorId), eq(floors.projectId, projectId));
}

function checkVersion(floor: Floor | undefined, version?: number): Floor {
  if (!floor) throw new RequestError(404, 'Floor was not found.');
  if (version !== undefined && version !== floor.mappingVersion) {
    throw new RequestError(409, 'The linked sheet changed. Reload floor setup before saving.');
  }
  return floor;
}

function reviewedSheets(db: Database | Transaction, projectId: string, ...filters: (ReturnType<typeof eq>)[]) {
  return db.select({ sheet: planSheets, set: planSets, file: planFiles }).from(planSheets)
    .innerJoin(planSets, eq(planSets.id, planSheets.planSetId))
    .innerJoin(planFiles, eq(planFiles.id, planSets.fileId))
    .$dynamic()
    .where(and(eq(planSets.projectId, projectId), eq(planFiles.projectId, projectId), isNotNull(planSheets.reviewedAt), eq(planSheets.excludedFromDrafting, false), ...filters));
}
type Sheet = Awaited<ReturnType<typeof reviewedSheets>>[number];

export function calibrationSource(floor: Floor, source: Sheet) {
  return {
    sourcePageId: source.sheet.id, sourceVersion: floor.sourceVersion!,
    sourceChecksum: floor.sourceChecksum, mappingVersion: floor.mappingVersion,
    widthPoints: source.sheet.widthPoints, heightPoints: source.sheet.heightPoints,
    imageUrl: `/api/projects/${floor.projectId}/plan-sets/${source.set.id}/pages/${source.sheet.page}/image?width=2000`,
  };
}

export async function linkedSheet(db: Database | Transaction, floor: Floor) {
  if (!floor.sourcePageId) return null;
  const [source] = await reviewedSheets(db, floor.projectId,
    eq(planSheets.id, floor.sourcePageId), eq(planSets.indexVersion, floor.sourceVersion!),
    eq(planFiles.sha256, floor.sourceChecksum!),
  );
  return source ?? null;
}

export function registerFloorSetup(app: FastifyInstance, db: Database, storage?: PlanStorage) {
  async function authorize(request: FastifyRequest, projectId: string) {
    const actor = await requireUser(db, request);
    const [project] = await db.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id, projectId), projectVisibility(db, actor)));
    if (!project) throw new RequestError(404, 'Project was not found.');
    return actor;
  }

  async function evidence(source: Sheet): Promise<FloorSuggestions | null> {
    if (source.sheet.setupEvidence !== null) return source.sheet.setupEvidence;
    let parsed: FloorSuggestions;
    try {
      const bytes = await storage?.read(source.file.storageKey);
      if (!bytes) return null;
      parsed = await readFloorEvidence(bytes, source.sheet.page);
    } catch {
      return null;
    }
    await db.update(planSheets).set({ setupEvidence: parsed })
      .where(and(eq(planSheets.id, source.sheet.id), isNull(planSheets.setupEvidence)));
    return parsed;
  }

  async function write(actorId: string, params: object, action: string, input: { requestId: string }, save: (tx: Transaction) => Promise<{ floorId: string; mappingVersion: number }>) {
    const payloadHash = digest(JSON.stringify({ action, params, input }));
    return db.transaction(async (tx) => {
      const key = `floor-setup:${actorId}:${input.requestId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
      const [prior] = await tx.select().from(floorSetupReceipts).where(and(
        eq(floorSetupReceipts.actorId, actorId), eq(floorSetupReceipts.requestId, input.requestId),
      ));
      if (prior) {
        if (prior.payloadHash !== payloadHash) throw new RequestError(409, 'That request ID was already used.');
        return prior.result;
      }
      const result = await save(tx);
      await tx.insert(floorSetupReceipts).values({ actorId, requestId: input.requestId, payloadHash, result });
      return result;
    });
  }

  async function getFloor(projectId: string, floorId: string) {
    const [floor] = await db.select().from(floors).where(forFloor(projectId, floorId));
    return checkVersion(floor);
  }

  app.get(collection, async (request) => {
    const { projectId } = readInput(projectParams, request.params);
    await authorize(request, projectId);
    return db.select().from(floors).where(eq(floors.projectId, projectId)).orderBy(asc(floors.name));
  });

  app.post(collection, async (request, reply) => {
    const params = readInput(projectParams, request.params);
    const actor = await authorize(request, params.projectId);
    const input = writeInput(requestSchema.extend({ name: z.string().trim().min(1).max(120) }), request);
    const result = await write(actor.id, params, 'create', input, async (tx) => {
      const id = crypto.randomUUID();
      await tx.insert(floors).values({ id, projectId: params.projectId, name: input.name });
      return { floorId: id, mappingVersion: 0 };
    });
    return reply.code(201).send(result);
  });

  app.post(route + '/page', async (request) => {
    const params = readInput(floorParams, request.params);
    const { projectId, floorId } = params;
    const actor = await authorize(request, projectId);
    const input = writeInput(versioned.extend({ sourcePageId: uuid.nullable(), moveFromFloorId: uuid.optional(), shareSource: z.boolean().optional() }), request);
    return write(actor.id, params, 'page', input, async (tx) => {
      // The Plan Sets review route also locks the sheet before creating its floor.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:' + projectId}, 0))`);
      const [source] = input.sourcePageId ? await reviewedSheets(tx, projectId, eq(planSheets.id, input.sourcePageId)).for('update', { of: planSheets }) : [];
      if (input.sourcePageId && !source) throw new RequestError(404, 'Reviewed sheet was not found.');
      const [row] = await tx.select().from(floors).where(forFloor(projectId, floorId)).for('update');
      const floor = checkVersion(row, input.mappingVersion);
      const next = {
        sourcePageId: source?.sheet.id ?? null, sourceVersion: source?.set.indexVersion ?? null,
        sourceChecksum: source?.file.sha256 ?? null,
      };
      if (next.sourcePageId === floor.sourcePageId && next.sourceVersion === floor.sourceVersion &&
          next.sourceChecksum === floor.sourceChecksum) return { floorId, mappingVersion: floor.mappingVersion };
      if (source) {
        const assigned = (await tx.select({ id: floors.id }).from(floors)
          .where(and(eq(floors.projectId, projectId), eq(floors.sourcePageId, source.sheet.id)))).filter(({ id }) => id !== floorId);
        if (input.shareSource) {
          if (input.moveFromFloorId || source.sheet.purpose !== 'floor_plan') throw new RequestError(409, 'Only floor-plan sheets can be shared without moving them.');
        } else if (assigned.length) {
          const existing = assigned[0];
          if (assigned.length !== 1 || !existing || existing.id !== input.moveFromFloorId) {
            throw new RequestError(409, 'Confirm a move from the only linked floor or explicitly share the floor plan.');
          }
          await tx.update(floors).set({
            sourcePageId: null, sourceVersion: null, sourceChecksum: null,
            mappingVersion: sql`${floors.mappingVersion} + 1`,
          }).where(forFloor(projectId, existing.id));
        } else if (input.moveFromFloorId) {
          throw new RequestError(409, 'The sheet assignment changed. Reload floor setup before moving it.');
        }
      }
      const version = floor.mappingVersion + 1;
      await tx.update(floors).set({ ...next, mappingVersion: version }).where(eq(floors.id, floorId));
      return { floorId, mappingVersion: version };
    });
  });

  async function getDetails(floor: Floor, source: Sheet | null) {
    if (!source) return { suggestions: {}, evidenceAvailable: false, decisions: null };
    const [saved] = await db.select().from(floorDetailConfirmations).where(and(
      eq(floorDetailConfirmations.floorId, floor.id),
      eq(floorDetailConfirmations.mappingVersion, floor.mappingVersion),
    )).orderBy(desc(floorDetailConfirmations.id)).limit(1);
    if (saved) return { suggestions: saved.evidence, evidenceAvailable: true, decisions: saved.decisions };
    const suggestions = await evidence(source);
    return { suggestions: suggestions ?? {}, evidenceAvailable: suggestions !== null, decisions: null };
  }

  app.get(route + '/setup', async (request) => {
    const { projectId, floorId } = readInput(floorParams, request.params);
    await authorize(request, projectId);
    const floor = await getFloor(projectId, floorId);
    const [sheets, occupied, source, [savedCalibration]] = await Promise.all([
      reviewedSheets(db, projectId).orderBy(asc(planFiles.name), asc(planSheets.page)),
      db.select({ id: floors.id, name: floors.name, sheetId: floors.sourcePageId }).from(floors)
        .where(and(eq(floors.projectId, projectId), isNotNull(floors.sourcePageId))),
      linkedSheet(db, floor),
      db.select({ id: floorCalibrations.id, inputs: floorCalibrations.inputs, verification: floorCalibrations.verification, gridEvidence: floorCalibrations.gridEvidence }).from(floorCalibrations)
        .where(and(eq(floorCalibrations.floorId, floorId), eq(floorCalibrations.mappingVersion, floor.mappingVersion)))
        .orderBy(desc(floorCalibrations.id)).limit(1),
    ]);
    return {
      floor,
      sheets: sheets.map(({ sheet, file }) => ({
        id: sheet.id, label: [file.name, `Page ${sheet.page}`, sheet.sheetNumber, sheet.title].filter(Boolean).join(' · '),
        purpose: sheet.purpose,
        assignedTo: occupied.filter((floor) => floor.sheetId === sheet.id).sort(compareFloorNames)[0] ?? null,
        linkedFloors: occupied.filter((floor) => floor.sheetId === sheet.id).sort(compareFloorNames).map(({ id, name }) => ({ id, name })),
      })),
      source: source ? calibrationSource(floor, source) : null,
      details: await getDetails(floor, source), calibration: savedCalibration ?? null,
    };
  });

  app.get(route + '/details', async (request) => {
    const { projectId, floorId } = readInput(floorParams, request.params);
    await authorize(request, projectId);
    const floor = await getFloor(projectId, floorId);
    return { mappingVersion: floor.mappingVersion, ...await getDetails(floor, await linkedSheet(db, floor)) };
  });

  app.post(route + '/details', async (request) => {
    const params = readInput(floorParams, request.params);
    const { projectId, floorId } = params;
    const actor = await authorize(request, projectId);
    const input = writeInput(detailsInput, request);
    const initial = await getFloor(projectId, floorId);
    const source = initial.mappingVersion === input.mappingVersion ? await linkedSheet(db, initial) : null;
    const suggestions = source ? await evidence(source) ?? {} : {};
    return write(actor.id, params, 'details', input, async (tx) => {
      const [row] = await tx.select().from(floors).where(forFloor(projectId, floorId)).for('update');
      const floor = checkVersion(row, input.mappingVersion);
      if (!source || floor.sourcePageId !== source.sheet.id) throw new RequestError(409, 'Link a reviewed sheet before confirming details.');
      const decisions = Object.fromEntries(floorFields.map(([key, label, max]) => {
        const decision = input.decisions[key];
        if (decision.choice === 'unknown') return [key, { choice: 'unknown', value: null }];
        const value = decision.choice === 'corrected' ? decision.value : suggestions[key]?.value;
        if (!value || value.length > max) throw new RequestError(422, `Correct ${label} or mark it unknown.`);
        return [key, { choice: decision.choice, value }];
      })) as FloorDecisions;
      await tx.insert(floorDetailConfirmations).values({
        floorId, mappingVersion: floor.mappingVersion, sourcePageId: source.sheet.id,
        decisions, evidence: suggestions, confirmedBy: actor.id,
      });
      return { floorId, mappingVersion: floor.mappingVersion };
    });
  });

  app.get(route + '/calibration-source', async (request) => {
    const { projectId, floorId } = readInput(floorParams, request.params);
    await authorize(request, projectId);
    const { mappingVersion: version } = readInput(z.object({ mappingVersion: z.coerce.number().int().nonnegative().optional() }), request.query);
    const floor = checkVersion(await getFloor(projectId, floorId), version);
    const source = await linkedSheet(db, floor);
    if (!source) throw new RequestError(409, 'Link a reviewed sheet before calibrating.');
    return calibrationSource(floor, source);
  });

  app.get(route + '/calibration-lines', async (request, reply) => {
    const { projectId, floorId } = readInput(floorParams, request.params);
    await authorize(request, projectId);
    const { mappingVersion: version } = readInput(z.object({ mappingVersion: z.coerce.number().int().nonnegative() }), request.query);
    const floor = checkVersion(await getFloor(projectId, floorId), version);
    const source = await linkedSheet(db, floor);
    if (!source || !storage) throw new RequestError(409, 'The linked plan is unavailable.');
    const region = z.object({ x: z.coerce.number().finite().nonnegative(), y: z.coerce.number().finite().nonnegative() }).safeParse(request.query);
    if (region.success) {
      const pdf = await storage.read(source.file.storageKey);
      if (!pdf) throw new RequestError(503, 'The original plan is temporarily unavailable.');
      const { x,y } = region.data;
      const lines = (await readPlanLines(pdf, source.sheet.page, true)).filter(([a,b,c,d]) =>
        Math.min(a,c)<=x+40 && Math.max(a,c)>=x-40 && Math.min(b,d)<=y+40 && Math.max(b,d)>=y-40);
      if (lines.length>5000) throw new RequestError(422, 'Too many segments in this region.');
      return reply.send(lines);
    }
    const cad = source.file.cadSheets?.[source.sheet.page - 1];
    const key = `plans/projects/${projectId}/linework/${cad ? 'cad-v1' : 'v1'}/${source.file.sha256}/${source.sheet.page}.json`;
    const cached = await storage.read(key);
    if (cached) return reply.type('application/json').send(cached);
    const pdf = await storage.read(source.file.storageKey);
    if (!pdf) throw new RequestError(503, 'The original plan is temporarily unavailable.');
    const cadLines = cad?.dimensions.map(({ start, end }) => [start.x, start.y, end.x, end.y]) ?? [];
    const content = Buffer.from(JSON.stringify([...cadLines, ...await readPlanLines(pdf, source.sheet.page)]));
    try { await storage.write(key, content); } catch { request.log.warn('Could not cache plan linework'); }
    return reply.type('application/json').send(content);
  });

  async function latestCalibration(db: Database | Transaction, floor: Floor) {
    const [row] = await db.select().from(floorCalibrations).where(and(
      eq(floorCalibrations.floorId, floor.id), eq(floorCalibrations.mappingVersion, floor.mappingVersion),
    )).orderBy(desc(floorCalibrations.id)).limit(1);
    return row;
  }
  async function isMember(query:Database,floor:Floor,frame:number) {
    const c=await latestCalibration(query,floor);
    return !!c && inFrame(c,frame);
  }
  function cadEvidence(source: Sheet) {
    return source.file.cadSheets?.[source.sheet.page - 1] ?? null;
  }
  app.get(route + '/grid-alignment', async (request) => {
    const { projectId, floorId } = readInput(floorParams, request.params);
    await authorize(request, projectId);
    const floor = await getFloor(projectId, floorId);
    const source = await linkedSheet(db, floor);
    if (!source) throw new RequestError(409, 'Link a reviewed floor plan first.');
    const [grid] = await db.select().from(projectGrids).where(eq(projectGrids.projectId, projectId));
    const candidates = await db.select().from(floors).where(eq(floors.projectId, projectId));
    const root = grid && candidates.find(c=>c.id===grid.referenceFloorId);
    const current = root && await latestCalibration(db,root);
    const [last] = await db.select({number:floorRevisions.number}).from(floorRevisions)
      .where(eq(floorRevisions.floorId,floorId)).orderBy(desc(floorRevisions.number)).limit(1);
    const options = [];
    for (const candidate of candidates) {
      if (candidate.id === floorId) continue;
      const calibration = await latestCalibration(db, candidate);
      const referenceSource = await linkedSheet(db, candidate);
      if (!calibration || !referenceSource || calibration.transform.status !== 'confirmed') continue;
      if (grid && (!current || current.id!==grid.referenceCalibrationId ||
          !inFrame(calibration,gridFrame(current)) || (calibration.id!==current.id &&
          (!calibration.gridEvidence || candidate.sourcePageId!==floor.sourcePageId || candidate.sourceVersion!==floor.sourceVersion)))) continue;
      options.push({ floorId: candidate.id, name: candidate.name, calibrationId: calibration.id,
        transform: calibration.transform, source: calibrationSource(candidate, referenceSource), cad: cadEvidence(referenceSource),
        gridEvidence: calibration.gridEvidence });
    }
    return { baseRevision:last?.number??0, member:!!current && !!grid && current.id===grid.referenceCalibrationId && await isMember(db,floor,gridFrame(current)), references: options, cad: cadEvidence(source), grid };
  });

  app.post(route + '/grid-reference', async request => {
    const params = readInput(floorParams, request.params);
    const { projectId, floorId } = params;
    const actor = await authorize(request, projectId);
    const input = writeInput(versioned.extend({ calibrationId: z.number().int().positive(), confirmed: z.literal(true), previousId:z.number().int().positive().optional() }), request);
    return write(actor.id, params, 'grid-reference', input, async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:' + projectId}, 0))`);
      const [row] = await tx.select().from(floors).where(forFloor(projectId, floorId)).for('update');
      const floor = checkVersion(row, input.mappingVersion);
      const ref = await latestCalibration(tx, floor);
      if (!ref || ref.id !== input.calibrationId || !ref.verification.passed ||
          ref.transform.status !== 'confirmed' || ref.transform.sourcePageId !== floor.sourcePageId ||
          ref.transform.sourceVersion !== floor.sourceVersion || !await linkedSheet(tx, floor))
        throw new RequestError(409, 'Plan or calibration changed. Reopen setup and verify the points.');
      const [grid] = await tx.select().from(projectGrids).where(eq(projectGrids.projectId, projectId));
      if (grid && grid.referenceCalibrationId !== ref.id) {
        const [old]=await tx.select().from(floors).where(forFloor(projectId,grid.referenceFloorId));
        const current=old && await latestCalibration(tx,old);
        if (!current || current.id!==grid.referenceCalibrationId || input.previousId!==current.id ||
            !inFrame(ref,gridFrame(current)) || ref.verification.errorMm>gridToleranceMm)
          throw new RequestError(409,'Align this floor to the current reference before switching. Refresh setup.');
        await tx.update(projectGrids).set({referenceFloorId:floorId,referenceCalibrationId:ref.id}).where(eq(projectGrids.projectId,projectId));
      }
      if (!grid) await tx.insert(projectGrids).values({projectId, referenceFloorId:floorId, referenceCalibrationId:ref.id});
      return {floorId, mappingVersion:floor.mappingVersion};
    });
  });

  app.post(route + '/grid-alignment', async (request) => {
    const params = readInput(floorParams, request.params);
    const { projectId, floorId } = params;
    const actor = await authorize(request, projectId);
    const input = writeInput(gridInput, request);
    if (input.referenceFloorId === floorId) throw new RequestError(422, 'Select a different reference floor.');
    return write(actor.id, params, 'grid-alignment', input, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:' + projectId}, 0))`);
      const rows = await tx.select().from(floors).where(and(eq(floors.projectId, projectId),
        sql`${floors.id} in (${floorId}, ${input.referenceFloorId})`)).orderBy(asc(floors.id)).for('update');
      const floor = checkVersion(rows.find(row => row.id === floorId), input.mappingVersion);
      const reference = checkVersion(rows.find(row => row.id === input.referenceFloorId));
      const [source, referenceSource, prior, ref] = await Promise.all([
        linkedSheet(tx, floor), linkedSheet(tx, reference), latestCalibration(tx, floor), latestCalibration(tx, reference),
      ]);
      if (!source || !referenceSource || !ref || ref.id !== input.referenceCalibrationId || ref.transform.status !== 'confirmed')
        throw new RequestError(409, 'The reference or linked plan changed. Reload and confirm the points again.');
      const [revision]=await tx.select().from(floorRevisions).where(eq(floorRevisions.floorId,floorId))
        .orderBy(desc(floorRevisions.number)).limit(1);
      if ((prior?.id??null)!==input.priorId || (revision?.number??0)!==input.baseRevision)
        throw new RequestError(409,'Drawing or calibration changed. Reload and review the overlay again.');
      const packages=await tx.select().from(drawingPackages).where(eq(drawingPackages.floorId,floorId)).for('update');
      if (packages.some(({drawing:d})=>d.edits.length || d.redo.length || d.aiStage))
        throw new RequestError(409,'Save outstanding drawing edits and finish fixture reviews before aligning.');
      const [grid] = await tx.select().from(projectGrids).where(eq(projectGrids.projectId, projectId));
      let rootCalibrationId = ref.id;
      if(prior && !grid) throw new RequestError(409,'Confirm a reference floor first.');
      if (grid) {
        const [root] = await tx.select().from(floors).where(forFloor(projectId, grid.referenceFloorId));
        const currentRoot = root && await latestCalibration(tx, root);
        if (!root || !currentRoot || currentRoot.id !== grid.referenceCalibrationId || !await linkedSheet(tx, root))
          throw new RequestError(409, 'The building grid reference changed. Grid alignment is locked until the reference is reviewed.');
        rootCalibrationId=gridFrame(currentRoot);
        if (prior && inFrame(prior,rootCalibrationId)) throw new RequestError(409,'Already on this grid.');
        if (ref.id !== currentRoot.id && (!ref.gridEvidence || !inFrame(ref,rootCalibrationId) ||
            floor.sourcePageId !== reference.sourcePageId || floor.sourceVersion !== reference.sourceVersion ||
            floor.sourceChecksum !== reference.sourceChecksum || input.matches.some(m => m.reference.x !== m.target.x || m.reference.y !== m.target.y)))
          throw new RequestError(409, 'Use the building reference for a different sheet. Only identical points on the same source can reuse an aligned floor.');
      }
      let result: ReturnType<typeof alignGrid>;
      try {
        result = alignGrid(ref.transform, calibrationSource(reference, referenceSource), calibrationSource(floor, source), input.matches, cadEvidence(source)?.scale);
      } catch (error) {
        if (error instanceof RangeError) throw new RequestError(422, error.message);
        throw error;
      }
      if (grid && ref.id !== grid.referenceCalibrationId && ref.gridEvidence) {
        // Identical immutable source: reuse the actual transform, not a repeatedly rounded fit.
        result = { transform: ref.transform, inputs: ref.inputs, verification: ref.verification, errorsMm: ref.gridEvidence.errorsMm };
      }
      if (!result.verification.passed || result.errorsMm.length!==3 || !result.errorsMm.every(e=>e>=0 && e<=gridToleranceMm)) throw new RequestError(422, `Building grid error is ${result.verification.errorMm.toFixed(3)} mm. Limit 2 mm; no calibration was saved.`);
      if (revision) {
        const from=revision.transform;
        if (!from || from.status!=='confirmed' || revision.mappingVersion!==floor.mappingVersion ||
            revision.sourceChecksum!==floor.sourceChecksum || from.sourcePageId!==floor.sourcePageId ||
            from.sourceVersion!==floor.sourceVersion || revision.riserDraftId)
          throw new RequestError(409,'Review the saved revision’s source and riser links before migrating.');
        const objects=revision.objects.map(object=>({...object,points:object.points.map(p=>{
          const sheet=worldToSheet(p,from);
          const next=sheetToWorld(sheet,result.transform);
          const back=sheetToWorldRaw(worldToSheet(next,result.transform),from);
          if (!(Math.hypot(back.x-p.x,back.y-p.y)<=gridToleranceMm) ||
              Math.max(Math.abs(next.x),Math.abs(next.y))>maxCoordinateMm)
            throw new RequestError(422,'Drawing migration exceeds the permitted coordinate range or tolerance.');
          return next;
        })}));
        await tx.insert(floorRevisions).values({floorId,number:revision.number+1,objects,
          transform:result.transform,underlay:revision.underlay,sourceChecksum:revision.sourceChecksum,
          mappingVersion:floor.mappingVersion,plotVersionId:revision.plotVersionId,savedBy:actor.id});
      }
      if (packages.length) await tx.delete(drawingPackages).where(eq(drawingPackages.floorId,floorId));
      if (!grid) await tx.insert(projectGrids).values({ projectId, referenceFloorId: reference.id, referenceCalibrationId: ref.id });
      await tx.insert(floorCalibrations).values({
        floorId, mappingVersion: floor.mappingVersion, sourcePageId: source.sheet.id,
        transform: result.transform, inputs: result.inputs, verification: result.verification, confirmedBy: actor.id,
        gridEvidence: {referenceFloorId: reference.id, referenceCalibrationId: ref.id, rootCalibrationId, matches: input.matches, errorsMm: result.errorsMm},
      });
      return { floorId, mappingVersion: floor.mappingVersion };
    });
  });

  app.post(route + '/calibration', async (request) => {
    const params = readInput(floorParams, request.params);
    const { projectId, floorId } = params;
    const actor = await authorize(request, projectId);
    const input = writeInput(versioned.extend({ calibration: calibrationInput }), request);
    return write(actor.id, params, 'calibration', input, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:' + projectId}, 0))`);
      const [row] = await tx.select().from(floors).where(forFloor(projectId, floorId)).for('update');
      const floor = checkVersion(row, input.mappingVersion);
      const source = await linkedSheet(tx, floor);
      if (!source) throw new RequestError(409, 'Link a reviewed sheet before calibrating.');
      const [grid] = await tx.select().from(projectGrids).where(eq(projectGrids.projectId, projectId));
      const prior = await latestCalibration(tx, floor);
      const [selected]=grid?await tx.select().from(floorCalibrations).where(eq(floorCalibrations.id,grid.referenceCalibrationId)):[];
      if (grid && (grid.referenceFloorId === floorId || prior?.gridEvidence || (prior && selected && inFrame(prior,gridFrame(selected)))))
        throw new RequestError(409, 'This floor participates in the building grid. Review the grid before changing its calibration.');
      let verified: ReturnType<typeof verifyFloorCalibration>;
      try {
        verified = verifyFloorCalibration(calibrationSource(floor, source), input.calibration);
      } catch (error) {
        if (error instanceof RangeError) throw new RequestError(422, error.message);
        throw error;
      }
      if (!verified.verification.passed) {
        throw new RequestError(422, `Verification error is ${verified.verification.errorMm.toFixed(3)} mm. The limit is 0.5 mm.`);
      }
      await tx.insert(floorCalibrations).values({
        floorId, mappingVersion: floor.mappingVersion, sourcePageId: source.sheet.id,
        ...verified, inputs: input.calibration, confirmedBy: actor.id,
      });
      return { floorId, mappingVersion: floor.mappingVersion };
    });
  });
}
