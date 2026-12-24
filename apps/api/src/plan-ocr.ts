import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {renderPlanPage} from './plan-pdf.ts';
import {millimetres,type Annotation} from '../../../src/domain/plan-measurements.ts';

const execute=promisify(execFile);
type Word={text:string;confidence:number;left:number;top:number;right:number;bottom:number};
function lines(tsv:string){
  const groups=new Map<string,Word[]>();
  for(const row of tsv.split(/\r?\n/)){
    const c=row.split('\t');
    if(c[0]!=='5'||!c[11]?.trim())continue;
    const [left,top,w,h,confidence]=c.slice(6,11).map(Number) as [number,number,number,number,number];
    if(![left,top,w,h,confidence].every(Number.isFinite)||w<=0||h<=0)continue;
    const key=c.slice(1,5).join('/');
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push({text:c[11].trim(),confidence,left,top,right:left+w,bottom:top+h});
  }
  return groups;
}

let active=false;
export async function scanRaster(bytes:Buffer,page:number,width:number,height:number,
  inside:(x:number,y:number)=>boolean){
  if(active)throw new Error('OCR busy');
  active=true;
  let dir:string|undefined;
  try{
    dir=await mkdtemp(join(tmpdir(),'wpr-ocr-'));
    const path=join(dir,'sheet.png');
    const png=await renderPlanPage(bytes,page,4608);
    await writeFile(path,png,{mode:0o600});
    const {stdout}=await execute('tesseract',[path,'stdout','-l','eng','--psm','11','tsv'],{
      encoding:'utf8',timeout:45000,maxBuffer:6*1024*1024,env:{...process.env,OMP_THREAD_LIMIT:'1'}
    });
    const image=await loadImage(png);
    const scale=Math.max(width,height)/4608;
    const notes:Annotation[]=[];
    let previews=0;
    for(const words of lines(stdout).values()){
      if(words.length>40)continue;
      const text=words.map(w=>w.text).join(' ');
      if(text.length>200||(!/\b(?:FFE|FINISHED FLOOR|PAD(?:DING)?|Z\s*#?\d+|TOS|SLAB|CEILING|CLG|BEAM)\b/i.test(text)&&millimetres(text)===null))continue;
      const l=Math.min(...words.map(w=>w.left)),r=Math.max(...words.map(w=>w.right));
      const t=Math.min(...words.map(w=>w.top)),b=Math.max(...words.map(w=>w.bottom));
      if(!inside(l*scale,t*scale)||!inside(r*scale,b*scale))continue;
      const confidence=Math.floor(Math.min(...words.map(w=>w.confidence)));
      const note:Annotation={text,ref:'OCR '+l+','+t,x:(l+r)*scale/2,y:(t+b)*scale/2,confidence};
      if(previews<60){
        const size=Math.min(1,440/(r-l),80/(b-t));
        const crop=createCanvas(Math.ceil((r-l)*size),Math.ceil((b-t)*size));
        crop.getContext('2d').drawImage(image,l,t,r-l,b-t,0,0,crop.width,crop.height);
        note.preview=crop.toBuffer('image/png').toString('base64');
        previews++;
      }
      notes.push(note);
      if(notes.length>=500)break;
    }
    return notes;
  }finally{
    active=false;
    if(dir)await rm(dir,{recursive:true,force:true});
  }
}