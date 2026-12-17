import test from 'node:test';
import assert from 'node:assert/strict';
import { refineCenters } from './fixture-centers.ts';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';

test('only a unique trench in the evidence box can refine a point', () => {
  const fixture = { type: 'Floor drain', point: {x:0.51,y:0.51}, confidence: 'high', room: null,
    uncertainty: null, evidence:'grate', box:{x:0.4,y:0.2,width:0.2,height:0.6} } as const;
  const bars = (x:number): PlanLine[] => [0,2,4,6,8].map(i => [x+i,30,x+i,70]);
  refineCenters([fixture], bars(46),100,100,20);
  assert.deepEqual(fixture.point,{x:0.5,y:0.5});
  refineCenters([fixture], [...bars(40), ...bars(52)],100,100,20);
  assert.deepEqual(fixture.point,{x:0.5,y:0.5});
});
