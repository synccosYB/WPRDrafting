import {HtmlDownload} from './interactive-proof.tsx';
import {useEffect,useMemo,useState} from 'react';
import {useLoad,useWrite} from './api.ts';
import {kitchenNetwork,coordinateBranches,proposePlumbing,type PlumbingStudy} from '../../../src/domain/plumbing-study.ts';
import type {DrawingObject} from '../../../src/domain/revisions.ts';

type Props={locate:(p:{x:number;y:number})=>void;projectId:string;floor:string;preview:(items:DrawingObject[])=>void};
export function PlumbingProposal(props:Props){
  const url='/projects/'+props.projectId+'/plumbing-study';
  const state=useLoad<{source:string;study:PlumbingStudy|null}>(url);
  if(!state.data)return <p>{state.error?.message??'Loading proposed plumbing…'}</p>;
  return <Study {...props} {...state.data} url={url}/>;
}
function Study({locate,projectId,floor,preview,source,study,url}:Props&{source:string;study:PlumbingStudy|null;url:string}){
  const key=floor.trim().replace(/\s+/g,'_');
  const [last,save]=useState(study);
  const [controls,edit]=useState(study?.controls??'');
  const [system,setSystem]=useState('Waste');
  const write=useWrite();
  const stale=!!last&&last.source!==source;
  const result=useMemo(()=>{
    try{return proposePlumbing(controls)}catch(e){return e instanceof Error?e.message:'Check inputs.'}
  },[controls]);
  const rows=useMemo(()=>typeof result==='string'||stale?[]:result.routes.filter(r=>r.level===key),[result,key,stale]);
  const detection=last?.controls===controls&&!stale?last.detection:undefined;
  const network=useMemo(()=>detection?.checks&&typeof result!=="string"?kitchenNetwork(result.routes,detection.checks):null,[detection,result]);
  const runs=useMemo(()=>{
    if(!detection||typeof result==='string')return [];
    const local=new Set(rows.map(r=>r.id));
    return (network?.runs??coordinateBranches(result.routes)).filter(run=>local.has(run.id));
  },[detection,rows,result,network]);
  const links=network?.links.filter(l=>l.level===key)??[];
  const review=rows.filter(r=>r.type==="DW"||!detection?.checks||detection.checks[r.id]?.review!==false||runs.some(a=>a.id===r.id&&a.issues.length));
  const [picked,setPicked]=useState('');
  const fixture=rows.find(r=>r.id===picked);
  const pair=links.find(l=>l.id===picked||l.sink===picked);
  const other=pair?.id===picked?pair.sink:pair?.id;
  function inspect(id:string){
    setPicked(id);
    const r=rows.find(r=>r.id===id);
    if(r){if(!r.systems.includes(system))setSystem('Waste');locate({...r.path[0]!});}
  }
  const [baseline,compare]=useState(false);
  useEffect(()=>{
    const items:DrawingObject[]=[];
    if(network)network.sections.forEach((e,i)=>{
      if(e.level===key&&e.system===system)items.push({id:'shared-'+i,kind:'pipe',discipline:'Plumbing',label:'',points:[e.a,e.b]});
    });
    for(const r of rows.filter(r=>r.systems.includes(system))){
      if(detection){
        const run=runs.find(a=>a.id===r.id&&a.system===system)!;
        items.push({id:'fixture-'+r.id,discipline:'Plumbing',kind:'fixture',label:r.type,points:[r.path[0]!]});
        const link=network?.links.find(l=>l.id===r.id);
        if(link?.sink)items.push({id:'appliance-'+r.id,discipline:'Plumbing',kind:'pipe',label:'Proposed '+system,points:link.path});
        if(!network)items.push({id:'route-'+r.id,discipline:'Plumbing',kind:'pipe',label:system,points:run.path});
        if(baseline){
          const old=proposePlumbing(detection.original).routes.find(o=>o.id===r.id);
          if(old)items.push({id:'shift-'+r.id,discipline:'Plumbing',kind:'pipe',label:'Prior pick',points:[old.path[0]!,r.path[0]!]});
        }
        continue;
      }
      items.push({id:'study-'+r.id,discipline:'Plumbing',kind:'pipe',label:r.id,points:r.path});
    }
    preview(items);
    return ()=>preview([]);
  },[rows,preview,system,runs,detection,baseline,key,network]);
  return <section className="form-stack" aria-label="Proposed plumbing">
    {rows.length>0&&<>      <label>Preview system<select value={system} onChange={e=>setSystem(e.target.value)}>{['Waste','Cold','Hot','Vent'].map(x=><option key={x}>{x}</option>)}</select></label>
    {detection&&<>
    <select aria-label="Find a fixture" value={picked} onChange={e=>inspect(e.target.value)}>
      <option value="">All fixtures · {rows.length}</option>
      {rows.map(r=><option key={r.id} value={r.id}>{r.id} · {r.type} · {r.stack}</option>)}
    </select>
    <div className="inspect-title"><h2>Fixture review</h2><b>{review.length} open</b></div>
    {network&&<p>{rows.length-review.length} of {rows.length} symbols checked within 2 mm.</p>}
    {review.map(r=><button className="pending-item" key={r.id} onClick={()=>inspect(r.id)}>{r.id}<span>→ {links.find(l=>l.id===r.id)?.sink??r.type}</span></button>)}
    {fixture&&<div className="fixture-data"><strong>{fixture.id} · {fixture.type} · {fixture.stack}</strong>
      <p>CAD {fixture.handle} · X {fixture.path[0]!.x.toFixed(2)} · Y {fixture.path[0]!.y.toFixed(2)} mm</p>
      {runs.filter(a=>a.id===picked&&a.system===system).map(a=>{
        const length=a.path.reduce((n,p,i,pts)=>i?n+Math.hypot(p.x-pts[i-1]!.x,p.y-pts[i-1]!.y):0,0);
        return <p key={a.system}>{system} · {length.toFixed(1)} mm · Z {a.z.toFixed(1)} → {(a.z-a.grade*length).toFixed(1)} mm</p>
      })}
      {other&&<button onClick={()=>inspect(other)}>View {other} ↗</button>}
      <p>{fixture.type==='DW'?'Proposed only. Verify both outlets within 2 mm, heights and fittings.':detection.checks?.[picked]?.method}</p>
    </div>}
    </>}
    </>}
    <details open={!detection}><summary>Proposal details and proof</summary>
    <strong>Plumbing proposal · For review only</strong>
    {last&&!stale&&controls===last.controls&&<HtmlDownload proposal={{projectId,study:last}}/>}
    <p>Shared across floors. Assumed endpoints and corridor routes. Check every outlet within 2 mm, shafts, structure, sizes, trap vents, slopes, levels, hot water and tie-ins. No design approval or construction use.</p>
    {stale&&<p role="alert">Building changed. Check the grid and source before regenerating.</p>}
    {last&&!stale&&controls===last.controls&&!detection&&<button type="button" disabled={write.busy}
      onClick={()=>void write.run<PlumbingStudy>(url+'/detect',{source,version:last.version},next=>{edit(next.controls);save(next)})}>
      {write.busy?'Processing…':'Detect DWG fixtures and save coordinated proposal'}</button>}
    {last&&detection&&!detection.dimensions&&<button type="button" disabled={write.busy}
      onClick={()=>void write.run<PlumbingStudy>(url+'/detect',{source,version:last.version},next=>{edit(next.controls);save(next)})}>
      {write.busy?'Verifying…':'Verify against DWG and coordinate pipes'}</button>}
    {detection&&<>
      {network?<><strong>{rows.length-review.length} of {rows.length} fixture symbols verified within 2 mm · {review.length} to review</strong>
      <p>{runs.length} fixed branches · {network.sections.filter(e=>e.level===key&&e.ids.length>1).length} shared pipe sections · {runs.filter(a=>a.issues.length).length} fixed paths flagged. 100 mm centerline screen only. Verify actual outlet offsets, fittings and structural clearances before approval.</p>
      {links.length>0&&<div><strong>Dishwasher proposals · {links.filter(l=>l.sink).length} paired · {links.length} need 2 mm outlet checks</strong>
        {links.map(l=><p key={l.id}>{l.id} → {l.sink&&l.span!==null?l.sink+' · '+l.span.toFixed(1)+' mm plan span':'Review kitchen block and sink match'}</p>)}
        <p>Proposed discharge to sink waste and supply from sink hot branch. Lines show symbol spans only, excluded from the fixed pipe screen. Confirm both endpoints, heights and fittings before release.</p></div>}
      {detection.dimensions&&<details><summary>Shared DWG · {detection.dimensions.filter(d=>d.explained).length} rounding differences explained · {detection.dimensions.filter(d=>!d.explained).length} require review</summary>
        <p>Numeric architectural labels over 2 mm from geometry across linked sheets. Use native lengths. Exclude these labels from 2 mm validation. Source annotations are unchanged.</p>
        <div style={{maxHeight:240,overflow:'auto'}}>{detection.dimensions.map(d=><p key={d.layout+'/'+d.handle}>{d.handle} · {d.label} · native {d.native.toFixed(4)} mm · difference {d.delta.toFixed(4)} mm · {d.explained?'DWG rounding to '+d.step+' in':'Confirm dimension'}</p>)}</div>
      </details>}
      <details><summary>DWG evidence · {detection.sha.slice(0,12)}</summary>
        {rows.map(r=><p key={r.id}>{r.id} · {r.handle} · {detection.checks?.[r.id]?.method} · {detection.checks?.[r.id]?.error?.toFixed(4)??'unresolved'} mm</p>)}
      </details></>:<><strong>{detection.placed} CAD placements across project · Review required</strong>
      <p>DWG {detection.sha.slice(0,12)} · {runs.length} branch paths on this floor. {runs.filter(r=>r.issues.length).length} need proximity review including shared joins. Provisional 100 mm horizontal and vertical screen. Check pipe sizes, walls and structure separately.</p></>}
      <p>Proposed stack offsets X in mm: waste 0, cold -150, hot +150, vent +300. Hot runs 150 mm {typeof result!=='string'&&Math.abs(result.water+150-result.air)<100?'below':'above'} cold. Verify shaft space and connection heights. No approved edits.</p>
      <label><input type="checkbox" checked={baseline} onChange={e=>compare(e.target.checked)}/> Show shifts from manual picks</label>
      {detection.unmatched.length>0&&<p role="alert">Unassigned symbols: {detection.unmatched.join(', ')}</p>}
      <details><summary>Fixture and pipe review · {review.length} locations</summary>
        <div style={{maxHeight:300,overflow:'auto'}}>{review.map(r=><p key={r.id}><strong>{r.id} {r.type} · {r.handle}</strong> X {r.path[0]!.x.toFixed(2)} Y {r.path[0]!.y.toFixed(2)} mm. {detection.checks?.[r.id]?.method??detection.flags[r.id]}
          {runs.filter(a=>a.id===r.id&&a.issues.length).map(a=><span key={a.system}> Check {a.system} near {a.issues.join(', ')}.</span>)}</p>)}</div>
      </details>
    </>}
    <details open={!last}><summary>Project inputs · millimetres</summary>
      <p>Basis fall% depth supplyZ ventZ. Floor name Z. Stack ID X Y. Fixture rows use type ID floor CAD-handle X Y stack. Use underscores for spaces. Current floor: {key}.</p>
      <label>Proposal controls<textarea rows={7} style={{width:'100%'}} value={controls} disabled={write.busy} onChange={e=>edit(e.target.value)}/></label>
    </details>
    {typeof result==='string'?<p>{result}</p>:<>
      {last?.detection&&last.controls!==controls&&<p role="alert">Saving edited controls replaces the automatic study with a manual proposal. Recheck detected locations before issue.</p>}
      <button type="button" disabled={write.busy||(!stale&&controls===last?.controls)||!result.floors.has(key)}
        onClick={()=>void write.run<PlumbingStudy>(url,{controls,source,version:last?.version??0},save)}>Save project proposal</button>
      {last&&!stale&&last.controls===controls&&<p role="status">Proposal v{last.version} saved · {rows.length} connections on this floor</p>}

      <p>Provisional floor Z {result.floors.get(key)??'unknown'} mm · waste fall {result.fall}% · supply +{result.water} · vent +{result.air} mm. {detection?'Check all junctions and offsets before issue.':'Common paths represent corridors. Separate pipes and check offsets before issue.'}</p>
      <details><summary>Shared riser coordinates</summary>{Array.from(result.stacks,([id,p])=><p key={id}>{id} · X {p.x} Y {p.y}</p>)}</details>
      <div style={{maxHeight:240,overflow:'auto'}}>{rows.filter(r=>r.systems.includes(system)).map(row=>{
        const link=network?.links.find(l=>l.id===row.id);
        if(link)return <p key={row.id}>{row.id} DW · {system==='Waste'?'Discharge to':'Hot supply from'} {link.sink??'unassigned'} · {row.handle} · outlet unverified</p>;
        const w=network?.runs.find(a=>a.id===row.id&&a.system==='Waste');
        const run=w?.path.reduce((n,p,i,pts)=>i?n+Math.hypot(p.x-pts[i-1]!.x,p.y-pts[i-1]!.y):0,0)??row.run;
        const r=w?{...row,run,from:w.z,to:w.z-w.grade*run}:row;
        return <p key={r.id}>{r.id} {r.type} → {r.stack} · {r.handle} · waste run {r.run.toFixed(1)} mm · {system==='Waste'?<span>invert {r.from.toFixed(1)} → {r.to.toFixed(1)} mm</span>:<span>Z {system==='Vent'?r.vent:r.water+(system==='Hot'&&detection?(Math.abs(r.water+150-r.vent)<100?-150:150):0)} mm</span>}</p>})}</div>
    </>}
    </details>
    {write.error&&<p role="alert">{write.error}</p>}
  </section>;
}

