import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import {RequestError} from './accounts.ts';
import {openDatabase,type Database} from './db.ts';
import {digest} from './password.ts';
import {sessions,users} from './schema.ts';
import {currentHeights,registerServiceHeights} from './service-heights.ts';

test('only administrators set service heights, and each save is a new version',async t=>{
  assert.ok(process.env.DATABASE_URL);
  const {db,pool}=openDatabase(process.env.DATABASE_URL);
  t.after(()=>pool.end());
  const undo=new Error('undo');
  // Heights apply to every project, so other tests must never see these.
  await assert.rejects(db.transaction(async tx=>{
    const app=fastify();
    app.setErrorHandler((error,_,reply)=>reply.status(error instanceof RequestError?error.statusCode:500).send({message:(error as Error).message}));
    registerServiceHeights(app,tx as unknown as Database);
    const [admin,drafter]=[randomUUID(),randomUUID()];
    await tx.insert(users).values(([['admin',admin],['drafter',drafter]] as const).map(([role,id])=>({id,email:id+'@example.invalid',name:role,role,passwordHash:'test-only'})));
    await tx.insert(sessions).values([admin,drafter].map(userId=>({userId,tokenHash:digest(userId),expiresAt:new Date(Date.now()+600000)})));
    const call=async(user:string,payload?:object)=>{
      const r=await app.inject({method:payload?'POST':'GET',url:'/api/service-heights',headers:{cookie:'wpr_session='+user,'x-wpr-request':'1'},...(payload?{payload}:{})});
      return {status:r.statusCode,body:r.json<{version:number;message?:string}>()};
    };
    const base=(await call(admin)).body.version;
    const services={P:{place:'ceiling',fromMm:100,toMm:200,widthMm:60}};
    const body={requestId:randomUUID(),version:base,heights:{gapMm:25,services}};
    assert.equal((await call(drafter)).status,403);
    assert.equal((await call(drafter,body)).status,403);
    assert.equal((await call(admin,{...body,heights:{gapMm:25,services:{P:{...services.P,toMm:50}}}})).status,422);
    assert.deepEqual((await call(admin,body)).body,{version:base+1});
    assert.deepEqual((await call(admin,body)).body,{version:base+1},'a retry returns the same version');
    assert.equal((await call(admin,{...body,requestId:randomUUID()})).status,409);
    assert.deepEqual((await currentHeights(tx))?.services,services);
    await call(admin,{requestId:randomUUID(),version:base+1,heights:{gapMm:25,services:{}}});
    assert.equal(await currentHeights(tx),undefined);
    await app.close();
    throw undo;
  }),undo);
});
