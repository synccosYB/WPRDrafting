import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import type { SavedBuildingSnapshot } from '../../../src/domain/saved-building.ts';
import { fromPrintedScale } from '../../../src/domain/calibration.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import { registerBuildingModel } from './building-model.ts';
import { openDatabase } from './db.ts';
import { digest } from './password.ts';
import { floorCalibrations, floorRevisions, floors, planFiles, planSets, planSheets, projectGrids, projectMembers, projects, sessions, users } from './schema.ts';

test('authenticated building inventory projects saved revisions from a shared grid without copying or editing them', async t => {
  assert.ok(process.env.DATABASE_URL);
  const { db, pool } = openDatabase(process.env.DATABASE_URL);
  const app = fastify();
  registerBuildingModel(app, db);
  t.after(async () => { await app.close(); await pool.end(); });
  const admin = randomUUID(), drafter = randomUUID(), projectId = randomUUID(), sheetId = randomUUID(),
    fileId = randomUUID(), setId = randomUUID(), first = randomUUID(), second = randomUUID();
  const tokens = [randomUUID(), randomUUID()];
  await db.insert(users).values([
    {id:admin,name:'Building QA',email:`${admin}@example.invalid`,role:'admin',passwordHash:'test-only'},
    {id:drafter,name:'Building staff QA',email:`${drafter}@example.invalid`,role:'drafter',passwordHash:'test-only'},
  ]);
  await db.insert(sessions).values([admin,drafter].map((userId,i)=>({userId,tokenHash:digest(tokens[i]!),expiresAt:new Date(Date.now()+120_000)})));
  const checksum=createHash('sha256').update(projectId).digest('hex');
  await db.insert(projects).values({id:projectId,code:projectId,name:'Building QA project'});
  await db.insert(planFiles).values({id:fileId,projectId,name:'Synthetic plan.pdf',size:100,sha256:checksum,storageKey:fileId,uploadedBy:admin});
  await db.insert(planSets).values({id:setId,projectId,fileId,pageCount:1});
  await db.insert(planSheets).values({id:sheetId,planSetId:setId,page:1,widthPoints:612,heightPoints:792,readFromPlan:{}});
  const mapping = {projectId,mappingVersion:1,sourcePageId:sheetId,sourceVersion:1,sourceChecksum:checksum};
  await db.insert(floors).values([{...mapping,id:first,name:'First floor'},{...mapping,id:second,name:'Second floor'}]);
  const a={x:0,y:0}, b={x:50,y:0}, c={x:0,y:50};
  const transform=fromPrintedScale({sourcePageId:sheetId,sourceVersion:1,sheetAnchor:a,worldAnchor:{x:100,y:200},rotation:0,handedness:-1},48,'confirmed');
  const common={mappingVersion:1,sourcePageId:sheetId,transform,confirmedBy:admin,
    inputs:{method:'printed' as const,scaleText:'1:48',sheetAnchor:a,worldAnchor:{x:100,y:200},rotationDegrees:0,handedness:-1 as const,check:{sheet:c,expected:{x:100,y:-646.67}}},
    verification:{actual:{x:100,y:-646.67},expected:{x:100,y:-646.67},errorMm:0,passed:true}};
  const [root]=await db.insert(floorCalibrations).values({...common,floorId:first}).returning();
  assert.ok(root);
  await db.insert(projectGrids).values({projectId,referenceFloorId:first,referenceCalibrationId:root.id});
  await db.insert(floorCalibrations).values({...common,floorId:second,gridEvidence:{
    referenceFloorId:first,referenceCalibrationId:root.id,rootCalibrationId:root.id,
    matches:[a,b,c].map(p=>({reference:p,target:p})),errorsMm:[0,0,0]}});
  const object: DrawingObject={id:'pipe-1',kind:'pipe',discipline:'Plumbing',points:[{x:10,y:20},{x:50,y:20}]};
  const revision={number:1,mappingVersion:1,sourceChecksum:checksum,objects:[object],underlay:{visible:true,opacity:.5},transform,savedBy:admin};
  await db.insert(floorRevisions).values([{...revision,floorId:first},{...revision,floorId:second}]);
  const path=`/api/projects/${projectId}/building-model`;
  const get=(token?: string)=>app.inject({method:'GET',url:path,headers:token?{cookie:`wpr_session=${token}`}:{}});
  assert.equal((await get()).statusCode,401);
  assert.equal((await get(tokens[1])).statusCode,404);
  await db.insert(projectMembers).values({projectId,userId:drafter});
  const response=await get(tokens[0]);
  assert.equal(response.statusCode,200,response.body);
  const model=response.json<SavedBuildingSnapshot>();
  assert.equal(model.gridStatus,'confirmed');
  assert.deepEqual(model.floors.map(f=>f.status),['registered','registered']);
  assert.deepEqual(model.floors[0]!.objects[0]!.points,[{x:10,y:20,z:null},{x:50,y:20,z:null}]);
  assert.notEqual(model.floors[0]!.objects[0]!.key,model.floors[1]!.objects[0]!.key);
  assert.equal((await get(tokens[1])).json<SavedBuildingSnapshot>().snapshotKey,model.snapshotKey);
  await db.insert(floorRevisions).values({...revision,floorId:first,number:2,objects:[]});
  const refreshed=(await get(tokens[0])).json<SavedBuildingSnapshot>();
  assert.notEqual(refreshed.snapshotKey,model.snapshotKey);
  assert.equal(refreshed.floors.find(f=>f.floorId===first)?.objectCount,0);
  assert.equal(refreshed.floors.find(f=>f.floorId===second)?.objectCount,1);
  assert.equal((await get(tokens[0])).json<SavedBuildingSnapshot>().snapshotKey,refreshed.snapshotKey);
});
