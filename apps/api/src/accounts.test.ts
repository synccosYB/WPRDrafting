import { activeKey,keyReport,reconcileKey,wprKey } from './key-costs.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { aiJobs, aiUsage, floors, planFiles, planSets, planSheets, users, wprRuleVersions } from './schema.ts';
import type { DraftingPin } from '../../../src/domain/ai-drafting.ts';
import { openDatabase } from './db.ts';
import type { SendLink } from './mailer.ts';
import { createServer } from './server.ts';

test('setup, invite, reset, session and project permissions against PostgreSQL', async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, 'Use a migrated disposable PostgreSQL server with CREATEDB permission');
  const pool = openDatabase(url).pool;
  const databaseName = `wpr_auth_${randomUUID().replaceAll('-', '')}`;
  await pool.query(`CREATE DATABASE "${databaseName}"`);
  const isolatedUrl = new URL(url);
  isolatedUrl.pathname = `/${databaseName}`;
  const database = openDatabase(isolatedUrl.toString());
  const delivered: Parameters<SendLink>[0][] = [];
  const app = createServer({
    commit: 'auth-test',
    checkDatabase: async () => {},
    accounts: {
      db: database.db, secret: 'local-auth-test-secret-at-least-32-bytes', setupToken: 'fixture-setup-token',
      secureCookies: true,
      sendLink: async (message) => {
        if (message.kind === 'reset') {
          assert.ok(message.signal);
          await delay(30, undefined, { signal: message.signal });
        }
        delivered.push(message);
      },
    },
  });
  t.after(async () => {
    await app.close();
    await database.pool.end();
    try { await pool.query(`DROP DATABASE "${databaseName}"`); } finally { await pool.end(); }
  });
  await promisify(execFile)(process.execPath, ['apps/api/src/migrate.ts'], {
    env: { ...process.env, DATABASE_URL: isolatedUrl.toString() },
  });

  function post(path: string, data: Record<string, unknown>, cookie?: string) {
    return app.inject({
      method: 'POST', url: `/api${path}`,
      headers: { 'x-wpr-request': '1', ...(cookie ? { cookie } : {}) },
      payload: { requestId: randomUUID(), ...data },
    });
  }
  function get(path: string, cookie?: string) {
    return app.inject({ url: `/api${path}`, headers: cookie ? { cookie } : {} });
  }
  const admin = { email: 'admin@example.invalid', name: 'Admin fixture', password: 'Admin fixture passphrase' };
  const worker = { email: 'drafter@example.invalid', name: 'Drafter fixture' };
  const workerPassword = 'Drafter fixture passphrase';

  assert.equal((await get('/auth/setup')).json().available, true);
  assert.equal((await post('/auth/setup', { ...admin, token: 'wrong' })).statusCode, 403);
  assert.equal((await post('/auth/setup', { ...admin, token: 'fixture-setup-token' })).statusCode, 201);
  assert.equal((await get('/auth/setup')).json().available, false);
  assert.equal((await post('/auth/setup', { ...admin, token: 'fixture-setup-token' })).statusCode, 409);
  assert.equal((await get('/projects')).statusCode, 401);

  const login = await post('/auth/sign-in', admin);
  assert.equal(login.statusCode, 200, login.body);
  const raw = String(login.headers['set-cookie']);
  assert.match(raw, /HttpOnly; SameSite=Lax;.*Secure/);
  const adminCookie = raw.split(';')[0]!;
  assert.equal((await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: adminCookie }, payload: worker })).statusCode, 400);
  const inviteRequest = randomUUID();
  const invitation = await post('/users', { ...worker, requestId: inviteRequest }, adminCookie);
  assert.equal(invitation.statusCode, 201, invitation.body);
  assert.equal(delivered[0]?.to, worker.email);
  assert.equal((await post('/users', { ...worker, requestId: inviteRequest }, adminCookie)).statusCode, 201);
  assert.equal(delivered[0]?.token, delivered[1]?.token);
  const original = delivered[0]!.token;
  assert.equal((await post('/auth/forgot',{email:worker.email})).statusCode,200);
  assert.equal(delivered.length,2);
  assert.equal((await post('/users/'+inviteRequest+'/invite',{},adminCookie)).statusCode,200);
  const token=delivered.at(-1)!.token;
  assert.notEqual(token,original);
  assert.equal((await post('/auth/reset',{token:original,password:workerPassword})).statusCode,400);
  assert.equal((await post('/auth/reset', { token, password: workerPassword })).statusCode, 200);
  assert.equal((await post('/auth/reset', { token, password: 'Another passphrase' })).statusCode, 400);
  const drafterLogin = await post('/auth/sign-in', { ...worker, password: workerPassword });
  assert.equal(drafterLogin.statusCode, 200);
  const drafterCookie = String(drafterLogin.headers['set-cookie']).split(';')[0]!;
  assert.equal((await get('/auth/session', drafterCookie)).json().canReviewDrawings, false);

  const inside = await post('/projects', { code: 'WPR-0001', name: 'Assigned', members: [inviteRequest] }, adminCookie);
  const outside = await post('/projects', { code: 'WPR-0002', name: 'Private' }, adminCookie);
  assert.equal(inside.statusCode, 201, inside.body);
  assert.equal(outside.statusCode, 201, outside.body);
  assert.deepEqual((await get('/projects', drafterCookie)).json().projects.map(({ name }: { name: string }) => name), ['Assigned']);
  assert.equal((await get(`/projects/${inside.json().id}`, drafterCookie)).json().members[0].name, worker.name);
  assert.equal((await get(`/projects/${outside.json().id}`, drafterCookie)).statusCode, 404);
  assert.equal((await get('/users', drafterCookie)).statusCode, 403);
  assert.equal((await post('/projects', { code: 'WPR-0003', name: 'Blocked' }, drafterCookie)).statusCode, 403);

  const usageFloor = randomUUID();
  const [adminUser, drafterUser] = await Promise.all([get('/auth/session', adminCookie), get('/auth/session', drafterCookie)]);
  const teachingFile = randomUUID(), teachingSet = randomUUID(), teachingSheet = randomUUID();
  const teachingChecksum = 'a'.repeat(64);
  await database.db.insert(planFiles).values({ id: teachingFile, projectId: inside.json().id, name: 'teaching.pdf',
    size: 16, sha256: teachingChecksum, storageKey: teachingFile, uploadedBy: adminUser.json().id });
  await database.db.insert(planSets).values({ id: teachingSet, projectId: inside.json().id, fileId: teachingFile, pageCount: 1 });
  await database.db.insert(planSheets).values({ id: teachingSheet, planSetId: teachingSet, page: 1,
    widthPoints: 612, heightPoints: 792, sheetNumber: 'P-101', readFromPlan: {} });
  const teaching = { requestId: randomUUID(), sheetId: teachingSheet, instruction: 'Verify the riser tag from the plumbing plan.',
    rule: { title: 'Riser evidence', discipline: 'Plumbing' } };
  assert.equal((await get('/rules', drafterCookie)).statusCode, 403);
  assert.equal((await get('/rules/teaching-projects', drafterCookie)).statusCode, 403);
  assert.equal((await post('/teaching', teaching, drafterCookie)).statusCode, 403);
  assert.equal((await post('/teaching', { ...teaching, sheetId: randomUUID() }, adminCookie)).statusCode, 404);
  assert.equal((await get('/rules/teaching-projects', adminCookie)).json().projects[0].id, inside.json().id);
  const draft = await post('/teaching', teaching, adminCookie);
  assert.equal(draft.statusCode, 201, draft.body);
  const ruleId = draft.json().ruleId as string;
  assert.deepEqual((await post('/teaching', teaching, adminCookie)).json(), { ruleId, version: 1 });
  assert.equal((await post('/teaching', { ...teaching, instruction: 'Different content' }, adminCookie)).statusCode, 409);
  const update = { rule: { id: ruleId, expectedVersion: 1 }, sheetId: teachingSheet, instruction: 'Verify the tag and note conflicts.' };
  const concurrent = await Promise.all([post('/teaching', update, adminCookie), post('/teaching', update, adminCookie)]);
  assert.deepEqual(concurrent.map(({ statusCode }) => statusCode).sort(), [201, 409]);
  await assert.rejects(database.db.update(wprRuleVersions).set({ instruction: 'Overwrite history' }).where(eq(wprRuleVersions.id, teaching.requestId)));
  const history = (await get('/rules', adminCookie)).json().rules[0].versions;
  assert.deepEqual(history.map(({ version }: { version: number }) => version), [2, 1]);
  assert.equal(history[1].instruction, teaching.instruction);
  assert.equal(history[0].source.checksum, teachingChecksum);
  assert.equal(history[0].source.page, 1);

  await database.db.insert(floors).values({ id: usageFloor, projectId: inside.json().id, name: 'Usage test' });
  const request = { floorId: usageFloor, prompt: 'Fixture test', status: 'succeeded' as const,
    pin: { model: 'test-model' } as DraftingPin, result: { fixtures: [], questions: [] } };
  const billedJob = randomUUID();
  await database.db.insert(aiJobs).values([
    { ...request, id: billedJob, actorId: drafterUser.json().id, chargeNanoUsd: 13_000_000 },
    { ...request, id: randomUUID(), actorId: adminUser.json().id },
  ]);
  await database.db.insert(aiUsage).values({ jobId: billedJob, providerRequestId: 'redacted', inputTokens: 120, outputTokens: 60, providerCostNanoUsd: 10_000_000 });
  assert.equal((await get('/ai-usage')).statusCode, 401);
  assert.equal((await get('/settings/ai-usage', drafterCookie)).statusCode, 403);
  const own = (await get('/ai-usage', drafterCookie)).json();
  assert.deepEqual(own.totals, { analyses: 1, chargeNanoUsd: 13_000_000, unpriced: 0 });
  assert.equal(own.requests[0].project, 'Assigned');
  assert.doesNotMatch(JSON.stringify(own), /redacted|Fixture test/);
  const all = (await get('/settings/ai-usage', adminCookie)).json();
  assert.equal(all.totals.analyses, 2);
  assert.equal(all.totals.unpriced, 1);
  assert.equal(all.totals.chargeNanoUsd, 13_000_000);

  assert.equal(own.requests[0].agent, 'drafting');
  for(const view of [own,all]) assert.doesNotMatch(JSON.stringify(view), /test-model|providerCost|inputTokens|outputTokens|providerRequestId|markupPercent/);
  for(const path of ['/settings/synccos-agents','/settings/synccos-agents/usage']) {
    assert.equal((await get(path)).statusCode,401);
    assert.equal((await get(path,adminCookie)).statusCode,403);
    assert.equal((await get(path,drafterCookie)).statusCode,403);
  }
  assert.equal(adminUser.json().isSuperAdmin,false);
  await database.db.update(users).set({isSuperAdmin:true}).where(eq(users.id,adminUser.json().id));
  assert.equal((await get('/auth/session',adminCookie)).json().isSuperAdmin,true);
  assert.equal((await get('/settings/synccos-agents',adminCookie)).json().markupPercent,30);
  const internal=(await get('/settings/synccos-agents/usage',adminCookie)).json();
  assert.equal(internal.totals.providerCostNanoUsd,10_000_000);
  assert.equal(internal.totals.chargeNanoUsd,all.totals.chargeNanoUsd);
  assert.equal(internal.totals.inputTokens,120);
  assert.equal(internal.requests.find((r:{id:string})=>r.id===billedJob).model,'test-model');
  assert.equal(internal.requests.find((r:{id:string})=>r.id===billedJob).providerCostNanoUsd,10_000_000);
  await assert.rejects(database.db.update(users).set({role:'admin',isSuperAdmin:true}).where(eq(users.id,inviteRequest)));

  const grant = { canReviewDrawings: true, version: 0, requestId: randomUUID() };
  const permission = await post(`/users/${inviteRequest}/permissions`, grant, adminCookie);
  assert.equal(permission.statusCode, 200, permission.body);
  assert.equal((await post(`/users/${inviteRequest}/permissions`, grant, adminCookie)).json().version, 1);
  assert.equal((await get('/auth/session', drafterCookie)).json().canReviewDrawings, true);
  assert.equal((await get(`/users/${inviteRequest}/changes`, adminCookie)).json().length, 1);

  assert.equal((await post(`/users/${inviteRequest}`, {role:'admin',active:true,isSuperAdmin:true},adminCookie)).statusCode,200);
  assert.equal((await get('/auth/session',drafterCookie)).json().isSuperAdmin,false);
  assert.equal((await get('/settings/synccos-agents',drafterCookie)).statusCode,403);
  assert.equal((await get('/settings/synccos-agents/usage',drafterCookie)).statusCode,403);
  assert.equal((await post(`/users/${adminUser.json().id}`,{role:'drafter',active:false},drafterCookie)).statusCode,403);
  assert.equal((await post(`/users/${adminUser.json().id}/permissions`,{canReviewDrawings:true,version:0},drafterCookie)).statusCode,403);
  assert.equal((await post(`/users/${inviteRequest}`, {role:'drafter',active:true},adminCookie)).statusCode,200);

  const edit = { code: 'WPR-0001', name: 'New name', members: [], requestId: randomUUID() };
  assert.equal((await post(`/projects/${inside.json().id}`, edit, adminCookie)).statusCode, 200);
  assert.equal((await post(`/projects/${inside.json().id}`, edit, adminCookie)).statusCode, 200);
  assert.equal((await get(`/projects/${inside.json().id}`, drafterCookie)).statusCode, 404);

  assert.equal((await post('/users/'+inviteRequest+'/invite',{},adminCookie)).statusCode,409);
  assert.equal((await post('/users/'+inviteRequest+'/send-reset',{},drafterCookie)).statusCode,403);
  assert.equal((await post('/users/'+inviteRequest+'/send-reset',{},adminCookie)).statusCode,200);
  const replaced=delivered.at(-1)!.token;
  assert.equal((await post('/auth/forgot', { email: worker.email })).statusCode, 200);
  const afterRemoval = (await get('/ai-usage', drafterCookie)).json();
  assert.equal(afterRemoval.requests[0].project, 'Project no longer accessible');
  assert.equal(afterRemoval.totals.chargeNanoUsd, 13_000_000);
  const reset = delivered.at(-1)!;
  assert.equal(reset.kind, 'reset');
  assert.notEqual(reset.token,replaced);
  assert.equal((await post('/auth/reset',{token:replaced,password:'Changed passphrase example'})).statusCode,400);
  const sentCount = delivered.length;
  assert.deepEqual((await post('/auth/forgot', { email: 'unknown@example.invalid' })).json(), { accepted: true });
  assert.equal(delivered.length, sentCount);
  assert.equal((await post('/auth/reset', { token: reset.token, password: 'A changed fixture passphrase' })).statusCode, 200);
  assert.equal((await get('/auth/session', drafterCookie)).statusCode, 401);
  assert.equal((await post('/auth/sign-in', { ...worker, password: workerPassword })).statusCode, 401);
  const profilePath='/users/'+inviteRequest+'/profile';
  const profileEdit={name:'Updated drafter',email:'replacement@example.invalid',role:'drafter',
    previous:{...worker,role:'drafter',active:true,invited:false},canReviewDrawings:false,version:1,requestId:randomUUID()};
  const currentLogin=await post('/auth/sign-in',{email:worker.email,password:'A changed fixture passphrase'});
  const beforeCookie=String(currentLogin.headers['set-cookie']).split(';')[0]!;
  assert.equal((await post(profilePath,profileEdit,beforeCookie)).statusCode,403);
  assert.equal((await post(profilePath,{...profileEdit,email:admin.email},adminCookie)).statusCode,409);
  assert.equal((await post(profilePath,profileEdit,adminCookie)).statusCode,200);
  const activation=delivered.at(-1)!;
  assert.equal(activation.to,profileEdit.email);
  assert.equal(activation.kind,'invite');
  assert.equal((await get('/auth/session',beforeCookie)).statusCode,401);
  assert.equal((await post(profilePath,{...profileEdit,requestId:randomUUID()},adminCookie)).statusCode,409);
  assert.equal((await post('/auth/reset',{token:activation.token,password:workerPassword})).statusCode,200);
  const updatedLogin=await post('/auth/sign-in',{email:profileEdit.email,password:workerPassword});
  assert.equal(updatedLogin.statusCode,200);
  const updatedUser=(await get('/auth/session',String(updatedLogin.headers['set-cookie']).split(';')[0]!)).json();
  assert.equal(updatedUser.id,inviteRequest);
  assert.equal(updatedUser.name,profileEdit.name);
  assert.equal(updatedUser.canReviewDrawings,false);
  // This test database is isolated. No production credentials or requests.
  const now=Date.UTC(2026,11,23);
  const day=Date.UTC(2026,11,22)/1000;
  let value=1.1325, calls=0, key=activeKey;
  const report:typeof fetch=async url=>{
    calls++;
    const query=new URL(String(url));
    assert.equal(query.searchParams.get('api_key_ids'),activeKey);
    assert.equal(query.searchParams.get('group_by'),'api_key_id');
    const result=query.pathname.endsWith('/costs')?{amount:{currency:'usd',value}}:
      {input_tokens:101,output_tokens:12,num_model_requests:5};
    return Response.json({data:[{start_time:day,end_time:day+86400,results:[{api_key_id:key,...result}]}],has_more:false});
  };
  const sync=()=>reconcileKey(database.db,'test',report,now);
  await Promise.all([sync(),sync()]);
  assert.equal(calls,2);
  const refresh=async()=>{
    await database.pool.query("update ai_key_sync set due=now()-interval '1 hour'");
    await sync();
    return keyReport(database.db);
  };
  assert.equal((await refresh()).charge,1_472_250_000);
  const reconciled=(await get('/settings/ai-usage',adminCookie)).json();
  assert.equal(reconciled.totals.chargeNanoUsd,1_472_250_000);
  assert.equal(reconciled.totals.reconciliation.adjustmentNanoUsd,1_459_250_000);
  assert.doesNotMatch(JSON.stringify(reconciled),/providerCost|localCost|markupPercent|key_opn/);
  value=1.1;
  assert.equal((await refresh()).charge,1_430_000_000);
  key='wrong';
  const retained=await refresh();
  assert.equal(retained.charge,1_430_000_000);
  assert.ok(retained.issue);
  assert.equal((await database.pool.query('select * from ai_key_daily')).rowCount,1);
  // Seed a retired balance and make it overdue. Only the active key can refresh.
  await database.pool.query("insert into ai_key_sync(key_id,due,issue) values($1,now(),'retired')",[wprKey]);
  await database.pool.query('insert into ai_key_daily(key_id,day_start,cost_nano,requests) values($1,$2,1100000000,5)',[wprKey,day-86400]);
  const next:typeof fetch=async url=>{
    const query=new URL(String(url));
    assert.equal(query.searchParams.get('api_key_ids'),activeKey);
    const result=query.pathname.endsWith('/costs')?{amount:{currency:'usd',value:.15}}:
      {input_tokens:5,output_tokens:3,num_model_requests:1};
    return Response.json({data:[{start_time:day,end_time:day+86400,
      results:[{api_key_id:activeKey,...result}]}],has_more:false});
  };
  for(let i=0;i<2;i++){
    await database.pool.query("update ai_key_sync set due=now()-interval '1 minute' where key_id=$1",[activeKey]);
    await reconcileKey(database.db,'test',next,now+86400000);
    const both=await keyReport(database.db);
    assert.equal(both.cost,1_250_000_000);
    assert.equal(both.charge,1_625_000_000);
    assert.equal(both.requests,6);
    assert.equal(both.issue,null);
    assert.equal((await database.pool.query('select lease,issue from ai_key_sync where key_id=$1',[wprKey])).rows[0].issue,'retired');
  }
  assert.equal((await post('/auth/sign-out', {}, adminCookie)).statusCode, 200);
  assert.equal((await get('/auth/session', adminCookie)).statusCode, 401);
});
