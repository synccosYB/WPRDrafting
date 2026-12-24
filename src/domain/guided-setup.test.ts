import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setupGuide} from './guided-setup.ts';
const plan={id:'a',name:'A.DWG'};
const sheet={number:'A1',id:'s',floor:'First',page:2,sha:'sha',layout:'Model'};
const floor={id:'f',name:'First',linkedSheet:'s'};
test('resume from project evidence without treating a PDF as a DWG',()=>{
 assert.equal(setupGuide([],[],[]).step,1);
 assert.equal(setupGuide([],[],[{...plan,name:'A.pdf'}]).step,2);
 assert.match(setupGuide([sheet],[],[plan]).href,/page=2/);
 assert.equal(setupGuide([sheet],[floor],[plan]).href,'?tab=drafting');
});
test('duplicate sources use one linked layout and incompatible links stop setup',()=>{
 const sheets=[sheet,{...sheet,id:'copy'}];
 assert.equal(setupGuide(sheets,[floor],[plan]).step,3);
 assert.equal(setupGuide(sheets,[floor,{...floor,id:'other',linkedSheet:'copy'}],[plan]).step,2);
});

test('unconfirmed sources reopen their own plan set and page even with multiple uploads',()=>{
 const step=setupGuide([{...sheet,setId:'actual',confirmedFloor:null}],[floor],[plan,{id:'actual',name:'A2.DWG'}]);
 assert.equal(step.href,'/plans?page=2&set=actual');
});
