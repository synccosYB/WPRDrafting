import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assemble,translation,type DrawingView} from './dwg-building.ts';
import {assess,type Label} from './architecture.ts';

const ring=[{x:0,y:0},{x:100,y:0},{x:100,y:120},{x:0,y:120}];
const controls=ring.map(p=>({x:p.x+50,y:p.y+120}));
const tag:Label={layout:'M',reason:'BATH',handle:'A',point:{x:50,y:50},
  region:{walls:['1','2','3','4'],rings:[ring],area:0.012,printed:[],doors:[],curved:false}};
function sample(id:string,tags:Label[]=[tag],delta:number|null=2):DrawingView{
  const sheet={layout:'M',id,number:'A-101',sha:'a'.repeat(64),page:1,floor:id};
  return {...assess(sheet,tags),grids:[{name:id,floorId:id,root:1,calibration:1,transform:{scale:1,origin:{x:0,y:0},
    handedness:1,status:'confirmed',sourcePageId:id,sourceVersion:1,rotation:0}}],
    geometry:{viewport:id,mmPerPoint:1,walls:[],units:[{label:'APT',handle:'U',rooms:['A'],rings:[ring]}],
      building:{checks:[1,2,3].map(i=>({handle:String(i),delta,label:'dim'})),notes:[],restrictions:[]}}};
}
test('column proposals require unique distributed controls and reject deviation',()=>{
  assert.equal(translation(ring,controls)?.controls,4);
  assert.equal(translation(ring,controls.slice(1)),null);
  assert.equal(translation(ring,[...controls.slice(1),controls[2]!]),null);
  assert.equal(translation(ring,controls.map((p,i)=>({...p,x:p.x+(i===1?4:0)}))),null);
  const line=[0,1,2].map(x=>({x:x*10,y:0}));
  assert.equal(translation(line,line),null);
});
test('one space and four trades, no duplicate view, no invented geometry or assignment',()=>{
  const v=sample('a');
  v.geometry!.marks=[2,2.001].map(x=>({trade:'P',mode:'block',code:'WC',handle:String(x),point:{x,y:50}}));
  const m=assemble([v,v]);
  assert.equal(m.levels.length,1);
  const l=m.levels[0]!,s=l.spaces[0]!;
  assert.equal(s.unit?.handle,'U');
  assert.equal(s.requirements.length,4);
  assert.deepEqual(s.requirements[0]!.marks,['WC · 2.001']);
  assert.deepEqual(l.unassigned,['2']);
  assert.equal(l.geometry.zMm,null);
  assert.equal(m.hold,true);
  const mixed=assemble([sample('a',[tag,{...tag,handle:'B',reason:'KITCHEN'}])]).levels[0]!;
  assert.equal(mixed.spaces.length,2);
  assert.equal(mixed.geometry.outlines.length,1);
  assert.equal(mixed.spaces[1]!.unit,undefined);
  assert.equal(mixed.spaces[0]!.unit?.handle,'U');
  assert.ok(mixed.spaces.every(s=>s.flags.includes('Shared outline')));
  assert.deepEqual(mixed.spaces[0]!.requirements[0]!.basis,['Wet area']);
  assert.deepEqual(mixed.spaces[1]!.requirements[0]!.basis,['Kitchen']);
});
test('openings require independent XY and dimensional evidence at 2 mm',()=>{
  const opening={...tag,reason:'SHAFT'};
  const a=sample('a',[opening]),b=sample('b',[opening]);
  b.grids[0]!.transform={...b.grids[0]!.transform,origin:{x:2,y:0}};
  assert.equal(assemble([a,b]).comparisons[0]!.pairs.length,1);
  b.grids[0]!.transform={...b.grids[0]!.transform,origin:{x:2.001,y:0}};
  assert.equal(assemble([a,b]).comparisons[0]!.pairs.length,0);
  for(const d of [null,2.001,NaN,-1]){
    assert.equal(assemble([a,sample('c',[opening],d)]).comparisons[0]!.checked,false);
  }
});
test('missing measurements keep block candidates separate from label proposals',()=>{
  const v=sample('a',[tag]);
  v.geometry!.building!.checks.pop();
  v.geometry!.marks=[
    {mode:'block',point:tag.point,code:'WC',handle:'XY',trade:'P'},
    {mode:'concept',point:tag.point,code:'SP',handle:'A',trade:'FP'}
  ];
  const rows=assemble([v]).levels[0]!.spaces[0]!.requirements;
  assert.deepEqual(rows[0]!.candidates,['WC · XY']);
  assert.deepEqual(rows[3]!.concepts,['SP · A']);
  assert.ok(rows.every(r=>!r.marks.length));
});

function nativeView(){
  const v=sample('local',[structuredClone(tag)]);
  v.grids=[];
  v.geometry!.title='Floor 15';
  v.geometry!.building!.controls=ring.map(p=>({vertical:'X'+p.x,horizontal:'Y'+p.y,
    model:{x:1000+p.x,y:500-p.y},point:p}));
  return v;
}
test('native registration is scoped to the drawing and respects 2 mm and manual priority',()=>{
  const v=nativeView();
  const l=assemble([v]).levels[0]!;
  assert.equal(l.registration?.count,4);
  assert.deepEqual(l.geometry.outlines[0]?.points[0],{x:1000,y:500});
  assert.equal(l.grid,undefined);
  const c=v.geometry!.building!.controls!;
  c[1]!.model={x:1102,y:500};
  assert.ok(assemble([v]).levels[0]!.registration);
  c[1]!.model={x:1102.0001,y:500};
  assert.equal(assemble([v]).levels[0]!.registration,undefined);
  v.grids=sample('local').grids;
  assert.equal(assemble([v]).levels[0]!.geometry.frame,'Project grid');
});
test('duplicate controls, collinear grids and too few dimensions never register automatically',()=>{
  for(const mode of ['duplicate','line','dimension','untitled']){
    const v=nativeView(),b=v.geometry!.building!;
    if(mode==='duplicate')b.controls!.push(b.controls![0]!);
    if(mode==='line')b.controls=ring.map((_,i)=>({vertical:String(i),horizontal:'one',point:{x:i*30,y:0},model:{x:i*30,y:0}}));
    if(mode==='dimension')b.checks.pop();
    if(mode==='untitled')v.geometry!.title='';
    assert.equal(assemble([v]).levels[0]!.registration,undefined);
  }
});
test('room ownership excludes holes, boundary uncertainty, duplicate and conflicting symbols',()=>{
  const v=nativeView();
  const label=v.areas[0]!.evidence[0]!;
  const hole=ring.map(p=>({x:60+p.x/5,y:40+p.y/5}));
  label.region={...tag.region!,rings:[ring,hole],area:.01152,doors:[{handle:'D',width:900,error:2}]};
  v.geometry!.marks=['P','M','E','FP','P','M','E','FP','P','M'].map((trade,i)=>({
    trade,mode:'block',code:'fixture',handle:String(Math.min(i,8)),
    point:{x:[10,20,30,40,61,58,70,45,22,32][i]!,y:50},
    ...(i===7?{strokeCenter:{x:65,y:50}}:{})
  }));
  const l=assemble([v]).levels[0]!;
  assert.deepEqual(l.assignments.map(a=>a.trade),['P','M','E','FP']);
  assert.deepEqual(l.unassigned,['4','5','6','7','8']);
  label.region.doors[0]!.error=2.001;
  assert.equal(assemble([v]).levels[0]!.assignments.length,0);
});

test('compound ownership stays provisional and never allocates shared floor area',()=>{
  const v=nativeView();
  const a={...tag,tagHandle:'T',anchor:tag.point};
  const b={...a,handle:'B',tagHandle:'U',anchor:{x:80,y:50}};
  v.areas=assess(v.sheet,[a,b]).areas;
  v.geometry!.marks=[{trade:'P',mode:'block',code:'WC',handle:'X',point:{x:20,y:30},pathOwner:'B'}];
  const level=assemble([v]).levels[0]!;
  assert.equal(level.assignments[0]?.owner,'B');
  assert.ok(level.assignments[0]?.held);
  assert.ok(level.spaces.every(s=>s.flags.includes('Shared outline')));
  b.anchor={x:2,y:50};
  assert.deepEqual(assemble([v]).levels[0]!.unassigned,['X']);
});

test('recessed contacts preserve the insertion and require evidence beyond the band',()=>{
  const v=nativeView();
  const mark={trade:'E',mode:'block',code:'PN',handle:'X',point:{x:-5,y:30},face:{x:2,y:30}};
  v.geometry!.marks=[mark];
  assert.deepEqual(assemble([v]).levels[0]!.unassigned,['X']);
  mark.face.x=2.001;
  assert.ok(assemble([v]).levels[0]!.assignments[0]?.held);
  assert.equal(mark.point.x,-5);
  v.geometry!.building!.checks.pop();
  assert.deepEqual(assemble([v]).levels[0]!.unassigned,['X']);
});

test('curves without a bounded chord error remain held',()=>{
  for(const error of [undefined,2,2.001]){
    const v=sample('curve',[{...tag,region:{...tag.region!,curved:true,curveError:error}}]);
    assert.equal(assemble([v]).levels[0]!.spaces[0]!.flags.includes('Verify boundary evidence'),error!==2);
  }
});

test('conflicting panel faces and insertions never acquire a room',()=>{
  const v=nativeView();
  const panel={mode:'block',point:{x:50,y:50},trade:'E',code:'PN',handle:'P1',wallOwner:'B'};
  v.geometry!.marks=[panel];
  assert.deepEqual(assemble([v]).levels[0]!.unassigned,['P1']);
  panel.wallOwner='A';
  assert.ok(assemble([v]).levels[0]!.assignments[0]?.held);
});

test('a verified threshold does not waive the 2 mm door error limit',()=>{
  const v=nativeView(),a=v.areas[0]!.evidence[0]!;
  a.room={points:ring,width:100,depth:120,gap:90,edgeGaps:[0,90,0,0],walls:['1','2','3','4'],thresholds:['D']};
  a.region!.doors=[{handle:'D',error:2,width:90}];
  assert.deepEqual(assemble([v]).levels[0]!.spaces[0]!.flags,['Check small enclosed area']);
  a.region!.doors[0]!.error=2.001;
  assert.ok(assemble([v]).levels[0]!.spaces[0]!.flags.includes('Wall gaps outside tolerance'));
});

test('fixture separation requires matching physical walls and apartment tags without allocating area',()=>{
  const a={...tag,point:{x:20,y:50},anchor:{x:20,y:50},tagHandle:'T',compartment:true,number:'3A01',apartment:'3A',bubble:'U'};
  const b={...a,point:{x:80,y:50},anchor:{x:80,y:50},tagHandle:'S',number:'3A02',handle:'B'};
  const v=sample('3',[a,b]);
  const g=v.geometry!;
  g.units=[];
  g.wallHandles=['1','2'];
  g.walls=[45,55].map(x=>[{x,y:0},{x,y:120}]);
  g.marks=[{trade:'P',code:'WC',mode:'block',handle:'X',point:{x:25,y:50},zoneOwner:'A',pathOwner:'A',partitions:['1','2']}];
  const level=()=>assemble([v]).levels[0]!;
  assert.equal(level().assignments[0]?.held,false);
  assert.equal(level().apartments[0]?.boundary,undefined);
  assert.ok(level().spaces.every(s=>s.flags.length));
  g.wallHandles=['1','3'];
  assert.equal(level().assignments[0]?.held,true);
  g.wallHandles=['1','2'];
  b.apartment='3B';
  assert.equal(level().assignments[0]?.held,true);
  g.building!.checks.pop();
  assert.deepEqual(level().unassigned,['X']);
});

test('review traces never become approved boundaries or clear room areas',()=>{
  const a={...tag,anchor:tag.point,textPoint:{x:0,y:0},tagHandle:'T',apartment:'3A',number:'3A01',bubble:'U'};
  const v=sample('3',[a]),g=v.geometry!;
  g.units=[];
  g.traces=[{name:'3A',parts:[[ring]],rooms:['A'],cells:0}];
  g.marks=[{mode:'block',trade:'P',code:'SK',handle:'S',point:{x:30,y:50},directTag:'A'}];
  const level=()=>assemble([v]).levels[0]!;
  assert.equal(level().apartments[0]?.boundary,undefined);
  assert.ok(level().spaces[0]?.flags.length);
  assert.equal(level().assignments[0]?.held,false);
  g.traces[0]!.rooms=['wrong'];
  assert.equal(level().assignments[0]?.held,true);
  g.building!.checks.pop();
  assert.equal(level().assignments.length,0);
});

test('shared room ownership requires wall witnesses without releasing shared area',()=>{
  const a={...tag,point:{x:20,y:50},anchor:{x:20,y:50},tagHandle:'T',number:'3A01',apartment:'3A',bubble:'U'};
  const b={...a,point:{x:80,y:50},anchor:{x:80,y:50},tagHandle:'S',number:'3A02',handle:'B'};
  const v=sample('3',[a,b]),g=v.geometry!;
  g.units=[];
  g.wallHandles=['1','2'];
  g.walls=[45,55].map(x=>[{x,y:0},{x,y:120}]);
  const mark={trade:'P',code:'SK',mode:'block',handle:'X',point:{x:25,y:50},pathOwner:'A',partitions:['1','2']};
  g.marks=[mark];
  const level=()=>assemble([v]).levels[0]!;
  assert.equal(level().assignments[0]?.held,false);
  assert.ok(level().spaces.every(s=>s.flags.includes('Shared outline')));
  mark.partitions=['1'];
  assert.equal(level().assignments[0]?.held,true);
});

import {resolvePlanViews} from './building-generation.ts';
test('one linked floor and one dimensioned plan ignore two empty detail views',()=>{
  const plan={title:'',viewport:'7779',walls:[1],building:{checks:[1,2,3]}};
  const detail={title:'',viewport:'7774',walls:[],building:{checks:[]}};
  const views=[plan,detail,{...detail,viewport:'777B'}];
  assert.equal(resolvePlanViews(views,['A','B'],'A').length,3);
  assert.equal(resolvePlanViews(views,['A'],'B').length,3);
  assert.equal(resolvePlanViews([...views,{...plan,viewport:'other'}],['A'],'A').length,4);
  assert.deepEqual(resolvePlanViews(views,['EIGHTH FLOOR'],'EIGHTH FLOOR'),[plan]);
  assert.equal(plan.title,'EIGHTH FLOOR');
  assert.equal(detail.title,'');
});
test('dimension registration requires three direct checks and all native endpoints within tolerance',()=>{
  const v=sample('V');
  v.grids=[];v.geometry!.title='EIGHTH FLOOR';
  const checks=v.geometry!.building!.checks;
  checks.forEach((c,i)=>{
    c.viewport='V';
    c.anchors=ring.slice(i,i+2).map(point=>({point,model:{x:point.x,y:-point.y}}));
  });
  const reg=()=>assemble([v]).levels[0]!.registration;
  assert.equal(reg()?.kind,'dimensions');
  checks[2]!.captionDelta=6;
  assert.equal(reg(),undefined);
  delete checks[2]!.captionDelta;
  // A wrong caption on sound linework still registers. A dimension off its own scale is left out, so too few remain.
  Object.assign(checks[2]!,{delta:24,geometryDelta:0});
  assert.equal(reg()?.kind,'dimensions');
  assert.equal(assemble([v]).levels[0]!.checksOk,false);
  Object.assign(checks[2]!,{geometryDelta:24});
  assert.equal(reg(),undefined);
  Object.assign(checks[2]!,{delta:2,geometryDelta:undefined});
  checks[1]!.anchors![0]!.model={x:120,y:0};
  assert.equal(reg(),undefined);
});
