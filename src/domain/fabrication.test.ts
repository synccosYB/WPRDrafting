import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copperReview,splitRun} from './fabrication.ts';
import {proposeRoutes} from './trade-routing.ts';
import type {Geometry} from './trade-drawing.ts';

const g:Geometry={layout:'A',mmPerPoint:10,skipped:0,
 walls:[[{x:50,y:-40},{x:50,y:40}],[{x:0,y:-100},{x:100,y:-100}],[{x:0,y:100},{x:100,y:100}]],
 marks:[0,100].map(x=>({trade:'P',code:'WC',mode:'block',point:{x,y:0},handle:'F'+x,source:'test'}))};
test('a multi-bend detour retains both terminals and an enclosed terminal stays on hold',()=>{
  const r=proposeRoutes(g,'P');
  assert.equal(r.conflicts,0);
  assert.ok(r.branches[0]!.points.length>=4);
  assert.deepEqual(r.branches[0]!.points.at(-1),g.marks[1]!.point);
  const box=[{x:-20,y:-20},{x:20,y:-20},{x:20,y:20},{x:-20,y:20}];
  const trapped=proposeRoutes({...g,walls:box.map((p,i)=>[p,box[(i+1)%4]!])},'P');
  assert.ok(trapped.conflicts>0);
  assert.equal(trapped.approved,false);
});
test('level copper and sloped underground no-hub use separate services',()=>{
  const review=copperReview(proposeRoutes(g,'P'),10);
  assert.ok(review.fittings.some(f=>f.kind==='90 elbow'));
  assert.equal(review.profile.palette,'Copper');
  assert.equal(review.approved,false);
  assert.ok(review.pipes.every(p=>p.cutLengthMm===null));
  assert.equal(splitRun('cold',9600).dropMm,0);
  const dwv=splitRun('underground',9600);
  assert.equal(dwv.dropMm,100);
  assert.equal(dwv.couplings,3);
  assert.ok(dwv.pieces.every(p=>p<=3048));
  assert.throws(()=>splitRun('cold',-1));
});
test('shared spans count once and a branch vertex produces one tee',()=>{
  const r=proposeRoutes(g,'P');
  r.branches=[{from:'A',to:'B',points:[{x:0,y:0},{x:6,y:0}],crossings:[]},
    {from:'A',to:'C',points:[{x:0,y:0},{x:3,y:0},{x:3,y:4}],crossings:[{x:1,y:0}]}];
  const result=copperReview(r,10);
  assert.equal(result.pipes.reduce((s,p)=>s+p.spanMm,0),100);
  assert.equal(result.fittings[0]?.kind,'Tee');
  assert.ok(result.pipes[0]?.wallHold);
});