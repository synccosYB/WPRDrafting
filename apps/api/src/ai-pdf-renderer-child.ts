import type { RenderRequest, RenderedPage } from './ai-pdf-renderer.ts';
import { renderPlanPages } from './plan-pdf.ts';

process.once('message', (request: RenderRequest) => {
  void (async () => {
    const images: RenderedPage[] = [];
    for await (const page of renderPlanPages(request.bytes, request.pages, request.width, request.vectors)) images.push(page);
    process.send!(images, (error) => {
      process.exitCode = error ? 1 : 0;
      process.disconnect();
    });
  })().catch(() => {
    process.exitCode = 1;
    process.disconnect();
  });
});
