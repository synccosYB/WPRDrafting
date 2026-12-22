import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assemble,type DrawingView} from './dwg-building.ts';
import {assess} from './architecture.ts';
import {engineering,acceptable,type Basis} from './engineering.ts';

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
