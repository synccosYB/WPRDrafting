import type { CoordinationProposal } from '../../../src/domain/coordination-proposals.ts';
import type { CoordinationDraft } from '../../../src/domain/coordination.ts';
import type { RiserDraft, RiserHistory } from '../../../src/domain/risers.ts';
import type { GridEvidence } from '../../../src/domain/grid-alignment.ts';
import type { CadSheet } from './plan-dwg.ts';
import type { DrawingPackage } from '../../../src/domain/drawing.ts';
import type { AcceptanceCheck } from '../../../src/domain/plan-acceptance.ts';
import type { Detection, DraftingPin, FixtureReview, FixtureReviewDraft } from '../../../src/domain/ai-drafting.ts';
import type { Calibration } from "../../../src/domain/calibration.ts";
import type { CalibrationCheck, FloorCalibrationInput, FloorDecisions, FloorSuggestions } from "../../../src/domain/floor-setup.ts";
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Revision } from '../../../src/domain/revisions.ts';
import type { ReadFromPlan, SheetPurpose } from "../../../src/domain/plan-sheets.ts";
import type { AiBatch } from './ai-batches.ts';
import type { RuleDiscipline, TeachingSheet, ValidationOutcome } from '../../../src/domain/wpr-rules.ts';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull(),
  name: text().notNull(),
  role: text({ enum: ['drafter', 'admin'] }).notNull(),
  passwordHash: text('password_hash').notNull(),
  isSuperAdmin: boolean('is_super_admin').notNull().default(false),
  active: boolean().notNull().default(true),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex('users_active_email_unique').on(sql`lower(${table.email})`).where(sql`${table.active}`),
  uniqueIndex('users_single_super_admin').on(table.isSuperAdmin).where(sql`${table.isSuperAdmin}`),
  check('users_super_admin_active',sql`not ${table.isSuperAdmin} or (${table.active} and ${table.role}='admin')`),
  check('users_role_valid', sql`${table.role} in ('drafter', 'admin')`),
]);

export const projects = pgTable('projects', {
  id: uuid().primaryKey().defaultRandom(),
  code: text().notNull().unique(),
  name: text().notNull(),
  address: text(),
  createdAt: createdAt(),
});

export const projectHeatingSettings = pgTable('project_heating_settings', {
  projectId: uuid('project_id').notNull().references(() => projects.id),
  version: integer().notNull(),
  mode: text().notNull().$type<'central' | 'individual'>(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  createdAt: createdAt(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.version] }),
  unique().on(table.actorId, table.requestId),
  check('project_heating_version_positive', sql`${table.version} > 0`),
  check('project_heating_mode_valid', sql`${table.mode} in ('central', 'individual')`),
]);

export const projectRiserDrafts = pgTable('project_riser_drafts', {
  id: uuid().notNull().defaultRandom().unique(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  version: integer().notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  draft: jsonb().notNull().$type<RiserDraft>(),
  history: jsonb().$type<RiserHistory>(),
  createdAt: createdAt(),
}, (table) => [primaryKey({columns:[table.projectId,table.version]}), unique().on(table.actorId,table.requestId), check('project_riser_version_positive',sql`${table.version} > 0`)]);

export const floors = pgTable('floors', {
  fixtureBoundary: jsonb('fixture_boundary').$type<import('../../../src/domain/ai-drafting.ts').FixtureBoundary>(),
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  name: text().notNull(),
  mappingVersion: integer('mapping_version').notNull().default(0),
  sourcePageId: uuid('source_page_id'),
  sourceVersion: integer('source_version'),
  sourceChecksum: text('source_checksum'),
  createdAt: createdAt(),
}, (table) => [
  index('floors_source_page_idx').on(table.sourcePageId),
  check('floor_mapping_version_valid', sql`${table.mappingVersion} >= 0`),
  check('floor_source_complete', sql`
    (${table.sourcePageId} is null and ${table.sourceVersion} is null and ${table.sourceChecksum} is null)
    or (${table.sourcePageId} is not null and ${table.sourceVersion} is not null
        and ${table.sourceVersion} > 0 and ${table.sourceChecksum} is not null)`),
]);

export const floorRevisions = pgTable('floor_revisions', {
  id: uuid().primaryKey().defaultRandom(),
  floorId: uuid('floor_id').notNull().references(() => floors.id),
  number: integer().notNull(),
  objects: jsonb().notNull().$type<Revision['objects']>(),
  riserDraftId: uuid('riser_draft_id').references(() => projectRiserDrafts.id),
  underlay: jsonb().notNull().$type<Revision['underlay']>(),
  transform: jsonb().$type<NonNullable<Revision['transform']>>(),
  sourceChecksum: text('source_checksum'),
  plotVersionId: uuid('plot_version_id').references(() => planPlotVersions.id),
  mappingVersion: integer('mapping_version').notNull(),
  savedBy: uuid('saved_by').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (table) => [
  unique('floor_revisions_floor_number_unique').on(table.floorId, table.number),
  check('floor_revision_number_valid', sql`${table.number} > 0 and ${table.mappingVersion} >= 0`),
]);

export const drawingPackages = pgTable('drawing_packages', {
  floorId: uuid('floor_id').notNull().references(() => floors.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  version: uuid().notNull(),
  drawing: jsonb().notNull().$type<DrawingPackage>(),
}, (table) => [primaryKey({ columns: [table.floorId, table.actorId] })]);

export const requestReceipts = pgTable('request_receipts', {
  id: uuid().primaryKey().defaultRandom(),
  requestId: uuid('request_id').notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  payloadHash: text('payload_hash').notNull(),
  result: jsonb().notNull().$type<{ revisionId: string; number: number }>(),
  createdAt: createdAt(),
}, (table) => [unique('request_receipts_actor_request_unique').on(table.actorId, table.requestId)]);

export const sessions = pgTable('sessions', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const passwordLinks = pgTable('password_links', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  credentialVersion: text('credential_version').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedByRequest: uuid('used_by_request'),
  createdAt: createdAt(),
});

export const projectMembers = pgTable('project_members', {
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (table) => [unique().on(table.projectId, table.userId)]);

export const userPermissions = pgTable('user_permissions', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().unique().references(() => users.id),
  canReviewDrawings: boolean('can_review_drawings').notNull().default(false),
  version: integer().notNull().default(0),
  createdAt: createdAt(),
});

export const permissionChanges = pgTable('permission_changes', {
  id: uuid().primaryKey().defaultRandom(),
  targetId: uuid('target_id').notNull().references(() => users.id),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  oldValue: jsonb('old_value').notNull(),
  newValue: jsonb('new_value').notNull(),
  createdAt: createdAt(),
});

export const projectChangeReceipts = pgTable('project_change_receipts', {
  id: uuid().primaryKey().defaultRandom(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  createdAt: createdAt(),
}, (table) => [unique().on(table.actorId, table.requestId)]);

export const planFiles = pgTable('plan_files', {
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  name: text().notNull(),
  contentType: text('content_type').notNull().default('application/pdf'),
  size: integer().notNull(),
  sha256: text().notNull(),
  storageKey: text('storage_key').notNull().unique(),
  dwgSha256: text('dwg_sha256'),
  cadSheets: jsonb('cad_sheets').$type<CadSheet[]>(),
  uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (table) => [unique().on(table.projectId, table.sha256), unique().on(table.projectId, table.dwgSha256)]);

export const planPlotVersions = pgTable('plan_plot_versions', {
  id: uuid().primaryKey().defaultRandom(),
  fileId: uuid('file_id').notNull().references(() => planFiles.id),
  rendererVersion: text('renderer_version').notNull(),
  sha256: text().notNull(),
  storageKey: text('storage_key').notNull(),
  generatedBy: uuid('generated_by').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (table) => [unique().on(table.fileId, table.rendererVersion)]);

export const planSets = pgTable('plan_sets', {
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  fileId: uuid('file_id').notNull().unique().references(() => planFiles.id),
  pageCount: integer('page_count').notNull(),
  indexVersion: integer('index_version').notNull().default(1),
  createdAt: createdAt(),
});

export const planSheets = pgTable('plan_sheets', {
  id: uuid().primaryKey().defaultRandom(),
  planSetId: uuid('plan_set_id').notNull().references(() => planSets.id),
  page: integer().notNull(),
  widthPoints: doublePrecision('width_points').notNull(),
  heightPoints: doublePrecision('height_points').notNull(),
  sheetNumber: text('sheet_number'),
  title: text(),
  purpose: text().notNull().default('unknown').$type<SheetPurpose>(),
  excludedFromDrafting: boolean('excluded_from_drafting').notNull().default(false),
  floorRange: text('floor_range'),
  readFromPlan: jsonb('read_from_plan').notNull().$type<ReadFromPlan>(),
  setupEvidence: jsonb('setup_evidence').$type<FloorSuggestions>(),
  reviewedBy: uuid('reviewed_by').references(() => users.id),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewVersion: integer('review_version').notNull().default(0),
  createdAt: createdAt(),
}, (table) => [unique().on(table.planSetId, table.page)]);

export const planUploads = pgTable('plan_uploads', {
  id: uuid().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  name: text().notNull(),
  total: integer().notNull(),
  received: integer().notNull().default(0),
  planSetId: uuid('plan_set_id').references(() => planSets.id),
  createdAt: createdAt(),
});

export const sheetReviewReceipts = pgTable('sheet_review_receipts', {
  id: uuid().primaryKey().defaultRandom(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  result: jsonb().notNull().$type<{ sheetId: string; reviewVersion: number; floorId: string | null }>(),
  createdAt: createdAt(),
}, (table) => [unique().on(table.actorId, table.requestId)]);

export const planUploadChunks = pgTable('plan_upload_chunks', {
  uploadId: uuid('upload_id').notNull().references(() => planUploads.id),
  offset: integer('byte_offset').notNull(),
  sha256: text().notNull(),
}, (table) => [primaryKey({ columns: [table.uploadId, table.offset] })]);

export const floorDetailConfirmations = pgTable('floor_detail_confirmations', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  floorId: uuid('floor_id').notNull().references(() => floors.id),
  mappingVersion: integer('mapping_version').notNull(),
  sourcePageId: uuid('source_page_id').notNull().references(() => planSheets.id),
  decisions: jsonb().notNull().$type<FloorDecisions>(),
  evidence: jsonb().notNull().$type<FloorSuggestions>(),
  confirmedBy: uuid('confirmed_by').notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const floorCalibrations = pgTable('floor_calibrations', {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  floorId: uuid('floor_id').notNull().references(() => floors.id),
  mappingVersion: integer('mapping_version').notNull(),
  sourcePageId: uuid('source_page_id').notNull().references(() => planSheets.id),
  transform: jsonb().notNull().$type<Calibration>(),
  inputs: jsonb().notNull().$type<FloorCalibrationInput>(),
  verification: jsonb().notNull().$type<CalibrationCheck>(),
  gridEvidence: jsonb('grid_evidence').$type<GridEvidence>(),
  confirmedBy: uuid('confirmed_by').notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const projectGrids = pgTable('project_grids', {
  projectId: uuid('project_id').primaryKey().references(() => projects.id),
  referenceFloorId: uuid('reference_floor_id').notNull().references(() => floors.id),
  referenceCalibrationId: integer('reference_calibration_id').notNull().references(() => floorCalibrations.id),
  createdAt: createdAt(),
});

export const floorSetupReceipts = pgTable('floor_setup_receipts', {
  id: uuid().primaryKey().defaultRandom(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  result: jsonb().notNull().$type<{ floorId: string; mappingVersion: number }>(),
  createdAt: createdAt(),
}, (table) => [unique().on(table.actorId, table.requestId)]);

export const planAcceptance = pgTable('plan_acceptance', {
  floorRevisionId: uuid('floor_revision_id').primaryKey().references(() => floorRevisions.id),
  version: uuid().notNull(),
  checks: jsonb().notNull().$type<AcceptanceCheck[]>(),
  recordedBy: uuid('recorded_by').notNull().references(() => users.id),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
});

export const reviewSubmissions = pgTable('review_submissions', {
  id: uuid().primaryKey(),
  floorRevisionId: uuid('floor_revision_id').notNull().unique().references(() => floorRevisions.id),
  submittedBy: uuid('submitted_by').notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const reviewDecisions = pgTable('review_decisions', {
  id: uuid().primaryKey(),
  submissionId: uuid('submission_id').notNull().unique().references(() => reviewSubmissions.id),
  reviewerId: uuid('reviewer_id').notNull().references(() => users.id),
  decision: text({ enum: ['approved', 'rejected'] }).notNull(),
  reason: text(),
  createdAt: createdAt(),
});

export const aiJobs = pgTable('ai_jobs', {
  id: uuid().primaryKey(),
  floorId: uuid('floor_id').notNull().references(() => floors.id),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  prompt: text().notNull(),
  pin: jsonb().$type<DraftingPin>().notNull(),
  status: text({ enum: ['queued', 'running', 'batch_queued', 'batch_running', 'succeeded', 'failed'] }).notNull().default('queued'),
  attempts: integer().notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  fencingToken: uuid('fencing_token'),
  result: jsonb().$type<Detection>(),
  reviewDraft: jsonb('review_draft').$type<FixtureReviewDraft>(),
  batches: jsonb().$type<AiBatch[]>().notNull().default([]),
  error: text(),
  chargeNanoUsd: bigint('charge_nano_usd', { mode: 'number' }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const aiDecisions = pgTable('ai_decisions', {
  jobId: uuid('job_id').primaryKey().references(() => aiJobs.id),
  decision: text({ enum: ['applied', 'discarded'] }).notNull(),
  review: jsonb().$type<FixtureReview>(),
  revisionId: uuid('revision_id').references(() => floorRevisions.id),
  createdAt: createdAt(),
});

export const aiUsage = pgTable('ai_usage', {
  jobId: uuid('job_id').primaryKey().references(() => aiJobs.id),
  providerRequestId: text('provider_request_id').notNull(),
  inputTokens: integer('input_tokens').notNull(),
  outputTokens: integer('output_tokens').notNull(),
  complete: boolean().notNull().default(true),
  providerCostNanoUsd: bigint('provider_cost_nano_usd', { mode: 'number' }),
  createdAt: createdAt(),
});

export const wprRules = pgTable('wpr_rules', {
  id: uuid().primaryKey(),
  title: text().notNull(),
  discipline: text().$type<RuleDiscipline>().notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const wprRuleVersions = pgTable('wpr_rule_versions', {
  id: uuid().primaryKey(),
  ruleId: uuid('rule_id').notNull().references(() => wprRules.id),
  version: integer().notNull(),
  instruction: text().notNull(),
  sheetId: uuid('sheet_id').notNull().references(() => planSheets.id),
  source: jsonb().$type<TeachingSheet>().notNull(),
  authoredBy: uuid('authored_by').notNull().references(() => users.id),
  requestHash: text('request_hash').notNull(),
  createdAt: createdAt(),
}, (table) => [unique().on(table.ruleId, table.version)]);

export const wprValidationCases = pgTable('wpr_validation_cases', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  prompt: text().notNull(),
  baselineId: uuid('baseline_id').notNull().references(() => floorRevisions.id),
  referenceId: uuid('reference_id').notNull().references(() => floorRevisions.id),
  sheetId: uuid('sheet_id').notNull().references(() => planSheets.id),
  checksum: text().notNull(),
  page: integer().notNull(),
  authoredBy: uuid('authored_by').notNull().references(() => users.id),
  requestHash: text('request_hash').notNull(),
  createdAt: createdAt(),
});

export const wprValidations = pgTable('wpr_validations', {
  id: uuid().primaryKey(),
  sequence: bigint({ mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
  versionId: uuid('version_id').notNull().references(() => wprRuleVersions.id),
  model: text().notNull(),
  caseIds: jsonb('case_ids').$type<string[]>().notNull(),
  outcomes: jsonb().$type<ValidationOutcome[]>().notNull().default([]),
  status: text({ enum: ['queued', 'running', 'passed', 'failed'] }).notNull().default('queued'),
  attempts: integer().notNull().default(0),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  fencingToken: uuid('fencing_token'),
  requestedBy: uuid('requested_by').notNull().references(() => users.id),
  requestHash: text('request_hash').notNull(),
  createdAt: createdAt(),
});

export const wprRuleActivations = pgTable('wpr_rule_activations', {
  ruleId: uuid('rule_id').primaryKey().references(() => wprRules.id),
  validationId: uuid('validation_id').notNull().references(() => wprValidations.id),
  activatedBy: uuid('activated_by').notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const wprRuleActivationReceipts = pgTable('wpr_rule_activation_receipts', {
  id: uuid().primaryKey(),
  ruleId: uuid('rule_id').notNull().references(() => wprRules.id),
  validationId: uuid('validation_id').notNull().references(() => wprValidations.id),
  activatedBy: uuid('activated_by').notNull().references(() => users.id),
  createdAt: createdAt(),
});

export const projectCoordinationRevisions = pgTable('project_coordination_revisions', {
  projectId: uuid('project_id').notNull().references(() => projects.id),
  version: integer().notNull(),
  sourceSnapshotKey: text('source_snapshot_key').notNull(),
  draft: jsonb().notNull().$type<CoordinationDraft>(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  requestId: uuid('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  createdAt: createdAt(),
}, (table) => [
  primaryKey({columns:[table.projectId,table.version]}),
  unique().on(table.actorId,table.requestId),
  check('project_coordination_version_positive',sql`${table.version} > 0`)
]);

export const projectCoordinationProposalDecisions=pgTable('project_coordination_proposal_decisions',{
  projectId:uuid('project_id').notNull().references(()=>projects.id),
  proposalId:text('proposal_id').notNull(),
  sourcePin:text('source_pin').notNull(),
  baseVersion:integer('base_version').notNull(),
  proposal:jsonb().notNull().$type<CoordinationProposal>(),
  decision:text().notNull().$type<'apply'|'dismiss'>(),
  reason:text().notNull(),
  appliedVersion:integer('applied_version'),
  actorId:uuid('actor_id').notNull().references(()=>users.id),
  requestId:uuid('request_id').notNull(),
  payloadHash:text('payload_hash').notNull(),
  createdAt:createdAt(),
},(table)=>[
  primaryKey({columns:[table.projectId,table.proposalId]}),
  unique().on(table.actorId,table.requestId),
  index('coordination_proposal_history_idx').on(table.projectId,table.createdAt),
  check('coordination_proposal_decision_valid',sql`${table.baseVersion} >= 0 and ((${table.decision} = 'dismiss' and ${table.appliedVersion} is null) or (${table.decision} = 'apply' and ${table.appliedVersion} = ${table.baseVersion}+1))`)
]);

export const coordinationAiRuns=pgTable('coordination_ai_runs',{
  id:uuid().primaryKey().defaultRandom(),
  projectId:uuid('project_id').notNull().references(()=>projects.id),
  actorId:uuid('actor_id').notNull().references(()=>users.id),
  requestId:uuid('request_id').notNull(),
  fingerprint:text().notNull(),
  sourcePin:text('source_pin').notNull(),
  baseVersion:integer('base_version').notNull(),
  candidatePin:text('candidate_pin').notNull(),
  model:text().notNull(),
  prompt:text().notNull(),
  createdAt:createdAt(),
},t=>[unique().on(t.actorId,t.requestId),unique().on(t.projectId,t.fingerprint),
  index('coordination_ai_project_date_idx').on(t.projectId,t.createdAt)]);

export const coordinationAiResults=pgTable('coordination_ai_results',{
  runId:uuid('run_id').primaryKey().references(()=>coordinationAiRuns.id),
  status:text({enum:['succeeded','failed']}).notNull(),
  advice:jsonb().$type<import('./coordination-advisor.ts').CoordinationAdvice | import('./coordination-advisor.ts').SymbolAdvice>(),
  providerRequestId:text('provider_request_id'),
  inputTokens:integer('input_tokens'),
  outputTokens:integer('output_tokens'),
  providerCostNanoUsd:bigint('provider_cost_nano_usd',{mode:'number'}),
  chargeNanoUsd:bigint('charge_nano_usd',{mode:'number'}),
  createdAt:createdAt(),
},t=>[check('coordination_ai_result_valid',sql`(${t.status}='succeeded' and ${t.advice} is not null) or (${t.status}='failed' and ${t.advice} is null)`)]);

export const plumbingStudies = pgTable('plumbing_studies', {
  projectId: uuid('project_id').primaryKey().references(()=>projects.id,{onDelete:'cascade'}),
  study: jsonb().$type<import('../../../src/domain/plumbing-study.ts').PlumbingStudy>().notNull(),
});

export const clarifications=pgTable('drawing_clarifications',{
  projectId:uuid('project_id').notNull().references(()=>projects.id,{onDelete:'cascade'}),
  sheetId:uuid('sheet_id').notNull().references(()=>planSheets.id,{onDelete:'cascade'}),
  source:text().notNull(),version:integer().notNull(),question:text().notNull(),
  decision:jsonb().$type<import('../../../src/domain/trade-routing.ts').Decision>(),
  actorId:uuid('actor_id').notNull().references(()=>users.id),
  requestId:uuid('request_id').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.projectId,t.sheetId,t.source,t.version]}),unique().on(t.actorId,t.requestId)]);

export const roomEngineering=pgTable('room_engineering',{
  projectId:uuid('project_id').notNull().references(()=>projects.id,{onDelete:'cascade'}),
  sheetId:uuid('sheet_id').notNull().references(()=>planSheets.id,{onDelete:'cascade'}),
  source:text().notNull(),viewport:text().notNull(),handle:text().notNull(),version:integer().notNull(),
  basis:jsonb().$type<import('../../../src/domain/engineering.ts').Basis>().notNull(),
  actorId:uuid('actor_id').notNull().references(()=>users.id),
  requestId:uuid('request_id').notNull(),createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.projectId,t.sheetId,t.source,t.viewport,t.handle,t.version]}),unique().on(t.actorId,t.requestId)]);

export const draftRuns=pgTable('draft_runs',{
  sheetId:uuid('sheet_id').notNull().references(()=>planSheets.id,{onDelete:'cascade'}),
  viewport:text().notNull(),
  fingerprint:text().notNull(),
  stages:jsonb().notNull().$type<import('../../../src/domain/trade-drawing.ts').DraftStage[]>(),
},t=>[primaryKey({columns:[t.sheetId,t.viewport]})]);

export const symbolReviews=pgTable('symbol_reviews',{
  sheetId:uuid('sheet_id').notNull().references(()=>planSheets.id,{onDelete:'cascade'}),
  source:text().notNull(),viewport:text().notNull(),handle:text().notNull(),
  version:integer().notNull(),code:text().notNull(),
  actorId:uuid('actor_id').notNull().references(()=>users.id),createdAt:createdAt()
},t=>[primaryKey({columns:[t.sheetId,t.source,t.viewport,t.handle,t.version]})]);

/** One floor's generated sheets, frozen when they were sent for review. */
export const generatedSubmissions=pgTable('generated_submissions',{
  id:uuid().primaryKey(),
  projectId:uuid('project_id').notNull().references(()=>projects.id,{onDelete:'cascade'}),
  sheetId:uuid('sheet_id').notNull().references(()=>planSheets.id,{onDelete:'cascade'}),
  viewport:text().notNull(),
  fingerprint:text().notNull(),
  title:text().notNull(),
  snapshot:jsonb().notNull().$type<import('../../../src/domain/generated-review.ts').GeneratedSnapshot>(),
  submittedBy:uuid('submitted_by').notNull().references(()=>users.id),
  createdAt:createdAt(),
  /** Returned drawings can be sent again unchanged, with an answer to the reviewer. */
  attempt:integer().notNull().default(1),
},t=>[unique('generated_submissions_attempt_key').on(t.sheetId,t.viewport,t.fingerprint,t.attempt)]);

export const generatedDecisions=pgTable('generated_decisions',{
  id:uuid().primaryKey(),
  submissionId:uuid('submission_id').notNull().unique().references(()=>generatedSubmissions.id,{onDelete:'cascade'}),
  reviewerId:uuid('reviewer_id').notNull().references(()=>users.id),
  decision:text({enum:['approved','rejected']}).notNull(),
  reason:text(),
  createdAt:createdAt(),
});

/** Height ranges WPR sets for each service. Every save adds a version. */
export const serviceHeights=pgTable('service_heights',{
  version:integer().primaryKey(),
  requestId:uuid('request_id').notNull().unique(),
  heights:jsonb().notNull().$type<import('../../../src/domain/service-heights.ts').ServiceHeights>(),
  actorId:uuid('actor_id').notNull().references(()=>users.id),
  createdAt:createdAt(),
});
