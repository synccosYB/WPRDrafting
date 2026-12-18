import test from 'node:test';
import assert from 'node:assert/strict';
import {alignSheets} from './sheet-alignment.ts';
import {proposePlumbing,verifyPlacement} from './plumbing-placement.ts';
import type {DraftingPin,Detection} from './ai-drafting.ts';

function setup() {
 const size={widthPoints:800,heightPoints:800};
 const rows='A,0,0,500,20\nB,100,0,500,220\nC,0,100,300,20\nD,100,100,300,220\nE,50,0,500,120\nF,0,50,400,20';
 const pin:DraftingPin={...size,baseRevision:0,mappingVersion:1,calibrationId:1,sourcePageId:'a',sourceVersion:1,
  checksum:'a',model:'test',release:'test',calibration:{sourcePageId:'a',sourceVersion:1,origin:{x:0,y:0},rotation:0,
    handedness:1,scale:2,status:'confirmed'},referenceScope:{fingerprint:'f',total:1,sheets:[{...size,id:'p',setId:'set',
      page:7,checksum:'b',storageKey:'key',label:'P-201',plumbingPlan:true}]},
  registration:{input:{rows,controls:3,verified:true,sourceId:'a',sheetId:'p',fingerprint:'f',
    symbols:'FD-1,30,40\nAD-1,60,70\nOutside,150,50'},label:'P-201',result:alignSheets(rows,size,size,2)}};
 const result:Detection={questions:[],fixtures:[],references:{selected:1,sheets:[{reference:'R1',label:'P-201',href:'/',sent:true,reviewed:true}]}};
 return {pin,result};
}
test('plumbing alone supplies exact inside centers, never extrapolated or unconfirmed placements',()=>{
 const {pin,result}=setup();
 proposePlumbing(pin,result,[]);
 assert.equal(result.fixtures.length,2);
 const f=result.fixtures[0]!;
 assert.equal(f.type,'Floor drain');
 assert.deepEqual(f.point,{x:420/800,y:80/800});
 assert.throws(()=>verifyPlacement(pin,result,f,false));
 verifyPlacement(pin,result,f,true);
 assert.throws(()=>verifyPlacement(pin,result,{...f,point:{x:.6,y:.6}},true));
});
test('existing and repeated proposals are not duplicated',()=>{
 const {pin,result}=setup();
 const objects=[{kind:'fixture' as const,id:'saved',discipline:'Plumbing' as const,points:[{x:840,y:160}]}];
 proposePlumbing(pin,result,objects);
 proposePlumbing(pin,result,objects);
 assert.equal(result.fixtures.length,1);
 assert.equal(result.fixtures[0]?.plumbingSymbol,1);
});
test('reject failed checks, changed reference, incomplete review, non-plumbing plans and advisory jobs',()=>{
 const changes:((s:ReturnType<typeof setup>)=>void)[]=[
  s=>s.pin.registration!.input.rows=s.pin.registration!.input.rows.replace('400,20','401.00001,20'),
  s=>s.pin.referenceScope!.fingerprint='new',
  s=>s.result.references!.sheets[0]!.reviewed=false,
  s=>s.pin.referenceScope!.sheets[0]!.plumbingPlan=false,
  s=>s.pin.agent='plan-analyst'
 ];
 for(const change of changes){const s=setup();change(s);proposePlumbing(s.pin,s.result,[]);assert.equal(s.result.fixtures.length,0);}
});
