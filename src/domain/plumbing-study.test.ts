import test from 'node:test';
import assert from 'node:assert/strict';
import {proposePlumbing} from './plumbing-study.ts';
const data='Basis 2 300 2400 2600\nFloor F11 0\nFloor F12 3000\nStack S 1000 500\nWC A F11 ab 0 0 S\nSink B F12 cd 0 0 S';
test('shared stack, falls and level offsets remain proposal data',()=>{
  const {routes}=proposePlumbing(data);
  assert.equal(routes[0]!.to,-330);
  assert.equal(routes[1]!.to,2670);
  assert.equal(routes[0]!.systems.includes('Hot'),false);
  assert.deepEqual(routes[0]!.path.at(-1),routes[1]!.path.at(-1));
  assert.throws(()=>proposePlumbing(data.replace('Stack S','Stack T')));
  assert.throws(()=>proposePlumbing(data.replace('Basis 2','Basis -2')));
});
import { coordinateBranches,locateFixtures } from './plumbing-study.ts';
test('match by level, handle and type, never approve a displacement beyond 2 mm',()=>{
 const input={source:'s',version:1,controls:data};
 const found=locateFixtures(input,[{handle:'ab',kind:'WC',level:'F11',point:{x:3,y:0},reason:'Bowl'}],'sha');
 assert.equal(found.detection?.placed,1);
 assert.match(found.detection!.flags['A']!,/Over 2 mm/);
 assert.match(found.detection!.flags['B']!,/Manual allowance/);
 const routes=proposePlumbing(found.controls).routes;
 const runs=coordinateBranches(routes);
 assert.equal(runs.length,7);
 assert.equal(runs[0]!.path[0]!.x,3);
 assert.equal(found.detection?.original,data);
 assert.ok(Math.abs(runs[0]!.grade-.02)<1e-9);
});
