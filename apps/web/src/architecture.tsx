import {SourceRecognition} from './source-recognition.tsx';
import {PdfSymbols} from './pdf-symbols.tsx';
import {BuildingRun} from './building-run.tsx';
import {buildingSources,type BuildingFloor} from '../../../src/domain/building-generation.ts';
import {Requirements} from './building-requirements.tsx';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import {domesticRules,type RoomLabel} from '../../../src/domain/domestic.ts';
import {envelopeFields,type Envelope} from '../../../src/domain/vertical.ts';
import {previewPoints} from '../../../src/domain/clarifications.ts';
import {Clarifications} from './clarifications.tsx';
import type {Question,Register} from '../../../src/domain/clarifications.ts';
import {trades} from '../../../src/domain/trade-drawing.ts';
import { drawTrade } from '../../../src/domain/trade-drawing.ts';
import type { Geometry,XY } from '../../../src/domain/trade-drawing.ts';
import { buildingReview,type BuildingEvidence,rooms,compareRooms,spaces,areaReview } from '../../../src/domain/architecture.ts';
import { useRef,useState } from 'react';
import type { Assessment, Sheet } from '../../../src/domain/architecture.ts';
import { useLoad } from './api.ts';

export function Architecture({projectId,guided=false,floors=[]}:{projectId:string;guided?:boolean;floors?:BuildingFloor[]}){
  const path='/projects/'+encodeURIComponent(projectId)+'/architecture';
  const list=useLoad<Sheet[]>(path);
  const params=new URLSearchParams(location.search);
  const [id,select]=useState(guided?params.get('sheet')??'':'');
  const [focus,focusView]=useState(guided?params.get('viewport')??'':'');
  const [visit,openView]=useState(0);
  const reviewStart=useRef<HTMLDivElement>(null);
  const sources=buildingSources(list.data??[],floors);
 const automatic=guided&&sources.length===1&&!sources[0]?.ambiguous?sources[0]?.sheet:undefined;
 const selected=id?list.data?.find(s=>s.id===id):automatic;
  return <section aria-label="Architectural requirements">
    {!guided&&<h3>Architectural DWGs · Engineering review</h3>}
    {list.error?<p role="alert">{list.error.message} <button onClick={list.reload}>Retry loading plans</button></p>:!list.data?<p role="status">Reading sheet index…</p>:
      !list.data.length&&!guided?<div className="empty"><h2>Add the architect’s DWG first</h2><p>Auto drafting needs a DWG sheet that is marked as a floor plan.</p><a className="button-link primary" href={'/projects/'+encodeURIComponent(projectId)+'/plans'}>Open plans</a></div>:
      <>
      {guided&&<BuildingRun path={path} sheets={list.data} floors={floors} review={(sheet,viewport)=>{
        select(sheet);focusView(viewport);openView(n=>n+1);reviewStart.current?.scrollIntoView({block:"start"});
      }}/>}
      {!!list.data.length&&<div ref={reviewStart} style={{scrollMarginTop:80}}><label className="form-field source-floor">{guided?'Or open one floor':'Source floor'}
        <select value={selected?.id??''} onChange={e=>{focusView("");select(e.target.value)}}>
          {!automatic&&<option value="">Choose a floor</option>}
          {(guided&&!sources.some(r=>r.ambiguous)?sources.map(r=>r.sheet):list.data).map((s,_,all)=><option key={s.id} value={s.id}>{s.number} · {s.floor}{all.some(o=>o!==s&&o.number===s.number&&o.floor===s.floor)?' · '+s.sha.slice(0,8):''}</option>)}
        </select>
      </label></div>}</>}
    {selected&&<Review initialViewport={focus} guided={guided} sheets={list.data??[]} key={selected.id+":"+visit} path={path+'/'+selected.id}/>}
    {guided&&<details className="pdf-tools" open={location.hash==='#pdf-symbols'||undefined}><summary>Check symbols on a PDF plan</summary><PdfSymbols base={'/projects/'+encodeURIComponent(projectId)}/></details>}
  </section>;
}

type ViewGeometry=Geometry & {
  building?:BuildingEvidence;viewport?:string;title?:string;coordination?:string[];
  units?:{handle:string;label:string;area:number;rooms:string[];rings:XY[][]}[];
};
type ModelView=Assessment & {geometry?:ViewGeometry;prompts:Question[]};

function Coordination({g}:{g:ViewGeometry}){
  const units=g.units??[];
  const edges=g.building?.restrictions??[];
  const pts=[...units.flatMap(u=>u.rings.flat()),...edges.flatMap(e=>[e.start,e.end])];
  const extent=pts.reduce<{x:number;y:number;r:number;t:number}>((b,p)=>({x:Math.min(p.x,b.x),y:Math.min(p.y,b.y),r:Math.max(p.x,b.r),t:Math.max(p.y,b.t)}),
    {x:Infinity,y:Infinity,r:-Infinity,t:-Infinity});
  return <details style={{overflowWrap:'anywhere'}}>
    <summary>Coordination · {units.length} unit outlines · {edges.length} structural segments</summary>
    <p>Blue outlines show CAD area boundaries. Orange lines need structural review. Confirm heights, openings and riser continuity before routing.</p>
    {!!pts.length&&<svg width="100%" height="220" aria-label="Unit boundaries and structural candidates" viewBox={[extent.x-5,extent.y-5,extent.r-extent.x+10,extent.t-extent.y+10].join(' ')}>
      {units.map((u,i)=><path key={i} fill="#e5f2fa" stroke="#18557b" fillRule="evenodd" vectorEffect="non-scaling-stroke"
        d={u.rings.map(r=>'M'+r.map(p=>p.x+','+p.y).join(' L')+' Z').join(' ')}><title>{u.label}</title></path>)}
      {edges.map((e,i)=><line key={i} x1={e.start.x} y1={e.start.y} x2={e.end.x} y2={e.end.y} stroke="#b55209" strokeWidth="2" vectorEffect="non-scaling-stroke"><title>{('layer' in e ? String(e.layer) : 'Boundary')+('handle' in e ? ' · '+String(e.handle) : '')}</title></line>)}
    </svg>}
    {units.map((u,i)=><p key={i}>{u.label} · CAD {u.handle} · traced {(u.area/0.09290304).toFixed(1)} ft² · {u.rooms.length} room tags</p>)}
    {!units.length&&<p>No closed, uniquely labeled unit boundary. Verify apartment limits.</p>}
    {g.coordination?.map((m,i)=><p key={i}>{m}</p>)}
    <p>Shape comparisons use a 2 mm limit. Registration, levels and orientation require review. No automatic copying.</p>
  </details>;
}

import {baselines,preceding,compareCad} from '../../../src/domain/cad-revisions.ts';
import {useWrite} from './api.ts';
import {affectedTrades,changeWindow} from '../../../src/domain/cad-revisions.ts';
type AreaResult={svg:string;trade:string;checks:number;errorMm:number;holds:number;rooms:number;version:number};
function AreaPreview({report,view,register,path,primary,reference}:{report:ReturnType<typeof compareCad>;view:ModelView;register:Register;path:string;primary:boolean;reference:boolean}){
 const [index,select]=useState(0);
 const [chosen,choose]=useState('');
 const [result,save]=useState<AreaResult>();
 const writer=useWrite();
 const g=view.geometry,grid=view.grids[0],item=report.changes[index];
 if(!item||!g)return null;
 const available=affectedTrades(item.trade);
 const trade=available.find(t=>t===chosen)??available[0];
 const frame=grid&&report.aligned&&changeWindow(item.points,grid,g.mmPerPoint);
 const version=primary?register.version:0;
 const ready=frame&&trade&&g.viewport&&register.canEdit;
 const image=frame&&result&&result.trade===trade&&result.version===version?result.svg.replace(/viewBox="[^"]+"/,'viewBox="'+frame.join(' ')+'"'):undefined;
 function generate(){
 if(!ready||writer.busy)return;
 save(undefined);
 void writer.run<AreaResult>(path+'/area-preview',{trade,frame,source:register.source,version,viewport:g?.viewport},save);
 }
 return <details style={{minWidth:0}}><summary>Regenerate affected area</summary>
 <p>{reference?'Reference only · ':''}Review preview · Saved drawings and approvals stay unchanged. Routing checks cover the full floor.</p>
 <label className="form-field">Changed object<select style={{width:'100%',maxWidth:'100%'}} disabled={writer.busy} value={index} onChange={e=>{select(Number(e.target.value));save(undefined);writer.clearError()}}>
 {report.changes.map((c,i)=><option value={i} key={i}>{i+1} · {c.id} · {c.reason}</option>)}</select></label>
 <label className="form-field">Affected discipline<select style={{maxWidth:'100%'}} disabled={writer.busy} value={trade} onChange={e=>{choose(e.target.value);writer.clearError()}}>
 {available.map(t=><option key={t} value={t}>{{P:'Plumbing',M:'Mechanical',E:'Electrical',FP:'Sprinkler'}[t]}</option>)}</select></label>
 {!frame?<p>Verify a shared grid and unique CAD location before regenerating.</p>:!register.canEdit?<p>Reviewer permission required.</p>:!g.viewport?<p>Confirm the floor view first.</p>:<>
 <button type="button" disabled={writer.busy} onClick={generate}>{writer.busy?'Checking floor…':image?'Refresh area preview':'Generate area preview'}</button>
 {writer.error&&<p role="alert">{writer.error}</p>}
 {image&&result&&<><p role="status">{result.trade} · {result.checks} checkpoints · maximum error {result.errorMm.toFixed(3)} mm · {result.holds} path checks · {result.rooms} flagged rooms on floor</p>
 <img style={{width:'100%',maxHeight:'55vh',objectFit:'contain'}} alt={'Review preview for '+item.id} src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(image)}/>
 <small>Review only · Check connections beyond the highlighted area before approval.</small></>}
 </>}
 </details>
}
type RevisionView=ModelView & {register:Register;additional?:ModelView[]};
function RevisionPanel({current,sheets,path}:{current:RevisionView;sheets:Sheet[];path:string}){
 const sheet=sheets.find(s=>s.id===current.sheet.id)??current.sheet;
 const candidates=baselines(sheet,sheets);
 const [choice,pick]=useState('');
 const alternatives=[...new Map(sheets.filter(s=>s.sha!==sheet.sha&&!candidates.some(c=>c.sha===s.sha&&c.page===s.page)).map(s=>[s.sha+'|'+s.page,s])).values()];
 const previous=choice?[...candidates,...alternatives].find(s=>s.id===choice):preceding(sheet,candidates);
 if(!candidates.length&&!alternatives.length)return null;
 return <section className="panel" aria-label="Architectural revision comparison" style={{minWidth:0,overflowWrap:'anywhere'}}>
 <strong>Architectural revisions · {sheet.number} · {sheet.sha.slice(0,8)}</strong>
 {!candidates.length&&<p>First available version for this floor and layout. Add a revised DWG with the same sheet number, floor and layout to compare changes.</p>}
 <label className="form-field">Compare against<select style={{maxWidth:'100%',width:'100%'}} value={choice} onChange={e=>pick(e.target.value)}>
 <option value="">Automatic · previous upload</option>
 {candidates.map(c=><option key={c.id} value={c.id}>{c.number} · {c.sha.slice(0,8)} · page {c.page}</option>)}
 {!!alternatives.length&&<optgroup label="Other sheets · manual comparison only">{alternatives.map(c=><option key={c.id} value={c.id}>{c.number} · {c.floor} · {c.sha.slice(0,8)}</option>)}</optgroup>}
 </select></label>
 {previous&&alternatives.includes(previous)&&<p role="status">Different sheet, floor or layout. Reference comparison only. Verify the source before treating differences as revisions.</p>}
 {previous?<CompareSource path={path} reference={alternatives.includes(previous)} key={previous.id} current={current} url={path.slice(0,path.lastIndexOf('/'))+'/'+previous.id}/>:candidates.length?<p>Choose a baseline. No unique earlier upload was identified.</p>:null}
 </section>
}
function CompareSource({current,url,path,reference}:{current:RevisionView;url:string;path:string;reference:boolean}){
 const before=useLoad<RevisionView>(url);
 const [limit,show]=useState(30);
 const [pairs,pair]=useState<Record<number,string>>({});
 if(before.error)return <p role="alert">Baseline unavailable. <button type="button" onClick={before.reload}>Retry</button></p>;
 if(!before.data)return <p role="status">Comparing architectural plans…</p>;
 const old=[before.data,...(before.data.additional??[])],now=[current,...(current.additional??[])];
 return <><p>{before.data.sheet.sha.slice(0,8)} → {current.sheet.sha.slice(0,8)} · Walls and CAD symbols · 2 mm limit</p>
 {now.map((v,i)=>{
 const g=v.geometry;
 const matches=old.length===1&&now.length===1?old:old.filter(o=>g?.title&&o.geometry?.title===g.title&&now.filter(n=>n.geometry?.title===g.title).length===1);
 const automatic=matches.length===1?matches[0]:undefined;
 const b=automatic??old.find((_,n)=>pairs[i]===String(n));
 const manual=!automatic&&<label className="form-field">View {i+1} · {g?.title||'Untitled'} · manual reference only
 <select style={{width:'100%',maxWidth:'100%'}} value={pairs[i]??''} onChange={e=>pair({...pairs,[i]:e.target.value})}>
 <option value="">Choose a matching baseline view</option>
 {old.map((o,n)=>{
 const title=o.geometry?.title;
 const taken=title&&old.filter(x=>x.geometry?.title===title).length===1&&now.filter(x=>x.geometry?.title===title).length===1;
 return <option key={n} value={n} disabled={!!taken||!o.geometry||Object.entries(pairs).some(([k,v])=>Number(k)!==i&&v===String(n))}>View {n+1} · {title||'Untitled'}</option>
 })}
 </select></label>;
 if(!g||!b?.geometry)return <div key={i}>{manual}<p>View {i+1} needs a matching architectural plan.</p></div>;
 const report=compareCad(b.geometry,g,b.grids.length===1?b.grids[0]:undefined,v.grids.length===1?v.grids[0]:undefined);
 const impacts=[...new Set(report.changes.map(c=>c.trade))];
 return <div key={i}>{manual}<strong>{g.title||v.sheet.floor} · {report.changes.length} items to review</strong>
 <p>{report.aligned?'Shared grid':'Unregistered preview · verify alignment before relying on offsets'} · {report.checked} baseline objects · {report.skipped} skipped across both scans</p>
 {impacts.length?<><p>Recheck {impacts.join(', ')} before regenerating drawings.</p>
 <AreaPreview key={[i,pairs[i],current.register.source,current.register.version].join(':')} report={report} view={v} path={path} primary={i===0} register={current.register} reference={reference||!automatic}/>
 <details><summary>Review changes</summary>
 {report.changes.slice(0,limit).map((c,j)=><p key={j}><strong>{c.id}</strong> · {c.reason} · {c.trade}</p>)}{report.changes.length>limit&&<button type="button" onClick={()=>show(n=>n+30)}>Show more changes</button>}</details></>:<p>No changes detected in compared objects.</p>}</div>
 })}
 {old.length!==now.length&&<p>View count changed from {old.length} to {now.length}. Review unmatched views separately.</p>}
 <small>Review only. Saved drawings and approvals are unchanged.</small></>
}
function Review({path,sheets,guided,initialViewport}:{path:string;sheets:Sheet[];guided:boolean;initialViewport:string}){
  const state=useLoad<ModelView & {additional?:ModelView[];register:Register;runs:{viewport:string}[]}>(path);
  const [other,setOther]=useState('');
  const [view,setView]=useState(0);
  const [updated,save]=useState<Register>();
  const [trade,choose]=useState(0);
  if(state.error)return <div className="draft-guide" role="alert"><div><strong>Floor preview could not load</strong><p>{state.error.message} Retry this scan before uploading another copy.</p></div><button onClick={state.reload}>Retry floor scan</button><a href={path.split('/architecture/')[0]+'/plans'}>Check plans</a></div>;
  if(!state.data)return <p role="status">{guided?'Reading walls, symbols and dimensions… Keep this page open. No action needed.':'Scanning original DWG labels…'}</p>;
  if(guided)return <><RevisionPanel current={state.data} sheets={sheets} path={path}/><Requirements guided initialViewport={initialViewport} source={state.data} sheets={sheets} path={path.slice(0,path.lastIndexOf("/"))}/></>;
  const views=[state.data,...(state.data.additional??[])];
  const data=views[view]??state.data;
  const primary=data===state.data;
  const register:Register=primary?(updated&&updated.source===state.data.register.source&&updated.version>state.data.register.version?updated:state.data.register):
    {source:state.data.register.source+'-'+data.geometry?.viewport,version:0,answers:{},canEdit:false};
  const checks=views.flatMap(v=>v.geometry?.building?.checks??[]);
  const found=rooms(data);
  const evidence=data.geometry?.building;
  const review=buildingReview(data,evidence);
  const traced=spaces(data);
  const {sheet,areas,common,disciplines,unmatched}=data;
  return <>
    {data.geometry?.viewport&&data.geometry.title&&<SourceRecognition key={data.geometry.viewport} path={path} viewport={data.geometry.viewport}
      title={data.geometry.title} marks={data.geometry.marks} canEdit={state.data.register.canEdit} source={state.data.register.source} version={register.version}/>}
    <Requirements updated={updated} source={state.data} sheets={sheets} path={path.slice(0,path.lastIndexOf("/"))}/>
    {views.length>1&&<>
      <label className="form-field">Drawing view
        <select value={primary?0:view} onChange={e=>{setView(Number(e.target.value));setOther('');}}>
          {views.map(({geometry:g},i)=><option key={i} value={i}>{g?.title||'Untitled'} · CAD {g?.viewport} · {g?.building?.checks.length??0} dimensions</option>)}
        </select>
      </label>
      <p>Sheet total · {checks.length} annotations · {checks.filter(c=>c.delta!==null&&c.delta>gridToleranceMm).length} over 2 mm · {checks.filter(c=>c.delta===null).length} unreadable. Confirm floor titles against the source.</p>
    </>}
    {!primary&&<p>Separate viewport preview. Saved routing answers apply only to the primary view. Shared views use uniquely matched floor grids.</p>}
    {data.geometry&&<Coordination key={view} g={data.geometry}/>}
    {primary&&data.geometry&&<Clarifications path={path} g={data.geometry} register={register} prompts={data.prompts}
      onSave={(r,t)=>{save(r);choose(Math.max(0,trades.findIndex(v=>v===t)));}}/>}
    <p><strong>On hold · Review only</strong> — {sheet.layout} · page {sheet.page} · {areas.length} use categories · {unmatched} unclassified labels</p>
    <details style={{overflowWrap:'anywhere'}}>
      <summary>Building checks · {review.checked} dimensions checked · {review.failed.length} over 2 mm · {review.unknown.length} unreadable</summary>
      <p>Measurements and outlines apply to this view. Confirm structural limits and clear heights independently before routing.</p>
      {[...review.layers].map(([name,ids])=><details key={name}>
        <summary>{name} · {ids.size} possible structural objects</summary>
        <p>{[...ids].join(', ')}</p>
      </details>)}
      {evidence?.notes.map((note,i)=><p key={i}>{note.handle} · {note.text}</p>)}
      <ul>{review.issues.map((issue,i)=><li key={i}>{issue}</li>)}</ul>
    </details>
    <p>{found.length} candidate wall outlines. Check doors, missing spaces and shared boundaries. Dimensions are provisional. The 2 mm checks and engineering review remain required.</p>
    <details>
      <summary>Area review · {traced.regions.length} outlines · {traced.unresolved.length} open tags</summary>
      <div style={{maxHeight:'32vh',overflowY:'auto',overflowWrap:'anywhere'}}>
        <p>All areas are on hold. Supplemental outlines may use slab edges, railings or property lines. Verify actual room boundaries independently.</p>
        {traced.regions.map(({region:r,names},i)=>{
          const points=r.rings[0]!;
          const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
          const x=Math.min(...xs),y=Math.min(...ys);
          return <div key={i} style={{display:'flex',gap:10,alignItems:'center'}}>
            <svg width="84" height="62" style={{flexShrink:0}} aria-label={'Outline '+names.join(', ')}
              viewBox={[x-1,y-1,Math.max(...xs)-x+2,Math.max(...ys)-y+2].join(' ')}>
              <path d={r.rings.map(ring=>'M'+ring.map(p=>p.x+','+p.y).join(' L')+' Z').join(' ')}
                fill="#e5f2fa" fillRule="evenodd" stroke="#18557b" vectorEffect="non-scaling-stroke" strokeDasharray={r.doors.length?'4 3':undefined}/>
            </svg>
            <p><strong>{names.join(' / ')}</strong> · {names.length>1||r.printed.length>1?'Combined outline only · ':''}{(r.area/0.09290304).toFixed(1)} ft² · {r.area.toFixed(2)} m²
              {r.curved?' · Curved wall':''}<br/>{areaReview(r,names)}<br/><small>{r.supplemental?'Supplemental · ':''}{r.layers?.join(', ')}</small>
              {r.doors.map((d,j)=><span key={j}> · Possible doorway {d.handle}, {d.width.toFixed(1)} mm</span>)}</p>
          </div>;
        })}
        {!!traced.unresolved.length&&<p>Open or unresolved · {traced.unresolved.join(', ')}. No area assigned.</p>}
      </div>
    </details>
    <details>
      <summary>Rectangular wall estimates · {found.length}</summary>
      <div style={{maxHeight:'30vh',overflowY:'auto'}}>
      {found.map((r,i)=><div key={i} style={{display:'flex',alignItems:'center',gap:10}}>
        <svg width="72" height="54" style={{flexShrink:0}} viewBox={'0 0 '+r.room.width+' '+r.room.depth} aria-label={r.name+' wall envelope'}>
          <rect width={r.room.width} height={r.room.depth} fill="#e5f2fa" stroke="#18557b" strokeWidth="4" vectorEffect="non-scaling-stroke" strokeDasharray={r.room.gap>0?'4 3':undefined}/>
        </svg>
        <p style={{overflowWrap:'anywhere'}}><strong>{r.name}</strong> · {r.room.width.toFixed(1)} × {r.room.depth.toFixed(1)} mm<br/>
        {r.room.gap>0?'Largest gap '+r.room.gap.toFixed(1)+' mm':'Continuous wall faces'} · CAD {r.room.walls.join(', ')}</p>
      </div>)}
      {!found.length&&<p>No supported rectangular enclosure. Review open, curved or irregular spaces manually.</p>}
      </div>
    </details>
    <div className="actions" style={{flexWrap:'wrap'}}>{disciplines.map((name,i)=>
      <button type="button" key={name} className={trade===i?'primary':'secondary'} aria-pressed={trade===i} onClick={()=>choose(i)}>{name}</button>)}</div>
    {data.geometry&&<TradeDraft labels={areas.flatMap(a=>a.evidence)} key={register.source+":"+register.version+":"+trade} prompts={data.prompts} register={register} geometry={data.geometry} sheet={primary?sheet:{...sheet,number:sheet.number+'-view-'+data.geometry.viewport,floor:data.geometry.title||'Unconfirmed'}} index={trade}/>}
    <p><strong>Inputs needed</strong> · {common[trade]}</p>
    {!areas.length&&<p role="alert">No recognized room labels. Inspect the DWG for outlined text, nested blocks or missing references.</p>}
    <div style={{maxHeight:'34vh',overflowY:'auto',overflowWrap:'anywhere'}}>
      {areas.map(a=><details key={a.name}>
        <summary>{a.name} ({a.evidence.length}) · {a.tasks[trade]}</summary>
        {a.evidence.map((e,i)=><p key={i}>{e.reason} · CAD {e.handle} · sheet X {e.point.x.toFixed(1)} Y {e.point.y.toFixed(1)} pt</p>)}
      </details>)}
    </div>
    {primary&&<label className="form-field">Compare floor footprints
      <select value={other} onChange={e=>setOther(e.target.value)}>
        <option value="">Select a second DWG</option>
        {sheets.filter(s=>s.id!==sheet.id).map(s=><option key={s.id} value={s.id}>{s.number} · {s.floor}</option>)}
      </select>
    </label>}
    {primary&&other&&<Comparison a={data} path={path.slice(0,path.lastIndexOf('/')+1)+other} trade={trade}/>}
    <button className="secondary" onClick={state.reload}>Rescan source</button>
  </>;
}

function Comparison({a,path,trade}:{a:Assessment;path:string;trade:number}){
  const b=useLoad<Assessment>(path);
  if(b.error)return <p role="alert">{b.error.message}</p>;
  if(!b.data)return <p role="status">Checking shared floor grid…</p>;
  const pairs=compareRooms(a,b.data);
  if(!pairs.length)return <p role="status">Comparison blocked. Confirm both floor mappings on the same current XY grid.</p>;
  return <div style={{maxHeight:'26vh',overflowY:'auto'}}>
    <p>{['Review stack and drain continuity','Review ducts and vertical shafts','Review conduit and feeder paths','Review risers and floor penetrations'][trade]}. XY overlaps only. Heights and clearances remain unresolved.</p>
    {pairs.map((p,i)=><details key={i}><summary>{p.name} · {p.walls.length} wall pairs · {p.matches.length} rectangular overlaps · {p.blocked} outlines excluded from area checks</summary>
      <details><summary>{p.repeated.length} matching room footprints within 2 mm</summary>
        <p>Same use category and XY corners only. Verify apartment layouts and riser continuity separately.</p>
        {p.repeated.map((m,j)=><p key={j}>{m}</p>)}
      </details>
      {p.shafts.map((m,j)=><p key={'shaft'+j}>{m}</p>)}
      {p.walls.map((m,j)=><p key={'wall'+j}>{m}</p>)}
      {p.matches.map((m,j)=><p key={j}>{m}</p>)}
      {!p.matches.length&&<p>No overlap established. This does not confirm clearance.</p>}
    </details>)}
  </div>;
}

function TradeDraft({geometry,sheet,index,register,prompts,labels}:{labels:RoomLabel[];prompts:Question[];geometry:Geometry;sheet:Sheet;index:number;register:Register}){
  const [table,setTable]=useState('');
  const [groups,assign]=useState<Record<string,string>>({});
  const [auto,automatic]=useState(true);
  const [envelope,setEnvelope]=useState<Envelope>({});
  const [supply,setSupply]=useState<XY>();
  const [picking,pick]=useState(false);
  const [focus,focusOn]=useState<XY>();
  const [precision,setPrecision]=useState(false);
  const [simulate,toggle]=useState(false);
  const points=previewPoints(geometry,prompts,trades[index]!,register.answers);
  const plan=drawTrade(geometry,index,sheet,register.answers,register.version,simulate?points:{},envelope,labels,supply,{sheet:table,groups});
  if(!plan)return <p>No supported placements on this layout. Check the source.</p>;
  const blocks=plan.marks.filter(m=>m.mode==='block').length;
  const svg='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(plan.svg);
  const selected=plan.demand?.selected;
  const options=plan.demand?.options??[];
  const frame=plan.frame;
  const zoom=!!focus;
  const distance=(a:XY,b:XY)=>Math.hypot(a.x-b.x,a.y-b.y);
  const nearby=(p:XY)=>options.filter(o=>distance(o.point,p)<=24);
  const local=focus?nearby(focus):[];
  const view=focus?[focus.x-32,focus.y-32,64,64]:frame;
  function choosePoint(p:XY){
    if(!focus&&(precision||nearby(p).length>1)){focusOn(p);return}
    setSupply(p);
  }
  function resetView(){focusOn(undefined);setPrecision(false)}
  const file=sheet.number+'-'+plan.trade+'-'+sheet.sha.slice(0,8)+'-R'+register.version+(simulate?'-SIMULATION':'')+(selected?'-TRIAL-'+selected.id:'')+'-QA';
  return <section aria-label="Generated trade drawing">
    <p>Clarification revision {register.version} · {plan.routing.applied.length} answers applied</p>
    {Object.keys(points).length>0&&<button type="button" aria-pressed={simulate} onClick={()=>{assign({});setTable('');setSupply(undefined);pick(false);resetView();setEnvelope({});toggle(!simulate)}}>
      {simulate?'Return to saved routes':'Simulate alternative routes'}
    </button>}
    {simulate&&<p role="status"><strong>Simulation only · {plan.routing.suggested.length} DWG suggestions · {plan.checks.length} held paths.</strong> Entry points may shift to avoid walls. Heights and openings are unverified. No answers saved.</p>}
    {plan.routing.branches.filter(b=>b.alternative).map(b=><p key={b.service+'-'+b.from+'-'+b.to}>
      {b.from} → {b.to} · {b.alternative}
      {b.approvedOpening&&<span> · Wall {b.approvedOpening.wall} · Opening only</span>}
      {plan.checks.find(c=>c.service===b.service&&c.from===b.from&&c.to===b.to)?.contacts.map((c,i)=><span key={i}> · Wall {c.wall} · X {c.xMm.toFixed(3)} Y {c.yMm.toFixed(3)} mm</span>)}
    </p>)}
    <strong>{blocks} CAD references · {plan.marks.length-blocks} proposed symbols</strong>
    <p>Blue shows block origins. Orange shows conceptual room placements. {geometry.skipped} regions withheld. Partial wall reference only. No sizing or coverage verification.</p>
    <strong>{plan.routing.name} · {plan.routing.branches.length} schematic paths · On hold</strong>
    <p>Dashed lines show unverified routes. Red paths contact mapped walls. Purple paths fall within the 2 mm uncertainty band and remain on hold. Crosses mark contacts. Only explicitly approved openings are released from wall review. All other checks remain required.</p>
    <p>{plan.routing.holds.join(' ')} {plan.routing.skipped.length} symbols outside this routing scope. Independent 2 mm checks required.</p>
    {!!plan.checks.length&&<details><summary>Held paths · {plan.checks.length}</summary>
      <p>Source wall handles and local sheet millimetres. These are review points only.</p>
      {plan.checks.map(c=><p key={c.service+'-'+c.from+'-'+c.to}>{c.service} · {c.from} → {c.to} · {c.need} {c.interiorHold?'Check intermediate bends. ':''}
        {[...c.ends,...c.contacts].map((p,i)=><span key={i}> Wall {p.wall??'unidentified'} ({p.xMm.toFixed(2)}, {p.yMm.toFixed(2)}) </span>)}</p>)}
      <a download={file+'-holds.json'} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify({sheet,revision:register.version,trade:plan.trade,simulation:simulate,checks:plan.checks}))}>Download source checks</a>
    </details>}
    {plan.fabrication&&<details>
      <summary>Copper branch review · {plan.fabrication.tees.length} tees · {plan.fabrication.kitchenSleeves.length} kitchen sleeve checks · {plan.fabrication.topology.loops} loops · {plan.fabrication.topology.crossings.length} crossing holds</summary>
      {plan.demand&&<details>
        <summary>Fixture units and supply · {plan.demand.potential} potential combined FU · {plan.demand.unknown} spans without direction</summary>
        <p>{plan.demand.status}. Blue arrows show proposed directions only. All feeds remain on hold.</p>
        <p>Kitchens {plan.demand.kitchen} combined FU ({plan.demand.traced} traced to tees). Bathroom labels {plan.demand.bath} combined FU or {plan.demand.single} for one service.</p>
        <p>Assumes one group per bathroom label and a common cold and heater feed. Verify groups, other fixtures and supply zones. Unassigned loads are excluded from span totals. Do not size mains from this estimate.</p>
        {plan.demand.arrows.map(a=><p key={a.id}>{a.id} · {a.basis} trial · {a.combined?a.combined+' combined kitchen FU downstream':'Demand unknown'}</p>)}
      </details>}
      {plan.domestic&&<details>
        <summary>WPR first pass · {plan.domestic.kitchens.length} kitchen branches · {plan.domestic.bathrooms.length} bathroom labels · {plan.domestic.unsized} spans awaiting sizing</summary>
        <p>Domestic Water §7 · Trial centre lines {domesticRules.slabOffsetMm.join('–')} mm below slab. Lower crossing spans need a calculated drop. Confirm the slab datum, ceiling space and fitting clearance. No fabrication release.</p>
        <p>Insulation {domesticRules.insulationMm} mm up to 2 in. Combined fixture units apply only where the same feed supplies cold and the heater. Mains require a confirmed supply and WPR sizing sheet.</p>
        {plan.domestic.kitchens.map(k=><p key={k.fixture}>Kitchen {k.fixture} · {k.nominalInches} in · {k.fixtureUnits} combined FU · {k.tee} · {k.spans.join(', ')}</p>)}
        {plan.domestic.bathrooms.map(b=><p key={b.handle}>{b.reason} · {b.handle} · {b.nominalInches} in group only · {b.singleFU} single / {b.fixtureUnits} combined FU · Verify group and feed</p>)}
        <details><summary>Span elevations and sizing</summary>{plan.domestic.spans.map(p=><p key={p.id}>{p.label}</p>)}</details>
      </details>}
      {!!plan.fabrication.topology.crossings.length&&<details>
        <summary>Pipe crossings · elevation and clearance preview</summary>
        <p>Red rings mark crossings without a junction. The red line marks the proposed upper span. Trial offsets only. Enter a single conservative pipe envelope in mm for this view. Dimensions are temporary. Both centre lines include a 2 mm position allowance.</p>
        <label><input type="checkbox" checked={auto} onChange={e=>{automatic(e.target.checked);setEnvelope({})}}/> Calculate elevations from underside of slab</label>
        <form key={String(simulate)+String(auto)} onChange={()=>setEnvelope(old=>Object.keys(old).length?{}:old)} onSubmit={event=>{
          event.preventDefault();
          const values=new FormData(event.currentTarget);
          const next:Envelope={};
          for(const key of Object.keys(envelopeFields) as (keyof Envelope)[]){
            const raw=values.get(key);
            if(typeof raw==='string'&&raw.trim())next[key]=Number(raw);
          }
          if(auto)next.slab=Number(values.get("slab"));
          setEnvelope(next);
        }}>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,210px),1fr))',gap:8}}>
            {auto&&<label>Slab underside above floor<input style={{width:'100%',boxSizing:'border-box'}} name="slab" type="number" min="153" max="1000000" step="any" required/></label>}
            {Object.entries(envelopeFields).filter(([key])=>!auto||key!=='base').map(([key,label])=><label key={key}>{label}
              <input style={{width:'100%',boxSizing:'border-box'}} name={key} defaultValue={auto&&key==="insulation"?domesticRules.insulationMm:undefined} type="number" min={key==='od'||key==='reach'?0.001:0} max="1000000" step="any" required/>
            </label>)}
          </div>
          <button type="submit">Calculate all offsets</button>
        </form>
        <p>CL = centre line above floor. Headroom is measured above the insulated upper pipe. Confirm fittings, surrounding services and field elevations before release.</p>
        {plan.vertical?.map((c,i)=><details key={c.horizontal+'-'+c.vertical}>
          <summary>PX-{i+1} · {c.over} over {c.under} · Hold · {c.holds.join(' / ')||'Verify field levels and fittings'}</summary>
          <p>{c.related?'Shared terminal':'Separate routes'} · Available offset space {c.available.toFixed(2)} mm</p>
          {c.upper!==null&&c.lower!==null&&<svg role="img" aria-label={'Proposed section PX-'+(i+1)+' in millimetres'} viewBox="0 0 360 105" style={{width:'100%',maxWidth:480}}>
            <path d="M10 71 H36 V25 H122 V71 H148" stroke="#be123c" strokeWidth="5" fill="none"/>
            <circle cx="79" cy="71" r="9" stroke="#175a85" strokeWidth="4" fill="none"/>
            <g fontSize="12" fill="currentColor">
              <text x="155" y="27">{c.over} · CL {Number(c.upper.toFixed(3))}</text>
              <text x="155" y="50">Nominal gap {Number(c.clear?.toFixed(3))}</text>
              <text x="155" y="74">{c.under} · CL {Number(c.lower.toFixed(3))}</text>
              <text x="10" y="100">Trial section · mm · not to scale</text>
            </g>
          </svg>}
          <p>{c.label}</p>
        </details>)}
      </details>}
      <p>Gold circles mark tee candidates. Confirm flow before assigning run in, run out and branch sizes. Sleeve positions require the riser diagram.</p>
      {plan.fabrication.tees.map(t=><p key={t.fitting}>{t.fitting} · Run {t.run.join(' + ')} · Branch {t.branch}</p>)}
      <p>WPR kitchen reference only · {plan.fabrication.kitchenBasis.fixtureUnits} FU · {plan.fabrication.kitchenBasis.nominalInches} in nominal · {plan.fabrication.kitchenBasis.insulationMm} mm insulation up to 2 in · Preliminary offset {plan.fabrication.kitchenBasis.slabOffsetMm.join('–')} mm below slab. Verify calculator and ceiling coordination before sizing.</p>
      {plan.fabrication.kitchenSleeves.map(k=><details key={k.fixture}>
        <summary>Kitchen {k.fixture} · {k.candidate?'Branch candidate':'Check connection'} · {k.paths.length} {k.paths.length===1?'path':'paths'}</summary>
        <p>{k.hold} Flow and diameter unassigned.</p>
        {k.paths.map(p=><p key={p.spanIds[0]}>{p.spanIds.join(' → ')} · {p.spanMm.toFixed(2)} mm · {p.stop} {p.tee} {p.port} {p.wallHold?'· Wall hold':''}</p>)}
      </details>)}
    </details>}
    {!simulate&&plan.fabrication&&<details>
      <summary>Fabrication review · {plan.fabrication.pipes.length} spans · {plan.fabrication.fittings.length} candidate fittings</summary>
      <p>{plan.fabrication.profile.service} · {plan.fabrication.profile.palette} · {plan.fabrication.profile.material} · Level in ceiling void</p>
      <p>{plan.fabrication.hold}</p>
      <details><summary>Reserve sleeve checks · {plan.fabrication.reserveSleeves.length} wall-hung toilet candidates</summary>
        {plan.fabrication.reserveSleeves.map(s=><p key={s.fixture}>{s.fixture} · {s.source} · {s.hold}</p>)}
      </details>
      <details><summary>Wall connection checks · {plan.fabrication.wallTerminals.length} source blocks</summary>
        {plan.fabrication.wallTerminals.map(t=><p key={t.handle}>{t.handle} · {plan.marks.find(m=>m.handle===t.handle)?.source} · {t.paths.length} paths · {t.spanIds.length} affected spans. {t.evidenceNeeded}</p>)}
      </details>
      <details><summary>Required confirmations</summary><ul>{plan.fabrication.requirements.map(item=><li key={item}>{item}</li>)}</ul></details>
      <details><summary>Fittings and connected spans</summary>
        {plan.fabrication.fittings.map(f=><p key={f.id}>{f.id} · {f.kind} · {f.spanIds.join(', ')}</p>)}
      </details>
      <a download={file+'-fabrication.json'} href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify({sheet,revision:register.version,mmPerPoint:geometry.mmPerPoint,...plan.fabrication}))}>Download held fabrication review</a>
      <table><thead><tr><th>Span</th><th>Source</th><th>Centerline mm</th><th>Wall review</th></tr></thead>
      <tbody>{plan.fabrication.pipes.map(p=><tr key={p.id}><td>{p.id}</td><td>{p.refs.join(', ')}</td><td>{p.spanMm.toFixed(2)}{p.shortReview?' · Check fitting':''}</td><td>{p.wallHold?'Conflict on path':'Check clearance'}</td></tr>)}</tbody></table>
    </details>}
    <details><summary>Route review</summary>
      {plan.routing.branches.map((b,i)=><p key={i}>{b.service} · {b.from} → {b.to} · {b.nearWallMm!==undefined?'Hold · '+b.nearWallMm.toFixed(3)+' mm to wall'+(b.wallEnds?.length?' · End '+b.wallEnds.join(', '):'')+(b.interiorHold?' · Check bends':''):b.crossings.length+' wall contacts'}</p>)}
      <p>Missing service connections {plan.routing.missingServices.join(', ')||'—'}</p>
      <p>Unrouted handles {plan.routing.omitted.join(', ')||'—'}</p>
      <p>Outside scope {plan.routing.skipped.join(', ')||'—'}</p>
    </details>
    {plan.mains&&plan.domestic&&<details>
      <summary>Main sizing · {plan.mains.feed.text}</summary>
      <p>WPR Domestic Water §4 and §7 · Common cold and heater feed trial only. Confirm all loads, pressure zone and actual supply before release. No approvals or saved changes.</p>
      {!plan.mains.directed?<p>Choose a trial water supply below to calculate downstream loads.</p>:<>
        <p role="status">{plan.mains.assigned} of {plan.domestic.bathrooms.length} bathroom groups assigned · {plan.mains.spans.length} non-kitchen spans reviewed · {plan.mains.spans.filter(x=>x.size!==null).length} trial sizes</p>
        <details><summary>Assign bathroom feeds</summary>
          <p>Use a toilet connection only as a provisional group entry. Leave uncertain groups blank. Each connection can represent one group.</p>
          {plan.domestic.bathrooms.map(b=><p key={b.handle}><label>{b.reason} · {b.handle} <select value={groups[b.handle]??''} onChange={e=>assign({...groups,[b.handle]:e.target.value})}>
            <option value="">Unassigned</option>
            {plan.mains?.toilets.map(id=><option value={id} key={id} disabled={groups[b.handle]!==id&&Object.values(groups).includes(id)}>WC {id}</option>)}
          </select></label></p>)}
        </details>
        <form onSubmit={e=>{e.preventDefault();setTable(String(new FormData(e.currentTarget).get('rows')??''))}}>
          <label>WPR sizing rows · FU, US gpm, nominal inches, inside diameter in inches
            <textarea name="rows" rows={3} style={{width:'100%',boxSizing:'border-box'}} defaultValue={table} onChange={()=>setTable('')} placeholder="Paste decimal rows without headings, separated by tabs or commas"/>
          </label>
          <button type="submit">Apply trial rows</button>
        </form>
        {plan.mains.error?<p role="alert">{plan.mains.error}</p>:<p>{plan.mains.count} rows · Exact matches only · Velocity 5–10 ft/s</p>}
        <details><summary>Downstream sizing schedule</summary>
          {plan.mains.spans.map(row=><p key={row.id}>{row.id} · {row.text}</p>)}
        </details>
      </>}
    </details>}
    {plan.demand&&<section aria-label="Trial water supply">
      <strong>Water supply · review only</strong>
      {!simulate?<p>Simulate alternative routes to test a supply point without changing the saved drawing.</p>:!options.length?
        <p>{plan.demand.status}. Selection requires a clear connected tree without a detected service.</p>:<>
        <div className="actions" style={{flexWrap:'wrap'}}>
          <button type="button" aria-pressed={picking} onClick={()=>{resetView();pick(!picking)}}>{picking?'Hide targets':'Select supply on drawing'}</button>
          <select aria-label="Trial supply point" value={selected?.id??''} onChange={e=>{
            const target=options.find(o=>o.id===e.target.value);
            setSupply(target?.point);focusOn(target?.point);pick(true);setPrecision(false);
          }}>
            <option value="">No trial supply</option>
            {options.map(o=><option key={o.id} value={o.id}>{o.id} · {Math.round(o.point.x*geometry.mmPerPoint)}, {Math.round(-o.point.y*geometry.mmPerPoint)} mm</option>)}
          </select>
          {picking&&!zoom&&<button type="button" aria-pressed={precision} onClick={()=>setPrecision(!precision)}>{precision?'Cancel magnification':'Magnify area'}</button>}
          {zoom&&<button type="button" onClick={resetView}>Full drawing</button>}
          {selected&&<>
            {!zoom&&<button type="button" onClick={()=>{pick(true);focusOn(selected.point)}}>Zoom to supply</button>}
            <button type="button" onClick={()=>{setSupply(undefined);resetView()}}>Clear supply</button>
          </>}
        </div>
        {picking&&<p>{zoom?'Magnified view. Choose an exact point below or on the drawing.':precision?'Tap near the pipe to enlarge it.':'Crowded targets magnify first. Select again to apply.'}</p>}
        {zoom&&<div className="actions" style={{flexWrap:'wrap'}}>{local.map(o=><button type="button" key={o.id} style={{minHeight:44,minWidth:48}} aria-pressed={selected?.id===o.id} onClick={()=>setSupply(o.point)}>Use {o.id}</button>)}</div>}
        <p role="status">{selected?'Trial '+selected.id+' · '+plan.demand.arrows.length+' directed spans · '+plan.demand.unknown+' unknown · '+plan.demand.traced+' kitchen FU traced. Bathroom feeds pending.':'Choose a highlighted pipe vertex or use the list. The trial resets when you leave this simulation.'} No service connection or approval is saved.</p>
      </>}
    </section>}
    {picking&&frame&&view&&options.length>0?<svg style={{width:'100%',height:'55vh',background:'white'}} viewBox={view.join(' ')} aria-label="Supply selection drawing"
      onClick={e=>{
        if(zoom)return;
        const matrix=e.currentTarget.getScreenCTM();
        if(!matrix)return;
        const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
        const closest=options.reduce((a,b)=>distance(a.point,p)<=distance(b.point,p)?a:b);
        if(precision||distance(closest.point,p)*Math.hypot(matrix.a,matrix.b)<=20)focusOn(closest.point);
      }}>
      <image href={svg} x={frame[0]} y={frame[1]} width={frame[2]} height={frame[3]}/>
      {(zoom?local:options).map(o=>{
        const radius=options.reduce((size,t)=>t.id===o.id?size:Math.min(size,distance(t.point,o.point)*0.44),zoom?2.5:7);
        return <g key={o.id} role="button" tabIndex={0} aria-label={'Supply '+o.id} aria-pressed={o.id===selected?.id}
        style={{cursor:'pointer'}} onClick={e=>{e.stopPropagation();choosePoint(o.point)}} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choosePoint(o.point)}}}>
        <title>{o.id+' · trial supply'}</title>
        <circle cx={o.point.x} cy={o.point.y} r={radius} stroke="#fff" strokeWidth={radius*0.15} fill={o.id===selected?.id?'#a33100':'#0069bd'}/>
        {zoom&&<text x={o.point.x+radius+0.4} y={o.point.y} fontSize="2" pointerEvents="none">{o.id}</text>}
      </g>})}
      {selected&&<g pointerEvents="none"><circle cx={selected.point.x} cy={selected.point.y} r={zoom?5:12} stroke="#a33100" fill="none" strokeWidth="2"/>
        <text x={selected.point.x+12} y={selected.point.y-12} fontSize={zoom?0:16} fontWeight="bold" fill="#a33100">{selected.id}</text></g>}
    </svg>:<img style={{width:'100%',maxHeight:'55vh',objectFit:'contain'}} src={svg} alt={plan.trade+' preliminary drawing'}/>}
    <p>{plan.legend}</p>
    <a download={file+'.svg'} href={svg}>Download SVG</a>{' · '}
    <a download={file+'.dxf'} href={'data:application/dxf;charset=utf-8,'+encodeURIComponent(plan.dxf)}>Download DXF (local sheet frame, mm)</a>
    <details><summary>Source handles</summary>
      {plan.marks.map(m=><p key={m.handle+m.code}>{m.code} · {m.mode} · {m.handle} · {m.source}</p>)}
    </details>
  </section>;
}

