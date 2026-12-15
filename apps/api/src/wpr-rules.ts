import { createHash } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ruleDisciplines } from '../../../src/domain/wpr-rules.ts';
import { RequestError, requestSchema, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { planFiles, planSets, planSheets, projects, wprRules, wprRuleVersions } from './schema.ts';

const teachingInput = requestSchema.extend({
  instruction: z.string().trim().min(1).max(4000),
  sheetId: uuid,
  rule: z.union([
    z.strictObject({ title: z.string().trim().min(1).max(160), discipline: z.enum(ruleDisciplines) }),
    z.strictObject({ id: uuid, expectedVersion: z.number().int().positive().max(2147483646) }),
  ]),
});

export function registerWprRules(app: FastifyInstance, db: Database) {
  app.get('/api/rules', async (request) => {
    await requireUser(db, request, true);
    const [rules, rows] = await Promise.all([
      db.select({ id: wprRules.id, title: wprRules.title, discipline: wprRules.discipline })
        .from(wprRules).orderBy(asc(wprRules.title), asc(wprRules.id)),
      db.select({ ruleId: wprRuleVersions.ruleId, version: wprRuleVersions.version, instruction: wprRuleVersions.instruction,
        source: wprRuleVersions.source, createdAt: wprRuleVersions.createdAt })
        .from(wprRuleVersions).orderBy(desc(wprRuleVersions.version)),
    ]);
    const versions = new Map<string, Omit<typeof rows[number], 'ruleId'>[]>();
    for (const { ruleId, ...version } of rows) {
      const ruleVersions = versions.get(ruleId) ?? [];
      ruleVersions.push(version);
      versions.set(ruleId, ruleVersions);
    }
    return { rules: rules.map((rule) => ({ ...rule, versions: versions.get(rule.id) ?? [] })) };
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
