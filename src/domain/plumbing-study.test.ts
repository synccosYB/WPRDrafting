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