import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openDatabase } from './db.ts';
import { hashPassword } from './password.ts';
import { floors, projectMembers, projects, users } from './schema.ts';
import { createServer } from './server.ts';

test('drawing endpoints authorize project access and serialize saves by different members', async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, 'Run with a migrated disposable PostgreSQL database.');
  const { db, pool } = openDatabase(url);
  const app = createServer({ commit: 'drawing-test', checkDatabase: async () => {},
    accounts: { db, secret: 'drawing-test-secret-minimum-32-characters', secureCookies: false } });
  t.after(async () => { await app.close(); await pool.end(); });
  const projectId = randomUUID();
  const floorId = randomUUID();
  await db.insert(projects).values({ id: projectId, code: projectId, name: 'Drawing test' });
  await db.insert(floors).values({ id: floorId, projectId, name: 'Level 1' });
  async function signIn(isMember: boolean) {
    const id = randomUUID();
    const email = `${id}@example.invalid`;
    const password = 'Fixture drawing passphrase for tests';
    await db.insert(users).values({ id, email, name: 'Fixture drafter', role: 'drafter', passwordHash: await hashPassword(password) });
    if (isMember) await db.insert(projectMembers).values({ projectId, userId: id });
    const reply = await app.inject({ method: 'POST', url: '/api/auth/sign-in',
      headers: { 'x-wpr-request': '1' }, payload: { email, password, requestId: randomUUID() } });
    assert.equal(reply.statusCode, 200, reply.body);
    return String(reply.headers['set-cookie']).split(';')[0]!;
  }
  const [first, second, outsider] = await Promise.all([signIn(true), signIn(true), signIn(false)]);
  const path = `/api/projects/${projectId}/floors/${floorId}`;
  const get = (cookie: string, endpoint: string) => app.inject({ url: path + endpoint, headers: { cookie } });
  const post = (cookie: string, payload: object) => app.inject({
    method: 'POST', url: path + '/revisions', headers: { cookie, 'x-wpr-request': '1' }, payload,
  });
  const drawing = await get(first, '/drawing');
  assert.equal(drawing.statusCode, 200, drawing.body);
  assert.equal(drawing.json().revision, null);
  const object = { id: randomUUID(), kind: 'pipe', discipline: 'Plumbing', points: [{ x: 100.25, y: 20 }, { x: 400.75, y: 20 }] };
  const input = { requestId: randomUUID(), baseRevision: 0, mappingVersion: 0, setupCalibrationId: null,
    edits: [{ type: 'add', object }] };
  assert.equal((await get(outsider, '/drawing')).statusCode, 404);
  assert.equal((await post(outsider, input)).statusCode, 404);
  assert.equal((await post(first, { ...input, setupCalibrationId: 1 })).statusCode, 409);
  assert.equal((await post(first, { ...input, edits: [{ type: 'add', object: { ...object, points: [{ x: 0, y: 0 }] } }] })).statusCode, 400);
  assert.equal((await post(first, { ...input, edits: [{ type: 'calibration', value: {} }] })).statusCode, 400);
  const results = await Promise.all([post(first, input), post(second, input)]);
  assert.deepEqual(results.map(({ statusCode }) => statusCode).sort(), [201, 409]);
  const won = results[0]?.statusCode === 201 ? first : second;
  const winningResult = results.find(({ statusCode }) => statusCode === 201)?.json();
  assert.deepEqual(winningResult.revision.objects, [object]);
  assert.deepEqual((await post(won, input)).json(), winningResult);
  assert.equal((await get(outsider, '/revisions/1')).statusCode, 404);
  assert.equal((await get(outsider, '/revisions')).statusCode, 404);
  assert.equal((await get(outsider, '/revisions/1/pdf')).statusCode, 404);
  assert.equal((await get(outsider, '/revisions/1/takeoff.csv')).statusCode, 404);
  const uncalibrated = await get(won, '/revisions/1/pdf');
  assert.equal(uncalibrated.statusCode, 409);
  assert.equal(uncalibrated.json().message, 'Confirm the scale before exporting.');
  const history = await get(won, '/revisions');
  assert.equal(history.json().revisions[0].objectCount, 1);
  assert.equal(history.json().revisions[0].calibrated, false);
  assert.equal((await get(won, '/revisions/1/output')).json().takeoff[0].lengthMm, null);
  assert.deepEqual((await get(won, '/revisions/1')).json().objects, [object]);
  assert.equal((await get(won, '/revisions/2')).statusCode, 404);
});
