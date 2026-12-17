import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type RenderedPage = { number: number; image: Buffer | null; lines?: import("../../../src/domain/plan-lines.ts").PlanLine[] };
export type RenderRequest = { bytes: Buffer; pages: number[]; width: number; vectors?: boolean };

// PDF rendering allocates native buffers. A short-lived process releases them after each PDF.
export function renderAiPages(request: RenderRequest) {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  return new Promise<RenderedPage[]>((resolve, reject) => {
    const child = fork(fileURLToPath(new URL(`./ai-pdf-renderer-child.${extension}`, import.meta.url)), [], {
      env: {}, execArgv: extension === 'ts' ? ['--experimental-strip-types'] : [],
      serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      signal: AbortSignal.timeout(40_000),
    });
    let pages: RenderedPage[] | undefined;
    child.once('message', (message) => { if (Array.isArray(message)) pages = message; });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0 && pages) resolve(pages);
      else reject(new Error('PDF rendering process did not complete.'));
    });
    child.send(request, (error) => {
      if (error) { child.kill(); reject(error); }
    });
  });
}
