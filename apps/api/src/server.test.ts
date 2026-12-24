import {pulse,connectAtStartup} from './runtime-health.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from './server.ts';

test('readiness exposes the release commit and returns 503 when the database is unavailable', async (t) => {
  let available = true;
  const app = createServer({
    commit: 'test-commit',
    async checkDatabase() {
      if (!available) throw new Error('internal database details');
    },
  });
  t.after(() => app.close());

  const response = await app.inject('/health/ready');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    status: 'ready', commit: 'test-commit',
    checks: { database: 'ready', storage: 'disabled', worker: 'disabled' },
  });
  available = false;
  const failure = await app.inject('/health/ready');
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.json().checks.database, 'unavailable');
  assert.doesNotMatch(failure.body, /internal database details/);
  assert.equal((await app.inject('/health')).statusCode, 200);
});

test('probe shares reads, fails closed and does not leak provider errors',async t=>{
 for(const works of [true,false]){
  let calls=0;
  const app=createServer({commit:'qa',async checkDatabase(){},planStorage:{
    async read(){calls++;if(!works)throw Error('private provider data');return null},
    async write(){throw Error('unexpected write')},async remove(){throw Error('unexpected removal')}
  }});
  t.after(()=>app.close());
  for(const response of await Promise.all([app.inject('/health/ready'),app.inject('/health/ready')])){
    assert.equal(response.statusCode,works?200:503);
    assert.equal(response.json().checks.storage,works?'ready':'unavailable');
    assert.doesNotMatch(response.body,/private provider/);
  }
  assert.equal(calls,1);
 }
});
test('worker reports success, failure, recovery and staleness',()=>{
 let time=0;const worker=pulse(()=>time);
 assert.equal(worker.status(),'starting');worker.record(true);assert.equal(worker.status(),'ready');
 worker.record(false);assert.equal(worker.status(),'unavailable');worker.record(true);time+=180001;assert.equal(worker.status(),'stale');
});
test('only transient startup connections retry',async()=>{
 let n=0;
 assert.equal(await connectAtStartup(async()=>{if(++n<3)throw Error('connection timeout');return 7},async()=>{}),7);
 await assert.rejects(connectAtStartup(async()=>{throw Error('bad password')}),/bad password/);
});
