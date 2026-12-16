import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { LibreDwg } from '@mlightcad/libredwg-web';

const require = createRequire(import.meta.url);
const wasm = resolve(dirname(require.resolve('@mlightcad/libredwg-web')), '../wasm');
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('DWG decoder requires input and output paths.');
const decoder = await LibreDwg.create(wasm + '/');
const bytes = Uint8Array.from(await readFile(input));
const dxf = decoder.dwg_write_dxf(bytes.buffer);
if (!dxf?.length || dxf.byteLength > 100 * 1024 * 1024) process.exit(2);
await writeFile(output, dxf);
