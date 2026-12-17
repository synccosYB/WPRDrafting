import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureInstructions, parseDetection } from './ai-provider.ts';

test('single-sheet prompts do not demand absent references and preserve uncertainty', () => {
  assert.match(fixtureInstructions(0), /No reference images/);
  assert.doesNotMatch(fixtureInstructions(0), /Cross-check these candidates/);
  assert.match(fixtureInstructions(1), /Cross-check these candidates/);
  const f = { type:'Toilet', room:'Bath', confidence:'medium', evidence:'Visible bowl', uncertainty:null,
    box:{x:0.2,y:0.2,width:0.1,height:0.1}, point:{x:0.25,y:0.25} };
  assert.ok(parseDetection({fixtures:[f],questions:[]}).fixtures[0]?.uncertainty);
  assert.throws(() => parseDetection({fixtures:[{...f,point:{x:0.7,y:0.7}}],questions:[]}));
});
