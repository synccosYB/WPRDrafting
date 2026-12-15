import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { planChunkBytes } from '../../../src/domain/plan-sheets.ts';
import { openDatabase } from './db.ts';
import { hashPassword } from './password.ts';
import type { PlanStorage } from './plan-storage.ts';
import { floors, planFiles, planSets, projectMembers, projects, users } from './schema.ts';
import { createServer } from './server.ts';

async function fixture() {
  const pdf = await PDFDocument.create();
  for (let i = 1; i <= 50; i++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`SHEET NO: A-${100 + i}`, { x: 420, y: 72, size: 9 });
    if (i < 50) {
      page.drawText(i === 2 ? 'TITLE: DOOR SCHEDULE' : 'TITLE: FIRST FLOOR PLAN', { x: 420, y: 53, size: 9 });
      page.drawText('LEVELS: LEVEL 1', { x: 420, y: 35, size: 9 });
    }
  }
  // Attach inert random bytes so the upload crosses a real chunk boundary.
  await pdf.attach(randomBytes(planChunkBytes + 512), 'fixture-padding.bin');
  return Buffer.from(await pdf.save());
}

test('resumes a partial 50-page PDF upload, deduplicates and reviews with project authorization', async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, 'Use a migrated disposable PostgreSQL database');
  const { db, pool } = openDatabase(databaseUrl);
  const objects = new Map<string, Buffer>();
  let interrupt = true;
  const storage: PlanStorage = {
    async read(key) { return objects.get(key) ?? null; },
    async write(key, bytes) {
      if (key.endsWith(`/${planChunkBytes}`) && interrupt) {
        interrupt = false;
        throw new Error('Fixture storage connection interrupted');
      }
      objects.set(key, bytes);
    },
    async remove(key) { objects.delete(key); },
  };
  const app = createServer({
    commit: 'plans-test', checkDatabase: async () => {}, planStorage: storage,
    accounts: { db, secret: 'plan-test-only-session-secret-at-least-32-characters', secureCookies: false },
  });
  t.after(async () => { await app.close(); await pool.end(); });
  const actorId = randomUUID();
  const hiddenId = randomUUID();
  const projectId = randomUUID();
  const email = `${actorId}@example.invalid`;
  const password = 'Fixture plan drafter passphrase';
  await db.insert(users).values({ id: actorId, email, name: 'Plan drafter', role: 'drafter', passwordHash: await hashPassword(password) });
  await db.insert(projects).values([
    { id: projectId, code: projectId, name: 'Assigned plan test' },
    { id: hiddenId, code: hiddenId, name: 'Unassigned plan test' },
  ]);
  await db.insert(projectMembers).values({ projectId, userId: actorId });
  const login = await app.inject({
    method: 'POST', url: '/api/auth/sign-in', headers: { 'x-wpr-request': '1' },
    payload: { email, password, requestId: randomUUID() },
  });
  assert.equal(login.statusCode, 200, login.body);
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const base = `/api/projects/${projectId}/plan-sets`;
  const auth = { cookie, 'x-wpr-request': '1' };
  const pdf = await fixture();
  assert.ok(pdf.length > planChunkBytes && pdf.length < 2 * planChunkBytes);

  async function chunk(id: string, offset: number, bytes = pdf, project = projectId) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ requestId: id, offset, name: 'Architectural.pdf', total: bytes.length })) {
      form.append(key, String(value));
    }
    form.append('file', new Blob([new Uint8Array(bytes.subarray(offset, offset + planChunkBytes))], { type: 'application/pdf' }), 'Architectural.pdf');
    const multipart = new Request('https://example.invalid', { method: 'POST', body: form });
    return app.inject({
      method: 'POST', url: `/api/projects/${project}/plan-sets`,
      headers: { ...auth, 'content-type': multipart.headers.get('content-type')! },
      payload: Buffer.from(await multipart.arrayBuffer()),
    });
  }
  function finish(id: string) {
    return app.inject({ method: 'POST', url: `${base}/uploads/${id}/finish`, headers: auth, payload: { requestId: id } });
  }

  const uploadId = randomUUID();
  assert.equal((await chunk(randomUUID(), 0, pdf, hiddenId)).statusCode, 404);
  assert.equal((await chunk(randomUUID(), 0, Buffer.from('not a PDF'))).statusCode, 422);
  const first = await chunk(uploadId, 0);
  assert.equal(first.statusCode, 202, first.body);
  assert.equal(first.json().received, planChunkBytes);
  assert.equal((await finish(uploadId)).statusCode, 409);
  assert.equal((await chunk(uploadId, planChunkBytes)).statusCode, 500);
  assert.equal((await app.inject({ url: `${base}/uploads/${uploadId}`, headers: { cookie } })).json().received, planChunkBytes);
  const resumed = await chunk(uploadId, planChunkBytes);
  assert.equal(resumed.statusCode, 202, resumed.body);
  assert.equal(resumed.json().received, pdf.length);

  const completed = await finish(uploadId);
  assert.equal(completed.statusCode, 201, completed.body);
  const id = completed.json().id;
  assert.equal((await finish(uploadId)).json().id, id);
  assert.equal(Array.from(objects.keys()).filter((key) => key.includes('/staging/')).length, 0);
  const second = randomUUID();
  assert.equal((await chunk(second, 0)).statusCode, 202);
  assert.equal((await chunk(second, planChunkBytes)).statusCode, 202);
  assert.equal((await finish(second)).json().id, id);
  assert.equal((await db.select().from(planFiles).where(eq(planFiles.projectId, projectId))).length, 1);
  assert.equal((await db.select().from(planSets).where(eq(planSets.projectId, projectId))).length, 1);

  const sheetUrl = `${base}/${id}/sheets`;
  assert.equal((await app.inject(sheetUrl)).statusCode, 401);
  assert.equal((await app.inject({ url: `/api/projects/${hiddenId}/plan-sets/${id}/sheets`, headers: { cookie } })).statusCode, 404);
  const sheets = (await app.inject({ url: sheetUrl, headers: { cookie } })).json().sheets;
  assert.equal(sheets.length, 50);
  assert.deepEqual(sheets.map((sheet: { page: number }) => sheet.page), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(sheets[0].sheetNumber, 'A-101');
  assert.equal(sheets[0].purpose, 'floor_plan');
  assert.equal(sheets[0].readFromPlan.title.page, 1);
  assert.equal(sheets[49].title, null);
  assert.equal(sheets[49].purpose, 'unknown');

  const png = await app.inject({ url: `${base}/${id}/pages/1/image?width=200`, headers: { cookie } });
  assert.equal(png.statusCode, 200, png.body.slice(0, 100));
  assert.equal(png.headers['content-type'], 'image/png');
  assert.equal(png.rawPayload.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(Array.from(objects.keys()).some((key) => key.endsWith('/1-200.png')));

  const review = { requestId: randomUUID(), reviewVersion: 0, sheetNumber: 'A-101', title: 'Reviewed plan', purpose: 'floor_plan',
    floorRange: 'Level 1', createFloor: true, floorName: 'Level 1' };
  const wrong = await app.inject({ method: 'POST', url: `${sheetUrl}/2`, headers: auth, payload: { ...review, purpose: 'schedule' } });
  assert.equal(wrong.statusCode, 400, wrong.body);
  const filed = await app.inject({ method: 'POST', url: `${sheetUrl}/1`, headers: auth, payload: review });
  assert.equal(filed.statusCode, 200, filed.body);
  assert.ok(filed.json().floorId);
  const replay = await app.inject({ method: 'POST', url: `${sheetUrl}/1`, headers: auth, payload: review });
  assert.deepEqual(replay.json(), filed.json());
  const [floor] = await db.select().from(floors).where(eq(floors.projectId, projectId));
  assert.equal(floor?.sourcePageId, filed.json().sheetId);
  assert.equal(floor?.mappingVersion, 1);
  assert.equal(floor?.name, 'Level 1');
});
