import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Sheet} from './architecture.ts';
import {viewMatcher} from './view-match.ts';

const sheet=(id:string,floor='Floor 1'):Sheet=>({id,setId:'set',number:id,floor,layout:id,sha:'a'.repeat(64),page:1,confirmedFloor:floor} as Sheet);
const floor=(id:string,name:string,linkedSheet:string|null)=>({id,name,linkedSheet});

test('one view on a linked sheet is drawn for its floor',()=>{
  const m=viewMatcher([floor('f1','Floor 1','A')]);
  const [row]=m.match(sheet('A'),[{viewport:'V1',title:'FIRST FLOOR PLAN',primary:true}]);
  assert.equal(row?.reason,undefined);
  assert.equal(row?.floor?.id,'f1');
  assert.ok(m.covered.has('f1'));
});
test('a shared sheet splits its views by title',()=>{
  const m=viewMatcher([floor('f1','Floor 1','A'),floor('f2','Floor 2','A')]);
  const rows=m.match(sheet('A'),[{viewport:'V1',title:'FLOOR 1'},{viewport:'V2',title:'FLOOR 2'}]);
  assert.deepEqual(rows.map(r=>r.floor?.id),['f1','f2']);
  assert.deepEqual(rows.map(r=>r.primary),[true,false]);
});
test('views without a title, a unique viewport or a free floor say why',()=>{
  const m=viewMatcher([floor('f1','Floor 1','A'),floor('f2','Floor 2','B')]);
  const reasons=m.match(sheet('A'),[{viewport:'V1'},{viewport:'V2',title:'FLOOR 2'},{title:'FLOOR 3'}]).map(r=>r.reason);
  assert.match(reasons[0]!,/Unidentified view/);
  assert.match(reasons[1]!,/Another source/);
  assert.match(reasons[2]!,/unique viewport/);
});
