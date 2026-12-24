import {useMemo,useState} from 'react';
import {coordinateRoutes,coordinationStatus} from '../../../src/domain/route-coordination.ts';
import {trades,disciplines} from '../../../src/domain/architecture.ts';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import type {Geometry,XY} from '../../../src/domain/trade-drawing.ts';
import type {Answers} from '../../../src/domain/trade-routing.ts';

const colors=['#0069af','#00765c','#9832ba','#c24508'];
const empty:Answers={};
type Props={g:Geometry;answers?:Answers;generated:boolean;verified:boolean};
export function Overlay(props:Props){
 const [open,toggle]=useState(false);
 return <details className="panel" style={{minWidth:0,overflowWrap:'anywhere'}} onToggle={e=>toggle(e.currentTarget.open)}>
 <summary>Cross-discipline overlay · {props.generated?'Generated routes':'Source preview'}</summary>
 {open&&<Layers {...props}/>}
 </details>
}
function Layers({g,answers=empty,generated,verified}:Props){
 const [hidden,hide]=useState<string[]>([]);
 const [selected,focus]=useState('');
 const [base,walls]=useState(true);
 const [pins,marks]=useState(true);
 const {sheets,summary}=useMemo(()=>coordinateRoutes(g,answers),[g,answers]);
 const layers=useMemo(()=>sheets.map(({trade,networks})=>{
 const points=new Map(g.marks.filter(m=>m.trade===trade).map(m=>[JSON.stringify([m.handle,m.point.x,m.point.y]),m]));
 const lines=new Set<string>();
 for(const n of networks)for(const b of n.route.branches)for(let i=1;i<b.points.length;i++){
 const a=b.points[i-1]!,z=b.points[i]!;
 const pair=[a.x+','+a.y,z.x+','+z.y].sort();
 if(pair[0]!==pair[1])lines.add('M'+pair.join('L'));
 }
 return {trade,points:[...points.values()],d:[...lines].join(''),count:lines.size};
 }),[sheets,g]);
 const missing=layers.flatMap((layer,i)=>layer.count?[]:[disciplines[i]]);
 const contacts=summary.contacts.filter(c=>c.pair.every(t=>!hidden.includes(t)));
 const target=contacts.find(c=>c.key===selected);
 const bounds=useMemo(()=>{
 let x=Infinity,y=Infinity,u=-Infinity,v=-Infinity;
 function add(p:XY){x=Math.min(x,p.x);y=Math.min(y,p.y);u=Math.max(u,p.x);v=Math.max(v,p.y)}
 for(const [a,b] of g.walls){add(a);add(b)}
 for(const m of g.marks)add(m.point);
 for(const s of sheets)for(const n of s.networks)for(const b of n.route.branches)b.points.forEach(add);
 const pad=Math.max(u-x,v-y,1)*.04;
 return [x-pad,y-pad,u-x+2*pad,v-y+2*pad];
 },[g,sheets]);
 if(!bounds.every(Number.isFinite)||!(g.mmPerPoint>0))return <p>Verify the floor geometry and scale before overlay review.</p>;
 const r=2000/g.mmPerPoint;
 const box=target?[target.point.x-r,target.point.y-r,2*r,2*r]:bounds;
 const unit=Math.max(box[2]!,box[3]!)/240;
 return <section aria-label="Discipline layers">
 <p>{generated?'Generated floor geometry':'Source geometry only · Generate sheets to include proposed devices.'} {verified?'':'Registration or measurement checks pending. '}Review only · {gridToleranceMm} mm limit. Plan overlaps require elevation review.</p>
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,165px),1fr))',gap:6}}>
 {layers.map(({trade,points,count},i)=><label key={trade} style={{color:colors[i],padding:6,background:'#f4f7fb',borderLeft:'4px solid '+colors[i]}}>
 <input type="checkbox" checked={!hidden.includes(trade)} disabled={hidden.length===3&&!hidden.includes(trade)} onChange={()=>{focus('');hide(hidden.includes(trade)?hidden.filter(t=>t!==trade):[...hidden,trade])}}/> <strong>{disciplines[i]}</strong>
 <br/><small>{points.length} symbols · {count} segments</small></label>)}
 </div>
 <div style={{display:'flex',gap:12,alignItems:'center',flexWrap:'wrap',marginBlock:8}}>
 <label><input type="checkbox" checked={base} onChange={()=>walls(!base)}/> Walls</label>
 <label><input type="checkbox" checked={pins} onChange={()=>marks(!pins)}/> Symbols</label>
 <button type="button" className="secondary" onClick={()=>{hide([]);focus('');walls(true);marks(true)}}>Reset overlay</button></div>
 <label className="form-field">Inspect overlap<select style={{width:'100%',maxWidth:'100%'}} value={target?.key??''} onChange={e=>focus(e.target.value)}>
 <option value="">Whole floor · {contacts.length} visible {contacts.length===1?'contact':'contacts'}</option>
 {contacts.map(c=><option key={c.key} value={c.key}>{c.pair.join(' / ')} · {c.key} · {c.gapMm.toFixed(3)} mm</option>)}</select></label>
 <svg role="img" aria-label="Coordinated floor overlay" viewBox={box.join(' ')} style={{display:'block',width:'100%',height:'clamp(240px,46vh,560px)',background:'#f8fafc'}}>
 {base&&<path stroke="#94a3b8" strokeWidth={unit*.3} fill="none" d={g.walls.map(([a,b])=>'M'+a.x+','+a.y+'L'+b.x+','+b.y).join('')}/>}
 {layers.map(({trade,d,points},i)=>hidden.includes(trade)?null:<g key={trade} aria-label={disciplines[i]} stroke={colors[i]} fill={colors[i]}>
 <path d={d} fill="none" strokeWidth={unit*.75}/>
 {pins&&points.map((m,j)=><circle key={j} cx={m.point.x} cy={m.point.y} r={unit} strokeWidth={unit*.4} fill={m.mode==='block'?colors[i]:'white'}><title>{trade} · {m.code} · {m.handle}</title></circle>)}</g>)}
 {(target?[target]:contacts).map(c=><circle key={c.key} cx={c.point.x} cy={c.point.y} fill="transparent" stroke="#be123c" strokeWidth={unit*.6} r={unit*3} style={{cursor:'pointer'}} onClick={()=>focus(target?'':c.key)}><title>{c.key}</title></circle>)}
 </svg>
 <p role="status">{target?target.paths.join(' / ')+' · '+(target.review??'Check elevations and clearance.'):(missing.length>2?'Insufficient routes for a cross-discipline check.':(missing.length?'Partial coverage · ':'All disciplines · ')+coordinationStatus(summary))}</p>
 {!!missing.length&&<p role="note">No route segments for {missing.join(', ')}. Verify source connections before relying on the conflict count.</p>}
 {summary.incomplete&&<p role="alert">{summary.reason} Results are partial.</p>}
 </section>
}
