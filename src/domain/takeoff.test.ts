import test from 'node:test';
import assert from 'node:assert/strict';
import {sheetAnnotations} from './sheet-annotations.ts';
import {planItems,summarize} from './takeoff.ts';
import type {DraftPackage} from './trade-drawing.ts';

function fixture(){
 const runs=[10,10.001].map(y=>({a:{x:0,y},b:{x:100,y},service:'P',lengthMm:100,held:true}));
 const {dimensionRows}=sheetAnnotations('P',runs,[],1,[],{x:0,y:0,w:200,h:200},{line:()=>'',note:()=>{},escape:x=>x});
 assert.equal(dimensionRows[0]!.start,dimensionRows[1]!.start);
 return {checked:3,maxError:2,revision:0,sha:'qa',coordination:{incomplete:false},drawings:[{
 plan:{trade:'P',sheetId:'P-A-102',dimensionRows,devices:[]},connections:{terminals:[],outside:[]}
 }]} as unknown as DraftPackage;
}
test('different raw paths with identical rounded labels stay distinct and held, repeated stages count once',()=>{
 const items=planItems(fixture(),'Floor 2');
 const report=summarize([...items,...items]);
 assert.equal(report.details.length,2);
 assert.equal(report.totals[0]?.quantity,0.2);
 assert.equal(report.totals[0]?.state,'Held');
});
test('contradictory quantities for one route and failed measurements still block',()=>{
 const set=fixture(),items=planItems(set,'Floor 2');
 assert.throws(()=>summarize([...items,{...items[0]!,quantity:2}]),/Conflicting duplicate/);
 assert.throws(()=>planItems({...set,maxError:2.001},'Floor 2'),/2 mm/);
});
