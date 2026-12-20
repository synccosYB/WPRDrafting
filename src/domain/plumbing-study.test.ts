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

import {sharedNetwork,verifyStudy} from './plumbing-study.ts';
test('exact 2 mm secondary check passes, over-limit and missing evidence remain open',()=>{
 const prev={version:3,source:'s',controls:data,detection:{sha:'a',original:data,placed:2,flags:{},unmatched:[]}};
 const hit={level:'F11',kind:'WC',point:{x:0,y:0},handle:'ab',method:'Rails',reason:'',check:{x:2,y:0}};
 const verified=verifyStudy(prev,[hit],'a');
 assert.equal(verified.detection!.checks!['A']!.review,false);
 assert.equal(verified.detection!.checks!['B']!.review,true);
 assert.equal(verifyStudy(prev,[{...hit,check:{x:2.001,y:0}}],'a').detection!.checks!['A']!.review,true);
 assert.throws(()=>verifyStudy(prev,[hit],'b'));
});
test('common runs have a single invert and separate stacks still conflict',()=>{
 const n=sharedNetwork(proposePlumbing(data+'\nWC C F11 cc 400 200 S').routes);
 assert.ok(n.sections.some(e=>e.ids.length>1));
 for(const s of n.sections.filter(e=>e.system==='Waste'))
  assert.ok(Math.abs(s.za-s.zb-Math.hypot(s.a.x-s.b.x,s.a.y-s.b.y)*.02)<1e-6);
 const duplicate=sharedNetwork(proposePlumbing(data+'\nStack T 1000 500\nWC D F11 dd 0 0 T').routes);
 assert.ok(duplicate.conflicts.length>0);
});

import {kitchenNetwork} from './plumbing-study.ts';
test('DW links require a unique local verified sink and replace direct riser runs',()=>{
 const src=data+'\nDW D F12 cd 350 0 S';
 const checks={B:{method:'Basin',review:false,error:2},D:{method:'Lettering only',review:true,error:null}};
 const solve=(input:string)=>kitchenNetwork(proposePlumbing(input).routes,checks);
 const n=solve(src);
 assert.equal(n.links[0]?.sink,'B');
 assert.equal(n.links[0]?.span,350);
 assert.ok(!n.runs.some(r=>r.id==='D'));
 assert.equal(solve(src.replace('DW D F12','DW D F11')).links[0]?.sink,null);
 assert.equal(solve(src+'\nSink E F12 cd 350 250 S').links[0]?.sink,null);
 checks.B.error=2.001;
 assert.equal(solve(src).links[0]?.sink,null);
});
