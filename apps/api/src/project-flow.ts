import {and,asc,eq,sql} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {architectural,disciplines,trades,type Sheet} from '../../../src/domain/architecture.ts';
import type {FlowDraft,FlowFacts} from '../../../src/domain/project-flow.ts';
import {readInput,RequestError,requireUser,uuid} from './accounts.ts';
import type {Database} from './db.ts';
import {approvers} from './generated-review.ts';
import {draftRuns,floors,generatedDecisions as decisions,generatedSubmissions as submissions,planFiles,planSets,planSheets,projects} from './schema.ts';
import {projectVisibility} from './workspace.ts';

/** Name saved drawings after their floor when the sheet shows exactly one. */
const title=(row:{floor:string|null;number:string|null;floors:string[]|null;views:number;viewport:string})=>{
  const names=row.floors??[];
  if(row.views===1&&names.length===1)return names[0]!;
  const sheet=row.floor||names.join(', ')||row.number||'Unnamed plan';
  return row.views>1?sheet+' · '+row.viewport:sheet;
};

export function registerProjectFlow(app:FastifyInstance,db:Database){
  const saved={sheetId:draftRuns.sheetId,viewport:draftRuns.viewport,floor:planSheets.floorRange,number:planSheets.sheetNumber,
    floors:sql<string[]|null>`(select array_agg(${floors.name} order by ${floors.name}) from ${floors} where ${floors.sourcePageId}=${planSheets.id})`,
    views:sql<number>`(select count(*)::int from draft_runs v where v.sheet_id=${planSheets.id})`};

  /** What each visible project still needs. The project list and every project page read the same facts. */
  app.get('/api/project-flow',async (request):Promise<FlowFacts[]>=>{
    const actor=await requireUser(db,request);
    const {project}=readInput(z.object({project:uuid.optional()}),request.query);
    const scope=and(projectVisibility(db,actor),project?eq(projects.id,project):undefined);
    const [visible,plans,sheets,drafts]=await Promise.all([
      db.select({id:projects.id}).from(projects).where(scope),
      db.select({projectId:planSets.projectId,id:planSets.id,name:planFiles.name}).from(planSets)
        .innerJoin(projects,eq(projects.id,planSets.projectId)).innerJoin(planFiles,eq(planFiles.id,planSets.fileId)).where(scope).orderBy(asc(planSets.createdAt)),
      // The same sheets that generation reads. Leave the large CAD record in the database.
      db.select({projectId:planSets.projectId,id:planSheets.id,setId:planSets.id,number:planSheets.sheetNumber,floor:planSheets.floorRange,
        reviewed:planSheets.reviewedAt,purpose:planSheets.purpose,page:planSheets.page,sha:planFiles.dwgSha256,name:planFiles.name,
        layout:sql<string|null>`${planFiles.cadSheets}->(${planSheets.page}-1)->>'layout'`}).from(planSheets)
        .innerJoin(planSets,eq(planSets.id,planSheets.planSetId)).innerJoin(projects,eq(projects.id,planSets.projectId))
        .innerJoin(planFiles,eq(planFiles.id,planSets.fileId))
        .where(and(scope,eq(planSheets.excludedFromDrafting,false),eq(planSheets.purpose,'floor_plan'),sql`${planFiles.dwgSha256} is not null`))
        .orderBy(asc(planSheets.sheetNumber),asc(planSheets.id)),
      db.select({...saved,projectId:planSets.projectId,submissionId:submissions.id,decision:decisions.decision,
        // A withheld sheet is saved as null. Leave the large drawings in the database.
        trades:sql<string[]>`array(select s->'plan'->>'trade' from jsonb_array_elements(${draftRuns.stages}) s where s->'plan'->>'trade' is not null)`}).from(draftRuns)
        .innerJoin(planSheets,eq(planSheets.id,draftRuns.sheetId)).innerJoin(planSets,eq(planSets.id,planSheets.planSetId))
        .innerJoin(projects,eq(projects.id,planSets.projectId))
        .leftJoin(submissions,and(eq(submissions.sheetId,draftRuns.sheetId),eq(submissions.viewport,draftRuns.viewport),eq(submissions.fingerprint,draftRuns.fingerprint),
          // Only the latest time these drawings were sent counts.
          sql`not exists(select 1 from generated_submissions later where later.sheet_id=${submissions.sheetId} and later.viewport=${submissions.viewport}
            and later.fingerprint=${submissions.fingerprint} and later.attempt>${submissions.attempt})`))
        .leftJoin(decisions,eq(decisions.submissionId,submissions.id))
        .where(and(scope,eq(planSheets.excludedFromDrafting,false))).orderBy(asc(planSheets.sheetNumber),asc(draftRuns.viewport)),
    ]);
    const facts=new Map<string,FlowFacts>(visible.map(p=>[p.id,{projectId:p.id,plans:[],sheets:[],drafts:[]}]));
    for(const {projectId,...plan} of plans)facts.get(projectId)?.plans.push(plan);
    for(const r of sheets)if(r.layout&&r.sha&&architectural(r.number,r.name,r.sha,r.purpose,!!r.reviewed)){
      const sheet:Sheet={id:r.id,setId:r.setId,number:r.number||r.layout,floor:r.floor||'Floor unresolved',layout:r.layout,sha:r.sha,page:r.page,confirmedFloor:r.reviewed?r.floor:null};
      facts.get(r.projectId)?.sheets.push(sheet);
    }
    for(const r of drafts){
      const draft:FlowDraft={sheetId:r.sheetId,viewport:r.viewport,title:title(r),trades:r.trades,submissionId:r.submissionId,
        status:r.submissionId?r.decision??'submitted':'draft'};
      facts.get(r.projectId)?.drafts.push(draft);
    }
    return [...facts.values()];
  });

  /** The saved sheets of one generated floor, exactly as generation left them. */
  app.get('/api/projects/:projectId/drafts/:sheetId',async (request,reply)=>{
    const actor=await requireUser(db,request);
    const {projectId,sheetId}=readInput(z.object({projectId:uuid,sheetId:uuid}),request.params);
    const {viewport}=readInput(z.object({viewport:z.string().min(1).max(256)}),request.query);
    const [row]=await db.select({...saved,stages:draftRuns.stages}).from(draftRuns)
      .innerJoin(planSheets,eq(planSheets.id,draftRuns.sheetId)).innerJoin(planSets,eq(planSets.id,planSheets.planSetId))
      .innerJoin(projects,eq(projects.id,planSets.projectId))
      .where(and(eq(projects.id,projectId),eq(draftRuns.sheetId,sheetId),eq(draftRuns.viewport,viewport),projectVisibility(db,actor)));
    if(!row)throw new RequestError(404,'No generated drawings are saved for this floor.');
    reply.header('Cache-Control','private, no-store');
    return {title:title(row),number:row.number,approvers:await approvers(db,projectId,actor.id),sheets:row.stages.flatMap(s=>s?[{id:s.plan.sheetId,trade:s.plan.trade,svg:s.plan.svg}]:[]),
      missing:disciplines.filter((_,i)=>!row.stages.some(s=>s?.plan.trade===trades[i]))};
  });
}
