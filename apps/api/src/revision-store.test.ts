import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { RevisionConflict } from '../../../src/domain/revisions.ts';
import { openDatabase } from './db.ts';
import { saveRevision } from './revision-store.ts';
import { floorRevisions, floors, projects, requestReceipts, users } from './schema.ts';

test('PostgreSQL serializes saves, preserves idempotency, and rejects history mutations', async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, 'Run this suite against a migrated disposable PostgreSQL database');
  const { db, pool } = openDatabase(url);
  t.after(() => pool.end());

  const suffix = randomUUID();
  const actorId = randomUUID();
  const projectId = randomUUID();
  const floorId = randomUUID();
  await db.insert(users).values({ id: actorId, email: `test-${suffix}@example.invalid`, name: 'CI fixture', role: 'drafter', passwordHash: 'test-only' });
  await db.insert(projects).values({ id: projectId, code: suffix, name: 'Revision test' });
  await db.insert(floors).values({ id: floorId, projectId, name: 'Level 1' });

  const request = {
    requestId: randomUUID(), baseRevision: 0, mappingVersion: 0,
    edits: [{ type: 'underlay', value: { visible: true, opacity: 0.5 } }],
  } as const;
  const competing = { ...request, requestId: randomUUID() };
  const attempts = await Promise.allSettled([
    saveRevision(db, actorId, floorId, request), saveRevision(db, actorId, floorId, competing),
  ]);
  const succeeded = attempts.flatMap((result, index) => result.status === 'fulfilled' ? [{ result, index }] : []);
  const rejected = attempts.find((result) => result.status === 'rejected');
  assert.equal(succeeded.length, 1);
  assert.ok(rejected?.reason instanceof RevisionConflict);
  const winner = succeeded[0]!;
  const winningRequest = winner.index === 0 ? request : competing;
  assert.equal(winner.result.value.number, 1);

  const next = { ...request, requestId: randomUUID(), baseRevision: 1 };
  const [saved, duplicate] = await Promise.all([
    saveRevision(db, actorId, floorId, next), saveRevision(db, actorId, floorId, next),
  ]);
  assert.equal(saved.number, 2);
  assert.deepEqual(duplicate, saved);
  assert.deepEqual(await saveRevision(db, actorId, floorId, winningRequest), winner.result.value);
  await assert.rejects(saveRevision(db, actorId, floorId, { ...winningRequest, baseRevision: 2 }), RevisionConflict);

  const history = await db.select().from(floorRevisions).where(eq(floorRevisions.floorId, floorId));
  assert.equal(history.length, 2);
  assert.equal((await db.select().from(requestReceipts).where(eq(requestReceipts.actorId, actorId))).length, 2);
  await assert.rejects(pool.query('UPDATE floor_revisions SET number = 10 WHERE floor_id = $1', [floorId]), { code: '55000' });
  await assert.rejects(pool.query('DELETE FROM floor_revisions WHERE floor_id = $1', [floorId]), { code: '55000' });
  await assert.rejects(pool.query('TRUNCATE floor_revisions, review_submissions, review_decisions, ai_decisions, wpr_validation_cases, plan_acceptance'), { code: '55000' });
  await assert.rejects(pool.query('DELETE FROM request_receipts WHERE actor_id = $1', [actorId]), { code: '55000' });
});
