import { createHmac,randomUUID,timingSafeEqual } from 'node:crypto';
import { and,asc,eq,inArray,sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { digest } from './password.ts';
import { readInput,requestSchema,RequestError,requireUser,uuid,writeInput } from './accounts.ts';
import type { AccountOptions } from './accounts.ts';
import type { Database } from './db.ts';
import type { PlanStorage } from './plan-storage.ts';
import { projectVisibility } from './workspace.ts';
import { projects,projectMembers,planFiles,planSets,planSheets,planPlotVersions,floors,floorCalibrations,floorDetailConfirmations,projectGrids,projectHeatingSettings,projectRiserDrafts,projectCoordinationRevisions,floorRevisions,drawingPackages,projectChangeReceipts } from './schema.ts';
import type { Calibration } from '../../../src/domain/calibration.ts';
import type { CoordinationDraft } from '../../../src/domain/coordination.ts';
import type { RiserDraft } from '../../../src/domain/risers.ts';

const maxArchiveBytes=60*1024*1024;
type Tx=Parameters<Parameters<Database['transaction']>[0]>[0];
const signature=(secret:string,payload:string)=>createHmac('sha256',secret).update('WPR-project-file-v1\n').update(payload).digest('hex');
const date=(value:Date)=>new Date(String(value));
function required<T>(value:T|undefined):T{if(value===undefined)throw new RequestError(422,'Project file contains an unresolved reference.');return value;}
async function collect(tx:Tx,id:string,actorId:string,storage:PlanStorage|undefined){
 const [project]=await tx.select().from(projects).where(eq(projects.id,id));
 if(!project)throw new RequestError(404,'Project was not found.');
 const files=await tx.select().from(planFiles).where(eq(planFiles.projectId,id));
 const sets=await tx.select().from(planSets).where(eq(planSets.projectId,id));
 const sheets=sets.length?await tx.select().from(planSheets).where(inArray(planSheets.planSetId,sets.map(s=>s.id))):[];
 const plots=files.length?await tx.select().from(planPlotVersions).where(inArray(planPlotVersions.fileId,files.map(s=>s.id))).orderBy(asc(planPlotVersions.createdAt),asc(planPlotVersions.id)):[];
 const projectFloors=await tx.select().from(floors).where(eq(floors.projectId,id));
 const ids=projectFloors.map(f=>f.id);
 const calibrations=ids.length?await tx.select().from(floorCalibrations).where(inArray(floorCalibrations.floorId,ids)).orderBy(asc(floorCalibrations.id)):[];
 const details=ids.length?await tx.select().from(floorDetailConfirmations).where(inArray(floorDetailConfirmations.floorId,ids)).orderBy(asc(floorDetailConfirmations.id)):[];
 const revisions=ids.length?await tx.select().from(floorRevisions).where(inArray(floorRevisions.floorId,ids)).orderBy(asc(floorRevisions.floorId),asc(floorRevisions.number)):[];
 const packages=ids.length?await tx.select().from(drawingPackages).where(and(inArray(drawingPackages.floorId,ids),eq(drawingPackages.actorId,actorId))):[];
 const [grid]=await tx.select().from(projectGrids).where(eq(projectGrids.projectId,id));
 const heating=await tx.select().from(projectHeatingSettings).where(eq(projectHeatingSettings.projectId,id)).orderBy(asc(projectHeatingSettings.version));
 const risers=await tx.select().from(projectRiserDrafts).where(eq(projectRiserDrafts.projectId,id)).orderBy(asc(projectRiserDrafts.version));
 const coordination=await tx.select().from(projectCoordinationRevisions).where(eq(projectCoordinationRevisions.projectId,id)).orderBy(asc(projectCoordinationRevisions.version));
 const blobs:Record<string,string>={};
 let bytes=0;
 async function include(key:string,hash:string){
   if(blobs[hash]!==undefined)return;
   const data=await storage?.read(key);
   if(!data||digest(data)!==hash)throw new RequestError(503,'An original plan or plot is unavailable or failed its checksum.');
   bytes+=data.length;
   if(bytes>40*1024*1024)throw new RequestError(422,'Project file exceeds the 40 MiB source-plan limit.');
   blobs[hash]=data.toString('base64');
 }
 for(const file of files){await include(file.storageKey,file.sha256);if(file.dwgSha256)await include('plans/projects/'+id+'/cad/'+file.dwgSha256+'.dwg',file.dwgSha256);}
 for(const plot of plots)await include(plot.storageKey,plot.sha256);
 return {project,files,sets,sheets,plots,floors:projectFloors,calibrations,details,revisions,packages,grid:grid??null,heating,risers,coordination,blobs};
}
type Archive=Awaited<ReturnType<typeof collect>>;
function decode(payload:string):Archive {
 try{return JSON.parse(payload) as Archive;}catch{throw new RequestError(422,'Invalid project file.');}
}
export function registerProjectArchive(app:FastifyInstance,{db,secret}:AccountOptions,storage?:PlanStorage){
 app.get('/api/projects/:id/project-file',{config:{rateLimit:{max:3,timeWindow:'1 minute'}}},async(request,reply)=>{
  const actor=await requireUser(db,request);
  const {id}=readInput(z.object({id:uuid}),request.params);
  const [project]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor)));
  if(!project)throw new RequestError(404,'Project was not found.');
  const archive=await db.transaction(tx=>collect(tx,id,actor.id,storage),{isolationLevel:'repeatable read',accessMode:'read only'});
  const payload=JSON.stringify(archive);
  if(Buffer.byteLength(payload)>maxArchiveBytes-1024)throw new RequestError(422,'Project file exceeds the 60 MiB package limit.');
  const bytes=Buffer.from(JSON.stringify({format:'wpr-project-v1',payload,signature:signature(secret,payload)}));
  if(bytes.length>maxArchiveBytes)throw new RequestError(422,'Project file exceeds the 60 MiB package limit.');
  const code=archive.project.code.replace(/[^A-Za-z0-9-]/g,'-').slice(0,40);
  return reply.header('Content-Disposition','attachment; filename="'+(code||'WPR')+'.wprproject"').header('X-Content-Type-Options','nosniff').type('application/json').send(bytes);
 });
 app.post('/api/project-files/open',{bodyLimit:80*1024*1024,config:{rateLimit:{max:12,timeWindow:'1 minute'}}},async(request,reply)=>{
  const actor=await requireUser(db,request);
  const input=writeInput(requestSchema.extend({file:z.string().max(maxArchiveBytes),code:z.string().trim().max(40).default('')}),request);
  let envelope:unknown;try{envelope=JSON.parse(input.file);}catch{throw new RequestError(422,'Choose a valid WPR project file.');}
  const {payload,signature:mac}=readInput(z.object({format:z.literal('wpr-project-v1'),payload:z.string().max(maxArchiveBytes),signature:z.string().regex(/^[a-f0-9]{64}$/)}),envelope);
  if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(signature(secret,payload),'hex')))throw new RequestError(422,'Project file is modified or was signed by another WPR installation.');
  const archive=decode(payload);
  // Default is to open the existing project, never overwrite it or silently duplicate it.
  const [source]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,archive.project.id),projectVisibility(db,actor)));
  if(source&&!input.code)return {id:source.id,restored:false};
  if(actor.role!=='admin')throw new RequestError(403,'Only administrators can restore a new project copy.');
  if(archive.files.length&&!storage)throw new RequestError(503,'Plan storage is unavailable.');
  const code=input.code||archive.project.code;
  const id=input.requestId;
  const written:string[]=[];
  const result=await db.transaction(async tx=>{
   try{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'project-file:'+id},0))`);
    const fingerprint=digest(JSON.stringify([mac,code]));
    const [prior]=await tx.select().from(projectChangeReceipts).where(and(eq(projectChangeReceipts.actorId,actor.id),eq(projectChangeReceipts.requestId,id)));
    if(prior){if(prior.payloadHash!==fingerprint)throw new RequestError(409,'Request ID already used.');return {id,restored:true};}
    const [existing]=await tx.select({id:projects.id}).from(projects).where(eq(projects.code,code));
    if(existing)throw new RequestError(409,'Project code is in use. Enter a new code to restore a copy.');
    await tx.insert(projectChangeReceipts).values({actorId:actor.id,requestId:id,payloadHash:fingerprint});
    await tx.insert(projects).values({id,code,name:archive.project.name,address:archive.project.address});
    await tx.insert(projectMembers).values({projectId:id,userId:actor.id});
    const fileIds=new Map(archive.files.map(r=>[r.id,randomUUID()]));
    const setIds=new Map(archive.sets.map(r=>[r.id,randomUUID()]));
    const sheetIds=new Map(archive.sheets.map(r=>[r.id,randomUUID()]));
    const floorIds=new Map(archive.floors.map(r=>[r.id,randomUUID()]));
    const plotIds=new Map(archive.plots.map(r=>[r.id,randomUUID()]));
    const riserIds=new Map(archive.risers.map(r=>[r.id,randomUUID()]));
    const calibrationIds=new Map<number,number>();
    const floorId=(old:string)=>required(floorIds.get(old));
    const sheetId=(old:string)=>required(sheetIds.get(old));
    const calibrationId=(old:number)=>required(calibrationIds.get(old));
    const transform=(old:Calibration)=>({...old,sourcePageId:sheetId(old.sourcePageId)});
    function remapDraft(draft:RiserDraft):RiserDraft{return {...draft,layouts:draft.layouts.map(l=>({...l,floorId:floorId(l.floorId),follows:l.follows?floorId(l.follows):null})),feeds:draft.feeds.map(f=>({...f,floorId:floorId(f.floorId)})),rangeLinks:draft.rangeLinks.map(l=>({...l,sourceFloorId:floorId(l.sourceFloorId),targetFloorId:floorId(l.targetFloorId)}))};}
    function remapObjectKey(key:string){
      const [project,oldFloor,objectId]=JSON.parse(key) as [string,string,string];
      if(project!==archive.project.id||!objectId)throw new RequestError(422,'Invalid coordination object reference.');
      return JSON.stringify([id,floorId(oldFloor),objectId]);
    }
    function remapCoordination(draft:CoordinationDraft):CoordinationDraft{
      return {datums:draft.datums.map(d=>({...d,floorId:floorId(d.floorId)})),
        elevations:draft.elevations.map(e=>({...e,key:remapObjectKey(e.key)})),
        links:draft.links.map(l=>({from:{...l.from,key:remapObjectKey(l.from.key)},to:{...l.to,key:remapObjectKey(l.to.key)}}))};
    }
    function remapModelSource(key:string){
      const [project,root,rows]=JSON.parse(key) as [string,number|null,[string,number|null,number,string|null,number|null,string][]];
      if(project!==archive.project.id)throw new RequestError(422,'Invalid coordination source reference.');
      const mapped=rows.map(([oldFloor,version,mapping,checksum,calibration,status])=>
        [floorId(oldFloor),version,mapping,checksum,calibration===null?null:calibrationId(calibration),status] as const)
        .sort((a,b)=>a[0].localeCompare(b[0]));
      return JSON.stringify([id,root===null?null:calibrationId(root),mapped]);
    }
    async function saveBlob(key:string,hash:string){
      if(written.includes(key))return;
      const data=Buffer.from(required(archive.blobs[hash]),'base64');
      if(digest(data)!==hash)throw new RequestError(422,'Project file plan checksum mismatch.');
      written.push(key);await storage!.write(key,data);
    }
    const fileKey=(file:Archive['files'][number],hash:string)=>'plans/projects/'+id+'/'+(file.dwgSha256?'cad/'+file.dwgSha256+'/':'')+hash+'.pdf';
    for(const file of archive.files){
      const storageKey=fileKey(file,file.sha256);await saveBlob(storageKey,file.sha256);
      if(file.dwgSha256)await saveBlob('plans/projects/'+id+'/cad/'+file.dwgSha256+'.dwg',file.dwgSha256);
      await tx.insert(planFiles).values({...file,id:required(fileIds.get(file.id)),projectId:id,storageKey,uploadedBy:actor.id,createdAt:date(file.createdAt)});
    }
    for(const set of archive.sets)await tx.insert(planSets).values({...set,id:required(setIds.get(set.id)),projectId:id,fileId:required(fileIds.get(set.fileId)),createdAt:date(set.createdAt)});
    for(const sheet of archive.sheets)await tx.insert(planSheets).values({...sheet,id:sheetId(sheet.id),planSetId:required(setIds.get(sheet.planSetId)),reviewedBy:sheet.reviewedBy?actor.id:null,reviewedAt:sheet.reviewedAt?date(sheet.reviewedAt):null,createdAt:date(sheet.createdAt)});
    for(const plot of archive.plots){
      const file=required(archive.files.find(f=>f.id===plot.fileId)),storageKey=fileKey(file,plot.sha256);
      await saveBlob(storageKey,plot.sha256);
      await tx.insert(planPlotVersions).values({...plot,id:required(plotIds.get(plot.id)),fileId:required(fileIds.get(plot.fileId)),storageKey,generatedBy:actor.id,createdAt:date(plot.createdAt)});
    }
    for(const floor of archive.floors)await tx.insert(floors).values({...floor,id:floorId(floor.id),projectId:id,sourcePageId:floor.sourcePageId?sheetId(floor.sourcePageId):null,createdAt:date(floor.createdAt)});
    for(const row of archive.calibrations){
      const {id:oldId,...rest}=row;const e=row.gridEvidence;
      const [saved]=await tx.insert(floorCalibrations).values({...rest,floorId:floorId(row.floorId),sourcePageId:sheetId(row.sourcePageId),transform:transform(row.transform),confirmedBy:actor.id,createdAt:date(row.createdAt),gridEvidence:e?{...e,referenceFloorId:floorId(e.referenceFloorId),referenceCalibrationId:calibrationId(e.referenceCalibrationId),rootCalibrationId:calibrationId(e.rootCalibrationId)}:null}).returning({id:floorCalibrations.id});
      calibrationIds.set(oldId,required(saved).id);
    }
    if(archive.grid)await tx.insert(projectGrids).values({...archive.grid,projectId:id,referenceFloorId:floorId(archive.grid.referenceFloorId),referenceCalibrationId:calibrationId(archive.grid.referenceCalibrationId),createdAt:date(archive.grid.createdAt)});
    for(const row of archive.details){const {id:oldId,...rest}=row;void oldId;await tx.insert(floorDetailConfirmations).values({...rest,floorId:floorId(row.floorId),sourcePageId:sheetId(row.sourcePageId),confirmedBy:actor.id,createdAt:date(row.createdAt)});}
    for(const row of archive.heating)await tx.insert(projectHeatingSettings).values({...row,projectId:id,actorId:actor.id,requestId:randomUUID(),createdAt:date(row.createdAt)});
    for(const row of archive.risers)await tx.insert(projectRiserDrafts).values({...row,id:required(riserIds.get(row.id)),projectId:id,actorId:actor.id,requestId:randomUUID(),draft:remapDraft(row.draft),history:null,createdAt:date(row.createdAt)});
    for(const row of archive.revisions)await tx.insert(floorRevisions).values({...row,id:randomUUID(),floorId:floorId(row.floorId),riserDraftId:row.riserDraftId?required(riserIds.get(row.riserDraftId)):null,plotVersionId:row.plotVersionId?required(plotIds.get(row.plotVersionId)):null,transform:row.transform?transform(row.transform):null,savedBy:actor.id,createdAt:date(row.createdAt)});
    // Old signed archives predate coordination. A new copy remaps every immutable
    // revision, preserving whether its source is current or stale.
    for(const row of archive.coordination??[]){
      const draft=remapCoordination(row.draft),sourceSnapshotKey=remapModelSource(row.sourceSnapshotKey);
      await tx.insert(projectCoordinationRevisions).values({...row,projectId:id,actorId:actor.id,requestId:randomUUID(),
        draft,sourceSnapshotKey,payloadHash:digest(JSON.stringify([id,row.version,sourceSnapshotKey,draft])),createdAt:date(row.createdAt)});
    }
    // Only the exporter's working draft is included. AI job identities and review approvals do not transfer.
    for(const row of archive.packages){const {aiStage,...drawing}=row.drawing;void aiStage;await tx.insert(drawingPackages).values({floorId:floorId(row.floorId),actorId:actor.id,version:randomUUID(),drawing:{...drawing,edits:drawing.edits.map(e=>e.type==='calibration'?{...e,value:transform(e.value)}:e),redo:drawing.redo.map(e=>e.type==='calibration'?{...e,value:transform(e.value)}:e),setupCalibrationId:drawing.setupCalibrationId===null?null:calibrationId(drawing.setupCalibrationId)}});}
    return {id,restored:true};
   }catch(error){for(const key of written)await storage?.remove(key).catch(()=>{});throw error;}
  });
  return reply.code(201).send(result);
 });
}
