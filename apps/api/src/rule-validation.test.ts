import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import { PDFDocument } from 'pdf-lib';
import { fromPrintedScale, sheetToWorld } from '../../../src/domain/calibration.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import { activeFixtureRules } from './active-wpr-rules.ts';
import { currentAiPin, sameAiPin } from './ai-jobs.ts';
import type { AiRuntime } from './ai-jobs.ts';
import { openDatabase } from './db.ts';
import { digest } from './password.ts';
import { registerRuleValidation } from './rule-validation-routes.ts';
import { runRuleValidation } from './rule-validation-worker.ts';
import { floorRevisions, floors, planFiles, planSets, planSheets, projects, sessions, users } from './schema.ts';
import { registerWprRules } from './wpr-rules.ts';

test('only independently validated versions can become active, and failures, model changes and teaching reuse invalidate them', async (t) => {
  assert.ok(process.env.DATABASE_URL);
  const { db, pool } = openDatabase(process.env.DATABASE_URL);
  const actor = randomUUID();
  const model = `validation-${actor}`;
  const passwordHash = 'test-only';
  await db.insert(users).values({ id: actor, name: 'Validation QA', email: `${actor}@example.invalid`, role: 'admin', passwordHash });
  const token = randomUUID();
  await db.insert(sessions).values({ userId: actor, tokenHash: digest(token), expiresAt: new Date(Date.now() + 120_000) });
  const files = new Map<string, Buffer>();
  const floorRows: (typeof floors.$inferSelect)[] = [];
  const sheetIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const projectId = randomUUID(), floorId = randomUUID(), sheetId = randomUUID(), fileId = randomUUID(), setId = randomUUID();
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText(`Independent QA plan ${i + 1}`);
    const bytes = Buffer.from(await pdf.save());
    const checksum = createHash('sha256').update(bytes).digest('hex');
    files.set(fileId, bytes);
    await db.insert(projects).values({ id: projectId, code: projectId, name: `Validation QA ${i + 1}` });
    await db.insert(planFiles).values({ id: fileId, projectId, name: 'validation.pdf', size: bytes.length, sha256: checksum,
      storageKey: fileId, uploadedBy: actor });
    await db.insert(planSets).values({ id: setId, projectId, fileId, pageCount: 1 });
    await db.insert(planSheets).values({ id: sheetId, planSetId: setId, page: 1, widthPoints: 612, heightPoints: 792, readFromPlan: {} });
    const [floor] = await db.insert(floors).values({ id: floorId, projectId, name: 'First floor', mappingVersion: 1,
      sourcePageId: sheetId, sourceVersion: 1, sourceChecksum: checksum }).returning();
    floorRows.push(floor!);
    sheetIds.push(sheetId);
    const transform = fromPrintedScale({ sourcePageId: sheetId, sourceVersion: 1, sheetAnchor: { x: 0, y: 0 },
      worldAnchor: { x: 0, y: 0 }, rotation: 0, handedness: -1 }, 20, 'confirmed');
    const prior: DrawingObject = { id: randomUUID(), kind: 'note', discipline: 'Plumbing', label: 'Baseline note', points: [{ x: 10, y: 10 }] };
    const expected: DrawingObject = { id: randomUUID(), kind: 'fixture', discipline: 'Plumbing', label: 'Sink',
      points: [sheetToWorld({ x: 306, y: 396 }, transform)] };
    const common = { floorId, underlay: { visible: true, opacity: 0.35 }, transform, mappingVersion: 1, savedBy: actor, sourceChecksum: checksum };
    await db.insert(floorRevisions).values([
      { ...common, number: 1, objects: [prior] }, { ...common, number: 2, objects: [prior, expected] },
    ]);
  }
  let questions: string[] = [];
  let pointX = 0.5;
  const inspected: string[] = [];
  const instruction = 'Find fixture symbols on this plumbing floor.';
  const runtime: AiRuntime = { release: 'qa', provider: { model, async detect(input) {
    assert.deepEqual(input.rules, [instruction]);
    assert.deepEqual(input.baseline?.map(({ label }) => label), ['Baseline note']);
    assert.equal(input.sheetContext?.floor, 'First floor');
    inspected.push(input.prompt);
    return { output: { questions, fixtures: [{
      type: 'Sink', room: 'QA bathroom', confidence: 'high', evidence: 'Sink symbol', uncertainty: null,
      box: { x: 0.45, y: 0.45, width: 0.12, height: 0.1 }, point: { x: pointX, y: 0.5 },
    }] } };
  } } };
  const storage = { async read(key: string) { return files.get(key) ?? null; }, async write() {}, async remove() {} };
  const app = fastify();
  registerWprRules(app, db, runtime);
  registerRuleValidation(app, db, runtime);
  t.after(async () => { await app.close(); await pool.end(); });
  function post(path: string, body: object) {
    return app.inject({ method: 'POST', url: '/api' + path, headers: { 'x-wpr-request': '1', cookie: `wpr_session=${token}` },
      payload: { requestId: randomUUID(), ...body } });
  }
  const rule = await post('/teaching', { instruction, sheetId: sheetIds[3], rule: { discipline: 'Plumbing', title: 'QA rule' } });
  assert.equal(rule.statusCode, 201, rule.body);
  const { ruleId } = rule.json();
  const cases = [];
  for (let i = 0; i < 3; i++) {
    const response = await post('/validation-cases', { name: `Case ${i + 1}`, prompt: `Baseline ${i + 1}`,
      floorId: floorRows[i]!.id, baseline: 1, reference: 2 });
    assert.equal(response.statusCode, 201, response.body);
    cases.push(response.json().caseId as string);
  }
  const reused = await post('/validation-cases', { name: 'Teaching source', prompt: 'QA',
    floorId: floorRows[3]!.id, baseline: 1, reference: 2 });
  assert.equal(reused.statusCode, 409);
  const duplicate = await post('/validation-cases', { name: 'Another case on same sheet', prompt: 'QA',
    floorId: floorRows[0]!.id, baseline: 1, reference: 2 });
  assert.equal(duplicate.statusCode, 201, duplicate.body);
  assert.equal((await post('/validations', { versionId: ruleId, caseIds: [cases[0], cases[1], duplicate.json().caseId] })).statusCode, 409);
  assert.equal((await post('/validations', { versionId: ruleId, caseIds: cases.slice(0, 2) })).statusCode, 400);
  const baselinePin = await currentAiPin(db, floorRows[0]!, runtime);
  assert.ok(baselinePin);
  assert.deepEqual(baselinePin.ruleVersions, []);
  const first = await post('/validations', { versionId: ruleId, caseIds: cases });
  assert.equal(first.statusCode, 202, first.body);
  const activate = (validationId: string) => post(`/rules/${ruleId}/activate`, { validationId });
  assert.equal((await activate(first.json().validationId)).statusCode, 409);
  for (let i = 0; i < 2; i++) await runRuleValidation(db, storage, runtime);
  assert.equal((await activate(first.json().validationId)).statusCode, 409);
  await runRuleValidation(db, storage, runtime);
  assert.deepEqual(inspected, ['Baseline 1', 'Baseline 2', 'Baseline 3']);
  const activation = await activate(first.json().validationId);
  assert.equal(activation.statusCode, 200, activation.body);
  assert.equal((await activeFixtureRules(db, model))[0]?.instruction, instruction);
  const activePin = await currentAiPin(db, floorRows[0]!, runtime);
  assert.equal(activePin?.ruleVersions?.[0]?.id, ruleId);
  assert.equal(sameAiPin(baselinePin, activePin), false);
  assert.deepEqual(await activeFixtureRules(db, 'different-model'), []);
  const list = await app.inject({ url: '/api/rules', headers: { cookie: `wpr_session=${token}` } });
  assert.equal(list.json().rules.find((row: { id: string }) => row.id === ruleId).versions[0].active, true);

  const later = await post('/validations', { versionId: ruleId, caseIds: cases });
  assert.equal(later.statusCode, 202, later.body);
  questions = ['Unverified fixture'];
  await runRuleValidation(db, storage, runtime);
  questions = [];
  pointX = 0.502;
  await runRuleValidation(db, storage, runtime);
  pointX = 0.5;
  await runRuleValidation(db, storage, runtime);
  assert.deepEqual(await activeFixtureRules(db, model), []);
  assert.equal((await activate(first.json().validationId)).statusCode, 409);
  assert.equal((await activate(later.json().validationId)).statusCode, 409);
  const audit = await app.inject({ url: '/api/rules', headers: { cookie: `wpr_session=${token}` } });
  const audited = audit.json().rules.find((row: { id: string }) => row.id === ruleId).versions[0];
  assert.equal(audited.active, false);
  assert.equal(audited.validationHistory[0].agent,'accuracy');
  assert.equal('model' in audited.validationHistory[0],false);
  assert.equal('model' in audited.validationHistory[1],false);
  assert.deepEqual(audited.validationHistory.map((run: { id: string; status: string }) => [run.id, run.status]),
    [[later.json().validationId, 'failed'], [first.json().validationId, 'passed']]);
  assert.equal(audited.activationHistory.length, 1);
  assert.equal(audited.activationHistory[0].validationId, first.json().validationId);
  assert.equal(audited.activationHistory[0].actor, 'Validation QA');
  assert.equal(audited.validationHistory[0].outcomes.filter((outcome: { passed: boolean }) => !outcome.passed).length, 2);
  const fresh = await post('/validations', { versionId: ruleId, caseIds: cases });
  for (let i = 0; i < 3; i++) await runRuleValidation(db, storage, runtime);
  assert.equal((await activate(fresh.json().validationId)).statusCode, 200);
  const newDraft = await post('/teaching', { instruction, sheetId: sheetIds[0], rule: { id: ruleId, expectedVersion: 1 } });
  assert.equal(newDraft.statusCode, 201, newDraft.body);
  assert.deepEqual(await activeFixtureRules(db, model), []);
  assert.equal((await activate(fresh.json().validationId)).statusCode, 409);
});
