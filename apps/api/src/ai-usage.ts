import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireUser } from './accounts.ts';
import type { Database } from './db.ts';
import { aiJobs, aiUsage, floors, projects, users, coordinationAiRuns, coordinationAiResults } from './schema.ts';
import { projectVisibility } from './workspace.ts';

export function registerAiUsage(app: FastifyInstance, db: Database) {
  const date = sql<Date>`coalesce(${aiJobs.completedAt}, ${aiUsage.createdAt}, ${aiJobs.createdAt})`.mapWith(aiJobs.createdAt);
  function register(path: string, admin: boolean) {
    app.get(path, async (request) => {
      const actor = await requireUser(db, request, admin);
      const visibility = projectVisibility(db, actor);
      const project = visibility ? sql<string>`case when ${visibility} then ${projects.name} else 'Project no longer accessible' end` : projects.name;
      return db.transaction(async tx=>{
      const rows = await tx.select({
        id: aiJobs.id, date, project, user: users.name,
        model: sql<string>`${aiJobs.pin}->>'model'`, status: aiJobs.status,
        inputTokens: aiUsage.inputTokens, outputTokens: aiUsage.outputTokens, complete: aiUsage.complete,
        chargeNanoUsd: aiJobs.chargeNanoUsd,
        analyses: sql<number>`count(*) over ()`.mapWith(Number),
        totalInput: sql<number>`coalesce(sum(${aiUsage.inputTokens}) over (), 0)`.mapWith(Number),
        totalOutput: sql<number>`coalesce(sum(${aiUsage.outputTokens}) over (), 0)`.mapWith(Number),
        totalCharge: sql<number>`coalesce(sum(${aiJobs.chargeNanoUsd}) over (), 0)`.mapWith(Number),
        unpriced: sql<number>`count(*) filter (where ${aiJobs.chargeNanoUsd} is null and ${aiJobs.status} = 'succeeded') over ()`.mapWith(Number),
      }).from(aiJobs)
        .innerJoin(floors, eq(floors.id, aiJobs.floorId))
        .innerJoin(projects, eq(projects.id, floors.projectId))
        .innerJoin(users, eq(users.id, aiJobs.actorId))
        .leftJoin(aiUsage, eq(aiUsage.jobId, aiJobs.id))
        .where(and(inArray(aiJobs.status, ['succeeded', 'failed']), admin ? undefined : eq(aiJobs.actorId, actor.id)))
        .orderBy(desc(date), desc(aiJobs.id)).limit(100);
      const advisorDate=sql<Date>`coalesce(${coordinationAiResults.createdAt}, ${coordinationAiRuns.createdAt})`.mapWith(coordinationAiRuns.createdAt);
      const advisory=await tx.select({
        id:coordinationAiRuns.id,date:advisorDate,project,user:users.name,model:coordinationAiRuns.model,
        status:sql<'succeeded'|'failed'|'running'>`coalesce(${coordinationAiResults.status},'running')`,
        inputTokens:coordinationAiResults.inputTokens,outputTokens:coordinationAiResults.outputTokens,
        complete:sql<boolean>`${coordinationAiResults.providerRequestId} is not null`,
        chargeNanoUsd:coordinationAiResults.chargeNanoUsd,
        analyses:sql<number>`count(*) over ()`.mapWith(Number),
        totalInput:sql<number>`coalesce(sum(${coordinationAiResults.inputTokens}) over (),0)`.mapWith(Number),
        totalOutput:sql<number>`coalesce(sum(${coordinationAiResults.outputTokens}) over (),0)`.mapWith(Number),
        totalCharge:sql<number>`coalesce(sum(${coordinationAiResults.chargeNanoUsd}) over (),0)`.mapWith(Number),
        unpriced:sql<number>`count(*) filter (where ${coordinationAiResults.chargeNanoUsd} is null) over ()`.mapWith(Number),
      }).from(coordinationAiRuns).innerJoin(projects,eq(projects.id,coordinationAiRuns.projectId))
        .innerJoin(users,eq(users.id,coordinationAiRuns.actorId))
        .leftJoin(coordinationAiResults,eq(coordinationAiResults.runId,coordinationAiRuns.id))
        .where(admin?undefined:eq(coordinationAiRuns.actorId,actor.id))
        .orderBy(desc(advisorDate),desc(coordinationAiRuns.id)).limit(100);
      const first=rows[0],second=advisory[0];
      const combined=[...rows.map(row=>({...row,kind:'drafting'})),...advisory.map(row=>({...row,kind:'coordination'}))]
        .sort((a,b)=>b.date.getTime()-a.date.getTime()||b.id.localeCompare(a.id)).slice(0,100);
      return {
        totals: { analyses:(first?.analyses??0)+(second?.analyses??0),
          inputTokens:(first?.totalInput??0)+(second?.totalInput??0),outputTokens:(first?.totalOutput??0)+(second?.totalOutput??0),
          chargeNanoUsd:(first?.totalCharge??0)+(second?.totalCharge??0),unpriced:(first?.unpriced??0)+(second?.unpriced??0)},
        requests:combined.map(({id,date,project,user,model,status,inputTokens,outputTokens,complete,chargeNanoUsd,kind})=>
          ({id,date,project,user,model,status,inputTokens,outputTokens,complete,chargeNanoUsd,kind})),
      };
      },{isolationLevel:'repeatable read',accessMode:'read only'});
    });
  }
  register('/api/ai-usage', false);
  register('/api/settings/ai-usage', true);
}
