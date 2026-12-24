import type {Sheet,Grid} from './architecture.ts';
import type {Geometry,XY} from './trade-drawing.ts';
import {sheetToWorldRaw} from './calibration.ts';
import {gridToleranceMm} from './grid-alignment.ts';
type Source=Sheet&{uploaded?:string};
const norm=(s:string)=>s.trim().toUpperCase();
export function baselines(s:Source,list:Source[]){
 const seen=new Set<string>();
 return list.filter(b=>b.id!==s.id&&b.sha!==s.sha&&norm(b.number)===norm(s.number)&&norm(b.floor)===norm(s.floor)&&norm(b.layout)===norm(s.layout))
 .sort((a,b)=>Date.parse(b.uploaded??'')-Date.parse(a.uploaded??'')).filter(b=>{
 const k=b.sha+'|'+b.page;if(seen.has(k))return false;seen.add(k);return true;
 });
}
export function preceding(s:Source,options:Source[]){
 if(!s.floor.trim()||/unresolved/i.test(s.floor))return;
 const earlier=options.filter(b=>Date.parse(b.uploaded??'')<Date.parse(s.uploaded??''));
 if(earlier[0]&&earlier[0].uploaded!==earlier[1]?.uploaded)return earlier[0];
}
type Item={points:XY[];label:string;trade:string};
function features(g:Geometry,grid?:Grid){
 const items=new Map<string,Item>(),ambiguous=new Set<string>();
 const convert=(p:XY)=>grid?sheetToWorldRaw(p,grid.transform):{x:p.x*g.mmPerPoint,y:p.y*g.mmPerPoint};
 function add(id:string,item:Item){
 if(ambiguous.has(id))return;
 const prior=items.get(id);
 if(prior&&JSON.stringify(prior)!==JSON.stringify(item)){items.delete(id);ambiguous.add(id);return}
 items.set(id,item);
 }
 g.walls.forEach(([a,b],i)=>{
 const points=[convert(a),convert(b)].sort((u,v)=>u.x-v.x||u.y-v.y);
 add('Wall '+(g.wallHandles?.[i]||JSON.stringify(points)),{points,label:'Wall',trade:'All four disciplines'});
 });
 for(const m of g.marks)if(m.mode==='block'&&!m.design)add('Symbol '+m.handle,{points:[convert(m.point)],label:m.code,trade:m.trade||'Review discipline'});
 return {items,ambiguous};
}
export function compareCad(a:Geometry,b:Geometry,ga?:Grid,gb?:Grid){
 const aligned=!!ga&&!!gb&&ga.root===gb.root;
 const left=features(a,aligned?ga:undefined),right=features(b,aligned?gb:undefined);
 const changes=[];
 const distance=(x:XY,y:XY)=>Math.hypot(x.x-y.x,x.y-y.y);
 for(const key of new Set([...left.items.keys(),...right.items.keys(),...left.ambiguous,...right.ambiguous])){
 const x=left.items.get(key),y=right.items.get(key);
 const trade=[...new Set([x?.trade,y?.trade].filter(Boolean))].join(' / ')||'Review all';
 const points=[...(x?.points??[]),...(y?.points??[])];
 const id=key.startsWith('Wall [')?'Wall without ID':key;
 if(left.ambiguous.has(key)||right.ambiguous.has(key)){changes.push({id,trade,points:[],reason:'Ambiguous handle'});continue}
 if(!x||!y){changes.push({id,trade,points,reason:(x?'Removed ':'Added ')+(x??y)!.label});continue}
 const delta=Math.min(...[y.points,[...y.points].reverse()].map(ps=>Math.max(...ps.map((p,i)=>distance(p,x.points[i]!)))));
 if(!Number.isFinite(delta)){changes.push({id,trade,points,reason:'Invalid coordinates'});continue}
 const reasons=[];
 if(delta>gridToleranceMm)reasons.push('Moved '+(Math.ceil(delta*1000)/1000)+' mm');
 if(x.label!==y.label||x.trade!==y.trade)reasons.push(x.label+' → '+y.label);
 if(reasons.length)changes.push({id,trade,points,reason:reasons.join(' · ')});
 }
 return {aligned,changes,checked:left.items.size+left.ambiguous.size,skipped:a.skipped+b.skipped};
}
import {worldToSheet} from './calibration.ts';
import {trades} from './architecture.ts';
export function affectedTrades(trade:string){
 const list=trade.split(' / ');
 return trades.filter(t=>list.includes(t)||list.some(x=>!trades.some(v=>v===x)));
}
export function changeWindow(points:XY[],grid:Grid,mm:number){
 if(!points.length||!(mm>0)||!Number.isFinite(mm))return;
 const sheet=points.map(p=>worldToSheet(p,grid.transform));
 if(sheet.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))return;
 const xs=sheet.map(p=>p.x),ys=sheet.map(p=>p.y);
 const pad=1500/mm;
 return [Math.min(...xs)-pad,Math.min(...ys)-pad,Math.max(...xs)-Math.min(...xs)+2*pad,Math.max(...ys)-Math.min(...ys)+2*pad];
}
