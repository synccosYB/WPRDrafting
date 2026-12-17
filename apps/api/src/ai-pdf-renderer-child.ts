import type { RenderRequest, PackedPage } from './ai-pdf-renderer.ts';
import { renderPlanPages } from './plan-pdf.ts';

process.once('message', (request: RenderRequest) => {
  void (async () => {
    const images: PackedPage[] = [];
    for await (const page of renderPlanPages(request.bytes, request.pages, request.width, request.vectors)) {
      // A single typed array avoids cloning hundreds of thousands of small arrays across IPC.
      const data = new Float64Array(page.lines.length * 4);
      for (let i=0;i<page.lines.length;i++) data.set(page.lines[i]!,4*i);
      images.push({number:page.number, image:page.image, data});
    }
    process.send!(images, (error) => {
      process.exitCode = error ? 1 : 0;
      process.disconnect();
    });
  })().catch(() => {
    process.exitCode = 1;
    process.disconnect();
  });
});
