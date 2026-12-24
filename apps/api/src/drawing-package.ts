import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {RequestError} from './accounts.ts';

let busy=false;
export async function renderPackage(input:{pdfOnly:boolean;sheets:unknown[];holds:string[];tolerance:number;csv:Record<string,string>}){
  if(busy)throw new RequestError(409,'Another drawing export is running. Retry shortly.');
  busy=true;
  let folder:string|undefined;
  try{
    folder=await mkdtemp(join(tmpdir(),'wpr-package-'));
    await writeFile(join(folder,'input.json'),JSON.stringify(input),{mode:0o600});
    await promisify(execFile)(process.env.WPR_CAD_PYTHON||'python3',[resolve('apps/api/src/drawing-package.py')],{
      cwd:folder,timeout:240000,maxBuffer:1048576,env:{...process.env,MPLCONFIGDIR:folder}
    });
    return {bytes:await readFile(join(folder,input.pdfOnly?'drawing.pdf':'drawing.zip')),
      count:input.pdfOnly?0:Number(await readFile(join(folder,'count'),'utf8'))};
  }catch{
    throw new RequestError(503,'The drawing exporter could not finish. Check the CAD runtime and retry.');
  }finally{
    busy=false;
    if(folder)await rm(folder,{recursive:true,force:true});
  }
}