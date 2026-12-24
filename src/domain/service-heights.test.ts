import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Geometry} from './trade-drawing.ts';
import {coordinateRoutes,coordinationStatus} from './route-coordination.ts';
import {heightFor,heightsProblem,rangesApart,type HeightRange,type ServiceHeights} from './service-heights.ts';

const range=(fromMm:number,toMm:number,place:HeightRange['place']='ceiling'):HeightRange=>({place,fromMm,toMm,widthMm:100});
const apart:ServiceHeights={gapMm:25,services:{P:range(100,200),M:range(300,600),E:range(700,750),FP:range(800,900)}};
function floor(heights?:ServiceHeights):Geometry{
  const g:Geometry={layout:'QA',mmPerPoint:1,skipped:0,walls:[],marks:[],...(heights?{heights}:{})};
  for(const [trade,root,code,x,y,u,v] of [
    ['P','WS','WC',0,2000,10000,2000],['M','AH','SA',0,8000,10000,8000],
    ['E','PN','LT',3000,0,3000,10000],['FP','FR','SP',7000,0,7000,10000]
  ] as const)g.marks.push({trade,code:root,point:{x,y},mode:'block',handle:root,source:'QA'},
    {trade,code,point:{x:u,y:v},mode:'concept',handle:code,source:'QA'});
  return g;
}
const check=(g:Geometry)=>coordinateRoutes(g).summary;

test('ranges are apart only with the full clear gap plus 2 mm',()=>{
  assert.equal(rangesApart(range(100,200),range(227,300),25),true);
  assert.equal(rangesApart(range(100,200),range(226.9,300),25),false);
  assert.equal(rangesApart(range(227,300),range(100,200),25),true);
  assert.equal(rangesApart(range(100,1500),range(0,100,'floor'),25),true);
});
test('crossings at separate heights are not conflicts and are not rerouted',()=>{
  assert.equal(check(floor()).before,4);
  assert.equal(check(floor()).heights,undefined);
  const s=check(floor(apart));
  assert.deepEqual([s.before,s.contacts.length,s.moved.length],[0,0,0]);
  assert.deepEqual(s.heights,{separated:4,unset:0});
  assert.match(coordinationStatus(s),/4 crossings separated by height$/);
});
test('missing and overlapping heights stay conflicts with a reason',()=>{
  // A drain keeps its path and is far too long for the light circuit to go around.
  const long=(services:ServiceHeights['services'])=>{
    const g=floor({gapMm:25,services});
    g.marks=g.marks.filter(m=>m.trade==='E');
    for(const [code,x] of [['SS',-100000],['WC',100000]] as const)
      g.marks.push({trade:'P',code,point:{x,y:5000},mode:'block',handle:code,source:'QA'});
    return check(g);
  };
  const missing=long({E:range(100,200)});
  assert.equal(missing.contacts[0]?.height,'unset');
  assert.match(missing.contacts[0]!.review!,/Set the heights of Sanitary and Lighting in WPR Rules/);
  assert.equal(missing.heights?.unset,missing.contacts.length);
  const overlapping=long({E:range(100,200),'P-SAN':range(150,400)});
  assert.equal(overlapping.contacts[0]?.height,'overlap');
  assert.match(overlapping.contacts[0]!.review!,/height ranges of Sanitary and Lighting overlap/);
  assert.equal(long({E:range(100,200),'P-SAN':range(50,300,'floor')}).contacts.length,0);
});
test('a drop beside the other service stays a conflict',()=>{
  const g=floor(apart);
  // The light now sits 120 mm past the cold water run: inside its reach of 127 mm.
  g.marks.find(m=>m.code==='LT')!.point={x:3000,y:2120};
  assert.equal(check(g).before,1);
  g.marks.find(m=>m.code==='LT')!.point={x:3000,y:2130};
  assert.equal(check(g).before,0);
});
test('risers use the height of the service they carry, and bad ranges are refused',()=>{
  assert.equal(heightFor(apart,'P-CWR'),apart.services.P);
  assert.equal(heightFor(apart,'P-SAN'),undefined);
  assert.equal(heightsProblem(apart),undefined);
  for(const bad of [range(200,100),range(0,1501),range(NaN,10)])assert.ok(heightsProblem({gapMm:0,services:{P:bad}}));
  assert.ok(heightsProblem({gapMm:-1,services:{}}));
  assert.ok(heightsProblem({gapMm:0,services:{'P-CWR':range(0,10)}}));
});
