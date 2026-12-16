import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openDatabase } from './db.ts';
import { hashPassword } from './password.ts';
import { floors, projectMembers, projects, reviewDecisions, userPermissions, users } from './schema.ts';
import { createServer } from './server.ts';

test('drawing endpoints authorize project access and serialize saves by different members', async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, 'Run with a migrated disposable PostgreSQL database.');
  const { db, pool } = openDatabase(url);
  const app = createServer({ commit: 'drawing-test', checkDatabase: async () => {},
    accounts: { db, secret: 'drawing-test-secret-minimum-32-characters', secureCookies: false } });
  t.after(async () => { await app.close(); await pool.end(); });
  const projectId = randomUUID();
  const floorId = randomUUID();
  await db.insert(projects).values({ id: projectId, code: projectId, name: 'Drawing test' });
  await db.insert(floors).values({ id: floorId, projectId, name: 'Level 1' });
  async function signIn(isMember: boolean) {
    const id = randomUUID();
    const email = `${id}@example.invalid`;
    const password = 'Fixture drawing passphrase for tests';
    await db.insert(users).values({ id, email, name: 'Fixture drafter', role: 'drafter', passwordHash: await hashPassword(password) });
    if (isMember) await db.insert(projectMembers).values({ projectId, userId: id });
    const reply = await app.inject({ method: 'POST', url: '/api/auth/sign-in',
      headers: { 'x-wpr-request': '1' }, payload: { email, password, requestId: randomUUID() } });
    assert.equal(reply.statusCode, 200, reply.body);
    return { id, cookie: String(reply.headers['set-cookie']).split(';')[0]! };
  }
  const [firstUser, secondUser, outsiderUser, reviewer, plain] = await Promise.all([
    signIn(true), signIn(true), signIn(false), signIn(true), signIn(true),
  ]);
  const { cookie: first } = firstUser;
  const { cookie: second } = secondUser;
  const { cookie: outsider } = outsiderUser;
  const path = `/api/projects/${projectId}/floors/${floorId}`;
  const get = (cookie: string, endpoint: string) => app.inject({ url: path + endpoint, headers: { cookie } });
  const post = (cookie: string, payload: object) => app.inject({
    method: 'POST', url: path + '/revisions', headers: { cookie, 'x-wpr-request': '1' }, payload,
  });
  const heatingPath = '/api/projects/'+projectId+'/heating-system';
  const getHeating=(cookie:string)=>app.inject({url:heatingPath,headers:{cookie}});
  const setHeating=(cookie:string,payload:object)=>app.inject({method:'POST',url:heatingPath,headers:{cookie,'x-wpr-request':'1'},payload});
  assert.deepEqual((await getHeating(first)).json(),{mode:null,version:0});
  assert.equal((await getHeating(outsider)).statusCode,404);
  const initialHeating={requestId:randomUUID(),mode:'central',version:0};
  assert.equal((await setHeating(outsider,initialHeating)).statusCode,404);
  assert.deepEqual((await setHeating(first,initialHeating)).json(),{mode:'central',version:1});
  assert.deepEqual((await setHeating(first,initialHeating)).json(),{mode:'central',version:1});
  assert.deepEqual((await getHeating(second)).json(),{mode:'central',version:1});
  assert.equal((await setHeating(second,{requestId:randomUUID(),mode:'individual',version:0})).statusCode,409);
  assert.deepEqual((await setHeating(second,{requestId:randomUUID(),mode:'individual',version:1})).json(),{mode:'individual',version:2});
  assert.deepEqual((await getHeating(first)).json(),{mode:'individual',version:2});
  const riserPath='/api/projects/'+projectId+'/risers';
  const getRisers=(cookie:string)=>app.inject({url:riserPath,headers:{cookie}});
  const changeRisers=(cookie:string,payload:object)=>app.inject({method:'POST',url:riserPath,headers:{cookie,'x-wpr-request':'1'},payload});
  assert.equal((await getRisers(outsider)).statusCode,404);
  const initialRisers=await getRisers(first);
  assert.equal(initialRisers.statusCode,200,initialRisers.body);
  assert.equal(initialRisers.json().version,0);
  const units={requestId:randomUUID(),version:0,heatingVersion:2,operation:{type:'units',units:[{type:'WC',cold:2,hot:0}]}};
  assert.equal((await changeRisers(outsider,units)).statusCode,404);
  assert.equal((await changeRisers(first,units)).statusCode,200);
  assert.equal((await changeRisers(first,units)).json().version,1);
  assert.equal((await getRisers(second)).json().draft.units[0].cold,2);
  assert.equal((await changeRisers(second,{...units,requestId:randomUUID()})).statusCode,409);
  assert.equal((await changeRisers(second,{requestId:randomUUID(),version:1,heatingVersion:2,operation:{type:'place',floorId,point:{x:0,y:0},ids:[randomUUID()],pair:null,system:'Cold',zone:'Low'}})).statusCode,422);
  const riserCommand=(cookie:string,version:number,type:'undo'|'redo',requestId=randomUUID(),heatingVersion=2)=>changeRisers(cookie,{requestId,version,heatingVersion,operation:{type}});
  assert.equal((await getRisers(first)).json().canUndo,true);
  assert.equal((await getRisers(second)).json().canUndo,false);
  assert.equal((await riserCommand(second,1,'undo')).statusCode,409);
  assert.equal((await riserCommand(outsider,1,'undo')).statusCode,404);
  const undoId=randomUUID();
  const undone=await riserCommand(first,1,'undo',undoId);
  assert.equal(undone.statusCode,200,undone.body);
  assert.deepEqual(undone.json().draft.units,[]);
  assert.equal(undone.json().version,2);
  assert.equal(undone.json().canRedo,true);
  assert.equal((await riserCommand(first,1,'undo',undoId)).json().version,2);
  assert.equal((await riserCommand(first,1,'redo')).statusCode,409);
  assert.equal((await getRisers(first)).json().canRedo,true);
  const redone=await riserCommand(first,2,'redo');
  assert.equal(redone.statusCode,200,redone.body);
  assert.equal(redone.json().draft.units[0].cold,2);
  assert.equal(redone.json().version,3);
  assert.equal(redone.json().canRedo,false);
  assert.equal((await riserCommand(first,3,'undo')).json().version,4);
  const secondEdit=await changeRisers(second,{requestId:randomUUID(),version:4,heatingVersion:2,operation:{type:'units',units:[{type:'LAV',cold:1,hot:1}]}});
  assert.equal(secondEdit.statusCode,200,secondEdit.body);
  assert.equal((await getRisers(first)).json().canRedo,false);
  assert.equal((await riserCommand(first,5,'redo')).statusCode,409);
  assert.equal((await riserCommand(second,5,'undo')).json().version,6);
  const switched=await setHeating(first,{requestId:randomUUID(),mode:'central',version:2});
  assert.equal(switched.statusCode,200,switched.body);
  assert.equal((await getRisers(second)).json().canRedo,false);
  assert.equal((await riserCommand(second,6,'redo',randomUUID(),3)).statusCode,409);
  const drawing = await get(first, '/drawing');
  assert.equal(drawing.statusCode, 200, drawing.body);
  assert.equal(drawing.json().revision, null);
  const object = { id: randomUUID(), kind: 'pipe', discipline: 'Plumbing', points: [{ x: 100.25, y: 20 }, { x: 400.75, y: 20 }] };
  const input = { requestId: randomUUID(), baseRevision: 0, mappingVersion: 0, setupCalibrationId: null,
    edits: [{ type: 'add', object }] };
  assert.equal((await get(outsider, '/drawing')).statusCode, 404);
  assert.equal((await post(outsider, input)).statusCode, 404);
  assert.equal((await post(first, { ...input, setupCalibrationId: 1 })).statusCode, 409);
  assert.equal((await post(first, { ...input, edits: [{ type: 'add', object: { ...object, points: [{ x: 0, y: 0 }] } }] })).statusCode, 400);
  assert.equal((await post(first, { ...input, edits: [{ type: 'calibration', value: {} }] })).statusCode, 400);
  const results = await Promise.all([post(first, input), post(second, input)]);
  assert.deepEqual(results.map(({ statusCode }) => statusCode).sort(), [201, 409]);
  const won = results[0]?.statusCode === 201 ? first : second;
  const winningResult = results.find(({ statusCode }) => statusCode === 201)?.json();
  assert.deepEqual(winningResult.revision.objects, [object]);
  assert.deepEqual((await post(won, input)).json(), winningResult);
  assert.equal((await get(outsider, '/revisions/1')).statusCode, 404);
  assert.equal((await get(outsider, '/revisions')).statusCode, 404);
  assert.equal((await get(outsider, '/revisions/1/pdf')).statusCode, 404);
  assert.equal((await get(outsider, '/revisions/1/takeoff.csv')).statusCode, 404);
  const uncalibrated = await get(won, '/revisions/1/pdf');
  assert.equal(uncalibrated.statusCode, 409);
  assert.equal(uncalibrated.json().message, 'Confirm the scale before exporting.');
  const history = await get(won, '/revisions');
  assert.equal(history.json().revisions[0].objectCount, 1);
  assert.equal(history.json().revisions[0].calibrated, false);
  const output = await get(won, '/revisions/1/output');
  assert.equal(output.statusCode, 200, output.body);
  assert.equal(output.json().takeoff[0].lengthMm, null);
  assert.deepEqual((await get(won, '/revisions/1')).json().objects, [object]);
  assert.equal((await get(won, '/revisions/2')).statusCode, 404);
  const saver = won === first ? firstUser : secondUser;
  const submitter = won === first ? secondUser : firstUser;
  await db.insert(userPermissions).values([saver, submitter, reviewer, outsiderUser].map(({ id }) => ({ userId: id, canReviewDrawings: true })));
  const submissionId = randomUUID();
  const submit = (cookie: string, requestId: string) => app.inject({
    method: 'POST', url: path + '/revisions/1/submit', headers: { cookie, 'x-wpr-request': '1' }, payload: { requestId },
  });
  assert.equal((await submit(outsider, submissionId)).statusCode, 404);
  assert.equal((await submit(submitter.cookie, submissionId)).statusCode, 201);
  assert.deepEqual((await submit(submitter.cookie, submissionId)).json(), { id: submissionId });
  assert.equal((await submit(submitter.cookie, randomUUID())).statusCode, 409);
  const queue = (cookie: string) => app.inject({ url: '/api/reviews', headers: { cookie } });
  assert.equal((await queue(plain.cookie)).statusCode, 403);
  assert.equal((await queue(outsider)).json().submissions.some(({ id }: { id: string }) => id === submissionId), false);
  assert.equal((await queue(reviewer.cookie)).json().submissions.some(({ id }: { id: string }) => id === submissionId), true);
  assert.equal((await queue(submitter.cookie)).json().submissions.some(({ id }: { id: string }) => id === submissionId), false);
  const decide = (cookie: string, payload: object) => app.inject({
    method: 'POST', url: `/api/reviews/${submissionId}/decision`, headers: { cookie, 'x-wpr-request': '1' }, payload,
  });
  const approval = { requestId: randomUUID(), decision: 'approved' };
  assert.equal((await decide(saver.cookie, approval)).statusCode, 403);
  assert.equal((await decide(submitter.cookie, approval)).statusCode, 403);
  assert.equal((await decide(plain.cookie, approval)).statusCode, 403);
  assert.equal((await decide(outsider, approval)).statusCode, 404);
  await assert.rejects(db.insert(reviewDecisions).values({ id: randomUUID(), submissionId, reviewerId: saver.id,
    decision: 'approved' }), (error: Error) => (error.cause as { code?: string }).code === '23514');
  const blocked = await decide(reviewer.cookie, approval);
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.json().message, /confirmed plan calibration/);
  assert.equal((await decide(reviewer.cookie, { ...approval, decision: 'rejected', reason: ' ' })).statusCode, 400);
  const returned = { requestId: randomUUID(), decision: 'rejected', reason: 'Update dimension.' };
  const races = await Promise.all([decide(reviewer.cookie, returned), decide(reviewer.cookie, { ...returned, requestId: randomUUID() })]);
  assert.deepEqual(races.map(({ statusCode }) => statusCode).sort(), [200, 409]);
  assert.equal((await get(won, '/revisions/1/output')).json().review.reason, returned.reason);
  assert.equal((await get(won, '/revisions')).json().revisions[0].reviewStatus, 'rejected');
  assert.equal((await queue(reviewer.cookie)).json().submissions.some(({ id }: { id: string }) => id === submissionId), false);
  assert.equal((await decide(reviewer.cookie, approval)).statusCode, 409);
});
