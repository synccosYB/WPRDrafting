import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Revision } from '../../../src/domain/revisions.ts';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable('users', {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull(),
  name: text().notNull(),
  role: text({ enum: ['drafter', 'admin'] }).notNull(),
  passwordHash: text('password_hash').notNull(),
  active: boolean().notNull().default(true),
  createdAt: createdAt(),
}, (table) => [
  uniqueIndex('users_active_email_unique').on(sql`lower(${table.email})`).where(sql`${table.active}`),
  check('users_role_valid', sql`${table.role} in ('drafter', 'admin')`),
]);

export const projects = pgTable('projects', {
  id: uuid().primaryKey().defaultRandom(),
  code: text().notNull().unique(),
  name: text().notNull(),
  address: text(),
  createdAt: createdAt(),
});

export const floors = pgTable('floors', {
  id: uuid().primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  name: text().notNull(),
  mappingVersion: integer('mapping_version').notNull().default(0),
  sourcePageId: uuid('source_page_id').unique(),
  sourceVersion: integer('source_version'),
  sourceChecksum: text('source_checksum'),
  createdAt: createdAt(),
}, (table) => [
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
  underlay: jsonb().notNull().$type<Revision['underlay']>(),
  transform: jsonb().$type<NonNullable<Revision['transform']>>(),
  sourceChecksum: text('source_checksum'),
  mappingVersion: integer('mapping_version').notNull(),
  savedBy: uuid('saved_by').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (table) => [
  unique('floor_revisions_floor_number_unique').on(table.floorId, table.number),
  check('floor_revision_number_valid', sql`${table.number} > 0 and ${table.mappingVersion} >= 0`),
]);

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
