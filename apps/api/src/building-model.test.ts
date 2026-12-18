import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import type { CoordinatedBuilding, CoordinationDraft } from '../../../src/domain/coordination.ts';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import type { SavedBuildingSnapshot } from '../../../src/domain/saved-building.ts';
import { fromPrintedScale } from '../../../src/domain/calibration.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import { registerProjectArchive } from './project-archive.ts';
import { registerAiUsage } from './ai-usage.ts';
import { registerBuildingModel } from './building-model.ts';
import { openDatabase } from './db.ts';
import { digest } from './password.ts';
import { floorCalibrations, floorRevisions, floors, planFiles, planSets, planSheets, projectGrids, projectMembers, projects, sessions, users, projectCoordinationRevisions } from './schema.ts';

test('authenticated building inventory projects saved revisions from a shared grid without copying or editing them', async t => {
  assert.ok(process.env.DATABASE_URL);
  const { db, pool } = openDatabase(process.env.DATABASE_URL);
  const app = fastify();
  let calls=0;
  registerBuildingModel(app, db,{model:'synthetic-test-model',async review({prompt,candidates}){
    calls++;
    return {output:{summary:'Synthetic guidance from synthetic-test-model by OpenAI',recommendations:candidates.map(c=>({proposalId:prompt==='invalid output'?'invented-id':c.id,priority:'high',explanation:'Verify independent evidence.'}))},
      usage:{providerRequestId:'synthetic-'+calls,inputTokens:100,outputTokens:20,providerCostNanoUsd:1000}};
  }});
  registerAiUsage(app,db);
  t.after(async () => { await app.close(); await pool.end(); });
  const admin = randomUUID(), drafter = randomUUID(), projectId = randomUUID(), sheetId = randomUUID(),
    fileId = randomUUID(), setId = randomUUID(), first = randomUUID(), second = randomUUID();
  const tokens = [randomUUID(), randomUUID()];
  await db.insert(users).values([
    {id:admin,name:'Building QA',email:`${admin}@example.invalid`,role:'admin',passwordHash:'test-only'},
    {id:drafter,name:'Building staff QA',email:`${drafter}@example.invalid`,role:'drafter',passwordHash:'test-only'},
  ]);
  await db.insert(sessions).values([admin,drafter].map((userId,i)=>({userId,tokenHash:digest(tokens[i]!),expiresAt:new Date(Date.now()+120_000)})));
  const blobs=new Map<string,Buffer>([[fileId,Buffer.from(projectId)]]);
  registerProjectArchive(app,{db,secret:'synthetic-archive-signing-secret-only',secureCookies:false},{
    read:async key=>blobs.get(key)??null,write:async(key,data)=>{blobs.set(key,data)},remove:async key=>{blobs.delete(key)}
  });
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
  const object: DrawingObject={id:'pipe-1',kind:'pipe',discipline:'Plumbing',nominalSize:'50 mm',material:'PVC',points:[{x:10,y:20},{x:50,y:20}]};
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
  const proposalPath='/api/projects/'+projectId+'/coordination-proposals';
  const adminHeaders={cookie:'wpr_session='+tokens[0],'X-WPR-Request':'1'};
  const staffHeaders={cookie:'wpr_session='+tokens[1],'X-WPR-Request':'1'};
  const proposals=(await app.inject({method:'GET',url:proposalPath,headers:adminHeaders})).json();
  assert.equal(proposals.proposals.length,2);
  assert.equal(proposals.proposals[0].kind,'verify-datum');
  const aiPath='/api/projects/'+projectId+'/coordination-ai';
  const aiInput={requestId:randomUUID(),sourcePin:proposals.sourcePin,baseVersion:0,candidatePin:proposals.candidatePin,prompt:'Prioritize evidence'};
  const generate=(body:typeof aiInput,headers=adminHeaders)=>app.inject({method:'POST',url:aiPath,headers,payload:body});
  assert.equal((await generate(aiInput,staffHeaders)).statusCode,403);
  assert.equal((await generate({...aiInput,candidatePin:'a'.repeat(64)})).statusCode,409);
  assert.equal(calls,0);
  const advice=await generate(aiInput);
  assert.equal(advice.statusCode,200,advice.body);
  assert.equal(advice.json().status,'succeeded');
  assert.equal(advice.json().agent,'coordination');
  assert.doesNotMatch(advice.body,/synthetic-test-model|OpenAI|providerCostNanoUsd|inputTokens|providerRequestId/);
  assert.equal(advice.json().advice.recommendations.length,2);
  assert.equal((await generate(aiInput)).json().id,advice.json().id);
  assert.equal((await generate({...aiInput,requestId:randomUUID()})).json().id,advice.json().id);
  assert.equal(calls,1);
  const rejected=await generate({...aiInput,requestId:randomUUID(),prompt:'invalid output'});
  assert.equal(rejected.json().status,'failed');
  assert.equal(rejected.json().advice,null);
  assert.equal(calls,2);
  const usage=(await app.inject({method:'GET',url:'/api/ai-usage',headers:adminHeaders})).json();
  assert.equal(usage.totals.analyses,2);
  assert.equal(usage.totals.chargeNanoUsd,2600);
  assert.doesNotMatch(JSON.stringify(usage),/synthetic-test-model|providerCostNanoUsd|inputTokens|outputTokens|providerRequestId/);
  assert.equal((await get(tokens[0])).json<CoordinatedBuilding>().coordination.version,0);
  assert.equal((await get(tokens[0])).json<CoordinatedBuilding>().floors[0]!.objects[0]!.points![0]!.z,null);
  const dismissal={requestId:randomUUID(),sourcePin:proposals.sourcePin,baseVersion:0,
    proposalId:proposals.proposals[0].id,decision:'dismiss',reason:'Synthetic QA reviewed'};
  const review=(body:typeof dismissal,headers=adminHeaders,url=proposalPath)=>app.inject({method:'POST',url,headers,payload:body});
  assert.equal((await review(dismissal,staffHeaders)).statusCode,403);
  assert.equal((await review({...dismissal,decision:'apply'})).statusCode,400);
  assert.equal((await review(dismissal)).statusCode,200);
  assert.equal((await review(dismissal)).statusCode,200);
  assert.equal((await review({...dismissal,requestId:randomUUID()})).statusCode,409);
  const afterDismiss=(await app.inject({method:'GET',url:proposalPath,headers:adminHeaders})).json();
  assert.equal(afterDismiss.proposals.length,1);
  assert.equal(afterDismiss.history.length,1);
  assert.equal(afterDismiss.baseVersion,0);
  assert.equal((await app.inject({method:'GET',url:aiPath,headers:adminHeaders})).json().runs.every((r:{stale:boolean;advice:unknown})=>r.stale&&r.advice===null),true);
  assert.equal((await generate(aiInput)).statusCode,409);
  assert.equal(calls,2);
  const ev=(valueMm:number,checkMm=valueMm)=>({valueMm,checkMm,source:'Synthetic plan dimension',checkSource:'Independent QA CAD dimension'});
  const aKey=model.floors[0]!.objects[0]!.key,bKey=model.floors[1]!.objects[0]!.key;
  const coordinated:CoordinationDraft={datums:[{floorId:first,evidence:ev(0)},{floorId:second,evidence:ev(3000)}],
    elevations:[{key:aKey,vertices:[ev(100),ev(100)]},{key:bKey,vertices:[ev(3100),ev(3100)]}],
    links:[{from:{key:aKey,vertex:0},to:{key:bKey,vertex:0}}]};
  const payload={baseVersion:0,sourceSnapshotKey:model.snapshotKey,draft:coordinated,requestId:randomUUID()};
  const post=(body:typeof payload,token=tokens[0])=>app.inject({method:'POST',url:path,
    headers:{cookie:'wpr_session='+token,'X-WPR-Request':'1'},payload:body});
  const bad=structuredClone(payload);bad.draft.datums[0]!.evidence=ev(0,2.01);
  assert.equal((await post(bad)).statusCode,400);
  const saved=await post(payload);
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().version,1);
  assert.equal((await post(payload)).json().version,1);
  assert.equal((await post({...payload,requestId:randomUUID()})).statusCode,409);
  const persisted=(await get(tokens[1])).json<CoordinatedBuilding>();
  assert.equal(persisted.coordination.version,1);
  assert.equal(persisted.coordination.status,'current');
  assert.equal(persisted.links[0]!.lengthMm,3000);
  assert.equal(persisted.schedule[0]!.lengthMm,40);
  assert.equal(persisted.floors[0]!.objects[0]!.points![0]!.z,100);
  const edit=structuredClone(coordinated);edit.elevations[1]!.vertices[0]=ev(3200);
  const next={...payload,baseVersion:1,requestId:randomUUID(),draft:edit};
  const outcomes=await Promise.all([post(next),post({...next,requestId:randomUUID()})]);
  assert.deepEqual(outcomes.map(o=>o.statusCode).sort(),[200,409]);
  const latest=(await get(tokens[0])).json<CoordinatedBuilding>();
  assert.equal(latest.coordination.version,2);
  assert.equal(latest.links[0]!.lengthMm,3100);
  assert.equal(latest.floors[1]!.objects[0]!.points![0]!.z,3200);
  const history=await db.select().from(projectCoordinationRevisions).where(eq(projectCoordinationRevisions.projectId,projectId));
  assert.equal(history.length,2);
  const headers={cookie:'wpr_session='+tokens[0],'X-WPR-Request':'1'};
  const packed=await app.inject({method:'GET',url:'/api/projects/'+projectId+'/project-file',headers});
  assert.equal(packed.statusCode,200,packed.body);
  const reopened=await app.inject({method:'POST',url:'/api/project-files/open',headers,payload:{file:packed.body,requestId:randomUUID()}});
  assert.equal(reopened.json().id,projectId);
  assert.equal(reopened.json().restored,false);
  const restoredId=randomUUID();
  const restored=await app.inject({method:'POST',url:'/api/project-files/open',headers,
    payload:{file:packed.body,requestId:restoredId,code:'QA-copy-'+restoredId.slice(0,8)}});
  assert.equal(restored.statusCode,201,restored.body);
  const restoredModel=(await app.inject({method:'GET',url:'/api/projects/'+restoredId+'/building-model',headers})).json<CoordinatedBuilding>();
  assert.equal(restoredModel.coordination.status,'current');
  assert.equal(restoredModel.coordination.version,2);
  assert.equal(restoredModel.links[0]!.lengthMm,3100);
  assert.notEqual(restoredModel.links[0]!.from.key,latest.links[0]!.from.key);
  const restoredHistory=await db.select().from(projectCoordinationRevisions).where(eq(projectCoordinationRevisions.projectId,restoredId));
  assert.equal(restoredHistory.length,2);
  const restoredPath='/api/projects/'+restoredId+'/coordination-proposals';
  const restoredProposals=(await app.inject({method:'GET',url:restoredPath,headers})).json();
  const connect=restoredProposals.proposals.find((p:{kind:string})=>p.kind==='connect');
  assert.ok(connect);
  const accept={requestId:randomUUID(),baseVersion:2,sourcePin:restoredProposals.sourcePin,
    proposalId:connect.id,decision:'apply',reason:'Synthetic QA matching verified endpoint'};
  const accepted=await review(accept,headers,restoredPath);
  assert.equal(accepted.statusCode,200,accepted.body);
  assert.equal(accepted.json().appliedVersion,3);
  assert.equal((await review(accept,headers,restoredPath)).json().appliedVersion,3);
  assert.equal((await review({...accept,requestId:randomUUID()},headers,restoredPath)).statusCode,409);
  const linked=(await app.inject({method:'GET',url:'/api/projects/'+restoredId+'/building-model',headers})).json<CoordinatedBuilding>();
  assert.equal(linked.coordination.version,3);
  assert.equal(linked.links.length,2);
  const oldProposals=(await app.inject({method:'GET',url:proposalPath,headers:adminHeaders})).json();
  const oldConnect=oldProposals.proposals.find((p:{kind:string})=>p.kind==='connect');
  assert.ok(oldConnect);
  const savedPlans=await db.select().from(floorRevisions).where(eq(floorRevisions.floorId,first));
  assert.equal(savedPlans.length,1);
  assert.deepEqual(savedPlans[0]!.objects,[object]);
  await db.insert(floorRevisions).values({...revision,floorId:first,number:2,objects:[]});
  const refreshed=(await get(tokens[0])).json<CoordinatedBuilding>();
  assert.equal(refreshed.coordination.status,'stale');
  assert.equal((await review({...accept,requestId:randomUUID(),sourcePin:oldProposals.sourcePin,proposalId:oldConnect.id})).statusCode,409);
  assert.equal(refreshed.links.length,0);
  assert.equal(refreshed.floors.find(f=>f.floorId===second)?.unresolvedElevationCount,1);
  assert.equal((await post({...next,baseVersion:2,requestId:randomUUID()})).statusCode,409);
  assert.notEqual(refreshed.snapshotKey,model.snapshotKey);
  assert.equal(refreshed.floors.find(f=>f.floorId===first)?.objectCount,0);
  assert.equal(refreshed.floors.find(f=>f.floorId===second)?.objectCount,1);
  assert.equal((await get(tokens[0])).json<SavedBuildingSnapshot>().snapshotKey,refreshed.snapshotKey);
});
