import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Geometry} from './trade-drawing.ts';
import {drawTrade} from './trade-drawing.ts';
import {questions,validateDecision} from './clarifications.ts';

const sheet={number:'A',layout:'L',sha:'test'};
const g:Geometry={layout:'L',skipped:0,mmPerPoint:10,
  walls:[[{x:0,y:0.1},{x:10,y:0.1}]],wallHandles:['W'],
  marks:[0,100].map(i=>({point:{x:i,y:0},handle:'F'+i,trade:'P',source:'test',mode:'block',code:'WC'}))};
const decision={xMm:30,yMm:-1,zMm:400,reference:'QA'};
test('inlet revision changes geometry and schedule, preserves the source and can be reopened',()=>{
  const baseline=drawTrade(g,0,sheet)!;
  const q=questions(g)[0]!;
  assert.equal(q.key,'P/inlet/F0');
  assert.ok(validateDecision(q,{...decision,reference:' '},g));
  const answer={...decision,yMm:0};
  assert.equal(validateDecision(q,answer,g),null);
  const after=drawTrade(g,0,sheet,{[q.key]:answer},1)!;
  assert.notEqual(after.svg,baseline.svg);
  assert.notEqual(after.dxf,baseline.dxf);
  assert.equal(after.routing.branches[0]!.points[0]!.x,3);
  assert.equal(after.fabrication!.pipes[0]!.spanMm,970);
  assert.equal(after.fabrication!.approved,false);
  assert.equal(g.marks[0]!.point.x,0);
  assert.deepEqual(drawTrade(g,0,sheet,{},2),baseline);
});
test('entry evidence is bound to the correct wall within 2 mm and preserves the hold',()=>{
  const layout:Geometry={...g,walls:[[{x:50,y:-500},{x:50,y:500}]],
    marks:g.marks.map(m=>({...m,trade:'FP',code:'SP'}))};
  const q=questions(layout)[0]!;
  assert.deepEqual(q.walls,['W']);
  const answer={...decision,xMm:500,yMm:-40};
  assert.ok(validateDecision(q,{...answer,xMm:503},layout));
  assert.equal(validateDecision(q,answer,layout),null);
  const result=drawTrade(layout,3,sheet,{[q.key]:answer},1)!;
  assert.ok(result.routing.branches[0]!.points.some(p=>p.x===50&&p.y===4));
  assert.equal(result.routing.approved,false);
  assert.ok(result.checks.length);
});
