import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registeredOutline,overlaps,compareRooms,assess,type Grid,type Assessment } from './architecture.ts';

const grid:Grid={name:'1',floorId:'1',root:1,calibration:1,transform:{origin:{x:0,y:0},rotation:0,scale:1,handedness:1,status:'confirmed',sourcePageId:'a',sourceVersion:1}};
const points=[{x:0,y:0},{x:4000,y:0},{x:4000,y:3000},{x:0,y:3000}];
const room={points,width:4000,depth:3000,gap:0,edgeGaps:[0,0,0,0],walls:['WA']};
function sample(g:Grid):Assessment{
  const sheet={id:g.floorId,number:'A-101',floor:g.name,layout:'Model',page:1,sha:'a'.repeat(64)};
  return {...assess(sheet,[{layout:'Model',handle:'FA',reason:'Kitchen',point:{x:1,y:1},room}]),grids:[g]};
}
test('withhold openings, unconfirmed transforms and deviations above 2 mm',()=>{
  assert.ok(registeredOutline({...room,width:4002},grid));
  assert.equal(registeredOutline({...room,width:4002.001},grid),null);
  assert.equal(registeredOutline({...room,gap:900},grid),null);
  assert.equal(registeredOutline(room,{...grid,transform:{...grid.transform,status:'unconfirmed'}}),null);
});
test('prevent unrelated grid comparisons and edge-only overlaps',()=>{
  const b={...grid,floorId:'2',name:'2'};
  assert.equal(compareRooms(sample(grid),sample(b))[0]?.matches.length,1);
  assert.equal(compareRooms(sample(grid),sample({...b,root:2})).length,0);
  assert.equal(compareRooms(sample(grid),sample(grid)).length,0);
  assert.equal(overlaps(points,points.map(p=>({...p,x:p.x+4000}))),false);
});

test('an opening excludes the outline and its affected edge, keeping intact wall evidence',()=>{
  const a=sample(grid),b=sample({...grid,floorId:'2'});
  a.areas[0]!.evidence[0]!.room={...room,gap:910,edgeGaps:[910,0,0,0]};
  const comparison=compareRooms(a,b)[0]!;
  assert.equal(comparison.matches.length,0);
  assert.match(comparison.walls[0]!,/3 aligned/);
});
