import {penetrationRegister,validateDetail} from '../../../src/domain/penetrations.ts';
import type {PenetrationDecision} from '../../../src/domain/coordination.ts';
import {measurementSheets} from './measurement-sheets.ts';
import {randomUUID} from 'node:crypto';
import {review3D,type ClearanceReport} from '../../../src/domain/service-review.ts';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import {RevisionConflict,type Edit} from '../../../src/domain/revisions.ts';
import {saveRevisionInTransaction} from './revision-store.ts';
import {verticalContext} from '../../../src/domain/vertical-services.ts';
import { gridFrame } from '../../../src/domain/grid-alignment.ts';
import { plumbingStudies } from './schema.ts';
import { proposePlumbing } from '../../../src/domain/plumbing-study.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, sql, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { onGrid,savedBuildingSnapshot } from '../../../src/domain/saved-building.ts';
import { coordinationProposals } from '../../../src/domain/coordination-proposals.ts';
import { coordinatedBuilding } from '../../../src/domain/coordination.ts';
import { compareFloorNames } from '../../../src/domain/sheet-order.ts';
import { readInput, writeInput, RequestError, requireUser, uuid } from './accounts.ts';
import type { Database } from './db.ts';
import { floorCalibrations, floorRevisions, floors, projectGrids, projects, projectCoordinationRevisions, projectCoordinationProposalDecisions } from './schema.ts';
import { privateAgentText,publicAdvice } from './agent-privacy.ts';
import { customerCharge } from './ai-pricing.ts';
import { validateAdvice } from './coordination-advisor.ts';
import type { AdvisoryCandidate, CoordinationAdvisor, AdvisoryUsage, CoordinationAdvice } from './coordination-advisor.ts';
import { coordinationAiRuns, coordinationAiResults } from './schema.ts';
import { projectVisibility } from './workspace.ts';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
async function sourceFloors(tx: Tx, id: string) {
  const [grid] = await tx.select().from(projectGrids).where(eq(projectGrids.projectId, id));
  const floorRows = await tx.select().from(floors).where(eq(floors.projectId, id));
  const calibrations = await tx.selectDistinctOn([floorCalibrations.floorId], { calibration: floorCalibrations })
    .from(floorCalibrations).innerJoin(floors, and(eq(floors.id, floorCalibrations.floorId),
      eq(floors.mappingVersion, floorCalibrations.mappingVersion)))
    .where(eq(floors.projectId, id)).orderBy(asc(floorCalibrations.floorId), desc(floorCalibrations.id));
  const byFloorCalibration = new Map(calibrations.map(({ calibration }) => [calibration.floorId, calibration]));
  const reference=grid && byFloorCalibration.get(grid.referenceFloorId);
  return {grid:grid ? {...grid,frameId:reference ? gridFrame(reference) : grid.referenceCalibrationId}:null, sources:floorRows.sort(compareFloorNames).map(floor => ({
    floorId: floor.id, name: floor.name,
    mapping: { version: floor.mappingVersion, sourcePageId: floor.sourcePageId,
      sourceVersion: floor.sourceVersion, sourceChecksum: floor.sourceChecksum },
    revision: null,
    calibration: byFloorCalibration.get(floor.id) ?? null,
  }))};
}
export async function snapshot(tx: Tx, id: string) {
  const {grid,sources}=await sourceFloors(tx,id);
  const revisions = await tx.selectDistinctOn([floorRevisions.floorId], { revision: floorRevisions })
    .from(floorRevisions).innerJoin(floors, eq(floors.id, floorRevisions.floorId))
    .where(eq(floors.projectId, id)).orderBy(asc(floorRevisions.floorId), desc(floorRevisions.number));
  const byFloorRevision = new Map(revisions.map(({ revision }) => [revision.floorId, revision]));
  return savedBuildingSnapshot(id,grid,sources.map(f=>({...f,revision:byFloorRevision.get(f.floorId)??null})));
}

export async function roomGrids(tx:Tx,id:string,sheetId:string){
  const {grid,sources}=await sourceFloors(tx,id);
  const root=sources.find(f=>f.floorId===grid?.referenceFloorId);
  if(!grid||!root||!onGrid(root,grid))return [];
  return sources.flatMap(f=>f.mapping.sourcePageId===sheetId&&f.calibration&&onGrid(f,grid)
    ? [{name:f.name,floorId:f.floorId,root:grid.frameId??grid.referenceCalibrationId,calibration:f.calibration.id,transform:f.calibration.transform}]
    : []);
}
async function latest(tx: Tx, id: string) {
  const [record]=await tx.select().from(projectCoordinationRevisions)
    .where(eq(projectCoordinationRevisions.projectId,id)).orderBy(desc(projectCoordinationRevisions.version)).limit(1);
  return record??null;
}
const evidence=z.object({valueMm:z.number(),checkMm:z.number(),source:z.string().trim().min(1).max(500),
  checkSource:z.string().trim().min(1).max(500)});
const objectKey=z.string().min(1).max(2000);
const endpoint=z.object({key:objectKey,vertex:z.number().int().nonnegative()});
const draft=z.object({
  datums:z.array(z.object({floorId:uuid,evidence})).max(500),
  elevations:z.array(z.object({key:objectKey,vertices:z.array(evidence).min(1).max(10000),
    envelope:z.object({kind:z.enum(['structure','shaft','slab','opening','equipment','clearance-zone']),
      padding:z.tuple([evidence,evidence,evidence])}).optional()})).max(5000),
  links:z.array(z.object({from:endpoint,to:endpoint})).max(5000),
});
const writeSchema=z.object({cross:z.object({floorId:uuid,pin:z.string().length(64)}).optional(),requestId:uuid,baseVersion:z.number().int().nonnegative(),sourceSnapshotKey:z.string().min(1).max(500000),draft});

const detailRef=z.string().trim().min(1).max(500);
const penetrationWrite=writeSchema.omit({draft:true,cross:true}).extend({
  key:z.string().min(1).max(16000),
  action:z.discriminatedUnion('type',[
    z.object({type:z.literal('submit'),opening:z.tuple([evidence,evidence]),sleeve:z.tuple([evidence,evidence]).optional(),
      detail:detailRef,firestop:detailRef}),
    z.object({type:z.literal('accept'),review:detailRef}),
    z.object({type:z.literal('reject'),review:detailRef})
  ])
}).strict();
export const hashText=(s:string)=>createHash('sha256').update(s).digest('hex');
const proposalReviewSchema=z.object({requestId:uuid,baseVersion:z.number().int().nonnegative(),
  sourcePin:z.string().regex(/^[a-f0-9]{64}$/),proposalId:z.string().regex(/^[a-f0-9]{64}$/),
  decision:z.enum(['apply','dismiss']),reason:z.string().trim().min(1).max(1000)});
function proposalsFor(source:Awaited<ReturnType<typeof snapshot>>,previous:Awaited<ReturnType<typeof latest>>) {
  const generated=coordinationProposals(source,previous);
  const sourcePin=hashText(source.snapshotKey);
  return {...generated,sourcePin,proposals:generated.proposals.map(p=>({...p,
    id:hashText(JSON.stringify([sourcePin,generated.baseVersion,p.kind,p.key]))}))};
}

async function pendingProposals(tx:Tx,id:string) {
  const generated=proposalsFor(await snapshot(tx,id),await latest(tx,id));
  const current=await tx.select({proposalId:projectCoordinationProposalDecisions.proposalId})
    .from(projectCoordinationProposalDecisions).where(and(eq(projectCoordinationProposalDecisions.projectId,id),
      eq(projectCoordinationProposalDecisions.sourcePin,generated.sourcePin),eq(projectCoordinationProposalDecisions.baseVersion,generated.baseVersion)));
  const decided=new Set(current.map(d=>d.proposalId));
  const proposals=generated.proposals.filter(p=>!decided.has(p.id));
  const candidatePin=hashText(JSON.stringify(proposals.map(p=>p.id).sort()));
  return {...generated,proposals,candidatePin};
}
const reviewInput=z.strictObject({requestId:uuid,baseVersion:z.number().int().nonnegative(),
  sourcePin:z.string().regex(/^[a-f0-9]{64}$/),candidatePin:z.string().regex(/^[a-f0-9]{64}$/),
  prompt:z.string().trim().min(1).max(500)});
type Run=typeof coordinationAiRuns.$inferSelect;
type Result=typeof coordinationAiResults.$inferSelect;
function advisoryView(run:Run,result:Result|null,pin:{sourcePin:string;baseVersion:number;candidatePin:string}) {
  const stale=run.sourcePin!==pin.sourcePin||run.baseVersion!==pin.baseVersion||run.candidatePin!==pin.candidatePin;
  return {id:run.id,agent:'coordination' as const,baseVersion:run.baseVersion,createdAt:run.createdAt,prompt:privateAgentText(run.prompt,run.model),
    stale,status:result?.status??'running',advice:stale||!result?.advice||!("summary" in result.advice)?null:publicAdvice(result.advice,run.model)};
}

function reroutePin(model:ReturnType<typeof coordinatedBuilding>,report:ClearanceReport){
  return hashText(JSON.stringify([model.snapshotKey,model.coordination.version,report.changes]));
}
export function registerBuildingModel(app: FastifyInstance, db: Database, advisor?:CoordinationAdvisor) {
  const aiPath='/api/projects/:id/coordination-ai';
  app.get(aiPath,async request=>{
    const actor=await requireUser(db,request),{id}=readInput(z.object({id:uuid}),request.params);
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor)));
      if(!project)throw new RequestError(404,'Project was not found.');
      const pin=await pendingProposals(tx,id);
      const rows=await tx.select({run:coordinationAiRuns,result:coordinationAiResults}).from(coordinationAiRuns)
        .leftJoin(coordinationAiResults,eq(coordinationAiResults.runId,coordinationAiRuns.id))
        .where(and(eq(coordinationAiRuns.projectId,id),sql`${coordinationAiRuns.fingerprint} not like 'symbols:%'`)).orderBy(desc(coordinationAiRuns.createdAt),desc(coordinationAiRuns.id)).limit(10);
      return {available:!!advisor,agent:'coordination' as const,runs:rows.map(r=>advisoryView(r.run,r.result,pin)),
        sourcePin:pin.sourcePin,baseVersion:pin.baseVersion,candidatePin:pin.candidatePin};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });
  app.post(aiPath,async request=>{
    const actor=await requireUser(db,request),{id}=readInput(z.object({id:uuid}),request.params);
    if(actor.role!=='admin'&&!actor.canReviewDrawings)throw new RequestError(403,'Coordination reviewer permission is required.');
    if(!advisor)throw new RequestError(503,'Generative AI is not configured.');
    const input=writeInput(reviewInput,request);
    const fingerprint=hashText(JSON.stringify(['coordination-advice-v1',advisor.model,input.sourcePin,input.baseVersion,input.candidatePin,input.prompt]));
    const reserved=await db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
      if(!project)throw new RequestError(404,'Project was not found.');
      const pin=await pendingProposals(tx,id);
      if(pin.sourcePin!==input.sourcePin||pin.baseVersion!==input.baseVersion||pin.candidatePin!==input.candidatePin)
        throw new RequestError(409,'Saved coordination proposals changed. Refresh before generating a review.');
      const [prior]=await tx.select().from(coordinationAiRuns).where(and(eq(coordinationAiRuns.actorId,actor.id),eq(coordinationAiRuns.requestId,input.requestId)));
      if(prior&&(prior.projectId!==id||prior.fingerprint!==fingerprint))throw new RequestError(409,'Request ID was already used.');
      const [same]=prior?[prior]:await tx.select().from(coordinationAiRuns).where(and(eq(coordinationAiRuns.projectId,id),eq(coordinationAiRuns.fingerprint,fingerprint)));
      if(same)return {run:same,created:false,pin};
      if(!pin.proposals.length)throw new RequestError(400,'There are no pending proposals to review.');
      // Reserve the exact paid request before contacting the provider. No automatic paid retry.
      const [run]=await tx.insert(coordinationAiRuns).values({projectId:id,actorId:actor.id,requestId:input.requestId,
        fingerprint,sourcePin:input.sourcePin,baseVersion:input.baseVersion,candidatePin:input.candidatePin,model:advisor.model,prompt:input.prompt})
        .onConflictDoNothing().returning();
      if(!run)throw new RequestError(409,'A review was just requested. Refresh the review list.');
      return {run,created:true,pin};
    },{isolationLevel:'repeatable read'});
    if(reserved.created) {
      const candidates:AdvisoryCandidate[]=reserved.pin.proposals.map(({id,kind,title,detail})=>({id,kind,title:title.slice(0,500),detail:detail.slice(0,1000)}));
      let advice:CoordinationAdvice|null=null,usage:AdvisoryUsage|undefined;
      try {
        const result=await advisor.review({prompt:input.prompt,candidates,limited:reserved.pin.limited,signal:AbortSignal.timeout(45000)});
        usage=result.usage;
        advice=validateAdvice(result.output,candidates);
      } catch {/* Unverified model output is never returned or applied. Preserve any known usage. */}
      await db.insert(coordinationAiResults).values({runId:reserved.run.id,status:advice?'succeeded':'failed',advice,
        providerRequestId:usage?.providerRequestId,inputTokens:usage?.inputTokens,outputTokens:usage?.outputTokens,
        providerCostNanoUsd:usage?.providerCostNanoUsd,
        chargeNanoUsd:usage?.providerCostNanoUsd==null?null:customerCharge(usage.providerCostNanoUsd)});
    }
    return db.transaction(async tx=>{
      const pin=await pendingProposals(tx,id);
      const [result]=await tx.select().from(coordinationAiResults).where(eq(coordinationAiResults.runId,reserved.run.id));
      return advisoryView(reserved.run,result??null,pin);
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });

  const studyPath='/api/projects/:id/plumbing-study';
  app.get(studyPath, async request=>{
    const actor=await requireUser(db,request),{id}=readInput(z.object({id:uuid}),request.params);
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor)));
      if(!project)throw new RequestError(404,'Project was not found.');
      const [row]=await tx.select().from(plumbingStudies).where(eq(plumbingStudies.projectId,id));
      return {study:row?.study??null,source:hashText((await snapshot(tx,id)).snapshotKey)};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });
  app.post(studyPath,async request=>{
    const actor=await requireUser(db,request),{id}=readInput(z.object({id:uuid}),request.params);
    const input=writeInput(z.strictObject({requestId:uuid,source:z.string().length(64),version:z.number().int().nonnegative(),controls:z.string().max(50000)}),request);
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
      if(!project)throw new RequestError(404,'Project was not found.');
      const [row]=await tx.select().from(plumbingStudies).where(eq(plumbingStudies.projectId,id));
      const source=hashText((await snapshot(tx,id)).snapshotKey);
      if(source!==input.source||(row?.study.version??0)!==input.version)throw new RequestError(409,'Reopen the proposal. The building or proposal changed.');
      try{proposePlumbing(input.controls)}catch{throw new RequestError(400,'Check proposed plumbing controls.')}
      const study={source,version:input.version+1,controls:input.controls};
      await tx.insert(plumbingStudies).values({projectId:id,study}).onConflictDoUpdate({target:plumbingStudies.projectId,set:{study}});
      return study;
    });
  });
  for(const route of ['building-model','vertical-context'])app.get('/api/projects/:id/'+route, async request => {
    const actor=await requireUser(db,request);
    const {id}=readInput(z.object({id:uuid}),request.params);
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects)
        .where(and(eq(projects.id,id),projectVisibility(db,actor)));
      if(!project) throw new RequestError(404,'Project was not found.');
      const model=coordinatedBuilding(await snapshot(tx,id),await latest(tx,id));
      if(route!=='vertical-context')return model;
      const result=verticalContext(model);
      if((actor.role==='admin'||actor.canReviewDrawings)&&result.review.changes.length&&!result.review.holds.length)
        result.review.pin=reroutePin(model,result.review);
      return result;
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });
  app.get('/api/projects/:id/coordination-proposals',async request=>{
    const actor=await requireUser(db,request);
    const {id}=readInput(z.object({id:uuid}),request.params);
    return db.transaction(async tx=>{
      const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,id),projectVisibility(db,actor)));
      if(!project) throw new RequestError(404,'Project was not found.');
      const generated=await pendingProposals(tx,id);
      const history=await tx.select().from(projectCoordinationProposalDecisions)
        .where(eq(projectCoordinationProposalDecisions.projectId,id)).orderBy(desc(projectCoordinationProposalDecisions.createdAt)).limit(25);
      return {...generated,canReview:actor.role==='admin'||actor.canReviewDrawings,
        history:history.map(d=>({id:d.proposalId,decision:d.decision,reason:d.reason,baseVersion:d.baseVersion,
          appliedVersion:d.appliedVersion,title:d.proposal.title,createdAt:d.createdAt}))};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
  });
  app.post('/api/projects/:id/coordination-proposals',async request=>{
    const actor=await requireUser(db,request);
    const {id}=readInput(z.object({id:uuid}),request.params);
    const input=writeInput(proposalReviewSchema,request);
    if(actor.role!=='admin'&&!actor.canReviewDrawings) throw new RequestError(403,'Coordination reviewer permission is required.');
    const hash=hashText(JSON.stringify([id,input]));
    try {
      return await db.transaction(async tx=>{
        const [project]=await tx.select({id:projects.id}).from(projects)
          .where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
        if(!project) throw new RequestError(404,'Project was not found.');
        const [receipt]=await tx.select().from(projectCoordinationProposalDecisions)
          .where(and(eq(projectCoordinationProposalDecisions.actorId,actor.id),eq(projectCoordinationProposalDecisions.requestId,input.requestId)));
        if(receipt) {
          if(receipt.projectId!==id||receipt.payloadHash!==hash)throw new RequestError(409,'Request ID was already used.');
          return {decision:receipt.decision,appliedVersion:receipt.appliedVersion};
        }
        const source=await snapshot(tx,id),previous=await latest(tx,id);
        if(hashText(source.snapshotKey)!==input.sourcePin||(previous?.version??0)!==input.baseVersion)
          throw new RequestError(409,'Proposal source or coordination revision changed. Refresh the proposal list.');
        const [existing]=await tx.select().from(projectCoordinationProposalDecisions).where(and(
          eq(projectCoordinationProposalDecisions.projectId,id),eq(projectCoordinationProposalDecisions.proposalId,input.proposalId)));
        if(existing)throw new RequestError(409,'This proposal was already reviewed.');
        const proposal=proposalsFor(source,previous).proposals.find(p=>p.id===input.proposalId);
        if(!proposal)throw new RequestError(409,'Proposal no longer exists. Refresh the proposal list.');
        let appliedVersion:number|null=null;
        if(input.decision==='apply') {
          if(proposal.kind!=='connect'||!proposal.link)throw new RequestError(400,'This proposal requires evidence review and cannot be applied.');
          const model=coordinatedBuilding(source,previous);
          const next={version:input.baseVersion+1,sourceSnapshotKey:source.snapshotKey,
            draft:{...draft.parse(model.coordination.draft),links:[...model.coordination.draft.links,proposal.link]}};
          try {
            const verified=coordinatedBuilding(source,next);
            if(verified.links.at(-1)?.status!=='no-recorded-intersection')throw new RangeError('Recorded obstruction blocks this proposal.');
          } catch(error) { if(error instanceof RangeError)throw new RequestError(400,error.message);throw error; }
          await tx.insert(projectCoordinationRevisions).values({...next,projectId:id,actorId:actor.id,requestId:input.requestId,payloadHash:hash});
          appliedVersion=next.version;
        }
        await tx.insert(projectCoordinationProposalDecisions).values({projectId:id,proposalId:input.proposalId,
          sourcePin:input.sourcePin,baseVersion:input.baseVersion,proposal,decision:input.decision,reason:input.reason,
          appliedVersion,actorId:actor.id,requestId:input.requestId,payloadHash:hash});
        return {decision:input.decision,appliedVersion};
      },{isolationLevel:'serializable'});
    } catch(error){
      const err=error as {code?:string;cause?:{code?:string}};
      if(['40001','23505','40P01'].includes(err.code??err.cause?.code??''))
        throw new RequestError(409,'Another review or coordination edit was saved. Refresh the proposal list.');
      throw error;
    }
  });
  app.post('/api/projects/:id/apply-reroutes',async request=>{
    const actor=await requireUser(db,request);
    if(actor.role!=='admin'&&!actor.canReviewDrawings)throw new RequestError(403,'Coordination reviewer permission is required.');
    const {id}=readInput(z.object({id:uuid}),request.params);
    const input=writeInput(z.object({
      requestId:uuid,pin:z.string().regex(/^[a-f0-9]{64}$/),approve:z.literal(true),
      reference:z.string().trim().min(1).max(400),
      checks:z.array(z.array(z.tuple([z.number().finite(),z.number().finite(),z.number().finite()])).max(10000)).max(5000)
    }).strict(),request);
    const payloadHash=hashText(JSON.stringify(['reroute',id,input]));
    try{
      return await db.transaction(async tx=>{
        const [project]=await tx.select({id:projects.id}).from(projects)
          .where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
        if(!project)throw new RequestError(404,'Project was not found.');
        const [receipt]=await tx.select().from(projectCoordinationRevisions)
          .where(and(eq(projectCoordinationRevisions.actorId,actor.id),eq(projectCoordinationRevisions.requestId,input.requestId)));
        if(receipt){
          if(receipt.projectId!==id||receipt.payloadHash!==payloadHash)throw new RequestError(409,'Request ID was already used.');
          return {version:receipt.version};
        }
        await tx.select({id:floors.id}).from(floors).where(eq(floors.projectId,id)).orderBy(asc(floors.id)).for('update');
        const source=await snapshot(tx,id),previous=await latest(tx,id);
        if(!previous)throw new RequestError(409,'Coordination measurements are missing.');
        const model=coordinatedBuilding(source,previous),report=review3D(model);
        if(!report.changes.length||report.holds.length||reroutePin(model,report)!==input.pin)
          throw new RequestError(409,'The proposal changed or has holds. Generate a fresh review.');
        if(input.checks.length!==report.changes.length)throw new RequestError(400,'Check every proposed path.');
        const nextDraft=structuredClone(previous.draft);
        const changes=new Map(report.changes.map((change,index)=>[change.key,{change,index}]));
        if(changes.size!==report.changes.length)throw new RangeError('Duplicate reroute.');
        for(const floor of model.floors){
          const edits:Edit[]=[];
          for(const o of floor.objects){
            const item=changes.get(o.key);
            if(!item)continue;
            changes.delete(o.key);
            const {points}=item.change,checks=input.checks[item.index]!;
            const elevation=nextDraft.elevations.find(e=>e.key===o.key);
            if(!elevation||checks.length!==points.length-2||!o.points||!floor.revisionNumber)
              throw new RangeError('Incomplete reroute evidence.');
            const old=elevation.vertices;
            elevation.vertices=points.map((p,i)=>{
              if(i===0)return old[0]!;
              if(i===points.length-1)return old[old.length-1]!;
              const [x,y,z]=checks[i-1]!;
              if(Math.hypot(p.x-x,p.y-y,p.z-z)>gridToleranceMm)
                throw new RangeError(item.change.label+' · Check bend '+i+' against the 2 mm limit.');
              return {valueMm:p.z,checkMm:z,source:'WPR route '+input.pin,checkSource:input.reference};
            });
            edits.push({type:'replace',object:{...o.object,points:points.map(({x,y})=>({x,y}))}});
          }
          if(!edits.length)continue;
          const [head]=await tx.select().from(floorRevisions).where(and(eq(floorRevisions.floorId,floor.floorId),
            eq(floorRevisions.number,floor.revisionNumber!)));
          if(!head)throw new RevisionConflict('Reload the current floor revision.');
          await saveRevisionInTransaction(tx,actor.id,floor.floorId,{
            requestId:randomUUID(),baseRevision:head.number,mappingVersion:floor.mappingVersion,
            setupCalibrationId:floor.calibrationId,plotVersionId:head.plotVersionId,packageVersion:null,edits
          });
        }
        if(changes.size)throw new RangeError('A proposed object is missing.');
        const updated=await snapshot(tx,id);
        const next={version:previous.version+1,sourceSnapshotKey:updated.snapshotKey,draft:draft.parse(nextDraft)};
        const final=coordinatedBuilding(updated,next);
        const verify=review3D(final);
        if(verify.holds.length||verify.changes.length)throw new RangeError('Stored geometry still has conflicts. No revisions were saved.');
        const saved=new Map(final.floors.flatMap(f=>f.objects.map(o=>[o.key,o.points] as const)));
        for(const change of report.changes){
          const points=saved.get(change.key);
          if(!points||points.length!==change.points.length||points.some((p,i)=>{
            const q=change.points[i]!;
            return p.z===null||Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)>gridToleranceMm;
          }))throw new RangeError('Saved route differs from the approved path.');
        }
        await tx.insert(projectCoordinationRevisions).values({...next,projectId:id,actorId:actor.id,requestId:input.requestId,payloadHash});
        return {version:next.version};
      },{isolationLevel:'serializable'});
    }catch(error){
      if(error instanceof RevisionConflict||error instanceof RangeError)throw new RequestError(409,error.message);
      const err=error as {code?:string;cause?:{code?:string}};
      if(['40001','23505','40P01'].includes(err.code??err.cause?.code??''))throw new RequestError(409,'Concurrent edit. Refresh the review.');
      throw error;
    }
  });
  app.post('/api/projects/:id/building-model',async request=>{
    const actor=await requireUser(db,request);
    const {id}=readInput(z.object({id:uuid}),request.params);
    const input=writeInput(z.union([penetrationWrite,writeSchema]),request);
    const hash=createHash('sha256').update(JSON.stringify([id,input])).digest('hex');
    try {
      return await db.transaction(async tx=>{
        const [project]=await tx.select({id:projects.id}).from(projects)
          .where(and(eq(projects.id,id),projectVisibility(db,actor))).for('update');
        if(!project) throw new RequestError(404,'Project was not found.');
        const [receipt]=await tx.select().from(projectCoordinationRevisions)
          .where(and(eq(projectCoordinationRevisions.actorId,actor.id),eq(projectCoordinationRevisions.requestId,input.requestId)));
        if(receipt){
          if(receipt.projectId!==id||receipt.payloadHash!==hash) throw new RequestError(409,'Request ID was already used.');
          return {version:receipt.version};
        }
        const source=await snapshot(tx,id);
        const previous=await latest(tx,id);
        if(source.snapshotKey!==input.sourceSnapshotKey||(previous?.version??0)!==input.baseVersion)
          throw new RequestError(409,'Building source or coordination revision changed. Refresh before saving.');
        if('action' in input){
          if(actor.role!=='admin'&&!actor.canReviewDrawings)throw new RequestError(403,'Drawing reviewer permission required.');
          const model=coordinatedBuilding(source,previous);
          const register=penetrationRegister(model);
          const row=register.rows.find(r=>r.key===input.key);
          if(!row||register.holds.length)throw new RequestError(409,'Refresh the structural scan and resolve missing measurements.');
          const command=input.action;
          let decision:PenetrationDecision;
          if(command.type==='submit'){
            if(row.decision&&row.decision.state!=='rejected')throw new RequestError(409,'Detail already submitted.');
            decision={key:input.key,submittedBy:actor.id,state:'pending',detail:command.detail,
              firestop:command.firestop,opening:command.opening,sleeve:command.sleeve};
          }else{
            const prior=row.decision;
            if(!prior||prior.state!=='pending')throw new RequestError(409,'Refresh the pending submission.');
            if(prior.submittedBy===actor.id)throw new RequestError(403,'A different reviewer must decide.');
            decision={...prior,state:command.type==='accept'?'accepted':'rejected',reviewedBy:actor.id,review:command.review};
          }
          if(decision.state!=='rejected')try{validateDetail(row,decision,register.rows)}
          catch(error){if(error instanceof RangeError)throw new RequestError(422,error.message);throw error}
          const current=model.coordination.draft;
          const penetrations=[...(current.penetrations??[]).filter(d=>d.key!==row.key),decision];
          const version=input.baseVersion+1;
          await tx.insert(projectCoordinationRevisions).values({version,sourceSnapshotKey:source.snapshotKey,
            draft:{...current,penetrations},projectId:id,actorId:actor.id,requestId:input.requestId,payloadHash:hash});
          return {version};
        }
        if(input.cross){
          const current=await measurementSheets(tx,id,input.cross.floorId);
          if(current?.pin!==input.cross.pin)throw new RequestError(409,'Plan review changed. Reload measurements before saving.');
        }
        const next={version:input.baseVersion+1,sourceSnapshotKey:source.snapshotKey,draft:input.draft};
        try { coordinatedBuilding(source,next); }
        catch(error){ if(error instanceof RangeError) throw new RequestError(400,error.message); throw error; }
        if(previous?.sourceSnapshotKey===source.snapshotKey&&isDeepStrictEqual(draft.parse(previous.draft),input.draft))
          return {version:previous.version};
        await tx.insert(projectCoordinationRevisions).values({...next,projectId:id,actorId:actor.id,requestId:input.requestId,payloadHash:hash});
        return {version:next.version};
      },{isolationLevel:'serializable'});
    } catch(error){
      const err=error as {code?:string;cause?:{code?:string}};
      if(['40001','23505','40P01'].includes(err.code??err.cause?.code??''))
        throw new RequestError(409,'Another coordination edit was saved. Retry the same request or refresh.');
      throw error;
    }
  });
}
