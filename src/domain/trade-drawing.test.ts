import {test} from 'node:test';
import assert from 'node:assert/strict';
import {drawTrade,trades} from './trade-drawing.ts';
import type {Geometry} from './trade-drawing.ts';
const sheet={layout:'First',sha:'f'.repeat(64),number:'A-1'};
const data:Geometry={layout:sheet.layout,mmPerPoint:10,walls:[[{x:1,y:2},{x:3,y:4}]],skipped:0,
  marks:trades.map((trade,i)=>({trade,code:['SK','SA','LT','SP'][i]!,point:{x:2,y:3},handle:'H'+i,source:'<script>',mode:i?'concept':'block'}))};
test('discipline drawings share source linework and isolate proposed layers',()=>{
  trades.forEach((trade,i)=>{
    const result=drawTrade(data,i,sheet)!;
    assert.equal(result.marks.length,1);
    assert.equal(result.marks[0]?.handle,'H'+i);
    assert.ok(result.dxf.includes(trade+(i?'-CONCEPT-':'-BLOCK-')));
    assert.ok(result.dxf.includes('A-WALL-REF\n10\n10\n20\n-20\n11\n30\n21\n-40'));
    assert.ok(!result.svg.includes('<script>'));
    assert.match(result.svg,/2 mm checks pending/);
    assert.deepEqual(result,drawTrade(data,i,sheet));
  });
});
test('missing evidence produces no sheet and mixed layouts fail',()=>{
  assert.equal(drawTrade({...data,marks:[]},1,sheet),null);
  assert.throws(()=>drawTrade(data,0,{...sheet,layout:'Other'}));
});
