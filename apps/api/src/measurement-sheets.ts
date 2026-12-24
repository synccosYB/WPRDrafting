import {and,eq,asc,isNotNull} from 'drizzle-orm';
import {createHash} from 'node:crypto';
import {floors,planSheets,planFiles,planSets} from './schema.ts';
import type {Database} from './db.ts';

type Tx=Parameters<Parameters<Database['transaction']>[0]>[0];
const normalize=(s:string|null)=>s?.trim().toLowerCase().replace(/\s+/g,' ')??'';
export async function measurementSheets(db:Database|Tx,projectId:string,floorId:string){
  const mapped=await db.select().from(floors).where(eq(floors.projectId,projectId)).orderBy(asc(floors.id));
  const floor=mapped.find(f=>f.id===floorId);
  if(!floor)return null;
  const rows=await db.select({sheet:planSheets,file:planFiles,version:planSets.indexVersion})
    .from(planSheets).innerJoin(planSets,eq(planSets.id,planSheets.planSetId))
    .innerJoin(planFiles,eq(planFiles.id,planSets.fileId))
    .where(and(eq(planSets.projectId,projectId),eq(planFiles.projectId,projectId),
      eq(planSheets.excludedFromDrafting,false),eq(planSheets.purpose,'floor_plan'),isNotNull(planSheets.reviewedAt)))
    .orderBy(asc(planSheets.id));
  const primary=rows.find(r=>r.sheet.id===floor.sourcePageId);
  if(!primary||primary.version!==floor.sourceVersion||primary.file.sha256!==floor.sourceChecksum)return null;
  const name=normalize(floor.name);
  const unique=name&&mapped.filter(f=>normalize(f.name)===name).length===1;
  const peers=rows.filter(({sheet})=>unique&&sheet.id!==primary.sheet.id&&normalize(sheet.floorRange)===name&&
    !mapped.some(f=>f.sourcePageId===sheet.id&&f.id!==floorId));
  const pin=createHash('sha256').update(JSON.stringify([floor.id,floor.mappingVersion,name,
    ...[primary,...peers].map(({sheet,file,version})=>[sheet.id,sheet.reviewVersion,version,file.sha256,file.dwgSha256,sheet.page])
  ])).digest('hex');
  return {primary,peers,pin};
}
