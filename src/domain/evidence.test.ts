import test from 'node:test';
import assert from 'node:assert/strict';
import {evidenceKey,evidenceProblem,type Evidence} from './evidence.ts';
const level={source:{geometry:{mmPerPoint:2,marks:[{handle:'S',mode:'block'}]}},spaces:[{handles:['A'],outline:[{x:0,y:0},{x:50,y:0}]}],assignments:[]} as unknown as Parameters<typeof evidenceProblem>[1];
const base:Evidence={kind:'boundary',handle:'A',edge:0,room:'',reading:100,check:102};
test('edge must match CAD and independent evidence',()=>{
 assert.equal(evidenceProblem(base,level),null);
 for(const patch of [{check:102.001},{reading:98},{edge:3},{handle:'missing'},{reading:NaN}])assert.ok(evidenceProblem({...base,...patch},level));
 assert.equal(evidenceKey(base),evidenceKey({...base,reading:99}));
});
test('ownership needs room, mark and both offsets within tolerance',()=>{
 const e:Evidence={...base,kind:'ownership',room:'A',handle:'S',reading:1,check:2};
 assert.equal(evidenceProblem(e,level),null);
 for(const patch of [{room:''},{handle:'missing'},{check:2.01}])assert.ok(evidenceProblem({...e,...patch},level));
});
test('one elevation key per floor and inclusive tolerance',()=>{
 const e:Evidence={...base,kind:'elevation',handle:'floor'};
 assert.equal(evidenceProblem(e,level),null);
 assert.ok(evidenceProblem({...e,check:102.01},level));
 assert.ok(evidenceProblem({...e,edge:1},level));
});
