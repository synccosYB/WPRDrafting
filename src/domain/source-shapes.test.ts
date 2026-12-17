import {measuredPrompt, refineCenters} from '../../apps/api/src/fixture-centers.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
test('source geometry supplies candidate centers only for center rules', () => {
  const bars = Array.from({length:7},(_,i):[number,number,number,number]=>[100+i*2,100,100+i*2,200]);
  assert.match(measuredPrompt('find',['midpoint'],bars,500,500,10), /"x":0.212,"y":0.3/);
  assert.equal(measuredPrompt('find',[],bars,500,500,10),'find');
  assert.equal(measuredPrompt('find',['center'],[],500,500,10),'find');
  const pt = (i:number):[number,number] => [250+12*Math.cos(i*Math.PI/16),250+16*Math.sin(i*Math.PI/16)];
  const oval = Array.from({length:32},(_,i):[number,number,number,number]=>[...pt(i),...pt((i+1)%32)]);
  oval.push([250,250,251,251]);
  assert.match(measuredPrompt('find',['center'],oval,500,500,10), /"x":0.5,"y":0.5/);
  const f = {type:'Toilet',box:{x:.4,y:.4,width:.2,height:.2},point:{x:.49,y:.49},uncertainty:'unclear'} as Parameters<typeof refineCenters>[0][number];
  refineCenters([f],oval,500,500,10);
  assert.equal(f.point.x,.49);
  f.uncertainty=null;
  refineCenters([f],oval,500,500,10);
  assert.equal(f.point.x,.5);
});