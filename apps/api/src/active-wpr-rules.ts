import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database } from './db.ts';
import { wprRuleActivations, wprRules, wprRuleVersions, wprValidations } from './schema.ts';
import { minimumValidationCases } from '../../../src/domain/rule-validation.ts';

export type RuleConnection = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

export function lockRuleEvidence(db: RuleConnection) {
  return db.execute(sql`select pg_advisory_xact_lock(hashtextextended('wpr-rule-evidence', 0))`);
}

export function teachingContamination(checksum: ReturnType<typeof sql>, page: ReturnType<typeof sql>) {
  return sql<boolean>`exists (
    select 1 from wpr_rule_versions teaching
    where teaching.source ->> 'checksum' = ${checksum}
      and teaching.source ->> 'page' = (${page})::text
  )`;
}

export const eligibleValidation = (model: string) => and(
  eq(wprValidations.model, model),
  eq(wprValidations.status, 'passed'),
  sql`jsonb_array_length(${wprValidations.caseIds}) >= ${minimumValidationCases}`,
  sql`jsonb_array_length(${wprValidations.outcomes}) = jsonb_array_length(${wprValidations.caseIds})`,
  sql`not exists (
    select 1 from jsonb_array_elements(${wprValidations.outcomes}) outcome
    where outcome ->> 'passed' is distinct from 'true'
  )`,
  sql`not exists (
    select 1 from wpr_validations later
    where later.version_id = ${wprValidations.versionId} and later.sequence > ${wprValidations.sequence}
  )`,
  sql`not exists (
    select 1 from jsonb_array_elements_text(${wprValidations.caseIds}) selected(id)
    join wpr_validation_cases held_out on held_out.id::text = selected.id
    where ${teachingContamination(sql`held_out.checksum`, sql`held_out.page`)}
  )`,
);

export function activeFixtureRules(db: RuleConnection, model: string) {
  return db.select({
    id: wprRuleVersions.id, validationId: wprValidations.id, title: wprRules.title, version: wprRuleVersions.version,
    instruction: wprRuleVersions.instruction,
  }).from(wprRuleActivations).innerJoin(wprValidations, eq(wprRuleActivations.validationId, wprValidations.id))
    .innerJoin(wprRuleVersions, eq(wprRuleVersions.id, wprValidations.versionId))
    .innerJoin(wprRules, and(eq(wprRules.id, wprRuleVersions.ruleId), eq(wprRuleActivations.ruleId, wprRules.id)))
    .where(and(eq(wprRules.discipline, 'Plumbing'), eligibleValidation(model)))
    .orderBy(asc(wprRules.id));
}
