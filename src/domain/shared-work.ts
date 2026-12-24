// Keep pending work shared. Retain at most capacity completed values, by recency.
export function sharedWork<T>(capacity=0,ttl=0,clock=Date.now){
 const pending=new Map<string,Promise<T>>();
 const ready=new Map<string,{until:number;value:T}>();
 return (key:string,load:()=>Promise<T>):Promise<T>=>{
 const now=clock();
 for(const [id,row] of ready)if(row.until<=now)ready.delete(id);
 const hit=ready.get(key);
 if(hit){ready.delete(key);ready.set(key,hit);return Promise.resolve(hit.value)}
 const existing=pending.get(key);
 if(existing)return existing;
 const work=Promise.resolve().then(load).then(value=>{
 if(capacity>0&&ttl>0){
 ready.set(key,{value,until:clock()+ttl});
 while(ready.size>capacity)ready.delete(ready.keys().next().value!);
 }
 return value;
 }).finally(()=>pending.delete(key));
 pending.set(key,work);
 return work;
 };
}
