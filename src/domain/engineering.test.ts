import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assemble,type DrawingView} from './dwg-building.ts';
import {assess} from './architecture.ts';
import {engineering,roomDecision,resolveStudies,acceptable,type Basis} from './engineering.ts';

const basis:Basis={reference:'Synthetic QA only',values:{
  baths:1,kitchens:1,other:0,row:5,flow:1,velocity:2,bore:30,
  heat:40,cool:60,capacity:1200,delta:10,outside:5,
  watts:3000,factor:0.8,volts:120,pf:1,phases:1,rating:16,
  coverage:10,density:5,remote:3,coefficient:100,loss:1,lift:0,supply:2
}};
function example(delta:number|null=2){
  const sheet={id:'s',number:'A-100',floor:'F',sha:'a'.repeat(64),page:1,layout:'L'};
  const ring=[{x:0,y:0},{x:5000,y:0},{x:5000,y:4000},{x:0,y:4000}];
  const v:DrawingView={...assess(sheet,[{handle:'ABC',reason:'Kitchen',layout:'L',point:{x:100,y:100},
    region:{printed:[],rings:[ring],area:20,doors:[],walls:['W'],curved:false}}]),
    grids:[{name:'F',floorId:'F',root:1,calibration:1,transform:{origin:{x:0,y:0},rotation:0,scale:1,
      sourcePageId:'s',sourceVersion:1,status:'confirmed',handedness:1}}],
    geometry:{viewport:'A',title:'F',walls:[],mmPerPoint:1,building:{restrictions:[],notes:[],
      checks:['a','b','c'].map(handle=>({handle,label:'x',delta}))}}};
  return assemble([v,{...v,geometry:{viewport:'empty',walls:[],mmPerPoint:1},areas:[]}]);
}
test('one checked area drives all four reviews, empty details are not floors',()=>{
  const m=example();
  assert.equal(m.floors.length,1);
  const l=m.floors[0]!;
  const result=engineering(l,l.spaces[0]!,basis);
  assert.equal(result.area,20);
  assert.equal(result.hold,true);
  const out=result.reviews.map(r=>r.output);
  assert.equal(out[0]!['Combined FU'],5);
  assert.ok(Math.abs(out[0]!['Minimum bore by velocity · mm']!-25.2313)<0.001);
  assert.equal(out[1]!['Heating · W'],800);
  assert.equal(out[1]!['Sensible supply · L/s'],100);
  assert.equal(out[2]!['Balanced current · A'],20);
  assert.equal(out[2]!['Minimum circuits by usable capacity'],2);
  assert.equal(out[3]!['Minimum heads by area only'],2);
  assert.equal(out[3]!['Supply margin · bar'],0.75);
});
test('missing, invalid, duplicated or over-tolerance evidence cannot supply an area',()=>{
  for(const d of [2.000001,NaN,null,-1]){
    const l=example(d).levels[0]!;
    assert.equal(engineering(l,l.spaces[0]!,basis).area,null);
  }
  const l=example().levels[0]!;
  l.spaces[0]!.flags.push('Shared outline');
  assert.equal(engineering(l,l.spaces[0]!,basis).area,null);
  assert.ok(engineering(l,l.spaces[0]!,{reference:'',values:{}}).reviews.every(r=>!Object.keys(r.output).length));
  assert.ok(!acceptable('phases',2)&&!acceptable('pf',0)&&!acceptable('remote',1.2)&&!acceptable('bore',Infinity));
});
test('reject extrapolation and flag pressure shortfalls, overload and invalid scale',()=>{
  const l=example().levels[0]!;
  l.source.geometry!.mmPerPoint=1.001;
  const result=engineering(l,l.spaces[0]!,{...basis,values:{...basis.values,row:4,supply:.5}});
  assert.equal(result.area,null);
  assert.ok(result.reviews[0]!.reasons.length);
  assert.equal(result.reviews[0]!.output['Pipe velocity · m/s'],undefined);
  assert.ok(result.reviews[3]!.reasons.length>=2);
  assert.ok(engineering(l,l.spaces[0]!,{...basis,values:{...basis.values,bore:5}}).reviews[0]!.reasons.length);
});

const complete:Basis={...basis,values:{...basis.values,ductSpeed:4,circuits:2,spacing:3200,wallDistance:1600,minSpacing:1500,fireSpeed:4,hoseFlow:50,availableFlow:1000}};
test('saved revisions generate independent sizing proposals at exactly 2 mm',()=>{
  const l=example().floors[0]!,room=l.spaces[0]!;
  const study={handle:'ABC',viewport:'A',version:3,basis:complete};
  const rows=roomDecision(l,room,study);
  assert.ok(rows.every(r=>r.proposal?.revision===3&&!r.hold));
  assert.equal(rows[1]!.proposal!.values['Minimum round duct inside diameter · mm'],179);
  assert.equal(rows[2]!.proposal!.values['Reserved circuits remaining'],0);
  assert.deepEqual(rows[3]!.proposal!.points,[{x:1250,y:1000},{x:3750,y:1000},{x:1250,y:3000},{x:3750,y:3000}]);
  assert.equal(engineering(l,room,complete).hold,false);
  for(const override of [{version:0},{viewport:'B'},{handle:'other'}])
    assert.ok(roomDecision(l,room,{...study,...override}).every(r=>!r.proposal));
  for(const [i,patch] of [{row:4},{ductSpeed:0},{circuits:1},{supply:.5}].entries()){
    const partial=roomDecision(l,room,{...study,basis:{...complete,values:{...complete.values,...patch}}});
    assert.deepEqual(partial.map(r=>!!r.proposal),rows.map((_,j)=>j!==i));
  }
});
test('failed geometry blocks proposals for all trades even with complete inputs',()=>{
  for(const delta of [2.000001,null,NaN,-1]){
    const l=example(delta).floors[0]!;
    assert.ok(engineering(l,l.spaces[0]!,complete).reviews.every(r=>r.hold&&!r.points.length));
  }
  const l=example().floors[0]!,room=l.spaces[0]!;
  room.flags.push('Shared outline');
  assert.ok(engineering(l,room,complete).reviews.every(r=>r.hold));
  room.flags.length=0;
  l.source.geometry!.mmPerPoint=1.001;
  assert.ok(engineering(l,room,complete).reviews.every(r=>r.hold));
});

test('recalculate room loads from shared criteria without copying equipment or measurements',()=>{
  const level=example().floors[0]!;
  const room=level.spaces[0]!;
  const peer={...room,handles:['OTHER']};
  level.spaces.push(peer);
  const source={handle:'OTHER',viewport:'A',version:1,basis:{reference:'QA rates',reuse:true,
    values:{...complete.values,powerDensity:12,outsideRate:0.5}}};
  const before=structuredClone(source);
  const resolved=resolveStudies(level,[source])(room);
  const result=engineering(level,room,resolved.basis);
  assert.equal(result.values.watts,240);
  assert.equal(result.values.outside,10);
  assert.equal(result.values.circuits,undefined);
  assert.equal(result.values.supply,undefined);
  assert.equal(result.reviews[3]!.layoutPoints.length,4);
  assert.equal(result.reviews[3]!.points.length,0);
  assert.deepEqual(source,before);
  assert.deepEqual(resolveStudies(level,[{...source,viewport:'B'}])(room).shared,[]);
  const third={...room,handles:['THIRD']};
  level.spaces.push(third);
  const competing={...source,handle:'THIRD',basis:{...source.basis,values:{powerDensity:20}}};
  const conflict=resolveStudies(level,[source,competing])(room);
  assert.ok(conflict.conflicts.includes('powerDensity'));
  assert.equal(conflict.basis.values.powerDensity,undefined);
});
test('derive a preliminary bore only for a matching demand row and checked geometry',()=>{
  for(const delta of [2,2.001]){
    const level=example(delta).levels[0]!;
    const values={...complete.values};
    delete values.bore;
    const result=engineering(level,level.spaces[0]!,{...complete,values});
    assert.equal(result.automatic.includes('bore'),delta===2);
    assert.equal(complete.values.bore,30);
    values.row=6;
    assert.equal(engineering(level,level.spaces[0]!,{...complete,values}).values.bore,undefined);
  }
});
