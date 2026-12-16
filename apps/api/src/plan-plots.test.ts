import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { fromPrintedScale } from '../../../src/domain/calibration.ts';
import { openDatabase } from './db.ts';
import { digest, hashPassword } from './password.ts';
import { indexPlanPdf } from './plan-pdf.ts';
import { planPlot, regenerateDwgPlot } from './plan-plots.ts';
import type { PlanStorage } from './plan-storage.ts';
import { saveRevision } from './revision-store.ts';
import { floorRevisions, floors, planFiles, planPlotVersions, planSets, planSheets, projectMembers, projects, users } from './schema.ts';
import { createServer } from './server.ts';

async function pdf(label: string, width = 2592) {
  const document = await PDFDocument.create();
  document.addPage([width, 1728]).drawText(label, { x: 50, y: 100, size: 40 });
  return Buffer.from(await document.save());
}

test('CAD regeneration preserves source identity and historical revisions and rejects scale changes', async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, 'Use a migrated disposable PostgreSQL database');
  const { db, pool } = openDatabase(url);
  const objects = new Map<string, Buffer>();
  const storage: PlanStorage = {
    async read(key) { return objects.get(key) ?? null; },
    async write(key, bytes) { objects.set(key, bytes); },
    async remove(key) { objects.delete(key); },
  };
  const app = createServer({ commit: 'regeneration-test', checkDatabase: async () => {}, planStorage: storage,
    accounts: { db, secret: 'plan-regeneration-test-secret-at-least-32-characters', secureCookies: false } });
  t.after(async () => { await app.close(); await pool.end(); });

  const projectId = randomUUID();
  const actorId = randomUUID();
  const member = randomUUID();
  const floorId = randomUUID();
  const password = 'Fixture regeneration passphrase';
  await db.insert(users).values([
    { id: actorId, email: actorId + '@example.invalid', name: 'Admin', role: 'admin', passwordHash: await hashPassword(password) },
    { id: member, email: member + '@example.invalid', name: 'Drafter', role: 'drafter', passwordHash: await hashPassword(password) },
  ]);
  await db.insert(projects).values({ id: projectId, code: projectId, name: 'CAD fixture' });
  await db.insert(projectMembers).values({ projectId, userId: member });
  const originalDwg = Buffer.from('synthetic original DWG used with injected renderer');
  const dwgSha256 = digest(originalDwg);
  const oldPdf = await pdf('Original CAD plot');
  const newPdf = await pdf('Regenerated CAD plot');
  const sha256 = digest(oldPdf);
  const storageKey = `plans/projects/${projectId}/cad/${dwgSha256}/${sha256}.pdf`;
  await storage.write(`plans/projects/${projectId}/cad/${dwgSha256}.dwg`, originalDwg);
  await storage.write(storageKey, oldPdf);
  const cadSheets = [{ layout: 'Layout1', scale: 48, dimensions: [{
    id: '279D', label: '9 ft', lengthMm: 2743.2, start: { x: 50, y: 50 }, end: { x: 212, y: 50 },
  }] }];
  const [file] = await db.insert(planFiles).values({ projectId, name: 'Fixture.dwg', size: oldPdf.length, sha256,
    dwgSha256, storageKey, cadSheets, uploadedBy: actorId }).returning();
  assert.ok(file);
  const [set] = await db.insert(planSets).values({ projectId, fileId: file.id, pageCount: 1 }).returning();
  assert.ok(set);
  const [indexed] = await indexPlanPdf(oldPdf);
  assert.ok(indexed);
  const [sheet] = await db.insert(planSheets).values({ ...indexed, planSetId: set.id,
    reviewedAt: new Date(), reviewedBy: actorId, purpose: 'floor_plan' }).returning();
  assert.ok(sheet);
  await db.insert(floors).values({ id: floorId, projectId, name: 'First floor', sourcePageId: sheet.id,
    sourceVersion: 1, mappingVersion: 1, sourceChecksum: sha256 });
  const transform = fromPrintedScale({ sourcePageId: sheet.id, sourceVersion: 1, sheetAnchor: { x: 50, y: 50 },
    worldAnchor: { x: 0, y: 0 }, rotation: 0, handedness: -1 }, 48, 'confirmed');
  const object = { id: randomUUID(), kind: 'pipe', discipline: 'Plumbing', points: [{ x: 0, y: 0 }, { x: 2743.2, y: 0 }] } as const;
  const initial = await saveRevision(db, actorId, floorId, { requestId: randomUUID(), baseRevision: 0, mappingVersion: 1,
    edits: [{ type: 'calibration', value: transform }, { type: 'add', object }] });
  const payload = { projectId, setId: set.id, actorId };
  await assert.rejects(regenerateDwgPlot(db, storage, payload, async () => ({ bytes: newPdf, sheets: [{ ...cadSheets[0]!, scale: 50 }] })), /scale/);
  await assert.rejects(regenerateDwgPlot(db, storage, payload, async () => ({ bytes: await pdf('Wrong size', 1200), sheets: cadSheets })), /page size/);
  assert.equal((await db.select().from(planPlotVersions).where(eq(planPlotVersions.fileId, file.id))).length, 0);
  let runs = 0;
  const render = async (bytes: Buffer, hash: string) => {
    runs++;
    assert.deepEqual(bytes, originalDwg);
    assert.equal(hash, dwgSha256);
    return { bytes: newPdf, sheets: cadSheets };
  };
  const result = await regenerateDwgPlot(db, storage, payload, render);
  assert.equal(result.created, true);
  assert.deepEqual(await regenerateDwgPlot(db, storage, payload, render), { ...result, created: false });
  assert.equal(runs, 1);
  assert.deepEqual(await storage.read(storageKey), oldPdf);
  assert.equal((await planPlot(db, file, null)).sha256, sha256);
  assert.equal((await planPlot(db, file)).sha256, digest(newPdf));
  assert.equal((await db.select().from(planSets).where(eq(planSets.fileId, file.id))).length, 1);
  assert.equal((await db.select().from(planSheets).where(eq(planSheets.planSetId, set.id))).length, 1);
  const secondInput = { requestId: randomUUID(), baseRevision: 1, mappingVersion: 1, edits: [] };
  await assert.rejects(saveRevision(db, actorId, floorId, secondInput), /plot changed/);
  const second = await saveRevision(db, actorId, floorId, { ...secondInput, plotVersionId: result.plotVersionId });
  const [rev1] = await db.select().from(floorRevisions).where(eq(floorRevisions.id, initial.revisionId));
  const [rev2] = await db.select().from(floorRevisions).where(eq(floorRevisions.id, second.revisionId));
  assert.equal(rev1?.plotVersionId, null);
  assert.equal(rev2?.plotVersionId, result.plotVersionId);
  assert.deepEqual(rev2?.objects, rev1?.objects);
  assert.deepEqual(rev2?.transform, rev1?.transform);
  assert.equal(rev2?.sourceChecksum, rev1?.sourceChecksum);
  await assert.rejects(pool.query('UPDATE plan_plot_versions SET sha256 = $1 WHERE id = $2', ['changed', result.plotVersionId]), { code: '55000' });

  async function login(id: string) {
    const reply = await app.inject({ method: 'POST', url: '/api/auth/sign-in',
      headers: { 'x-wpr-request': '1' }, payload: { email: id + '@example.invalid', password, requestId: randomUUID() } });
    assert.equal(reply.statusCode, 200, reply.body);
    return String(reply.headers['set-cookie']).split(';')[0]!;
  }
  const adminCookie = await login(actorId);
  const memberCookie = await login(member);
  const plans = `/api/projects/${projectId}/plan-sets/${set.id}`;
  const revisions = `/api/projects/${projectId}/floors/${floorId}/revisions`;
  const post = (cookie: string) => app.inject({ method: 'POST', url: plans + '/regenerate-plot',
    headers: { cookie, 'x-wpr-request': '1' }, payload: { requestId: randomUUID() } });
  assert.equal((await post(memberCookie)).statusCode, 403);
  assert.deepEqual((await post(adminCookie)).json(), { ...result, created: false });
  const get = (path: string) => app.inject({ url: path, headers: { cookie: adminCookie } });
  assert.match((await get(revisions + '/1/output')).json().source.imageUrl, /plot=original$/);
  assert.match((await get(revisions + '/2/output')).json().source.imageUrl, new RegExp('plot=' + result.plotVersionId + '$'));
  const originalPreview = await get(plans + '/pages/1/image?width=800&plot=original');
  const correctedPreview = await get(plans + '/pages/1/image?width=800&plot=' + result.plotVersionId);
  assert.equal(originalPreview.statusCode, 200);
  assert.equal(correctedPreview.statusCode, 200);
  assert.notDeepEqual(originalPreview.rawPayload, correctedPreview.rawPayload);
  for (const number of [1, 2]) {
    const output = await get(revisions + '/' + number + '/pdf');
    assert.equal(output.statusCode, 200, output.body.slice(0, 400));
    const document = await PDFDocument.load(output.rawPayload);
    assert.equal(document.getPageCount(), 1);
    // The print-size underlay stays at 36 x 24 inches; title block and margins extend the PDF.
    assert.equal(document.getPage(0).getWidth(), 2592 + 24);
    assert.equal(document.getPage(0).getHeight(), 1728 + 112);
  }
});
