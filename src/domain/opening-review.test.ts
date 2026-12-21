import {test} from 'node:test';
import assert from 'node:assert/strict';
import {questions,openingDecision} from './clarifications.ts';
import {drawTrade,type Geometry} from './trade-drawing.ts';
import {openingRoute,type Decision} from './trade-routing.ts';

for(const trade of ['E','FP'])test(trade+' opening requires independent evidence and releases only the reviewed contact',()=>{
  const g:Geometry={layout:'L',mmPerPoint:10,skipped:0,walls:[[{x:-100,y:50},{x:200,y:50}]],wallHandles:['W'],
    marks:[0,100].map((x,i)=>({point:{x,y:x},trade,handle:'A'+i,mode:i?'concept':'block',source:i?'REFUSE':'source',code:trade==='E'?(i?'LT':'PN'):'SP'}))};
  const q=questions(g)[0]!;
  const {wall,xMm,yMm}=openingRoute(g,trade,q.key)!;
  const sub={action:'submit' as const,wall,xMm,yMm,zMm:2222,reference:'QA only'};
  const review={action:'approve' as const,engineer:'Test engineer',reason:'QA only'};
  const draw=(d?:Decision)=>drawTrade(g,trade==='E'?2:3,{number:'A',layout:'L',sha:'test'},d?{[q.key]:d}:{})!;
  const pending=openingDecision(q,g,undefined,'author',sub);
  if(typeof pending==='string')assert.fail(pending);
  assert.equal(typeof openingDecision(q,g,pending,'author',review),'string');
  assert.equal(typeof openingDecision(q,g,pending,'reviewer',{...review,reason:' '}),'string');
  assert.equal(typeof openingDecision(q,g,undefined,'author',{...sub,xMm:xMm+2.01}),'string');
  assert.equal(typeof openingDecision(q,g,undefined,'author',{...sub,wall:'wrong'}),'string');
  const accepted=openingDecision(q,g,pending,'reviewer',review);
  const rejected=openingDecision(q,g,pending,'reviewer',{...review,action:'reject'});
  if(typeof accepted==='string'||typeof rejected==='string')assert.fail('Unexpected rejection');
  assert.equal(typeof openingDecision(q,g,rejected,'reviewer',review),'string');
  const original=draw(),plans=[original,draw(pending),draw(accepted),draw(rejected)];
  assert.deepEqual(plans.map(v=>v.checks.length),[1,1,0,1]);
  assert.ok(plans.every(v=>!v.routing.approved));
  for(const ext of ['svg','dxf'] as const){
    assert.equal(new Set(plans.map(v=>v[ext])).size,4);
    assert.match(plans[2]![ext],/OPENING APPROVED/);
    assert.match(plans[3]![ext],/REJECTED/);
  }
  assert.deepEqual(draw(),original);
  assert.equal(draw({...accepted,xMm:xMm+2.01}).checks.length,1);
  g.wallHandles=['changed'];
  assert.equal(draw(accepted).checks.length,1);
});
