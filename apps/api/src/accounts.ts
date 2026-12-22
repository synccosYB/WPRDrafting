import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from './db.ts';
import type { SendLink } from './mailer.ts';
import { digest, equalSecret, hashPassword, signValue, verifyPassword } from './password.ts';
import { passwordLinks, sessions, users, userPermissions } from './schema.ts';

export const uuid = z.uuid().transform((value) => value.toLowerCase());
export const email = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
export const name = z.string().trim().min(1).max(120);
export const requestSchema = z.object({ requestId: uuid });
const password = z.string().min(12).max(128);
const sessionCookie = 'wpr_session';
const sessionMillis = 12 * 60 * 60 * 1000;

export const publicUserFields = { id: users.id, name: users.name, email: users.email, role: users.role, active: users.active };
export type AccountOptions = {
  db: Database;
  secret: string;
  setupToken?: string;
  sendLink?: SendLink;
  secureCookies: boolean;
};

export class RequestError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function readInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new RequestError(400, `${issue?.path.join('.') || 'Request'}: ${issue?.message ?? 'Invalid value'}`);
  }
  return result.data;
}

export function writeInput<T>(schema: z.ZodType<T>, request: FastifyRequest): T {
  if (request.headers['x-wpr-request'] !== '1') throw new RequestError(400, 'Missing WPR request header.');
  return readInput(schema, request.body);
}

function sessionToken(request: FastifyRequest) {
  return request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1);
}

function cookie(token: string, secure: boolean, maxAge: number) {
  return `${sessionCookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export async function requireUser(db: Database, request: FastifyRequest, admin = false) {
  const token = sessionToken(request);
  if (!token) throw new RequestError(401, 'Sign in to continue.');
  const [account] = await db.select({
    ...publicUserFields,
    isSuperAdmin: users.isSuperAdmin,
    canReviewDrawings: sql<boolean>`coalesce(${userPermissions.canReviewDrawings}, false)`,
  }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .leftJoin(userPermissions, eq(users.id, userPermissions.userId))
    .where(and(eq(sessions.tokenHash, digest(token)), gt(sessions.expiresAt, new Date()), eq(users.active, true)));
  if (!account) throw new RequestError(401, 'Your session expired. Sign in to continue.');
  if (admin && account.role !== 'admin') throw new RequestError(403, 'Only administrators can do this.');
  return account;
}

export async function requireSuperAdmin(db:Database,request:FastifyRequest) {
  const actor=await requireUser(db,request,true);
  if(!actor.isSuperAdmin)throw new RequestError(403,'Only the SyncCOS Super Admin can access this information.');
  return actor;
}

export async function createPasswordLink(
  db: Database, secret: string, kind: 'reset' | 'invite', userId: string, requestId: string, recipient: string,
) {
  const token = signValue(secret, kind, userId, requestId);
  const expiry = kind === 'invite' ? 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
  return db.transaction(async tx => {
  const [account] = await tx.select({ passwordHash: users.passwordHash }).from(users)
    .where(and(eq(users.id, userId), eq(users.active, true), eq(users.email, recipient))).for('update');
  if (!account) throw new RequestError(409, 'The account is no longer active.');
  if ((account.passwordHash==='!') !== (kind==='invite')) throw new RequestError(409,'Check the account activation status.');
  await tx.insert(passwordLinks).values({
    userId, tokenHash: digest(token), credentialVersion: digest(account.passwordHash), expiresAt: new Date(Date.now() + expiry),
  }).onConflictDoNothing({ target: passwordLinks.tokenHash });
  return token;
  });
}

// Supersede only older links after successful submission. Retrying the same
// request cannot revoke a newer link, and mail failure leaves earlier links intact.
export async function supersedeLinks(db: Database,userId:string,token:string){
  await db.execute(sql`update password_links as prior set expires_at=now()
    from password_links as sent
    where sent.user_id=${userId} and sent.token_hash=${digest(token)}
      and prior.user_id=sent.user_id and prior.credential_version=sent.credential_version
      and prior.created_at<sent.created_at and prior.used_by_request is null and prior.expires_at>now()`);
}

export function registerAccounts(app: FastifyInstance, options: AccountOptions) {
  const { db, secret, setupToken, sendLink, secureCookies } = options;
  const protectedRoute = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.get('/api/auth/setup', async () => ({
    available: Boolean(setupToken && !(await db.select({ id: users.id }).from(users).limit(1)).length),
  }));

  app.post('/api/auth/setup', protectedRoute, async (request, reply) => {
    const input = writeInput(requestSchema.extend({ email, name, password, token: z.string().max(256) }), request);
    if (!setupToken || !equalSecret(input.token, setupToken)) throw new RequestError(403, 'The setup token is invalid.');
    const passwordHash = await hashPassword(input.password);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(818224445)`);
      const [existing] = await tx.select({ id: users.id, email: users.email }).from(users).limit(1);
      if (existing?.id === input.requestId && existing.email === input.email) return;
      if (existing) throw new RequestError(409, 'An administrator has already set up WPR Drafting.');
      await tx.insert(users).values({ id: input.requestId, email: input.email, name: input.name, passwordHash, role: 'admin' });
    });
    return reply.code(201).send({ created: true });
  });

  app.get('/api/auth/session', (request) => requireUser(db, request));

  app.post('/api/auth/sign-in', protectedRoute, async (request, reply) => {
    const input = writeInput(requestSchema.extend({ email, password: z.string().min(1).max(128) }), request);
    const [account] = await db.select().from(users)
      .where(and(sql`lower(${users.email}) = ${input.email}`, eq(users.active, true)));
    const valid = await verifyPassword(input.password, account?.passwordHash);
    if (!account || !valid) throw new RequestError(401, 'Email or password is incorrect.');
    const token = signValue(secret, 'session', account.id, input.requestId, account.passwordHash);
    const expiresAt = await db.transaction(async (tx) => {
      const [fresh] = await tx.select({ id: users.id }).from(users).where(and(
        eq(users.id, account.id), eq(users.active, true), eq(users.passwordHash, account.passwordHash),
      )).for('update');
      if (!fresh) throw new RequestError(401, 'Email or password is incorrect.');
      const tokenHash = digest(token);
      await tx.insert(sessions).values({
        userId: account.id, tokenHash, expiresAt: new Date(Date.now() + sessionMillis),
      }).onConflictDoNothing({ target: sessions.tokenHash });
      const [session] = await tx.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.tokenHash, tokenHash));
      return session!.expiresAt;
    });
    const remaining = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
    if (remaining <= 0) throw new RequestError(409, 'Start a new sign-in attempt.');
    return reply.header('Set-Cookie', cookie(token, secureCookies, remaining)).send({ signedIn: true });
  });

  app.post('/api/auth/sign-out', async (request, reply) => {
    writeInput(requestSchema, request);
    const token = sessionToken(request);
    if (token) {
      // Keep the receipt until expiry so repeating the old sign-in request cannot restore a signed-out token.
      await db.update(sessions).set({ expiresAt: new Date() }).where(eq(sessions.tokenHash, digest(token)));
    }
    return reply.header('Set-Cookie', cookie('', secureCookies, 0)).send({ signedIn: false });
  });

  app.post('/api/auth/forgot', protectedRoute, async (request) => {
    const input = writeInput(requestSchema.extend({ email }), request);
    const responseWindow = delay(3500);
    const signal = AbortSignal.timeout(3000);
    try {
      const [account] = await db.select({ id: users.id }).from(users)
        .where(and(sql`lower(${users.email}) = ${input.email}`, eq(users.active, true),sql`${users.passwordHash} <> '!'`));
      if (account && sendLink) {
        const token = await createPasswordLink(db, secret, 'reset', account.id, input.requestId, input.email);
        await sendLink({ userId: account.id, to: input.email, kind: 'reset', token, requestId: input.requestId, signal });
        await supersedeLinks(db,account.id,token);
      }
    } catch {
      request.log.error('Password reset email could not be delivered');
    }
    // Give known and unknown addresses the same response and minimum response time.
    await responseWindow;
    return { accepted: true };
  });

  app.post('/api/auth/reset', protectedRoute, async (request) => {
    const input = writeInput(requestSchema.extend({ token: z.string().min(1).max(256), password }), request);
    const passwordHash = await hashPassword(input.password);
    await db.transaction(async (tx) => {
      const [owner]=await tx.select({userId:passwordLinks.userId}).from(passwordLinks).where(eq(passwordLinks.tokenHash,digest(input.token)));
      if(!owner)throw new RequestError(400,'This link has expired or was already used.');
      // Match the lock order used by account deactivation.
      await tx.select({id:users.id}).from(users).where(eq(users.id,owner.userId)).for('update');
      const [link] = await tx.select().from(passwordLinks)
        .where(and(eq(passwordLinks.tokenHash, digest(input.token)), gt(passwordLinks.expiresAt, new Date())))
        .for('update');
      if (link?.usedByRequest === input.requestId) return;
      if (!link || link.usedByRequest) throw new RequestError(400, 'This link has expired or was already used.');
      const [account] = await tx.select({ passwordHash: users.passwordHash }).from(users)
        .where(and(eq(users.id, link.userId), eq(users.active, true))).for('update');
      if (!account || digest(account.passwordHash) !== link.credentialVersion) {
        throw new RequestError(400, 'This link is no longer available. Request a new one.');
      }
      await tx.update(users).set({ passwordHash }).where(eq(users.id, link.userId));
      await tx.update(passwordLinks).set({ usedByRequest: input.requestId })
        .where(and(eq(passwordLinks.id, link.id), isNull(passwordLinks.usedByRequest)));
      await tx.update(sessions).set({ expiresAt: new Date() }).where(eq(sessions.userId, link.userId));
    });
    return { updated: true };
  });
}
