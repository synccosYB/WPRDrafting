import { alignSheets,mapSymbols } from '../../../src/domain/sheet-alignment.ts';
import { draftingAgentChoices,effectiveDraftingAgent } from '../../../src/domain/synccos-agents.ts';
import { privateAgentText,publicDetection } from './agent-privacy.ts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { fixtureTypes, floorBoundary, validFixtureArea } from '../../../src/domain/ai-drafting.ts';
import type { AiJobView, AiReferenceOptions } from '../../../src/domain/ai-drafting.ts';
import { RevisionConflict } from '../../../src/domain/revisions.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import { closeStaleAnalysis, aiEvidenceUrl, currentAiPin, fixtureReview, reviewedFixtures, sameAiPin } from './ai-jobs.ts';
import { aiReferenceHref, aiReferencesPerBatch, selectAiReferenceMode } from './ai-references.ts';
import { aiBatchProgress } from './ai-batches.ts';
import type { AiRuntime } from './ai-jobs.ts';
import type { Database } from './db.ts';
import { aiDecisions, aiJobs, floors, projects } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const path = '/api/projects/:projectId/floors/:floorId/ai/jobs';
const ids = z.object({ projectId: uuid, floorId: uuid });
const jobId = z.object({ jobId: uuid });
const version = z.number().int().min(0).max(2147483647);
const areaSchema=z.strictObject({left:z.number().min(0),top:z.number().min(0),right:z.number().max(1),bottom:z.number().max(1)})
    .refine(validFixtureArea);
const startInput = requestSchema.extend({
  auto:z.boolean().optional(),
  area:areaSchema.optional(),
  prompt: z.string().trim().min(1).max(1000), baseRevision: version, mappingVersion: version, calibrationId: version.nullable(),
  referenceMode: z.enum(['recommended', 'all', 'source']).default('all'),
  alignment:z.strictObject({sheetId:uuid,sourceId:uuid,fingerprint:z.string().length(64),symbols:z.string().max(4000),rows:z.string().min(1).max(6000),controls:z.number().int().min(3).max(29),verified:z.literal(true)}).optional(),
  agent:z.enum(draftingAgentChoices).default('automatic'),
}).strict();

export function registerAiDrafting(app: FastifyInstance, db: Database, runtime?: AiRuntime) {
  async function authorize(request: FastifyRequest) {
    const { projectId, floorId } = readInput(ids, request.params);
    const actor = await requireUser(db, request);
    const [row] = await db.select({ floor: floors }).from(floors).innerJoin(projects, eq(projects.id, floors.projectId))
      .where(and(eq(projects.id, projectId), eq(floors.id, floorId), projectVisibility(db, actor)));
    if (!row) throw new RequestError(404, 'Floor was not found.');
    return { actor, floor: row.floor };
  }

  app.post(path+'/boundary',async request=>{
    const {floor}=await authorize(request);
    const input=writeInput(requestSchema.extend({mappingVersion:version,version,area:areaSchema.nullable()}).strict(),request);
    return db.transaction(async tx=>{
      const [row]=await tx.select().from(floors).where(eq(floors.id,floor.id)).for('update');
      if(!row || row.mappingVersion!==input.mappingVersion || !row.sourcePageId)
        throw new RequestError(409,'Sheet changed. Reload the drawing.');
      const current=floorBoundary(row);
      if(current.version!==input.version)
        throw new RequestError(409,'Floor area changed. Reload the saved area before marking again.');
      const pin=await currentAiPin(tx,row,runtime);
      if(!pin?.sharedSheet)throw new RequestError(409,'A calibrated shared sheet is required.');
      const next={mappingVersion:row.mappingVersion,version:current.version+1,area:input.area};
      await tx.update(floors).set({fixtureBoundary:next}).where(eq(floors.id,row.id));
      return next;
    });
  });

  app.get(path, async (request) => {
    const { actor, floor } = await authorize(request);
    const jobs = await db.select({ job: aiJobs, decision: aiDecisions.decision }).from(aiJobs)
      .leftJoin(aiDecisions, eq(aiDecisions.jobId, aiJobs.id)).where(and(eq(aiJobs.floorId, floor.id), eq(aiJobs.actorId, actor.id)))
      .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id)).limit(10);
    const pin = await currentAiPin(db, floor, runtime);
    const result: AiJobView[] = await Promise.all(jobs.map(async ({ job, decision }) => ({
      area:job.pin.area, auto:job.pin.auto, reviewDraft: decision ? null : job.reviewDraft, registration: job.pin.registration, id: job.id, status: job.status === 'batch_queued' ? 'queued' : job.status === 'batch_running' ? 'running' : job.status,
      prompt: privateAgentText(job.prompt,job.pin.model), attempts: job.attempts, result: publicDetection(job.result,job.pin.model),
      error:job.error===null?null:privateAgentText(job.error,job.pin.model),
      decision, agent: effectiveDraftingAgent(job.pin.agent), chargeNanoUsd: job.chargeNanoUsd, stale: !sameAiPin(job.pin, pin),
      sheetAspect: job.pin.widthPoints / job.pin.heightPoints,
      progress: aiBatchProgress(job.pin, job.batches),
      referenceMode: job.pin.referenceMode ?? 'all',
      evidenceUrl: job.result ? await aiEvidenceUrl(db, floor.projectId, job.pin) : '',
    })));
    const references: AiReferenceOptions = {
      sourceId:pin?.sourcePageId, fingerprint:pin?.referenceScope?.fingerprint, selected: pin?.referenceScope?.total ?? 0, perBatch: aiReferencesPerBatch,
      sheets: pin?.referenceScope?.sheets.map((sheet) => ({
        id:sheet.id,widthPoints:sheet.widthPoints,heightPoints:sheet.heightPoints,label: sheet.label, href: aiReferenceHref(floor.projectId, sheet),
        relevance: sheet.relevance ?? 'review',
      })) ?? [],
    };
    return { boundary:floorBoundary(floor), enabled: Boolean(runtime), sharedSheet:!!pin?.sharedSheet, dwg:!!pin?.cad, ready: pin !== null, jobs: result, references };
  });

  app.post(path, { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { actor, floor } = await authorize(request);
    if (!runtime) throw new RequestError(503, 'The SyncCOS Drafting Specialist is not configured.');
    const input = writeInput(startInput, request);
    const agent=effectiveDraftingAgent(input.agent);
    if(input.auto && (input.referenceMode!=='source'||agent!=='drafting'||input.alignment))
      throw new RequestError(400,'Auto-detection uses only the current floor and Drafting Specialist.');
    const result = await db.transaction(async (tx) => {
      const [saved] = await tx.select().from(floors).where(eq(floors.id, floor.id)).for('update');
      if (!saved) throw new RequestError(404, 'Floor was not found.');
      const [prior] = await tx.select().from(aiJobs).where(eq(aiJobs.id, input.requestId));
      const matches = (pin: { baseRevision: number; mappingVersion: number; calibrationId: number | null }) =>
        pin.baseRevision === input.baseRevision && pin.mappingVersion === input.mappingVersion && pin.calibrationId === input.calibrationId;
      if (prior) {
        if (['left','top','right','bottom'].some(k=>prior.pin.area?.[k as keyof NonNullable<typeof prior.pin.area>]!==input.area?.[k as keyof NonNullable<typeof input.area>]) ||
          Boolean(prior.pin.auto)!==Boolean(input.auto) || prior.pin.registration?.input.controls !== input.alignment?.controls || prior.pin.registration?.input.symbols !== input.alignment?.symbols || prior.pin.registration?.input.rows !== input.alignment?.rows ||
            prior.pin.registration?.input.sheetId !== input.alignment?.sheetId ||
            prior.pin.registration?.input.fingerprint !== input.alignment?.fingerprint ||
            prior.pin.registration?.input.sourceId !== input.alignment?.sourceId ||
            prior.floorId !== floor.id || prior.actorId !== actor.id || prior.prompt !== input.prompt ||
          (prior.pin.referenceMode ?? 'all') !== input.referenceMode || effectiveDraftingAgent(prior.pin.agent)!==agent || !matches(prior.pin)) {
          throw new RequestError(409, 'This request ID is already used.');
        }
        return prior.id;
      }
      const pin = selectAiReferenceMode(await currentAiPin(tx, saved, runtime), input.referenceMode);
      if(input.area && !pin?.sharedSheet)throw new RequestError(409,'Sheet sharing changed. Reload the drawing.');
      if(input.auto && pin?.sharedSheet){
        const boundary=floorBoundary(saved);
        if(!boundary.area || !input.area ||
          (['left','right','top','bottom'] as const).some(k=>boundary.area![k]!==input.area![k]))
          throw new RequestError(409,'Floor area changed. Review the saved boundary before scanning.');
      }

      if(input.area && !input.auto)throw new RequestError(400,'A floor selection requires Auto-Detect Fixtures.');
      if (!pin || !matches(pin)) throw new RequestError(409, 'Confirm plan calibration and reload the drawing before running AI.');
      if (input.alignment) {
        const alignment=input.alignment;
        const sheet=pin.referenceScope?.sheets.find(s=>s.id===alignment.sheetId);
        if (!sheet?.widthPoints || !sheet.heightPoints || pin.sourcePageId!==alignment.sourceId ||
            pin.referenceScope?.fingerprint!==alignment.fingerprint)
          throw new RequestError(409,'Recheck alignment against the selected source pages.');
        try {
          pin.registration={input:alignment,label:sheet.label,result:alignSheets(alignment.rows,
            {widthPoints:sheet.widthPoints,heightPoints:sheet.heightPoints},
            {widthPoints:pin.widthPoints,heightPoints:pin.heightPoints},pin.calibration.scale,alignment.controls)};
          mapSymbols(alignment.symbols,pin.registration.result);
        } catch (error) {
          if(error instanceof RangeError) throw new RequestError(400,error.message);
          throw error;
        }
      }
      const active = and(eq(aiJobs.floorId, floor.id), eq(aiJobs.actorId, actor.id),
        inArray(aiJobs.status, ['queued', 'running', 'batch_queued', 'batch_running']));
      const [pending] = await tx.select({ id: aiJobs.id, pin: aiJobs.pin }).from(aiJobs).where(active);
      if (pending && !sameAiPin(pending.pin, pin)) {
        await closeStaleAnalysis(tx, and(active, eq(aiJobs.id, pending.id))!,
          'The drawing, selected sheets, or analysis configuration changed.');
      }
      const [job] = await tx.insert(aiJobs).values({ id: input.requestId, floorId: floor.id, actorId: actor.id,
        prompt: input.prompt, pin:{...pin,agent,auto:input.auto,area:input.area}, status: 'batch_queued' })
        .onConflictDoNothing().returning({ id: aiJobs.id });
      if (!job) throw new RequestError(409, 'An analysis is already running, or this request ID has been used.');
      return job.id;
    });
    return reply.code(202).send({ id: result });
  });

  app.post(path + '/:jobId/review-draft', async request => {
    const { actor, floor } = await authorize(request);
    const { jobId: id } = readInput(jobId, request.params);
    const key = z.string().regex(/^(0|[1-9][0-9]{0,4})$/);
    const input = writeInput(requestSchema.extend({
      checks:z.record(key,z.strictObject({x:z.string().max(32),y:z.string().max(32)})).optional(),
      answersOnly: z.boolean().optional(), version, choices: z.record(key, z.union([z.enum(fixtureTypes), z.literal('exclude'), z.literal('')])),
      resolutions: z.record(key, z.string().max(500)), note: z.string().max(500),
    }).strict(), request);
    return db.transaction(async tx => {
      const [current] = await tx.select().from(floors).where(eq(floors.id, floor.id)).for('update');
      const [job] = await tx.select().from(aiJobs).where(and(eq(aiJobs.id,id),
        eq(aiJobs.actorId,actor.id),eq(aiJobs.floorId,floor.id))).for('update');
      if (!current || !job) throw new RequestError(404,'Analysis was not found.');
      const [decision] = await tx.select().from(aiDecisions).where(eq(aiDecisions.jobId,id));
      const result = job.result;
      if (decision || !result || job.status !== 'succeeded' || (job.pin.agent === 'plan-analyst' && !input.answersOnly) ||
          (job.reviewDraft?.version ?? 0) !== input.version ||
          (!input.answersOnly && !sameAiPin(job.pin, await currentAiPin(tx,current,runtime)))) {
        throw new RequestError(409,'Review changed or unavailable. Reopen the drawing before saving.');
      }
      if (Object.keys(input.checks??{}).some(k=>+k>=result.fixtures.length) || Object.keys(input.choices).some(k => +k >= result.fixtures.length) ||
          Object.keys(input.resolutions).some(k => +k >= result.questions.length)) {
        throw new RequestError(400,'Review does not match this analysis.');
      }
      if (input.answersOnly && !result.questions.length)
        throw new RequestError(400,'This analysis has no questions.');
      const draft = {version:input.version+1, resolutions:input.resolutions,
        checks:input.answersOnly?job.reviewDraft?.checks:input.checks,
        choices:input.answersOnly ? job.reviewDraft?.choices ?? {} : input.choices,
        note:input.answersOnly ? job.reviewDraft?.note ?? '' : input.note};
      await tx.update(aiJobs).set({reviewDraft:draft}).where(eq(aiJobs.id,id));
      return draft;
    });
  });

  app.post(path + '/:jobId/stage', async (request) => {
    const { actor, floor } = await authorize(request);
    const { jobId: id } = readInput(jobId, request.params);
    const { review } = writeInput(requestSchema.extend({ review: fixtureReview }), request);
    try {
      const edits = await db.transaction(async (tx) => {
        const [current] = await tx.select().from(floors).where(eq(floors.id, floor.id)).for('update');
        if (!current) throw new RequestError(404, 'Floor was not found.');
        return reviewedFixtures(tx, current, actor.id, { jobId: id, review }, runtime);
      });
      return { edits };
    } catch (error) {
      if (error instanceof RevisionConflict) throw new RequestError(409, error.message);
      if (error instanceof RangeError) throw new RequestError(400, error.message);
      throw error;
    }
  });

  app.post(path + '/:jobId/discard', async (request) => {
    const { actor, floor } = await authorize(request);
    const { jobId: id } = readInput(jobId, request.params);
    writeInput(requestSchema, request);
    return db.transaction(async (tx) => {
      const [job] = await tx.select().from(aiJobs).where(and(eq(aiJobs.id, id), eq(aiJobs.floorId, floor.id), eq(aiJobs.actorId, actor.id))).for('update');
      if (!job) throw new RequestError(404, 'Analysis was not found.');
      if (job.status !== 'succeeded' && job.status !== 'failed') throw new RequestError(409, 'Wait for the analysis to finish before discarding it.');
      const [existing] = await tx.select().from(aiDecisions).where(eq(aiDecisions.jobId, id));
      if (existing?.decision === 'applied') throw new RequestError(409, 'This analysis is already part of a saved revision.');
      if (!existing) await tx.insert(aiDecisions).values({ jobId: id, decision: 'discarded' });
      return { discarded: true };
    });
  });
}
