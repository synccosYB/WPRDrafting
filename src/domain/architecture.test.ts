import { test } from 'node:test';
import assert from 'node:assert/strict';
import { architectural,assess } from './architecture.ts';
const sheet={id:'a',page:1,layout:'Layout1',sha:'a'.repeat(64),number:'A-101.00',floor:'1ST FLOOR'};
test('only architectural DWG floor sources qualify',()=>{
  for(const [number,name,sha,purpose,allowed] of [
    ['A-101.00','809 Bergen St-01- ARCHITECTURAL - Sheet - A-101 - PROPOSED FLOOR PLAN - 1ST FLOOR.dwg',sheet.sha,'floor_plan',true],
    ['P-201','Plumbing.dwg',sheet.sha,'floor_plan',false],
    ['A-101','A-101.pdf',sheet.sha,'floor_plan',false],
    ['A-101','A-101.dwg',null,'floor_plan',false],
    ['A-101','A-101.dwg',sheet.sha,'section',false],
    ['A-101','A-101 MEP.dwg',sheet.sha,'floor_plan',false]
  ] as const)assert.equal(architectural(number,name,sha,purpose),allowed);
  const file='Sample building.dwg',plan='floor_plan';
  assert.equal(architectural('A-101',file,sheet.sha,plan),true,'any file name works');
  assert.equal(architectural('AR-1.1',file,sheet.sha,plan),false);
  assert.equal(architectural('AR-1.1',file,sheet.sha,plan,true),true,'a checked floor plan counts under any architectural number');
  assert.equal(architectural(null,'Set with MEP.dwg',sheet.sha,plan,true),true);
  assert.equal(architectural('P-201',file,sheet.sha,plan,true),false,'engineering sheets never count');
});
test('four disciplines use the same layout evidence without approving geometry',()=>{
  const labels=['PARKING','REFUSE ROOM','GYM','UNKNOWN','KITCHEN'].map((reason,i)=>({
    layout:i===4?'Layout2':'Layout1',reason,handle:String(i),point:{x:i,y:i}}));
  const result=assess(sheet,labels);
  assert.equal(result.hold,true);
  assert.equal(result.unmatched,1);
  assert.equal(result.areas.length,3);
  assert.equal(result.disciplines.length,4);
  for(const area of result.areas){
    assert.equal(area.tasks.filter(Boolean).length,4);
    assert.equal(area.evidence.length,1);
  }
  assert.equal(result.areas[0]?.evidence[0]?.handle,'0');
  assert.equal(assess(sheet,[]).hold,true);
  assert.equal(assess(sheet,[]).areas.length,0);
});
test('architectural use tags prompt reviews without relying on engineered symbols',()=>{
  const observed=['REFUSE RM.','DETENTION TANK','MEP SPACE','ELEV.','BALCONY','BIKE STORAGE'];
  const a=assess(sheet,observed.map((reason,i)=>({reason,layout:sheet.layout,handle:String(i),point:{x:i,y:i}})));
  assert.equal(a.unmatched,0);
  assert.equal(a.areas.length,6);
  assert.equal(a.hold,true);
});
