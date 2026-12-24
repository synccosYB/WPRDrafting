import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Geometry} from './trade-drawing.ts';
import {coordinateRoutes,registerContacts} from './route-coordination.ts';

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
test('214 runs retain every crossing across blocks and preserve QA isolation',()=>{
  const runs=grid(107);
  const preview=registerContacts(runs,1,false);
  assert.ok(runs.every(r=>!r.b.coordinationHold));
  const result=registerContacts(runs,1);
  assert.equal(result.incomplete,false);
  assert.equal(result.contacts.length,107*107);
  assert.equal(new Set(result.contacts.map(c=>JSON.stringify(c.point))).size,107*107);
  assert.deepEqual(result.contacts,preview.contacts);
  assert.ok(runs.every(r=>r.b.coordinationHold));
});
test('shared trunks spanning blocks merge at 2 mm and retain every path',()=>{
  const runs=[line('E','wire',-10,0,10,0),...Array.from({length:256},(_,i)=>{
    const x=i<127?0:2;
    return line('P','pipe'+i,x,-5,x,5);
  }),line('P','outside',2.001,-5,2.001,5)];
  const result=registerContacts(runs,1);
  assert.equal(result.contacts.length,2);
  assert.equal(result.contacts[0]?.paths.length,257);
});
test('excessive unique contact loads remain incomplete',()=>{
  assert.equal(registerContacts(grid(224),1).incomplete,true);
});
test('coordinate four trades deterministically while preserving terminal coordinates',()=>{
  const g:Geometry={layout:'QA',mmPerPoint:1,skipped:0,walls:[],marks:[]};
  for(const [trade,root,code,x,y,u,v] of [
    ['P','WS','WC',0,200,1000,200],['M','AH','SA',0,800,1000,800],
    ['E','PN','LT',300,0,300,1000],['FP','FR','SP',700,0,700,1000]
  ] as const){
    g.marks.push({trade,code:root,point:{x,y},mode:'block',handle:root,source:'QA'},
      {trade,code,point:{x:u,y:v},mode:'concept',handle:code,source:'QA'});
  }
  const copy=structuredClone(g);
  const result=coordinateRoutes(g);
  assert.deepEqual(g,copy);
  assert.deepEqual(coordinateRoutes(g),result);
  assert.equal(result.summary.before,4);
  assert.equal(result.summary.incomplete,false);
  assert.equal(result.summary.contacts.length,0);
  assert.ok(result.summary.moved.length>0);
  assert.equal(new Set(result.summary.moved).size,result.summary.moved.length);
  for(const sheet of result.sheets){
    const branch=sheet.networks[0]!.route.branches[0]!;
    assert.deepEqual(branch.points[0],g.marks.find(m=>m.handle===branch.from)!.point);
    assert.deepEqual(branch.points.at(-1),g.marks.find(m=>m.handle===branch.to)!.point);
    assert.ok(!branch.coordinationHold);
  }
});
