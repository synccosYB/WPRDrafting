import {ApiError} from './api.ts';
import type {DraftPackage} from '../../../src/domain/trade-drawing.ts';

// Both launchers request the same source-scoped, checkpointed stages.
// Keep the request identity stable over transient network failures.
export async function generateView(path:string,source:string,version:number,viewport:string,signal:AbortSignal,progress?:(stages:boolean[])=>void,recognize=false){
  const body=JSON.stringify({requestId:crypto.randomUUID(),source,version,viewport,recognize});
  for(let n=0;;n++){
    signal.throwIfAborted();
    try{
      const response=await fetch('/api'+path+'/generate',{
        method:'POST',signal,headers:{'Content-Type':'application/json','X-WPR-Request':'1',Accept:'application/x-ndjson'},body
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
        if(part.done)throw Error('Connection interrupted. Resume drafting.');
        pending+=part.value;
        let end=pending.indexOf('\n');
        while(end!==-1){
          const event=JSON.parse(pending.slice(0,end)) as {result?:DraftPackage;error?:string;status?:number;stages?:boolean[]};
          pending=pending.slice(end+1);
          if(event.error)throw new ApiError(event.status??500,event.error);
          if(event.stages&&!signal.aborted)progress?.(event.stages);
          if(event.result)return event.result;
          end=pending.indexOf('\n');
        }
      }
    }catch(e){
      if(signal.aborted||n>=3||(e instanceof ApiError&&e.status<500))throw e;
      await new Promise<void>(resolve=>window.setTimeout(resolve,1500*2**n));
    }
  }
}
