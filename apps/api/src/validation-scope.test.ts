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

test('graphic-only scope is explicit, while all reported uncertainty survives parsing', () => {
  const single = fixtureInstructions(0);
  assert.match(single, /explicitly requests only graphical localization/);
  assert.match(single, /Record that limitation in evidence/);
  assert.match(single, /Never convert genuine uncertainty/);
  assert.match(single, /source measurement is missing or ambiguous, report uncertainty/);
  assert.doesNotMatch(fixtureInstructions(1), /not by itself uncertainty/);
  const f = { type:'Floor drain', room:'Utility', confidence:'high', evidence:'Visible symbol; installation details are deferred to the trade drawing.',
    uncertainty:null,box:{x:.2,y:.2,width:.1,height:.1},point:{x:.25,y:.25} };
  assert.equal(parseDetection({fixtures:[f],questions:[]}).fixtures[0]?.evidence, f.evidence);
  const uncertainty = 'The printed symbol midpoint is not resolved.';
  assert.equal(parseDetection({fixtures:[{...f,uncertainty}],questions:[]}).fixtures[0]?.uncertainty, uncertainty);
  assert.ok(parseDetection({fixtures:[{...f,room:null}],questions:[]}).fixtures[0]?.uncertainty);
  assert.ok(parseDetection({fixtures:[{...f,confidence:'low'}],questions:[]}).fixtures[0]?.uncertainty);
  assert.deepEqual(parseDetection({fixtures:[f],questions:['Which symbol is intended?']}).questions,['Which symbol is intended?']);
});
