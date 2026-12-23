import {api,ApiError} from './api.ts';
import type {DraftPackage} from '../../../src/domain/trade-drawing.ts';

// Both launchers request the same source-scoped, checkpointed stages.
// Keep the request identity stable over transient network failures.
export async function generateView(path:string,source:string,version:number,viewport:string,signal:AbortSignal){
  const body=JSON.stringify({requestId:crypto.randomUUID(),source,version,viewport});
  for(let n=0;;n++){
    signal.throwIfAborted();
    try{
      return await api<DraftPackage>(path+'/generate',{
        method:'POST',signal,headers:{'Content-Type':'application/json','X-WPR-Request':'1'},body
      });
    }catch(e){
      if(signal.aborted||n>=3||(e instanceof ApiError&&e.status<500))throw e;
      await new Promise<void>(resolve=>window.setTimeout(resolve,1500*2**n));
    }
  }
}
