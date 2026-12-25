import assert from 'node:assert/strict';
import {test} from 'node:test';
import {plainSheet,sheetFrame} from './plain-sheet.ts';

const wall='<path fill="none" stroke="#8999aa" stroke-width=".7" d="M0 0L9 0"/>';
const part=(x:number,name:string,tag:string)=>'<g fill="#005aac"><title>'+name+' / block / 1A / Sink</title><path d="M0 0L1 1" fill="white" stroke="#005aac" stroke-width="1.3"/><text x="'+x+'" y="10" font-size="6" font-weight="bold">'+tag+'</text></g>';
const route='<g><title>P 1A to 2B</title><path fill="none" stroke="#007367" stroke-width="1.7" stroke-dasharray="6 3" d="M0 0L9 9"/><path d="M1 1" stroke="#bc1635" stroke-width="1.6"/></g>';
const svg='<svg viewBox="-5 -5 100 50"><text x="0" y="-36" font-size="9">P-A-101 / R0</text>'+wall+route+part(10,'Domestic water entry candidate','WS-001')+part(14,'Water heater','WH-002')+
  '<g><title>a / b</title><path d="M1 1" stroke="#b24200" stroke-width="2" fill="none"/><text x="8" y="8" font-size="7" fill="#94341d">C1</text></g>'+
  '<path stroke="#94341d" stroke-width=".7" d="M1 1L2 2"/><text x="3" y="3" font-size="6" font-weight="600" fill="#94341d" stroke="white" stroke-width="1.8" paint-order="stroke">P-D001 P-SAN 20.00 mm</text>'+
  '<text x="3" y="3" font-size="6" font-weight="600" fill="#475569" stroke="white" stroke-width="1.8" paint-order="stroke">KITCHEN</text></svg>';

test('the plain sheet keeps walls, routes, wall contacts, rooms and part names',()=>{
  const plain=plainSheet(svg);
  assert.ok(plain.includes(wall));
  assert.ok(plain.includes('stroke="#007367"')&&plain.includes('stroke="#bc1635"'));
  assert.ok(plain.includes('>KITCHEN<'));
  assert.ok(plain.includes('>Water entry<')&&plain.includes('>Water heater<'));
});
test('the plain sheet leaves out codes, lengths and crossing marks',()=>{
  const plain=plainSheet(svg);
  for(const gone of ['P-D001','WS-001','>C1<','#b24200','R0','dasharray'])assert.ok(!plain.includes(gone),gone);
});
test('names that would cover each other move apart',()=>{
  const spots=[...plainSheet(svg).matchAll(/y="([^"]+)" font-size="9"/g)].map(m=>Number(m[1]));
  assert.equal(spots.length,2);
  assert.ok(Math.abs(spots[0]!-spots[1]!)>=9);
});
test('reads the drawing area of a sheet',()=>{
  assert.deepEqual(sheetFrame(svg),{x:-5,y:-5,w:100,h:50});
  assert.equal(sheetFrame('<svg>'),null);
});
