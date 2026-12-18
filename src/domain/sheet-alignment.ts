import type { Point } from './calibration.ts';

export type PairInput = { sheetId: string; controls:number; rows: string; symbols:string; verified: true };
export type SheetSize = { widthPoints: number; heightPoints: number };
export type Alignment = ReturnType<typeof alignSheets>;
const distance = (a:Point,b:Point) => Math.hypot(a.x-b.x,a.y-b.y);
function point(x:string,y:string,size:SheetSize) {
  if (![x,y].every(v => /^\d+(?:\.\d+)?$/.test(v)) || +x > size.widthPoints || +y > size.heightPoints)
    throw new RangeError('Use PDF points inside the selected page.');
  return {x:+x,y:+y};
}
function spread(points:Point[]) {
  let span = 0, area = 0;
  for (const a of points) for (const b of points) {
    span = Math.max(span,distance(a,b));
    for (const c of points) area = Math.max(area,Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)));
  }
  if (!span || area < span*span*0.01) throw new RangeError('Spread each group across the plan in both directions.');
}
const mean = (ps:Point[]) => ({x:ps.reduce((n,p)=>n+p.x,0)/ps.length,y:ps.reduce((n,p)=>n+p.y,0)/ps.length});
export function alignSheets(rows:string, plumbing:SheetSize, architectural:SheetSize, mmPerPoint:number,count=3) {
  if (![mmPerPoint,plumbing.widthPoints,plumbing.heightPoints,architectural.widthPoints,architectural.heightPoints]
    .every(v=>Number.isFinite(v)&&v>0)) throw new RangeError('Confirm the scale and both page sizes.');
  const lines=rows.trim().split(/\r?\n/);
  if (!Number.isInteger(count) || count<3 || lines.length<count+3 || lines.length>32) throw new RangeError('Use at least 3 controls and 3 independent checks, up to 32 points total.');
  const pairs=lines.map(line=>{
    const fields=line.split(/[,\t]/).map(s=>s.trim());
    const [name,x,y,u,v]=fields;
    if (fields.length!==5 || !name || name.length>80) throw new RangeError('Each row needs a unique point name and four coordinates.');
    return {name,p:point(x!,y!,plumbing),a:point(u!,v!,architectural)};
  });
  const controls=pairs.slice(0,count);
  for (const key of ['p','a'] as const) {
    spread(controls.map(r=>r[key]));
    spread(pairs.slice(count).map(r=>r[key]));
  }
  // Orientation-preserving least-squares similarity. Never use holdouts to fit.
  const from=mean(controls.map(r=>r.p)), to=mean(controls.map(r=>r.a));
  let dot=0,cross=0,sum=0;
  for (const r of controls) {
    const x=r.p.x-from.x,y=r.p.y-from.y,u=r.a.x-to.x,v=r.a.y-to.y;
    dot+=x*u+y*v; cross+=x*v-y*u; sum+=x*x+y*y;
  }
  const c=dot/sum,s=cross/sum,ratio=Math.hypot(c,s);
  if (!Number.isFinite(ratio)||ratio<=0) throw new RangeError('Invalid transform.');
  for (const [i,r] of pairs.entries()) {
    if (pairs.slice(0,i).some(q=>q.name.toLowerCase()===r.name.toLowerCase() ||
      Math.min(distance(q.p,r.p)*ratio,distance(q.a,r.a))*mmPerPoint<=2))
      throw new RangeError('Use distinct landmarks for controls and checks.');
  }
  const transform={from,to,c,s};
  const errors=pairs.map(({p,a,name},i)=>({name,control:i<count,mm:distance(project(p,transform),a)*mmPerPoint}));
  const maximum=Math.max(...errors.map(r=>r.mm));
  return {landmarks:pairs.map(r=>r.p),errors,maximum,passed:maximum<=2,transform,plumbing,architectural};
}
function project(p:Point,{from,to,c,s}:{from:Point;to:Point;c:number;s:number}) {
  const x=p.x-from.x,y=p.y-from.y;
  return {x:to.x+c*x-s*y,y:to.y+s*x+c*y};
}
export function transferPoint(x:string,y:string,alignment:Alignment) {
  if (!alignment.passed) throw new RangeError('Alignment exceeds 2 mm.');
  const q=project(point(x,y,alignment.plumbing),alignment.transform);
  if (q.x<0||q.y<0||q.x>alignment.architectural.widthPoints||q.y>alignment.architectural.heightPoints)
    throw new RangeError('Point maps outside the architectural page.');
  return q;
}

// A point lies in the convex hull iff it belongs to a triangle of landmarks.
function surrounded(p:Point,points:Point[]) {
  const side=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  for(const [i,a] of points.entries()) for(const [j,b] of points.entries()) {
    if(j<=i) continue;
    for(const c of points.slice(j+1)) {
      if(Math.abs(side(a,b,c))<1e-9) continue;
      const signs=[side(a,b,p),side(b,c,p),side(c,a,p)];
      if(signs.every(v=>v>=0)||signs.every(v=>v<=0)) return true;
    }
  }
  return false;
}

export function mapSymbols(text:string,result:Alignment) {
  if (!text.trim() || !result.passed) return [];
  const lines=text.trim().split(/\r?\n/);
  if(lines.length>40) throw new RangeError('Use up to 40 symbols.');
  return lines.map(line=>{
    const [name,x,y,...extra]=line.split(/[,\t]/).map(v=>v.trim());
    if(!name||!x||!y||extra.length||name.length>80) throw new RangeError('Enter symbol name, X, Y.');
    const source=point(x,y,result.plumbing);
    return {name,source,position:transferPoint(x,y,result),inside:surrounded(source,result.landmarks)};
  });
}
