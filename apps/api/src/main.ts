import { floorRevisions } from './schema.ts';
import { openDatabase } from './db.ts';
import { builtWebRoot, createServer } from './server.ts';

const database = process.env.DATABASE_URL ? openDatabase(process.env.DATABASE_URL) : undefined;
const app = createServer({
  commit: process.env.RELEASE_COMMIT ?? 'unknown',
  logger: true,
  webRoot: builtWebRoot,
  async checkDatabase() {
    if (!database) throw new Error('DATABASE_URL is missing');
    await database.db.select({ id: floorRevisions.id }).from(floorRevisions).limit(1);
  },
});
app.addHook('onClose', async () => database?.pool.end());

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void app.close().catch((error) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
