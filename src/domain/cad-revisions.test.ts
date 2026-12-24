import test from 'node:test';
import assert from 'node:assert/strict';
import {baselines,preceding,compareCad} from './cad-revisions.ts';
import type {Geometry} from './trade-drawing.ts';
const a={id:'1',floor:'1',page:1,layout:'L',number:'A',sha:'111',uploaded:'2025-01-01'};
const b={...a,id:'2',sha:'222',uploaded:'2025-02-01'};
test('prior distinct upload only, avoid unrelated floors and ambiguous baselines',()=>{
 const opts=baselines(b,[b,a,a,{...a,floor:'2'},{...a,id:'4',sha:b.sha}]);
 assert.deepEqual(opts,[a]);assert.equal(preceding(b,opts),a);
 assert.equal(preceding(b,[a,{...a,id:'3',sha:'333'}]),undefined);
 assert.equal(preceding(a,[b]),undefined);
});
const g:Geometry={mmPerPoint:1,walls:[[{x:0,y:0},{x:10,y:0}]],wallHandles:['W'],layout:'L',skipped:0,marks:[{handle:'T',trade:'Plumbing',code:'WC',mode:'block',source:'CAD',point:{x:0,y:0}}]};
test('reversed walls and inclusive 2 mm tolerance',()=>{
 const revise=(d:number):Geometry=>({...g,walls:[[{x:10,y:d},{x:0,y:d}]]});
 assert.equal(compareCad(g,revise(2)).changes.length,0);
 assert.equal(compareCad(g,revise(2.001)).changes.length,1);
 assert.equal(compareCad(g,g).aligned,false);
});
test('deduplicate and report modified symbols once with affected discipline',()=>{
 const m={...g.marks[0]!,code:'SH',point:{x:3,y:1}};
 const r=compareCad(g,{...g,marks:[m,m]});
 assert.equal(r.changes.length,1);
 assert.match(r.changes[0]!.reason,/Moved.*WC → SH/);
 assert.equal(r.changes[0]!.trade,'Plumbing');
 assert.match(compareCad(g,{...g,marks:[m,...g.marks]}).changes[0]!.reason,/Ambiguous/);
});
test('distinct additions and removals',()=>{
 const r=compareCad(g,{...g,wallHandles:['W2'],marks:[]});
 assert.equal(r.changes.length,3);
});
