import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireUser } from './accounts.ts';
import type { Database } from './db.ts';
import { aiJobs, aiUsage, floors, projects, users } from './schema.ts';
import { projectVisibility } from './workspace.ts';

export function configuredPrice(value?: string) {
  const amount = Number(value);
  return value && /^[0-9]+$/.test(value) && amount <= 2147483647 ? amount : null;
}

export function registerAiUsage(app: FastifyInstance, db: Database, priceCents: number | null) {
  const date = sql<Date>`coalesce(${aiJobs.completedAt}, ${aiUsage.createdAt}, ${aiJobs.createdAt})`.mapWith(aiJobs.createdAt);
  function register(path: string, admin: boolean) {
    app.get(path, async (request) => {
      const actor = await requireUser(db, request, admin);
      const visibility = projectVisibility(db, actor);
      const project = visibility ? sql<string>`case when ${visibility} then ${projects.name} else 'Project no longer accessible' end` : projects.name;
      const rows = await db.select({
        id: aiJobs.id, date, project, user: users.name,
        model: sql<string>`${aiJobs.pin}->>'model'`, status: aiJobs.status,
        inputTokens: aiUsage.inputTokens, outputTokens: aiUsage.outputTokens, complete: aiUsage.complete,
        chargeCents: aiJobs.chargeCents,
        analyses: sql<number>`count(*) over ()`.mapWith(Number),
        totalInput: sql<number>`coalesce(sum(${aiUsage.inputTokens}) over (), 0)`.mapWith(Number),
        totalOutput: sql<number>`coalesce(sum(${aiUsage.outputTokens}) over (), 0)`.mapWith(Number),
        totalCharge: sql<number>`coalesce(sum(${aiJobs.chargeCents}) over (), 0)`.mapWith(Number),
        unpriced: sql<number>`count(*) filter (where ${aiJobs.chargeCents} is null and ${aiJobs.status} = 'succeeded') over ()`.mapWith(Number),
      }).from(aiJobs)
        .innerJoin(floors, eq(floors.id, aiJobs.floorId))
        .innerJoin(projects, eq(projects.id, floors.projectId))
        .innerJoin(users, eq(users.id, aiJobs.actorId))
        .leftJoin(aiUsage, eq(aiUsage.jobId, aiJobs.id))
        .where(and(inArray(aiJobs.status, ['succeeded', 'failed']), admin ? undefined : eq(aiJobs.actorId, actor.id)))
        .orderBy(desc(date), desc(aiJobs.id)).limit(100);
      const first = rows[0];
      return {
        priceCents,
        totals: { analyses: first?.analyses ?? 0, inputTokens: first?.totalInput ?? 0, outputTokens: first?.totalOutput ?? 0,
          chargeCents: first?.totalCharge ?? 0, unpriced: first?.unpriced ?? 0 },
        requests: rows.map(({ id, date, project, user, model, status, inputTokens, outputTokens, complete, chargeCents }) =>
          ({ id, date, project, user, model, status, inputTokens, outputTokens, complete, chargeCents })),
      };
    });
  }
  register('/api/ai-usage', false);
  register('/api/settings/ai-usage', true);
}
