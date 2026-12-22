import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lookup,parseSheet} from './main-sizing.ts';

test('exact WPR example with trial bore, without interpolation',()=>{
  const {rows}=parseSheet('18,27.7,1.5,1.5');
  assert.equal(lookup(rows,18).size,1.5);
  assert.equal(lookup(rows,18.1).size,null);
  assert.equal(lookup(rows,47.2).size,null);
});
test('duplicate, invalid and outside velocity rows cannot size a main',()=>{
  for(const input of ['1,2,3,4','1,NaN,1,1','1,2,1,1\n1,3,1,1'])assert.ok(parseSheet(input).error);
  for(const flow of [1,100])assert.equal(lookup(parseSheet('18,'+flow+',1.5,1.5').rows,18).size,null);
});
