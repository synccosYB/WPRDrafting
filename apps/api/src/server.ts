import {pulse,storageProbe} from './runtime-health.ts';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import fastify from 'fastify';
import { registerAccounts, RequestError } from './accounts.ts';
import type { AccountOptions } from './accounts.ts';
import { registerWorkspace } from './workspace.ts';
import type { CoordinationAdvisor } from './coordination-advisor.ts';
import { registerBuildingModel } from './building-model.ts';
import { registerPlans } from './plans.ts';
import { registerFloorSetup } from './floor-setup.ts';
import { registerDrawingReview } from './drawing-review.ts';
import { registerGeneratedReviews } from './generated-review.ts';
import { registerProjectFlow } from './project-flow.ts';
import { registerServiceHeights } from './service-heights.ts';
import { registerSyncCosAdmin } from './synccos-admin.ts';
import { registerAiUsage } from './ai-usage.ts';
import { registerAiDrafting } from './ai-drafting.ts';
import { startAiWorker } from './ai-jobs.ts';
import type { AiRuntime } from './ai-jobs.ts';
import { registerProjectArchive } from './project-archive.ts';
import { registerDrawing } from './drawing.ts';
import { registerWprRules } from './wpr-rules.ts';
import { registerRuleValidation } from './rule-validation-routes.ts';
import { startRuleValidationWorker } from './rule-validation-worker.ts';
import type { PlanStorage } from './plan-storage.ts';

type ServerOptions = {
  commit: string;
  checkDatabase: () => Promise<void>;
  logger?: boolean;
  webRoot?: string;
  accounts?: AccountOptions;
  planStorage?: PlanStorage;
  ai?: AiRuntime;
  coordinationAdvisor?: CoordinationAdvisor;
};

export function createServer({ commit, checkDatabase, logger = false, webRoot, accounts, planStorage, ai, coordinationAdvisor }: ServerOptions) {
  const storageCheck=storageProbe(planStorage);
  const jobs=pulse(),validation=pulse();
  const enabled=!!(accounts&&planStorage&&ai);
  const app = fastify({ logger, bodyLimit: 32 * 1024 });
  if (accounts) {
    if (planStorage && ai) {
      const stop = startAiWorker(accounts.db, planStorage, ai, () => { jobs.record(false);app.log.warn('The AI worker could not process its queue.'); },()=>jobs.record(true));
      const stopValidation = startRuleValidationWorker(accounts.db, planStorage, ai, event => {
        if(event.code!=='RECOVERED')validation.record(false);
      if(event.code==='RECOVERED')app.log.info({event},'Validation worker recovered');
        else app.log.warn({event},'Validation worker will retry');
      },()=>validation.record(true));
      app.addHook('onClose', async () => { stop(); stopValidation(); });
    }
    app.register(async (api) => {
      await api.register(rateLimit, { global: false });
      api.addHook('onSend', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      });
      api.setErrorHandler((error, request, reply) => {
        if (error instanceof RequestError) {
          return reply.code(error.statusCode).send({ message: error.message });
        }
        if (error instanceof Error && 'statusCode' in error &&
            typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
          return reply.code(error.statusCode).send({ message: error.message });
        }
        request.log.error({ errorType: error instanceof Error ? error.name : 'Unknown' }, 'Request failed');
        return reply.code(500).send({ message: 'The request could not be completed. Try again.' });
      });
      registerAccounts(api, accounts);
      registerWorkspace(api, accounts);
      registerBuildingModel(api, accounts.db, coordinationAdvisor);
      registerProjectArchive(api,accounts,planStorage);
      registerFloorSetup(api, accounts.db, planStorage);
      const runtime = planStorage ? ai : undefined;
      registerDrawing(api, accounts.db, planStorage, runtime);
      registerAiDrafting(api, accounts.db, runtime);
      registerAiUsage(api, accounts.db);
      registerSyncCosAdmin(api,accounts.db,runtime,coordinationAdvisor);
      registerDrawingReview(api, accounts.db);
      registerGeneratedReviews(api, accounts.db);
      registerProjectFlow(api, accounts.db);
      registerServiceHeights(api, accounts.db);
      registerWprRules(api, accounts.db, runtime);
      registerRuleValidation(api, accounts.db, runtime);
      await registerPlans(api, accounts.db, planStorage,coordinationAdvisor);
    });
  }
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (request, reply) => {
    let database: 'ready' | 'unavailable' = 'ready';
    try {
      await checkDatabase();
    } catch (error) {
      request.log.warn({ code: (error as { code?: string }).code }, 'Database readiness check failed');
      database = 'unavailable';
    }
    reply.header('Cache-Control','no-store');
    const storage=await storageCheck();
    const worker=enabled?[jobs.status(),validation.status()].find(s=>s!=='ready')??'ready':'disabled';
    const status = database === 'ready' && storage!=='unavailable' && (!enabled||worker==='ready') ? 'ready' : 'not_ready';
    return reply.code(status === 'ready' ? 200 : 503).send({
      status,
      commit,
      checks: { database, storage, worker },
    });
  });
  if (webRoot) {
    app.register(fastifyStatic, { root: webRoot });
    for (const route of ['/sign-in', '/setup', '/forgot', '/reset', '/projects', '/projects/:id', '/projects/:id/plans', '/projects/:id/floors/:floorId/setup', '/projects/:id/floors/:floorId/draft', '/projects/:id/floors/:floorId/revisions', '/settings', '/settings/rules', '/settings/ai-usage', '/settings/synccos-agents', '/settings/synccos-agents/usage', '/ai-usage', '/reviews']) {
      app.get(route, async (_request, reply) => reply.sendFile('index.html', { maxAge: 0 }));
    }
  }
  return app;
}

export const builtWebRoot = fileURLToPath(new URL('../../../web/', import.meta.url));
