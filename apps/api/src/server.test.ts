import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from './server.ts';

test('readiness exposes the release commit and returns 503 when the database is unavailable', async (t) => {
  let available = true;
  const app = createServer({
    commit: 'test-commit',
    async checkDatabase() {
      if (!available) throw new Error('internal database details');
    },
  });
  t.after(() => app.close());

  const response = await app.inject('/health/ready');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    status: 'ready', commit: 'test-commit',
    checks: { database: 'ready', storage: 'pending', worker: 'pending' },
  });
  available = false;
  const failure = await app.inject('/health/ready');
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.json().checks.database, 'unavailable');
  assert.doesNotMatch(failure.body, /internal database details/);
  assert.equal((await app.inject('/health')).statusCode, 200);
});
