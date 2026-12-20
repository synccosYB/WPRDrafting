import { alias } from 'drizzle-orm/pg-core';
import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sameCalibration } from '../../../src/domain/drawing.ts';
import { fixtureTypes } from '../../../src/domain/ai-drafting.ts';
import { matchValidationDrawing, minimumValidationCases } from '../../../src/domain/rule-validation.ts';
import { readInput, RequestError, requestSchema, requireUser, uuid, writeInput } from './accounts.ts';
import { eligibleValidation, lockRuleEvidence, teachingContamination } from './active-wpr-rules.ts';
import type { AiRuntime } from './ai-jobs.ts';
import type { Database } from './db.ts';
import { floorRevisions, planFiles, planSets, planSheets, wprRuleActivationReceipts, wprRuleActivations, wprRules, wprRuleVersions,
  wprValidationCases, wprValidations } from './schema.ts';

const revisionNumber = z.number().int().positive().max(2147483647);
const caseInput = requestSchema.extend({
  name: z.string().trim().min(1).max(160), prompt: z.string().trim().min(1).max(1000),
  floorId: uuid, baseline: revisionNumber, reference: revisionNumber,
});
const runInput = requestSchema.extend({
  versionId: uuid,
  caseIds: z.array(uuid).min(minimumValidationCases).max(20).refine((ids) => new Set(ids).size === ids.length, 'Choose independent cases.'),
});
const caseContaminated = teachingContamination(sql`${wprValidationCases.checksum}`, sql`${wprValidationCases.page}`);
const payloadHash = (input: object) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

export function registerRuleValidation(app: FastifyInstance, db: Database, runtime?: AiRuntime) {
  app.get('/api/validation-cases', async (request) => {
    await requireUser(db, request, true);
    const baseline = alias(floorRevisions, 'base_revision');
    // Only compare single additions on the same calibrated floor. Never send target points to detection.
    const rows = await db.select({
      revision: floorRevisions.number, sheet: wprValidationCases.sheetId, floor: floorRevisions.floorId,
      calibration: floorRevisions.transform, mapping: floorRevisions.mappingVersion,
      additions: sql<{label:string; points:{x:number;y:number}[]}[]>`(
        select coalesce(jsonb_agg(jsonb_build_object('label', item->'label', 'points', item->'points')), '[]'::jsonb)
        from jsonb_array_elements(${floorRevisions.objects}) item
        where not exists (select 1 from jsonb_array_elements(${baseline.objects}) orig where orig->>'id'=item->>'id')
      )`,
      id: wprValidationCases.id, name: wprValidationCases.name, baselineId: wprValidationCases.baselineId,
      referenceId: wprValidationCases.referenceId, prompt: wprValidationCases.prompt, available: sql<boolean>`not ${caseContaminated}`,
        }).from(wprValidationCases)
      .innerJoin(floorRevisions, eq(floorRevisions.id, wprValidationCases.referenceId))
      .innerJoin(baseline, eq(baseline.id, wprValidationCases.baselineId))
      .orderBy(desc(wprValidationCases.createdAt), desc(wprValidationCases.id));
    return { cases: rows.map(({sheet,floor,calibration,mapping,additions,...view}) => {
      const [item] = additions;
      if (!item || additions.length !== 1 || item.points.length !== 1) return view;
      const newer = rows.filter(row => row.sheet === sheet && row.floor === floor && row.mapping === mapping &&
        row.revision > view.revision && row.available && sameCalibration(calibration,row.calibration) &&
        row.additions.length === 1 && row.additions[0]?.label === item.label && row.additions[0].points.length === 1)
        .sort((a,b)=>b.revision-a.revision)[0];
      if (!newer) return view;
      const a=item.points[0]!, b=newer.additions[0]!.points[0]!;
      return {...view, comparison:{revision:newer.revision, distanceMm:Math.hypot(a.x-b.x,a.y-b.y)}};
    }) };
  });

  app.post('/api/validation-cases', async (request, reply) => {
    const actor = await requireUser(db, request, true);
    const input = writeInput(caseInput, request);
    const hash = payloadHash(input);
    if (input.reference <= input.baseline) throw new RequestError(400, 'Choose a reference revision saved after the baseline.');
    const result = await db.transaction(async (tx) => {
      await lockRuleEvidence(tx);
      const [old] = await tx.select().from(wprValidationCases).where(eq(wprValidationCases.id, input.requestId));
      if (old) {
        if (old.requestHash !== hash || old.authoredBy !== actor.id) throw new RequestError(409, 'That request ID was already used.');
        return { caseId: old.id };
      }
      const revisions = await tx.select().from(floorRevisions)
        .where(and(eq(floorRevisions.floorId, input.floorId), inArray(floorRevisions.number, [input.baseline, input.reference])))
        .orderBy(desc(floorRevisions.number));
      const [reference, baseline] = revisions;
      if (!reference || !baseline) throw new RequestError(404, 'One or both saved revisions were not found for this floor.');
      const transform = baseline.transform;
      if (transform?.status !== 'confirmed' || reference.mappingVersion !== baseline.mappingVersion ||
        !baseline.sourceChecksum || reference.sourceChecksum !== baseline.sourceChecksum || !sameCalibration(transform, reference.transform)) {
        throw new RequestError(409, 'Both revisions must use the same sheet and confirmed calibration.');
      }
      const [sheet] = await tx.select({ id: planSheets.id, page: planSheets.page, checksum: planFiles.sha256,
        contaminated: teachingContamination(sql`${planFiles.sha256}`, sql`${planSheets.page}`),
      }).from(planSheets).innerJoin(planSets, eq(planSheets.planSetId, planSets.id))
        .innerJoin(planFiles, eq(planSets.fileId, planFiles.id)).where(and(eq(planSheets.id, transform.sourcePageId),
          eq(planSets.indexVersion, transform.sourceVersion), eq(planFiles.sha256, baseline.sourceChecksum)));
      if (!sheet || sheet.contaminated) throw new RequestError(409, 'The held-out source is unavailable or has already been used for teaching.');
      const baselineById = new Map(baseline.objects.map((object) => [object.id, object]));
      const expectedById = new Map(reference.objects.map((object) => [object.id, object]));
      const additions = reference.objects.filter(({ id }) => !baselineById.has(id));
      if (!additions.length || additions.length > 40 || additions.some((object) =>
        object.discipline !== 'Plumbing' || object.kind !== 'fixture' || !fixtureTypes.some((type) => type === object.label)) ||
        baseline.objects.some((object) => {
          const expected = expectedById.get(object.id);
          return !expected || !matchValidationDrawing([object], [expected]);
        })) {
        throw new RequestError(409, 'The reference must preserve the baseline and add between one and 40 supported plumbing fixtures.');
      }
      await tx.insert(wprValidationCases).values({
        id: input.requestId, name: input.name, prompt: input.prompt, authoredBy: actor.id, requestHash: hash,
        sheetId: sheet.id, checksum: sheet.checksum, page: sheet.page, baselineId: baseline.id, referenceId: reference.id,
      });
      return { caseId: input.requestId };
    });
    return reply.code(201).send(result);
  });

  app.post('/api/validations', async (request, reply) => {
    const actor = await requireUser(db, request, true);
    if (!runtime) throw new RequestError(503, 'Configure AI Drafting before running rule validation.');
    const input = writeInput(runInput, request);
    const hash = payloadHash(input);
    const result = await db.transaction(async (tx) => {
      await lockRuleEvidence(tx);
      const [old] = await tx.select().from(wprValidations).where(eq(wprValidations.id, input.requestId));
      if (old) {
        if (old.requestHash !== hash || old.requestedBy !== actor.id) throw new RequestError(409, 'That request ID was already used.');
        return { validationId: old.id };
      }
      const [version] = await tx.select({ discipline: wprRules.discipline }).from(wprRuleVersions)
        .innerJoin(wprRules, eq(wprRuleVersions.ruleId, wprRules.id)).where(eq(wprRuleVersions.id, input.versionId));
      if (!version) throw new RequestError(404, 'That rule version was not found.');
      if (version.discipline !== 'Plumbing') throw new RequestError(409, 'Rule validation currently supports plumbing fixture detection.');
      const cases = await tx.select({
        floor: floorRevisions.floorId, checksum: wprValidationCases.checksum, page: wprValidationCases.page,
        contaminated: caseContaminated,
      }).from(wprValidationCases).innerJoin(floorRevisions, eq(floorRevisions.id, wprValidationCases.baselineId))
        .where(inArray(wprValidationCases.id, input.caseIds));
      if (cases.length !== input.caseIds.length || cases.some(({ contaminated }) => contaminated) ||
        new Set(cases.map(({ checksum, page }) => `${checksum}:${page}`)).size !== cases.length ||
        new Set(cases.map(({ floor }) => floor)).size !== cases.length) {
        throw new RequestError(409, 'Choose independent floors and plan pages that have never been used for teaching.');
      }
      const [saved] = await tx.insert(wprValidations).values({
        id: input.requestId, model: runtime.provider.model, versionId: input.versionId, caseIds: input.caseIds,
        requestedBy: actor.id, requestHash: hash,
      }).onConflictDoNothing().returning({ id: wprValidations.id });
      if (!saved) throw new RequestError(409, 'This version is already being validated.');
      return { validationId: saved.id };
    });
    return reply.code(202).send(result);
  });

  app.post('/api/rules/:ruleId/activate', async (request) => {
    const actor = await requireUser(db, request, true);
    if (!runtime) throw new RequestError(503, 'Configure AI Drafting before activating a rule.');
    const { ruleId } = readInput(z.object({ ruleId: uuid }), request.params);
    const { requestId, validationId } = writeInput(requestSchema.extend({ validationId: uuid }), request);
    return db.transaction(async (tx) => {
      await lockRuleEvidence(tx);
      const [prior] = await tx.select().from(wprRuleActivationReceipts).where(eq(wprRuleActivationReceipts.id, requestId));
      if (prior) {
        if (prior.ruleId !== ruleId || prior.validationId !== validationId || prior.activatedBy !== actor.id) {
          throw new RequestError(409, 'That request ID was already used.');
        }
        return { ruleId, validationId };
      }
      const [validation] = await tx.select({ id: wprValidations.id }).from(wprValidations)
        .innerJoin(wprRuleVersions, eq(wprRuleVersions.id, wprValidations.versionId))
        .where(and(eq(wprRuleVersions.ruleId, ruleId), eq(wprValidations.id, validationId), eligibleValidation(runtime.provider.model)));
      if (!validation) throw new RequestError(409, 'Activation requires the latest passing validation on at least three independent cases for the current model.');
      await tx.insert(wprRuleActivations).values({ ruleId, validationId, activatedBy: actor.id })
        .onConflictDoUpdate({ target: wprRuleActivations.ruleId, set: { validationId, activatedBy: actor.id, createdAt: new Date() } });
      await tx.insert(wprRuleActivationReceipts).values({ id: requestId, ruleId, validationId, activatedBy: actor.id });
      return { ruleId, validationId };
    });
  });
}
