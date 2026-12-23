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
test('preserve native fixtures and hold out-of-tolerance, opening and unclosed areas',()=>{
  const {level,geometry}=sample();
  geometry.marks.push({handle:'EX',trade:'P',code:'WC',mode:'block',source:'CAD',point:{x:90,y:80}});
  assert.deepEqual(designFloor(level,geometry,[]).marks.filter(m=>m.code==='WC'),geometry.marks);
  for(const data of [sample([tag],2.001),sample([{...tag,reason:'SHAFT'}])])
    assert.equal(designFloor(data.level,data.geometry,[]).marks.length,0);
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
