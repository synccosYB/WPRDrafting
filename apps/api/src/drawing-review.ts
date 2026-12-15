import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RevisionReview, ReviewStatus } from '../../../src/domain/review.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { readAcceptance } from './plan-acceptance.ts';
import { floorRevisions, floors, projects, reviewDecisions, reviewSubmissions, userPermissions, users } from './schema.ts';
import { projectVisibility } from './workspace.ts';

type Actor = Awaited<ReturnType<typeof requireUser>>;
const rowLimit = 50;
const status = (submissionId: string | null, decision: 'approved' | 'rejected' | null): ReviewStatus =>
  decision ?? (submissionId ? 'submitted' : 'draft');

export function decisionStatus(revisionId = floorRevisions.id) {
  return sql<ReviewStatus>`coalesce((select coalesce(d.decision, 'submitted')
    from review_submissions s left join review_decisions d on d.submission_id = s.id
    where s.floor_revision_id = ${revisionId}), 'draft')`;
}

export async function getRevisionReview(db: Database, revision: Pick<typeof floorRevisions.$inferSelect, 'id' | 'savedBy' | 'transform' | 'sourceChecksum'>, actor: Actor): Promise<RevisionReview> {
  const [row] = await db.select({
    id: reviewSubmissions.id, submittedBy: reviewSubmissions.submittedBy,
    decision: reviewDecisions.decision, reason: reviewDecisions.reason,
  }).from(reviewSubmissions).leftJoin(reviewDecisions, eq(reviewDecisions.submissionId, reviewSubmissions.id))
    .where(eq(reviewSubmissions.floorRevisionId, revision.id));
  return {
    status: status(row?.id ?? null, row?.decision ?? null), submissionId: row?.id ?? null, reason: row?.reason ?? null,
    acceptance: await readAcceptance(db, revision, Boolean(row?.decision)),
    canDecide: Boolean(row && !row.decision && actor.canReviewDrawings && actor.id !== row.submittedBy && actor.id !== revision.savedBy),
  };
}

export async function submitRevision(db: Database, revisionId: string, actorId: string, requestId: string) {
  const [created] = await db.insert(reviewSubmissions).values({ id: requestId, floorRevisionId: revisionId, submittedBy: actorId })
    .onConflictDoNothing().returning({ id: reviewSubmissions.id });
  if (created) return created;
  const [existing] = await db.select().from(reviewSubmissions).where(eq(reviewSubmissions.floorRevisionId, revisionId));
  if (existing?.id === requestId && existing.submittedBy === actorId) return { id: existing.id };
  throw new RequestError(409, 'This revision already has a submission or this request was already used.');
}

const queuePage = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) });
const decisionInput = requestSchema.extend({ decision: z.enum(['approved', 'rejected']), reason: z.string().trim().max(2000).default('') });

function requireReviewer(actor: Actor) {
  if (!actor.canReviewDrawings) throw new RequestError(403, 'You do not have permission to review drawings.');
}

export function registerDrawingReview(app: FastifyInstance, db: Database) {
  app.get('/api/reviews', async (request) => {
    const actor = await requireUser(db, request);
    requireReviewer(actor);
    const { page } = readInput(queuePage, request.query);
    const rows = await db.select({
      id: reviewSubmissions.id, projectId: projects.id, projectName: projects.name, floorId: floors.id, floorName: floors.name,
      revision: floorRevisions.number, submittedBy: users.name, date: reviewSubmissions.createdAt,
    }).from(reviewSubmissions).innerJoin(floorRevisions, eq(floorRevisions.id, reviewSubmissions.floorRevisionId))
      .innerJoin(floors, eq(floors.id, floorRevisions.floorId)).innerJoin(projects, eq(projects.id, floors.projectId))
      .innerJoin(users, eq(users.id, reviewSubmissions.submittedBy))
      .leftJoin(reviewDecisions, eq(reviewDecisions.submissionId, reviewSubmissions.id))
      .where(and(projectVisibility(db, actor), isNull(reviewDecisions.id),
        ne(floorRevisions.savedBy, actor.id), ne(reviewSubmissions.submittedBy, actor.id)))
      .orderBy(asc(reviewSubmissions.createdAt), asc(reviewSubmissions.id)).offset((page - 1) * rowLimit).limit(rowLimit + 1);
    return { submissions: rows.slice(0, rowLimit), hasNext: rows.length > rowLimit };
  });

  app.post('/api/reviews/:submissionId/decision', async (request) => {
    const actor = await requireUser(db, request);
    requireReviewer(actor);
    const { submissionId } = readInput(z.object({ submissionId: uuid }), request.params);
    const { requestId, decision, reason } = writeInput(decisionInput, request);
    if (decision === 'rejected' && !reason) throw new RequestError(400, 'Enter a reason before returning a revision.');
    return db.transaction(async (tx) => {
      // Serialize against the existing Settings permission change and user deactivation.
      const [account] = await tx.select({ active: users.active, role: users.role }).from(users).where(eq(users.id, actor.id)).for('update');
      const [permission] = await tx.select().from(userPermissions).where(eq(userPermissions.userId, actor.id));
      if (!account?.active || !permission?.canReviewDrawings) throw new RequestError(403, 'You do not have permission to review drawings.');
      const [submission] = await tx.select({ revision: floorRevisions, submittedBy: reviewSubmissions.submittedBy })
        .from(reviewSubmissions).innerJoin(floorRevisions, eq(floorRevisions.id, reviewSubmissions.floorRevisionId))
        .innerJoin(floors, eq(floors.id, floorRevisions.floorId)).innerJoin(projects, eq(projects.id, floors.projectId))
        .where(and(eq(reviewSubmissions.id, submissionId), projectVisibility(db, { ...actor, role: account.role })))
        .for('update', { of: reviewSubmissions });
      if (!submission) throw new RequestError(404, 'Review submission was not found.');
      if (submission.revision.savedBy === actor.id || submission.submittedBy === actor.id) {
        throw new RequestError(403, 'A different reviewer must decide on this revision.');
      }
      const [previous] = await tx.select().from(reviewDecisions).where(eq(reviewDecisions.submissionId, submissionId));
      if (previous) {
        if (previous.id === requestId && previous.reviewerId === actor.id && previous.decision === decision &&
          previous.reason === (reason || null)) return { status: decision };
        throw new RequestError(409, 'This submission already has a decision.');
      }
      await tx.select({ id: floorRevisions.id }).from(floorRevisions)
        .where(eq(floorRevisions.id, submission.revision.id)).for('update');
      if (decision === 'approved') {
        const acceptance = await readAcceptance(tx, submission.revision);
        if (acceptance.blocker) throw new RequestError(409, acceptance.blocker);
      }
      const [created] = await tx.insert(reviewDecisions).values({ id: requestId, submissionId, reviewerId: actor.id, decision, reason: reason || null })
        .onConflictDoNothing().returning({ id: reviewDecisions.id });
      if (!created) throw new RequestError(409, 'This request was already used.');
      return { status: decision };
    });
  });
}
