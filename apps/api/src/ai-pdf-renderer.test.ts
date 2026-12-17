import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { renderAiPages } from './ai-pdf-renderer.ts';

test('isolated CAD rendering keeps subpoint positions across process boundaries', async () => {
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([200,200]);
  for (let i=0;i<500;i++) page.drawLine({start:{x:10.125,y:40},end:{x:170.25,y:60+i/10}});
  const bytes=Buffer.from(await pdf.save());
  const [result]=await renderAiPages({bytes,pages:[1],width:500,vectors:true});
  assert.ok(result?.image?.length);
  assert.ok(result.lines?.some(([a,b,c,d])=>a===10.125 && b===160 && c===170.25 && d===140));
});
