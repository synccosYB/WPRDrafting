import {demandReview} from './demand.ts';
import {domesticPlan} from './domestic.ts';
import {verticalPlan} from './vertical.ts';
import {kitchenBranches} from "./kitchen.ts";
import {drawTrade as generatePlan} from './trade-drawing.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copperReview,splitRun} from './fabrication.ts';
import {proposeRoutes} from './trade-routing.ts';
import type {Geometry} from './trade-drawing.ts';

const g:Geometry={layout:'A',mmPerPoint:10,skipped:0,
 walls:[[{x:50,y:-40},{x:50,y:40}],[{x:0,y:-100},{x:100,y:-100}],[{x:0,y:100},{x:100,y:100}]],
 marks:[0,100].map(x=>({trade:'P',code:'WC',mode:'block',point:{x,y:0},handle:'F'+x,source:'test'}))};
test('a multi-bend detour retains both terminals and an enclosed terminal stays on hold',()=>{
  const r=proposeRoutes(g,'P');
  assert.equal(r.conflicts,0);
  assert.ok(r.branches[0]!.points.length>=4);
  assert.deepEqual(r.branches[0]!.points.at(-1),g.marks[1]!.point);
  const box=[{x:-20,y:-20},{x:20,y:-20},{x:20,y:20},{x:-20,y:20}];
  const trapped=proposeRoutes({...g,walls:box.map((p,i)=>[p,box[(i+1)%4]!])},'P');
  assert.ok(trapped.conflicts>0);
  assert.equal(trapped.approved,false);
});
test('level copper and sloped underground no-hub use separate services',()=>{
  const review=copperReview(proposeRoutes(g,'P'),10);
  assert.ok(review.fittings.some(f=>f.kind==='90 elbow'));
  assert.equal(review.profile.palette,'Copper');
  assert.equal(review.approved,false);
  assert.ok(review.pipes.every(p=>p.cutLengthMm===null));
  assert.equal(splitRun('cold',9600).dropMm,0);
  const dwv=splitRun('underground',9600);
  assert.equal(dwv.dropMm,100);
  assert.equal(dwv.couplings,3);
  assert.ok(dwv.pieces.every(p=>p<=3048));
  assert.throws(()=>splitRun('cold',-1));
});
test('shared spans count once and a branch vertex produces one tee',()=>{
  const r=proposeRoutes(g,'P');
  r.branches=[{from:'A',to:'B',points:[{x:0,y:0},{x:6,y:0}],crossings:[]},
    {from:'A',to:'C',points:[{x:0,y:0},{x:3,y:0},{x:3,y:4}],crossings:[{x:1,y:0}]}];
  const result=copperReview(r,10);
  assert.equal(result.pipes.reduce((s,p)=>s+p.spanMm,0),100);
  assert.equal(result.fittings[0]?.kind,'Tee');
  assert.ok(result.pipes[0]?.wallHold);
});
test('sub-tolerance misses remain held across routing and fabrication',()=>{
  const near=proposeRoutes({...g,walls:[[{x:40,y:0.1},{x:60,y:0.1}]]},'P');
  assert.equal(near.branches[0]!.nearWallMm,1);
  assert.ok(copperReview(near,10).pipes.every(p=>p.wallHold));
  const clear=proposeRoutes({...g,walls:[[{x:40,y:0.21},{x:60,y:0.21}]]},'P');
  assert.equal(clear.branches[0]!.nearWallMm,undefined);
});
test('fittings link back to matching pipe ends without manufactured catalogue data',()=>{
  const review=copperReview(proposeRoutes(g,'P'),10);
  assert.ok(review.fittings.length);
  for(const f of review.fittings){
    assert.equal(f.catalogueId,null);
    assert.equal(f.spanIds.length,2);
    for(const id of f.spanIds){
      const p=review.pipes.find(x=>x.id===id)!;
      assert.ok(p.startFitting===f.id||p.endFitting===f.id);
    }
  }
});

test('wall terminal review retains exact origin and maps the affected copper spans',()=>{
  const r=proposeRoutes({...g,walls:[[{x:0,y:0.1},{x:10,y:0.1}]]},'P');
  assert.deepEqual(r.branches[0]!.points[0],g.marks[0]!.point);
  const terminal=copperReview(r,10).wallTerminals[0]!;
  assert.equal(terminal.handle,'F0');
  assert.equal(terminal.verified,false);
  assert.ok(terminal.spanIds.length);
});
test('a refuse head is served without carrying through branches',()=>{
  const marks=['REFUSE','FOYER','BEDROOM'].map((source,i)=>({
    source,point:{x:[10,0,20][i]!,y:10},handle:String(i),mode:'concept' as const,code:'SP',trade:'FP'
  }));
  const result=proposeRoutes({...g,marks,walls:[]},'FP');
  assert.equal(result.branches.length,2);
  assert.equal(result.branches.filter(b=>b.from==='0'||b.to==='0').length,1);
});
test('reserve sleeves use wall-hung block evidence without inferring size or location',()=>{
  const marks=g.marks.map((m,i)=>({...m,source:i?'TOILET-FLOOR MTD':'TOILET-WALLHUNG_TOTO_FLOOR HOSTED'}));
  const result=copperReview(proposeRoutes(g,'P'),10,marks);
  assert.equal(result.reserveSleeves.length,1);
  assert.equal(result.reserveSleeves[0]?.fixture,'F0');
  assert.equal(result.reserveSleeves[0]?.locationMm,null);
  assert.equal(result.reserveSleeves[0]?.diameterMm,null);
});
test('a near-wall terminal retains its originating wall and unresolved status',()=>{
  const plan=generatePlan({...g,wallHandles:['A20'],walls:[[{x:0,y:0.1},{x:10,y:0.1}]]},0,
    {layout:'A',number:'A',sha:'source'})!;
  assert.equal(plan.checks[0]?.ends[0]?.wall,'A20');
  assert.equal(plan.checks[0]?.approved,false);
});
test('tee arms are geometric, kitchen sleeve checks require explicit DWG evidence',()=>{
  const marks:Geometry['marks']=['KIT-SINK','SINK','KITCHEN SINK'].map((source,i)=>({
    point:[{x:0,y:0},{x:10,y:0},{x:10,y:10}][i]!,source,mode:'block',trade:'P',code:'SK',handle:'K'+i}));
  marks.push({...marks[1]!,handle:'K3',point:{x:20,y:0}});
  const plan=generatePlan({...g,marks,walls:[]},0,{number:'A',layout:'A',sha:'test'})!;
  const f=plan.fabrication!;
  assert.equal(f.tees.length,1);
  const t=f.tees[0]!;
  assert.equal(t.run.length,2);
  assert.ok(t.run.every(id=>{const p=f.pipes.find(x=>x.id===id)!;return p.a.y===p.b.y}));
  assert.ok(!t.run.includes(t.branch));
  assert.equal(t.runIn,null);
  assert.deepEqual(f.kitchenSleeves.map(k=>k.fixture),['K0','K2']);
  assert.ok(f.kitchenSleeves.every(k=>k.locationMm===null));
  assert.match(plan.dxf,/FLOW TBD/);
  assert.match(plan.svg,/FLOW TBD/);
});
test('only a dedicated branch arm is a candidate and no sleeve or size is inferred',()=>{
  const marks:Geometry['marks']=[[0,0],[10,0],[20,0],[10,10]].map(([x,y],i)=>({
    point:{x:x!,y:y!},source:i===1?'sink':'KIT-SINK',mode:'block',trade:'P',code:'SK',handle:'K'+i}));
  const model={...g,marks,walls:[]};
  const route=proposeRoutes(model,'P');
  // A fixture placed at the tee makes its assignment ambiguous.
  const review=copperReview(route,10,marks);
  assert.ok(review.kitchenSleeves.every(k=>!k.candidate));
  const branch={...route,branches:[
    {from:'K0',to:'K2',points:[marks[0]!.point,marks[2]!.point],crossings:[]},
    {from:'K3',to:'K2',points:[marks[3]!.point,marks[1]!.point,marks[2]!.point],crossings:[]}
  ]};
  const traced=copperReview(branch,10,marks);
  assert.deepEqual(traced.kitchenSleeves.filter(k=>k.candidate).map(k=>k.fixture),['K3']);
  assert.equal(traced.kitchenSleeves[2]!.paths[0]!.spanMm,100);
  assert.ok(traced.kitchenSleeves.every(k=>k.diameterMm===null&&k.locationMm===null));
  const held=copperReview({...branch,branches:branch.branches.map(b=>({...b,nearWallMm:1.9}))},10,marks);
  assert.ok(held.kitchenSleeves.every(k=>!k.candidate));
  const bath={layout:'A',handle:'B',reason:'BATH 2',point:{x:0,y:0}};
  const pass=domesticPlan(traced,[],'A',[bath,bath,{...bath,handle:'X',layout:'Other'}]);
  assert.equal(pass.bathrooms.length,1);
  assert.equal(pass.bathrooms[0]!.nominalInches,0.75);
  assert.deepEqual(pass.spans.filter(p=>p.nominal!==null).map(p=>p.nominal),[0.5]);
  assert.ok(pass.spans.every(p=>p.trialCL===null&&!p.approved));
  assert.equal(domesticPlan(held,[],'A',[]).kitchens.length,0);
});

test('kitchen transit becomes a dedicated branch only in simulation',()=>{
  const marks:Geometry['marks']=[0,20,40].map((x,i)=>({
    point:{x,y:1},source:i===1?'KIT-SINK':'SINK',mode:'block',trade:'P',code:'SK',handle:'F'+i}));
  const floor={...g,walls:[],marks};
  const saved=proposeRoutes(floor,'P');
  const preview=proposeRoutes(floor,'P',{}, {'P/inlet/F1':{xMm:200,yMm:-10}});
  const trace=(r:typeof saved)=>copperReview(r,10,marks).kitchenSleeves[0]!;
  assert.equal(trace(saved).candidate,false);
  assert.equal(trace(preview).candidate,true);
  assert.equal(trace(preview).locationMm,null);
  assert.equal(preview.approved,false);
  const terminals=(r:typeof saved)=>r.branches.map(b=>[b.from,b.to,b.points[0],b.points.at(-1)]);
  assert.deepEqual(terminals(preview),terminals(saved));
  const blocked=structuredClone(saved);
  kitchenBranches(blocked,floor,()=>false);
  assert.deepEqual(blocked,saved);
  assert.deepEqual(proposeRoutes(floor,'P'),saved);
});

test('shared run removes a cycle while a crossing without a node stays separate',()=>{
  const route=proposeRoutes(g,'P');
  const branch=(from:string,to:string,coords:[number,number][])=>({
    from,to,points:coords.map(([x,y])=>({x,y})),crossings:[]});
  route.branches=[
    branch('A','B',[[0,0],[0,10],[10,10],[10,0],[20,0],[20,10]]),
    branch('A','C',[[0,0],[20,0],[30,0]]),
    branch('D','E',[[15,-5],[15,5]])];
  const inspect=()=>copperReview(route,10).topology;
  assert.equal(inspect().loops,1);
  kitchenBranches(route,{...g,marks:[],walls:[]},()=>false);
  assert.equal(inspect().loops,1);
  kitchenBranches(route,{...g,marks:[],walls:[]},()=>true);
  assert.equal(inspect().loops,0);
  assert.deepEqual(inspect().crossings.map(c=>c.point),[{x:15,y:0}]);
});

test('coordinated bridges share a level and never infer heights or clear a hold',()=>{
  const r=proposeRoutes(g,'P');
  r.branches=[[-20,0,20,0],[-5,-10,-5,10],[5,-10,5,10]].map(([x,y,u,v],i)=>({
    from:'A'+i,to:'B'+i,points:[{x:x!,y:y!},{x:u!,y:v!}],crossings:[]}));
  const review=copperReview(r,10);
  const empty=verticalPlan(review,10);
  assert.equal(empty.length,2);
  assert.ok(empty.every(c=>c.upper===null&&c.clear===null&&c.holds.length));
  const trial={base:2200,limit:2400,od:30,insulation:10,gap:25,reach:50};
  const slabRows=verticalPlan(review,10,{...trial,slab:2500});
  const levels=domesticPlan(review,slabRows,'A',[],2500);
  for(const row of slabRows){
    assert.equal(row.upper,2373);
    assert.equal(row.lower,2294);
    assert.equal(levels.spans.find(s=>s.id===row.under)?.trialCL,row.lower);
    assert.equal(levels.spans.find(s=>s.id===row.over)?.trialCL,row.upper);
  }
  const rows=verticalPlan(review,10,trial);
  assert.equal(rows[0]!.over,rows[1]!.over);
  assert.ok(rows.every(c=>c.upper===2279&&c.clear===29&&c.headroom===94&&!c.approved&&!c.holds.length));
  assert.ok(verticalPlan(review,10,{...trial,limit:2300,reach:160}).every(c=>c.holds.length===2));
  assert.ok(verticalPlan(review,10,{...trial,od:NaN}).every(c=>c.rise===null));
});

test('service direction follows the tree and downstream kitchen groups count once',()=>{
  const marks:Geometry['marks']=[[0,0],[10,10],[20,10],[30,0]].map(([x,y],i)=>({
    point:{x:x!,y:y!},source:i===0?'DCW supply inlet':i===3?'sink':'KIT-SINK',mode:'block',trade:'P',code:i===0?'WS':'SK',handle:'T'+i}));
  const r=proposeRoutes({...g,marks,walls:[]},'P');
  assert.equal(r.branches[0]!.from,'T0');
  const point=(i:number)=>marks[i]!.point;
  r.branches=[
    {from:'T3',to:'T0',points:[point(3),point(0)],crossings:[]},
    ...[1,2].map(i=>({from:'T'+i,to:'T3',points:[point(i),{x:i*10,y:0},point(3)],crossings:[]}))
  ];
  const w=copperReview(r,10,marks),plan=domesticPlan(w,[],'A',[]);
  const d=demandReview(plan,w,marks);
  assert.equal(d.traced,2.8);
  assert.equal(d.unknown,0);
  assert.equal(d.arrows.find(a=>a.from.x===0)?.combined,2.8);
  assert.equal(d.arrows.find(a=>a.from.x===10&&a.to.x===20)?.combined,1.4);
  for(const set of [marks.slice(1),[...marks,{...marks[0]!,handle:'WS2'}]]){
    const trial=demandReview(plan,w,set);
    assert.equal(trial.arrows.length,2);
    assert.ok(trial.arrows.every(a=>a.basis==='branch'&&a.to.y===10));
  }
});

test('supply preview uses exact nonfixture vertices and cannot bypass a hold',()=>{
  const marks:Geometry['marks']=[0,20].map(x=>({point:{x,y:0},trade:'P',mode:'block',code:'SK',handle:String(x),source:'sink'}));
  const r=proposeRoutes({...g,walls:[],marks},'P');
  const a={x:0,y:10},b={x:20,y:10},terminals=marks.map(m=>m.point);
  r.branches[0]!.points=[terminals[0]!,a,b,terminals[1]!];
  const water=copperReview(r,10,marks),plan=domesticPlan(water,[],'A',[]);
  const choose=(point:typeof a)=>demandReview(plan,water,marks,{terminals,point});
  const first=choose(a),second=choose(b);
  assert.equal(first.options.length,2);
  assert.equal(first.unknown,0);
  assert.equal(first.approved,false);
  assert.notDeepEqual(first.arrows,second.arrows);
  assert.equal(choose({x:0.01,y:10}).selected,undefined);
  assert.equal(choose(terminals[0]!).selected,undefined);
  assert.equal(demandReview(plan,water,marks).unknown,3);
  assert.equal(demandReview(plan,water,[...marks,{...marks[0]!,code:'WS'}],{terminals,point:a}).options.length,0);
  water.pipes[0]!.wallHold=true;
  assert.equal(choose(a).options.length,0);
});
