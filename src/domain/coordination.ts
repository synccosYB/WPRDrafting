import {sameEvidence} from './plan-measurements.ts';
import { quantizeMm } from './calibration.ts';
import { gridToleranceMm } from './grid-alignment.ts';
import type { SavedBuildingSnapshot } from './saved-building.ts';

export type Evidence = { valueMm: number; checkMm: number; source: string; checkSource: string };
export type EnvelopeKind = 'structure' | 'shaft' | 'slab' | 'opening' | 'equipment' | 'clearance-zone';
export type Envelope = { kind: EnvelopeKind; padding: [Evidence, Evidence, Evidence] };
export type Endpoint = { key: string; vertex: number };
export type PenetrationDecision={
  key:string;state:'pending'|'accepted'|'rejected';submittedBy:string;reviewedBy?:string;
  opening:[Evidence,Evidence];sleeve?:[Evidence,Evidence];detail:string;firestop:string;review?:string;
};
export type CoordinationDraft = {
  penetrations?:PenetrationDecision[];
  datums: { floorId: string; evidence: Evidence }[];
  elevations: { key: string; vertices: Evidence[]; envelope?: Envelope }[];
  links: { from: Endpoint; to: Endpoint }[];
};
export type CoordinationRevision = { version: number; sourceSnapshotKey: string; draft: CoordinationDraft };
export const emptyCoordination = (): CoordinationDraft => ({datums: [], elevations: [], links: []});

export function verify(e: Evidence) {
  const source = e.source.trim().toLowerCase(), checkSource = e.checkSource.trim().toLowerCase();
  if (!source || !checkSource || sameEvidence(source,checkSource)) throw new RangeError('Provide two distinct independent evidence references.');
  if (!Number.isFinite(e.valueMm) || !Number.isFinite(e.checkMm) ||
      Math.abs(e.valueMm)>100_000_000 || Math.abs(e.checkMm)>100_000_000 ||
      Math.abs(e.valueMm-e.checkMm)>gridToleranceMm)
    throw new RangeError('Independent measurements must agree within 2 mm (before rounding).');
  return quantizeMm(e.valueMm);
}
function unique<T>(rows: readonly T[], key: (row: T) => string) {
  const result = new Map<string,T>();
  for (const row of rows) {
    const id = key(row);
    if (result.has(id)) throw new RangeError('Duplicate coordination entry.');
    result.set(id,row);
  }
  return result;
}
type Point3 = {x:number;y:number;z:number};
type Box = {min:Point3;max:Point3};
const axes = ['x','y','z'] as const;
function box(points: Point3[], padding: [number,number,number]): Box {
  const min = {x:0,y:0,z:0}, max = {...min};
  axes.forEach((axis,i)=>{
    min[axis] = Math.min(...points.map(p=>p[axis])) - padding[i]!;
    max[axis] = Math.max(...points.map(p=>p[axis])) + padding[i]!;
  });
  return {min,max};
}
// Closed segment against a conservative, axis-aligned envelope. Include touching
// and the 2 mm uncertainty band. Openings/shafts never imply automatic clearance.
export function clipBox(a:Point3,b:Point3,bounds:Box,margin:number) {
  let low=0, high=1;
  for(const axis of axes) {
    const v=b[axis]-a[axis], min=bounds.min[axis]-margin, max=bounds.max[axis]+margin;
    if(v===0) { if(a[axis]<min || a[axis]>max) return null; continue; }
    const p=(min-a[axis])/v, q=(max-a[axis])/v;
    low=Math.max(low,Math.min(p,q)); high=Math.min(high,Math.max(p,q));
    if(low>high) return null;
  }
  return {low,high};
}
export function hits(a:Point3,b:Point3,bounds:Box){
  return clipBox(a,b,bounds,gridToleranceMm)!==null;
}
function length3(points: Point3[]) {
  return quantizeMm(points.slice(1).reduce((sum,p,i)=>{const q=points[i]!; return sum+Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)},0));
}

export function coordinatedBuilding(snapshot: SavedBuildingSnapshot, record: CoordinationRevision | null) {
  const current = record?.sourceSnapshotKey === snapshot.snapshotKey;
  const draft = current && record ? record.draft : emptyCoordination();
  const floorsById = new Map(snapshot.floors.map(f=>[f.floorId,f]));
  const entries = unique(draft.elevations,e=>e.key);
  const datums = unique(draft.datums,d=>d.floorId);
  for (const d of draft.datums) {
    if(floorsById.get(d.floorId)?.status!=='registered') throw new RangeError('Floor must have a current verified grid and saved revision.');
    verify(d.evidence);
  }
  const known = new Map(snapshot.floors.flatMap(f=>f.objects.map(o=>[o.key,o] as const)));
  const assigned=new Set<string>();
  function reserve(measurement:Evidence){
    for(const value of [measurement.source,measurement.checkSource]){
      const ref=value.trim().toLowerCase();
      if(!ref.includes(' · annotation '))continue;
      if(assigned.has(ref))throw new RangeError('This plan annotation was already assigned. Check its object and vertex.');
      assigned.add(ref);
    }
  }
  for(const d of draft.datums)reserve(d.evidence);
  for(const e of draft.elevations) {
    for(const measurement of [...e.vertices,...(e.envelope?.padding??[])])reserve(measurement);
    const o=known.get(e.key);
    if(!o?.points?.length || !datums.has(o.floorId)) throw new RangeError('Object needs a registered floor and verified floor datum first.');
    if(e.vertices.length!==o.points.length) throw new RangeError('Verify every saved vertex; the vertex count must match.');
    e.vertices.forEach(verify);
    if(e.envelope) e.envelope.padding.forEach(p=>{
      if(p.valueMm<0||p.checkMm<0) throw new RangeError('Envelope padding cannot be negative.');
      verify(p);
    });
  }
  const floors=snapshot.floors.map(f=>{
    const datum=datums.get(f.floorId);
    const floorElevationMm=datum ? verify(datum.evidence) : null;
    const objects=f.objects.map(o=>{
      const entry=entries.get(o.key);
      // Absolute building Z is independently verified, not a sum of two
      // uncertain measurements. Relative height is a derived display value.
      const points=o.points?.map((p,i)=>({...p,z:entry?verify(entry.vertices[i]!):null}))??null;
      const needsReview=!points?.length||points.some(p=>p.z===null);
      const geometry = needsReview ? null : points as Point3[];
      const envelope=geometry && entry?.envelope ? {kind:entry.envelope.kind,
        bounds:box(geometry,entry.envelope.padding.map(verify) as [number,number,number])}:null;
      return {...o,points,needsReview,envelope};
    });
    return {...f,floorElevationMm,objects,unresolvedElevationCount:f.objectCount-objects.filter(o=>!o.needsReview).length};
  });
  const all=floors.flatMap(f=>f.objects);
  const objects=new Map(all.map(o=>[o.key,o]));
  const endpoint=(end:Endpoint)=>{
    const o=objects.get(end.key), p=o?.points?.[end.vertex];
    if(!o||!p||p.z===null||o.needsReview||!Number.isInteger(end.vertex)||
      !['pipe','duct'].includes(o.object.kind)||(end.vertex!==0&&end.vertex!==o.points!.length-1))
      throw new RangeError('Link only verified pipe or duct endpoints.');
    return {o,p:p as Point3};
  };
  const used=new Set<string>();
  const blockers=all.filter(o=>o.envelope && ['structure','slab','equipment','clearance-zone'].includes(o.envelope.kind));
  const links=draft.links.map(link=>{
    const {o:a,p:from}=endpoint(link.from), {o:b,p:to}=endpoint(link.to);
    if(a.floorId===b.floorId||a.object.discipline!==b.object.discipline||a.object.kind!==b.object.kind)
      throw new RangeError('Link matching trades and object types on different floors.');
    const horizontalErrorMm=Math.hypot(from.x-to.x,from.y-to.y);
    if(horizontalErrorMm>gridToleranceMm||Math.abs(from.z-to.z)<=gridToleranceMm)
      throw new RangeError('Cross-floor endpoints must align within 2 mm XY and have distinct verified elevations.');
    for(const end of [link.from,link.to]){
      const k=JSON.stringify([end.key,end.vertex]);
      if(used.has(k)) throw new RangeError('Endpoint already linked.');
      used.add(k);
    }
    const conflicts=blockers.filter(o=>o.key!==a.key&&o.key!==b.key&&hits(from,to,o.envelope!.bounds)).map(o=>o.key);
    return {...link,points:[from,to],discipline:a.object.discipline,lengthMm:length3([from,to]),
      horizontalErrorMm,conflicts,status:conflicts.length?'blocked' as const:'no-recorded-intersection' as const};
  });
  const schedule=all.filter(o=>o.object.kind!=='note'||o.envelope!==null).map(o=>({key:o.key,floorId:o.floorId,revisionNumber:o.revisionNumber,
    discipline:o.object.discipline,kind:o.object.kind,label:o.object.label??o.object.id,nominalSize:o.object.nominalSize??null,
    material:o.object.material??null,envelopeKind:o.envelope?.kind??null,envelopeDimensionsMm:o.envelope?{x:quantizeMm(o.envelope.bounds.max.x-o.envelope.bounds.min.x),y:quantizeMm(o.envelope.bounds.max.y-o.envelope.bounds.min.y),z:quantizeMm(o.envelope.bounds.max.z-o.envelope.bounds.min.z)}:null,quantity:1,lengthMm:o.needsReview||!['pipe','duct'].includes(o.object.kind)?null:length3(o.points as Point3[]),
    elevationMinMm:o.needsReview?null:Math.min(...o.points!.map(p=>p.z!)),
    elevationMaxMm:o.needsReview?null:Math.max(...o.points!.map(p=>p.z!)),needsReview:o.needsReview}));
  return {...snapshot,floors,coordination:{version:record?.version??0,status:!record?'not-configured' as const:current?'current' as const:'stale' as const,draft},
    links,schedule};
}
export type CoordinatedBuilding = ReturnType<typeof coordinatedBuilding>;

export function validServicePadding(e:Evidence|undefined){
  return !!e&&Math.min(quantizeMm(e.valueMm),quantizeMm(e.checkMm))>0;
}
export function missingMeasurements(model:CoordinatedBuilding){
  const items:{label:string;floorId:string;key?:string;fields:string[];service:boolean}[]=[];
  const elevations=new Map(model.coordination.draft.elevations.map(e=>[e.key,e]));
  for(const floor of model.floors){
    if(floor.floorElevationMm===null){
      items.push({label:floor.name+' · Floor datum',floorId:floor.floorId,fields:['Absolute Z'],service:false});
      continue;
    }
    for(const o of floor.objects){
      const service=['pipe','duct'].includes(o.object.kind);
      if(!service&&o.object.kind==='note'&&!o.envelope)continue;
      const entry=elevations.get(o.key);
      const fields:string[]=[];
      if(!entry)o.points?.forEach((p,i)=>fields.push('Z '+(i+1)+' · XY '+p.x+', '+p.y));
      for(const [i,axis] of ['X','Y','Z'].entries()){
        const pad=entry?.envelope?.padding[i];
        if(!pad||(service&&!validServicePadding(pad)))
          fields.push('Padding '+axis);
      }
      if(fields.length)items.push({label:[floor.name,o.object.discipline,o.object.label,o.object.id].filter(Boolean).join(' / '),
        floorId:floor.floorId,key:o.key,fields,service});
    }
  }
  return items;
}
