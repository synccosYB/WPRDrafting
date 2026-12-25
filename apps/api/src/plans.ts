import { isCoverTitle } from '../../../src/domain/plan-sheets.ts';
import {detectedFloors} from '../../../src/domain/detected-floors.ts';
import {sharedWork} from '../../../src/domain/shared-work.ts';
import {evidenceKey,evidenceProblem} from '../../../src/domain/evidence.ts';
import {currentHeights} from './service-heights.ts';
import {coordinationAppendix} from '../../../src/domain/coordination-appendix.ts';
import {coordinatedBuilding} from '../../../src/domain/coordination.ts';
import {coordinateVertical,spanLine,verticalContext,type VerticalInput} from '../../../src/domain/vertical-services.ts';
import {clearanceLines} from '../../../src/domain/service-review.ts';
import {projectCoordinationRevisions} from './schema.ts';
import {buildingIndex,preliminaryDocument,preliminaryPages,sheetDirectory,sheetIndex} from '../../../src/domain/trade-drawing.ts';
import {takeoffPages} from '../../../src/domain/takeoff.ts';
import {renderPackage} from './drawing-package.ts';
import {planItems,summarize,takeoffCsv,type Item} from '../../../src/domain/takeoff.ts';
import {engineeringReview} from '../../../src/domain/engineering-review.ts';
import {generatedSnapshot,packageSheets,submissionBlocker} from '../../../src/domain/generated-review.ts';
import {submitGenerated} from './generated-review.ts';
import {checkpointPasses,minimumAcceptancePoints} from '../../../src/domain/plan-acceptance.ts';
import {scanRaster} from './plan-ocr.ts';
import {measurementSheets} from './measurement-sheets.ts';
import {measurementPage} from './plan-pdf.ts';
import {millimetres,pdfDimensions,type PlanRead} from '../../../src/domain/plan-measurements.ts';
import {designFloor} from '../../../src/domain/autonomous-design.ts';
import {floorBoundary,validFixtureArea} from '../../../src/domain/ai-drafting.ts';
import {renderAiPages} from './ai-pdf-renderer.ts';
import {lineSymbols,rasterSymbols,type Scan} from './line-symbols.ts';
import {recognize} from './symbol-recognition.ts';
import type {CoordinationAdvisor} from './coordination-advisor.ts';
import {symbolCatalog,type Recognition} from '../../../src/domain/symbol-recognition.ts';
import {symbolReviews} from './schema.ts';
import {PassThrough} from 'node:stream';
import {floorLabel,viewGrids,resolvePlanViews} from '../../../src/domain/building-generation.ts';
import {sizingSchedule} from '../../../src/domain/route-engineering.ts';
import { draftRuns } from './schema.ts';
import { assemble } from '../../../src/domain/dwg-building.ts';
import { draftBlockers,prepareDraft,compactStage,trades,type DraftStage } from '../../../src/domain/trade-drawing.ts';
import { gridToleranceMm } from '../../../src/domain/grid-alignment.ts';
import {isDeepStrictEqual} from 'node:util';
import {acceptable,type Field} from '../../../src/domain/engineering.ts';
import {roomEngineering} from './schema.ts';
import {clarificationQueue,openingDecision,questions,validateDecision} from '../../../src/domain/clarifications.ts';
import type {Answers} from '../../../src/domain/trade-routing.ts';
import {clarifications} from './schema.ts';
import { architectural, assess } from '../../../src/domain/architecture.ts';
import { scanFixtures, scanArchitecture } from './plan-dwg.ts';
import { roomGrids, snapshot, hashText } from './building-model.ts';
import { floorCalibrations, plumbingStudies } from './schema.ts';
import { proposePlumbing, locateFixtures, verifyStudy } from '../../../src/domain/plumbing-study.ts';
import { sheetToWorldRaw } from '../../../src/domain/calibration.ts';
import multipart from '@fastify/multipart';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { compareFloorNames, planSetOrder } from '../../../src/domain/sheet-order.ts';
import type { SheetOrderInput } from '../../../src/domain/sheet-order.ts';
import { maxPlanBytes, maxPlanPages, planChunkBytes, sheetPurposes } from '../../../src/domain/plan-sheets.ts';
import { readInput, requestSchema, RequestError, requireUser, uuid, writeInput } from './accounts.ts';
import type { Database } from './db.ts';
import { digest } from './password.ts';
import { renderPlanPage, renderPlanDetail } from './plan-pdf.ts';
import { planPlot, regenerateDwgPlot } from './plan-plots.ts';
import type { PlanStorage } from './plan-storage.ts';
import { finishPlanUpload, planUploadStatus, savePlanChunk } from './plan-uploads.ts';
import { floors, planFiles, planSets, planSheets, projects, sheetReviewReceipts } from './schema.ts';
import { projectVisibility } from './workspace.ts';

const route = '/api/projects/:projectId/plan-sets';
const projectParams = z.object({ projectId: uuid });
const setParams = projectParams.extend({ setId: uuid });
const uploadParams = projectParams.extend({ uploadId: uuid });
const pageParams = setParams.extend({ page: z.coerce.number().int().min(1).max(maxPlanPages) });
const uploadMetadata = requestSchema.extend({
  name: z.string().trim().min(1).max(240).refine((value) =>
    /^[^/\\]+\.(?:pdf|dwg)$/i.test(value) && Array.from(value).every((character) => character.charCodeAt(0) >= 32),
  'Use a PDF or DWG filename.'),
  offset: z.coerce.number().int().min(0).max(maxPlanBytes),
  total: z.coerce.number().int().min(1).max(maxPlanBytes),
});
const filenameValue = (limit: number) => z.string().trim().max(limit).nullable();
const scopeInput = requestSchema.extend({
  changes: z.array(z.object({
    page: z.number().int().min(1).max(maxPlanPages),
    reviewVersion: z.number().int().nonnegative(),
    excluded: z.boolean(),
  })).min(1).max(maxPlanPages).refine((changes) => new Set(changes.map(({ page }) => page)).size === changes.length,
    'Include each page only once.'),
});

const reviewInput = requestSchema.extend({
  reviewVersion: z.number().int().min(0),
  sheetNumber: filenameValue(40),
  title: filenameValue(160),
  floorRange: filenameValue(80),
  purpose: z.enum(sheetPurposes.map(([key]) => key)),
  createFloor: z.boolean().default(false),
  floorName: z.string().trim().max(120).optional(),
  createAdditionalFloor: z.boolean().optional(),
  linkDetected:z.boolean().optional(),
});

export async function registerPlans(app: FastifyInstance, db: Database, storage?: PlanStorage,advisor?:CoordinationAdvisor) {
  await app.register(multipart, { limits: { files: 1, fields: 4, parts: 6, fieldSize: 1024, fileSize: planChunkBytes + 1 } });

  async function requireProject(request: FastifyRequest, projectId: string) {
    const actor = await requireUser(db, request);
    const [project] = await db.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id, projectId), projectVisibility(db, actor)));
    if (!project) throw new RequestError(404, 'Project was not found.');
    return actor;
  }
  function requireStorage() {
    if (!storage) throw new RequestError(503, 'Plan storage is unavailable. Ask an administrator to connect the plan storage bucket.');
    return storage;
  }

  async function architectureSheets(projectId:string){
    const rows=await db.select({id:planSheets.id,setId:planSheets.planSetId,number:planSheets.sheetNumber,floor:planSheets.floorRange,reviewed:planSheets.reviewedAt,
      purpose:planSheets.purpose,page:planSheets.page,sha:planFiles.dwgSha256,name:planFiles.name,cad:planFiles.cadSheets,uploaded:planSets.createdAt})
      .from(planSheets).innerJoin(planSets,eq(planSets.id,planSheets.planSetId))
      .innerJoin(planFiles,eq(planSets.fileId,planFiles.id))
      .where(and(eq(planSets.projectId,projectId),eq(planFiles.projectId,projectId),
        eq(planSheets.excludedFromDrafting,false),eq(planSheets.purpose,'floor_plan'),sql`${planFiles.dwgSha256} is not null`))
      .orderBy(asc(planSheets.sheetNumber),asc(planSheets.id));
    return rows.flatMap(r=>{
      const cad=r.cad?.[r.page-1];
      const layout=cad?.layout;
      const frame=cad?.modelFrame?{modelFrame:cad.modelFrame,scale:cad.scale}:undefined;
      if(!layout||!r.sha||!architectural(r.number,r.name,r.sha,r.purpose,!!r.reviewed))return [];
      return [{id:r.id,setId:r.setId,number:r.number||layout,floor:r.floor||'Floor unresolved',layout,sha:r.sha,page:r.page,uploaded:r.uploaded,frame,confirmedFloor:r.reviewed?r.floor:null}];
    });
  }

  app.get('/api/projects/:projectId/architecture',async request=>{
    const {projectId}=readInput(projectParams,request.params);
    await requireProject(request,projectId);
    return architectureSheets(projectId);
  });

  // Cache only immutable decoded geometry, never answers, floor links or grids.
  const decode=sharedWork<Awaited<ReturnType<typeof scanArchitecture>>>(3,180000);
 const preview=sharedWork<Awaited<ReturnType<typeof renderPlanPage>>>();
 async function loadArchitecture(request:FastifyRequest,writing=false,recognition?:{source:string;viewport:string},selected?:{projectId:string;sheetId:string}){
    const {projectId,sheetId}=selected??readInput(projectParams.extend({sheetId:uuid}),request.params);
    const actor=await requireProject(request,projectId);
    const canEdit=actor.role==='admin'||actor.canReviewDrawings;
    if(writing&&!canEdit)throw new RequestError(403,'Drawing review permission is required.');
    const sheet=(await architectureSheets(projectId)).find(s=>s.id===sheetId);
    if(!sheet)throw new RequestError(404,'Architectural DWG floor sheet not found.');
    const bytes=await requireStorage().read(`plans/projects/${projectId}/cad/${sheet.sha}.dwg`);
    if(!bytes||digest(bytes)!==sheet.sha)throw new RequestError(409,'DWG checksum mismatch.');
    const key=JSON.stringify([projectId,sheet.sha,sheet.frame]);
    const scanned=await decode(key,()=>scanArchitecture(bytes,sheet.sha,sheet.frame));
 const hits=structuredClone(scanned.hits);
 const views=structuredClone((scanned.drawings??[]).filter(g=>g.layout===sheet.layout));
 // One geometry feeds the question register, room assignments and all exports.
    // Retain a physical CAD insert ahead of a coincident concept of the same kind.
    for(const view of views){
      if(sheet.frame && sheet.confirmedFloor && !view.title)view.title=sheet.confirmedFloor;
      const retained:typeof view.marks=[];
      const byCode=new Map<string,typeof view.marks>();
      for(const m of [...view.marks].sort((a,b)=>Number(a.mode==='concept')-Number(b.mode==='concept'))){
        const key=m.trade+'/'+m.code;
        const group=byCode.get(key)??[];
        if(group.some(n=>Math.hypot(n.point.x-m.point.x,n.point.y-m.point.y)*view.mmPerPoint<=gridToleranceMm)){
          view.skipped++;
          continue;
        }
        group.push(m);
        byCode.set(key,group);
        retained.push(m);
      }
      if(retained.length!==view.marks.length){
        const keep=new Set(retained);
        view.marks=view.marks.filter(m=>keep.has(m));
      }
    }
    const linked=await db.select({name:floors.name}).from(floors)
      .where(and(eq(floors.projectId,projectId),eq(floors.sourcePageId,sheetId)));
    const plans=resolvePlanViews(views,linked.map(f=>f.name),sheet.floor);
    const geometry=views[0];
    const primary=hits.filter(h=>h.viewport===geometry?.viewport);
    const original=geometry?questions(geometry):[];
    // Preserve the original register identity. New services use distinct keys under the same DWG revision.
    const source=hashText(JSON.stringify([sheet.sha,sheet.layout,sheet.page,sheet.floor,original.filter(q=>!q.sources&&q.key.startsWith(q.trade+'/'))]));
    const reports=new Map<string,Recognition>();
    let classify:(()=>Promise<void>)|undefined;
    for(const view of views){
      const allow=!!(canEdit&&recognition&&recognition.source===source&&view.viewport===recognition.viewport&&
        views.filter(v=>v.viewport===view.viewport).length===1&&view.title);
      const ctx={actorId:actor.id,projectId,sheetId,sha:sheet.sha,advisor,allow:false};
      const native={...view};
      const report=await recognize(db,view,ctx);
      if(allow&&report?.state==='available')classify=async()=>{
        const updated=await recognize(db,native,{...ctx,allow:true});
        if(updated&&native.viewport){
          view.marks=native.marks;
          reports.set(native.viewport,updated);
        }
      };
      if(report&&view.viewport)reports.set(view.viewport,report);
    }
    // Added after recognition, so a change of heights never reruns symbol matching.
    const heights=await currentHeights(db);
    if(heights)for(const view of views)Object.assign(view,{heights});
    const prompts=geometry&&reports.size?questions(geometry):original;
    const additional=views.slice(1).map(g=>({
      ...assess(sheet,hits.filter(h=>h.viewport===g.viewport)),geometry:g,grids:[],prompts:questions(g)
    }));
    const scope=and(eq(clarifications.projectId,projectId),eq(clarifications.sheetId,sheetId),eq(clarifications.source,source));
    return {plans,classify,reports,actor,canEdit,sheet,geometry,hits:primary,additional,source,scope,prompts,projectId,sheetId};
  }
  function register(rows:(typeof clarifications.$inferSelect)[],canEdit:boolean,source:string,actorId:string){
    const answers:Answers={};
    for(const row of rows){
      if(row.decision)answers[row.question]=row.decision;
      else delete answers[row.question];
    }
    const history=rows.map(row=>({version:row.version,key:row.question,at:new Date(row.createdAt).toISOString(),
      action:row.decision?.opening?.state??(row.decision?'answered':'reopened')}));
    return {version:rows.at(-1)?.version??0,answers,canEdit,source,actorId,history};
  }
  function savedStudies(projectId:string,sheetId:string,source:string,reader:Pick<typeof db,"selectDistinctOn">=db){
    const t=roomEngineering;
    return reader.selectDistinctOn([t.viewport,t.handle],{viewport:t.viewport,handle:t.handle,basis:t.basis,version:t.version})
      .from(t).where(and(eq(t.projectId,projectId),eq(t.sheetId,sheetId),eq(t.source,source)))
      .orderBy(t.viewport,t.handle,desc(t.version));
  }
  app.get('/api/projects/:projectId/architecture/:sheetId',async request=>{
    const {plans,actor,sheet,hits,geometry,additional,prompts,scope,source,canEdit,projectId,sheetId}=await loadArchitecture(request);
    const rows=await db.select().from(clarifications).where(scope).orderBy(asc(clarifications.version));
    const {manifest}=readInput(z.object({manifest:z.literal('1').optional()}),request.query);
    if(manifest){
      const current=register(rows,canEdit,source,actor.id);
      return {sheet,source,version:current.version,register:current,views:plans.map(g=>({viewport:g.viewport,title:g.title,primary:g===geometry,dimensions:g.building?.checks.length??0,walls:g.walls.length}))};
    }
    const studies=await savedStudies(projectId,sheetId,source);
    const grids=await db.transaction(tx=>roomGrids(tx,projectId,sheetId));
    const titles=[geometry,...additional.map(v=>v.geometry)].map(g=>g?.title??'');
    const runs=await db.select({viewport:draftRuns.viewport}).from(draftRuns).where(eq(draftRuns.sheetId,sheetId));
    return {runs,...assess(sheet,hits),geometry,additional:additional.map((v,i)=>({...v,grids:viewGrids(grids,titles,i+1)})),prompts,studies,register:register(rows,canEdit,source,actor.id),
      grids:viewGrids(grids,titles,0)};
  });
  // Poll only the scoped revision. A new revision triggers a fresh DWG read
  // before returning decisions or generating any geometry.
   app.post('/api/projects/:projectId/architecture/:sheetId/area-preview',async request=>{
 const input=writeInput(requestSchema.extend({source:z.string().length(64),version:z.number().int().nonnegative(),viewport:z.string().min(1),trade:z.enum(trades),frame:z.tuple([z.number().finite(),z.number().finite(),z.number().positive().finite(),z.number().positive().finite()])}),request);
 const context=await loadArchitecture(request,true);
 const {prepared,proposal,level,revision}=await prepareView(context,input,true);
 if(prepared.checked<minimumAcceptancePoints||!checkpointPasses(prepared.maxError))throw new RequestError(422,'Verify three independent checkpoints within 2 mm.');
 const marks=proposal!.marks.filter(m=>m.trade===input.trade);
 if(new Set(marks.map(m=>m.handle)).size!==marks.length)throw new RequestError(422,'Review duplicate CAD handles before regeneration.');
 const result=prepared.stage(trades.indexOf(input.trade),input.frame);
 if(!result)throw new RequestError(422,'Resolve drafting holds before regeneration.');
 return {svg:result.plan.svg,trade:input.trade,version:revision,checks:prepared.checked,errorMm:prepared.maxError,holds:result.plan.checks.length,rooms:level.spaces.filter(s=>s.flags.length).length};
 });
app.get('/api/projects/:projectId/architecture/:sheetId/revision',async request=>{
    const {projectId,sheetId}=readInput(projectParams.extend({sheetId:uuid}),request.params);
    await requireProject(request,projectId);
    const {source}=readInput(z.object({source:z.string().length(64)}),request.query);
    const [last]=await db.select({version:clarifications.version}).from(clarifications)
      .where(and(eq(clarifications.projectId,projectId),eq(clarifications.sheetId,sheetId),eq(clarifications.source,source)))
      .orderBy(desc(clarifications.version)).limit(1);
    return {version:last?.version??0};
  });
  // Each trade commits independently. Retry after interruption reuses the
  // completed prefix, including a deliberately withheld (null) sheet.
  app.post('/api/projects/:projectId/architecture/:sheetId/generate',async (request,reply)=>{
    const input=writeInput(requestSchema.extend({source:z.string().length(64),viewport:z.string().min(1).max(256),
      version:z.number().int().nonnegative(),recognize:z.boolean().optional()}).strict(),request);
    const load=()=>loadArchitecture(request,false,input.recognize?input:undefined);
    if(request.headers.accept!=='application/x-ndjson')return generate(await load(),input);
    const stream=new PassThrough();
    const send=(value:unknown)=>{if(!stream.destroyed)stream.write(JSON.stringify(value)+'\n')};
    let phase='Reading DWG geometry';
    const started=Date.now();
    const pulse=()=>send({phase,seconds:Math.floor((Date.now()-started)/1000)});
    const timer=setInterval(pulse,8000);
    pulse();
    void load().then(context=>{
      phase='Checking 2 mm alignment, designing layouts and coordinating routes';
      pulse();
      return generate(context,input,stages=>{
        phase=stages.length===trades.length?'Preparing drawings and engineering schedule':stages.length+' of '+trades.length+' stages saved';
        send({stages,phase});
      });
    }).then(result=>send({result})).catch(error=>{
      const status=error instanceof RequestError?error.statusCode:500;
      request.log.warn({status,phase,viewport:input.viewport,reason:error instanceof RequestError?error.message:'Internal error',
        ...(error instanceof RequestError?{}:{err:error as unknown})},'Generation stopped');
      send({status,error:error instanceof RequestError?error.message:'Generation interrupted. Saved stages will be reused.'});
    }).finally(()=>{clearInterval(timer);stream.end()});
    return reply.header('Cache-Control','no-store').type('application/x-ndjson').send(stream);
  });
  app.post('/api/projects/:projectId/architecture/:sheetId/recognition',async request=>{
    const input=writeInput(requestSchema.extend({source:z.string().length(64),viewport:z.string().min(1).max(256),
      version:z.number().int().nonnegative()}).strict(),request);
    const context=await loadArchitecture(request,true,input);
    const {view,prepared}=await prepareView(context,input);
    return {fireReferences:view.geometry!.fireReferences,report:context.reports.get(input.viewport),marks:view.geometry!.marks,maxError:prepared.maxError};
  });
  async function prepareView(context:Awaited<ReturnType<typeof loadArchitecture>>,input:{source:string;viewport:string;version:number},designing=false){
    const {actor,sheet,hits,geometry,additional,scope,source,canEdit,projectId,sheetId}=context;
    if(source!==input.source)throw new RequestError(409,'DWG changed. Reload the source floor.');
    const grids=await db.transaction(tx=>roomGrids(tx,projectId,sheetId));
    const titles=[geometry,...additional.map(v=>v.geometry)].map(g=>g?.title??'');
    const primary={...assess(sheet,hits),geometry,grids:viewGrids(grids,titles,0)};
    const views=[primary,...additional.map((v,i)=>({...v,grids:viewGrids(grids,titles,i+1)}))].filter(v=>v.geometry?.viewport===input.viewport);
    if(views.length!==1)throw new RequestError(409,'Choose a unique floor view.');
    const view=views[0]!;
    let level=assemble([view]).levels[0]!;
    const rows=await db.select().from(clarifications).where(scope).orderBy(asc(clarifications.version));
    const current=register(rows,canEdit,source,actor.id);
    const revision=view===primary?current.version:0;
    if(revision!==input.version)throw new RequestError(409,'Answers changed. Reload to continue.');
    const issues=draftBlockers(level);
    if(issues.length)throw new RequestError(422,issues.join(' '));
    const studies=designing?(await savedStudies(projectId,sheetId,source)).filter(s=>s.viewport===input.viewport):[];
    const prepare=()=>prepareDraft(level,view===primary?current.answers:{},revision,studies);
    if(context.classify&&prepare()){
      await context.classify();
      level=assemble([view]).levels[0]!;
    }
    const proposal=designing?designFloor(level,view.geometry!,studies):undefined;
    if(proposal)level=assemble([{...view,geometry:{...view.geometry!,marks:proposal.marks}}]).levels[0]!;
    const prepared=prepare();
    if(!prepared || !(prepared.maxError<=gridToleranceMm))
      throw new RequestError(422,'Final geometry exceeds the 2 mm tolerance. Check the floor scale and grid.');
    return {view,prepared,level,revision,grids,primary,proposal,studies};
  }
  async function generate(context:Awaited<ReturnType<typeof loadArchitecture>>,input:{source:string;viewport:string;version:number},progress?:(stages:boolean[])=>void){
    const {scope,source,projectId,sheetId}=context;
    const {view,prepared,level,revision,grids,primary,proposal,studies}=await prepareView(context,input,true);
    const {stage,...header}=prepared;
    const fingerprint=packageFingerprint(source,{view,revision,studies,proposal,prepared});
    const key={sheetId,viewport:input.viewport};
    const where=and(eq(draftRuns.sheetId,sheetId),eq(draftRuns.viewport,input.viewport));
    const report=context.reports.get(input.viewport);
    const reviewCount=report?.rows.reduce((total,row)=>total+row.version,0);
    async function checkReviews(reader:Pick<typeof db,'select'>){
      if(!report)return;
      const t=symbolReviews;
      const [result]=await reader.select({n:sql<number>`count(*)::int`}).from(t)
        .where(and(eq(t.sheetId,sheetId),eq(t.viewport,input.viewport),eq(t.source,report.pin),
          inArray(t.handle,report.rows.map(r=>r.handle))));
      if(result?.n!==reviewCount)throw new RequestError(409,'Symbol decisions changed. Refresh this view.');
    }
    let drawings:DraftStage[]=[];
    for(let i=0;i<trades.length;i++){
      drawings=await db.transaction(async tx=>{
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(key)},0))`);
        await checkReviews(tx);
        const [last]=await tx.select({version:clarifications.version}).from(clarifications).where(scope).orderBy(desc(clarifications.version)).limit(1);
        if((view===primary && (last?.version??0)!==revision) ||
           !isDeepStrictEqual(grids,await roomGrids(tx,projectId,sheetId)))
          throw new RequestError(409,'Alignment or answers changed. Reload to resume.');
        const [run]=await tx.select().from(draftRuns).where(where);
        const stages=run?.fingerprint===fingerprint?run.stages:[];
        if(stages.length>i)return stages;
        if(stages.length!==i)throw new RequestError(409,'Source changed. Resume generation.');
        const marks=proposal!.marks.filter(m=>m.trade===trades[i]);
        const ids=new Set<string>();
        for(const mark of marks)ids.add(mark.handle);
        // Ambiguous handles cannot safely act as routing keys. Hold only this trade.
        stages.push(ids.size===marks.length?compactStage(stage(i)):null);
        await tx.insert(draftRuns).values({...key,fingerprint,stages}).onConflictDoUpdate({
          target:[draftRuns.sheetId,draftRuns.viewport],set:{fingerprint,stages}});
        return stages;
      });
      progress?.(drawings.map(Boolean));
      if(drawings.length===trades.length)break;
    }
    const [latest]=await db.select({version:clarifications.version}).from(clarifications).where(scope)
      .orderBy(desc(clarifications.version)).limit(1);
    if(view===primary && (latest?.version??0)!==revision)
      throw new RequestError(409,'Routing decisions changed. Reload this view.');
    if(!isDeepStrictEqual(studies,(await savedStudies(projectId,sheetId,source)).filter(s=>s.viewport===input.viewport)))
      throw new RequestError(409,'Engineering inputs changed. Resume generation.');
    await checkReviews(db);
    return {...header,recognition:report,recognizedMarks:proposal!.marks,design:proposal!.design,drawings,studies,schedule:sizingSchedule(level,drawings,studies)};
  }
  function packageFingerprint(source:string,{view,revision,studies,proposal,prepared}:Pick<Awaited<ReturnType<typeof prepareView>>,'view'|'revision'|'studies'|'proposal'|'prepared'>){
    return hashText(JSON.stringify([prepared.activeQuestions.some(q=>q.staleSource)?'four-trades-v36':'four-trades-v35',source,view,revision,studies,proposal,prepared.coordination,prepared.controls]));
  }
  // Load the saved sheets of one view, only while they still match the current source, answers and engineering inputs.
  async function currentSet(request:FastifyRequest,projectId:string,spec:{sheetId:string;viewport:string;version:number;source:string}){
    const {sheetId,viewport}=spec;
    const context=await loadArchitecture(request,false,undefined,{projectId,sheetId});
    const result=await prepareView(context,spec,true);
    const {prepared,proposal,studies,level}=result;
    if(prepared.checked<minimumAcceptancePoints||!checkpointPasses(prepared.maxError))
      throw new RequestError(422,'Recheck drawing controls within 2 mm.');
    const where=and(eq(draftRuns.sheetId,sheetId),eq(draftRuns.viewport,viewport));
    const [run]=await db.select().from(draftRuns).where(where);
    if(!run||run.fingerprint!==packageFingerprint(context.source,result)||run.stages.length!==trades.length)
      throw new RequestError(409,'Drawing inputs changed. Generate the building again.');
    const set={...prepared,drawings:run.stages,design:proposal?.design,recognizedMarks:proposal?.marks,
      recognition:context.reports.get(viewport),studies,schedule:sizingSchedule(level,run.stages,studies)};
    return {set,level,where,fingerprint:run.fingerprint,context,result};
  }
  app.post('/api/projects/:projectId/generated-reviews',async request=>{
    const {projectId}=readInput(projectParams,request.params);
    const actor=await requireProject(request,projectId);
    const input=writeInput(requestSchema.extend({sheetId:uuid,viewport:z.string().min(1).max(256),
      version:z.number().int().nonnegative(),source:z.string().length(64),noPlumbing:z.string().trim().min(1).max(500).optional(),
      reply:z.string().trim().min(1).max(2000).optional()}).strict(),request);
    const {set,level,fingerprint,context,result}=await currentSet(request,projectId,input);
    const primary=result.view===result.primary;
    const rows=primary?await db.select().from(clarifications).where(context.scope).orderBy(asc(clarifications.version)):[];
    if((rows.at(-1)?.version??0)!==result.revision)throw new RequestError(409,'Answers changed. Generate the building again.');
    const queue=clarificationQueue(set.activeQuestions,register(rows,context.canEdit,context.source,actor.id));
    // A secondary view keeps no answers of its own, so its questions cannot be cleared from here.
    if(!primary&&set.activeQuestions.length)throw new RequestError(409,'This view shares its DWG layout with another floor, so its routing questions cannot be answered. Upload this floor as its own layout, then generate again.');
    const blocker=submissionBlocker(set,queue,input.noPlumbing);
    if(blocker)throw new RequestError(409,blocker);
    return submitGenerated(db,{id:input.requestId,projectId,sheetId:input.sheetId,viewport:input.viewport,fingerprint,
      title:level.title,snapshot:{...generatedSnapshot(set,fingerprint,input.noPlumbing),...(input.reply?{reply:input.reply}:{})},submittedBy:actor.id});
  });
  app.post('/api/projects/:projectId/drawing-package',async(request,reply)=>{
    const {projectId}=readInput(projectParams,request.params);
    await requireProject(request,projectId);
    const input=writeInput(requestSchema.extend({pdfOnly:z.boolean(),partial:z.boolean(),views:z.array(z.object({
      sheetId:uuid,viewport:z.string().min(1).max(256),version:z.number().int().nonnegative(),source:z.string().length(64)
    })).min(1).max(100)}),request);
    const sheets=[],items:Item[]=[],holds=new Set<string>(),seen=new Set<string>(),pins=[];
    if(input.partial)holds.add('Partial building. Check excluded or missing views.');
    const levels:VerticalInput[]=[],pages:string[]=[],entries:ReturnType<typeof sheetIndex>=[];
    for(const spec of input.views){
      const {sheetId,viewport}=spec;
      const {set,level,where,fingerprint}=await currentSet(request,projectId,spec);
      pins.push({where,fingerprint});
      if(set.vertical.floor)levels.push({...set.vertical,id:set.vertical.floor,name:level.title,sheet:sheetId,viewport});
      if(!input.pdfOnly){pages.push(preliminaryPages(set));entries.push(...sheetIndex(set))}
      const audit=engineeringReview(set);
      for(const group of audit.groups)for(const line of group.details)holds.add(set.source+' / '+group.name+' / '+line);
      for(const item of planItems(set,level.title))items.push(item);
      for(const sheet of packageSheets(set,fingerprint)){
        if(seen.has(sheet.id))throw new RequestError(409,'Duplicate sheet. Review floor assignments.');
        seen.add(sheet.id);
        sheets.push(sheet);
      }
    }
    if(!sheets.length)throw new RequestError(422,'Generate at least one drawing.');
    const coordination=await db.transaction(async tx=>{
      const [record]=await tx.select().from(projectCoordinationRevisions).where(eq(projectCoordinationRevisions.projectId,projectId))
        .orderBy(desc(projectCoordinationRevisions.version)).limit(1);
      return verticalContext(coordinatedBuilding(await snapshot(tx,projectId),record??null));
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    const vertical=coordinateVertical(levels,coordination,input.partial||levels.length!==input.views.length);
    const names=levels.map(l=>({id:l.id,name:l.name}));
    const lines=[...clearanceLines(vertical.review),...vertical.checks,...vertical.spans.map(r=>spanLine(r,names)+' · '+r.checks.join(' · '))];
    for(const line of lines)holds.add(line);
    for(const row of coordination.materials)items.push(row);
    const report=summarize(items);
    const html=input.pdfOnly?'':preliminaryDocument('WPR preliminary review',sheetDirectory(entries)+buildingIndex(lines)+
      coordinationAppendix(vertical,names)+takeoffPages(report,input.partial||vertical.blocked)+pages.join(''));
    const file=await renderPackage({pdfOnly:input.pdfOnly,sheets,holds:[...holds],tolerance:gridToleranceMm,
      csv:{'Coordinated.html':html,'Takeoff-totals.csv':takeoffCsv(report.totals),'Takeoff-detail.csv':takeoffCsv(report.details)}});
    for(const pin of pins){
      const [current]=await db.select({fingerprint:draftRuns.fingerprint}).from(draftRuns).where(pin.where);
      if(current?.fingerprint!==pin.fingerprint)throw new RequestError(409,'Drawings changed during export. Regenerate.');
    }
    return reply.header('Cache-Control','private, no-store').header('X-DWG-Count',String(file.count))
      .header('X-Sheet-Count',String(sheets.length)).type(input.pdfOnly?'application/pdf':'application/zip').send(file.bytes);
  });
  app.get('/api/projects/:projectId/measurements/:floorId',async(request,reply)=>{
    const {projectId,floorId}=readInput(projectParams.extend({floorId:uuid}),request.params);
    await requireProject(request,projectId);
    reply.header('Cache-Control','private, no-store');
    const [floor]=await db.select().from(floors).where(and(eq(floors.id,floorId),eq(floors.projectId,projectId)));
    const {peer,pin}=readInput(z.object({peer:uuid.optional(),pin:z.string().length(64).optional()}),request.query);
    const scope=await measurementSheets(db,projectId,floorId);
    if(!scope||peer&&scope.pin!==pin)throw new RequestError(409,'Sheet selection changed. Reopen measurements.');
    const target=peer?scope.peers.find(r=>r.sheet.id===peer):scope.primary;
    if(!target||!floor||target.sheet.purpose!=='floor_plan')throw new RequestError(409,'Relink a reviewed floor plan.');
    const {sheet,file}=target;
    const [cal]=await db.select().from(floorCalibrations).where(and(eq(floorCalibrations.floorId,floorId),
      eq(floorCalibrations.mappingVersion,floor.mappingVersion))).orderBy(desc(floorCalibrations.id)).limit(1);
    if(!cal||!cal.verification.passed||!(cal.verification.errorMm<=gridToleranceMm)||cal.transform.status!=='confirmed'||
      cal.transform.sourcePageId!==scope.primary.sheet.id||cal.transform.sourceVersion!==floor.sourceVersion||!(cal.transform.scale>0))
      throw new RequestError(422,'Confirm the current calibration within 2 mm.');
    const title=(row:NonNullable<typeof target>)=>row.sheet.sheetNumber||row.file.name+' p.'+row.sheet.page;
    const result:PlanRead={previewHash:file.sha256,sheetNumber:sheet.sheetNumber?.trim().toLowerCase(),pin:scope.pin,sheetTitle:title(target),
      peers:peer?[]:scope.peers.map(r=>({id:r.sheet.id,title:title(r)})),source:(file.dwgSha256?'DWG ':'PDF ')+(file.dwgSha256??file.sha256)+' page '+sheet.page,
      revision:floor.mappingVersion,calibration:cal.id,notes:[],dimensions:[]};
    const area=peer?null:floorBoundary(floor).area;
    const siblings=await db.select().from(floors).where(and(eq(floors.projectId,projectId),eq(floors.sourcePageId,sheet.id)));
    if(file.dwgSha256){
      const cad=file.cadSheets?.[sheet.page-1];
      if(!cad||(!peer&&siblings.length!==1)||area)throw new RequestError(422,'Use a dedicated DWG floor view for automatic measurements.');
      const sha=file.dwgSha256;
      const bytes=await requireStorage().read(`plans/projects/${projectId}/cad/${sha}.dwg`);
      if(!bytes||digest(bytes)!==sha)throw new RequestError(409,'DWG source changed.');
      const frame=cad.modelFrame?{modelFrame:cad.modelFrame,scale:cad.scale}:undefined;
      const key=JSON.stringify([projectId,sha,frame]);
      const views=(await decode(key,()=>scanArchitecture(bytes,sha,frame))).drawings?.filter(v=>v.layout===cad.layout);
      const building=views?.length===1?views[0]?.building:undefined;
      if(!building)throw new RequestError(422,'Review the DWG viewport before measuring.');
      result.notes=building.notes.map(n=>({text:n.text,ref:n.handle}));
      const seen=new Set<string>();
      for(const c of building.checks){
        if(!c.measuredMm||seen.has(c.handle))continue;
        seen.add(c.handle);
        const printed=millimetres(c.display??c.label);
        const error=printed===null?c.delta:Math.abs(printed-c.measuredMm);
        result.dimensions.push({ref:c.handle,mm:c.measuredMm,error:error===null?null:Math.max(error,c.captionDelta??0)});
      }
    }else{
      if(area&&!validFixtureArea(area))throw new RequestError(422,'Review floor limits.');
      for(const other of siblings)if(other.id!==floorId){
        const b=floorBoundary(other).area;
        if(!area||!b||!validFixtureArea(b)||area.left<b.right&&area.right>b.left&&area.top<b.bottom&&area.bottom>b.top)
          throw new RequestError(422,'Separate floor regions before measuring.');
      }
      const bytes=await requireStorage().read(file.storageKey);
      if(!bytes||digest(bytes)!==file.sha256)throw new RequestError(409,'PDF source changed.');
      const page=await measurementPage(bytes,sheet.page);
      const inside=(x:number,y:number)=>!area||x>=area.left*page.width&&x<=area.right*page.width&&y>=area.top*page.height&&y<=area.bottom*page.height;
      result.notes=page.notes.filter(n=>inside(n.left,n.top)&&inside(n.right,n.bottom)&&n.text.length<=200)
        .map(n=>({text:n.text,ref:n.left.toFixed(2)+','+n.top.toFixed(2),x:(n.left+n.right)/2,y:(n.top+n.bottom)/2}));
      // Sparse title blocks can coexist with scanned drawing content.
      if(result.notes.length<40||!result.notes.some(n=>/\b(?:FFE|PAD(?:DING)?|Z\s*#?\d+)\b/i.test(n.text))){
        try{
          const raster=await scanRaster(bytes,sheet.page,page.width,page.height,inside);
          const native=result.notes.slice();
          const unique=raster.filter(n=>!native.some(v=>v.text.toLowerCase().replace(/\s/g,'')===n.text.toLowerCase().replace(/\s/g,'')&&
            Math.hypot(v.x!-n.x!,v.y!-n.y!)<10));
          result.notes.push(...unique);
          result.ocr=unique.length+' OCR readings · Review against the original and an independent source.'+(raster.length>=500?' Reading limit reached. Check remaining annotations manually.':'');
        }catch{
          result.ocr='OCR unavailable or busy. Reopen measurements to retry or enter verified values manually.';
        }
      }
      if(!peer)result.dimensions=pdfDimensions(result.notes,page.lines.filter(([x,y,u,v])=>inside(x,y)&&inside(u,v)),cal.transform.scale);
    }
    return result;
  });

  async function pdfFloors(projectId:string){
    return db.select({floor:floors,sheet:planSheets,file:planFiles,version:planSets.indexVersion}).from(floors)
      .innerJoin(planSheets,eq(planSheets.id,floors.sourcePageId))
      .innerJoin(planSets,eq(planSets.id,planSheets.planSetId))
      .innerJoin(planFiles,eq(planFiles.id,planSets.fileId))
      .where(and(eq(floors.projectId,projectId),eq(planSets.projectId,projectId),eq(planFiles.projectId,projectId),
        eq(planSheets.excludedFromDrafting,false),eq(planSheets.purpose,'floor_plan'),sql`${planFiles.dwgSha256} is null`))
      .orderBy(asc(floors.name));
  }
  app.get('/api/projects/:projectId/pdf-symbols',async request=>{
    const {projectId}=readInput(projectParams,request.params);
    await requireProject(request,projectId);
    return (await pdfFloors(projectId)).map(({floor,sheet})=>({id:floor.id,name:floor.name,sheet:sheet.sheetNumber,page:sheet.page}));
  });
  async function scanPdf(request:FastifyRequest,allow:boolean,writing=false){
    const {projectId,floorId}=readInput(projectParams.extend({floorId:uuid}),request.params);
    const actor=await requireProject(request,projectId);
    const canEdit=actor.role==='admin'||actor.canReviewDrawings;
    if((allow||writing)&&!canEdit)throw new RequestError(403,'Ask a drawing reviewer to classify symbols.');
    const mapped=await pdfFloors(projectId);
    const target=mapped.find(r=>r.floor.id===floorId);
    if(!target)throw new RequestError(409,'Refresh the linked floor plans.');
    const {floor,sheet,file}=target,sheetId=sheet.id;
    if(floor.sourceChecksum!==file.sha256||floor.sourceVersion!==target.version)
      throw new RequestError(409,'The PDF source changed. Relink this floor before scanning.');
    const [cal]=await db.select().from(floorCalibrations).where(and(eq(floorCalibrations.floorId,floorId),
      eq(floorCalibrations.mappingVersion,floor.mappingVersion),eq(floorCalibrations.sourcePageId,sheetId)))
      .orderBy(desc(floorCalibrations.id)).limit(1);
    if(!cal||cal.transform.status!=='confirmed'||cal.transform.sourcePageId!==sheetId||
      cal.transform.sourceVersion!==floor.sourceVersion||!cal.verification.passed||
      !(cal.verification.errorMm<=gridToleranceMm)||!(cal.transform.scale>0&&Number.isFinite(cal.transform.scale)))
      throw new RequestError(422,'Confirm the floor calibration within 2 mm before recognition.');
    const boundary=floorBoundary(floor);
    const area=boundary.area;
    for(const other of mapped.filter(r=>r.sheet.id===sheetId&&r.floor.id!==floorId)){
      const b=floorBoundary(other.floor).area;
      if(!area||!b||!validFixtureArea(b)||area.left<b.right&&area.right>b.left&&area.top<b.bottom&&area.bottom>b.top)
        throw new RequestError(422,'Mark separate, non-overlapping areas for each floor on this shared sheet.');
    }
    if(area&&!validFixtureArea(area))throw new RequestError(422,'Review the floor boundary.');
    const bytes=await requireStorage().read(file.storageKey);
    if(!bytes||digest(bytes)!==file.sha256)throw new RequestError(409,'PDF changed. Reload the floor.');
    const width=3072,ratio=width/Math.max(sheet.widthPoints,sheet.heightPoints);
    const [page]=await renderAiPages({bytes,pages:[sheet.page],width,vectors:true});
    if(!page?.image||page.number!==sheet.page)throw new RequestError(422,'Unable to render this page.');
    const left=(area?.left??0)*sheet.widthPoints,right=(area?.right??1)*sheet.widthPoints;
    const top=(area?.top??0)*sheet.heightPoints,bottom=(area?.bottom??1)*sheet.heightPoints;
    const inside=(x:number,y:number)=>x>=left&&x<=right&&y>=top&&y<=bottom;
    const lines=(page.lines??[]).filter(([x,y,u,v])=>inside(x,y)&&inside(u,v));
    const viewport='pdf-'+floorId;
    const g:Scan & {viewport:string}={layout:'PDF '+sheet.page,viewport,mmPerPoint:cal.transform.scale,
      marks:[],skipped:0,walls:[],unclassified:{symbols:[],types:[],overflow:0}};
    lineSymbols(g,lines.map(l=>['PDF vector',...l]));
    await rasterSymbols(g,page.image,ratio,[left,top,right,bottom].map(n=>n*ratio));
    // Include calibration residual in the same physical error budget.
    for(const s of g.unclassified.symbols)if(s.error!=null)s.error+=cal.verification.errorMm;
    const sha=hashText(JSON.stringify([file.sha256,sheet.page,floor.mappingVersion,cal.id,boundary]));
    const report=await recognize(db,g,{actorId:actor.id,projectId,sheetId,sha,allow,advisor});
    return {actor,sheetId,canEdit,viewport,report,g,width:Math.ceil(sheet.widthPoints*ratio)/ratio,height:Math.ceil(sheet.heightPoints*ratio)/ratio,preview:writing?undefined:page.image.toString('base64'),
      world:report?.rows.map(r=>sheetToWorldRaw(r.point,cal.transform))};
  }
  app.post('/api/projects/:projectId/pdf-symbols/:floorId/scan',async request=>{
    const input=writeInput(requestSchema.extend({recognize:z.boolean()}).strict(),request);
    const {canEdit,viewport,report,g,preview,width,height,world}=await scanPdf(request,input.recognize);
    return {canEdit,viewport,report,g,preview,width,height,world};
  });
  async function reviewSymbol(request:FastifyRequest,pdf:boolean){
    const input=writeInput(requestSchema.extend({pin:z.string().length(64),viewport:z.string().min(1).max(256),
      handle:z.string().min(1).max(128),code:z.string().max(16),version:z.number().int().nonnegative()}).strict(),request);
    const target=pdf?await scanPdf(request,false,true):await loadArchitecture(request,true);
    const {actor,sheetId}=target;
    const report='reports' in target?target.reports.get(input.viewport):target.report;
    const unique='reports' in target?
      [target.geometry,...target.additional.map(v=>v.geometry)].filter(v=>v?.viewport===input.viewport).length===1:
      target.viewport===input.viewport;
    const row=report?.rows.find(r=>r.handle===input.handle);
    if(!unique||!report||report.pin!==input.pin||!row||row.status==='Invalid anchor')
      throw new RequestError(409,'Source anchor changed. Refresh the floor.');
    if(input.code!=='IGNORE'&&!Object.hasOwn(symbolCatalog,input.code))throw new RequestError(422,'Choose a supported symbol.');
    const {handle,viewport,code,pin}=input;
    return db.transaction(async tx=>{
      const t=symbolReviews;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify({sheetId,viewport})},0))`);
      const [prior]=await tx.select().from(t).where(and(eq(t.sheetId,sheetId),eq(t.viewport,viewport),eq(t.source,pin),eq(t.handle,handle)))
        .orderBy(desc(t.version)).limit(1);
      if(prior?.code===code)return {version:prior.version};
      if((prior?.version??0)!==input.version)throw new RequestError(409,'Another reviewer changed this symbol. Refresh the floor.');
      await tx.insert(t).values({sheetId,source:pin,viewport,handle,code,version:input.version+1,actorId:actor.id});
      return {version:input.version+1};
    });
  }
  app.post('/api/projects/:projectId/architecture/:sheetId/symbol-review',request=>reviewSymbol(request,false));
  app.post('/api/projects/:projectId/pdf-symbols/:floorId/symbol-review',request=>reviewSymbol(request,true));
  app.post('/api/projects/:projectId/architecture/:sheetId/engineering',async request=>{
    const input=writeInput(requestSchema.extend({
      source:z.string().length(64),version:z.number().int().min(0).max(2147483646),
      viewport:z.string().min(1).max(128),handle:z.string().min(1).max(128),
      basis:z.object({reuse:z.boolean().optional(),reference:z.string().trim().min(1).max(500),
        values:z.record(z.string(),z.number().finite())}).strict()
    }).strict(),request);
    const {actor,canEdit,projectId,sheetId,source,hits,geometry,additional}=await loadArchitecture(request);
    if(!canEdit)throw new RequestError(403,'Drawing review permission is required.');
    if(source!==input.source)throw new RequestError(409,'The architectural source changed. Rescan before saving.');
    const entries=Object.entries(input.basis.values);
    if(!entries.length||entries.some(([k,n])=>!acceptable(k as Field,n)))throw new RequestError(422,'Check input values and units.');
    const {viewport,handle,basis}=input;
    const tags=geometry?.viewport===viewport?hits:
      additional.find(v=>v.geometry.viewport===viewport)?.areas.flatMap(a=>a.evidence);
    if(!tags?.some(t=>t.handle===handle))throw new RequestError(422,'Unknown CAD room reference.');
    const table=roomEngineering;
    return db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify([sheetId,source,viewport,handle])},0))`);
      const scope=and(eq(table.projectId,projectId),eq(table.sheetId,sheetId),eq(table.source,source),
        eq(table.viewport,viewport),eq(table.handle,handle));
      const [last]=await tx.select().from(table).where(scope).orderBy(desc(table.version)).limit(1);
      const version=(last?.version??0)+1;
      if(last&&last.actorId===actor.id&&last.requestId===input.requestId&&isDeepStrictEqual(last.basis,basis))
        return {version:last.version,basis,viewport,handle};
      if(version!==input.version+1)throw new RequestError(409,'This room was updated. Reload before saving.');
      await tx.insert(table).values({projectId,sheetId,source,viewport,handle,basis,version,actorId:actor.id,requestId:input.requestId});
      return {version,basis,viewport,handle};
    });
  });
  app.post('/api/projects/:projectId/architecture/:sheetId/clarifications',async request=>{
    const mm=z.number().finite().min(-100000000).max(100000000);
    const input=writeInput(requestSchema.extend({source:z.string().length(64),version:z.number().int().nonnegative(),
      question:z.string().min(1).max(256),includeDraft:z.boolean().optional(),
      review:z.union([
        z.object({action:z.literal('submit'),wall:z.string().min(1).max(128),xMm:mm,yMm:mm,zMm:mm,reference:z.string().trim().min(1).max(500)}).strict(),
        z.object({action:z.enum(['approve','reject']),engineer:z.string().trim().min(1).max(160),reason:z.string().trim().min(1).max(500)}).strict(),
      ]).optional(),
      decision:z.object({evidence:z.object({kind:z.enum(["boundary","ownership","elevation"]),handle:z.string().min(1).max(128),edge:z.number().int().nonnegative(),room:z.string().max(128),reading:mm,check:mm}).strict().optional(),xMm:mm,yMm:mm,zMm:mm,reference:z.string().trim().min(1).max(500)}).strict().nullable()}),request);
    const context=await loadArchitecture(request,true);
    const {actor,canEdit,geometry,scope,source,projectId,sheetId}=context;
    if(!geometry||source!==input.source)throw new RequestError(409,'Source changed. Rescan the DWG.');
    if(input.review&&input.decision)throw new RequestError(422,'Use one decision action at a time.');
    const updated=await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${sheetId+':clarification'},0))`);
      const rows=await tx.select().from(clarifications).where(scope).orderBy(asc(clarifications.version));
      const current=register(rows,canEdit,source,actor.id);
      const prior=rows.find(r=>r.actorId===actor.id&&r.requestId===input.requestId);
      if(prior||input.version!==current.version){
        if(prior&&prior.question===input.question&&prior.version===input.version+1){
          const d=prior.decision,r=input.review;
          const same=r?(r.action==='submit'
            ? d?.opening?.state==='pending'&&d.opening.wall===r.wall&&d.xMm===r.xMm&&d.yMm===r.yMm&&d.zMm===r.zMm&&d.reference===r.reference
            : d?.opening?.state===(r.action==='approve'?'approved':'rejected')&&d.opening.engineer===r.engineer&&d.opening.reason===r.reason)
            : isDeepStrictEqual(d?.evidence,input.decision?.evidence)&&!d?.opening&&d?.xMm===input.decision?.xMm&&d?.yMm===input.decision?.yMm&&d?.zMm===input.decision?.zMm&&d?.reference===input.decision?.reference;
          if(same)return current;
        }
        throw new RequestError(409,'Another reviewer saved changes. Rescan before editing.');
      }
      const existing=current.answers[input.question];
      let model=geometry;
      if(input.includeDraft&&geometry.viewport){
        const grids=await roomGrids(tx,projectId,sheetId);
        const titles=[geometry,...context.additional.map(v=>v.geometry)].map(g=>g.title??'');
        const level=assemble([{...assess(context.sheet,context.hits),geometry,grids:viewGrids(grids,titles,0)}]).levels[0]!;
        const studies=await savedStudies(projectId,sheetId,source,tx);
        model={...geometry,marks:designFloor(level,geometry,studies).marks};
      }
      const isEvidence=input.question.startsWith('evidence/');
 if(isEvidence!==!!input.decision?.evidence&&input.decision||isEvidence&&input.review)throw new RequestError(422,'Invalid clarification.');
 if(input.decision?.evidence){
 const e=input.decision.evidence;
 if(input.question!==evidenceKey(e)||input.decision.xMm||input.decision.yMm||input.decision.zMm)throw new RequestError(422,'Invalid evidence target.');
 const grids=await roomGrids(tx,projectId,sheetId);
 const titles=[geometry,...context.additional.map(v=>v.geometry)].map(g=>g.title??'');
 const floor=assemble([{...assess(context.sheet,context.hits),geometry,grids:viewGrids(grids,titles,0)}]).levels[0]!;
 const issue=evidenceProblem(e,floor);
 if(issue)throw new RequestError(422,issue);
 }
 const prompt=isEvidence?undefined:questions(model,current.answers).find(q=>q.key===input.question);
      const reopening=!input.review&&!input.decision&&existing;
      if(!prompt&&!reopening&&!isEvidence)throw new RequestError(409,'This route no longer needs an answer. Reopen an existing decision before changing it.');
      const error=!isEvidence&&input.decision&&validateDecision(prompt!,input.decision,model);
      if(error)throw new RequestError(422,error);
      if(existing?.opening&&input.decision)throw new RequestError(409,'Reopen the crossing before changing it.');
      const decision=input.review?openingDecision(prompt!,model,existing,actor.id,input.review):input.decision;
      if(typeof decision==='string')throw new RequestError(422,decision);
      if(isDeepStrictEqual(existing??null,decision))return current;
      const [saved]=await tx.insert(clarifications).values({projectId,sheetId,source,question:input.question,
        decision,version:current.version+1,actorId:actor.id,requestId:input.requestId}).returning();
      return register([...rows,saved!],canEdit,source,actor.id);
    });
    // Resume only an already started primary viewport after committing the
    // answer. A generation failure cannot roll back or duplicate the decision.
    const viewport=geometry.viewport;
    if(!input.question.startsWith("evidence/")&&viewport&&updated.version>input.version){
      try{
        const [started]=await db.select({id:draftRuns.sheetId}).from(draftRuns)
          .where(and(eq(draftRuns.sheetId,sheetId),eq(draftRuns.viewport,viewport)));
        if(started){
          const resumed=await generate(context,{source,viewport,version:updated.version});
          if(input.includeDraft)return {...updated,resumed};
        }
      }catch{
        request.log.warn({sheetId,version:updated.version},'Draft remains resumable after answer save');
        return {...updated,resumePending:true};
      }
    }
    return updated;
  });

  function setFile(projectId: string, setId: string) {
    return db.select({ plan: planSets, file: planFiles }).from(planSets)
      .innerJoin(planFiles, eq(planSets.fileId, planFiles.id))
      .where(and(eq(planSets.id, setId), eq(planSets.projectId, projectId)));
  }

  app.post('/api/projects/:projectId/plumbing-study/detect',async request=>{
    const {projectId}=readInput(projectParams,request.params);
    await requireProject(request,projectId);
    const {version,source}=writeInput(requestSchema.extend({version:z.number().int().positive(),source:z.string().length(64)}),request);
    const [prior]=await db.select().from(plumbingStudies).where(eq(plumbingStudies.projectId,projectId));
    if(!prior||prior.study.source!==source||prior.study.version!==version)throw new RequestError(409,'Refresh the project proposal.');
    const study=proposePlumbing(prior.study.controls);
    const mapped=await db.select({name:floors.name,page:planSheets.page,file:planFiles,cal:floorCalibrations})
      .from(floors).innerJoin(planSheets,eq(floors.sourcePageId,planSheets.id))
      .innerJoin(planSets,eq(planSheets.planSetId,planSets.id))
      .innerJoin(planFiles,eq(planSets.fileId,planFiles.id))
      .innerJoin(floorCalibrations,and(eq(floorCalibrations.floorId,floors.id),eq(floorCalibrations.mappingVersion,floors.mappingVersion)))
      .where(and(eq(floors.projectId,projectId),eq(planSets.projectId,projectId))).orderBy(desc(floorCalibrations.id));
    const levels=[...study.floors.keys()].map(level=>{
      const row=mapped.find(r=>r.name.trim().replace(/\s+/g,'_')===level);
      if(!row?.file.dwgSha256||row.cal.transform.status!=='confirmed')throw new RequestError(422,'Confirm each DWG floor calibration first.');
      return {level,row};
    });
    const sha=levels[0]?.row.file.dwgSha256;
    if(!sha||levels.some(l=>l.row.file.dwgSha256!==sha))throw new RequestError(422,'This scan requires one shared DWG.');
    const bytes=await requireStorage().read(`plans/projects/${projectId}/cad/${sha}.dwg`);
    if(!bytes||digest(bytes)!==sha)throw new RequestError(409,'DWG checksum mismatch.');
    const {hits,dimensions}=await scanFixtures(bytes,sha,levels[0]?.row.file.cadSheets?.[0]);
    const found=levels.flatMap(({level,row})=>hits.filter(h=>h.layout===row.file.cadSheets?.[row.page-1]?.layout)
      .map(h=>({...h,level,point:sheetToWorldRaw(h.point,row.cal.transform),check:h.check?sheetToWorldRaw(h.check,row.cal.transform):null})));
    const next=prior.study.detection?verifyStudy(prior.study,found,sha):locateFixtures(prior.study,found,sha);
    if(!next.detection?.placed)throw new RequestError(422,'No supported fixture symbols matched the calibrated proposal.');
    if(next.detection.checks){
      const sheets=levels.map(({row})=>row.file.cadSheets?.[row.page-1]);
      next.detection.dimensions=dimensions.filter(d=>sheets.some(s=>s?.layout===d.layout)).map(d=>{
        const original=sheets.find(s=>s?.layout===d.layout)?.dimensions.find(x=>x.id===d.handle);
        return {...d,explained:d.explained&&original?.label===d.label&&original.lengthMm===d.native};
      });
    }
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects).where(eq(projects.id,projectId)).for('update');
      const [current]=await tx.select().from(plumbingStudies).where(eq(plumbingStudies.projectId,projectId));
      if(!project||current?.study.version!==version||hashText((await snapshot(tx,projectId)).snapshotKey)!==source)
        throw new RequestError(409,'The proposal changed. Reopen it before detecting.');
      await tx.update(plumbingStudies).set({study:next}).where(eq(plumbingStudies.projectId,projectId));
      return next;
    });
  });

  app.get(route, async (request) => {
    const { projectId } = readInput(projectParams, request.params);
    await requireProject(request, projectId);
    const [sets, sheets] = await Promise.all([
      db.select({ id: planSets.id, pageCount: planSets.pageCount, name: planFiles.name, createdAt: planSets.createdAt })
        .from(planSets).innerJoin(planFiles, eq(planSets.fileId, planFiles.id))
        .where(eq(planSets.projectId, projectId)).orderBy(desc(planSets.createdAt), asc(planSets.id)),
      db.select({ setId: planSheets.planSetId, page: planSheets.page, purpose: planSheets.purpose, floorRange: planSheets.floorRange,
        title: planSheets.title, sheetNumber: planSheets.sheetNumber })
        .from(planSheets).innerJoin(planSets, eq(planSets.id, planSheets.planSetId))
        .where(eq(planSets.projectId, projectId)),
    ]);
    const bySet = new Map<string, SheetOrderInput[]>();
    for (const sheet of sheets) {
      const entries = bySet.get(sheet.setId) ?? [];
      entries.push(sheet);
      bySet.set(sheet.setId, entries);
    }
    return { planSets: sets.map((set) => ({ ...set, organization: planSetOrder(bySet.get(set.id) ?? []) })) };
  });

  app.post(route, { bodyLimit: planChunkBytes + 16 * 1024 }, async (request, reply) => {
    const { projectId } = readInput(projectParams, request.params);
    const actor = await requireProject(request, projectId);
    const store = requireStorage();
    if (request.headers['x-wpr-request'] !== '1') throw new RequestError(400, 'Missing WPR request header.');
    if (!request.isMultipart()) throw new RequestError(415, 'Upload the plan as a multipart PDF or DWG.');
    const fields: Record<string, unknown> = Object.create(null);
    let data: Buffer | undefined;
    for await (const field of request.parts()) {
      if (field.type === 'file') {
        if (field.fieldname !== 'file') throw new RequestError(400, 'The plan must be uploaded in the file field.');
        data = await field.toBuffer();
      } else {
        if (field.valueTruncated) throw new RequestError(400, 'Upload metadata exceeds the supported length.');
        fields[field.fieldname] = field.value;
      }
    }
    if (!data?.length) throw new RequestError(400, 'Include a plan file chunk.');
    const metadata = readInput(uploadMetadata, fields);
    const result = await savePlanChunk(db, store, { ...metadata, projectId, actorId: actor.id, data });
    return reply.code(202).send(result);
  });

  app.get(`${route}/uploads/:uploadId`, async (request) => {
    const { projectId, uploadId } = readInput(uploadParams, request.params);
    const actor = await requireProject(request, projectId);
    return planUploadStatus(db, { projectId, actorId: actor.id, requestId: uploadId });
  });

  app.post(`${route}/uploads/:uploadId/finish`, async (request, reply) => {
    const { projectId, uploadId } = readInput(uploadParams, request.params);
    const actor = await requireProject(request, projectId);
    const { requestId } = writeInput(requestSchema, request);
    if (requestId !== uploadId) throw new RequestError(400, 'Use the original upload request ID to finish indexing.');
    const { id, cleanupFailures } = await finishPlanUpload(db, requireStorage(), { projectId, actorId: actor.id, requestId });
    if (cleanupFailures) request.log.warn({ cleanupFailures }, 'Some completed upload chunks could not be removed');
    return reply.code(201).send({ id });
  });

  app.get(`${route}/:setId/sheets`, async (request) => {
    const { projectId, setId } = readInput(setParams, request.params);
    const actor = await requireProject(request, projectId);
    const [set] = await setFile(projectId, setId);
    if (!set) throw new RequestError(404, 'Plan set was not found.');
    const plot = await planPlot(db, set.file);
    const [pages, linked] = await Promise.all([
      db.select(sheetFields).from(planSheets).where(eq(planSheets.planSetId, setId)).orderBy(asc(planSheets.page)),
      db.select({ id: floors.id, name: floors.name, sheetId: floors.sourcePageId })
        .from(floors).innerJoin(planSheets, eq(floors.sourcePageId, planSheets.id))
        .where(and(eq(floors.projectId, projectId), eq(planSheets.planSetId, setId))),
    ]);
    const sheets = pages.map((sheet) => {
      const linkedFloors = linked.filter((floor) => floor.sheetId === sheet.id).sort(compareFloorNames)
        .map(({ id, name }) => ({ id, name }));
      return { ...sheet, floorId: linkedFloors[0]?.id ?? null, linkedFloors };
    });
    return { id: setId, name: set.file.name, pageCount: set.plan.pageCount, sheets, cadSheets: set.file.cadSheets,
      plotVersionId: plot.id, canRegenerate: actor.role === 'admin' && Boolean(set.file.dwgSha256) };
  });

  app.post(`${route}/:setId/regenerate-plot`, { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (request) => {
    const { projectId, setId } = readInput(setParams, request.params);
    const actor = await requireProject(request, projectId);
    if (actor.role !== 'admin') throw new RequestError(403, 'Only administrators can regenerate CAD plots.');
    writeInput(requestSchema, request);
    return regenerateDwgPlot(db, requireStorage(), { projectId, setId, actorId: actor.id });
  });

  app.get(`${route}/:setId/pages/:page/image`, async (request, reply) => {
    const { projectId, setId, page } = readInput(pageParams, request.params);
    await requireProject(request, projectId);
    const { width, plot: requestedPlot } = readInput(z.object({ width: z.coerce.number().pipe(z.union([
      z.literal(200), z.literal(800), z.literal(1400), z.literal(2000),
    ])).default(800), plot: z.union([z.literal('original'), uuid]).optional() }), request.query);
    const [set] = await setFile(projectId, setId);
    if (!set || page > set.plan.pageCount) throw new RequestError(404, 'Plan page was not found.');
    const store = requireStorage();
    const plot = await planPlot(db, set.file, requestedPlot === 'original' ? null : requestedPlot);
    if (request.query && typeof request.query === 'object' && 'density' in request.query) {
      const crop = readInput(z.object({
        left:z.coerce.number().min(0).max(100000), top:z.coerce.number().min(0).max(100000),
        spanX:z.coerce.number().positive().max(100000), spanY:z.coerce.number().positive().max(100000),
        density:z.coerce.number().min(0.01).max(512),
      }), request.query);
      const pdf = await store.read(plot.storageKey);
      if (!pdf || digest(pdf) !== plot.sha256) throw new RequestError(503, 'The original plan is temporarily unavailable.');
      const detail = await renderPlanDetail(pdf,page,crop);
      return reply.type('image/png').header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').send(detail);
    }
    const key = `plans/projects/${projectId}/previews/v1/${plot.sha256}/${page}-${width}.png`;
    const image=await preview(key,async()=>{
 const cached=await store.read(key);
 if(cached)return cached;
 const pdf=await store.read(plot.storageKey);
 if(!pdf||digest(pdf)!==plot.sha256)throw new RequestError(503,'The original plan is temporarily unavailable.');
 const rendered=await renderPlanPage(pdf,page,width);
 try{await store.write(key,rendered)}catch{request.log.warn('Could not cache a plan preview')}
 return rendered;
 });
 return reply.type('image/png').header('X-Content-Type-Options', 'nosniff').send(image);
  });

  app.post(`${route}/:setId/drafting-scope`, async (request) => {
    const { projectId, setId } = readInput(setParams, request.params);
    await requireProject(request, projectId);
    const { changes } = writeInput(scopeInput, request);
    const [set] = await setFile(projectId, setId);
    if (!set) throw new RequestError(404, 'Plan set was not found.');
    const byPage = new Map(changes.map((change) => [change.page, change]));
    return db.transaction(async (tx) => {
      const sheets = await tx.select().from(planSheets)
        .where(and(eq(planSheets.planSetId, setId), inArray(planSheets.page, [...byPage.keys()])))
        .orderBy(asc(planSheets.page)).for('update');
      if (sheets.length !== changes.length) throw new RequestError(404, 'A selected plan page was not found.');
      const changed = sheets.filter((sheet) => byPage.get(sheet.page)!.excluded !== sheet.excludedFromDrafting);
      if (changed.some((sheet) => sheet.reviewVersion !== byPage.get(sheet.page)!.reviewVersion)) {
        throw new RequestError(409, 'A sheet changed. Reload the sheet index before trying again.');
      }
      const excluding = changed.filter((sheet) => byPage.get(sheet.page)!.excluded);
      if (excluding.length) {
        const [linked] = await tx.select({ id: floors.id }).from(floors)
          .where(and(eq(floors.projectId, projectId), inArray(floors.sourcePageId, excluding.map(({ id }) => id)))).limit(1);
        if (linked) throw new RequestError(409, 'A selected change would exclude a sheet linked to a floor. Unlink that sheet first or keep it in drafting.');
      }
      for (const excludedFromDrafting of [true, false]) {
        const ids = changed.filter((sheet) => byPage.get(sheet.page)!.excluded === excludedFromDrafting).map(({ id }) => id);
        if (ids.length) await tx.update(planSheets).set({ excludedFromDrafting, reviewVersion: sql`${planSheets.reviewVersion} + 1` })
          .where(inArray(planSheets.id, ids));
      }
      return { updated: changed.length };
    });
  });

  app.post(`${route}/:setId/sheets/:page`, async (request) => {
    const { projectId, setId, page } = readInput(pageParams, request.params);
    const actor = await requireProject(request, projectId);
    const input = writeInput(reviewInput, request);
    if (isCoverTitle(input.title) && (input.purpose === 'floor_plan' || input.createFloor || input.linkDetected)) {
      throw new RequestError(409, 'Cover sheets cannot create floors. Check the title and purpose.');
    }
    if (input.createFloor && (input.purpose !== 'floor_plan' || !input.floorName)) {
      throw new RequestError(400, 'To create a floor, select Floor plan and enter a floor name.');
    }
    if (input.createAdditionalFloor && !input.createFloor) throw new RequestError(400, 'Select Create a drafting floor to add another floor.');
    const payloadHash = digest(JSON.stringify({ projectId, setId, page, ...input }));
    return db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${actor.id + ':sheet:' + input.requestId}, 0))`);
      const [receipt] = await tx.select().from(sheetReviewReceipts).where(and(
        eq(sheetReviewReceipts.actorId, actor.id), eq(sheetReviewReceipts.requestId, input.requestId),
      ));
      if (receipt) {
        if (receipt.payloadHash !== payloadHash) throw new RequestError(409, 'That request ID was already used.');
        return receipt.result;
      }
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'floor-mapping:' + projectId}, 0))`);
      const [plan] = await tx.select({ version: planSets.indexVersion, checksum: planFiles.sha256 }).from(planSets)
        .innerJoin(planFiles, eq(planFiles.id, planSets.fileId))
        .where(and(eq(planSets.id, setId), eq(planSets.projectId, projectId)));
      if (!plan) throw new RequestError(404, 'Plan set was not found.');
      const [sheet] = await tx.select().from(planSheets)
        .where(and(eq(planSheets.planSetId, setId), eq(planSheets.page, page))).for('update');
      if (!sheet) throw new RequestError(404, 'Plan page was not found.');
      if (input.createFloor && sheet.excludedFromDrafting) throw new RequestError(409, 'Include this sheet in drafting before creating a floor.');
      if (sheet.reviewVersion !== input.reviewVersion) throw new RequestError(409, 'The sheet was updated by someone else. Reload it before saving.');
      const reviewVersion = sheet.reviewVersion + 1;
      await tx.update(planSheets).set({
        sheetNumber: input.sheetNumber || null, title: input.title || null, purpose: input.purpose,
        floorRange: input.purpose === 'cover' ? null : input.floorRange || null, reviewedBy: actor.id, reviewedAt: new Date(), reviewVersion,
      }).where(eq(planSheets.id, sheet.id));
      const assigned = await tx.select({ id: floors.id, name: floors.name }).from(floors)
        .where(and(eq(floors.projectId, projectId), eq(floors.sourcePageId, sheet.id)));
      if (assigned.length > 1 && input.purpose !== 'floor_plan') throw new RequestError(409, 'Unlink the additional floors before changing the shared floor-plan purpose.');
      let floor: { id: string } | undefined = assigned.sort(compareFloorNames)[0];
      if(input.linkDetected){
      const names=detectedFloors(input.floorRange||input.title||'');
      if(!names.length||input.createFloor||sheet.excludedFromDrafting||input.purpose!=='floor_plan')
        throw new RequestError(409,'Review the detected floor names and drafting selection.');
      const existing=await tx.select({id:floors.id,name:floors.name,source:floors.sourcePageId}).from(floors).where(eq(floors.projectId,projectId));
      for(const name of names){
        const matches=existing.filter(f=>floorLabel(f.name)===name);
        if(matches.length>1||matches.some(f=>f.source!==sheet.id))
          throw new RequestError(409,name+' already exists. Verify its link in Floor setup. No floors were changed.');
        if(!matches.length){
          const [added]=await tx.insert(floors).values({projectId,name,mappingVersion:1,
            sourcePageId:sheet.id,sourceVersion:plan.version,sourceChecksum:plan.checksum}).returning({id:floors.id});
          floor??=added;
        }
      }
    }
    if (input.createFloor && (!floor || input.createAdditionalFloor)) {
        const duplicate=(await tx.select({name:floors.name}).from(floors).where(eq(floors.projectId,projectId)))
          .some(f=>floorLabel(f.name)===floorLabel(input.floorName!));
        if (duplicate) throw new RequestError(409, 'A floor with this name already exists. Link it from Floor setup instead.');
        [floor] = await tx.insert(floors).values({
          projectId, name: input.floorName!, mappingVersion: 1,
          sourcePageId: sheet.id, sourceVersion: plan.version, sourceChecksum: plan.checksum,
        }).returning({ id: floors.id });
      }
      const result = { sheetId: sheet.id, reviewVersion, floorId: floor?.id ?? null };
      await tx.insert(sheetReviewReceipts).values({ actorId: actor.id, requestId: input.requestId, payloadHash, result });
      return result;
    });
  });
}

const sheetFields = {
  id: planSheets.id, page: planSheets.page, widthPoints: planSheets.widthPoints, heightPoints: planSheets.heightPoints,
  sheetNumber: planSheets.sheetNumber, title: planSheets.title, purpose: planSheets.purpose, floorRange: planSheets.floorRange,
  excludedFromDrafting: planSheets.excludedFromDrafting, readFromPlan: planSheets.readFromPlan, reviewedAt: planSheets.reviewedAt, reviewVersion: planSheets.reviewVersion,
};
