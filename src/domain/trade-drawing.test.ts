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
    const local=drawTrade(data,i,sheet,{},0,{}, {},[],undefined,undefined,undefined,undefined,[100000,100000,100,100])!;
    assert.ok(!local.dxf.includes("A-WALL-REF\n10\n10\n20\n-20"));
    assert.deepEqual(local.checks,result.checks);
    assert.deepEqual(local.routing,result.routing);
  });
});
test('missing evidence produces no sheet and mixed layouts fail',()=>{
  assert.equal(drawTrade({...data,marks:[]},1,sheet),null);
  assert.throws(()=>drawTrade(data,0,{...sheet,layout:'Other'}));
});

import {draftBlockers,preliminaryHtml,preliminarySet} from './trade-drawing.ts';
import {assemble} from './dwg-building.ts';
import {assess,type BuildingEvidence} from './architecture.ts';

test('one saved view generates four review sheets and enforces the dimension gate',()=>{
  const source={...sheet,id:'S',page:1,floor:'Floor 1'};
  const view={...assess(source,[]),geometry:{...data,viewport:'V',title:'Floor 1',
    building:{checks:[1,2,3].map(i=>({handle:String(i),label:'dimension',delta:2})),notes:[],restrictions:[]}},
    grids:[{name:'grid',floorId:'F',root:1,calibration:1,transform:{scale:10,origin:{x:0,y:0},rotation:0,
      sourcePageId:'S',sourceVersion:1,handedness:1 as const,status:'confirmed' as const}}]};
  const generate=()=>preliminarySet(assemble([view]).floors[0]!,{},7);
  const batch=generate()!;
  assert.equal(batch.hold,true);
  assert.equal(batch.maxError,2);
  assert.deepEqual(batch.drawings.map(x=>x?.plan.trade),trades);
  for(const [i,item] of batch.drawings.entries()){
    assert.equal(item?.plan.dxf,drawTrade(data,i,sheet,{},7,{},{},[],undefined,undefined,undefined,{viewport:'V',title:'Floor 1',rooms:[]})?.dxf);
    assert.equal(item?.plan.routing.approved,false);
  }
  const html=preliminaryHtml(batch);
  assert.equal(html.match(/<svg /g)?.length,4);
  assert.ok(html.includes('NOT FOR CONSTRUCTION')&&!html.includes('<script>'));
  // A dimension over the 2 mm rule, or one nobody can read, never stops the floor. Every sheet carries the warning.
  type Check=BuildingEvidence['checks'][number];
  const checks=view.geometry.building.checks as Check[];
  const sound=structuredClone(checks);
  const wrong:Check={handle:'X',label:"5'-0\"",measuredMm:1500,delta:24,geometryDelta:0};
  checks.push(wrong,{...wrong,handle:'Y',label:'VERIFY',delta:null});
  const warned=generate()!;
  assert.equal(warned.warning?.text,'1 of 5 printed dimensions is over the 2 mm rule. 1 of 5 printed dimensions cannot be read. Check with the architect.');
  assert.match(warned.warning!.details[0]!,/CAD X reads .* measures 1500\.0 mm, a difference of 24\.0 mm/);
  assert.match(warned.warning!.details[1]!,/CAD Y .* cannot be read/);
  assert.equal(warned.maxError,2);
  assert.equal(warned.checked,5);
  assert.equal(warned.controls.some(c=>c.handle==='X'),false);
  for(const item of warned.drawings){
    assert.match(item!.plan.svg,/WARNING: 1 of 5 printed dimensions is over/);
    assert.match(item!.plan.dxf,/WARNING: 1 of 5 printed dimensions is over/);
  }
  assert.match(preliminaryHtml(warned),/<b>Warning\.<\/b> 1 of 5/);
  checks.splice(0,checks.length,...sound.map(c=>({...c,delta:30})));
  assert.equal(generate()?.warning?.details.length,3);
  checks.splice(0,checks.length,...sound);
  assert.equal(generate()?.warning,undefined);
  view.geometry.building.checks.pop();
  assert.equal(generate(),null);
  assert.match(draftBlockers(assemble([view]).floors[0]!)[0]!,/fewer than three printed dimensions/);
});

test('wall-band plumbing stays held without becoming a transit hub',()=>{
  const g:Geometry={...data,mmPerPoint:1,walls:[[{x:10,y:2},{x:10,y:50}]],
    marks:[0,10,20].map((x,i)=>({handle:String(i),point:{x,y:0},code:'SK',mode:'block',trade:'P',source:'sink'}))};
  const plan=drawTrade(g,0,sheet)!;
  assert.equal(plan.routing.branches.length,2);
  assert.equal(plan.routing.branches.some(b=>b.from==='1'),false);
  assert.ok(plan.checks.some(c=>c.ends.some(e=>e.handle==='1')));
  assert.deepEqual(plan.routing.omitted,[]);
});

test('wall-band first handle remains a leaf, service holds do not double-count physical omissions',()=>{
  const g:Geometry={...data,mmPerPoint:1,walls:[[{x:10,y:2},{x:10,y:50}]],
    marks:[10,0,20].map((x,i)=>({handle:String(i),point:{x,y:0},code:'SK',mode:'block',trade:'P',source:'sink'}))};
  const plan=drawTrade(g,0,sheet)!;
  assert.equal(plan.routing.branches.some(b=>b.from==='0'),false);
  assert.deepEqual(plan.routing.omitted,[]);
  assert.ok(plan.routing.missingServices.includes('P-HW 0'));
  assert.ok(plan.routing.holds.some(h=>h.includes('water heater')));
});

test('heater supply and return, appliance waste and gravity paths share one service schedule',()=>{
  const codes=['WS','WH','HR','SK','DW','WM','SS','VS','RD','ST'];
  const geometry:Geometry={...data,marks:codes.map((code,i)=>({
    code,trade:'P',source:code,mode:'block',handle:code,point:{x:i*10+20,y:40}
  }))};
  const plan=drawTrade(geometry,0,sheet)!;
  const paths=plan.routing.branches.map(b=>[b.service,b.from,b.to].join(' '));
  for(const key of ['P-FEED WS WH','P-FEED WS WM','P-HWR WH HR','P-HW WH DW',
    'P-DW SK DW','P-SAN SS WM','P-VENT VS WM','P-STORM ST RD']){
    assert.equal(paths.filter(p=>p===key).length,1);
  }
  assert.equal(plan.lengths.get('P-FEED'),500);
  assert.ok(plan.dxf.includes('P-STORM-DIRECTION'));
  assert.equal(plan.routing.approved,false);
});
