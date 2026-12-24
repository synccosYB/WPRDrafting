import test from 'node:test';
import assert from 'node:assert/strict';
import {drawingChecks} from './drawing-checks.ts';
import type {DraftPackage} from './trade-drawing.ts';
const svg='<text x="1" y="1">P-D001 100 mm</text><text x="1" y="20">WC-001</text>';
function inspect(length:number,text=svg,duplicate=false){
 const plan={trade:'P',sheetId:'P1',routing:{name:'Water'},dxf:'data',svg:text,devices:[{tag:'WC-001',handle:'W',description:'WC'}],dimensionRows:[{tag:'P-D001',start:'0, 0',end:'100, 0',length}]};
 const drawings:unknown[]=[{plan}];
 if(duplicate)drawings.push({plan:{...plan,trade:'M'},mechanical:{rows:[]}});
 const result=new Set<string>();
 drawingChecks({drawings} as DraftPackage,(_,v)=>result.add(v));
 return [...result].join(' ');
}
test('drawing QC accepts 2 mm and flags larger or invalid differences',()=>{
 assert.equal(inspect(102),'');
 assert.match(inspect(102.001),/Verify dimension/);
 assert.match(inspect(NaN),/Verify dimension/);
});
test('drawing QC flags collisions, duplicate annotations and omissions',()=>{
 assert.match(inspect(100,svg.replace('20','2')),/overlap/);
 assert.match(inspect(100,svg+svg),/duplicate annotation/);
 assert.match(inspect(100,''),/P-D001/);
});
test('drawing QC catches reused sheet IDs and empty schedules',()=>{
 assert.match(inspect(100,svg,true),/unique sheet ID.*empty equipment/);
});
import {groupReviewIssues} from './engineering-review.ts';
test('same room check appears once with all affected trades and distinct rooms remain',()=>{
 const groups=groupReviewIssues(new Map([['P',new Set(['Bath A · verify'])],['Plumbing',new Set(['Bath A · verify'])],['E',new Set(['Bath A · verify','Bath B · verify'])]]));
 assert.equal(groups.flatMap(g=>g.details).length,2);
 assert.equal(groups[0]?.name,'Plumbing / Electrical');
});
