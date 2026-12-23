import { gridFrame, inFrame } from '../../../src/domain/grid-alignment.ts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { applyRiserOperation, emptyRiserDraft, effectiveLayout, riserSystems, riserZones, tagShapes } from '../../../src/domain/risers.ts';
import type { GridFloor, RiserCommand, RiserHistory } from '../../../src/domain/risers.ts';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
import { maxCoordinateMm } from '../../../src/domain/drawing.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { AccountOptions } from './accounts.ts';
import type { Database } from './db.ts';
import { digest } from './password.ts';
import { floorCalibrations, floorRevisions, floors, projectGrids, projectHeatingSettings, projectRiserDrafts, projects } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const point=z.object({x:z.number().finite().min(-maxCoordinateMm).max(maxCoordinateMm),y:z.number().finite().min(-maxCoordinateMm).max(maxCoordinateMm)});
const system=z.enum(riserSystems), zone=z.enum(riserZones);
const tag=z.string().trim().min(1).max(100);
const fixture=z.object({id:uuid,tag,type:tag,point,sourceObjectId:z.string().min(1).max(100).nullable()});
const circle=z.object({id:uuid,riserId:uuid,center:point,radius:z.number().positive().max(maxCoordinateMm),fixtures:z.array(fixture).max(300)});
const ids=z.array(uuid).min(1).max(200);
const operationSchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('undo')}),z.object({type:z.literal('redo')}),
  z.object({type:z.literal('place'),floorId:uuid,point,ids:z.array(uuid).min(1).max(2),pair:uuid.nullable(),system,zone}),
  z.object({type:z.literal('edit'),floorId:uuid,ids,patch:z.object({name:tag.optional(),system:system.optional(),zone:zone.optional(),color:z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),shape:z.enum(tagShapes).optional(),confirmed:z.boolean().optional()})}),
  z.object({type:z.literal('delete'),floorId:uuid,ids}),
  z.object({type:z.literal('circle'),floorId:uuid,circle}),
  z.object({type:z.literal('removeCircle'),floorId:uuid,id:uuid}),
  z.object({type:z.literal('follow'),floorId:uuid,targets:ids,carryFixtures:z.boolean()}),
  z.object({type:z.literal('range'),floorId:uuid,ids,targets:z.array(uuid).max(200),carryFixtures:z.boolean()}),
  z.object({type:z.literal('carry'),floorId:uuid,riserId:uuid,targets:ids}),
  z.object({type:z.literal('activate'),floorId:uuid}),
  z.object({type:z.literal('reset'),floorId:uuid}),
  z.object({type:z.literal('feed'),floorId:uuid,riserId:uuid,pipeId:z.string().min(1).max(100).nullable()}),
  z.object({type:z.literal('units'),units:z.array(z.object({type:tag,cold:z.number().nonnegative().max(1000),hot:z.number().nonnegative().max(1000)})).max(200)}),
]);
const writeSchema=requestSchema.extend({version:z.number().int().nonnegative(),heatingVersion:z.number().int().nonnegative(),operation:operationSchema});
const params=z.object({id:uuid});
type Query=Database | Parameters<Parameters<Database['transaction']>[0]>[0];

async function gridFloors(db:Query,projectId:string):Promise<(GridFloor & {calibrationId:number|null;mappingVersion:number})[]> {
  const [grid]=await db.select().from(projectGrids).where(eq(projectGrids.projectId,projectId));
  const rows=await db.select().from(floors).where(eq(floors.projectId,projectId)).orderBy(asc(floors.name));
  const calibrated=[];
  for(const row of rows){
    const [calibration]=await db.select().from(floorCalibrations).where(and(eq(floorCalibrations.floorId,row.id),eq(floorCalibrations.mappingVersion,row.mappingVersion))).orderBy(desc(floorCalibrations.id)).limit(1);
    calibrated.push({row,calibration});
  }
  const root=calibrated.find(item=>item.row.id===grid?.referenceFloorId);
  const validRoot=grid && root?.calibration?.id===grid.referenceCalibrationId && root.calibration.transform.status==='confirmed'&&root.calibration.transform.sourcePageId===root.row.sourcePageId&&root.calibration.transform.sourceVersion===root.row.sourceVersion;
  const result:(GridFloor & {calibrationId:number|null;mappingVersion:number})[]=[];
  for(const {row,calibration} of calibrated) {
    const aligned=Boolean(validRoot && grid && calibration?.transform.status==='confirmed' && calibration.transform.sourceVersion===row.sourceVersion && calibration.transform.sourcePageId===row.sourcePageId && root?.calibration && inFrame(calibration,gridFrame(root.calibration)));
    result.push({id:row.id,name:row.name,calibrationId:calibration?.id??null,mappingVersion:row.mappingVersion,aligned,gridKey:aligned&&root?.calibration?String(gridFrame(root.calibration)):null,layoutKey:row.sourceChecksum&&row.sourcePageId?row.sourcePageId+':'+row.sourceVersion+':'+row.sourceChecksum:null});
  }
  return result.sort(compareFloorNames);
}
async function readState(db:Query,id:string,actorId:string) {
  const [latest]=await db.select().from(projectRiserDrafts).where(eq(projectRiserDrafts.projectId,id)).orderBy(desc(projectRiserDrafts.version)).limit(1);
  const [heating]=await db.select({mode:projectHeatingSettings.mode,version:projectHeatingSettings.version}).from(projectHeatingSettings).where(eq(projectHeatingSettings.projectId,id)).orderBy(desc(projectHeatingSettings.version)).limit(1);
  const alignedFloors=await gridFloors(db,id);
  const context=digest(JSON.stringify([heating?.version??0,alignedFloors.map(f=>[f.id,f.gridKey,f.layoutKey,f.mappingVersion,f.calibrationId]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]));
  const history:RiserHistory=latest?.actorId===actorId&&latest.history?.context===context?latest.history:{context,undo:[],redo:[]};
  const state={id:latest?.id??null,draft:latest?.draft??emptyRiserDraft,version:latest?.version??0,heating:heating??{mode:null,version:0},floors:alignedFloors,canUndo:history.undo.length>0,canRedo:history.redo.length>0};
  return {state,history};
}
export function registerRisers(app:FastifyInstance,{db}:AccountOptions) {
  app.get('/api/projects/:id/risers',async request=>{
    const actor=await requireUser(db,request);const {id}=readInput(params,request.params);
    const [project]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor)));
    if(!project)throw new RequestError(404,'Project was not found.');
    return (await readState(db,id,actor.id)).state;
  });
  app.post('/api/projects/:id/risers',{bodyLimit:1024*1024},async request=>{
    const actor=await requireUser(db,request);const {id}=readInput(params,request.params);const input=writeInput(writeSchema,request);
    return db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'project-riser:'+actor.id+':'+input.requestId},0))`);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:'+id},0))`);
      const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
      if(!project)throw new RequestError(404,'Project was not found.');
      const payloadHash=digest(JSON.stringify([id,input.version,input.heatingVersion,input.operation]));
      const [prior]=await tx.select().from(projectRiserDrafts).where(and(eq(projectRiserDrafts.actorId,actor.id),eq(projectRiserDrafts.requestId,input.requestId)));
      const {state:current,history}=await readState(tx,id,actor.id);
      if(prior){if(prior.projectId!==id||prior.payloadHash!==payloadHash)throw new RequestError(409,'Request ID already used.');return current;}
      if(input.version!==current.version||input.heatingVersion!==current.heating.version)throw new RequestError(409,'Riser draft or heating system changed. Reload before editing.');
      const op:RiserCommand=input.operation;
      if(op.type==='feed'&&op.pipeId || op.type==='circle'&&op.circle.fixtures.some(f=>f.sourceObjectId)) {
        const [floor]=await tx.select().from(floors).where(and(eq(floors.id,op.floorId),eq(floors.projectId,id))).for('update');
        const [revision]=floor?await tx.select().from(floorRevisions).where(and(eq(floorRevisions.floorId,floor.id),eq(floorRevisions.mappingVersion,floor.mappingVersion))).orderBy(desc(floorRevisions.number)).limit(1):[];
        if(op.type==='feed'&&!revision?.objects.some(o=>o.id===op.pipeId&&o.kind==='pipe'&&o.discipline==='Plumbing'))throw new RequestError(422,'Select an existing saved plumbing pipe on this floor.');
        if(op.type==='circle'&&op.circle.fixtures.some(f=>f.sourceObjectId&&!revision?.objects.some(o=>o.id===f.sourceObjectId&&o.kind==='fixture'&&o.discipline==='Plumbing'&&o.points[0]?.x===f.point.x&&o.points[0]?.y===f.point.y)))throw new RequestError(422,'A selected fixture is not in the current saved floor revision.');
      }
      let draft;
      let nextHistory:RiserHistory;
      if(op.type==='undo'||op.type==='redo'){
        const target=history[op.type].at(-1);
        if(target===undefined)throw new RequestError(409,'No eligible '+op.type+' in your current project riser history.');
        const [snapshot]=target===0?[]:await tx.select({draft:projectRiserDrafts.draft}).from(projectRiserDrafts).where(and(eq(projectRiserDrafts.projectId,id),eq(projectRiserDrafts.version,target)));
        if(target!==0&&!snapshot)throw new RequestError(409,'Riser history is unavailable.');
        draft=snapshot?.draft??emptyRiserDraft;
        // A restore is another append-only version. Work by other actors and grid/heating changes invalidate the previous stack.
        nextHistory=op.type==='undo'?{...history,undo:history.undo.slice(0,-1),redo:[...history.redo,current.version]}:{...history,redo:history.redo.slice(0,-1),undo:[...history.undo,current.version].slice(-100)};
      }else{
        try{draft=applyRiserOperation(current.draft,op,current.floors,current.heating.mode);}catch(error){if(error instanceof RangeError)throw new RequestError(422,error.message);throw error;}
        nextHistory={context:history.context,undo:[...history.undo,current.version].slice(-100),redo:[]};
      }
      if(JSON.stringify(draft).length>2_000_000)throw new RequestError(422,'Riser workspace exceeds the supported size.');
      // Verify every follower resolves; geometry is stored only on its active source.
      for(const layout of draft.layouts)effectiveLayout(draft,layout.floorId);
      const version=current.version+1;
      const [event]=await tx.insert(projectRiserDrafts).values({projectId:id,version,actorId:actor.id,requestId:input.requestId,payloadHash,draft,history:nextHistory}).returning({id:projectRiserDrafts.id});
      return {...current,id:event!.id,version,draft,canUndo:nextHistory.undo.length>0,canRedo:nextHistory.redo.length>0};
    });
  });
}
