import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from './db.ts';
import { customerCharge } from './ai-pricing.ts';

// OpenAI tracking ID, never the bearer credential. No caller-supplied key selection.
export const wprKey = 'key_opnjXbxPz05HSyVf';
export const connectionKey = 'key_DqAabyGxGqzylupC';
const day = 86400;
// Retired WPR credentials remain in the daily ledger for reporting only.
const firstDay = Date.UTC(2026,11,22)/1000;
export const activeKey = 'key_pzg3QvpIn4FBor04';
const count=z.number().int().nonnegative();
const page=z.object({
  data:z.array(z.object({start_time:count,end_time:count,results:z.array(z.unknown())})),
  has_more:z.boolean(),next_page:z.string().nullish()
});
const cost=z.object({api_key_id:z.string(),amount:z.object({currency:z.literal('usd'),value:z.number().finite()})});
const tokens=z.object({api_key_id:z.string(),input_tokens:count,output_tokens:count,num_model_requests:count});
type Daily={start:number;nano:number;inputs:number;outputs:number;requests:number;reported:boolean};
type Fetch=typeof fetch;

export async function readKeyDays(secret:string,start:number,end:number,kind:'costs'|'usage/completions',request:Fetch=fetch,key:string=activeKey){
  const days=new Map<number,Daily>();
  const cursors=new Set<string>();
  const url=new URL('https://api.openai.com/v1/organization/'+kind);
  // Costs are reported in whole UTC days. Keep usage and the sync timestamp at the actual cutoff.
  url.search=new URLSearchParams({start_time:String(start),end_time:String(kind==='costs'?Math.ceil(end/day)*day:end),bucket_width:'1d',
    api_key_ids:key,group_by:'api_key_id',limit:'30'}).toString();
  const signal=AbortSignal.timeout(20000);
  for(;;){
    const response=await request(url,{headers:{Authorization:'Bearer '+secret},redirect:'error',signal});
    if(!response.ok)throw new Error('HTTP '+response.status);
    const parsed=page.parse(await response.json());
    for(const b of parsed.data){
      if(b.start_time<start||b.start_time>=end||b.start_time%day!==0||b.end_time<=b.start_time||
        b.end_time>b.start_time+day||days.has(b.start_time))throw new Error('Invalid bucket');
      const row={start:b.start_time,nano:0,inputs:0,outputs:0,requests:0,reported:b.results.length>0};
      for(const item of b.results){
        if(kind==='costs'){
          const record=cost.parse(item);
          if(record.api_key_id!==key)throw new Error('Wrong key');
          const amount=record.amount.value;
          row.nano+=Math.round(amount*1e9);
          if(!Number.isSafeInteger(row.nano))throw new Error('Invalid amount');
        }else{
          const t=tokens.parse(item);
          if(t.api_key_id!==key)throw new Error('Wrong key');
          row.inputs+=t.input_tokens;row.outputs+=t.output_tokens;row.requests+=t.num_model_requests;
        }
      }
      days.set(row.start,row);
    }
    if(!parsed.has_more)break;
    if(!parsed.next_page||cursors.has(parsed.next_page)||cursors.size>=20)throw new Error('Invalid cursor');
    cursors.add(parsed.next_page);
    url.searchParams.set('page',parsed.next_page);
  }
  return days;
}

export async function reconcileKey(db:Database,secret=process.env.NODE_ENV==='test'||process.env.NODE_TEST_CONTEXT?undefined:process.env.OPENAI_ADMIN_KEY?.trim(),request:Fetch=fetch,now=Date.now()){
  const end=Math.floor(now/1000);
  if(!secret||end<=firstDay)return;
  await syncSource(db,secret,request,end,activeKey,firstDay);
}

async function syncSource(db:Database,secret:string,request:Fetch,end:number,key:string,from:number){
  const lease=randomUUID();
  const lock=await db.execute<{initial:boolean}>(sql`
    insert into ai_key_sync(key_id,lease,due) values(${key},${lease},now()+interval '2 minutes')
    on conflict(key_id) do update set lease=excluded.lease,due=excluded.due
    where ai_key_sync.due<=now() returning synced_at is null as initial`);
  if(!lock.rows.length)return;
  try{
    const start=lock.rows[0]!.initial?from:Math.max(from,(Math.floor(end/day)-89)*day);
    const [costs,usage]=await Promise.all([readKeyDays(secret,start,end,'costs',request,key),
      readKeyDays(secret,start,end,'usage/completions',request,key).catch(()=>null)]);
    const rows=[...costs.values()].filter(d=>d.reported).map(d=>{
      const u=usage?.get(d.start);
      return {day_start:d.start,cost_nano:d.nano,inputs:u?.inputs??null,outputs:u?.outputs??null,requests:u?.requests??null};
    });
    if(!rows.length&&lock.rows[0]!.initial&&(!costs.size||[...(usage?.values()??[])].some(u=>u.requests>0)))throw new Error('Empty history');
    await db.transaction(async tx=>{
      const saved=await tx.execute(sql`update ai_key_sync set synced_at=to_timestamp(${end}),lease=null,
        issue=${usage?null:'Token report unavailable'},due=now()+interval '1 hour'
        where key_id=${key} and lease=${lease} returning key_id`);
      if(!saved.rows.length)return;
      // Replace a day's provider total, including downward corrections. Never add it to local jobs.
      await tx.execute(sql`insert into ai_key_daily(key_id,day_start,cost_nano,inputs,outputs,requests)
        select ${key},r.* from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        as r(day_start bigint,cost_nano bigint,inputs bigint,outputs bigint,requests bigint)
        on conflict(key_id,day_start) do update set cost_nano=excluded.cost_nano,
          inputs=coalesce(excluded.inputs,ai_key_daily.inputs),outputs=coalesce(excluded.outputs,ai_key_daily.outputs),
          requests=coalesce(excluded.requests,ai_key_daily.requests)`);
    });
  }catch(error){
    const message=error instanceof Error&&/^HTTP [0-9]{3}$/.test(error.message)?error.message:'Report incomplete or unavailable';
    await db.execute(sql`update ai_key_sync set issue=${message},lease=null,due=now()+interval '5 minutes'
      where key_id=${key} and lease=${lease}`);
  }
}

type Reader=Pick<Database,'execute'>;
export async function keyReport(db:Reader){
  const {rows}=await db.execute<{newcost:string|null;newdate:string|null;synced:string|null;issue:string|null;total:string;inputs:string|null;outputs:string|null;requests:string|null}>(sql`
    select sum(d.cost_nano) filter(where s.key_id in (${connectionKey},${activeKey}))::text as newcost,
      max(s.synced_at) filter(where s.key_id in (${connectionKey},${activeKey}))::text as newdate,
      max(s.synced_at)::text as synced,
      max(s.issue) filter(where s.key_id=${activeKey}) as issue,sum(d.cost_nano)::text as total,
      sum(d.inputs)::text as inputs,sum(d.outputs)::text as outputs,sum(d.requests)::text as requests
    from ai_key_sync s left join ai_key_daily d on d.key_id=s.key_id
    where s.key_id in (${wprKey},${connectionKey},${activeKey})`);
  const r=rows[0];
  const nano=Number(r?.total??0);
  if(!Number.isSafeInteger(nano)||nano<0)throw new Error('Invalid provider total');
  return {connectionCost:Number(r?.newcost??0),connectionSync:r?.newdate??null,synced:r?.synced??null,issue:r?.issue??null,cost:nano,charge:customerCharge(nano),
    inputs:r?.inputs==null?null:Number(r.inputs),outputs:r?.outputs==null?null:Number(r.outputs),
    requests:r?.requests==null?null:Number(r.requests)};
}
