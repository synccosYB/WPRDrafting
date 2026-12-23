import assert from 'node:assert/strict';
import test from 'node:test';
import type { DraftingPin, FixtureSuggestion } from './ai-drafting.ts';
import { scanFloor, verifyAutoEdits, withinFixtureTolerance } from './auto-fixtures.ts';

const pin:DraftingPin={auto:true,cad:{sha:'source',layout:'A-115'},sourcePageId:'sheet',sourceVersion:1,
  baseRevision:1,calibrationId:1,mappingVersion:1,checksum:'sheet',widthPoints:100,heightPoints:100,
  model:'test',release:'test',calibration:{sourcePageId:'sheet',sourceVersion:1,scale:10,rotation:0,
  handedness:-1,status:'confirmed',origin:{x:0,y:0}}};
const hit={layout:'A-115',handle:'A',kind:'WC',point:{x:10,y:10},check:{x:10.2,y:10},method:'Bowl',reason:'Arc'};
const ai:FixtureSuggestion={type:'Toilet',point:{x:.101,y:.1},room:null,confidence:'high',
  box:{x:.09,y:.09,width:.03,height:.03},evidence:'symbol',uncertainty:null};
const saved={id:'saved',kind:'fixture' as const,discipline:'Plumbing' as const,points:[{x:100,y:-100}]};

test('DWG first, layout scoped, multiple symbols per block, deduplicated AI gaps and reruns',()=>{
  const scan=scanFloor(pin,[hit,hit,{...hit,layout:'wrong',handle:'X',point:{x:50,y:50}},
    {...hit,kind:'DW',point:{x:35,y:50},check:null}],[]);
  assert.deepEqual(scan.covered.map(x=>x.type),['Toilet','Dishwasher']);
  const gap={...ai,point:{x:.8,y:.8},box:{x:.79,y:.79,width:.02,height:.02}};
  const output=scan.merge({fixtures:[ai,gap,gap],questions:[]});
  assert.deepEqual(output.fixtures.map(f=>[f.origin,f.verified]),[['DWG',true],['DWG',false],['AI',false]]);
  assert.equal(output.auto?.skipped,2);
  assert.equal(scanFloor(pin,[hit],[saved]).merge({fixtures:[ai],questions:[]}).fixtures.length,0);
});
test('independent check fails above 2 mm or absent and never approves dryer or lettering',()=>{
  assert.equal(withinFixtureTolerance({x:0,y:0},{x:2,y:0}),true);
  for(const row of [{...hit,check:{x:10.201,y:10}},{...hit,check:null},{...hit,method:'Dryer footprint'}])
    assert.equal(scanFloor(pin,[row],[]).merge({fixtures:[],questions:[]}).fixtures[0]?.verified,false);
});
test('reject staged duplicates, movement and duplicate pending objects at commit',()=>{
  verifyAutoEdits([saved],[saved]);
  assert.throws(()=>verifyAutoEdits([saved,{...saved,id:'second'}],[saved]));
  assert.throws(()=>verifyAutoEdits([{...saved,points:[{x:103,y:-100}]}],[saved]));
});

test('AI confidence alone never passes and vector checks must be within tolerance',()=>{
  const aiOutput={fixtures:[ai],questions:[]};
  const check=(x:number)=>scanFloor(pin,[],[]).merge(aiOutput,false,{fixtures:[{...ai,point:{x,y:.1}}],questions:[]});
  assert.equal(check(.102).fixtures[0]?.verified,true);
  assert.equal(check(.104).fixtures[0]?.verified,false);
  assert.equal(scanFloor(pin,[],[]).merge(aiOutput).fixtures[0]?.verified,false);
});

test('shared sheets require a floor area and filter before CAD grouping and after AI',()=>{
  const shared={...pin,sharedSheet:true};
  assert.throws(()=>scanFloor(shared,[hit],[]),/shared sheet/);
  const lower={...shared,area:{left:0,top:.5,right:1,bottom:1}};
  const other={...hit,point:{x:10,y:80},check:{x:10,y:80}};
  const scan=scanFloor(lower,[hit,other],[]);
  assert.equal(scan.covered.length,1);
  assert.equal(scan.covered[0]?.point.y,.8);
  const result=scan.merge({fixtures:[ai],questions:[]});
  assert.equal(result.fixtures.length,1);
  assert.equal(result.fixtures[0]?.verified,true);
});
