import {createCanvas,loadImage} from '@napi-rs/canvas';
import {createHash} from 'node:crypto';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import type {SymbolInput} from '../../../src/domain/symbol-recognition.ts';
import type {PlanLine} from '../../../src/domain/plan-lines.ts';
import type {Geometry,XY} from '../../../src/domain/trade-drawing.ts';

export type Stroke=readonly [string,...PlanLine];
export type Scan=Geometry & {unclassified:SymbolInput};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
function add(g:Scan,point:XY,layer:string,name:string,image:string,source:'vector'|'raster',error:number|null){
  const data=g.unclassified;
  const same=(p:XY)=>Math.hypot(p.x-point.x,p.y-point.y)*g.mmPerPoint<=gridToleranceMm;
  if(g.marks.some(m=>m.mode==='block'&&same(m.point))||data.symbols.some(s=>same(s.point)))return;
  let kind=data.types.findIndex(t=>t.name===name&&t.layer===layer&&t.image===image);
  if(data.symbols.length>=2000||kind<0&&data.types.length>=96){data.overflow++;return}
  if(kind<0)kind=data.types.push({name,layer,image})-1;
  data.symbols.push({handle:source+'-'+digest([point,layer,image]),point,kind,source,error});
}

// Join only endpoints on one layer. The inferred center is eligible for review
// only when opposite endpoints independently support it within tolerance.
export function lineSymbols(g:Scan,lines:Stroke[]){
  const scale=g.mmPerPoint;
  const groups=new Map<string,Stroke[]>(),owners=new Map<string,string>();
  const key=(x:number,y:number,l:string)=>JSON.stringify([l,Math.round(x*scale*100),Math.round(y*scale*100)]);
  for(const line of lines){
    const [l,x,y,u,v]=line;
    const length=Math.hypot(x-u,y-v)*scale;
    if(!Number.isFinite(length)||length<.01||length>2200)continue;
    const a=key(x,y,l),b=key(u,v,l);
    let i=owners.get(a)??a,j=owners.get(b)??i;
    if((groups.get(i)?.length??0)<(groups.get(j)?.length??0))[i,j]=[j,i];
    const group=groups.get(i)??[];
    if(i!==j){
      for(const seg of groups.get(j)??[]){
        group.push(seg);
        owners.set(key(seg[1],seg[2],l),i);owners.set(key(seg[3],seg[4],l),i);
      }
      groups.delete(j);
    }
    group.push(line);groups.set(i,group);owners.set(a,i);owners.set(b,i);
  }
  // Bound thumbnail work on dense hatches and text-heavy sheets.
  let processed=0;
  for(const group of groups.values()){
    if(group.length<3||group.length>128)continue;
    const points=group.flatMap(([,x,y,u,v])=>[{x,y},{x:u,y:v}]);
    const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
    const left=Math.min(...xs),top=Math.min(...ys),w=Math.max(...xs)-left,h=Math.max(...ys)-top;
    const size=Math.max(w,h);
    if(Math.min(w,h)*scale<35||size*scale>2200||size>5*Math.min(w,h))continue;
    if(++processed>2000){g.unclassified.overflow++;continue}
    const center={x:left+w/2,y:top+h/2};
    const error=Math.max(...points.map(p=>Math.min(...points.map(q=>
      scale*Math.hypot(p.x+q.x-2*center.x,p.y+q.y-2*center.y)/2))));
    const canvas=createCanvas(128,128),ctx=canvas.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,128,128);ctx.lineWidth=2;
    const k=116/size;
    for(const [,x,y,u,v] of group){
      ctx.moveTo(64+(x-center.x)*k,64+(y-center.y)*k);
      ctx.lineTo(64+(u-center.x)*k,64+(v-center.y)*k);
    }
    ctx.stroke();
    add(g,center,group[0]![0],'Linework '+Math.round(w*scale)+' × '+Math.round(h*scale)+' mm',
      canvas.toBuffer('image/png').toString('base64'),'vector',error);
    canvas.width=1;
  }
}

// Raster components are visual evidence only. A rendered pixel cannot
// establish the accuracy of the original scan, even at a high zoom.
export async function rasterSymbols(g:Scan,png:Buffer,ratio:number,box:readonly number[]){
  const image=await loadImage(png),w=image.width,h=image.height;
  if(w*h>17000000)throw Error('Raster too large');
  const canvas=createCanvas(w,h),ctx=canvas.getContext('2d');
  ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,w,h).data;
  const ink=new Uint8Array(w*h),queue=new Int32Array(w*h);
  const [left=0,top=0,right=w,bottom=h]=box;
  for(let y=Math.max(1,Math.ceil(top));y<Math.min(h-1,bottom);y++)
    for(let x=Math.max(1,Math.ceil(left));x<Math.min(w-1,right);x++){
      const i=y*w+x;
      if(pixels[i*4]!+pixels[i*4+1]!+pixels[i*4+2]!<540)ink[i]=1;
    }
  const thumb=createCanvas(128,128),pen=thumb.getContext('2d');
  const offsets=[-w-1,-w,-w+1,-1,1,w-1,w,w+1];
  let processed=0;
  for(let i=0;i<ink.length;i++){
    if(!ink[i])continue;
    let a=w,b=h,c=0,d=0,n=1;
    queue[0]=i;ink[i]=0;
    for(let j=0;j<n;j++){
      const p=queue[j]!,x=p%w,y=Math.floor(p/w);
      a=Math.min(a,x);b=Math.min(b,y);c=Math.max(c,x);d=Math.max(d,y);
      for(const offset of offsets)if(ink[p+offset]){ink[p+offset]=0;queue[n++]=p+offset}
    }
    const largest=Math.max(c-a,d-b),smallest=Math.min(c-a,d-b);
    if(n<22||smallest<5||largest>4*smallest||largest*g.mmPerPoint/ratio>2200||
      smallest*g.mmPerPoint/ratio<35||a<=left+1||b<=top+1||c>=right-2||d>=bottom-2)continue;
    if(++processed>2000){g.unclassified.overflow++;continue}
    const x=(a+c+1)/2,y=(b+d+1)/2;
    if(g.unclassified.symbols.some(s=>Math.abs(s.point.x*ratio-x)<=largest/2+1&&Math.abs(s.point.y*ratio-y)<=largest/2+1))continue;
    const size=largest+6;
    if(x-size/2<left||y-size/2<top||x+size/2>right||y+size/2>bottom)continue;
    pen.fillStyle='white';pen.fillRect(0,0,128,128);
    pen.drawImage(canvas,x-size/2,y-size/2,size,size,0,0,128,128);
    add(g,{x:x/ratio,y:y/ratio},'PDF raster','Scanned symbol',thumb.toBuffer('image/png').toString('base64'),'raster',null);
  }
  canvas.width=1;
}
