import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import fastify from 'fastify';

type ServerOptions = {
  commit: string;
  checkDatabase: () => Promise<void>;
  logger?: boolean;
  webRoot?: string;
};

export function createServer({ commit, checkDatabase, logger = false, webRoot }: ServerOptions) {
  const app = fastify({ logger });
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (request, reply) => {
    let database: 'ready' | 'unavailable' = 'ready';
    try {
      await checkDatabase();
    } catch (error) {
      request.log.warn({ code: (error as { code?: string }).code }, 'Database readiness check failed');
      database = 'unavailable';
    }
    const status = database === 'ready' ? 'ready' : 'not_ready';
    return reply.code(status === 'ready' ? 200 : 503).send({
      status,
      commit,
      checks: { database, storage: 'pending', worker: 'pending' },
    });
  });
  if (webRoot) app.register(fastifyStatic, { root: webRoot });
  return app;
}

export const builtWebRoot = fileURLToPath(new URL('../../../web/', import.meta.url));
