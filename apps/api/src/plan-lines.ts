import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api.js';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';

type Matrix = readonly [number, number, number, number, number, number];
const stroked = new Set<number>([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const maxLines = 20_000;

function compose([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function readMatrix(value: unknown): Matrix | undefined {
  return Array.isArray(value) && value.length === 6 && value.every(Number.isFinite) ? value as unknown as Matrix : undefined;
}

function readPath(path: Float32Array, matrix: Matrix, lines: PlanLine[], limit: number) {
  const [a, b, c, d, e, f] = matrix;
  const map = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f] as const;
  let previous: readonly [number, number] | undefined;
  let start = previous;
  // PDF.js constructPath packs move, line, cubic, quadratic, and close as codes 0–4.
  for (let i = 0; i < path.length && lines.length <= limit;) {
    const op = path[i++];
    const count = op === 0 || op === 1 ? 2 : op === 2 ? 6 : op === 3 ? 4 : 0;
    if (op === undefined || op < 0 || op > 4 || i + count > path.length) return;
    const target = op === 4 ? start : map(path[i + count - 2]!, path[i + count - 1]!);
    // Subdivide Bezier paths for detailed measurements only. Keep normal snap payloads small.
    if (limit > maxLines && previous && target && (op === 2 || op === 3)) {
      const [a,b] = previous, [u,v] = target;
      const [cx,cy] = map(path[i]!, path[i+1]!);
      const [dx,dy] = op === 2 ? map(path[i+2]!, path[i+3]!) : [cx,cy] as const;
      const length = Math.hypot(cx-a,cy-b)+Math.hypot(dx-cx,dy-cy)+Math.hypot(u-dx,v-dy);
      const n = Math.min(128, Math.max(4, Math.ceil(Math.sqrt(length*60))));
      let x=a, y=b;
      for (let j=1; j<=n && lines.length<=limit; j++) {
        const t=j/n, s=1-t;
        const at = (p:number,c:number,d:number,q:number) => op===2 ?
          s*s*s*p+3*s*s*t*c+3*s*t*t*d+t*t*t*q : s*s*p+2*s*t*c+t*t*q;
        const nx=at(a,cx,dx,u), ny=at(b,cy,dy,v);
        if (Math.hypot(nx-x,ny-y)>0.0001) lines.push([x,y,nx,ny]);
        x=nx; y=ny;
      }
    }
    i += count;
    if (op === 0) start = target;
    if ((op === 1 || op === 4) && previous && target && Math.hypot(target[0] - previous[0], target[1] - previous[1]) > 0.01) {
      lines.push([...previous, ...target]);
    }
    previous = target;
  }
}

export async function readPageLines(page: PDFPageProxy, limit = maxLines): Promise<PlanLine[]> {
  const view = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const initial = readMatrix(view.transform);
  if (!initial) return [];
  let matrix = initial;
  const stack: Matrix[] = [];
  const lines: PlanLine[] = [];
  for (const [index, op] of fnArray.entries()) {
    const args = argsArray[index] as unknown[] | null;
    if (op === OPS.save || op === OPS.paintFormXObjectBegin || op === OPS.beginGroup) stack.push(matrix);
    if (op === OPS.restore || op === OPS.paintFormXObjectEnd || op === OPS.endGroup) matrix = stack.pop() ?? initial;
    const transform = readMatrix(op === OPS.transform ? args : op === OPS.paintFormXObjectBegin ? args?.[0] : undefined);
    if (transform) matrix = compose(matrix, transform);
    if (op === OPS.constructPath && typeof args?.[0] === 'number' && stroked.has(args[0])) {
      const data: unknown = Array.isArray(args[1]) ? args[1][0] : null;
      if (data instanceof Float32Array) readPath(data, matrix, lines, limit);
      if (lines.length > limit) return [];
    }
  }
  return lines;
}
