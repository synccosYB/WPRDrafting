import test from 'node:test';
import assert from 'node:assert/strict';
import {detectedFloors} from './detected-floors.ts';
test('recognizes explicit shared floors and single levels',()=>{
 assert.deepEqual(detectedFloors('11th AND 12th floors'),['FLOOR 11','FLOOR 12']);
 assert.deepEqual(detectedFloors('Level 01'),['FLOOR 1']);
});
test('understands floors written in words and named levels',()=>{
 for(const [text,name] of [['FIRST FLOOR PLAN','FLOOR 1'],['Floor two','FLOOR 2'],['Cellar floor plan','CELLAR'],['ROOF PLAN','ROOF'],['Sub-basement','SUB-BASEMENT']])
  assert.deepEqual(detectedFloors(text!),[name]);
 assert.deepEqual(detectedFloors('SECOND AND THIRD FLOORS'),['FLOOR 2','FLOOR 3']);
});
test('never invents intermediate levels or duplicates a floor',()=>{
 for(const text of ['A-104','1','3RD-6TH FLR','TYPICAL','Floor 1 & Level 01','1st floor and roof','TYPICAL FLOOR','MAIN FLOOR','FIRST'])assert.deepEqual(detectedFloors(text),[]);
});
