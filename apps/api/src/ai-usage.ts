import { keyReport, reconcileKey } from './key-costs.ts';
import { customerMarkupPercent } from './ai-pricing.ts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireUser, requireSuperAdmin } from './accounts.ts';
import type { Database } from './db.ts';
import { aiJobs, aiUsage, floors, projects, users, coordinationAiRuns, coordinationAiResults } from './schema.ts';
import { effectiveDraftingAgent } from '../../../src/domain/synccos-agents.ts';
import { projectVisibility } from './workspace.ts';

export function registerAiUsage(app: FastifyInstance, db: Database) {
  const date = sql<Date>`coalesce(${aiJobs.completedAt}, ${aiUsage.createdAt}, ${aiJobs.createdAt})`.mapWith(aiJobs.createdAt);
  function register(path: string, admin: boolean, internal=false) {
    app.get(path, async (request) => {
      const actor = internal ? await requireSuperAdmin(db,request) : await requireUser(db, request, admin);
      if(admin) await reconcileKey(db);
      const visibility = projectVisibility(db, actor);
      const project = visibility ? sql<string>`case when ${visibility} then ${projects.name} else 'Project no longer accessible' end` : projects.name;
      return db.transaction(async tx=>{
      const rows = await tx.select({
        id: aiJobs.id, date, project, user: users.name,
        model: sql<string>`${aiJobs.pin}->>'model'`, agent:sql<'drafting'|'plan-analyst'|null>`${aiJobs.pin}->>'agent'`, status: aiJobs.status,
        providerCostNanoUsd:aiUsage.providerCostNanoUsd,
        inputTokens: aiUsage.inputTokens, outputTokens: aiUsage.outputTokens, complete: aiUsage.complete,
        chargeNanoUsd: aiJobs.chargeNanoUsd,
        analyses: sql<number>`count(*) over ()`.mapWith(Number),
        totalInput: sql<number>`coalesce(sum(${aiUsage.inputTokens}) over (), 0)`.mapWith(Number),
        totalOutput: sql<number>`coalesce(sum(${aiUsage.outputTokens}) over (), 0)`.mapWith(Number),
        totalProviderCost:sql<number>`coalesce(sum(${aiUsage.providerCostNanoUsd}) over (),0)`.mapWith(Number),
        unknownProviderCost:sql<number>`count(*) filter (where ${aiUsage.providerCostNanoUsd} is null) over ()`.mapWith(Number),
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
        recognition:sql<boolean>`${coordinationAiRuns.fingerprint} like 'symbols:%'`,id:coordinationAiRuns.id,date:advisorDate,project,user:users.name,model:coordinationAiRuns.model,
        providerCostNanoUsd:coordinationAiResults.providerCostNanoUsd,
        status:sql<'succeeded'|'failed'|'running'>`coalesce(${coordinationAiResults.status},'running')`,
        inputTokens:coordinationAiResults.inputTokens,outputTokens:coordinationAiResults.outputTokens,
        complete:sql<boolean>`${coordinationAiResults.providerRequestId} is not null`,
        chargeNanoUsd:coordinationAiResults.chargeNanoUsd,
        analyses:sql<number>`count(*) over ()`.mapWith(Number),
        totalInput:sql<number>`coalesce(sum(${coordinationAiResults.inputTokens}) over (),0)`.mapWith(Number),
        totalOutput:sql<number>`coalesce(sum(${coordinationAiResults.outputTokens}) over (),0)`.mapWith(Number),
        totalProviderCost:sql<number>`coalesce(sum(${coordinationAiResults.providerCostNanoUsd}) over (),0)`.mapWith(Number),
        unknownProviderCost:sql<number>`count(*) filter (where ${coordinationAiResults.providerCostNanoUsd} is null) over ()`.mapWith(Number),
        totalCharge:sql<number>`coalesce(sum(${coordinationAiResults.chargeNanoUsd}) over (),0)`.mapWith(Number),
        unpriced:sql<number>`count(*) filter (where ${coordinationAiResults.chargeNanoUsd} is null) over ()`.mapWith(Number),
      }).from(coordinationAiRuns).innerJoin(projects,eq(projects.id,coordinationAiRuns.projectId))
        .innerJoin(users,eq(users.id,coordinationAiRuns.actorId))
        .leftJoin(coordinationAiResults,eq(coordinationAiResults.runId,coordinationAiRuns.id))
        .where(admin?undefined:eq(coordinationAiRuns.actorId,actor.id))
        .orderBy(desc(advisorDate),desc(coordinationAiRuns.id)).limit(100);
      const first=rows[0],second=advisory[0];
      const localCharge=(first?.totalCharge??0)+(second?.totalCharge??0);
      const localCost=(first?.totalProviderCost??0)+(second?.totalProviderCost??0);
      const report=admin?await keyReport(tx):null;
      const synced=report?.synced;
      const chargeNanoUsd=report&&synced?report.charge:localCharge;
      const combined=[...rows.map(row=>({...row,agent:effectiveDraftingAgent(row.agent??undefined),kind:'drafting' as const})),...advisory.map(row=>({...row,agent:row.recognition?'plan-analyst' as const:'coordination' as const,kind:row.recognition?'drafting' as const:'coordination' as const}))]
        .sort((a,b)=>b.date.getTime()-a.date.getTime()||b.id.localeCompare(a.id)).slice(0,100);
      return {
        totals: { analyses:(first?.analyses??0)+(second?.analyses??0),
          chargeNanoUsd,
          ...(report?{reconciliation:{syncedAt:synced,adjustmentNanoUsd:chargeNanoUsd-localCharge,
            ...(internal?{localCostNanoUsd:localCost,connectionCost:report.connectionCost,connectionSync:report.connectionSync,
              issue:process.env.OPENAI_ADMIN_KEY?.trim()?report.issue:'Cost sync credential missing',
              inputs:report.inputs,outputs:report.outputs,requests:report.requests}:{})}}:{}),
          unpriced:(first?.unpriced??0)+(second?.unpriced??0),
          ...(internal?{markupPercent:customerMarkupPercent,inputTokens:(first?.totalInput??0)+(second?.totalInput??0),outputTokens:(first?.totalOutput??0)+(second?.totalOutput??0),
            providerCostNanoUsd:report&&synced?report.cost:localCost,unknownProviderCost:(first?.unknownProviderCost??0)+(second?.unknownProviderCost??0)}:{})},
        requests:combined.map(({id,date,project,user,agent,model,status,inputTokens,outputTokens,complete,chargeNanoUsd,kind,providerCostNanoUsd})=>
          ({id,date,project,user,agent,status,chargeNanoUsd,kind,...(internal?{model,inputTokens,outputTokens,complete,providerCostNanoUsd}:{})})),
      };
      },{isolationLevel:'repeatable read',accessMode:'read only'});
    });
  }
  register('/api/ai-usage', false);
  register('/api/settings/ai-usage', true);
  register('/api/settings/synccos-agents/usage',true,true);
}
