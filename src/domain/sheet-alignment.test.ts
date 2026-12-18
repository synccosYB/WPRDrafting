import assert from 'node:assert/strict';
import test from 'node:test';
import { alignSheets,transferPoint,mapSymbols } from './sheet-alignment.ts';
const size={widthPoints:800,heightPoints:800};
const rows=['A,0,0,500,20','B,100,0,500,220','C,0,100,300,20','D,100,100,300,220','E,50,0,500,120','F,0,50,400,20'];
const run=(data=rows)=>alignSheets(data.join('\n'),size,size,2);
test('rotate, scale and translate from three controls with separate checks',()=>{
 const result=run();
 assert.ok(result.passed);
 assert.deepEqual(transferPoint('30','40',result),{x:420,y:80});
 assert.throws(()=>transferPoint('799','799',result));
});
test('use raw max, not rounded errors or RMS, and never refit checks',()=>{
 const data=rows.slice(0,5);
 assert.ok(run([...data,'F,0,50,401,20']).passed);
 const fail=run([...data,'F,0,50,401.00001,20']);
 assert.equal(fail.passed,false);
 assert.deepEqual(fail.transform,run().transform);
 assert.throws(()=>transferPoint('30','40',fail));
});
test('reject repeated, missing, out-of-page and collinear landmarks',()=>{
 for(const row of ['F,0,0,500,20','E,0,50,400,20','F,801,50,400,20','F,,50,400,20','F,75,50,400,170'])
   assert.throws(()=>run([...rows.slice(0,5),row]));
 assert.throws(()=>run(rows.slice(0,5)));
});
test('flag extrapolation and suppress all transfers on failed checks',()=>{
 const symbols='Inside,40,40\nOutside,125,50';
 assert.deepEqual(mapSymbols(symbols,run()).map(r=>r.inside),[true,false]);
 assert.deepEqual(mapSymbols(symbols,run([...rows.slice(0,5),'F,0,50,402,20'])),[]);
});
test('expanded fit still reserves three or more held-out landmarks',()=>{
 const seven=rows.concat('G,20,70,360,60').join('\n');
 assert.ok(alignSheets(seven,size,size,2,4).passed);
 assert.throws(()=>alignSheets(seven,size,size,2,5));
 assert.throws(()=>alignSheets(seven,size,size,2,2));
});
