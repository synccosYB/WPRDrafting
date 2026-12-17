import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type RenderedPage = { number: number; image: Buffer | null; lines?: import("../../../src/domain/plan-lines.ts").PlanLine[] };
export type PackedPage = Omit<RenderedPage,'lines'> & {data:Float64Array};
export type RenderRequest = { bytes: Buffer; pages: number[]; width: number; vectors?: boolean };

// PDF rendering allocates native buffers. A short-lived process releases them after each PDF.
export function renderAiPages(request: RenderRequest, validationAttempt = 1) {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  return new Promise<RenderedPage[]>((resolve, reject) => {
    const child = fork(fileURLToPath(new URL(`./ai-pdf-renderer-child.${extension}`, import.meta.url)), [], {
      env: {}, execArgv: extension === 'ts' ? ['--experimental-strip-types'] : [],
      serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      signal: AbortSignal.timeout(request.vectors ? (validationAttempt > 1 ? 135_000 : 90_000) : 40_000),
    });
    let pages: PackedPage[] | undefined;
    child.once('message', (message) => { if (Array.isArray(message)) pages = message; });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0 && pages) resolve(pages.map(({number,image,data})=>{
        const lines: NonNullable<RenderedPage['lines']> = [];
        for(let i=0;i<data.length;i+=4) lines.push([data[i]!,data[i+1]!,data[i+2]!,data[i+3]!]);
        return {number,image,lines};
      }));
      else reject(new Error(signal ? 'PDF renderer interrupted.' : 'PDF renderer exited without complete output.'));
    });
    child.send(request, (error) => {
      if (error) { child.kill(); reject(error); }
    });
  });
}
