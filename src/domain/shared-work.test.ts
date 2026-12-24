import assert from 'node:assert/strict';
import test from 'node:test';
import {sharedWork} from './shared-work.ts';
test('simultaneous page requests share work only until completion',async()=>{
 const get=sharedWork<number>();let calls=0;
 const load=async()=>++calls;
 assert.deepEqual(await Promise.all([get('p1',load),get('p1',load),get('p2',load)]),[1,1,2]);
 assert.equal(await get('p1',load),3);
});
test('decoded floor reuse is bounded, scoped and expires without extending on hit',async()=>{
 let time=0,calls=0;
 const get=sharedWork<number>(2,10,()=>time);
 const load=async()=>++calls;
 await get('A/1',load);await get('A/2',load);time=5;
 assert.equal(await get('A/1',load),1);
 assert.equal(await get('B/1',load),3);
 assert.equal(await get('A/2',load),4);
 assert.equal(await get('A/2',load),4);
 time=15;assert.equal(await get('A/2',load),5);
});
test('failed work is retryable',async()=>{
 const get=sharedWork<number>(3,100);
 await assert.rejects(get('p',async()=>{throw Error('failed')}));
 assert.equal(await get('p',async()=>42),42);
});
