import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {and,eq} from 'drizzle-orm';
import fastify from 'fastify';
import type {FlowFacts} from '../../../src/domain/project-flow.ts';
import type {GeneratedDetail,GeneratedRow,GeneratedSnapshot} from '../../../src/domain/generated-review.ts';
import {RequestError} from './accounts.ts';
import {openDatabase} from './db.ts';
import {registerGeneratedReviews,submitGenerated} from './generated-review.ts';
import {digest} from './password.ts';
import {registerProjectFlow} from './project-flow.ts';
import {draftRuns,planFiles,planSets,planSheets,projectMembers,projects,sessions,userPermissions,users} from './schema.ts';

test('generated drawings go through an independent, immutable review',async t=>{
  assert.ok(process.env.DATABASE_URL);
  const {db,pool}=openDatabase(process.env.DATABASE_URL);
  const app=fastify();
  app.setErrorHandler((error,_,reply)=>reply.status(error instanceof RequestError?error.statusCode:500).send({message:(error as Error).message}));
  registerGeneratedReviews(app,db);
  registerProjectFlow(app,db);
  t.after(async()=>{await app.close();await pool.end()});
  const projectId=randomUUID(),fileId=randomUUID(),setId=randomUUID(),sheetId=randomUUID();
  const [sender,reviewer,outsider,plain]=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
  await db.insert(users).values([sender,reviewer,outsider,plain].map((id,i)=>({id,email:id+'@example.invalid',name:'Person '+i,role:'drafter' as const,passwordHash:'test-only'})));
  await db.insert(sessions).values([sender,reviewer,outsider,plain].map(userId=>({userId,tokenHash:digest(userId),expiresAt:new Date(Date.now()+600000)})));
  await db.insert(userPermissions).values([sender,reviewer,outsider].map(userId=>({userId,canReviewDrawings:true})));
  await db.insert(projects).values({id:projectId,code:projectId,name:'Generated review'});
  await db.insert(projectMembers).values([sender,reviewer,plain].map(userId=>({projectId,userId})));
  await db.insert(planFiles).values({id:fileId,projectId,name:'a.dwg',sha256:'a'.repeat(64),size:1,storageKey:fileId,uploadedBy:sender});
  await db.insert(planSets).values({id:setId,projectId,fileId,pageCount:1});
  await db.insert(planSheets).values({id:sheetId,planSetId:setId,page:1,widthPoints:100,heightPoints:100,readFromPlan:{} as never});
  const key={sheetId,viewport:'V1'};
  const generate=(fingerprint:string)=>db.insert(draftRuns).values({...key,fingerprint,stages:[]})
    .onConflictDoUpdate({target:[draftRuns.sheetId,draftRuns.viewport],set:{fingerprint}});
  const snapshot:GeneratedSnapshot={source:'A-101',revision:2,maxError:1,checked:3,crossings:1,items:[{name:'Coordination',details:['C1']}],
    sheets:(['P','M','E','FP'] as const).map(trade=>({id:trade+'-1',trade,revision:2,source:'A-101',sha:'s',fingerprint:'one',error:1,controls:[],dxf:'dxf',svg:'<svg/>',dimensions:[],devices:[]}))};
  const submit=(fingerprint:string,id:string=randomUUID())=>submitGenerated(db,{id,projectId,...key,fingerprint,title:'Floor 1',snapshot,submittedBy:sender});
  const call=async(user:string,method:'GET'|'POST',path:string,body?:object)=>{
    const r=await app.inject({method,url:'/api'+path,headers:{cookie:'wpr_session='+user,'x-wpr-request':'1'},...(body?{payload:{requestId:randomUUID(),...body}}:{})});
    return {status:r.statusCode,body:r.json<Record<string,unknown>>()};
  };
  const decide=(user:string,id:string,decision:string,reason='',extra={})=>call(user,'POST','/generated-reviews/'+id+'/decision',{decision,reason,...extra});

  const facts=async(user:string)=>(await call(user,'GET','/project-flow?project='+projectId)).body as unknown as FlowFacts[];
  const draft=async(user=plain)=>(await facts(user))[0]?.drafts[0]?.status;
  const saved=(user:string)=>call(user,'GET','/projects/'+projectId+'/drafts/'+sheetId+'?viewport=V1');
  assert.equal(await draft(),undefined);
  assert.equal((await saved(plain)).status,404);

  await generate('one');
  assert.equal(await draft(),'draft');
  assert.deepEqual(await facts(outsider),[],'other projects stay hidden');
  assert.equal((await saved(outsider)).status,404);
  assert.deepEqual((await saved(plain)).body.missing,['Plumbing','Mechanical','Electrical','Sprinkler']);
  await db.update(draftRuns).set({stages:[null,{plan:{trade:'M'}} as never]}).where(eq(draftRuns.sheetId,sheetId));
  assert.deepEqual((await facts(plain))[0]?.drafts[0]?.trades,['M'],'only drawn trades are listed');
  await assert.rejects(submit('stale'),/Drawings changed/);
  const id=randomUUID();
  assert.deepEqual(await submit('one',id),{id});
  assert.equal(await draft(),'submitted');
  assert.deepEqual(await submit('one',id),{id},'a retry returns the same submission');
  await assert.rejects(submit('one'),/already in review/);

  const queue=async(user:string)=>(await call(user,'GET','/generated-reviews')).body.submissions as GeneratedRow[];
  assert.ok((await queue(reviewer)).some(r=>r.id===id));
  assert.ok(!(await queue(sender)).some(r=>r.id===id));
  assert.ok(!(await queue(outsider)).some(r=>r.id===id));
  assert.equal((await call(plain,'GET','/generated-reviews')).status,403);
  assert.equal((await call(outsider,'GET','/generated-reviews/'+id)).status,404);
  assert.equal((await call(outsider,'GET','/projects/'+projectId+'/generated-reviews')).status,404);
  const detail=(await call(reviewer,'GET','/generated-reviews/'+id)).body as unknown as GeneratedDetail;
  assert.equal(detail.sheets.length,4);
  assert.deepEqual([detail.canDecide,detail.current,detail.openItems,detail.status],[true,true,1,'submitted']);

  assert.equal((await call(reviewer,'GET','/generated-reviews/'+id+'/pdf')).status,409,'no download before approval');
  assert.equal((await decide(sender,id,'approved','ok')).status,403);
  assert.equal((await decide(plain,id,'approved','ok')).status,403);
  assert.equal((await decide(outsider,id,'approved','ok')).status,404);
  assert.equal((await decide(reviewer,id,'approved')).status,409,'open items need a note');
  assert.equal((await decide(reviewer,id,'rejected')).status,400);
  await generate('two');
  assert.match(String((await decide(reviewer,id,'approved','ok')).body.message),/newer version/);
  assert.equal((await decide(reviewer,id,'rejected','Move the riser')).status,200);
  await generate('one');
  await assert.rejects(submit('one'),/were returned/);
  assert.equal(await draft(),'rejected');
  const read=async(user:string,submission:string)=>(await call(user,'GET','/generated-reviews/'+submission)).body as unknown as GeneratedDetail;
  assert.deepEqual([(await read(sender,id)).canResend,(await read(sender,id)).approvers],[true,['Person 1']]);
  const again=await submitGenerated(db,{id:randomUUID(),projectId,...key,fingerprint:'one',title:'Floor 1',snapshot:{...snapshot,reply:'It clears the beam.'},submittedBy:sender});
  assert.equal(await draft(),'submitted','the latest time it was sent counts');
  assert.deepEqual([(await read(reviewer,again.id)).reply,(await read(reviewer,again.id)).canDecide,(await read(sender,id)).canResend],['It clears the beam.',true,false]);
  assert.equal((await facts(plain))[0]?.drafts.length,1,'one row for each floor');
  await assert.rejects(submit('one'),/already in review/);

  await generate('two');
  assert.equal(await draft(),'draft','new drawings have to be sent again');
  const next=await submit('two'),request={requestId:randomUUID()};
  assert.equal((await decide(reviewer,next.id,'approved','Heights checked',request)).status,200);
  assert.equal((await decide(reviewer,next.id,'approved','Heights checked',request)).status,200,'a retry is safe');
  assert.equal((await decide(reviewer,next.id,'rejected','Changed my mind')).status,409);
  await assert.rejects(submit('two'),/already approved/);
  assert.equal(await draft(),'approved');
  await db.delete(draftRuns).where(and(eq(draftRuns.sheetId,sheetId),eq(draftRuns.viewport,'V1')));
  const kept=(await call(sender,'GET','/generated-reviews/'+next.id)).body as unknown as GeneratedDetail;
  assert.deepEqual([kept.status,kept.reviewer,kept.sheets.length],['approved','Person 1',4]);
});
