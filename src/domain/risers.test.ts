import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyRiserOperation as apply, effectiveLayout, emptyRiserDraft, riserLoad } from './risers.ts';
import type { GridFloor, RiserOperation } from './risers.ts';
const floors:GridFloor[]=[{id:'one',name:'1',aligned:true,gridKey:'root',layoutKey:'typical'},{id:'two',name:'2',aligned:true,gridKey:'root',layoutKey:'typical'},{id:'three',name:'3',aligned:true,gridKey:'root',layoutKey:'other'},{id:'bad',name:'4',aligned:false,gridKey:null,layoutKey:null}];
const placement:RiserOperation={type:'place',floorId:'one',point:{x:123.456,y:42},ids:['c','h'],pair:'pair',system:'Cold',zone:'Low'};
test('heating choice yields atomic paired placement and prevents uncalibrated floors',()=>{
 assert.throws(()=>apply(emptyRiserDraft,placement,floors,null));
 const state=apply(emptyRiserDraft,placement,floors,'central');
 assert.deepEqual(state.layouts[0]!.risers.map(r=>[r.name,r.system,r.pair,r.point]),[['C1','Cold','pair',{x:123.46,y:42}],['H1','Hot','pair',{x:123.46,y:42}]]);
 assert.throws(()=>apply(state,{...placement,floorId:'bad'},floors,'central'));
 assert.equal(apply(emptyRiserDraft,{...placement,ids:['c'],pair:null},floors,'individual').layouts[0]!.risers.length,1);
});
test('following is live, making active detaches, and copying does not overwrite',()=>{
 let state=apply(emptyRiserDraft,placement,floors,'central');
 state=apply(state,{type:'follow',floorId:'one',targets:['two'],carryFixtures:true},floors,'central');
 assert.equal(state.layouts[1]!.risers.length,0);
 assert.equal(effectiveLayout(state,'two').risers.length,2);
 state=apply(state,{type:'edit',floorId:'one',ids:['c','h'],patch:{zone:'High'}},floors,'central');
 assert.equal(effectiveLayout(state,'two').risers[0]!.zone,'High');
 assert.throws(()=>apply(state,{type:'edit',floorId:'two',ids:['c'],patch:{zone:'Low'}},floors,'central'));
 state=apply(state,{type:'activate',floorId:'two'},floors,'central');
 state=apply(state,{type:'edit',floorId:'two',ids:['c'],patch:{zone:'Low'}},floors,'central');
 assert.equal(effectiveLayout(state,'one').risers[0]!.zone,'High');
 assert.throws(()=>apply(state,{type:'follow',floorId:'one',targets:['two'],carryFixtures:true},floors,'central'));
 assert.throws(()=>apply(state,{type:'follow',floorId:'one',targets:['bad'],carryFixtures:true},floors,'central'));
});
test('WSFU is derived dynamically, unknown data is flagged, and fixtures do not double count',()=>{
 let state=apply(emptyRiserDraft,placement,floors,'central');
 const fixture={id:'fixture',tag:'WC 1',type:'WC',point:{x:1,y:1},sourceObjectId:null};
 const circle={id:'circle',riserId:'c',center:{x:0,y:0},radius:5,fixtures:[fixture]};
 state=apply(state,{type:'circle',floorId:'one',circle},floors,'central');
 state=apply(state,{type:'circle',floorId:'one',circle:{...circle,id:'circle2'}},floors,'central');
 assert.deepEqual(riserLoad(state,effectiveLayout(state,'one'),'c').missing,['WC']);
 state=apply(state,{type:'units',units:[{type:'WC',cold:2,hot:0}]},floors,'central');
 assert.equal(riserLoad(state,effectiveLayout(state,'one'),'c').cold,2);
 assert.equal(riserLoad(state,effectiveLayout(state,'one'),'c').count,1);
 state=apply(state,{type:'units',units:[{type:'WC',cold:3,hot:0}]},floors,'central');
 assert.equal(riserLoad(state,effectiveLayout(state,'one'),'c').cold,3);
});

test('selected riser ranges reference the original and detach without altering the owner',()=>{
 let state=apply(emptyRiserDraft,placement,floors,'central');
 state=apply(state,{type:'range',floorId:'one',ids:['c'],targets:['two','three'],carryFixtures:true},floors,'central');
 assert.equal(state.layouts.find(row=>row.floorId==='two')!.risers.length,0);
 assert.deepEqual(effectiveLayout(state,'two').risers.map(r=>r.name),['C1']);
 state=apply(state,{type:'edit',floorId:'one',ids:['c'],patch:{zone:'High'}},floors,'central');
 assert.equal(effectiveLayout(state,'three').risers[0]!.zone,'High');
 state=apply(state,{type:'range',floorId:'one',ids:['c'],targets:['three'],carryFixtures:false},floors,'central');
 assert.equal(effectiveLayout(state,'two').risers.length,0);
 state=apply(state,{type:'activate',floorId:'three'},floors,'central');
 state=apply(state,{type:'edit',floorId:'three',ids:['c'],patch:{zone:'Low'}},floors,'central');
 assert.equal(effectiveLayout(state,'one').risers[0]!.zone,'High');
});

test('carrying one fixture group changes only matching linked risers without copying the drawing',()=>{
 let state=apply(emptyRiserDraft,placement,floors,'central');
 state=apply(state,{type:'follow',floorId:'one',targets:['two'],carryFixtures:false},floors,'central');
 const c={id:'circle',riserId:'c',center:{x:0,y:0},radius:10,fixtures:[{id:'fixture',tag:'WC 1',type:'WC',point:{x:1,y:1},sourceObjectId:null}]};
 state=apply(state,{type:'circle',floorId:'one',circle:c},floors,'central');
 assert.equal(effectiveLayout(state,'two').circles.length,0);
 state=apply(state,{type:'carry',floorId:'one',riserId:'c',targets:['two']},floors,'central');
 assert.equal(effectiveLayout(state,'two').circles.length,1);
 assert.equal(state.layouts.find(row=>row.floorId==='two')!.circles.length,0);
});
