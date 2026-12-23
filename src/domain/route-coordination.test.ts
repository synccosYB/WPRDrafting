import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerContacts} from './route-coordination.ts';

function line(trade:'P'|'E',from:string,x:number,y:number,u:number,v:number,id:string=trade){
  return {trade,id,b:{from,to:'end',points:[{x,y},{x:u,y:v}],crossings:[],coordinationHold:false}};
}
function grid(n:number){
  return Array.from({length:n},(_,i)=>[line('P','p'+i,0,i*10,10*n,i*10),
    line('E','e'+i,i*10,0,i*10,10*n)]).flat();
}
test('all crossings remain visible after the former 500-marker ceiling',()=>{
  const runs=grid(25);
  const result=registerContacts(runs,1);
  assert.equal(result.incomplete,false);
  assert.equal(result.contacts.length,625);
  assert.equal(new Set(result.contacts.map(c=>c.key)).size,625);
  assert.ok(runs.every(r=>r.b.coordinationHold));
});
test('merge shared trunk markers across cells, retaining distinct services and the exact 2 mm boundary',()=>{
  const runs=[line('E','wire',-5,0,5,0),line('P','one',-1,-4,-1,4),
    line('P','two',1,-4,1,4),line('P','hot',1,-4,1,4,'P-HW'),
    line('P','near',7,0,10,0),line('P','far',7.001,0,10,0)];
  const result=registerContacts(runs,1);
  assert.equal(result.contacts.length,3);
  assert.equal(result.contacts[0]?.paths.length,3);
  assert.ok(runs[4]?.b.coordinationHold);
  assert.equal(runs[5]?.b.coordinationHold,false);
});
test('very dense views return an explicit incomplete result',()=>{
  assert.equal(registerContacts(grid(101),1).incomplete,true);
});
