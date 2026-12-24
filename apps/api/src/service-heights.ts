import type {FastifyInstance} from 'fastify';
import {desc,eq} from 'drizzle-orm';
import {z} from 'zod';
import {heightsProblem} from '../../../src/domain/service-heights.ts';
import {RequestError,requestSchema,requireUser,writeInput} from './accounts.ts';
import type {Database} from './db.ts';
import {serviceHeights,users} from './schema.ts';

const range=z.strictObject({place:z.enum(['ceiling','floor']),fromMm:z.number(),toMm:z.number(),widthMm:z.number()});
const input=requestSchema.extend({
  version:z.number().int().nonnegative(),
  heights:z.strictObject({gapMm:z.number(),services:z.record(z.string().max(32),range)}),
}).strict();

/** Undefined until at least one service has a height. */
export async function currentHeights(db:Pick<Database,'select'>){
  const [row]=await db.select({heights:serviceHeights.heights}).from(serviceHeights).orderBy(desc(serviceHeights.version)).limit(1);
  return row&&Object.keys(row.heights.services).length?row.heights:undefined;
}

export function registerServiceHeights(app:FastifyInstance,db:Database){
  app.get('/api/service-heights',async request=>{
    await requireUser(db,request,true);
    const [row]=await db.select({version:serviceHeights.version,heights:serviceHeights.heights,savedBy:users.name,date:serviceHeights.createdAt})
      .from(serviceHeights).innerJoin(users,eq(users.id,serviceHeights.actorId)).orderBy(desc(serviceHeights.version)).limit(1);
    return row??{version:0,heights:null};
  });
  app.post('/api/service-heights',async request=>{
    const actor=await requireUser(db,request,true);
    const {requestId,version,heights}=writeInput(input,request);
    const problem=heightsProblem(heights);
    if(problem)throw new RequestError(422,problem);
    const [repeat]=await db.select({version:serviceHeights.version}).from(serviceHeights).where(eq(serviceHeights.requestId,requestId));
    if(repeat)return repeat;
    const [last]=await db.select({version:serviceHeights.version}).from(serviceHeights).orderBy(desc(serviceHeights.version)).limit(1);
    const [saved]=(last?.version??0)===version?await db.insert(serviceHeights)
      .values({version:version+1,requestId,heights,actorId:actor.id}).onConflictDoNothing().returning({version:serviceHeights.version}):[];
    if(!saved)throw new RequestError(409,'Someone else changed the heights. Reload and try again.');
    return saved;
  });
}
