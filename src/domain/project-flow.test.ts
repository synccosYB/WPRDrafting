import assert from 'node:assert/strict';
import test from 'node:test';
import {floorReview,projectFlow,type FlowDraft,type FlowFacts,type FlowFloor} from './project-flow.ts';

const sheet=(id:string)=>({id,number:'A-10'+id,floor:'FLOOR '+id,layout:'L'+id,sha:id.repeat(64),page:1,setId:'set',confirmedFloor:'FLOOR '+id});
const floor=(id:string,extra:Partial<FlowFloor>={}):FlowFloor=>({id:'f'+id,name:'Floor '+id,linkedSheet:id,detailsConfirmed:true,calibrated:true,number:null,reviewStatus:'draft',...extra});
const draft=(id:string,status:FlowDraft['status']='draft'):FlowDraft=>({sheetId:id,viewport:'V1',title:'Floor '+id,trades:['P','M','E','FP'],status,submissionId:status==='draft'?null:'s'+id});
const dwg:FlowFacts={projectId:'p',plans:[{id:'set',name:'A-101.dwg'}],sheets:[sheet('1'),sheet('2')],drafts:[]};
const pdf:FlowFacts={projectId:'p',plans:[{id:'set',name:'Arch.pdf'}],sheets:[],drafts:[]};
const next=(facts:FlowFacts,floors:FlowFloor[])=>projectFlow(facts,floors).next;

test('a project moves through the five steps in order',()=>{
  const floors=[floor('1'),floor('2')];
  assert.equal(next({...dwg,plans:[],sheets:[]},[]).text,'Add the plans');
  assert.equal(next(dwg,[]).step,'Plans');
  assert.equal(next(dwg,[floor('1'),floor('2',{detailsConfirmed:false})]).text,'Check the details of Floor 2');
  assert.equal(next(dwg,floors).text,'Generate the drawings');
  assert.match(next({...dwg,drafts:[draft('1')]},floors).why,/1 of 2 plans/);
  const steps=(a:FlowDraft['status'],b:FlowDraft['status'])=>projectFlow({...dwg,drafts:[draft('1',a),draft('2',b)]},floors);
  assert.match(steps('submitted','draft').next.text,/Check Floor 2 and send it/);
  assert.equal(steps('submitted','draft').next.href,'/projects/p?tab=review&sheet=2&viewport=V1');
  assert.equal(steps('submitted','approved').next.href,'/projects/p?tab=review&generated=s1');
  assert.equal(steps('approved','rejected').next.text,'Read the notes on Floor 2');
  assert.deepEqual(steps('approved','approved'),{next:{step:'Export',text:'Export the drawing set',why:'Every generated floor is approved.',href:'/projects/p?tab=export',button:'Export'},done:['Plans','Check floors','Generate','Review']});
});

test('PDF plans never send people to a page that cannot use them',()=>{
  const start=next(pdf,[]);
  assert.equal(start.text,'Add the architect’s DWG');
  assert.equal(start.other?.text,'Draw by hand from the PDF');
  assert.equal(next(pdf,[floor('1')]).text,'Draw Floor 1 by hand');
  assert.equal(next(pdf,[floor('1',{number:1})]).text,'Send Floor 1 for review');
  assert.equal(next(pdf,[floor('1',{number:1,reviewStatus:'approved'})]).step,'Export');
});

test('floors outside the DWG set do not hold up generation',()=>{
  const extra=floor('9',{linkedSheet:'pdf-page',detailsConfirmed:false});
  assert.equal(next(dwg,[floor('1'),floor('2'),extra]).step,'Generate');
});

test('generated drawings outrank a revision drawn by hand',()=>{
  const f=floor('1',{number:3,reviewStatus:'approved'});
  assert.equal(floorReview(f,[]).status,'approved');
  assert.equal(floorReview(f,[draft('1','submitted')]).status,'submitted');
  assert.equal(floorReview(floor('1'),[]).status,null);
});
