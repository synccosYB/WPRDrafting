import type {PlanStorage} from './plan-storage.ts';

export function pulse(now=Date.now){
 let last:number|undefined;
 let failed=false;
 return {
   record(ok:boolean){failed=!ok;if(ok)last=now()},
   status(){return failed?'unavailable':last===undefined?'starting':now()-last>180000?'stale':'ready'}
 };
}
export function storageProbe(storage?:PlanStorage){
 let pending:Promise<string>|undefined,expires=0;
 return async()=>{
   if(!storage)return 'disabled';
   if(!pending||Date.now()>expires){
     expires=Infinity;
     // A clean 404 is a successful read of an unused key. Never open a project file.
     pending=Promise.resolve().then(()=>storage.read('health/readiness-probe')).then(
       ()=>{expires=Date.now()+15000;return 'ready'},
       ()=>{expires=Date.now()+2500;return 'unavailable'});
   }
   let timer:ReturnType<typeof setTimeout>|undefined;
   try{return await Promise.race([pending,new Promise<string>(resolve=>{
     timer=setTimeout(()=>{expires=Math.min(expires,Date.now()+15000);resolve('unavailable')},3000);
   })])}finally{clearTimeout(timer)}
 };
}
export async function connectAtStartup<T>(connect:()=>Promise<T>,wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))){
 for(let attempt=0;;attempt++){
   try{return await connect()}catch(e){
     if(attempt>=2||!(e instanceof Error)||!/timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|connection terminated/i.test(e.message))throw e;
     console.warn('Database startup connection interrupted. Retrying before migrations.');
     await wait(500*2**attempt);
   }
 }
}
