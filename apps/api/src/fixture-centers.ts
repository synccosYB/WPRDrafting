import type { PlanLine } from '../../../src/domain/plan-lines.ts';
import type { parseDetection } from './ai-provider.ts';

type Point = { x: number; y: number };
type Fixture = ReturnType<typeof parseDetection>['fixtures'][number];

// Work in PDF points until the final calibrated conversion. No revision or reference inputs.
export function refineCenters(fixtures: Fixture[], lines: PlanLine[], width: number, height: number, scale: number) {
  const shapes = new Map<string,Point[]>();
  for (const fixture of fixtures) {
    if (fixture.uncertainty || !['Toilet', 'Floor drain'].includes(fixture.type)) continue;
    const b = fixture.box;
    // Measure whole symbols first. A cropped evidence box must never shift the midpoint.
    if (!shapes.has(fixture.type)) shapes.set(fixture.type, centers(fixture.type, lines, scale));
    const candidates = shapes.get(fixture.type)!.filter(p => contains(b,p,width,height));
    const center = candidates[0];
    if (candidates.length === 1 && center) {
      fixture.point = { x:center.x/width, y:center.y/height };
    } else {
      fixture.uncertainty = 'Expected one source center inside the evidence box. Found ' + candidates.length + '. Verify the symbol.';
      fixture.confidence = 'low';
    }
  }
}

function contains(b: Fixture['box'], {x,y}: Point, width:number, height:number) {
  return x >= b.x * width && x <= (b.x + b.width) * width &&
    y >= b.y * height && y <= (b.y + b.height) * height;
}

function centers(type: string, lines: PlanLine[], scale: number): Point[] {
    if (!Number.isFinite(scale) || scale <= 0) return [];
    const candidates: Point[] = [];
    let probes = 0;
    if (type === 'Toilet') {
      // A closed oval opening with a smaller waste outlet inside.
      const graph = new Map<string, Set<string>>();
      const key = (x: number, y: number) => x.toFixed(2) + ',' + y.toFixed(2);
      for (const [x,y,u,v] of lines) {

        const a = key(x,y), c = key(u,v);
        if (!graph.has(a)) graph.set(a, new Set());
        if (!graph.has(c)) graph.set(c, new Set());
        graph.get(a)!.add(c);
        graph.get(c)!.add(a);
      }
      const seen = new Set<string>();
      for (const start of graph.keys()) {
        if (seen.has(start)) continue;
        const group = new Set([start]);
        for (const id of group) {
          seen.add(id);
          for (const next of graph.get(id)!) group.add(next);
        }
        if (group.size < 12 || group.size > 1200 || [...group].some(id => graph.get(id)!.size !== 2)) continue;
        const points = [...group].map(id => id.split(',').map(Number));
        const xs = points.map(p => p[0]!), ys = points.map(p => p[1]!);
        const rx = (Math.max(...xs)-Math.min(...xs))/2, ry = (Math.max(...ys)-Math.min(...ys))/2;
        const x = Math.min(...xs)+rx, y = Math.min(...ys)+ry;
        if (Math.min(rx,ry)*scale < 95 || Math.max(rx,ry)*scale > 245 ||
          Math.max(rx,ry)/Math.min(rx,ry) < 1.1 || Math.max(rx,ry)/Math.min(rx,ry) > 1.65) continue;

        if (!points.every(p => Math.abs(Math.hypot((p[0]!-x)/rx,(p[1]!-y)/ry)-1) < 0.16)) continue;
        if (++probes > 128) return [];
        if (lines.some(([a,c,u,v]) => Math.hypot((a-x)/rx,(c-y)/ry)<0.8 && Math.hypot((u-x)/rx,(v-y)/ry)<0.8)) candidates.push({x,y});
      }
    } else {
      // Repeated parallel bars of equal extent bounded by a narrow trench.
      for (const vertical of [true,false]) {
        const bars = new Map<string, Set<number>>();
        for (const line of lines) {
          const [a,c,u,v] = line;
          const [x,y,end,last] = vertical ? [a,c,u,v] as const : [c,a,v,u] as const;
          if (Math.abs(x-end)>0.02 || Math.abs(last-y)*scale < 600) continue;
          const id = Math.min(y,last).toFixed(2)+','+Math.max(y,last).toFixed(2);
          if (!bars.has(id)) bars.set(id,new Set());
          bars.get(id)!.add(Number(x.toFixed(2)));
        }
        for (const [id,values] of bars) {
          if (values.size < 5 || values.size > 32) continue;
          const offsets = [...values].sort((a,b)=>a-b);
          const span = offsets.at(-1)!-offsets[0]!;
          if (span*scale<60 || span*scale>350 || offsets.some((v,i)=>i>0 && (v-offsets[i-1]!)*scale>65)) continue;
          const mid = offsets[0]!+span/2, along = id.split(',').map(Number).reduce((a,b)=>a+b)/2;
          candidates.push(vertical ? {x:mid,y:along} : {x:along,y:mid});
        }
      }
    }
    return candidates;
}

// Source-only measurements. No validation references, room labels or target selections.
export function measuredPrompt(prompt: string, rules: string[] | undefined, lines: PlanLine[], width: number, height: number, scale: number) {
  if (!rules?.some(rule => /\b(center|centre|midpoint)\b/i.test(rule)) || !lines.length ||
      ![width,height,scale].every(n => Number.isFinite(n) && n > 0)) return prompt;

  const shapes = ['Toilet','Floor drain'].flatMap(type =>
    centers(type, lines, scale).filter(p => contains({x:0,y:0,width:1,height:1},p,width,height)).sort((a,b)=>a.y-b.y || a.x-b.x).map(({x,y}) => ({
      shape: type === 'Toilet' ? 'oval with interior line' : 'parallel bars',
      x: x / width, y: y / height,
    })));
  if (!shapes.length || shapes.length > 64) return prompt;
  return prompt + '\nSource PDF geometry candidates (normalized centers from top left): ' +
    JSON.stringify(shapes) + '. These are geometric shapes only, listed top to bottom then left to right for equal y. Check relative position against neighboring symbols and landmarks before choosing. Independently verify identity, room and correspondence to visible linework. Never select a shape merely because it is listed. Report ambiguous or conflicting evidence.';
}

// A plumbing callout can identify a linear drain, but only the calibrated primary
// sheet supplies coordinates. Keep all schedule conflicts open for review.
export function refineDrainLocations(fixtures: Fixture[], lines: PlanLine[], width: number, height: number, scale: number) {
  let grates: Point[] | undefined;
  for (const f of fixtures) {
    if (!['Other fixture', 'Floor drain'].includes(f.type) || !/\b(trench|linear drain|grate)\b/i.test(f.evidence)) continue;
    grates ??= centers('Floor drain', lines, scale);
    const matches = grates.filter(p => contains(f.box,p,width,height));
    const [center] = matches;
    if (center && matches.length === 1) {
      f.point = { x: center.x / width, y: center.y / height };
    } else {
      f.uncertainty ??= 'No unique primary grate center. Verify the location before placement.';
      f.confidence = 'low';
    }
  }
}
