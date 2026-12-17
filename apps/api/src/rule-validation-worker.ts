import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { sheetToWorld } from '../../../src/domain/calibration.ts';
import { matchValidationDrawing } from '../../../src/domain/rule-validation.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import type { ValidationOutcome } from '../../../src/domain/wpr-rules.ts';
import { teachingContamination } from './active-wpr-rules.ts';
import type { AiRuntime } from './ai-jobs.ts';
import { renderAiPages } from './ai-pdf-renderer.ts';
import { AiProviderError, parseDetection } from './ai-provider.ts';
import type { Database } from './db.ts';
import type { PlanStorage } from './plan-storage.ts';
import { floorRevisions, planFiles, planSets, planSheets, wprRuleActivations, wprRuleVersions,
  wprValidationCases, wprValidations } from './schema.ts';

async function evaluateCase(db: Database, storage: PlanStorage, runtime: AiRuntime,
  caseId: string, instruction: string): Promise<ValidationOutcome> {
  const [source] = await db.select({
    test: wprValidationCases, baseline: floorRevisions, width: planSheets.widthPoints, height: planSheets.heightPoints,
    key: planFiles.storageKey, contaminated: teachingContamination(sql`${wprValidationCases.checksum}`, sql`${wprValidationCases.page}`),
  }).from(wprValidationCases).innerJoin(floorRevisions, eq(floorRevisions.id, wprValidationCases.baselineId))
    .innerJoin(planSheets, eq(planSheets.id, wprValidationCases.sheetId))
    .innerJoin(planSets, eq(planSets.id, planSheets.planSetId)).innerJoin(planFiles, eq(planFiles.id, planSets.fileId))
    .where(and(eq(wprValidationCases.id, caseId), eq(wprValidationCases.checksum, planFiles.sha256)));
  if (!source || source.contaminated || source.baseline.transform?.status !== 'confirmed') {
    return { caseId, passed: false, message: 'The held-out sheet is unavailable or was used for teaching.' };
  }
  const bytes = await storage.read(source.key);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== source.test.checksum) {
    return { caseId, passed: false, message: 'The held-out PDF could not be verified.' };
  }
  const [page] = await renderAiPages({ bytes, pages: [source.test.page], width: 2000 });
  if (!page?.image || page.image.length > 5 * 1024 * 1024) {
    return { caseId, passed: false, message: 'The held-out page could not be rendered within the analysis budget.' };
  }
  const response = await runtime.provider.detect({
    image: page.image, prompt: source.test.prompt, rules: [instruction], baseline: source.baseline.objects,
    signal: AbortSignal.timeout(120_000),
  });
  const fail = (message: string) => ({ caseId, passed: false, message });
  if (response.partial) return fail('The provider returned an incomplete analysis.');
  let output: ReturnType<typeof parseDetection>;
  try {
    output = parseDetection(response.output);
  } catch (error) {
    return fail(error instanceof RangeError ? 'Fixture outside its plan evidence.' : 'Invalid fixture response schema.');
  }
  if (output.questions.length) return fail('Open question: ' + output.questions[0]!.slice(0, 160));
  const uncertain = output.fixtures.find(f => f.uncertainty);
  if (uncertain) return fail('Uncertain fixture: ' + uncertain.uncertainty!.slice(0, 160));
  // The reference remains server-side and is fetched only after inference.
  const [expected] = await db.select({ objects: floorRevisions.objects }).from(floorRevisions)
    .where(eq(floorRevisions.id, source.test.referenceId));
  const transform = source.baseline.transform;
  const additions: DrawingObject[] = output.fixtures.map((fixture, index) => ({
    id: `validation-fixture-${index}`, kind: 'fixture', discipline: 'Plumbing', label: fixture.type,
    points: [sheetToWorld({ x: fixture.point.x * source.width, y: fixture.point.y * source.height }, transform)],
  }));
  const existing = new Set(source.baseline.objects.map(({ id }) => id));
  const referenceAdditions = expected?.objects.filter(({ id }) => !existing.has(id));
  const passed = Boolean(referenceAdditions && matchValidationDrawing(additions, referenceAdditions));
  return { caseId, passed, message: passed ? 'The drawing matched within 2 mm.' : 'The drawing differed from the reference in kind, discipline, label, or position.' };
}

export async function runRuleValidation(db: Database, storage: PlanStorage, runtime: AiRuntime) {
  const token = randomUUID();
  const [claim] = (await db.execute<{ id: string; exhausted: boolean }>(sql`
    with next_run as (
      select id, attempts from wpr_validations where status = 'queued'
        or (status = 'running' and lease_until <= now())
      order by sequence for update skip locked limit 1
    )
    update wpr_validations set status = 'running', attempts = wpr_validations.attempts + 1,
      fencing_token = ${token}, lease_until = now() + interval '5 minutes'
    from next_run where wpr_validations.id = next_run.id
    returning wpr_validations.id, next_run.attempts >= 3 as exhausted
  `)).rows;
  if (!claim) return;
  const [record] = await db.select({ run: wprValidations, instruction: wprRuleVersions.instruction }).from(wprValidations)
    .innerJoin(wprRuleVersions, eq(wprRuleVersions.id, wprValidations.versionId))
    .where(and(eq(wprValidations.id, claim.id), eq(wprValidations.fencingToken, token)));
  if (!record) return;
  const { run, instruction } = record;
  const fence = and(eq(wprValidations.id, run.id), eq(wprValidations.fencingToken, token));
  if (run.model !== runtime.provider.model) {
    await db.update(wprValidations).set({ status: 'failed', leaseUntil: null, fencingToken: null }).where(fence);
    return;
  }
  const caseId = run.caseIds[run.outcomes.length]!;
  let outcome: ValidationOutcome;
  try {
    if (claim.exhausted) throw new AiProviderError('The worker timed out on this case.');
    outcome = await evaluateCase(db, storage, runtime, caseId, instruction);
  } catch (error) {
    if (error instanceof AiProviderError && error.retryable && run.attempts < 3) {
      await db.update(wprValidations).set({ status: 'queued', leaseUntil: null, fencingToken: null }).where(fence);
      return;
    }
    outcome = { caseId, passed: false, message: error instanceof AiProviderError ? error.message : 'The case did not return a usable AI result.' };
  }
  const outcomes = [...run.outcomes, outcome];
  const complete = outcomes.length === run.caseIds.length;
  const status = !complete ? 'queued' : outcomes.every(({ passed }) => passed) ? 'passed' : 'failed';
  await db.update(wprValidations).set({ outcomes, status, attempts: 0, leaseUntil: null, fencingToken: null }).where(fence);
}

export function startRuleValidationWorker(db: Database, storage: PlanStorage, runtime: AiRuntime, onError: () => void) {
  // Revoke activations on a model change so switching back still requires reactivation.
  void db.delete(wprRuleActivations).where(sql`exists (
    select 1 from wpr_validations prior
    where prior.id = ${wprRuleActivations.validationId} and prior.model <> ${runtime.provider.model}
  )`).catch(onError);
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void runRuleValidation(db, storage, runtime).catch(onError).finally(() => { running = false; });
  }, 2500);
  timer.unref();
  return () => clearInterval(timer);
}
