import test from 'node:test';
import assert from 'node:assert/strict';
import { coordinationProposals } from './coordination-proposals.ts';
import { coordinatedBuilding, emptyCoordination } from './coordination.ts';
import type { CoordinationDraft, Evidence } from './coordination.ts';
import { savedBuildingSnapshot } from './saved-building.ts';
import type { SavedBuildingFloor } from './saved-building.ts';

const mapping={version:1,sourcePageId:'sheet',sourceVersion:1,sourceChecksum:'sha'};
const transform={sourcePageId:'sheet',sourceVersion:1,scale:48,origin:{x:0,y:0},rotation:0,handedness:1 as const,status:'confirmed' as const};
const p={x:0,y:0}, q={x:100,y:0}, r={x:0,y:100};
const pipe={id:'pipe',kind:'pipe' as const,discipline:'Plumbing' as const,nominalSize:'50 mm',material:'PVC',points:[p,q]};
const structure={id:'slab',kind:'note' as const,discipline:'BIM' as const,points:[p]};
function floor(floorId:string,root:boolean):SavedBuildingFloor{
  return {floorId,name:floorId,mapping,revision:{number:1,mappingVersion:1,sourceChecksum:'sha',underlay:{visible:true,opacity:.5},
    transform,objects:root?[pipe,structure]:[pipe]},calibration:{id:root?1:2,mappingVersion:1,sourcePageId:'sheet',transform,
      verification:{passed:true,errorMm:0},gridEvidence:root?null:{rootCalibrationId:1,referenceFloorId:'lower',referenceCalibrationId:1,
        matches:[p,q,r].map(v=>({reference:v,target:v})),errorsMm:[0,0,0]}}};
}
const grid={referenceFloorId:'lower',referenceCalibrationId:1};
const snapshot=savedBuildingSnapshot('p',grid,[floor('lower',true),floor('upper',false)]);
const lower=snapshot.floors[0]!.objects[0]!.key, upper=snapshot.floors[1]!.objects[0]!.key, slab=snapshot.floors[0]!.objects[1]!.key;
const ev=(valueMm:number,checkMm=valueMm):Evidence=>({valueMm,checkMm,source:'Synthetic survey A',checkSource:'Synthetic CAD B'});
const draft:CoordinationDraft={datums:[{floorId:'lower',evidence:ev(0,2)},{floorId:'upper',evidence:ev(3000)}],
  elevations:[{key:lower,vertices:[ev(100),ev(200)]},{key:upper,vertices:[ev(3100),ev(3200)]}],
  links:[{from:{key:lower,vertex:0},to:{key:upper,vertex:0}}]};
const derive=(d:CoordinationDraft)=>coordinatedBuilding(snapshot,{version:1,sourceSnapshotKey:snapshot.snapshotKey,draft:d});

test('one revision produces synchronized 3D geometry, schedule and a two-floor riser without touching XY',()=>{
  const before=structuredClone(snapshot);
  const result=derive(draft);
  assert.deepEqual(result.floors[0]!.objects[0]!.points,[{x:0,y:0,z:100},{x:100,y:0,z:200}]);
  assert.equal(result.schedule[0]!.lengthMm,141.42);
  assert.equal(result.schedule[0]!.elevationMaxMm,200);
  assert.equal(result.links[0]!.lengthMm,3000);
  assert.equal(result.links[0]!.status,'no-recorded-intersection');
  assert.equal(result.floors[0]!.unresolvedElevationCount,1);
  assert.equal(result.floors[0]!.floorElevationMm,0);
  assert.deepEqual(snapshot,before);
  const edit=structuredClone(draft);edit.elevations[1]!.vertices[0]=ev(3200);
  const updated=derive(edit);
  assert.equal(updated.links[0]!.lengthMm,3100);
  assert.equal(updated.schedule[1]!.lengthMm,100);
  assert.equal(updated.floors[1]!.objects[0]!.points![0]!.z,3200);
  assert.deepEqual(derive(JSON.parse(JSON.stringify(draft))),result);
});
test('a verified blocking envelope intersects a vertical route, but an opening is not an approval',()=>{
  const d=structuredClone(draft);
  d.elevations.push({key:slab,vertices:[ev(1500)],envelope:{kind:'slab',padding:[ev(20),ev(20),ev(50)]}});
  assert.equal(derive(d).links[0]!.status,'blocked');
  assert.deepEqual(derive(d).links[0]!.conflicts,[slab]);
  d.elevations[2]!.envelope!.kind='opening';
  assert.equal(derive(d).links[0]!.status,'no-recorded-intersection');
});
test('strict 2 mm threshold, independent evidence and duplicate/invalid endpoints',()=>{
  const d=structuredClone(draft);
  d.datums[0]!.evidence=ev(0,2.001);assert.throws(()=>derive(d),/2 mm/);
  d.datums[0]!.evidence={...ev(0),checkSource:' synthetic survey A '};assert.throws(()=>derive(d),/independent/);
  d.datums[0]!.evidence=ev(0);d.links.push(d.links[0]!);assert.throws(()=>derive(d),/already linked/);
  d.links=[{from:{key:lower,vertex:0},to:{key:upper,vertex:1}}];assert.throws(()=>derive(d),/align within 2 mm/);
  d.links=[];d.elevations[0]!.vertices.pop();assert.throws(()=>derive(d),/every saved vertex/);
});
test('missing and stale evidence stay unresolved, including source changes',()=>{
  const no=coordinatedBuilding(snapshot,null);
  assert.equal(no.schedule[0]!.lengthMm,null);
  assert.equal(no.floors[0]!.floorElevationMm,null);
  const changed=savedBuildingSnapshot('p',grid,[{...floor('lower',true),revision:{...floor('lower',true).revision!,number:2}},floor('upper',false)]);
  const stale=coordinatedBuilding(changed,{version:1,sourceSnapshotKey:snapshot.snapshotKey,draft});
  assert.equal(stale.coordination.status,'stale');
  assert.deepEqual(stale.coordination.draft,emptyCoordination());
  assert.equal(stale.links.length,0);
  assert.ok(stale.schedule.every(row=>row.needsReview&&row.lengthMm===null));
});

test('agent derives exact unique candidates without modifying source or inventing measurements',()=>{
  const d=structuredClone(draft);d.links=[];
  const record={version:1,sourceSnapshotKey:snapshot.snapshotKey,draft:d};
  const before=structuredClone(record);
  const result=coordinationProposals(snapshot,record);
  const candidates=result.proposals.filter(p=>p.kind==='connect');
  assert.equal(candidates.length,2);
  assert.ok(candidates.every(p=>p.link&&p.detail.includes('0.000 mm')));
  assert.deepEqual(record,before);
  assert.deepEqual(coordinationProposals(snapshot,record),result);
  const missing=coordinationProposals(snapshot,null);
  assert.equal(missing.proposals.filter(p=>p.kind==='verify-datum').length,2);
  assert.equal(missing.proposals.filter(p=>p.kind==='connect').length,0);
});
test('blocked or ambiguous proposals cannot become executable link proposals',()=>{
  const d=structuredClone(draft);d.links=[];
  d.elevations.push({key:slab,vertices:[ev(1500)],envelope:{kind:'slab',padding:[ev(20),ev(20),ev(50)]}});
  const result=coordinationProposals(snapshot,{version:1,sourceSnapshotKey:snapshot.snapshotKey,draft:d});
  assert.ok(result.proposals.some(p=>p.kind==='review-blocked'&&!p.link));
  assert.equal(result.proposals.filter(p=>p.kind==='connect').length,1);
  const third={...floor('third',false),calibration:{...floor('third',false).calibration!,id:3}};
  const three=savedBuildingSnapshot('p',grid,[floor('lower',true),floor('upper',false),third]);
  const key=three.floors[2]!.objects[0]!.key;
  d.datums.push({floorId:'third',evidence:ev(6000)});
  d.elevations.push({key,vertices:[ev(6100),ev(6200)]});
  const amb=coordinationProposals(three,{version:1,sourceSnapshotKey:three.snapshotKey,draft:d});
  assert.ok(amb.proposals.some(p=>p.kind==='review-ambiguous'&&!p.link));
  assert.equal(amb.proposals.filter(p=>p.kind==='connect').length,0);
});
