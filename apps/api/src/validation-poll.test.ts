import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validationPoll,type PollEvent} from './validation-poll.ts';

test('retry cleanup before claims and recover without leaking query details',async()=>{
  let startup=0,claims=0;
  const events:PollEvent[]=[];
  const tick=validationPoll(async()=>{
    if(++startup===1)throw new Error('private query',{cause:Object.assign(new Error('private'),{code:'08006'})});
  },async()=>{if(++claims===1)throw new Error('pool timeout');},e=>events.push(e));
  assert.equal(await tick(),2500);
  assert.equal(claims,0);
  assert.equal(await tick(),5000);
  assert.equal(await tick(),2500);
  assert.equal(startup,2);
  assert.deepEqual(events.map(e=>[e.phase,e.code]),[['activation-cleanup','08006'],['validation-queue','TIMEOUT'],['validation-queue','RECOVERED']]);
  assert.ok(!JSON.stringify(events).includes('private'));
});
