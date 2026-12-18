import test from 'node:test';
import assert from 'node:assert/strict';
import { savedBuildingSnapshot } from './saved-building.ts';
import type { SavedBuildingFloor } from './saved-building.ts';

const base: SavedBuildingFloor = {
  floorId: 'root', name: 'First floor',
  mapping: {version:1, sourcePageId:'sheet', sourceVersion:1, sourceChecksum:'sha'},
  revision: {number:2, mappingVersion:1, sourceChecksum:'sha', underlay:{visible:true,opacity:.5},
    transform:{sourcePageId:'sheet',sourceVersion:1,scale:48,origin:{x:100,y:200},rotation:1,handedness:-1,status:'confirmed'},
    objects:[{id:'pipe',kind:'pipe',discipline:'Plumbing',points:[{x:10,y:20},{x:50,y:20}]}]},
  calibration:{id:7,mappingVersion:1,sourcePageId:'sheet',verification:{passed:true,errorMm:0.2},gridEvidence:null,
    transform:{sourcePageId:'sheet',sourceVersion:1,scale:48,origin:{x:100,y:200},rotation:1,handedness:-1,status:'confirmed'}},
};
const grid = { referenceFloorId: 'root', referenceCalibrationId: 7 };
function aligned(errorsMm = [0.1,0.5,1.99]): SavedBuildingFloor {
  const p = {x:10,y:20}, q = {x:100,y:20}, r = {x:10,y:110};
  return {...base, floorId:'upper',name:'Second floor',calibration:{...base.calibration!,id:8,
    gridEvidence:{rootCalibrationId:7,referenceFloorId:'root',referenceCalibrationId:7,
      matches:[{reference:p,target:p},{reference:q,target:q},{reference:r,target:r}],errorsMm}}};
}

test('reuse registered world XY exactly once and leave heights unresolved', () => {
  const floors = [base,aligned()];
  const before = structuredClone(floors);
  const model = savedBuildingSnapshot('p',grid,floors);
  assert.equal(model.gridStatus,'confirmed');
  assert.deepEqual(model.floors.map(f=>f.status),['registered','registered']);
  assert.deepEqual(model.floors[0]!.objects[0]!.points,[{x:10,y:20,z:null},{x:50,y:20,z:null}]);
  assert.equal(model.floors[1]!.unresolvedElevationCount,1);
  assert.notEqual(model.floors[0]!.objects[0]!.key,model.floors[1]!.objects[0]!.key);
  assert.deepEqual(floors,before);
  assert.equal(savedBuildingSnapshot('p',grid,[...floors].reverse()).snapshotKey,model.snapshotKey);
});

test('stale mapping, changed transforms, and grid evidence above 2 mm cannot project', () => {
  const f = aligned();
  const model = savedBuildingSnapshot('p',grid,[base,aligned([0,0,2.01]),
    {...f,floorId:'stale',mapping:{...f.mapping,version:2}},
    {...f,floorId:'changed',revision:{...f.revision!,transform:{...f.revision!.transform!,rotation:0}}},
    {...f,floorId:'unverified',calibration:null}]);
  assert.deepEqual(model.floors.map(f=>f.status),['registered','unregistered','stale-revision','unregistered','unregistered']);
  for (const item of model.floors.slice(1)) assert.ok(item.objects.every(o=>o.points===null));
  assert.equal(savedBuildingSnapshot('p',{...grid,referenceCalibrationId:77},[base,f]).gridStatus,'stale');
  assert.ok(savedBuildingSnapshot('p',null,[base,f]).floors.every(f=>f.status==='unregistered'));
  assert.throws(()=>savedBuildingSnapshot('p',grid,[base,base]),RangeError);
});

test('derived snapshot changes exactly with a new saved revision, not a second store', () => {
  const prior=savedBuildingSnapshot('p',grid,[base]);
  const next={...base,revision:{...base.revision!,number:3,objects:[]}};
  const revised=savedBuildingSnapshot('p',grid,[next]);
  assert.notEqual(revised.snapshotKey,prior.snapshotKey);
  assert.equal(revised.floors[0]!.objectCount,0);
  assert.equal(prior.floors[0]!.objectCount,1);
  assert.equal(savedBuildingSnapshot('p',grid,[next]).snapshotKey,revised.snapshotKey);
});
