import test from 'node:test';
import assert from 'node:assert/strict';
import {detectedFloors} from './detected-floors.ts';
test('recognizes explicit shared floors and single levels',()=>{
 assert.deepEqual(detectedFloors('11th AND 12th floors'),['FLOOR 11','FLOOR 12']);
 assert.deepEqual(detectedFloors('Level 01'),['FLOOR 1']);
});
test('never invents intermediate levels or duplicates a floor',()=>{
 for(const text of ['A-104','1','3RD-6TH FLR','TYPICAL','Floor 1 & Level 01','1st floor and roof'])assert.deepEqual(detectedFloors(text),[]);
});
