import {test} from 'node:test';
import assert from 'node:assert/strict';
import {namedFixture,reconcileSymbols,type SymbolInput} from './symbol-recognition.ts';
import type {Geometry} from './trade-drawing.ts';

test('DWG keeps priority within 2 mm and only confirmed native anchors enter the physical schedule',()=>{
  const g:Geometry={layout:'A',mmPerPoint:2,walls:[],skipped:0,
    marks:[{point:{x:0,y:0},trade:'P',source:'sink',handle:'A',code:'SK',mode:'block'}]};
  const codes=['SK','SA','LT','SP','SK','LT'];
  const data:SymbolInput={types:codes.map(name=>({layer:'A',name,image:''})),overflow:0,
    symbols:codes.map((_,kind)=>({kind,handle:String(kind),point:{x:kind*10+1,y:0}}))};
  Object.assign(data.symbols[4]!,{source:'vector',error:2.001});
  Object.assign(data.symbols[5]!,{source:'raster',error:null});
  const report=reconcileSymbols(g,data,codes.map((code,i)=>({id:String(i),code,certainty:'clear'})),
    [1,4,5].map(i=>({handle:String(i),version:1,code:codes[i]!})),'pin','succeeded');
  assert.equal(report.rows.find(r=>r.handle==='0')?.status,'Duplicate');
  assert.deepEqual(g.marks.map(m=>m.trade),['P','M','E','FP']);
  assert.deepEqual(g.marks.filter(m=>m.mode==='block').map(m=>m.handle),['A','1']);
  assert.equal(report.rows.filter(r=>r.held).length,2);
});

test('a DWG block that names its fixture needs no AI reading, and a reading or review still wins',()=>{
  const name='Drain-Trench_MultiDrain_EconoDrain-4 - Drain-Trench_MultiDrain_EconoDrain-4-2802807-1ST FLOOR';
  const run=(items:Parameters<typeof reconcileSymbols>[2]=[],code='',layer='Q-SPCQ')=>{
    const g:Geometry={layout:'A',mmPerPoint:2,walls:[],skipped:0,marks:[]};
    const report=reconcileSymbols(g,{types:[{layer,name,image:''}],overflow:0,symbols:[{kind:0,handle:'1A45',point:{x:179,y:1043}}]},
      items,code?[{handle:'1A45',version:1,code}]:[],'pin','available');
    return {marks:g.marks.map(m=>[m.trade,m.code,m.mode]),status:report.rows[0]?.status,pending:report.pending};
  };
  assert.deepEqual(run(),{marks:[['P','DR','concept']],status:'Suggested',pending:1});
  assert.deepEqual(run([{id:'0',code:'UNKNOWN',certainty:'unknown'}]).marks,[]);
  assert.deepEqual(run([],'IGNORE').marks,[]);
  assert.equal(run([],'','M-EQPM').status,'Check type');
  assert.deepEqual(['Toilet-Wall_1','LAVATORY 24','Drainage Board','Pipe drain valve','Table'].map(namedFixture),['WC','SK',undefined,undefined,undefined]);
});
