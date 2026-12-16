import assert from 'node:assert/strict';
import test from 'node:test';
import { alignGrid } from './grid-alignment.ts';
import { fromPrintedScale } from './calibration.ts';
const refSource={sourcePageId:'ref',sourceVersion:1,widthPoints:300,heightPoints:300};
const target={...refSource,sourcePageId:'target'};
const ref=fromPrintedScale({...refSource,sheetAnchor:{x:10,y:10},worldAnchor:{x:0,y:0},rotation:0,handedness:-1},48,'confirmed');
const matches=[{reference:{x:10,y:10},target:{x:20,y:30}},{reference:{x:110,y:10},target:{x:120,y:30}},{reference:{x:10,y:110},target:{x:20,y:130}}];
test('matches independent building points at native scale',()=>{
  const r=alignGrid(ref,refSource,target,matches,48);
  assert.equal(r.verification.passed,true);
  assert.ok(r.errorsMm.every(e=>e<0.02));
  assert.equal(r.transform.scale,ref.scale);
});
test('rejects third point errors, scale disagreement and collinear points',()=>{
  assert.equal(alignGrid(ref,refSource,target,[...matches.slice(0,2),{...matches[2]!,target:{x:21,y:130}}],48).verification.passed,false);
  assert.equal(alignGrid(ref,refSource,target,matches,50).verification.passed,false);
  assert.throws(()=>alignGrid(ref,refSource,target,[...matches.slice(0,2),{reference:{x:200,y:10},target:{x:210,y:30}}]),/non-collinear/);
});
