import {sourceKey} from '../../../src/domain/building-generation.ts';
import {useEffect,useMemo,useRef,useState} from 'react';
import {api} from './api.ts';
import {DraftSheets} from './draft-sheets.tsx';
import {assemble,type DrawingView} from '../../../src/domain/dwg-building.ts';
import {disciplines,type Sheet} from '../../../src/domain/architecture.ts';

import {Engineering} from './engineering.tsx';
import {roomDecision,resolveStudies,type Study} from '../../../src/domain/engineering.ts';

import {preliminarySet,preliminaryHtml} from '../../../src/domain/trade-drawing.ts';
import type {Register} from '../../../src/domain/clarifications.ts';
type Scan=DrawingView & {runs?:{viewport:string}[];prompts?:import('../../../src/domain/clarifications.ts').Question[];additional?:DrawingView[];studies?:Study[];register:Register};
function Perimeter({parts,name}:{parts:{x:number;y:number}[][][];name:string}){
  const points=parts.flat(2);
  const [x,y,X,Y]=points.reduce(([a,b,c,d],p)=>[Math.min(a,p.x),Math.min(b,p.y),Math.max(c,p.x),Math.max(d,p.y)] as const,
    [Infinity,Infinity,-Infinity,-Infinity] as readonly [number,number,number,number]);
  const pad=Math.max(X-x,Y-y)*.025;
  return <svg role="img" aria-label={'Apartment '+name+' perimeter review'} viewBox={[x-pad,y-pad,X-x+2*pad,Y-y+2*pad].join(' ')}
    style={{width:'100%',height:290,maxHeight:290,display:'block',background:'#f4f8fa'}}>
    {parts.map((rings,i)=><path key={i} fill={i%2?'#f8deb0':'#c5e6ea'} stroke="#145069" strokeWidth={pad/14}
      fillRule="evenodd" d={rings.map(r=>'M'+r.map(p=>p.x+','+p.y).join('L')+'Z').join(' ')}/>)}
  </svg>;
}

type ReviewLevel=ReturnType<typeof assemble>['levels'][number];
function AutomaticDrawings({level,register}:{level:ReviewLevel;register?:Register}){
  const [selected,select]=useState(0);
  const [zoom,enlarge]=useState(false);
  const set=useMemo(()=>preliminarySet(level,register?.answers,register?.version),[level,register]);
  const file=useMemo(()=>set?'data:text/html;charset=utf-8,'+encodeURIComponent(preliminaryHtml(set)):'',[set]);
  if(!set)return <p>Preliminary sheets held. Verify the floor, grid, wall geometry and at least three distinct dimensions within 2 mm.</p>;
  const item=set.drawings[selected];
  const stem=set.source.replace(/[^A-Za-z0-9_-]+/g,'-')+'-R'+set.revision+'-PRELIMINARY';
  return <section aria-label="Automatic preliminary drawings" style={{marginBlock:14,border:'1px solid #afc7d4',borderRadius:9,padding:12,minWidth:0}}>
    <strong>Preliminary drawings · {set.drawings.filter(Boolean).length} of 4 sheets</strong>
    <p>{set.source} · R{set.revision} · {set.checked} dimensions · Maximum error {set.maxError.toFixed(3)} mm</p>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,150px),1fr))',gap:6}}>
      {disciplines.map((d,i)=><button type="button" key={d} aria-pressed={selected===i} className={selected===i?'primary':'secondary'}
        style={{height:'auto',whiteSpace:'normal',padding:8}} onClick={()=>{select(i);enlarge(false);}}>
        {d} · {set.drawings[i]?.plan.routing.branches.length??0} paths</button>)}
    </div>
    {item?<div>
      <p><strong>{item.plan.routing.name} · For review only</strong><br/>{item.summary} · {item.assigned} of {item.physical} CAD blocks assigned to rooms</p>
      <p style={{color:"#94341d"}}>{item.plan.routing.holds.join(" ")}</p>
      <div style={{maxWidth:'100%',overflow:'auto',background:'white',border:'1px solid #cbd8e0'}} key={selected+String(zoom)}>
        <img alt={item.plan.routing.name+' automatic sheet'} style={{display:'block',width:zoom?1900:'100%',maxWidth:'none',height:'auto'}}
          src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(item.plan.svg)}/>
      </div>
      <p>Blue · CAD origin. Orange · concept. Red · wall contact. Purple · within 2 mm. Dashed routes require review.</p>
      <button className="secondary" type="button" onClick={()=>enlarge(!zoom)}>{zoom?'Fit sheet':'Enlarge sheet'}</button>{' '}
      <a download={stem+'-'+item.plan.trade+'.svg'} href={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(item.plan.svg)}>SVG</a>{' · '}
      <a download={stem+'-'+item.plan.trade+'.dxf'} href={'data:text/plain;charset=utf-8,'+encodeURIComponent(item.plan.dxf)}>DXF</a>
    </div>:<p>No supported symbols for this discipline. Sheet withheld.</p>}
    <p><a className="download-set" download={stem+'.html'} href={file}>Download all preliminary sheets · HTML</a></p>
    <small>Saved routing answers only. No construction use. Verify room holds, sizes, coverage, openings, elevations and three independent checkpoints before approval.</small>
  </section>;
}

export function Requirements({source,sheets,path,updated,guided=false,initialViewport=''}:{initialViewport?:string;guided?:boolean;source:Scan;updated?:Register;sheets:Sheet[];path:string}){
  const [autoScan,enableScan]=useState(false);
  const [extra,add]=useState<Scan[]>([]);
  const [progress,status]=useState('');
  const [failed,missing]=useState<string[]>([]);
  const [filter,search]=useState('');
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>current.current?.abort(),[]);
  const model=useMemo(()=>assemble([source,...extra].flatMap(s=>[s,...(s.additional??[])])),[source,extra]);
  const [updates,save]=useState<Record<string,Study>>({});
  const views=model.floors.length?model.floors:model.levels;
  const [index,select]=useState(()=>Math.max(0,views.findIndex(v=>v.source.geometry?.viewport===initialViewport)));
  const level=views[index]??views[0]!;
  const owner=[source,...extra].find(s=>s.sheet.id===level.source.sheet.id)!;
  const key=(handle:string)=>JSON.stringify([owner.register.source,level.id,handle]);
  function saved(handle:string){
    const previous=owner.studies?.find(s=>s.handle===handle&&s.viewport===level.source.geometry?.viewport);
    const changed=updates[key(handle)];
    return changed&&changed.version>(previous?.version??0)?changed:previous;
  }
  const resolve=resolveStudies(level,level.spaces.flatMap(room=>saved(room.handles[0]!)??[]));
  const decisions=level.spaces.map(room=>{
    const resolved=resolve(room);
    return roomDecision(level,room,resolved.study,resolved.shared);
  });
  const totals=disciplines.map((discipline,i)=>({
    discipline,ready:decisions.filter(rows=>rows[i]!.proposal).length,
    geometry:decisions.filter(rows=>rows[i]!.geometryHeld).length
  }));
  const assigned=level.assignments.filter(a=>!a.held).length;
  const resolved=level.spaces.filter(r=>!r.flags.length).length;
  const readings=level.source.geometry?.building?.checks??[];
  const recovered=readings.filter(c=>c.captionDelta!==undefined||c.display!==undefined&&c.display!==c.label&&c.delta!==null);
  const issues=[...level.review.failed,...level.review.unknown];
  const sheetKey=sourceKey;
  const others=[...new Map(sheets.filter(s=>sheetKey(s)!==sheetKey(source.sheet)).map(s=>[sheetKey(s),s])).values()];
  const [runs,remember]=useState<Record<string,Register>>({});
  const pending=others.length-extra.length;
  async function scan(){
    if(current.current)return;
    const ctrl=new AbortController();
    current.current=ctrl;
    const loaded:Scan[]=[...extra],errors:string[]=[];
    try{
      for(const s of others){
        if(loaded.some(v=>v.sheet.id===s.id&&v.sheet.sha===s.sha))continue;
        status('Reading '+s.number+'…');
        try{
          const view=await api<Scan>(path+'/'+encodeURIComponent(s.id),{signal:ctrl.signal});
          if(sheetKey(view.sheet)!==sheetKey(s)||view.sheet.id!==s.id)throw Error('Source changed');
          loaded.push(view);
        }catch{
          if(ctrl.signal.aborted)return;
          errors.push(s.number);
        }
      }
      if(!ctrl.signal.aborted){add(loaded);missing(errors);if(!guided)select(0);}
    }finally{if(current.current===ctrl){current.current=null;status('');}}
  }
  useEffect(()=>{
    if(guided&&autoScan&&others.length)void scan();
  },[guided,autoScan]);
  const rooms=level.spaces.filter(s=>[s.name,...s.handles,s.unit?.handle,s.unit?.label,s.number,s.apartment].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const checks=model.levels.reduce((n,l)=>n+l.review.failed.length,0);
  const unknown=model.levels.reduce((n,l)=>n+l.review.unknown.length,0);
  if(guided)return <DraftSheets onStudy={r=>save(prev=>({...prev,[key(r.handle)]:r}))} model={model} progress={progress} failed={failed} retryScan={()=>void scan()} enableScan={enableScan} key={level.id} level={level} register={runs[level.id]??owner.register} primary={level.source===owner}
    remember={register=>remember(prev=>({...prev,[level.id]:register}))}
    path={path+'/'+owner.sheet.id} prompts={owner.prompts??[]} resume={!!runs[level.id]||!!owner.runs?.some(r=>r.viewport===level.source.geometry?.viewport)} project={path.slice(0,path.lastIndexOf('/architecture'))}
    picker={views.length>1&&<select aria-label="Floor view" value={index} onChange={e=>select(Number(e.target.value))}>
      {views.map((v,i)=><option key={v.id} value={i}>{v.title} · {v.source.geometry?.viewport}</option>)}
    </select>}/>;
  return <section aria-label="Building and room requirements" style={{minWidth:0,overflowWrap:'anywhere',border:'1px solid #cad8e1',padding:12,borderRadius:8,marginBlock:12}}>
    <strong>Building model · Engineering review</strong>
    <p>{extra.length+1} of {sheets.length} DWGs · {model.floors.length} floor views · {model.levels.length-model.floors.length} empty views · {model.levels.reduce((n,l)=>n+l.spaces.length,0)} room labels</p>
    <p role="status"><strong>Drawing approval on hold</strong> · {checks} over 2 mm · {unknown} unreadable · {pending} sheets pending</p>
    {!!others.length&&<button type="button" className="secondary" disabled={!!progress} onClick={()=>void scan()}>{progress||'Scan all project DWGs'}</button>}
    {progress&&<button type="button" onClick={()=>current.current?.abort()}>Cancel scan</button>}
    {!!failed.length&&<p role="alert">Incomplete scan · {failed.join(', ')}. Check source revisions and retry.</p>}
    <label className="form-field">Inspect building view
      <select value={index} style={{maxWidth:'100%'}} onChange={e=>{select(Number(e.target.value));search('');}}>
        {views.map((l,i)=><option key={l.id} value={i}>{l.source.sheet.number} · {l.title} · {l.source.geometry?.viewport}</option>)}
      </select>
    </label>
    <p>{level.geometry.frame} · {level.geometry.walls.length} wall segments · {level.geometry.outlines.filter(o=>o.points.length).length} traced outlines · {level.units.length} unit outlines · {level.structural.size} structural candidates · {level.geometry.zMm===null?'Floor elevation missing':'FFE candidate '+level.geometry.zMm+' mm'}</p>
    <AutomaticDrawings key={level.id} level={level} register={level.source===owner?
      (updated&&owner===source&&updated.source===owner.register.source&&updated.version>owner.register.version?updated:owner.register):undefined}/>
    <section aria-label="Floor registration and room boundaries">
      <strong>Floor registration · {level.geometry.frame}</strong>
      <p>{level.registration?
        level.registration.count+(level.registration.kind==='dimensions'?' native dimension endpoints':' structural grid intersections')+' · maximum residual '+level.registration.error.toFixed(4)+' mm · local to this DWG. Confirm the project grid before connecting floors.':
        level.grid?'Using the saved project registration.':'Registration held. Check the source axes, dimensions and floor title.'}</p>
      <p>Room labels · {resolved} clear · {level.spaces.length-resolved} held</p>
      <p>{level.spaces.filter(s=>s.thresholds.length).length} rooms with verified door gaps · {level.spaces.filter(s=>s.compartment).length} separate fixture zones · {level.spaces.filter(s=>s.textPoint).length} recovered tag anchors</p>
      {level.apartments.map(a=><div key={a.name}><p>Apartment {a.name} · {a.rooms} numbered rooms · {a.boundary?'Outline CAD '+a.boundary:'Perimeter unverified'}</p>
        {!a.boundary&&a.trace&&<details><summary>Review {a.name} · {a.trace.parts.length} connected {a.trace.parts.length===1?'section':'sections'}</summary>
          <Perimeter name={a.name} parts={a.trace.parts}/>
          <p>Review only · {a.trace.cells} possible wall sections included. White spaces and gaps remain excluded. Confirm against the architect’s unit boundary before using this outline.</p>
        </details>}
      </div>)}
      <details><summary>CAD symbols · {assigned} assigned · {level.assignments.length-assigned} candidates · {level.unassigned.length} unresolved</summary>
        <p>Only unique insertions outside the 2 mm boundary band can be assigned. Wall evidence can establish fixture ownership while shared areas stay on hold. The original CAD insertion never moves.</p>
        {level.assignments.map(a=><div key={a.handle}>{a.trade} · {a.code} · CAD {a.handle} → {level.spaces.find(s=>s.handles[0]===a.owner)?.name} · CAD {a.owner} · {a.method}{a.partitions?' · CAD walls '+a.partitions.join(', '):''} · {a.held?'Candidate':'Assigned'}</div>)}
        <p>Unresolved · {level.unassigned.join(', ')||'None'}</p>
      </details>
    </section>
    <section aria-label="Automatic engineering decisions">
      <strong>Automatic engineering decisions · {level.title}</strong>
      <p>Saved sizing proposals · {level.spaces.length} room labels · {totals[0]?.geometry??0} pending verified geometry</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,145px),1fr))',gap:8}}>
        {totals.map(t=><div key={t.discipline} style={{padding:10,border:'1px solid #cad8e1',borderRadius:6}}>
          <strong>{t.discipline}</strong><div>{t.ready} ready · {level.spaces.length-t.ready} held</div>
        </div>)}
      </div>
      <small>Open Room requirements to resolve missing evidence. Ready means preliminary sizing only. Routing and approval stay separate.</small>
    </section>
    <details><summary>Dimension evidence · {recovered.length} decoded · {issues.length} need review</summary>
      <p>Compare the indicated dimension with the measured DWG length. Correct the source and rescan if the difference exceeds 2 mm.</p>
      {[...new Set([...issues,...recovered])].map((c,i)=><p key={i}>
        <strong>CAD {c.handle}</strong> · {c.label}{c.display!==c.label&&c.display?' → '+c.display:''}
        {c.measuredMm!==undefined?' · measured '+c.measuredMm+' mm':''} · {c.delta===null?'Unreadable':c.delta.toFixed(6)+' mm difference'}
        {c.captionDelta!==undefined?' · printed rounding '+c.captionDelta.toFixed(3)+' mm · native geometry used':''}{issues.includes(c)?' · HOLD':''}
      </p>)}
    </details>
    <details><summary>Review holds and CAD references · {level.holds.length} checks</summary>
      <ul>{level.holds.map(h=><li key={h}>{h}</li>)}</ul>
      <p>Source · {level.source.sheet.sha.slice(0,12)} · {level.source.sheet.layout}</p>
      <p>Unassigned symbols · {level.unassigned.join(', ')||'None'}</p>
      <p>Unclassified · {level.source.unknownLabels?.map(l=>l.reason+' ('+l.handle+')').join(', ')||'None'}</p>
      {[...level.structural].map(([handle,s])=><div key={handle}>{s.kind} · CAD {handle}</div>)}
      {level.elevations.map((n,i)=><p key={i}>{n.text} · CAD {n.handle}</p>)}
    </details>
    <details><summary>Floor alignment, repeated units and shafts · {model.comparisons.length} view pairs</summary>
      <p>Translated and mirrored outlines are candidates. Confirm floor order, openings and clear heights before connecting any riser.</p>
      {model.shafts.map((s,i)=><div key={i}>{s.floor} · CAD {s.source.join(', ')} · {s.aligned?'Unique XY match across scanned views':'Stack unresolved'} · {s.hasLevels?'Check floor elevations':'Missing or duplicate levels'}</div>)}
      {model.comparisons.map((c,i)=><div key={i}><strong>{c.from} ↔ {c.to}</strong>
        <p>{c.registered?'Common grid':c.candidate?'Proposed translation · '+c.candidate.controls+' columns · X '+c.candidate.shift.x.toFixed(3)+' mm · Y '+c.candidate.shift.y.toFixed(3)+' mm · max error '+c.candidate.error.toFixed(4)+' mm':'Alignment unresolved'}</p>
        <p>{c.checked?'Dimension checks within tolerance':'Unverified alignment or dimensions'} · {c.pairs.length} XY opening matches · {c.unmatched} unresolved</p>
        {[...c.pairs,...c.repeats].map((m,j)=><div key={j}>{m}</div>)}
      </div>)}
      {level.source.geometry?.coordination?.map((m,i)=><div key={i}>{m}</div>)}
    </details>
    <details><summary>Engineering inputs · All four disciplines</summary>
      {model.questions.map(q=><details key={q.discipline}><summary>{q.discipline} · {q.inputs.length} checks</summary>
        <ul>{q.inputs.map(s=><li key={s}>{s}</li>)}</ul></details>)}
    </details>
    <details><summary>Room requirements · {level.spaces.length} room labels</summary>
      <label className="form-field">Find room, unit or CAD handle<input value={filter} onChange={e=>search(e.target.value)}/></label>
      <p>Saved proposals use the current CAD geometry. Equipment selection and code compliance require engineering review.</p>
      {!rooms.length&&<p>No matching classified space.</p>}
      {rooms.map(s=><details key={JSON.stringify([level.id,s.name,s.handles,s.boundary])}>
        <summary>{s.name} · {s.apartment?'Apartment '+s.apartment+' · Room '+s.number:s.unit?'Unit '+s.unit.handle:'No unique unit'} · CAD {(s.parts??s.handles).join(', ')} · {decisions[level.spaces.indexOf(s)]!.filter(r=>r.proposal).length}/4 ready</summary>
        {!!s.thresholds.length&&<p>Door gap verified at both jambs · CAD {s.thresholds.join(', ')}</p>}
        {s.textPoint&&<p>Located by room tag · CAD {s.tagHandle}</p>}
        {s.compartment&&<p>Fixture zone only. Shared floor area remains on hold.</p>}
        <p>{s.flags.join(' · ')||'Review floor checks before use'}</p>
        <Engineering resolve={resolve} key={JSON.stringify([owner.register.source,saved(s.handles[0]!)?.version])} level={level} room={s} path={path+'/'+owner.sheet.id}
          source={owner.register.source} canEdit={owner.register.canEdit} saved={saved(s.handles[0]!)}
          onSave={r=>save(prev=>({...prev,[key(r.handle)]:r}))}/>
        {s.water&&<p>WPR domestic reference · {s.water.fixtureUnits} combined FU · {s.water.nominalInches} in. Confirm fixture group before sizing.</p>}
        {s.requirements.map(r=><div key={r.discipline} style={{borderTop:'1px solid #dae4ec',paddingBlock:8}}>
          <strong>{r.discipline}</strong> · {r.basis.join(', ')}
          <div>{r.actions.join('. ')}</div>
          <small>{r.marks.length?'CAD symbols · '+r.marks.join(', '):'No confirmed symbol assignment'}</small>
          {!!r.candidates.length&&<div>Possible CAD matches · {r.candidates.join(', ')} · verify before use</div>}
          {!!r.concepts.length&&<div>Concepts from labels · {r.concepts.join(', ')} · placement pending</div>}
        </div>)}
      </details>)}
    </details>
  </section>;
}
