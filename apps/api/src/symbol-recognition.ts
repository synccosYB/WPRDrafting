import {randomUUID,createHash} from 'node:crypto';
import {and,desc,eq} from 'drizzle-orm';
import {reconcileSymbols,symbolCatalog,type SymbolInput} from '../../../src/domain/symbol-recognition.ts';
import type {Geometry} from '../../../src/domain/trade-drawing.ts';
import type {Database} from './db.ts';
import {coordinationAiRuns as runs,coordinationAiResults as results,symbolReviews as reviews} from './schema.ts';
import {symbolSchema,type AdvisoryUsage,type CoordinationAdvisor,type SymbolAdvice} from './coordination-advisor.ts';
import {customerCharge} from './ai-pricing.ts';

const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Context={actorId:string;projectId:string;sheetId:string;sha:string;allow:boolean;advisor?:CoordinationAdvisor};
export async function recognize(db:Database,g:Geometry & {viewport?:string;unclassified?:SymbolInput},ctx:Context){
  const data=g.unclassified;
  delete g.unclassified;
  if(!data||!g.viewport||(!data.symbols.length&&!data.overflow))return;
  const {projectId,sheetId,actorId,advisor}=ctx,viewport=g.viewport;
  // Keep existing insert decisions stable when additional linework is discovered.
  const inserts=data.symbols.filter(s=>!s.source);
  const count=inserts.reduce((n,s)=>Math.max(n,s.kind+1),0);
  const pin=digest([ctx.sha,g.layout,viewport,g.mmPerPoint,inserts,data.types.slice(0,count).map(t=>[t.name,t.layer])]);
  const decisions=await db.selectDistinctOn([reviews.handle],{handle:reviews.handle,version:reviews.version,code:reviews.code})
    .from(reviews).where(and(eq(reviews.sheetId,sheetId),eq(reviews.viewport,viewport),eq(reviews.source,pin)))
    .orderBy(reviews.handle,desc(reviews.version));
  // Reuse paid classifications for the same exact dictionary within a project.
  // Native coordinates and individual review decisions never cross viewports.
  const candidatePin=digest([symbolCatalog,data.types]);
  const fingerprint='symbols:'+digest(['v1',candidatePin]);
  const lookup=async()=>{
    const [row]=await db.select({id:runs.id,advice:results.advice,status:results.status}).from(runs)
      .leftJoin(results,eq(results.runId,runs.id)).where(and(eq(runs.projectId,projectId),eq(runs.fingerprint,fingerprint)));
    return row;
  };
  let row=await lookup();
  if(!row&&ctx.allow&&advisor?.classify&&data.types.length&&decisions.length<data.symbols.length){
    const [reserved]=await db.insert(runs).values({projectId,actorId,requestId:randomUUID(),fingerprint,
      sourcePin:pin,candidatePin,baseVersion:0,model:advisor.model,prompt:'Recognize unmatched drawing symbols'}).onConflictDoNothing().returning();
    if(reserved){
      let usage:AdvisoryUsage|undefined,advice:SymbolAdvice|null=null;
      try{
        const response=await advisor.classify(data.types,symbolCatalog,AbortSignal.timeout(150000));
        usage=response.usage;
        const parsed=symbolSchema.parse(response.output);
        const ids=new Set(parsed.items.map(item=>item.id));
        if(parsed.items.length===data.types.length&&data.types.every((_,i)=>ids.has(String(i)))&&
          parsed.items.every(item=>item.certainty==='unknown'?item.code==='UNKNOWN':Object.hasOwn(symbolCatalog,item.code)))
          advice=parsed;
      }catch{/* Fail closed. Preserve known usage and avoid an automatic paid retry. */}
      await db.insert(results).values({runId:reserved.id,status:advice?'succeeded':'failed',advice,
        providerRequestId:usage?.providerRequestId,inputTokens:usage?.inputTokens,outputTokens:usage?.outputTokens,
        providerCostNanoUsd:usage?.providerCostNanoUsd,
        chargeNanoUsd:usage?.providerCostNanoUsd==null?null:customerCharge(usage.providerCostNanoUsd)});
    }
    row=await lookup();
  }
  const advice=row?.advice;
  const state=row?(row.status??'running'):advisor?.classify?'available':'unavailable';
  return reconcileSymbols(g,data,advice&&'items' in advice?advice.items:[],decisions,pin,state);
}
