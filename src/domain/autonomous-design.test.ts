import {test} from 'node:test';
import assert from 'node:assert/strict';
import {designFloor} from './autonomous-design.ts';
import {assemble,inside} from './dwg-building.ts';
import {assess,type Label,trades} from './architecture.ts';
import {prepareDraft,type Geometry} from './trade-drawing.ts';

const ring=[{x:0,y:0},{x:500,y:0},{x:500,y:400},{x:0,y:400}];
const hole=ring.map(p=>({x:p.x/5+200,y:p.y/5+160}));
const tag:Label={layout:'M',reason:'BATH',handle:'A',point:{x:90,y:90},
  region:{walls:['1','2','3','4'],rings:[ring,hole],area:19.2,printed:[],doors:[],curved:false}};
function sample(tags=[tag],delta=2){
  const sheet={layout:'M',id:'S',number:'A-101',sha:'a'.repeat(64),page:1,floor:'First'};
  const walls:Geometry['walls']=ring.map((p,i)=>[p,ring[(i+1)%4]!]);
  const geometry={viewport:'V',title:'First',layout:'M',mmPerPoint:10,walls,marks:[] as Geometry['marks'],skipped:0,
    building:{checks:[1,2,3].map(i=>({handle:String(i),delta,label:'dim'})),notes:[],restrictions:[]}};
  const view={...assess(sheet,tags),grids:[{name:'F',floorId:'F',root:1,calibration:1,transform:{scale:10,origin:{x:0,y:0},
    handedness:1 as const,status:'confirmed' as const,sourcePageId:'S',sourceVersion:1,rotation:0}}],geometry};
  return {view,geometry,level:assemble([view]).levels[0]!};
}
test('empty architectural bathroom produces coordinated review sheets with no confirmed connections',()=>{
  const {view,geometry,level}=sample();
  const result=designFloor(level,geometry,[]);
  assert.equal(geometry.marks.length,0);
  const {marks}=result;
  assert.deepEqual(designFloor(level,{...geometry,marks},[]),result);
  assert.equal(new Set(marks.map(m=>m.handle)).size,marks.length);
  assert.ok(marks.every(m=>m.design&&m.mode==='concept'&&!inside(m.point,hole,10,true)));
  const draft=prepareDraft(assemble([{...view,geometry:{...geometry,marks}}]).levels[0]!)!;
  for(const [i,t] of trades.entries()){
    const item=draft.stage(i)!;
    assert.equal(item.plan.trade,t);
    assert.ok(item.plan.networks.some(n=>n.route.branches.length));
    assert.deepEqual(item.connections.roots,[]);
    assert.equal(item.plan.routing.approved,false);
  }
  const drifted={...level,floorTransform:{...level.floorTransform!,scale:10.01}};
  assert.equal(prepareDraft(drifted),null);
});
test('preserve native fixtures and hold opening and unclosed areas, and draw past the 2 mm rule',()=>{
  const {level,geometry}=sample();
  geometry.marks.push({handle:'EX',trade:'P',code:'WC',mode:'block',source:'CAD',point:{x:90,y:80}});
  assert.deepEqual(designFloor(level,geometry,[]).marks.filter(m=>m.code==='WC'),geometry.marks);
  // Over the 2 mm rule the floor is still drawn. The warning goes on its sheets.
  const over=sample([tag],2.001),within=sample([tag]);
  assert.equal(designFloor(over.level,over.geometry,[]).marks.length,designFloor(within.level,within.geometry,[]).marks.length);
  assert.ok(prepareDraft(over.level)?.warning);
  const shaft=sample([{...tag,reason:'SHAFT'}]);
  assert.equal(designFloor(shaft.level,shaft.geometry,[]).marks.length,0);
  const empty=sample([]);
  assert.equal(designFloor(empty.level,empty.geometry,[]).design.rooms,1);
  empty.geometry.walls.pop();
  assert.equal(designFloor(empty.level,empty.geometry,[]).marks.length,0);
});
test('saved coverage layout replaces the old room-centre seed without duplicating a reviewed sprinkler',()=>{
  const {level,geometry}=sample([{...tag,region:{...tag.region!,rings:[ring],area:20}}]);
  const studies=[{viewport:'V',handle:'A',version:1,basis:{reference:'Synthetic',values:{
    coverage:10,density:5,remote:3,coefficient:100,loss:1,lift:0,supply:2,spacing:3200,wallDistance:1600}}}];
  geometry.marks.push({handle:'A',code:'SP',trade:'FP',source:'BATH',mode:'concept',point:{x:250,y:200}});
  const heads=()=>designFloor(level,geometry,studies).marks.filter(m=>m.code==='SP');
  assert.equal(heads().length,4);
  geometry.marks.push({handle:'D',code:'SP',trade:'FP',source:'Reviewed',mode:'block',point:{x:50,y:50}});
  assert.deepEqual(heads(),[geometry.marks[1]]);
});

test('a named room and adjacent recovered enclosure feed ownership, proposals and review once',()=>{
  const cell={...tag,handle:'CELL_1',reason:'Unclassified enclosure',point:{x:750,y:200},
    region:{...tag.region!,rings:[ring.map(p=>({...p,x:p.x+500}))],area:20}};
  const {view,geometry}=sample([tag,cell,cell]);
  geometry.marks.push({handle:'K',trade:'P',code:'SK',mode:'block',point:{x:680,y:200},source:'sink'});
  const level=assemble([view]).levels[0]!;
  assert.equal(level.coverage.recovered,1);
  assert.equal(level.coverage.enclosed,2);
  assert.equal(level.assignments[0]?.owner,cell.handle);
  assert.equal(level.coverage.owned,1);
  const {marks,design}=designFloor(level,geometry,[]);
  assert.equal(design.rooms,2);
  assert.equal(marks.filter(m=>m.code==='SP').length,2);
  const after=assemble([{...view,geometry:{...geometry,marks}}]).levels[0]!;
  assert.equal(after.spaces.find(s=>s.recovered)?.requirements[3]?.concepts.length,1);
  assert.deepEqual(after.coverage,level.coverage);
});
test('wall band, voids and room-scale drift never promote a fixture to verified ownership',()=>{
  const {view,geometry}=sample();
  geometry.marks.push(...[0.2,0.201,250].map((x,i)=>({trade:'P',code:'SK',mode:'block' as const,
    handle:String(i),point:{x,y:200},source:'sink',strokeCenter:{x:20,y:200}})));
  const level=assemble([view]).levels[0]!;
  assert.equal(level.coverage.owned,1);
  assert.equal(level.coverage.review,1);
  assert.deepEqual(level.unassigned,['2']);
  const drift=assemble([{...view,grids:view.grids.map(g=>({...g,transform:{...g.transform,scale:10.01}}))}]).levels[0]!;
  assert.equal(drift.coverage.owned,0);
});

test('whole-floor placement visits all 120 enclosed bays among 1,500 wall segments',()=>{
  const tags=Array.from({length:120},(_,i)=>{
    const shift=(p:{x:number;y:number})=>({x:p.x+(i%12)*500,y:p.y+Math.floor(i/12)*400});
    return {...tag,reason:'Unclassified enclosure',handle:'CELL_'+i,point:shift(tag.point),
      region:{...tag.region!,area:20,rings:[ring.map(shift)]}};
  });
  const {geometry,view}=sample(tags);
  geometry.walls=tags.flatMap(t=>t.region.rings[0]!.map((p,i)=>[p,t.region.rings[0]![(i+1)%4]!] as [typeof p,typeof p]));
  while(geometry.walls.length<1500)geometry.walls.push(geometry.walls[geometry.walls.length%480]!);
  const level=assemble([view]).levels[0]!;
  const result=designFloor(level,geometry,[]);
  assert.equal(result.design.rooms,120);
  assert.equal(result.marks.filter(m=>m.code==='LT').length,120);
  assert.equal(result.marks.filter(m=>m.code==='SP').length,120);
  assert.equal(new Set(result.marks.map(m=>m.handle)).size,result.marks.length);
});
