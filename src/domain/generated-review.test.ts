import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decisionBlocker,generatedSnapshot,submissionBlocker} from './generated-review.ts';
import type {clarificationQueue} from './clarifications.ts';
import type {DraftPackage} from './trade-drawing.ts';

type Queue=ReturnType<typeof clarificationQueue>;
const queue=(n:Partial<Record<'ready'|'waiting'|'blocked',number>>&{deferred?:number}={}):Queue=>{
  const rows=(k=0)=>Array.from({length:k},()=>({})) as Queue['ready'];
  return {ready:rows(n.ready),waiting:rows(n.waiting),blocked:rows(n.blocked),answered:0,deferred:n.deferred??0};
};
const stage=(trade:string)=>({plan:{trade,sheetId:trade+'-1',svg:'<svg/>',dxf:'dxf',dimensionRows:[],devices:[],checks:[],routing:{name:trade,holds:[]}},
  connections:{roots:[],terminals:[],outside:[],source:''},services:[]});
const set=(over:object={})=>({drawings:['P','M','E','FP'].map(stage),checked:3,maxError:1.5,controls:[],revision:4,source:'A-101',sha:'s',
  heldRooms:0,candidates:0,unassigned:0,recognizedMarks:[],coordination:{contacts:[],moved:[],incomplete:false},...over}) as unknown as DraftPackage;

test('a floor is held until all sheets exist, controls pass and every question is settled',()=>{
  assert.equal(submissionBlocker(set(),queue()),null);
  assert.match(submissionBlocker(set({drawings:[stage('P'),null,stage('E'),null]}),queue())!,/Mechanical.*Sprinkler/);
  assert.match(submissionBlocker(set({maxError:2.001}),queue())!,/2 mm/);
  assert.match(submissionBlocker(set({checked:2}),queue())!,/2 mm/);
  assert.match(submissionBlocker(set(),queue({ready:32,deferred:1}))!,/33 open questions/);
  assert.match(submissionBlocker(set(),queue({waiting:1}))!,/1 wall opening is waiting/);
  assert.match(submissionBlocker(set(),queue({blocked:2}))!,/2 wall crossings have/);
});
test('only a floor where no plumbing was found can be sent without that sheet, with the reason on record',()=>{
  const dry=set({drawings:[null,stage('M'),stage('E'),stage('FP')]});
  assert.match(submissionBlocker(dry,queue())!,/Missing: Plumbing/);
  assert.equal(submissionBlocker(dry,queue(),'Storage only'),null);
  assert.match(submissionBlocker(dry,queue({ready:1}),'Storage only')!,/1 open question/);
  assert.match(submissionBlocker(set({drawings:[null,null,stage('E'),stage('FP')]}),queue(),'Storage only')!,/Missing: Mechanical/);
  assert.match(submissionBlocker(set({drawings:dry.drawings,recognizedMarks:[{trade:'P'}]}),queue(),'Storage only')!,/has plumbing/);
  assert.match(submissionBlocker(set(),queue(),'Storage only')!,/has plumbing/);
  const frozen=generatedSnapshot(dry,'f','Storage only');
  assert.equal(frozen.noPlumbing,'Storage only');
  assert.deepEqual(frozen.items[0],{name:'No plumbing on this floor',details:['Sender: Storage only']});
  assert.ok(!frozen.items.some(g=>g.name==='Plumbing'),'nobody is asked for the sheet again');
});
test('the snapshot keeps every sheet and open item, and approval needs a note for them',()=>{
  const frozen=generatedSnapshot(set(),'f');
  assert.deepEqual(frozen.sheets.map(s=>s.trade),['P','M','E','FP']);
  assert.ok(frozen.items.length);
  assert.match(decisionBlocker('approved','',5,true)!,/5 open review items/);
  assert.equal(decisionBlocker('approved','Checked on site',5,true),null);
  assert.equal(decisionBlocker('approved','',0,true),null);
  assert.match(decisionBlocker('approved','Checked on site',0,false)!,/newer version/);
  assert.equal(decisionBlocker('rejected','Move the riser',5,false),null);
  assert.match(decisionBlocker('rejected','',5,true)!,/reason/);
});
