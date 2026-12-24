import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fromPrintedScale} from './calibration.ts';
import {checkpointError,checkpointPasses} from './plan-acceptance.ts';

test('printed 1:100 checkpoints preserve the strict 2 mm boundary',()=>{
  const origin={x:0,y:0};
  const transform=fromPrintedScale({sourcePageId:'QA',sourceVersion:1,
    sheetAnchor:origin,worldAnchor:origin,rotation:0,handedness:-1},100,'confirmed');
  const error=(x:number)=>checkpointError({kind:'point',reference:'QA',
    sheet:{x:144,y:72},expected:{x,y:-2540}},transform);
  assert.equal(error(5082),2);
  assert.ok(checkpointPasses(error(5082)));
  assert.ok(!checkpointPasses(error(5082.0001)));
});
