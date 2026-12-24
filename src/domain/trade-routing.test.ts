import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Geometry} from './trade-drawing.ts';
import {drawTrade} from './trade-drawing.ts';
import {proposeRoutes} from './trade-routing.ts';

function fixture(trade:string,code:string):Geometry{
  return {layout:'test',mmPerPoint:10,skipped:0,walls:[],marks:[0,1].map(i=>({
    point:{x:100*i,y:100*i},trade,code,source:'synthetic',mode:'block',handle:'H'+i
  }))};
}
test('orthogonal drafts retain endpoints and withhold source approval',()=>{
  for(const [trade,code] of [['P','WC'],['M','SA'],['FP','SP']] as const){
    const g=fixture(trade,code);
    const result=proposeRoutes(g,trade);
    assert.equal(result.approved,false);
    assert.match(result.holds[0]!,/Missing/);
    if(trade==='M'){assert.equal(result.branches.length,0);continue;}
    const path=result.branches[0]!.points;
    assert.deepEqual(path[0],g.marks[0]!.point);
    assert.deepEqual(path.at(-1),g.marks[1]!.point);
    assert.ok(path.slice(1).every((p,i)=>p.x===path[i]!.x||p.y===path[i]!.y));
  }
});
test('alternate elbow avoids a wall and unavoidable crossings are exposed in both outputs',()=>{
  const g=fixture('FP','SP');
  g.walls.push([{x:-10,y:30},{x:20,y:30}]);
  assert.equal(proposeRoutes(g,'FP').conflicts,0);
  g.walls.push([{x:-100,y:60},{x:200,y:60}]);
  const result=drawTrade(g,3,{layout:'test',number:'A',sha:'a'})!;
  assert.equal(result.routing.conflicts,1);
  assert.match(result.dxf,/FP-ROUTE-CONFLICT/);
  assert.match(result.svg,/wall contacts/);
});
test('lighting requires a source panel and never uses data blocks',()=>{
  const g=fixture('E','LT');
  g.marks[0]!.code='IT';
  assert.equal(proposeRoutes(g,'E').branches.length,0);
  g.marks[0]!.code='PN';
  assert.equal(proposeRoutes(g,'E').branches.length,1);
  g.marks[0]!.mode='concept';
  assert.equal(proposeRoutes(g,'E').branches.length,0);
});
test('dryers and exhaust cannot join a supply run',()=>{
  const g=fixture('M','EX');
  g.marks[0]!.code='DB';
  assert.equal(proposeRoutes(g,'M').branches.length,0);
});

test('simulation detours around an interior uncertainty band without shifting endpoints',()=>{
  const g=fixture('P','WC');
  g.walls=[[{x:0.1,y:40},{x:0.1,y:60}]];
  const base=proposeRoutes(g,'P');
  assert.equal(base.branches[0]!.nearWallMm,1);
  const alt=proposeRoutes(g,'P',{}, {'P/inlet/H1':{xMm:1000,yMm:-1000}});
  const b=alt.branches[0]!;
  assert.equal(b.alternative,'Clear detour');
  assert.deepEqual(b.points[0],g.marks[0]!.point);
  assert.deepEqual(b.points.at(-1),g.marks[1]!.point);
  assert.equal(b.nearWallMm,undefined);
  assert.equal(alt.conflicts,0);
  assert.deepEqual(alt.applied,[]);
  assert.deepEqual(proposeRoutes(g,'P'),base);
});

test('simulation keeps a sealed wall on hold and cannot replace an accepted entry',()=>{
  const g=fixture('FP','SP');
  g.walls=[[{x:-100,y:50},{x:200,y:50}]];
  g.wallHandles=['W'];
  const key='FP/entry/H0/H1';
  const preview={[key]:{xMm:0,yMm:-500}};
  const sheet={layout:'test',number:'A',sha:'test'};
  const plan=drawTrade(g,3,sheet,{},0,preview)!;
  assert.match(plan.svg,/SIMULATION/);
  assert.match(plan.dxf,/SIMULATION/);
  assert.equal(plan.checks.length,1);
  assert.equal(plan.checks[0]!.contacts[0]!.wall,'W');
  assert.equal(plan.routing.approved,false);
  const saved={[key]:{xMm:500,yMm:-500,zMm:900,reference:'test'}};
  const actual=proposeRoutes(g,'FP',saved,preview);
  assert.deepEqual(actual,proposeRoutes(g,'FP',saved));
  assert.ok(actual.branches[0]!.points.some(p=>p.x===50&&p.y===50));
});

import {routeNetworks,selectedSource,sourceKey} from './trade-routing.ts';
import {sourceConnections} from './service-trace.ts';
test('source binding rejects duplicate identities even at separate insertions',()=>{
 const g=fixture('E','PN');
 g.marks[1]!.handle='H0';
 assert.equal(selectedSource(g.marks,g.marks[0]!.point,g.mmPerPoint),undefined);
});
test('a sole surviving source cannot hijack a prior assignment outside 2 mm',()=>{
 const g=fixture('E','LT');
 g.marks[0]!.code='PN';
 const key=sourceKey('E','H1');
 const route=(xMm:number)=>proposeRoutes(g,'E',{[key]:{xMm,yMm:0,zMm:0,reference:'QA'}});
 assert.equal(route(2).branches.length,1);
 const stale=route(2.001);
 assert.equal(stale.branches.length,0);
 assert.equal(stale.assignments[0]?.key,key);
 assert.ok(stale.holds.some(h=>h.includes('Reconfirm')));
});
test('terminal traces require upstream equipment and distinguish proposals',()=>{
 const g=fixture('E','LT');
 g.marks[0]!.code='PN';
 const read=()=>sourceConnections(g,{},[{trade:'E',networks:routeNetworks(g,'E')}]).find(r=>r.service==='E')!;
 assert.match(read().issues.join(' '),/transformer/);
 g.marks.push({...g.marks[0]!,point:{x:-100,y:0},handle:'T',code:'XF',design:true,mode:'concept'});
 assert.equal(read().chain,'PN H0 → XF T');
 assert.equal(read().proposed,true);
});
import {questions,clarificationQueue} from './clarifications.ts';
test('stale connections return to the clarification queue exactly once',()=>{
 const g=fixture('E','LT');
 g.marks[0]!.code='PN';
 const key=sourceKey('E','H1');
 const answers={[key]:{xMm:10,yMm:0,zMm:0,reference:'QA'}};
 const prompts=questions(g,answers);
 const q=clarificationQueue([...prompts,...prompts],{answers,canEdit:true,version:1,source:'qa'});
 assert.equal(q.ready.filter(p=>p.key===key&&p.staleSource).length,1);
 assert.equal(q.answered,0);
});
