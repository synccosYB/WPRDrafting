import { indexPlanPdf } from './plan-pdf.ts';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { planChunkBytes } from '../../../src/domain/plan-sheets.ts';
import { openDatabase } from './db.ts';
import { hashPassword } from './password.ts';
import type { PlanStorage } from './plan-storage.ts';
import { floorRevisions, floors, planFiles, planSets, planSheets, projectMembers, projects, users } from './schema.ts';
import { saveRevision } from './revision-store.ts';
import { createServer } from './server.ts';

async function fixture() {
  const pdf = await PDFDocument.create();
  for (let i = 1; i <= 50; i++) {
    const page = pdf.addPage([612, 792]);
    page.drawText(`SHEET NO: A-${100 + i}`, { x: 420, y: 72, size: 9 });
    if (i === 1) {
      page.drawLine({ start: { x: 50, y: 700 }, end: { x: 150, y: 700 }, thickness: 1 });
      page.drawText('SCALE: 1:100', { x: 420, y: 120, size: 9 });
      page.drawText('ELEVATION: 52.50 FT NAVD88', { x: 420, y: 100, size: 9 });
      page.drawText('DISCIPLINE: PLUMBING', { x: 420, y: 145, size: 9 });
      page.drawText('DISCIPLINE: MECHANICAL', { x: 420, y: 163, size: 9 });
    }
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

  const listed = await app.inject({ url: base, headers: { cookie } });
  assert.equal(listed.statusCode, 200, listed.body);
  assert.equal(listed.json().planSets.length, 1);
  assert.equal(listed.json().planSets[0].id, id);
  assert.deepEqual(listed.json().planSets[0].organization, { group: 'mixed', level: 10001 });
  assert.equal((await app.inject({ url: `/api/projects/${hiddenId}/plan-sets`, headers: { cookie } })).statusCode, 404);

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
  assert.ok(floor);
  const collection = `/api/projects/${projectId}/floors`;
  const floorUrl = `${collection}/${floor.id}`;
  const get = (url: string) => app.inject({ url, headers: auth });
  const post = (url: string, payload: object) => app.inject({
    method: 'POST', url, headers: auth, payload: { requestId: randomUUID(), ...payload },
  });
  assert.equal((await get(`/api/projects/${hiddenId}/floors/${floor.id}/setup`)).statusCode, 404);
  assert.equal((await post(floorUrl + '/page', { sourcePageId: sheets[1].id, mappingVersion: 1 })).statusCode, 404);

  // Simulate a review from before the floor setup migration.
  await db.update(planSheets).set({ setupEvidence: null }).where(eq(planSheets.id, floor.sourcePageId!));
  const lines = await get(floorUrl + '/calibration-lines?mappingVersion=1');
  assert.equal(lines.statusCode, 200, lines.body);
  assert.deepEqual(lines.json(), [[50, 92, 150, 92]]);
  assert.deepEqual((await get(floorUrl + '/calibration-lines?mappingVersion=1')).json(), lines.json());
  const details = (await get(floorUrl + '/details')).json();
  assert.equal(details.suggestions.scale.value, '1:100');
  assert.equal(details.suggestions.elevation.value, '52.50 FT NAVD88');
  assert.equal(details.suggestions.discipline, undefined);
  assert.equal(details.suggestions.sheetNumber.evidence.text, 'SHEET NO: A-101');
  const decisions = {
    floorName: { choice: 'corrected', value: 'Ground' }, scale: { choice: 'confirmed' },
    elevation: { choice: 'confirmed' }, sheetNumber: { choice: 'confirmed' }, discipline: { choice: 'unknown' },
  };
  const savedDetails = await post(floorUrl + '/details', { mappingVersion: 1, decisions });
  assert.equal(savedDetails.statusCode, 200, savedDetails.body);
  assert.deepEqual((await get(floorUrl + '/details')).json().decisions.discipline, { choice: 'unknown', value: null });
  const pipe = { id: randomUUID(), kind: 'pipe', discipline: 'Plumbing', points: [{ x: 10, y: 20 }, { x: 1000, y: 1200 }] } as const;
  await saveRevision(db, actorId, floor.id, {
    requestId: randomUUID(), baseRevision: 0, mappingVersion: 1, edits: [{ type: 'add', object: pipe }],
  });

  const calibration = {
    method: 'distance', sheetAnchor: { x: 50, y: 20 }, sheetEnd: { x: 150, y: 20 },
    distanceMm: 1000, worldAnchor: { x: 500, y: 600 }, handedness: -1, rotationDegrees: 90,
    check: { sheet: { x: 80, y: 40 }, expected: { x: 700, y: 900 } },
  };
  const failed = await post(floorUrl + '/calibration', { mappingVersion: 1,
    calibration: { ...calibration, check: { ...calibration.check, expected: { x: 700.51, y: 900 } } } });
  assert.equal(failed.statusCode, 422, failed.body);
  assert.equal((await get(floorUrl + '/setup')).json().calibration, null);
  const confirmed = await post(floorUrl + '/calibration', { mappingVersion: 1, calibration });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.equal((await db.select().from(floorRevisions).where(eq(floorRevisions.floorId, floor.id))).length, 1);
  const saved = await saveRevision(db, actorId, floor.id, { requestId: randomUUID(), baseRevision: 1, mappingVersion: 1, edits: [] });
  assert.equal(saved.number, 2);

  const reviewed = await post(`${sheetUrl}/2`, { ...review, requestId: randomUUID(), createFloor: false, sheetNumber: 'A-102' });
  assert.equal(reviewed.statusCode, 200, reviewed.body);
  const draftingScope = `${base}/${id}/drafting-scope`;
  const excludeSecond = { page: 2, reviewVersion: reviewed.json().reviewVersion, excluded: true };
  const excludeThird = { page: 3, reviewVersion: 0, excluded: true };
  assert.equal((await post(draftingScope, { changes: [excludeThird, { page: 1, reviewVersion: filed.json().reviewVersion, excluded: true }] })).statusCode, 409);
  assert.equal((await get(sheetUrl)).json().sheets[2].excludedFromDrafting, false);
  assert.equal((await post(draftingScope, { changes: [excludeSecond, excludeThird] })).statusCode, 200);
  assert.equal((await post(draftingScope, { changes: [excludeSecond, excludeThird] })).json().updated, 0);
  const afterExclusion = (await get(sheetUrl)).json().sheets;
  assert.equal(afterExclusion.length, 50);
  assert.equal(afterExclusion[1].excludedFromDrafting, true);
  assert.equal(afterExclusion[1].title, 'Reviewed plan');
  assert.ok(afterExclusion[1].reviewedAt);
  assert.equal(afterExclusion[2].reviewedAt, null);
  const available = (await get(floorUrl + '/setup')).json().sheets as { id: string }[];
  assert.equal(available.some(({ id }) => id === sheets[1].id), false);
  assert.equal((await post(floorUrl + '/page', { sourcePageId: sheets[1].id, mappingVersion: 1 })).statusCode, 404);
  assert.equal((await post(`${sheetUrl}/2`, { ...review, requestId: randomUUID(), reviewVersion: afterExclusion[1].reviewVersion })).statusCode, 409);
  assert.equal((await post(draftingScope, { changes: [{ ...excludeSecond, excluded: false }] })).statusCode, 409);
  assert.equal((await post(draftingScope, {
    changes: [{ ...excludeSecond, excluded: false, reviewVersion: afterExclusion[1].reviewVersion }],
  })).statusCode, 200);
  const changed = await post(floorUrl + '/page', { sourcePageId: sheets[1].id, mappingVersion: 1 });
  assert.equal(changed.statusCode, 200, changed.body);
  const setup = (await get(floorUrl + '/setup')).json();
  assert.equal(setup.floor.mappingVersion, 2);
  assert.equal(setup.details.decisions, null);
  assert.equal(setup.calibration, null);
  assert.equal((await get(floorUrl + '/calibration-source?mappingVersion=1')).statusCode, 409);
  assert.equal((await post(floorUrl + '/calibration', { mappingVersion: 1, calibration })).statusCode, 409);
  const unlinked = await post(floorUrl + '/page', { sourcePageId: null, mappingVersion: 2 });
  assert.equal(unlinked.json().mappingVersion, 3);
  const nextRevision = await saveRevision(db, actorId, floor.id, {
    requestId: randomUUID(), baseRevision: 2, mappingVersion: 3,
    edits: [{ type: 'underlay', value: { visible: false, opacity: 0.35 } }],
  });
  const revisions = await db.select().from(floorRevisions).where(eq(floorRevisions.floorId, floor.id)).orderBy(floorRevisions.number);
  assert.deepEqual(revisions.map(({ objects }) => objects), [[pipe], [pipe], [pipe]]);
  assert.equal(revisions[1]?.transform?.status, 'confirmed');
  assert.equal(revisions.find(({ id }) => id === nextRevision.revisionId)?.transform, null);

  const recreated = await post(collection, { name: 'Second floor' });
  assert.equal(recreated.statusCode, 201, recreated.body);
  const secondFloor = `${collection}/${recreated.json().floorId}`;
  assert.equal((await post(floorUrl + '/page', { sourcePageId: sheets[0].id, mappingVersion: 3 })).statusCode, 200);
  assert.equal((await post(secondFloor + '/page', { sourcePageId: sheets[0].id, mappingVersion: 0 })).statusCode, 409);
  const move = { requestId: randomUUID(), sourcePageId: sheets[0].id, mappingVersion: 0, moveFromFloorId: floor.id };
  const moved = await post(secondFloor + '/page', move);
  assert.equal(moved.statusCode, 200, moved.body);
  assert.deepEqual((await post(secondFloor + '/page', move)).json(), moved.json());
  assert.equal((await get(floorUrl + '/setup')).json().floor.sourcePageId, null);
  assert.equal((await get(floorUrl + '/setup')).json().floor.mappingVersion, 5);

  // Sharing a typical source never creates another sheet or moves an existing floor.
  const currentSheet = (await get(sheetUrl)).json().sheets[0];
  const additional = { ...review, requestId: randomUUID(), reviewVersion: currentSheet.reviewVersion,
    floorRange: '3RD-6TH FLR', floorName: 'Third floor', createAdditionalFloor: true };
  const created = await post(sheetUrl + '/1', additional);
  assert.equal(created.statusCode, 200, created.body);
  assert.deepEqual((await post(sheetUrl + '/1', additional)).json(), created.json());
  const thirdFloor = collection + '/' + created.json().floorId;
  const sharedIndex = (await get(sheetUrl)).json().sheets;
  assert.equal(sharedIndex.length, 50);
  assert.equal(sharedIndex[0].id, sheets[0].id);
  assert.equal(sharedIndex[0].linkedFloors.length, 2);
  assert.equal((await get(secondFloor + '/setup')).json().floor.sourcePageId, sheets[0].id);
  assert.equal((await get(thirdFloor + '/setup')).json().floor.sourcePageId, sheets[0].id);
  const duplicate = await post(sheetUrl + '/1', { ...additional, requestId: randomUUID(),
    reviewVersion: sharedIndex[0].reviewVersion, floorName: ' third FLOOR ' });
  assert.equal(duplicate.statusCode, 409);
  const share = await post(floorUrl + '/page', { sourcePageId: sheets[0].id, mappingVersion: 5, shareSource: true });
  assert.equal(share.statusCode, 200, share.body);
  assert.equal((await get(sheetUrl)).json().sheets[0].linkedFloors.length, 3);
  // Establish a building grid from a new independently confirmed reference floor.
  assert.equal((await post(secondFloor + '/calibration', { mappingVersion: 1, calibration })).statusCode, 200);
  const gridOptions = (await get(thirdFloor + '/grid-alignment')).json();
  const reference = gridOptions.references.find((r: {floorId:string}) => r.floorId === recreated.json().floorId);
  assert.ok(reference);
  const matches = [{reference:{x:50,y:20},target:{x:50,y:20}}, {reference:{x:150,y:20},target:{x:150,y:20}},
    {reference:{x:80,y:40},target:{x:80,y:40}}];
  const payload = {reviewedOverlay:true,priorId:null,baseRevision:0,mappingVersion:1,referenceFloorId:reference.floorId,referenceCalibrationId:reference.calibrationId,matches};
  assert.equal((await post(thirdFloor + '/grid-alignment', {...payload,matches:[...matches.slice(0,2),{...matches[2]!,target:{x:81,y:40}}]})).statusCode,422);
  assert.equal((await get(thirdFloor + '/setup')).json().calibration,null);
  // An independent scale is not membership of the project's riser grid.
  assert.equal((await post(thirdFloor+'/calibration',{mappingVersion:1,calibration})).statusCode,200);
  const independent=(await get(thirdFloor+'/setup')).json().calibration;
  const riserFloor=async()=> (await get('/api/projects/'+projectId+'/risers')).json().floors.find((f:{id:string})=>f.id===created.json().floorId);
  assert.equal((await riserFloor()).aligned,false);
  assert.equal((await post(secondFloor+'/grid-reference',{mappingVersion:1,calibrationId:reference.calibrationId,confirmed:true})).statusCode,200);
  const aligned=await post(thirdFloor+'/grid-alignment',{...payload,priorId:independent.id});
  assert.equal(aligned.statusCode,200,aligned.body);
  assert.equal((await riserFloor()).aligned,true);
  const gridSaved=(await get(thirdFloor + '/setup')).json().calibration;
  assert.equal(gridSaved.verification.passed,true);
  assert.equal(gridSaved.gridEvidence.errorsMm.length,3);
  assert.ok(gridSaved.gridEvidence.errorsMm.every((e:number)=>e<=2));
  assert.equal((await post(thirdFloor + '/grid-alignment',payload)).statusCode,409);
  assert.equal((await post(secondFloor + '/calibration',{mappingVersion:1,calibration})).statusCode,409);
  assert.equal((await post(thirdFloor + '/page', { sourcePageId: null, mappingVersion: 1 })).statusCode, 200);
  assert.equal((await get(sheetUrl)).json().sheets[0].linkedFloors.length, 2);
  assert.equal((await get(secondFloor + '/setup')).json().floor.sourcePageId, sheets[0].id);
  assert.deepEqual((await db.select().from(floorRevisions).where(eq(floorRevisions.floorId, floor.id)).orderBy(floorRevisions.number)).map(({ objects }) => objects), [[pipe], [pipe], [pipe]]);
  const another=(await get(sheetUrl)).json().sheets.find((s:{page:number;excludedFromDrafting:boolean})=>s.page>2&&!s.excludedFromDrafting);
  assert.ok(another);
  const batch={...review,reviewVersion:another.reviewVersion,requestId:randomUUID(),createFloor:false,linkDetected:true,floorRange:'11th and 12th floors'};
  const endpoint=sheetUrl+'/'+another.page;
  assert.equal((await post(endpoint,{...batch, title:'COVER SHEET AND',floorRange:'3rd floor',requestId:randomUUID()})).statusCode,409);
  const linked=await post(endpoint,batch);
  assert.equal(linked.statusCode,200,linked.body);
  assert.deepEqual((await post(endpoint,batch)).json(),linked.json());
  const names=async()=> (await get(sheetUrl)).json().sheets.find((s:{id:string})=>s.id===another.id).linkedFloors.map((f:{name:string})=>f.name).sort();
  assert.deepEqual(await names(),['FLOOR 11','FLOOR 12']);
});

test('a cover with a drawing list cannot supply a floor or an ambiguous sheet ID', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612,792]);
  page.drawText('TITLE: COVER SHEET AND SCHEDULES', {x:380,y:100,size:8});
  page.drawText('LEVELS: 3rd floor', {x:380,y:70,size:8});
  page.drawText('A-102.00', {x:550,y:220,size:8});
  page.drawText('A-103.00', {x:550,y:30,size:8});
  const [cover] = await indexPlanPdf(Buffer.from(await pdf.save()));
  assert.equal(cover?.purpose, 'cover');
  assert.equal(cover?.floorRange, null);
  assert.equal(cover?.sheetNumber, null);
});
