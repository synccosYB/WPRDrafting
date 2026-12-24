import {ApiError} from './api.ts';
import type {DraftPackage} from '../../../src/domain/trade-drawing.ts';

// Both launchers request the same source-scoped, checkpointed stages.
// Keep the request identity stable over transient network failures.
export const drawingsSaved='wpr:drawings-saved';
export type Notice=(message:string)=>void;
export async function recover<T>(signal:AbortSignal,notice:Notice,work:(attempt:AbortSignal)=>Promise<T>):Promise<T>{
  for(let n=0;;n++){
    signal.throwIfAborted();
    try{
      return await work(AbortSignal.any([signal,AbortSignal.timeout(240000)]));
    }catch(e){
      if(signal.aborted||n>=4||(e instanceof ApiError&&e.status<500&&![408,429].includes(e.status)))throw e;
      const delay=2**(n+1);
      notice('Temporary interruption · retry '+(n+1)+' of 4 in '+delay+'s · saved stages will be reused');
      await new Promise<void>((resolve,reject)=>{
        const stop=()=>{clearTimeout(timer);reject(signal.reason)};
        const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve()},delay*1000);
        signal.addEventListener('abort',stop,{once:true});
      });
    }
  }
}
export async function generateView(path:string,source:string,version:number,viewport:string,signal:AbortSignal,progress?:(stages:boolean[])=>void,notice:Notice=()=>{},recognize=false){
  const body=JSON.stringify({requestId:crypto.randomUUID(),source,version,viewport,recognize});
  const set=await recover(signal,notice,async attempt=>{
      notice('Connecting to the drawing service…');
      const response=await fetch('/api'+path+'/generate',{
        method:'POST',signal:attempt,headers:{'Content-Type':'application/json','X-WPR-Request':'1',Accept:'application/x-ndjson'},body
      });
      if(!response.ok){
        const detail=await response.json().catch(()=>({}));
        throw new ApiError(response.status,detail.message||'Unable to generate this view.');
      }
      if(!response.headers.get('content-type')?.includes('application/x-ndjson'))return await response.json() as DraftPackage;
      const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let pending='';
      for(;;){
        const part=await reader.read();
        if(part.done)throw Error('Connection interrupted. Saved stages are available.');
        pending+=part.value;
        let end=pending.indexOf('\n');
        while(end!==-1){
          const event=JSON.parse(pending.slice(0,end)) as {phase?:string;seconds?:number;result?:DraftPackage;error?:string;status?:number;stages?:boolean[]};
          pending=pending.slice(end+1);
          if(event.phase&&!signal.aborted)notice(event.phase+(event.seconds?' · '+event.seconds+'s':''));
          if(event.error)throw new ApiError(event.status??500,event.error);
          if(event.stages&&!signal.aborted)progress?.(event.stages);
          if(event.result)return event.result;
          end=pending.indexOf('\n');
        }
      }
  });
  // The project bar shows what comes next, so tell it that this floor is saved.
  window.dispatchEvent(new Event(drawingsSaved));
  return set;
}
