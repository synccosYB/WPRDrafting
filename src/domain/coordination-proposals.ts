import { coordinatedBuilding } from './coordination.ts';
import type { CoordinationRevision, Endpoint } from './coordination.ts';
import { gridToleranceMm } from './grid-alignment.ts';
import type { SavedBuildingSnapshot } from './saved-building.ts';

type Link = {from:Endpoint;to:Endpoint};
export type CoordinationProposal = {
  key:string;
  kind:'verify-grid'|'verify-datum'|'verify-elevation'|'review-blocked'|'review-ambiguous'|'connect';
  title:string;
  detail:string;
  link?:Link;
};
const endpointKey=(e:Endpoint)=>JSON.stringify([e.key,e.vertex]);
const pairKey=(a:Endpoint,b:Endpoint)=>JSON.stringify([endpointKey(a),endpointKey(b)].sort());

/** Constraint-based coordination agent. It never creates coordinates or measurements.
 * Every proposed change can be independently recalculated from a saved model.
 */
export function coordinationProposals(snapshot:SavedBuildingSnapshot, record:CoordinationRevision|null) {
  const model=coordinatedBuilding(snapshot,record);
  const proposals:CoordinationProposal[]=[];
  let limited=false;
  function add(p:CoordinationProposal) {
    if(proposals.length<100) proposals.push(p); else limited=true;
  }
  const floorNames=new Map(model.floors.map(f=>[f.floorId,f.name]));
  const objects=new Map(model.floors.flatMap(f=>f.objects.map(o=>[o.key,o] as const)));
  const label=(key:string)=>{
    const o=objects.get(key);
    return o?floorNames.get(o.floorId)+' / '+(o.object.label??o.object.id)+' (drawing R'+o.revisionNumber+')':key;
  };
  for(const l of model.links) if(l.status==='blocked') add({key:pairKey(l.from,l.to),kind:'review-blocked',
    title:'Review blocked connection: '+label(l.from.key)+' → '+label(l.to.key),
    detail:'Recorded envelope intersection: '+l.conflicts.map(label).join(', ')+'. Resolve against verified source evidence; never infer an opening.'});
  for(const f of model.floors) {
    if(f.status!=='registered') {
      if(f.objectCount>0) add({key:f.floorId,kind:'verify-grid',title:f.name+': verify shared grid',
        detail:'Saved drawing R'+f.revisionNumber+' cannot project into the shared grid until its registration is current.'});
      continue;
    }
    if(f.floorElevationMm===null&&f.objectCount>0) {
      add({key:f.floorId,kind:'verify-datum',title:f.name+': verify floor datum',
        detail:'Obtain two independent absolute elevation measurements agreeing within 2 mm. Do not assume zero.'});
      continue;
    }
    for(const o of f.objects) if(o.needsReview) add({key:o.key,kind:'verify-elevation',title:label(o.key)+': verify object elevations',
      detail:'Verify every saved vertex using independent elevation evidence; absent measurements remain unresolved.'});
  }
  const used=new Set(model.links.flatMap(l=>[endpointKey(l.from),endpointKey(l.to)]));
  const endpoints=model.floors.flatMap(f=>f.objects.flatMap(o=>{
    if(o.needsReview||!o.points||!['pipe','duct'].includes(o.object.kind)) return [];
    return [...new Set([0,o.points.length-1])].flatMap(vertex=>{
      const end={key:o.key,vertex},p=o.points![vertex]!;
      if(p.z===null||used.has(endpointKey(end))) return [];
      return [{end,p:{...p,z:p.z},floorId:f.floorId,discipline:o.object.discipline,kind:o.object.kind,
        size:o.object.nominalSize??null,material:o.object.material??null}];
    });
  })).sort((a,b)=>endpointKey(a.end).localeCompare(endpointKey(b.end)));
  // Bound work rather than silently produce a partial set of ambiguous matches.
  if(endpoints.length>2000) return {proposals,limited:true,baseVersion:model.coordination.version};
  type E=typeof endpoints[number];
  const buckets=new Map<string,E[]>();
  const cell=(e:E,x:number,y:number)=>JSON.stringify([e.discipline,e.kind,x,y]);
  for(const e of endpoints) {
    const key=cell(e,Math.floor(e.p.x/gridToleranceMm),Math.floor(e.p.y/gridToleranceMm));
    const list=buckets.get(key)??[];list.push(e);buckets.set(key,list);
  }
  const neighbors=new Map<string,E[]>();
  for(const e of endpoints) {
    const i=Math.floor(e.p.x/gridToleranceMm),j=Math.floor(e.p.y/gridToleranceMm),match:E[]=[];
    for(let x=-1;x<=1;x++) for(let y=-1;y<=1;y++) {
      for(const other of buckets.get(cell(e,i+x,j+y))??[]) {
        if(e.floorId===other.floorId||Math.abs(e.p.z-other.p.z)<=gridToleranceMm||
          Math.hypot(e.p.x-other.p.x,e.p.y-other.p.y)>gridToleranceMm) continue;
        if(match.length<2) match.push(other);
      }
    }
    neighbors.set(endpointKey(e.end),match);
  }
  const reviewed=new Set<string>();
  let examined=0;
  for(const e of endpoints) {
    const matches=neighbors.get(endpointKey(e.end))??[];
    if(matches.length>1) {
      add({key:endpointKey(e.end),kind:'review-ambiguous',title:label(e.end.key)+' / vertex '+(e.end.vertex+1)+': ambiguous endpoints',
        detail:'Multiple verified cross-floor endpoints are within 2 mm XY. Confirm the intended connection; no automatic link.'});continue;
    }
    const other=matches[0];if(!other||neighbors.get(endpointKey(other.end))?.length!==1)continue;
    const key=pairKey(e.end,other.end);if(reviewed.has(key))continue;reviewed.add(key);
    if(++examined>100){limited=true;break;}
    const link={from:e.end,to:other.end};
    const title=label(e.end.key)+' / vertex '+(e.end.vertex+1)+' → '+label(other.end.key)+' / vertex '+(other.end.vertex+1);
    // Validate the candidate through the very same canonical coordination derivation
    // that runs for manual writes. No independent geometry store.
    const next=coordinatedBuilding(snapshot,{version:model.coordination.version+1,sourceSnapshotKey:snapshot.snapshotKey,
      draft:{...model.coordination.draft,links:[...model.coordination.draft.links,link]}});
    const result=next.links.at(-1)!;
    if(result.status==='blocked') {
      add({key,kind:'review-blocked',title:'Blocked candidate: '+title,
        detail:'Intersects recorded envelope: '+result.conflicts.map(label).join(', ')+'. Connection cannot be approved from this proposal.'});continue;
    }
    if(!e.size||!other.size||e.size!==other.size||!e.material||!other.material||e.material!==other.material) {
      add({key,kind:'review-ambiguous',title:'Confirm route compatibility: '+title,
        detail:'Aligned endpoints lack matching explicit nominal size and material. Verify the engineering intent; no proposed write.'});continue;
    }
    add({key,kind:'connect',title:'Proposed connection: '+title,
      detail:'XY discrepancy '+result.horizontalErrorMm.toFixed(3)+' mm; derived length '+result.lengthMm+' mm. Same trade/type/size/material. No recorded intersection; not a clearance or engineering approval.',
      link});
  }
  return {proposals,limited,baseVersion:model.coordination.version};
}
