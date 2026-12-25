import {and,asc,desc,eq,exists,gt,isNull,ne,or,sql} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {decisionBlocker,openItems,type GeneratedDetail,type GeneratedRow} from '../../../src/domain/generated-review.ts';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import {readInput,requestSchema,RequestError,requireUser,uuid,writeInput} from './accounts.ts';
import type {Database} from './db.ts';
import {renderPackage} from './drawing-package.ts';
import {draftRuns,generatedDecisions as decisions,generatedSubmissions as submissions,projectMembers,projects,userPermissions,users} from './schema.ts';
import {projectVisibility} from './workspace.ts';

const rowLimit=50;
const params=z.object({submissionId:uuid});
const decisionInput=requestSchema.extend({decision:z.enum(['approved','rejected']),reason:z.string().trim().max(2000).default('')}).strict();
// Drizzle drops the table name in single-table selects, which would bind these columns to draft_runs. Name the table outright.
const isCurrent=sql<boolean>`exists(select 1 from draft_runs r where r.sheet_id=generated_submissions.sheet_id
  and r.viewport=generated_submissions.viewport and r.fingerprint=generated_submissions.fingerprint)`;
// Read single snapshot fields in lists. The full snapshot holds four drawings.
const summary={id:submissions.id,projectId:submissions.projectId,projectName:projects.name,title:submissions.title,
  source:sql<string>`${submissions.snapshot}->>'source'`,revision:sql<number>`(${submissions.snapshot}->>'revision')::int`,
  submittedBy:users.name,createdAt:submissions.createdAt,decision:decisions.decision,current:isCurrent};
type Summary={id:string;projectId:string;projectName:string;title:string;source:string;revision:number;submittedBy:string;
  createdAt:Date;decision:'approved'|'rejected'|null;current:boolean};
const present=({createdAt,decision,...row}:Summary):GeneratedRow=>({...row,date:createdAt.toISOString(),status:decision??'submitted'});

/** Everyone else on the project who may approve drawings. */
export async function approvers(db:Database,projectId:string,senderId:string){
  const rows=await db.select({name:users.name}).from(users).innerJoin(userPermissions,eq(userPermissions.userId,users.id))
    .where(and(eq(users.active,true),eq(userPermissions.canReviewDrawings,true),ne(users.id,senderId),
      or(eq(users.role,'admin'),exists(db.select({id:projectMembers.id}).from(projectMembers).where(and(eq(projectMembers.projectId,projectId),eq(projectMembers.userId,users.id)))))))
    .orderBy(asc(users.name));
  return rows.map(r=>r.name);
}

/** Freeze the sheets, unless generation has moved on since they were checked. Returned ones need an answer to go back unchanged. */
export function submitGenerated(db:Database,row:typeof submissions.$inferInsert){
  return db.transaction(async tx=>{
    // The same lock guards each generated stage.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify({sheetId:row.sheetId,viewport:row.viewport})},0))`);
    const [run]=await tx.select({fingerprint:draftRuns.fingerprint}).from(draftRuns)
      .where(and(eq(draftRuns.sheetId,row.sheetId),eq(draftRuns.viewport,row.viewport)));
    if(run?.fingerprint!==row.fingerprint)throw new RequestError(409,'Drawings changed. Generate the building again.');
    const [existing]=await tx.select({id:submissions.id,submittedBy:submissions.submittedBy,attempt:submissions.attempt,decision:decisions.decision}).from(submissions)
      .leftJoin(decisions,eq(decisions.submissionId,submissions.id))
      .where(and(eq(submissions.sheetId,row.sheetId),eq(submissions.viewport,row.viewport),eq(submissions.fingerprint,row.fingerprint)))
      .orderBy(desc(submissions.attempt)).limit(1);
    if(existing?.id===row.id&&existing.submittedBy===row.submittedBy)return {id:existing.id};
    if(!existing||existing.decision==='rejected'&&row.snapshot.reply){
      const [created]=await tx.insert(submissions).values({...row,attempt:(existing?.attempt??0)+1}).onConflictDoNothing().returning({id:submissions.id});
      if(!created)throw new RequestError(409,'This request was already used.');
      return created;
    }
    throw new RequestError(409,existing.decision==='approved'?'These drawings are already approved.':
      existing.decision?'These drawings were returned. Answer the reviewer’s note, or make the changes and generate again.':'These drawings are already in review.');
  });
}

export function registerGeneratedReviews(app:FastifyInstance,db:Database){
  const joined=()=>db.select(summary).from(submissions).innerJoin(projects,eq(projects.id,submissions.projectId))
    .innerJoin(users,eq(users.id,submissions.submittedBy)).leftJoin(decisions,eq(decisions.submissionId,submissions.id)).$dynamic();

  app.get('/api/projects/:projectId/generated-reviews',async request=>{
    const actor=await requireUser(db,request);
    const {projectId}=readInput(z.object({projectId:uuid}),request.params);
    const [project]=await db.select({id:projects.id}).from(projects).where(and(eq(projects.id,projectId),projectVisibility(db,actor)));
    if(!project)throw new RequestError(404,'Project was not found.');
    const rows=await joined().where(eq(submissions.projectId,projectId)).orderBy(desc(submissions.createdAt),asc(submissions.id)).limit(rowLimit);
    return {submissions:rows.map(present)};
  });

  app.get('/api/generated-reviews',async request=>{
    const actor=await requireUser(db,request);
    if(!actor.canReviewDrawings)throw new RequestError(403,'You do not have permission to review drawings.');
    const rows=await joined().where(and(projectVisibility(db,actor),isNull(decisions.id),ne(submissions.submittedBy,actor.id)))
      .orderBy(asc(submissions.createdAt),asc(submissions.id)).limit(rowLimit);
    return {submissions:rows.map(present)};
  });

  async function load(request:Parameters<typeof requireUser>[1]){
    const actor=await requireUser(db,request);
    const {submissionId}=readInput(params,request.params);
    const [found]=await db.select({row:submissions,decision:decisions.decision,reason:decisions.reason,reviewerId:decisions.reviewerId,
      decidedAt:decisions.createdAt,projectName:projects.name,current:isCurrent}).from(submissions)
      .innerJoin(projects,eq(projects.id,submissions.projectId)).leftJoin(decisions,eq(decisions.submissionId,submissions.id))
      .where(and(eq(submissions.id,submissionId),projectVisibility(db,actor)));
    if(!found)throw new RequestError(404,'Review submission was not found.');
    const name=async(id:string|null)=>id?(await db.select({name:users.name}).from(users).where(eq(users.id,id)))[0]?.name??null:null;
    const [later]=await db.select({id:submissions.id}).from(submissions).where(and(eq(submissions.sheetId,found.row.sheetId),
      eq(submissions.viewport,found.row.viewport),eq(submissions.fingerprint,found.row.fingerprint),gt(submissions.attempt,found.row.attempt))).limit(1);
    return {...found,later:!!later,actor,submittedBy:await name(found.row.submittedBy)??'',reviewer:await name(found.reviewerId)};
  }

  app.get('/api/generated-reviews/:submissionId',async (request,reply):Promise<GeneratedDetail>=>{
    const {row,decision,reason,projectName,current,later,actor,submittedBy,reviewer}=await load(request);
    const {snapshot}=row;
    reply.header('Cache-Control','private, no-store');
    return {...present({id:row.id,projectId:row.projectId,projectName,title:row.title,source:snapshot.source,revision:snapshot.revision,
      submittedBy,createdAt:row.createdAt,decision,current}),reason,reviewer,
      canDecide:!decision&&actor.canReviewDrawings&&actor.id!==row.submittedBy,maxError:snapshot.maxError,checked:snapshot.checked,
      crossings:snapshot.crossings,openItems:openItems(snapshot),warning:snapshot.warning??null,noPlumbing:snapshot.noPlumbing??null,reply:snapshot.reply??null,
      sheetId:row.sheetId,viewport:row.viewport,canResend:decision==='rejected'&&current&&!later,
      approvers:await approvers(db,row.projectId,row.submittedBy),items:snapshot.items,
      sheets:snapshot.sheets.map(({id,trade,svg})=>({id,trade,svg}))};
  });

  app.post('/api/generated-reviews/:submissionId/decision',async request=>{
    const actor=await requireUser(db,request);
    const {submissionId}=readInput(params,request.params);
    const {requestId,decision,reason}=writeInput(decisionInput,request);
    return db.transaction(async tx=>{
      // Serialize against permission changes and user deactivation, as for saved revisions.
      const [account]=await tx.select({active:users.active,role:users.role}).from(users).where(eq(users.id,actor.id)).for('update');
      const [permission]=await tx.select().from(userPermissions).where(eq(userPermissions.userId,actor.id));
      if(!account?.active||!permission?.canReviewDrawings)throw new RequestError(403,'You do not have permission to review drawings.');
      const [target]=await tx.select({sheetId:submissions.sheetId,viewport:submissions.viewport}).from(submissions)
        .innerJoin(projects,eq(projects.id,submissions.projectId))
        .where(and(eq(submissions.id,submissionId),projectVisibility(db,{...actor,role:account.role})));
      if(!target)throw new RequestError(404,'Review submission was not found.');
      // Same lock as generation, so a new version cannot land during the decision.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify({sheetId:target.sheetId,viewport:target.viewport})},0))`);
      const [submission]=await tx.select({submittedBy:submissions.submittedBy,snapshot:submissions.snapshot,current:isCurrent})
        .from(submissions).where(eq(submissions.id,submissionId)).for('update');
      if(!submission)throw new RequestError(404,'Review submission was not found.');
      if(submission.submittedBy===actor.id)throw new RequestError(403,'A different reviewer must decide on these drawings.');
      const [previous]=await tx.select().from(decisions).where(eq(decisions.submissionId,submissionId));
      if(previous){
        if(previous.id===requestId&&previous.reviewerId===actor.id&&previous.decision===decision&&previous.reason===(reason||null))return {status:decision};
        throw new RequestError(409,'These drawings already have a decision.');
      }
      const blocker=decisionBlocker(decision,reason,openItems(submission.snapshot),submission.current);
      if(blocker)throw new RequestError(decision==='rejected'?400:409,blocker);
      const [created]=await tx.insert(decisions).values({id:requestId,submissionId,reviewerId:actor.id,decision,reason:reason||null})
        .onConflictDoNothing().returning({id:decisions.id});
      if(!created)throw new RequestError(409,'This request was already used.');
      return {status:decision};
    });
  });

  app.get('/api/generated-reviews/:submissionId/:format',async (request,reply)=>{
    const {format}=readInput(params.extend({format:z.enum(['pdf','cad'])}),request.params);
    const {row,decision,reason,decidedAt,reviewer}=await load(request);
    if(decision!=='approved')throw new RequestError(409,'Only approved drawings can be downloaded here.');
    const {sheets,items}=row.snapshot;
    // The approval heads the register. Open items and the exporter's own status line stay in place.
    const holds=['Approved in WPR Drafting by '+reviewer+' on '+decidedAt!.toISOString().slice(0,10)+' / '+row.title+' / R'+row.snapshot.revision,
      ...(reason?['Reviewer note: '+reason]:[]),...items.flatMap(g=>g.details.map(line=>g.name+' / '+line))];
    const file=await renderPackage({pdfOnly:format==='pdf',sheets,holds,tolerance:gridToleranceMm,csv:{}});
    const name='WPR-'+row.title.replace(/[^A-Za-z0-9]+/g,'-').slice(0,60)+'-R'+row.snapshot.revision+'-approved.'+(format==='pdf'?'pdf':'zip');
    return reply.header('Cache-Control','private, no-store').header('Content-Disposition','attachment; filename="'+name+'"')
      .type(format==='pdf'?'application/pdf':'application/zip').send(file.bytes);
  });

  /** Every approved floor of a project in one file. */
  app.get('/api/projects/:projectId/approved/:format',async (request,reply)=>{
    const actor=await requireUser(db,request);
    const {projectId,format}=readInput(z.object({projectId:uuid,format:z.enum(['pdf','cad'])}),request.params);
    const [project]=await db.select({name:projects.name}).from(projects).where(and(eq(projects.id,projectId),projectVisibility(db,actor)));
    if(!project)throw new RequestError(404,'Project was not found.');
    const rows=await db.select({title:submissions.title,snapshot:submissions.snapshot,reason:decisions.reason,reviewer:users.name,decidedAt:decisions.createdAt}).from(submissions)
      .innerJoin(decisions,eq(decisions.submissionId,submissions.id)).innerJoin(users,eq(users.id,decisions.reviewerId))
      .where(and(eq(submissions.projectId,projectId),eq(decisions.decision,'approved'),isCurrent)).orderBy(asc(submissions.title),asc(submissions.id));
    if(!rows.length)throw new RequestError(409,'Only approved drawings can be downloaded here.');
    const holds=rows.flatMap(r=>['Approved in WPR Drafting by '+r.reviewer+' on '+r.decidedAt.toISOString().slice(0,10)+' / '+r.title+' / R'+r.snapshot.revision,
      ...(r.reason?['Reviewer note on '+r.title+': '+r.reason]:[]),...r.snapshot.items.flatMap(g=>g.details.map(line=>r.title+' / '+g.name+' / '+line))]);
    const file=await renderPackage({pdfOnly:format==='pdf',sheets:rows.flatMap(r=>r.snapshot.sheets),holds,tolerance:gridToleranceMm,csv:{}});
    const name='WPR-'+project.name.replace(/[^A-Za-z0-9]+/g,'-').slice(0,60)+'-approved.'+(format==='pdf'?'pdf':'zip');
    return reply.header('Cache-Control','private, no-store').header('Content-Disposition','attachment; filename="'+name+'"')
      .type(format==='pdf'?'application/pdf':'application/zip').send(file.bytes);
  });
}
