import {fixturePosition} from '../../../src/domain/auto-fixtures.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import type { Calibration } from '../../../src/domain/calibration.ts';
import { currentAiPin, runAiJob, sameAiPin, reviewedFixtures } from './ai-jobs.ts';
import type { AiProvider } from './ai-provider.ts';
import { selectAiReferenceMode } from './ai-references.ts';
import { openDatabase } from './db.ts';
import { aiDecisions, aiJobs, aiUsage, floorCalibrations, floorRevisions, floors, planFiles, planSets, planSheets, projects, users } from './schema.ts';
import { saveRevision } from './revision-store.ts';
import { fromPrintedScale } from '../../../src/domain/calibration.ts';

test('a worker reclaims an expired lease once and rejects malformed geometry without altering the drawing', async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl);
  const { db, pool } = openDatabase(databaseUrl);
  t.after(() => pool.end());
  const actorId = randomUUID(), projectId = randomUUID(), fileId = randomUUID(), setId = randomUUID(), sheetId = randomUUID(), floorId = randomUUID();
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  pdf.addPage([612, 792]);
  const bytes = Buffer.from(await pdf.save());
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const plumbingPdf = await PDFDocument.create();
  for (let page = 0; page < 6; page++) plumbingPdf.addPage([792, 612]);
  const plumbingBytes = Buffer.from(await plumbingPdf.save());
  const plumbingFile = randomUUID(), plumbingSet = randomUUID(), plumbingSheet = randomUUID();
  await db.insert(users).values({ id: actorId, email: `${actorId}@example.invalid`, name: 'QA Drafter', role: 'drafter', passwordHash: 'not used' });
  await db.insert(projects).values({ id: projectId, code: projectId, name: 'AI fixture test' });
  await db.insert(planFiles).values({ id: fileId, projectId, name: 'plan.pdf', size: bytes.length, sha256: checksum, storageKey: fileId, uploadedBy: actorId });
  await db.insert(planFiles).values({ id: plumbingFile, projectId, name: 'plumbing.pdf', size: plumbingBytes.length,
    sha256: createHash('sha256').update(plumbingBytes).digest('hex'), storageKey: plumbingFile, uploadedBy: actorId });
  await db.insert(planSets).values([{ id: setId, projectId, fileId, pageCount: 2 },
    { id: plumbingSet, projectId, fileId: plumbingFile, pageCount: 6 }]);
  await db.insert(planSheets).values([
    { id: sheetId, planSetId: setId, page: 1, widthPoints: 612, heightPoints: 792, readFromPlan: {}, floorRange: '1ST FLOOR' },
    { planSetId: setId, page: 2, widthPoints: 612, heightPoints: 792, readFromPlan: {}, excludedFromDrafting: true },
    { id: plumbingSheet, planSetId: plumbingSet, page: 1, widthPoints: 792, heightPoints: 612, readFromPlan: {},
      sheetNumber: 'P-101', title: 'FIRST FLOOR PLUMBING PLAN', purpose: 'floor_plan' },
    { planSetId: plumbingSet, page: 2, widthPoints: 792, heightPoints: 612, readFromPlan: {},
      sheetNumber: 'P-601', title: 'PLUMBING FIXTURE SCHEDULE', purpose: 'schedule' },
  ]);
  const [floor] = await db.insert(floors).values({ id: floorId, projectId, name: 'Level 1', mappingVersion: 1,
    sourcePageId: sheetId, sourceVersion: 1, sourceChecksum: checksum }).returning();
  const calibration: Calibration = fromPrintedScale({ sourcePageId: sheetId, sourceVersion: 1, sheetAnchor: { x: 0, y: 0 },
    worldAnchor: { x: 0, y: 0 }, rotation: 0, handedness: -1 }, 100, 'confirmed');
  await db.insert(floorCalibrations).values({ floorId, mappingVersion: 1, sourcePageId: sheetId, confirmedBy: actorId, transform: calibration,
    inputs: { method: 'printed', scaleText: '1:100', sheetAnchor: { x: 0, y: 0 }, worldAnchor: { x: 0, y: 0 }, rotationDegrees: 0,
      handedness: -1, check: { sheet: { x: 72, y: 0 }, expected: { x: 2540, y: 0 } } },
    verification: { actual: { x: 2540, y: 0 }, expected: { x: 2540, y: 0 }, errorMm: 0, passed: true } });
  const storage = { async read(key: string) {
    return key === fileId ? bytes : key === plumbingFile ? plumbingBytes : null;
  }, async write() {}, async remove() {} };
  let calls = 0;
  let malformed = false;
  let partial = false;
  let priced = true;
  let failLaterBatch = false;
  let sources: string[] = [];
  const runtime = { release: 'fixture', provider: { model: 'fixture', async detect({ references }: Parameters<AiProvider['detect']>[0]) {
    calls++;
    sources = (references ?? []).map(({ label }) => label);
    if (failLaterBatch && references?.some(({ reference }) => reference === 'R5')) throw new Error('Provider failure');
    return { output: { questions: [], fixtures: [{
      type: 'Sink', room: null, confidence: 'low', evidence: 'Oval symbol', uncertainty: null,
      box: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }, point: { x: malformed ? 1.5 : 0.15, y: 0.15 },
      referenceEvidence: [{ reference: 'R2', evidence: 'Sink in fixture schedule' }, { reference: 'R99', evidence: 'Invalid reference' }],
    }] }, partial, usage: { providerRequestId: 'fixture-response', inputTokens: 12, outputTokens: 8, providerCostNanoUsd: priced ? 10_000_001 : null } };
  } } };
  const pin = await currentAiPin(db, floor!, runtime);
  assert.ok(pin);
  const id = randomUUID();
  await db.insert(aiJobs).values({ id, floorId, actorId, prompt: 'Detect fixtures', pin, status: 'batch_running', attempts: 1,
    fencingToken: randomUUID(), leaseUntil: new Date(Date.now() - 5000) });
  await Promise.all([runAiJob(db, storage, runtime), runAiJob(db, storage, runtime)]);
  assert.equal(calls, 1);
  assert.deepEqual(sources, ['plumbing.pdf · Page 1 · P-101 · FIRST FLOOR PLUMBING PLAN',
    'plumbing.pdf · Page 2 · P-601 · PLUMBING FIXTURE SCHEDULE']);
  const [done] = await db.select().from(aiJobs).where(eq(aiJobs.id, id));
  assert.equal(done?.status, 'succeeded');
  assert.equal(done.attempts, 2);
  assert.equal(done.chargeNanoUsd, 13_000_001);
  assert.ok(done.completedAt);
  assert.ok(done.result?.questions[0]?.includes('Verify this fixture'));
  assert.deepEqual(done.result?.fixtures[0]?.referenceEvidence, [{ reference: 'R2', evidence: 'Sink in fixture schedule' }]);
  assert.equal(done.result?.references?.sheets.filter(({ sent }) => sent).length, 2);
  const [usage] = await db.select().from(aiUsage).where(eq(aiUsage.jobId, id));
  assert.equal(usage?.providerCostNanoUsd, 10_000_001);

  const autoId=randomUUID();
  const isolated=selectAiReferenceMode(pin,'source')!;
  await db.insert(aiJobs).values({id:autoId,floorId,actorId,prompt:'Find missing fixtures',pin:{...isolated,auto:true},status:'batch_queued'});
  await runAiJob(db,storage,runtime);
  const [auto]=await db.select().from(aiJobs).where(eq(aiJobs.id,autoId));
  assert.equal(auto?.result?.fixtures[0]?.origin,'AI');
  assert.equal(auto?.result?.fixtures[0]?.verified,false);
  const stage=(x?:number)=>db.transaction(tx=>reviewedFixtures(tx,floor!,actorId,{jobId:autoId,review:{
    fixtures:[{index:0,type:'Sink',measured:x===undefined?undefined:{x,y:location.y}}],
    questions:[],note:'Independent check'}},runtime));
  const location=fixturePosition(isolated,auto!.result!.fixtures[0]!);
  await assert.rejects(stage(),/within 2 mm/);
  await assert.rejects(stage(location.x+2.01),/within 2 mm/);
  assert.equal((await stage(location.x+1.99)).length,1);
  const analystId=randomUUID();
  await db.insert(aiJobs).values({id:analystId,floorId,actorId,prompt:'Plan review',pin:{...pin,agent:'plan-analyst'},status:'succeeded',result:done.result});
  await assert.rejects(db.transaction(tx=>reviewedFixtures(tx,floor!,actorId,{jobId:analystId,review:{fixtures:[],questions:[],note:'Reviewed'}},runtime)),/advisory only/);

  malformed = true;
  const failedId = randomUUID();
  await db.insert(aiJobs).values({ id: failedId, floorId, actorId, prompt: 'Detect fixtures', pin, status: 'batch_queued' });
  await runAiJob(db, storage, runtime);
  const [failed] = await db.select().from(aiJobs).where(eq(aiJobs.id, failedId));
  assert.equal(failed?.status, 'failed');
  assert.equal(failed.result, null);
  assert.equal(failed.chargeNanoUsd, 13_000_001);
  assert.equal((await db.select().from(floorRevisions).where(eq(floorRevisions.floorId, floorId))).length, 0);

  partial = true;
  malformed = false;
  const partialId = randomUUID();
  await db.insert(aiJobs).values({ id: partialId, floorId, actorId, prompt: 'Detect fixtures', pin, status: 'batch_queued' });
  await runAiJob(db, storage, runtime);
  const [partialResult] = await db.select().from(aiJobs).where(eq(aiJobs.id, partialId));
  assert.equal(partialResult?.status, 'succeeded');
  assert.equal(partialResult.chargeNanoUsd, 13_000_001);

  partial = false;
  priced = false;
  const unpricedId = randomUUID();
  await db.insert(aiJobs).values({ id: unpricedId, floorId, actorId, prompt: 'Detect fixtures', pin, status: 'batch_queued' });
  await runAiJob(db, storage, runtime);
  const [unpricedResult] = await db.select().from(aiJobs).where(eq(aiJobs.id, unpricedId));
  assert.equal(unpricedResult?.status, 'succeeded');
  assert.equal(unpricedResult.chargeNanoUsd, null);

  await db.insert(planSheets).values([
    { page: 3, sheetNumber: 'P-102', title: 'SECOND FLOOR SANITARY PLAN', purpose: 'floor_plan' as const },
    { page: 4, sheetNumber: 'P-001', title: 'TITLE SHEET', purpose: 'cover' as const },
    { page: 5, sheetNumber: 'P-301', title: 'SANITARY RISER DIAGRAM', purpose: 'other' as const },
    { page: 6, sheetNumber: 'P-302', title: null, purpose: 'unknown' as const },
  ].map((sheet) => ({ ...sheet, planSetId: plumbingSet, widthPoints: 792, heightPoints: 612, readFromPlan: {} })));
  const fullPin = await currentAiPin(db, floor!, runtime);
  assert.ok(fullPin);
  const sourceOnly = selectAiReferenceMode(fullPin, 'source');
  assert.equal(sourceOnly?.referenceMode, 'source');
  assert.equal(sourceOnly?.referenceScope?.total, 0);
  assert.deepEqual(sourceOnly?.referenceScope?.sheets, []);
  assert.equal(sourceOnly?.referenceScope?.fingerprint, fullPin.referenceScope?.fingerprint);
  assert.equal(sourceOnly?.sourcePageId, fullPin.sourcePageId);
  assert.equal(fullPin.referenceScope?.total, 6);
  assert.equal(fullPin.referenceScope?.sheets.length, 6);
  assert.deepEqual(selectAiReferenceMode(fullPin, 'recommended')?.referenceScope?.sheets.map(({ page }) => page), [1, 2, 5]);
  assert.equal(fullPin.referenceScope?.sheets.find(({ page }) => page === 6)?.relevance, 'review');
  const batchedId = randomUUID();
  priced = true;
  await db.insert(aiJobs).values({ id: batchedId, floorId, actorId, prompt: 'Check six references', pin: fullPin, status: 'batch_queued' });
  await runAiJob(db, storage, runtime);
  const [checkpoint] = await db.select().from(aiJobs).where(eq(aiJobs.id, batchedId));
  assert.equal(checkpoint?.status, 'batch_queued');
  assert.equal(checkpoint.attempts, 0);
  assert.equal(checkpoint.batches[0]?.references.filter(({ reviewed }) => reviewed).length, 4);
  assert.equal(checkpoint.result, null);
  assert.equal((await db.select().from(aiUsage).where(eq(aiUsage.jobId, batchedId))).length, 0);
  const callsBeforeResume = calls;
  await Promise.all([runAiJob(db, storage, runtime), runAiJob(db, storage, runtime)]);
  const [batched] = await db.select().from(aiJobs).where(eq(aiJobs.id, batchedId));
  assert.equal(calls, callsBeforeResume + 1);
  assert.equal(batched?.status, 'succeeded');
  assert.equal(batched.result?.fixtures.length, 1);
  assert.deepEqual(batched.result?.references?.sheets.map(({ reference, reviewed }) => [reference, reviewed]),
    [1, 2, 3, 4, 5, 6].map((number) => [`R${number}`, true]));
  assert.equal(batched.chargeNanoUsd, 26_000_003);
  const [batchedUsage] = await db.select().from(aiUsage).where(eq(aiUsage.jobId, batchedId));
  assert.equal(batchedUsage?.inputTokens, 24);
  assert.equal(batchedUsage?.outputTokens, 16);

  const incompleteId = randomUUID();
  failLaterBatch = true;
  await db.insert(aiJobs).values({ id: incompleteId, floorId, actorId, prompt: 'Keep the first batch after failure', pin: fullPin, status: 'batch_queued' });
  await runAiJob(db, storage, runtime);
  await runAiJob(db, storage, runtime);
  const [incomplete] = await db.select().from(aiJobs).where(eq(aiJobs.id, incompleteId));
  assert.equal(incomplete?.status, 'succeeded');
  assert.equal(incomplete.chargeNanoUsd, 13_000_001);
  assert.equal(incomplete.result?.references?.sheets.length, 6);
  assert.equal(incomplete.result?.references?.sheets.filter(({ reviewed }) => reviewed).length, 4);
  assert.ok(incomplete.result?.questions.some((question) => question.includes('Could not review R5, R6')));

  const legacyId = randomUUID();
  await db.insert(aiJobs).values({ id: legacyId, floorId, actorId, prompt: 'Legacy queue record', pin: fullPin, status: 'queued' });
  assert.equal(await runAiJob(db, storage, runtime), false);
  const [legacy] = await db.select().from(aiJobs).where(eq(aiJobs.id, legacyId));
  assert.equal(legacy?.status, 'queued');
  await db.update(aiJobs).set({ status: 'failed' }).where(eq(aiJobs.id, legacyId));

  const expiredId = randomUUID();
  failLaterBatch = false;
  await db.insert(aiJobs).values({ id: expiredId, floorId, actorId, prompt: 'Continue after a dead worker',
    pin: fullPin, status: 'batch_running', attempts: 3, leaseUntil: new Date(Date.now() - 5_000), fencingToken: randomUUID() });
  await runAiJob(db, storage, runtime);
  const [expired] = await db.select().from(aiJobs).where(eq(aiJobs.id, expiredId));
  assert.equal(expired?.status, 'batch_queued');
  assert.equal(expired.attempts, 0);
  assert.match(expired.batches[0]?.error ?? '', /timed out/);
  await runAiJob(db, storage, runtime);
  const [recovered] = await db.select().from(aiJobs).where(eq(aiJobs.id, expiredId));
  assert.equal(recovered?.status, 'succeeded');
  assert.equal(recovered.result?.references?.sheets.filter(({ reviewed }) => reviewed).length, 2);

  await db.update(planSheets).set({ excludedFromDrafting: true }).where(eq(planSheets.id, plumbingSheet));
  assert.equal(sameAiPin(pin, await currentAiPin(db, floor!, runtime)), false);

  await saveRevision(db, actorId, floorId, { requestId: randomUUID(), baseRevision: 0, mappingVersion: 1, edits: [] });
  await assert.rejects(saveRevision(db, actorId, floorId, {
    requestId: randomUUID(), baseRevision: 1, mappingVersion: 1, edits: [{ type: 'underlay', value: { visible: false, opacity: 0.5 } }],
    aiReview: { jobId: id, review: { fixtures: [{ index: 0, type: 'Sink' }], questions: [{ index: 0, resolution: 'Checked' }], note: 'Reviewed' } },
  }, runtime), /Run a fresh analysis/);
  assert.equal((await db.select().from(aiDecisions).where(eq(aiDecisions.jobId, id))).length, 0);
});
