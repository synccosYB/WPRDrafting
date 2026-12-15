import { fileURLToPath } from 'node:url';
import { openDatabase } from '../apps/api/src/db.ts';
import { createServer } from '../apps/api/src/server.ts';
import { planSets } from '../apps/api/src/schema.ts';

const url = process.env.DATABASE_URL;
const secret = process.env.SESSION_SECRET;
if (process.env.NODE_ENV !== 'test' || !url || !secret) throw new Error('Use the migrated E2E test database and a test session key.');

const { db, pool } = openDatabase(url);
const objects = new Map<string, Buffer>();
const app = createServer({
  commit: process.env.RELEASE_COMMIT ?? 'local-test',
  ai: { release: 'fixture', provider: { model: 'fixture-model', async detect() {
    return { output: { fixtures: [{ type: 'Sink', room: 'Bath', confidence: 'low', evidence: 'Oval symbol next to a wall',
      uncertainty: 'Type unclear', box: { x: 0.2, y: 0.3, width: 0.08, height: 0.08 }, point: { x: 0.24, y: 0.34 } }],
      questions: ['Confirm the room label.'] }, usage: { providerRequestId: 'fixture', inputTokens: 120, outputTokens: 25, providerCostNanoUsd: 10_000_000 } };
  } } },
  webRoot: fileURLToPath(new URL('../dist/web/', import.meta.url)),
  accounts: { db, secret, secureCookies: false },
  planStorage: {
    async read(key) { return objects.get(key) ?? null; },
    async write(key, value) { objects.set(key, value); },
    async remove(key) { objects.delete(key); },
  },
  async checkDatabase() { await db.select({ id: planSets.id }).from(planSets).limit(1); },
});

app.addHook('onClose', async () => pool.end());
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void app.close(); });
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 4173) });
