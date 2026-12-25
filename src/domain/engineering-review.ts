import {drawingChecks} from "./drawing-checks.ts";
import {systems} from './trade-routing.ts';
import {trades,disciplines} from './architecture.ts';
import type {DraftPackage} from './trade-drawing.ts';
import {checkpointPasses,minimumAcceptancePoints} from './plan-acceptance.ts';
import type {coordinateVertical} from './vertical-services.ts';

export function engineeringReview(set:DraftPackage){
  const issues=new Map<string,Set<string>>();
  function add(group:string,detail:string){
    if(!issues.has(group))issues.set(group,new Set());
    issues.get(group)!.add(detail.trim());
  }
  if(!Number.isInteger(set.checked)||set.checked<minimumAcceptancePoints||!checkpointPasses(set.maxError))
    add('Measurements','Verify three independent dimensions within 2 mm.');
  for(const line of set.warning?.details??[])add('Measurements',line);
  if(set.recognition?.pending)add('Fixtures',set.recognition.pending+' symbols need identification.');
  if(set.design?.held)add('Fixtures',set.design.held+' design holds. Check coverage and proposed locations.');
  if(set.heldRooms||set.candidates||set.unassigned)
    add('Rooms','Review '+set.heldRooms+' rooms, '+set.candidates+' assignments and '+set.unassigned+' unassigned blocks.');
  if(set.coordination.incomplete)add('Coordination',set.coordination.reason??'Repeat the incomplete contact check.');
  for(const c of set.coordination.contacts)add('Coordination',c.key+' · '+c.paths.join(' / ')+' · '+(c.review??'Check clearance.'));
  const seen=new Set<string>();
  for(const [i,trade] of trades.entries()){
    const d=set.drawings[i],name=disciplines[i]??trade;
    if(!d||d.plan.trade!==trade||seen.has(d.plan.trade)){
      add(name,'Generate a unique drawing for this discipline.');continue;
    }
    seen.add(trade);
    const {plan,connections}=d;
    const traced=new Set(connections.terminals.map(t=>t.handle));
    const roots=new Set(connections.roots);
    const marks=set.recognizedMarks?.filter(m=>m.trade===trade&&(m.mode==='block'||m.design))??[];
    for(const mark of marks){
      for(const service of d.services){
        const id=service.id+' '+mark.handle;
        if(!systems[service.id]?.codes.includes(mark.code)||roots.has(id)||traced.has(id))continue;
        add(name,'Verify missing connection · '+id+' ('+mark.code+')');
      }
    }
    for(const t of connections.terminals)if(!t.linked)add(name,'Trace '+t.handle+' to its service source.');
    for(const handle of connections.outside)add(name,'Confirm routing scope for '+handle+'.');
    for(const c of plan.checks)add(name,c.service+' · '+c.from+' → '+c.to+' · '+c.need);
    for(const msg of plan.routing.holds)if(!msg.includes('plan conflicts. Verify elevations'))add(name,msg);
    const schedule=d.fire??d.electrical??d.mechanical;
    if(schedule)for(const row of schedule.rows)for(const check of row.checks)add(name,row.name+' · '+check);
    if(d.plumbing)for(const group of d.plumbing.groups)for(const row of group.rows)
      for(const check of row.checks)add(name,group.name+' · '+row.handle+' · '+check);
    if(!schedule&&!d.plumbing)add(name,'Confirm service sizing and coverage.');
    if(!connections.terminals.length)add(name,'Confirm fixture scope. No service terminals were traced.');
  }
  if(!set.schedule?.length)add('Sizing','Confirm room loads and sizing criteria.');
  for(const row of set.schedule??[]){
    const room=row.room&&row.room!==row.handle?row.room+' · '+row.handle:row.handle;
    if(!row.calculated&&!row.checks.length)add(row.trade,room+' · Verify room calculation inputs.');
    for(const check of row.checks)add(row.trade,room+' · '+check);
  }
 drawingChecks(set,add);
  const groups=groupReviewIssues(issues);
 const count=groups.reduce((sum,g)=>sum+g.details.length,0);
  const c=set.coordination;
  return {groups,count,summary:(c.attempts??0)+' routing trials · '+c.moved.length+' paths adjusted · '+count+' review items',
    next:groups[0]?.details[0]??'Check vertical continuity and independent measurements before sign-off.'};
}

type FloorResult={label:string;reason?:string;result?:{audit:ReturnType<typeof engineeringReview>};questions?:number;waiting?:number};
export function buildingReview(rows:FloorResult[],vertical?:ReturnType<typeof coordinateVertical>){
  const pending=new Set<string>();
  if(!rows.length)pending.add('Link the source floors and run generation.');
  for(const r of rows){
    const next=!r.result?r.reason??'Complete this floor.':r.result.audit.count?r.result.audit.next:
      r.questions?'Answer outstanding questions.':r.waiting?'Complete the pending review.':undefined;
    if(next)pending.add(r.label+' · '+next);
  }
  if(!vertical)pending.add('Run vertical coordination.');
  else{
    for(const check of vertical.checks)pending.add(check);
    for(const span of vertical.spans)for(const check of span.checks)
      pending.add(span.service+' · '+span.handles.join(' → ')+' · '+check);
    for(const hold of vertical.penetrations.holds)pending.add(hold);
    for(const r of vertical.penetrations.rows)if(r.decision?.state!=='accepted')
      pending.add(r.floor+' · '+r.service+' · Review '+r.kind.toLowerCase()+' at '+r.host);
    for(const hold of vertical.review.holds)pending.add(hold);
    if(vertical.review.proposals.length)pending.add('Review the proposed 3D paths and regenerate after applying.');
  }
  return {next:[...pending][0]??'Review independent checkpoints and submit the saved revisions for approval.',
    status:pending.size?'Engineering review · Action required':'Preliminary engineering review · Ready for human review'};
}

export function groupReviewIssues(issues:Map<string,Set<string>>){
 const all=new Map<string,Set<string>>();
 for(const [group,details] of issues){
 const i=trades.findIndex(t=>t===group);
 const name=disciplines[i]??group;
 for(const detail of details){
 const scope=all.get(detail)??new Set<string>();
 scope.add(name);all.set(detail,scope);
 }
 }
 const groups=new Map<string,string[]>();
 for(const [detail,scope] of all){
 const name=[...scope].join(' / ');
 const rows=groups.get(name)??[];
 rows.push(detail);groups.set(name,rows);
 }
 return [...groups].map(([name,details])=>({name,details}));
}
