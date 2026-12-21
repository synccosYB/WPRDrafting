export type PollEvent = {phase:'activation-cleanup'|'validation-queue'; failures:number; retryMs:number; code:string};

function fault(error:unknown){
  for(let depth=0;depth<4&&error instanceof Error;depth++){
    const code='code' in error?String(error.code):'';
    if(/^(?:[A-Z0-9]{5}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND)$/.test(code))return code;
    if(/timeout|timed out/i.test(error.message))return 'TIMEOUT';
    error=error.cause;
  }
  return 'UNKNOWN';
}

// One awaited operation at a time. Never replay an ambiguous claim manually.
// A committed claim remains protected by its lease and fencing token.
export function validationPoll(cleanup:()=>Promise<unknown>,run:()=>Promise<unknown>,report:(event:PollEvent)=>void){
  let initialized=false,failures=0;
  return async()=>{
    try{
      if(!initialized){await cleanup();initialized=true;}
      await run();
      if(failures)report({phase:'validation-queue',code:'RECOVERED',failures,retryMs:0});
      failures=0;
      return 2500;
    }catch(error){
      const code=fault(error);
      failures++;
      const retryMs=Math.min(30000,2500*2**Math.min(failures-1,4));
      report({phase:initialized?'validation-queue':'activation-cleanup',code,failures,retryMs});
      return retryMs;
    }
  };
}
