import { privateAgentText } from './agent-privacy.ts';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ruleDisciplines } from '../../../src/domain/wpr-rules.ts';
import { RequestError, requestSchema, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { planFiles, planSets, planSheets, projects, users, wprRuleActivationReceipts, wprRules, wprRuleVersions, wprValidations } from './schema.ts';
import { activeFixtureRules, eligibleValidation, lockRuleEvidence } from './active-wpr-rules.ts';
import type { AiRuntime } from './ai-jobs.ts';

const teachingInput = requestSchema.extend({
  instruction: z.string().trim().min(1).max(4000),
  sheetId: uuid,
  rule: z.union([
    z.strictObject({ title: z.string().trim().min(1).max(160), discipline: z.enum(ruleDisciplines) }),
    z.strictObject({ id: uuid, expectedVersion: z.number().int().positive().max(2147483646) }),
  ]),
});

export function registerWprRules(app: FastifyInstance, db: Database, runtime?: AiRuntime) {
  app.get('/api/rules', async (request) => {
    await requireUser(db, request, true);
    const [rules, rows, runs, active, history, receipts] = await Promise.all([
      db.select({ id: wprRules.id, title: wprRules.title, discipline: wprRules.discipline })
        .from(wprRules).orderBy(asc(wprRules.title), asc(wprRules.id)),
      db.select({ id: wprRuleVersions.id, ruleId: wprRuleVersions.ruleId, version: wprRuleVersions.version, instruction: wprRuleVersions.instruction,
        source: wprRuleVersions.source, createdAt: wprRuleVersions.createdAt })
        .from(wprRuleVersions).orderBy(desc(wprRuleVersions.version)),
      db.selectDistinctOn([wprValidations.versionId], {
        id: wprValidations.id, versionId: wprValidations.versionId, model: wprValidations.model,
        status: wprValidations.status, caseIds: wprValidations.caseIds, outcomes: wprValidations.outcomes,
        eligible: runtime ? sql<boolean>`(${eligibleValidation(runtime.provider.model)})` : sql<boolean>`false`,
      }).from(wprValidations).orderBy(asc(wprValidations.versionId), desc(wprValidations.sequence)),
      runtime ? activeFixtureRules(db, runtime.provider.model) : [],
      db.select({ id: wprValidations.id, versionId: wprValidations.versionId, model: wprValidations.model,
        status: wprValidations.status, caseIds: wprValidations.caseIds, outcomes: wprValidations.outcomes,
        createdAt: wprValidations.createdAt }).from(wprValidations).orderBy(desc(wprValidations.sequence)),
      db.select({ id: wprRuleActivationReceipts.id, versionId: wprValidations.versionId,
        validationId: wprRuleActivationReceipts.validationId, actor: users.name, createdAt: wprRuleActivationReceipts.createdAt })
        .from(wprRuleActivationReceipts).innerJoin(wprValidations, eq(wprRuleActivationReceipts.validationId, wprValidations.id))
        .innerJoin(users, eq(wprRuleActivationReceipts.activatedBy, users.id))
        .orderBy(desc(wprRuleActivationReceipts.createdAt)),
    ]);
    const visibleRun=<T extends {model:string;outcomes:{caseId:string;passed:boolean;message:string}[]}>(run:T)=>{
      const {model,outcomes,...rest}=run;
      return {...rest,agent:'accuracy' as const,outcomes:outcomes.map(o=>({...o,message:privateAgentText(o.message,model)}))};
    };
    const runsByVersion = new Map(runs.map(({ versionId, ...run }) => [versionId, visibleRun(run)]));
    const activeVersions = new Set(active.map(({ id }) => id));
    const historyByVersion = new Map<string, ReturnType<typeof visibleRun<Omit<typeof history[number], 'versionId'>>>[]>();
    for (const { versionId, ...run } of history) {
      const list = historyByVersion.get(versionId) ?? [];
      list.push(visibleRun(run));
      historyByVersion.set(versionId, list);
    }
    const receiptsByVersion = new Map<string, Omit<typeof receipts[number], 'versionId'>[]>();
    for (const { versionId, ...receipt } of receipts) {
      const list = receiptsByVersion.get(versionId) ?? [];
      list.push(receipt);
      receiptsByVersion.set(versionId, list);
    }
    const versions = new Map<string, Omit<typeof rows[number], 'ruleId'>[]>();
    for (const { ruleId, ...version } of rows) {
      const ruleVersions = versions.get(ruleId) ?? [];
      ruleVersions.push(version);
      versions.set(ruleId, ruleVersions);
    }
    return { available: Boolean(runtime), rules: rules.map((rule) => ({
      ...rule, versions: (versions.get(rule.id) ?? []).map((version) => ({
        ...version, validation: runsByVersion.get(version.id), active: activeVersions.has(version.id),
        validationHistory: historyByVersion.get(version.id) ?? [],
        activationHistory: receiptsByVersion.get(version.id) ?? [],
      })),
    })) };
  });

  app.get('/api/rules/teaching-projects', async (request) => {
    await requireUser(db, request, true);
    return { projects: await db.select({ id: projects.id, name: projects.name, code: projects.code }).from(projects)
      .where(sql`exists (select 1 from ${planSets} where ${planSets.projectId} = ${projects.id})`)
      .orderBy(asc(projects.name), asc(projects.code)) };
  });

  app.post('/api/teaching', async (request, reply) => {
    const actor = await requireUser(db, request, true);
    const input = writeInput(teachingInput, request);
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'teaching:' + input.requestId}, 0))`);
      await lockRuleEvidence(tx);
      const [previous] = await tx.select().from(wprRuleVersions).where(eq(wprRuleVersions.id, input.requestId));
      if (previous) {
        if (previous.requestHash !== hash || previous.authoredBy !== actor.id) throw new RequestError(409, 'That request ID was already used.');
        return { ruleId: previous.ruleId, version: previous.version };
      }
      const [sheet] = await tx.select({
        page: planSheets.page, number: planSheets.sheetNumber, title: planSheets.title, file: planFiles.name,
        projectId: planSets.projectId, planSetId: planSets.id, indexVersion: planSets.indexVersion, checksum: planFiles.sha256,
      }).from(planSheets).innerJoin(planSets, eq(planSheets.planSetId, planSets.id))
        .innerJoin(planFiles, and(eq(planSets.fileId, planFiles.id), eq(planSets.projectId, planFiles.projectId)))
        .where(eq(planSheets.id, input.sheetId));
      if (!sheet) throw new RequestError(404, 'The teaching sheet was not found.');

      const ruleId = 'id' in input.rule ? input.rule.id : input.requestId;
      let version = 1;
      if ('id' in input.rule) {
        const [rule] = await tx.select({ id: wprRules.id }).from(wprRules).where(eq(wprRules.id, ruleId)).for('update');
        if (!rule) throw new RequestError(404, 'The WPR rule was not found.');
        const [latest] = await tx.select({ version: wprRuleVersions.version }).from(wprRuleVersions)
          .where(eq(wprRuleVersions.ruleId, ruleId)).orderBy(desc(wprRuleVersions.version)).limit(1);
        if (latest?.version !== input.rule.expectedVersion) throw new RequestError(409, 'A newer draft exists. Reload WPR Rules before saving.');
        version = latest.version + 1;
      } else {
        await tx.insert(wprRules).values({ id: ruleId, ...input.rule, createdBy: actor.id });
      }
      const { title, number, file, ...source } = sheet;
      await tx.insert(wprRuleVersions).values({
        id: input.requestId, ruleId, version, authoredBy: actor.id, requestHash: hash,
        instruction: input.instruction, sheetId: input.sheetId,
        source: { ...source, sheetId: input.sheetId, label: [file, `Page ${sheet.page}`, number, title].filter(Boolean).join(' · ') },
      });
      return { ruleId, version };
    });
    return reply.code(201).send(result);
  });
}
