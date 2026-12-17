import test from 'node:test';
import assert from 'node:assert/strict';
import { buildingView } from './building-model.ts';
import type { BuildingFloor } from './building-model.ts';
import { RevisionConflict } from './revisions.ts';

const floor: BuildingFloor = {
  floorId: 'f1',
  mapping: { version: 2, sourcePageId: 's', sourceVersion: 1, sourceChecksum: 'sha' },
  registration: { origin: {x:100,y:200}, rotationRadians: Math.PI/2, floorElevationMm: 0 },
  offsetsRevision: 3,
  offsets: new Map([['p', [0, 100]]]),
  revision: {
    number: 3, mappingVersion: 2, sourceChecksum: 'sha',
    underlay: { visible:true, opacity:0.5 },
    transform: { sourcePageId:'s', sourceVersion:1, scale:48, origin:{x:12,y:20}, rotation:0, handedness:-1, status:'confirmed' },
    objects: [{id:'p',kind:'pipe',discipline:'Plumbing',points:[{x:10,y:20},{x:50,y:20}]}],
  },
};

test('project once, preserve the 2D revision and distinguish shared IDs on two floors', () => {
  const before = structuredClone(floor);
  const view = buildingView('project', [floor, {...floor, floorId:'f2',
    registration: {...floor.registration!, floorElevationMm:3200} }]);
  assert.deepEqual(view[0]!.points, [{x:80,y:210,z:0},{x:80,y:250,z:100}]);
  assert.equal(view[1]!.points![1]!.z,3300);
  assert.notEqual(view[0]!.key,view[1]!.key);
  assert.equal(view[0]!.object,floor.revision.objects[0]);
  assert.deepEqual(floor,before);
});

test('unknown heights and unregistered floors cannot silently become valid 3D', () => {
  for (const partial of [{offsets:new Map()}, {registration:null},
    {registration:{...floor.registration!, floorElevationMm:null}},
    {revision:{...floor.revision, transform:null}}]) {
    const item = buildingView('project', [{...floor,...partial}])[0]!;
    assert.equal(item.needsReview,true);
    assert.equal(item.points?.[0]?.z ?? null,null);
  }
});

test('reject stale sources, duplicate floors, dangling offsets and invalid heights', () => {
  assert.throws(()=>buildingView('p',[floor,floor]),RangeError);
  assert.throws(()=>buildingView('p',[{...floor,mapping:{...floor.mapping,version:4}}]),RevisionConflict);
  assert.throws(()=>buildingView('p',[{...floor,mapping:{...floor.mapping,sourceChecksum:'wrong'}}]),RevisionConflict);
  assert.throws(()=>buildingView('p',[{...floor,offsetsRevision:2}]),RevisionConflict);
  for (const offsets of [new Map([['x',[0,1]]]),new Map([['p',[0]]]),new Map([['p',[0,NaN]]])]) {
    assert.throws(()=>buildingView('p',[{...floor,offsets}]),RangeError);
  }
});
