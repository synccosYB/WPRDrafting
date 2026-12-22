import { and, asc, desc, eq, exists, ilike, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
import type { ReviewStatus } from '../../../src/domain/review.ts';
import { z } from 'zod';
import { supersedeLinks, createPasswordLink, email, name, publicUserFields, readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import type { AccountOptions } from './accounts.ts';
import { digest } from './password.ts';
import { registerRisers } from './risers.ts';
import { passwordLinks, planFiles, planSets, planSheets, floors, permissionChanges, projectChangeReceipts, projectHeatingSettings, projectMembers, projects, sessions, userPermissions, users } from './schema.ts';

const projectInput = requestSchema.extend({
  code: z.string().trim().min(1).max(40),
  name,
  address: z.string().trim().max(240).default(''),
  members: z.array(uuid).max(100).default([]),
});
const idParam = z.object({ id: uuid });
const search = z.object({ q: z.string().trim().max(120).default(''), page: z.coerce.number().int().min(1).max(10000).default(1) });

export function projectVisibility(db: Database, actor: Awaited<ReturnType<typeof requireUser>>) {
  if (actor.role === 'admin') return undefined;
  return exists(db.select({ id: projectMembers.id }).from(projectMembers)
    .where(and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, actor.id))));
}

export function registerWorkspace(app: FastifyInstance, options: AccountOptions) {
  const { db, secret, sendLink } = options;
  registerRisers(app, options);
  async function setMembers(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string, members: string[]) {
    if (members.length) {
      const [active] = await tx.select({ count: sql<number>`count(*)::int` }).from(users)
        .where(and(eq(users.active, true), or(...members.map((member) => eq(users.id, member)))));
      if (active?.count !== members.length) throw new RequestError(400, 'Select active project members.');
    }
    await tx.delete(projectMembers).where(eq(projectMembers.projectId, id));
    if (members.length) await tx.insert(projectMembers).values(members.map((userId) => ({ userId, projectId: id })));
  }


  const floorColumns = {
        id: floors.id, name: floors.name, linkedSheet: floors.sourcePageId,
        number: sql<number | null>`(select max(r.number) from floor_revisions r where r.floor_id = floors.id)`,
        reviewStatus: sql<ReviewStatus>`coalesce((select coalesce(d.decision,
          case when s.id is null then 'draft' else 'submitted' end)
          from floor_revisions r left join review_submissions s on s.floor_revision_id = r.id
          left join review_decisions d on d.submission_id = s.id
          where r.floor_id = floors.id order by r.number desc limit 1), 'draft')`,
        detailsConfirmed: sql<boolean>`exists(select 1 from floor_detail_confirmations d
          where d.floor_id = floors.id and d.mapping_version = floors.mapping_version)`,
        calibrated: sql<boolean>`exists(select 1 from floor_calibrations c
          where c.floor_id = floors.id and c.mapping_version = floors.mapping_version) or coalesce((select r.transform ->> 'status' = 'confirmed'
          from floor_revisions r where r.floor_id = floors.id and r.mapping_version = floors.mapping_version
          order by r.number desc limit 1), false)`,
      };
  app.get('/api/project-dashboard', async request=>{
    const actor=await requireUser(db,request);
    const rows=await db.select({
      id:projects.id,code:projects.code,name:projects.name,address:projects.address,
      floor:{...floorColumns,projectId:floors.projectId,
        lastSaved:sql<string|null>`(select max(r.created_at) from floor_revisions r where r.floor_id = floors.id)`},
    }).from(projects).leftJoin(floors,eq(floors.projectId,projects.id))
      .where(projectVisibility(db,actor)).orderBy(asc(projects.code),asc(floors.name));
    return rows;
  });

  app.get('/api/projects', async (request) => {
    const actor = await requireUser(db, request);
    const { q, page } = readInput(search, request.query);
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const condition = and(projectVisibility(db, actor), q ? or(ilike(projects.code, pattern), ilike(projects.name, pattern), ilike(projects.address, pattern)) : undefined);
    const rows = await db.select({
      id: projects.id, name: projects.name, code: projects.code, address: projects.address,
      floorCount: sql<number>`(select count(*)::int from floors f where f.project_id = projects.id)`,
      lastSaved: sql<string | null>`(select max(r.created_at) from floor_revisions r join floors f on f.id = r.floor_id where f.project_id = projects.id)`,
    }).from(projects).where(condition).orderBy(asc(projects.code), asc(projects.id)).limit(26).offset((page - 1) * 25);
    return { projects: rows.slice(0, 25), hasNext: rows.length > 25 };
  });

  app.get('/api/projects/:id', async (request) => {
    const actor = await requireUser(db, request);
    const { id } = readInput(idParam, request.params);
    const [project] = await db.select().from(projects).where(and(eq(projects.id, id), projectVisibility(db, actor)));
    if (!project) throw new RequestError(404, 'Project was not found.');
    const [members, projectFloors] = await Promise.all([
      db.select({ id: users.id, name: users.name }).from(projectMembers)
        .innerJoin(users, eq(users.id, projectMembers.userId))
        .where(and(eq(projectMembers.projectId, id), eq(users.active, true))).orderBy(asc(users.name)),
      db.select({...floorColumns, mappingVersion:floors.mappingVersion,
          anchor:sql<{x:number;y:number}|null>`(select c.inputs->'sheetAnchor' from floor_calibrations c
            where c.floor_id=floors.id and c.mapping_version=floors.mapping_version and c.source_page_id=floors.source_page_id
            and c.transform->>'status'='confirmed' order by c.id desc limit 1)`,
          source:{width:planSheets.widthPoints,height:planSheets.heightPoints,sheetNumber:planSheets.sheetNumber,setId:planSheets.planSetId,page:planSheets.page,fileName:planFiles.name}})
        .from(floors).leftJoin(planSheets,eq(planSheets.id,floors.sourcePageId))
        .leftJoin(planSets,and(eq(planSets.id,planSheets.planSetId),eq(planSets.projectId,id)))
        .leftJoin(planFiles,eq(planFiles.id,planSets.fileId)).where(eq(floors.projectId, id)).orderBy(asc(floors.name)),
    ]);
    return { project, members, floors: projectFloors.sort(compareFloorNames) };
  });

  app.get('/api/projects/:id/heating-system', async request => {
    const actor = await requireUser(db, request);
    const {id} = readInput(idParam, request.params);
    const [project] = await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,id), projectVisibility(db,actor)));
    if (!project) throw new RequestError(404,'Project was not found.');
    const [current] = await db.select({mode:projectHeatingSettings.mode,version:projectHeatingSettings.version})
      .from(projectHeatingSettings).where(eq(projectHeatingSettings.projectId,id)).orderBy(desc(projectHeatingSettings.version)).limit(1);
    return current ?? {mode:null,version:0};
  });
  app.post('/api/projects/:id/heating-system', async request => {
    const actor = await requireUser(db,request);
    const {id} = readInput(idParam,request.params);
    const input = writeInput(requestSchema.extend({mode:z.enum(['central','individual']),version:z.number().int().nonnegative()}),request);
    return db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'project-heating:'+actor.id+':'+input.requestId},0))`);
      const [project] = await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
      if (!project) throw new RequestError(404,'Project was not found.');
      const [prior] = await tx.select().from(projectHeatingSettings).where(and(eq(projectHeatingSettings.actorId,actor.id),eq(projectHeatingSettings.requestId,input.requestId)));
      if (prior) {
        if(prior.projectId!==id || prior.mode!==input.mode || prior.version!==input.version+1) throw new RequestError(409,'That request ID was already used.');
        return {mode:prior.mode,version:prior.version};
      }
      const [current] = await tx.select().from(projectHeatingSettings).where(eq(projectHeatingSettings.projectId,id)).orderBy(desc(projectHeatingSettings.version)).limit(1);
      if ((current?.version??0)!==input.version) throw new RequestError(409,'The heating system was changed. Reload before saving.');
      if(current?.mode===input.mode) return {mode:current.mode,version:current.version};
      const version=input.version+1;
      await tx.insert(projectHeatingSettings).values({projectId:id,version,mode:input.mode,actorId:actor.id,requestId:input.requestId});
      return {mode:input.mode,version};
    });
  });

  app.post('/api/projects', async (request, reply) => {
    await requireUser(db, request, true);
    const input = writeInput(projectInput, request);
    await db.transaction(async (tx) => {
      const [created] = await tx.insert(projects).values({
        id: input.requestId, code: input.code, name: input.name, address: input.address || null,
      }).onConflictDoNothing().returning({ id: projects.id });
      const memberIds = [...new Set(input.members)].sort();
      if (!created) {
        const [existing] = await tx.select().from(projects).where(eq(projects.id, input.requestId));
        const assigned = await tx.select({ id: projectMembers.userId }).from(projectMembers)
          .where(eq(projectMembers.projectId, input.requestId)).orderBy(asc(projectMembers.userId));
        if (!existing || existing.code !== input.code || existing.name !== input.name ||
            (existing.address ?? '') !== input.address || assigned.map(({ id }) => id).join() !== memberIds.join()) {
          throw new RequestError(409, 'That project code or request ID is already in use.');
        }
        return;
      }
      await setMembers(tx, created.id, memberIds);
    });
    return reply.code(201).send({ id: input.requestId });
  });

  app.post('/api/projects/:id', async (request) => {
    const actor = await requireUser(db, request, true);
    const { id } = readInput(idParam, request.params);
    const input = writeInput(projectInput, request);
    const members = [...new Set(input.members)].sort();
    const values = { code: input.code, name: input.name, address: input.address || null };
    const payloadHash = digest(JSON.stringify({ id, ...values, members }));
    await db.transaction(async (tx) => {
      const [receipt] = await tx.insert(projectChangeReceipts).values({
        actorId: actor.id, requestId: input.requestId, payloadHash,
      }).onConflictDoNothing().returning({ id: projectChangeReceipts.id });
      if (!receipt) {
        const [prior] = await tx.select().from(projectChangeReceipts).where(and(
          eq(projectChangeReceipts.actorId, actor.id), eq(projectChangeReceipts.requestId, input.requestId),
        ));
        if (prior?.payloadHash !== payloadHash) throw new RequestError(409, 'That request ID was already used.');
        return;
      }
      const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for('update');
      if (!project) throw new RequestError(404, 'Project was not found.');
      const [duplicate] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.code, input.code));
      if (duplicate && duplicate.id !== id) throw new RequestError(409, 'That project code is already in use.');
      await tx.update(projects).set(values).where(eq(projects.id, id));
      await setMembers(tx, id, members);
    }).catch((error: unknown) => {
      if (error instanceof Error && (error.cause as { code?: string } | undefined)?.code === '23505') {
        throw new RequestError(409, 'That project code is already in use.');
      }
      throw error;
    });
    return { id };
  });

  app.get('/api/users', async (request) => {
    await requireUser(db, request, true);
    return db.select({
      ...publicUserFields,
      isSuperAdmin:users.isSuperAdmin,
      canReviewDrawings: sql<boolean>`coalesce(${userPermissions.canReviewDrawings}, false)`,
      version: sql<number>`coalesce(${userPermissions.version}, 0)`,
      inviteDelivery: sql<string | null>`(select coalesce(
        (select r.state from mail_receipts r where r.provider_id=a.provider_id
         order by case when r.state in ('Complaint','Bounced','Failed','Suppressed') then 3
           when r.state='Delivered' then 2 else 1 end desc,r.occurred_at desc limit 1),
        case when a.state='Submitting' and a.created_at < now()-interval '2 minutes'
          then 'Unconfirmed' else a.state end)
        from mail_attempts a where a.user_id=${users.id} and a.kind='invite'
        order by a.created_at desc limit 1)`,
      invited: sql<boolean>`${users.passwordHash} = '!'`,
    }).from(users).leftJoin(userPermissions, eq(users.id, userPermissions.userId)).orderBy(asc(users.name), asc(users.id));
  });

  app.post('/api/users', async (request, reply) => {
    await requireUser(db, request, true);
    const input = writeInput(requestSchema.extend({ email, name }), request);
    if (!sendLink) throw new RequestError(503, 'Invitation email is unavailable. Configure the mail sender and retry.');
    const [account] = await db.insert(users).values({
      id: input.requestId, email: input.email, name: input.name, role: 'drafter', passwordHash: '!',
    }).onConflictDoNothing().returning({ id: users.id });
    if (!account) {
      const [pending] = await db.select().from(users).where(eq(users.id, input.requestId));
      if (!pending?.active || pending.email !== input.email || pending.name !== input.name) {
        throw new RequestError(409, 'An active user already has that email address.');
      }
      if (pending.passwordHash !== '!') return reply.code(201).send({ invited: true });
    }
    const token = await createPasswordLink(db, secret, 'invite', input.requestId, input.requestId, input.email);
    try {
      await sendLink({ userId: input.requestId, to: input.email, kind: 'invite', requestId: input.requestId, token });
    } catch {
      throw new RequestError(503, 'The invitation could not be sent. Retry this invitation.');
    }
    return reply.code(201).send({ invited: true });
  });

  app.post('/api/users/:id/invite', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request) => {
    await requireUser(db, request, true);
    const { id } = readInput(idParam, request.params);
    const { requestId } = writeInput(requestSchema, request);
    if (!sendLink) throw new RequestError(503, 'Invitation email is unavailable. Configure the mail sender and retry.');
    const [pending] = await db.select({ email: users.email }).from(users)
      .where(and(eq(users.id, id), eq(users.active, true), eq(users.passwordHash, '!')));
    if (!pending) throw new RequestError(409, 'This user does not have an active invitation.');
    const token = await createPasswordLink(db, secret, 'invite', id, requestId, pending.email);
    try {
      await sendLink({ userId: id, to: pending.email, kind: 'invite', requestId, token });
      await supersedeLinks(db,id,token);
    } catch {
      throw new RequestError(503, 'The invitation could not be sent. Try again.');
    }
    return { invited: true };
  });

  app.post('/api/users/:id/send-reset',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async request=>{
    const actor=await requireUser(db,request,true);
    const {id}=readInput(idParam,request.params);
    const {requestId}=writeInput(requestSchema,request);
    if(!sendLink)throw new RequestError(503,'Password email is unavailable.');
    const [target]=await db.select({email:users.email,superAdmin:users.isSuperAdmin}).from(users)
      .where(and(eq(users.id,id),eq(users.active,true)));
    if(!target||target.superAdmin&&!actor.isSuperAdmin)throw new RequestError(403,'Account unavailable.');
    const token=await createPasswordLink(db,secret,'reset',id,requestId,target.email);
    try{
      await sendLink({userId:id,to:target.email,kind:'reset',requestId,token,signal:AbortSignal.timeout(8000)});
      await supersedeLinks(db,id,token);
    }catch{throw new RequestError(503,'Could not submit reset email. Retry this request.');}
    return {submitted:true};
  });

  const userChange = requestSchema.extend({ role: z.enum(['drafter', 'admin']), active: z.boolean() });
  const permissionChange = requestSchema.extend({ canReviewDrawings: z.boolean(), version: z.number().int().min(0) });

  const profile = permissionChange.extend({
    name, email, role: z.enum(['admin','drafter']),
    previous: userChange.omit({requestId:true}).extend({name,email,invited:z.boolean()}),
  });
  app.post('/api/users/:id/profile', async request => {
    const actor = await requireUser(db,request,true);
    const {id} = readInput(idParam,request.params);
    const input = writeInput(profile,request);
    const {requestId,previous,version,canReviewDrawings,role} = input;
    const next = {name:input.name,email:input.email,role,canReviewDrawings,version:version+1};
    const changed = previous.email !== input.email;
    const invite = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(818224445)`);
      const [old] = await tx.select().from(users).where(eq(users.id,id)).for('update');
      if (!old) throw new RequestError(404,'User was not found.');
      if (actor.id===id || old.isSuperAdmin) throw new RequestError(403,'This account is protected.');
      const [receipt] = await tx.select().from(permissionChanges).where(eq(permissionChanges.id,requestId));
      if (receipt) {
        const saved = receipt.newValue as Record<string,unknown>;
        if (receipt.actorId!==actor.id || receipt.targetId!==id || Object.entries(next).some(([k,v])=>saved[k]!==v))
          throw new RequestError(409,'That request ID was already used.');
        return false;
      }
      const [perm] = await tx.select().from(userPermissions).where(eq(userPermissions.userId,id));
      if (old.email!==previous.email || old.name!==previous.name || old.role!==previous.role ||
          old.active!==previous.active || (old.passwordHash==='!')!==previous.invited || (perm?.version??0)!==version)
        throw new RequestError(409,'User changed. Refresh before editing.');
      if (changed) {
        const [taken] = await tx.select({id:users.id}).from(users).where(sql`lower(${users.email})=${input.email}`);
        if (taken) throw new RequestError(409,'That email is already in use.');
        await tx.update(passwordLinks).set({expiresAt:new Date()}).where(eq(passwordLinks.userId,id));
      }
      if (changed || role!==old.role)
        await tx.update(sessions).set({expiresAt:new Date()}).where(eq(sessions.userId,id));
      await tx.update(users).set({name:input.name,email:input.email,role,...(changed?{passwordHash:'!'}:{})}).where(eq(users.id,id));
      const access = {canReviewDrawings,version:version+1};
      await tx.insert(userPermissions).values({userId:id,...access}).onConflictDoUpdate({target:userPermissions.userId,set:access});
      await tx.insert(permissionChanges).values({id:requestId,targetId:id,actorId:actor.id,
        oldValue:{name:old.name,email:old.email,role:old.role,canReviewDrawings:perm?.canReviewDrawings??false,version},newValue:next});
      return changed && old.active;
    });
    if (invite && sendLink) {
      try {
        const token = await createPasswordLink(db,secret,'invite',id,requestId,input.email);
        await sendLink({userId:id,to:input.email,kind:'invite',emailChanged:true,requestId,token,signal:AbortSignal.timeout(8000)});
        await supersedeLinks(db,id,token);
        return {message:'Saved. Activation email submitted to the new address.'};
      } catch { return {message:'Saved. Activation email unconfirmed. Use Resend invitation.'}; }
    }
    return {message:changed ? previous.active ? 'Saved. Check invitation status and resend if needed.' :
      'Saved. Account remains inactive. Reactivate and resend the invitation when ready.' : 'User updated.'};
  });

  app.post('/api/users/:id', async (request) => {
    const actor = await requireUser(db, request, true);
    const { id } = readInput(idParam, request.params);
    const { requestId, role, active } = writeInput(userChange, request);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(818224445)`);
      const [old] = await tx.select({...publicUserFields,isSuperAdmin:users.isSuperAdmin}).from(users).where(eq(users.id, id)).for('update');
      if (!old) throw new RequestError(404, 'User was not found.');
      if(old.isSuperAdmin)throw new RequestError(403,'The SyncCOS Super Admin account is protected.');
      const newValue = { role, active };
      const [receipt] = await tx.select().from(permissionChanges).where(eq(permissionChanges.id, requestId));
      if (receipt) {
        const saved = receipt.newValue as Partial<typeof newValue>;
        if (receipt.actorId !== actor.id || receipt.targetId !== id || saved.role !== role || saved.active !== active) {
          throw new RequestError(409, 'That request ID was already used.');
        }
        return;
      }
      if (id === actor.id && (!active || role !== 'admin')) throw new RequestError(409, 'Ask another administrator to change your role or deactivate your account.');
      await tx.update(users).set(newValue).where(eq(users.id, id));
      if (!active) await tx.update(passwordLinks).set({expiresAt:new Date()}).where(eq(passwordLinks.userId,id));
      if (!active) await tx.update(sessions).set({ expiresAt: new Date() }).where(eq(sessions.userId, id));
      await tx.insert(permissionChanges).values({
        id: requestId, targetId: id, actorId: actor.id, oldValue: { role: old.role, active: old.active }, newValue,
      });
    });
    return { updated: true };
  });

  app.post('/api/users/:id/permissions', async (request) => {
    const actor = await requireUser(db, request, true);
    const { id } = readInput(idParam, request.params);
    const input = writeInput(permissionChange, request);
    const version = await db.transaction(async (tx) => {
      const [target] = await tx.select({ id: users.id,isSuperAdmin:users.isSuperAdmin }).from(users).where(eq(users.id, id)).for('update');
      if (!target) throw new RequestError(404, 'User was not found.');
      if(target.isSuperAdmin&&!actor.isSuperAdmin)throw new RequestError(403,'The SyncCOS Super Admin account is protected.');
      const [receipt] = await tx.select().from(permissionChanges).where(eq(permissionChanges.id, input.requestId));
      if (receipt) {
        const saved = receipt.newValue as Partial<typeof input>;
        if (receipt.actorId !== actor.id || receipt.targetId !== id ||
            saved.canReviewDrawings !== input.canReviewDrawings || saved.version !== input.version + 1) {
          throw new RequestError(409, 'That request ID was already used.');
        }
        return saved.version;
      }
      const [old] = await tx.select().from(userPermissions).where(eq(userPermissions.userId, id));
      if ((old?.version ?? 0) !== input.version) throw new RequestError(409, 'The permission changed. Refresh and try again.');
      const next = { canReviewDrawings: input.canReviewDrawings, version: input.version + 1 };
      await tx.insert(userPermissions).values({ userId: id, ...next })
        .onConflictDoUpdate({ target: userPermissions.userId, set: next });
      await tx.insert(permissionChanges).values({
        id: input.requestId, targetId: id, actorId: actor.id,
        oldValue: { canReviewDrawings: old?.canReviewDrawings ?? false, version: input.version }, newValue: next,
      });
      return next.version;
    });
    return { version };
  });

  app.get('/api/users/:id/changes', async (request) => {
    await requireUser(db, request, true);
    const { id } = readInput(idParam, request.params);
    return db.select({
      id: permissionChanges.id, actor: users.name, oldValue: permissionChanges.oldValue,
      newValue: permissionChanges.newValue, createdAt: permissionChanges.createdAt,
    }).from(permissionChanges).innerJoin(users, eq(users.id, permissionChanges.actorId))
      .where(eq(permissionChanges.targetId, id)).orderBy(desc(permissionChanges.createdAt)).limit(50);
  });
}
