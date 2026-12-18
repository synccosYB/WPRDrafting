import { customerMarkupPercent } from './ai-pricing.ts';
import { desc } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireSuperAdmin } from './accounts.ts';
import type { AiRuntime } from './ai-jobs.ts';
import type { CoordinationAdvisor } from './coordination-advisor.ts';
import type { Database } from './db.ts';
import { wprValidations } from './schema.ts';

export function registerSyncCosAdmin(app:FastifyInstance,db:Database,runtime?:AiRuntime,advisor?:CoordinationAdvisor) {
  app.get('/api/settings/synccos-agents',async request=>{
    await requireSuperAdmin(db,request);
    const validations=await db.select({id:wprValidations.id,model:wprValidations.model,status:wprValidations.status,createdAt:wprValidations.createdAt})
      .from(wprValidations).orderBy(desc(wprValidations.sequence)).limit(50);
    return {assignments:[
      {agent:'plan-analyst',provider:runtime?'OpenAI':null,model:runtime?.provider.model??null},
      {agent:'drafting',provider:runtime?'OpenAI':null,model:runtime?.provider.model??null},
      {agent:'coordination',provider:advisor?'OpenAI':null,model:advisor?.model??null},
      {agent:'clash-detection',provider:null,model:null},
      {agent:'accuracy',provider:runtime?'OpenAI':null,model:runtime?.provider.model??null},
    ],validations,markupPercent:customerMarkupPercent};
  });
}
