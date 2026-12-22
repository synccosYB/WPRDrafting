import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildingReview,areaReview,spaces,registeredOutline,overlaps,compareRooms,assess,type Grid,type Assessment } from './architecture.ts';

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

test('shaft matching respects 2 mm and excludes machine rooms',()=>{
  const a=sample(grid), b=sample({...grid,floorId:'2',transform:{...grid.transform,origin:{x:2,y:0}}});
  a.areas[0]!.evidence[0]!.reason='ELEVATOR';
  b.areas[0]!.evidence[0]!.reason='ELEV.';
  assert.match(compareRooms(a,b)[0]!.shafts[0]!,/Within 2 mm/);
  b.grids[0]!.transform={...grid.transform,origin:{x:2.001,y:0}};
  assert.match(compareRooms(a,b)[0]!.shafts[0]!,/Exceeds/);
  b.areas[0]!.evidence[0]!.reason='ELEV. CONTROL RM';
  assert.match(compareRooms(a,b)[0]!.shafts[0]!,/ambiguous/);
});
test('open tags have no area, shared outlines count once',()=>{
  const a=sample(grid), evidence=a.areas[0]!.evidence;
  assert.equal(spaces(a).unresolved.length,1);
  evidence[0]!.region={printed:[],rings:[points],area:12,curved:false,walls:[],doors:[]};
  evidence.push({...evidence[0]!,handle:'FB'});
  assert.equal(spaces(a).regions.length,1);
  assert.equal(spaces(a).regions[0]!.names.length,2);
});

test('retain printed area evidence without assigning a shared outline to one room',()=>{
  const r={printed:[{handle:'AC',sqft:100}],area:9.290304,rings:[points],walls:[],doors:[],curved:false};
  assert.match(areaReview(r,['Hall']),/100 ft²/);
  assert.match(areaReview(r,['Hall','Lobby']),/No individual/);
});

test('flag area discrepancies and supplemental traces even with a matching number',()=>{
  const r={printed:[{handle:'AC',sqft:100}],area:9.290304,rings:[points],walls:[],doors:[],curved:false};
  assert.match(areaReview({...r,area:14},['Hall']),/discrepancy/);
  assert.match(areaReview({...r,supplemental:true},['Hall']),/hold/);
});

test('exclude inconsistent edge gaps and crossed footprints',()=>{
  assert.equal(registeredOutline({...room,edgeGaps:[0,0,2.001,0]},grid),null);
  assert.equal(registeredOutline({...room,edgeGaps:[0,NaN,0,0]},grid),null);
  assert.equal(registeredOutline({...room,points:[points[0]!,points[1]!,points[0]!,points[1]!],depth:4000},grid),null);
});
test('multiple shafts require unique reciprocal XY matches independent of tag order',()=>{
  const a=sample(grid),b=sample({...grid,floorId:'2'});
  for(const f of [a,b]){
    const list=f.areas[0]!.evidence;
    list[0]!.reason='SHAFT';
    list.push({...list[0]!,handle:'FB',room:{...room,points:points.map(p=>({...p,x:p.x+6000}))}});
  }
  b.areas[0]!.evidence.reverse();
  const pair=compareRooms(a,b)[0]!;
  assert.equal(pair.repeated.length,2);
  assert.equal(pair.shafts.filter(v=>v.includes('Within')).length,2);
  b.areas[0]!.evidence.push({...b.areas[0]!.evidence[0]!,handle:'FC'});
  assert.equal(compareRooms(a,b)[0]!.shafts.filter(v=>v.includes('Within')).length,1);
});
test('missing measurements stay unresolved and 2 mm is inclusive',()=>{
  const review=buildingReview(sample(grid),{restrictions:[],notes:[],checks:[2,2.000001,null].map((delta,i)=>({delta,label:'test',handle:String(i)}))});
  assert.equal(review.checked,2);
  assert.equal(review.failed[0]?.handle,'1');
  assert.equal(review.unknown[0]?.handle,'2');
  assert.equal(review.hold,true);
  assert.ok(buildingReview(sample(grid)).issues.some(v=>v.includes('No visible')));
});
