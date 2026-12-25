import {gridToleranceMm} from './grid-alignment.ts';
import type {XY} from './trade-drawing.ts';

export type DimensionRun={a:XY;b:XY;service:string;lengthMm:number;held:boolean};
export type SheetRoom={name:string;point:XY};
export type SheetContext={/** Printed on the sheet above its header. */warning?:string;viewport:string;title:string;rooms:SheetRoom[]};
type Box={x:number;y:number;w:number;h:number};
type Writer={
  line:(a:XY,b:XY,layer:string)=>string;
  note:(p:XY,text:string,size:number,layer:string)=>void;
  escape:(s:string)=>string;
};
export function sheetAnnotations(trade:string,runs:DimensionRun[],rooms:SheetRoom[],scale:number,
  obstacles:XY[],bounds:Box,writer:Writer){
  const {line,note,escape}=writer;
  const occupied=new Map<string,Box[]>();
  const graphics:string[]=[];
  const cell=48;
  function keys(b:Box){
    const list:string[]=[];
    if(![b.x,b.y,b.w,b.h].every(v=>Number.isFinite(v)&&Math.abs(v)<1e12))return list;
    for(let x=Math.floor(b.x/cell);x<=Math.floor((b.x+b.w)/cell);x++)
      for(let y=Math.floor(b.y/cell);y<=Math.floor((b.y+b.h)/cell);y++)list.push(x+'/'+y);
    return list;
  }
  function reserve(b:Box){
    for(const k of keys(b)){
      const boxes=occupied.get(k)??[];
      boxes.push(b);occupied.set(k,boxes);
    }
  }
  function free(b:Box){
    return b.x>=bounds.x&&b.y>=bounds.y&&b.x+b.w<=bounds.x+bounds.w&&b.y+b.h<=bounds.y+bounds.h&&
      !keys(b).some(k=>occupied.get(k)?.some(o=>b.x<o.x+o.w&&b.x+b.w>o.x&&b.y<o.y+o.h&&b.y+b.h>o.y));
  }
  for(const p of obstacles)reserve({x:p.x-8,y:p.y-12,w:56,h:22});
  function label(p:XY,value:string,layer:string,color:string,leader:boolean){
    const w=value.length*4.2+6,h=10;
    for(const [dx,dy] of (leader?[[0,-14],[0,14],[w/2+8,0],[-w/2-8,0],[0,-26],[0,26]]:[[0,0],[0,-10],[0,10]]) as [number,number][]){
      const box={x:p.x+dx-w/2,y:p.y+dy-h/2,w,h};
      if(!free(box))continue;
      reserve(box);
      const pos={x:box.x+3,y:box.y+7};
      if(leader){
        const edge={x:p.x+dx-Math.sign(dx)*w/2,y:p.y+dy-Math.sign(dy)*h/2};
        const path=line(p,edge,layer)+line({x:p.x-1.5,y:p.y+1.5},{x:p.x+1.5,y:p.y-1.5},layer);
        graphics.push('<path stroke="'+color+'" stroke-width=".7" d="'+path+'"/>');
      }
      note(pos,value,6,layer);
      graphics.push('<text x="'+pos.x+'" y="'+pos.y+'" font-size="6" font-weight="600" fill="'+color+'" stroke="white" stroke-width="1.8" paint-order="stroke">'+escape(value)+'</text>');
      return true;
    }
    return false;
  }
  const xy=(p:XY)=>[p.x*scale,-p.y*scale].map(v=>v.toFixed(2)).join(', ');
  // Labels round to hundredths of a millimetre. Never use that display rounding for identity.
  const dimensionRows=runs.map((r,i)=>{
    const tag=trade+'-D'+String(i+1).padStart(3,'0');
    const text=tag+' '+r.service+' '+r.lengthMm.toFixed(2)+' mm';
    const held=r.held||r.lengthMm<=gridToleranceMm;
    const mid={x:(r.a.x+r.b.x)/2,y:(r.a.y+r.b.y)/2};
    const layer=trade+(held?'-DIM-HOLD':'-DIM-PLAN');
    const color=held?'#9b3519':'#004e60';
    const shown=label(mid,text,layer,color,true)||label(mid,tag,layer,color,true);
    const endpoints=[r.a,r.b].map(p=>JSON.stringify([p.x,p.y])).sort();
    return {tag,service:r.service,length:r.lengthMm,endpoints,start:xy(r.a),end:xy(r.b),held,shown};
  });
  const seen=new Set<string>();
  for(const room of rooms){
    const key=JSON.stringify([room.name,room.point.x,room.point.y]);
    if(seen.has(key))continue;
    seen.add(key);
    label(room.point,room.name.slice(0,42),trade+'-ROOM','#485569',false);
  }
  return {svg:graphics.join(''),dimensionRows};
}
