import test from 'node:test';
import assert from 'node:assert/strict';
import { riserSchedule } from './riser-schedule.ts';
import { emptyRiserDraft, applyRiserOperation } from './risers.ts';
import type { GridFloor } from './risers.ts';
const floors:GridFloor[]=[{id:'a',name:'Floor 1',aligned:true,gridKey:'grid',layoutKey:'same'},{id:'b',name:'Floor 2',aligned:true,gridKey:'grid',layoutKey:'same'}];
test('schedule deduplicates physical fixtures but preserves separate supply loads by floor',()=>{
 let draft=applyRiserOperation(emptyRiserDraft,{type:'place',floorId:'a',point:{x:100,y:100},ids:['cold','hot'],pair:'pair',system:'Cold',zone:'Low'},floors,'central');
 for(const [id,tag] of [['cold','c'],['hot','h']])draft=applyRiserOperation(draft,{type:'circle',floorId:'a',circle:{id:tag!,riserId:id!,center:{x:100,y:100},radius:10,fixtures:[{id:tag!,tag:'WC-1',type:'WC',point:{x:100,y:100},sourceObjectId:null}]}},floors,'central');
 draft=applyRiserOperation(draft,{type:'units',units:[{type:'WC',cold:2,hot:1}]},floors,'central');
 draft=applyRiserOperation(draft,{type:'follow',floorId:'a',targets:['b'],carryFixtures:true},floors,'central');
 const result=riserSchedule(draft,floors,9);
 assert.deepEqual(result.totals,{risers:2,fixtures:2,cold:4,hot:2,hwr:0});
 assert.equal(result.rows[0]?.pair,'H1');assert.equal(result.rows[0]?.floors.length,2);
 assert.equal(result.rows[0]?.fixtures,2);
 const incomplete=riserSchedule({...draft,units:[]},floors,10);
 assert.equal(incomplete.totals.cold,null);assert.equal(incomplete.totals.hot,null);
 assert.ok(incomplete.issues.some(i=>i.includes('Missing fixture-unit')));
});
