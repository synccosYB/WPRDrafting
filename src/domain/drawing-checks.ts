import type {DraftPackage} from './trade-drawing.ts';
import {gridToleranceMm} from './grid-alignment.ts';
import {trades} from './architecture.ts';

export function drawingChecks(set:DraftPackage,add:(group:string,message:string)=>void){
 const ids=new Set<string>();
 for(const [i,trade] of trades.entries()){
 const d=set.drawings[i];
 if(!d||d.plan.trade!==trade)continue;
 const p=d.plan,id=p.sheetId?.trim(),key=id?.toUpperCase();
 const issue=(msg:string)=>add('Drawing quality',trade+' · '+(id||'Missing ID')+' · '+msg);
 if(!key||ids.has(key))issue('Assign a unique sheet ID.');
 if(key)ids.add(key);
 if(!p.routing.name?.trim()||!p.svg||!p.dxf)issue('Check title and drawing exports.');
 const schedule=d.fire??d.electrical??d.mechanical;
 if(schedule&&!schedule.rows.length||d.plumbing&&!d.plumbing.groups.some(g=>g.rows.length))issue('Complete the empty equipment schedule.');
 for(const row of schedule?.rows??[])if(!row.name?.trim()||!row.values.length)issue('Complete schedule values for '+(row.name||'unnamed entry')+'.');
 const tags=new Set<string>(),handles=new Set<string>();
 const labels=new Map<string,{x:number;y:number;w:number;tag:string}[]>();
 const dims=new Set(p.dimensionRows.map(r=>r.tag));
 const devices=new Set(p.devices.map(r=>r.tag));
 const bins=new Map<string,{x:number;y:number;w:number;tag:string}[]>();
 for(const m of p.svg.matchAll(/<text x="([^"]+)" y="([^"]+)"[^>]*>([^<]+)<\/text>/g)){
 const text=m[3]!,tag=text.split(' ')[0]!;
 if(!dims.has(tag)&&!devices.has(tag))continue;
 const x=Number(m[1]),y=Number(m[2]),w=text.length*3.6;
 if(!Number.isFinite(x)||!Number.isFinite(y))continue;
 const box={x,y,w,tag};
 const list=labels.get(tag)??[];list.push(box);labels.set(tag,list);
 const row=Math.floor(y/8);
 for(let k=row-1;k<=row+1;k++)for(const b of bins.get(String(k))??[]){
 if(b.tag===tag||!dims.has(tag)&&!dims.has(b.tag))continue;
 if(Math.abs(b.y-y)<6&&x<b.x+b.w&&b.x<x+w)issue('Check label overlap · '+[tag,b.tag].sort().join(' / '));
 }
 const bucket=bins.get(String(row))??[];bucket.push(box);bins.set(String(row),bucket);
 }
 function checkTag(tag:string){
 if(!tag||tags.has(tag)||labels.get(tag)?.length!==1)issue('Verify missing or duplicate annotation · '+(tag||'untagged'));
 tags.add(tag);
 }
 for(const r of p.devices){
 checkTag(r.tag);
 if(!r.handle||handles.has(r.handle)||!r.description?.trim())issue('Reconcile device schedule · '+r.tag);
 handles.add(r.handle);
 }
 for(const r of p.dimensionRows){
 checkTag(r.tag);
 const xy=(s:string)=>s.split(',').map(v=>v.trim()?Number(v):NaN);
 const a=xy(r.start),b=xy(r.end);
 const length=Math.hypot(a[0]!-b[0]!,a[1]!-b[1]!);
 if(r.held||!Number.isFinite(length)||!Number.isFinite(r.length)||r.length<=0||Math.abs(length-r.length)>gridToleranceMm)issue('Verify dimension · '+r.tag);
 }
 for(const m of set.recognizedMarks??[])if(m.trade===trade&&!handles.has(m.handle))issue('Missing device schedule entry · '+m.handle);
 }
}
