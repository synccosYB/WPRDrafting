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

test('a cropped box cannot move a measured grate or supply an estimated fallback', () => {
  const bars:PlanLine[] = [44,46,48,50,52,54,56].map(x => [x,30,x,70]);
  const fixture = { type:'Floor drain', point:{x:0.51,y:0.5}, confidence:'high',room:'Parking',
    uncertainty:null, evidence:'grate', box:{x:0.48,y:0.2,width:0.10,height:0.6} } as const;
  refineCenters([fixture],bars,100,100,20);
  assert.deepEqual(fixture.point,{x:0.5,y:0.5});
  refineCenters([fixture],[],100,100,20);
  assert.equal(fixture.confidence,'low');
  assert.ok(fixture.uncertainty);
});

test('full bowl geometry is independent of evidence cropping and ambiguous pairs require review', () => {
  function oval(y:number):PlanLine[] {
    const pt = (i:number) => [50+9*Math.cos(i*Math.PI/12),y+6*Math.sin(i*Math.PI/12)] as const;
    const lines:PlanLine[] = Array.from({length:24},(_,i)=>[...pt(i),...pt(i+1)]);
    return [...lines,[49,y,51,y]];
  }
  const fixture = {type:'Toilet', point:{x:0.51,y:0.31},confidence:'high',room:'Bathroom',
    uncertainty:null,evidence:'bowl',box:{x:0.46,y:0.25,width:0.12,height:0.1}} as const;
  const lines=[...oval(30),...oval(70)];
  refineCenters([fixture],lines,100,100,20);
  assert.deepEqual(fixture.point,{x:0.5,y:0.3});
  const both={...fixture,box:{...fixture.box,height:0.5}};
  refineCenters([both],lines,100,100,20);
  assert.ok(both.uncertainty);
});
