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
  layout: z.string().max(255), scale: z.number().positive(),
  dimensions: z.array(z.object({
    id: z.string(), label: z.string(), lengthMm: z.number().positive(), start: point, end: point,
  })).max(2000),
})).min(1).max(20);

export type CadSheet = z.infer<typeof dwgSheets>[number];

export function convertDwg(bytes: Buffer, sha256: string) {
  return withDecodedDwg(bytes, async (folder, dxf, python) => {
    const pdf = join(folder, 'plan.pdf');
    const info = join(folder, 'dimensions.json');
    const script = resolve('apps/api/src/dwg-render.py');
    await run(python, ['-I', script, dxf, pdf, info, sha256], {
      timeout: 45_000, maxBuffer: 256 * 1024, cwd: folder,
      env: { PATH: process.env.PATH, MPLCONFIGDIR: folder },
    }).catch((error: { code?: number | string; stderr?: string; killed?: boolean }) => {
      if (error.code === 2) throw new RequestError(422, error.stderr?.trim().split('\n').at(-1) || 'The DWG layout cannot be plotted.');
      if (error.killed) throw new RequestError(422, 'The DWG took too long to plot. Export fewer layouts and try again.');
      throw new RequestError(503, 'DWG plotting is unavailable on this server.');
    });
    if ((await stat(pdf)).size > 100 * 1024 * 1024 || (await stat(info)).size > 10 * 1024 * 1024) {
      throw new RequestError(422, 'The plotted drawing is too large. Export fewer layouts and try again.');
    }
    return { bytes: await readFile(pdf), sheets: dwgSheets.parse(JSON.parse(await readFile(info, 'utf8'))) };
  });
}

export function independentStudy(bytes: Buffer, sha256: string) {
  return withDecodedDwg(bytes, async (folder, dxf, python) => {
    const output = join(folder, 'study.zip');
    await run(python, ['-I', resolve('apps/api/src/independent.py'), dxf, output, sha256], {
      timeout: 90_000, maxBuffer: 256 * 1024, cwd: folder,
      env: { PATH: process.env.PATH, MPLCONFIGDIR: folder },
    }).catch(() => {
      throw new RequestError(422, 'Study unavailable. Check floor titles, inch units, room labels and architectural fixture groups.');
    });
    if ((await stat(output)).size > 100 * 1024 * 1024) throw new RequestError(422, 'Study exceeds 100 MB.');
    return readFile(output);
  });
}

async function withDecodedDwg<T>(bytes: Buffer, action: (folder: string, dxf: string, python: string) => Promise<T>) {
  const folder = await mkdtemp(join(tmpdir(), 'wpr-dwg-'));
  const input = join(folder, 'source.dwg');
  const dxf = join(folder, 'drawing.dxf');
  try {
    await writeFile(input, bytes);
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const worker = fileURLToPath(new URL(`./dwg-decode.${extension}`, import.meta.url));
    await run(process.execPath, [worker, input, dxf], {
      timeout: 18_000, maxBuffer: 256 * 1024, cwd: folder, env: {},
    }).catch(() => { throw new RequestError(422, 'The DWG could not be decoded. Check the file and re-export the sheet.'); });
    const python = process.env.WPR_CAD_PYTHON ?? 'python3';
    return await action(folder, dxf, python);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
