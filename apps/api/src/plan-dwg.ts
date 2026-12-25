import {lineSymbols} from './line-symbols.ts';
import { acceptanceToleranceMm } from '../../../src/domain/plan-acceptance.ts';
import { MM_PER_PDF_POINT } from '../../../src/domain/calibration.ts';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { RequestError } from './accounts.ts';

const run = promisify(execFile);
const point = z.object({ x: z.number(), y: z.number() });
const dwgSheets = z.array(z.object({
  modelFrame:z.strictObject({left:z.number(),bottom:z.number(),right:z.number(),top:z.number(),mmPerUnit:z.number().positive()}).optional(),
  layout: z.string().max(255), scale: z.number().positive(),
  dimensions: z.array(z.object({
    id: z.string(), label: z.string(), lengthMm: z.number().positive(), start: point, end: point,
  })).max(2000),
})).min(1).max(20);

export type CadSheet = z.infer<typeof dwgSheets>[number];

// Check the actual indexed PDF, including page-size rounding, before storage.
export function verifyCadPreview(cad:CadSheet[],pages:readonly {widthPoints:number;heightPoints:number}[]){
  if(cad.length!==pages.length)throw new RequestError(422,'CAD preview page count changed.');
  cad.forEach(({scale,modelFrame,dimensions},index)=>{
    const page=pages[index]!;
    const mm=scale*MM_PER_PDF_POINT;
    if(modelFrame){
      const {left,right,top,bottom,mmPerUnit}=modelFrame;
      const offset=Math.hypot((right-left)*mmPerUnit-page.widthPoints*mm,
        (top-bottom)*mmPerUnit-page.heightPoints*mm);
      if(!(offset<=acceptanceToleranceMm))
        throw new RequestError(422,'Model preview extent differs from native geometry by more than 2 mm.');
    }
    for(const {start,end,lengthMm} of dimensions){
      const error=Math.abs(Math.hypot(end.x-start.x,end.y-start.y)*mm-lengthMm);
      if(!(error<=acceptanceToleranceMm))
        throw new RequestError(422,'A projected CAD dimension differs from its native length by more than 2 mm.');
    }
  });
}

const drawing = z.object({
  skippedCells:z.number().int().nonnegative().optional(),
  fireReferences:z.array(z.string()).max(128).optional(),
  strokes:z.array(z.tuple([z.string(),z.number(),z.number(),z.number(),z.number()])).max(30000).optional(),
  unclassified:z.object({
    symbols:z.array(z.object({handle:z.string().min(1).max(128),point,room:z.string().optional(),kind:z.number().int().nonnegative()})).max(2000),
    types:z.array(z.object({name:z.string().max(140),layer:z.string().max(100),image:z.string().max(32000)})).max(96),
    overflow:z.number().int().nonnegative()
  }).optional(),
  viewport:z.string().optional(),title:z.string().optional(),
  traces:z.array(z.object({name:z.string(),cells:z.number().int().nonnegative(),rooms:z.array(z.string()),parts:z.array(z.array(z.array(point).min(3).max(8192)).nonempty()).nonempty()})).optional(),
  units:z.array(z.object({handle:z.string(),label:z.string(),area:z.number().positive(),rooms:z.array(z.string()),rings:z.array(z.array(point).min(3)).nonempty()})).optional(),
  coordination:z.array(z.string()).optional(),
  building:z.object({
    controls:z.array(z.object({vertical:z.string().min(1),horizontal:z.string().min(1),point,model:point})).max(4096).optional(),
    checks:z.array(z.object({captionDelta:z.number().nonnegative().optional(),geometryDelta:z.number().nonnegative().optional(),anchors:z.array(z.object({point,model:point})).length(2).optional(),viewport:z.string(),handle:z.string(),label:z.string(),display:z.string().optional(),measuredMm:z.number().positive().optional(),delta:z.number().nonnegative().nullable()})).max(40000),
    restrictions:z.array(z.object({handle:z.string(),layer:z.string(),start:point,end:point})).max(30000),
    notes:z.array(z.object({handle:z.string(),text:z.string(),point})).max(10000),
  }).optional(),
  layout:z.string(),mmPerPoint:z.number().positive(),skipped:z.number().int().nonnegative(),
  walls:z.array(z.tuple([point,point])).max(30000),wallHandles:z.array(z.string()).max(30000).optional(),
  marks:z.array(z.object({trade:z.string(),code:z.string(),point,strokeCenter:point.optional(),face:point.optional(),flush:z.string().optional(),openFaceOwner:z.string().optional(),directTag:z.string().optional(),partitions:z.array(z.string()).optional(),zoneOwner:z.string().optional(),wallOwner:z.string().optional(),pathOwner:z.string().optional(),handle:z.string(),source:z.string(),mode:z.enum(['block','concept'])})).max(5000),
});
const hits = z.object({drawings:z.array(drawing).max(64).optional(),dimensions:z.array(z.object({layout:z.string(),handle:z.string(),label:z.string(),native:z.number(),delta:z.number(),step:z.number(),explained:z.boolean()})).max(40000),hits:z.array(z.object({viewport:z.string().optional(),layout:z.string(),kind:z.string(),handle:z.string(),point,number:z.string().optional(),annotation:z.boolean().optional(),apartment:z.string().optional(),bubble:z.string().optional(),anchor:point.optional(),textPoint:point.optional(),jambVerified:z.boolean().optional(),compartment:z.boolean().optional(),tagHandle:z.string().optional(),parts:z.array(z.string()).length(2).optional(),region:z.object({supplemental:z.boolean(),layers:z.array(z.string()),printed:z.array(z.object({handle:z.string(),sqft:z.number().nonnegative()})),rings:z.array(z.array(point).min(3).max(4096)).nonempty(),area:z.number().positive(),curved:z.boolean(),curveError:z.number().nonnegative().optional(),doors:z.array(z.object({handle:z.string(),width:z.number().positive(),error:z.number().nonnegative().optional()})),walls:z.array(z.string())}).nullish(),room:z.object({points:z.array(point).length(4),width:z.number().positive(),depth:z.number().positive(),gap:z.number().nonnegative(),thresholds:z.array(z.string()).optional(),edgeGaps:z.array(z.number().nonnegative()).length(4),walls:z.array(z.string())}).nullish(),reason:z.string(),check:point.nullable(),method:z.string()})).max(10000)});
export function convertDwg(bytes: Buffer, sha256: string) { return processCad(bytes,sha256,false); }
type Frame = Pick<CadSheet,'modelFrame'|'scale'>;
export function scanFixtures(bytes: Buffer, sha256: string, frame?:Frame) { return processCad(bytes,sha256,true,frame); }
export function scanArchitecture(bytes:Buffer,sha256:string,frame?:Frame){return processCad(bytes,sha256,'architecture',frame);}
function processCad(bytes: Buffer, sha256: string, scan:true|'architecture',frame?:Frame):Promise<z.infer<typeof hits>>;
function processCad(bytes: Buffer, sha256: string, scan:false):Promise<{bytes:Buffer;sheets:CadSheet[]}>;
async function processCad(bytes: Buffer, sha256: string, scan:boolean|'architecture',frame?:Frame):Promise<z.infer<typeof hits>|{bytes:Buffer;sheets:CadSheet[]}> {
  const folder = await mkdtemp(join(tmpdir(), 'wpr-dwg-'));
  const input = join(folder, 'source.dwg');
  const dxf = join(folder, 'drawing.dxf');
  const pdf = join(folder, 'plan.pdf');
  const info = join(folder, 'dimensions.json');
  try {
    await writeFile(input, bytes);
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const worker = fileURLToPath(new URL(`./dwg-decode.${extension}`, import.meta.url));
    await run(process.execPath, [worker, input, dxf], {
      timeout: scan ? 90_000 : 18_000, maxBuffer: 256 * 1024, cwd: folder, env: {},
    }).catch((error:{killed?:boolean;signal?:string;code?:string|number}) => {
      if(error.killed||error.signal)throw new RequestError(503,'The DWG decoder timed out or was interrupted.');
      if(error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw new RequestError(422,'The DWG decoder exceeded its message limit.');
      throw new RequestError(422, 'The DWG could not be decoded. Check the file and re-export the sheet.');
    });
    const python = process.env.WPR_CAD_PYTHON ?? 'python3';
    const script = resolve('apps/api/src/dwg-render.py');
    await run(python, ['-I', script, dxf, pdf, info, sha256,String(acceptanceToleranceMm),
      JSON.stringify(frame?.modelFrame?{...frame.modelFrame,scale:frame.scale}:null),...(scan==='architecture'?['--architecture']:scan?['--fixtures']:[])], {
      timeout: 150_000, maxBuffer: 256 * 1024, cwd: folder,
      env: { PATH: process.env.PATH, MPLCONFIGDIR: folder },
    }).catch((error: { code?: number | string; stderr?: string; killed?: boolean }) => {
      if (error.code === 2) throw new RequestError(422, error.stderr?.trim().split('\n').at(-1) || 'The DWG layout cannot be plotted.');
      if (error.killed) throw new RequestError(422, 'The DWG took too long to plot. Export fewer layouts and try again.');
      throw new RequestError(503, 'DWG plotting is unavailable on this server.');
    });
    if(scan){
      if((await stat(info)).size>10*1024*1024)throw new RequestError(422,'Too many fixture symbols.');
      const result=hits.parse(JSON.parse(await readFile(info,'utf8')));
      for(const g of result.drawings??[]){
        if(g.strokes&&g.unclassified)lineSymbols({...g,unclassified:g.unclassified},g.strokes);
        delete g.strokes;
      }
      return result;
    }
    if ((await stat(pdf)).size > 100 * 1024 * 1024 || (await stat(info)).size > 10 * 1024 * 1024) {
      throw new RequestError(422, 'The plotted drawing is too large. Export fewer layouts and try again.');
    }
    return { bytes: await readFile(pdf), sheets: dwgSheets.parse(JSON.parse(await readFile(info, 'utf8'))) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
