import { sheetToWorldRaw, worldToSheet } from '../../../src/domain/calibration.ts';
import { snapToPlanLine, type PlanLine } from '../../../src/domain/plan-lines.ts';
import { useEffect, useRef, useState } from 'react';
import { alignGrid } from '../../../src/domain/grid-alignment.ts';
import type { GridEvidence, GridMatch } from '../../../src/domain/grid-alignment.ts';
import type { Calibration, Point } from '../../../src/domain/calibration.ts';
import type { CalibrationSource } from '../../../src/domain/floor-setup.ts';
import { useLoad, useWrite } from './api.ts';

type Source = CalibrationSource & { imageUrl: string };
type Cad = { scale: number; dimensions: { id: string; label: string; lengthMm: number; start: Point; end: Point }[] };
type Reference = { floorId: string; name: string; calibrationId: number; transform: Calibration; source: Source & {mappingVersion:number}; cad: Cad | null; gridEvidence: GridEvidence | null };
type GridOptions = { member:boolean; baseRevision:number; references: Reference[]; cad: Cad | null; grid: { referenceFloorId: string; referenceCalibrationId: number } | null };
type TextPoint = { x: string; y: string };
type MatchInput = { reference: TextPoint; target: TextPoint };
const empty = () => Array.from({length:3},()=>({reference:{x:'',y:''},target:{x:'',y:''}}));
const asText = (p: Point) => ({x:String(p.x),y:String(p.y)});
function parse(p: TextPoint): Point | null {
  return p.x.trim() && p.y.trim() && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) ? {x:Number(p.x),y:Number(p.y)} : null;
}
function MatchPoint({label,value,onChange,cad}: {label:string;value:TextPoint;onChange:(p:TextPoint)=>void;cad:Cad|null}) {
  return <fieldset className="setup-coordinates"><legend>{label} (PDF points)</legend>
    {cad && <label>CAD endpoint<select aria-label={label+' CAD endpoint'} value="" onChange={event=>{
      const [index,end]=event.target.value.split(':');
      const d=cad.dimensions[Number(index)];
      if (d && (end==='start'||end==='end')) onChange(asText(d[end]));
    }}><option value="">Choose a native dimension endpoint</option>
      {cad.dimensions.flatMap((d,index)=>['start','end'].map(end=><option key={index+':'+end} value={index+':'+end}>{d.label} ({d.id}) · {end}</option>))}
    </select></label>}
    <label>X<input aria-label={label+' X'} type="number" step="any" value={value.x} onChange={e=>onChange({...value,x:e.target.value})}/></label>
    <label>Y<input aria-label={label+' Y'} type="number" step="any" value={value.y} onChange={e=>onChange({...value,y:e.target.value})}/></label>
  </fieldset>;
}
type Mark = readonly [string, Point|null];
function Plan({sheet,label,marks,lines,pick,overlay,onReady}:{
  sheet:Source; label:string; marks:readonly Mark[]; lines?:PlanLine[]|undefined;
  pick?:(p:Point)=>void; overlay?:{source:Source;matrix:string}; onReady?:(ok:boolean)=>void;
}) {
  const panel=useRef<HTMLDivElement>(null);
  const [zoom,setZoom]=useState(1);
  const [alpha,opacity]=useState(50);
  const [snap,toggle]=useState(true);
  const [failed,fail]=useState(false);
  const [images,setImages]=useState(0);
  function loaded(bit:number) {
    setImages(prev=>prev|bit);
  }
  const ready=images===(overlay?3:1)&&!failed;
  useEffect(()=>{onReady?.(ready)},[ready,onReady]);
  function focus(z:number,p?:Point){
    const el=panel.current;
    if(!el)return;
    const x=p?p.x/sheet.widthPoints:(el.scrollLeft+el.clientWidth/2)/el.scrollWidth;
    const y=p?p.y/sheet.heightPoints:(el.scrollTop+el.clientHeight/2)/el.scrollHeight;
    setZoom(z);
    requestAnimationFrame(()=>el.scrollTo(x*el.scrollWidth-el.clientWidth/2,y*el.scrollHeight-el.clientHeight/2));
  }
  return <div style={{minWidth:0}}>
    <div className="actions" style={{flexWrap:'wrap'}}>
      <button onClick={()=>focus(1)}>Fit</button>
      <button disabled={zoom===1} onClick={()=>focus(zoom/2)}>−</button>
      <button disabled={zoom>=512} onClick={()=>focus(zoom*2)}>Zoom in</button>
      {marks.map(([letter,p])=>p&&<button key={letter} onClick={()=>focus(Math.max(8,zoom),p)}>Find {letter}</button>)}
    </div>
    {pick&&<label className="inline"><input type="checkbox" checked={snap&&!!lines?.length} disabled={!lines?.length} onChange={e=>toggle(e.target.checked)}/>{lines?.length?'Snap to plan lines':'Free pick · no lines loaded'}</label>}
    {overlay&&<label>Target opacity {alpha}%<input type="range" min="0" max="100" value={alpha} onChange={e=>opacity(Number(e.target.value))}/></label>}
    {failed&&<p role="alert">Plan unavailable. Reopen setup to retry.</p>}
    <div ref={panel} style={{overflow:'auto',maxHeight:'48vh'}}>
      <div style={{position:'relative',overflow:'hidden',width:zoom*100+'%'}}>
        <img src={sheet.imageUrl} alt={label} onLoad={()=>loaded(1)} onError={()=>fail(true)}
          style={{display:'block',width:'100%',maxWidth:'none',cursor:pick?'crosshair':'default'}}
          onClick={e=>{
            if(!pick||!ready)return;
            const box=e.currentTarget.getBoundingClientRect();
            const p={x:(e.clientX-box.left)*sheet.widthPoints/box.width,y:(e.clientY-box.top)*sheet.heightPoints/box.height};
            pick(snap&&lines?snapToPlanLine(p,lines,8*sheet.widthPoints/box.width):p);
          }}/>
        {overlay&&<svg style={{position:'absolute',inset:0,width:'100%',height:'100%'}} viewBox={[0,0,sheet.widthPoints,sheet.heightPoints].join(' ')} preserveAspectRatio="none">
          <image href={overlay.source.imageUrl} width={overlay.source.widthPoints} height={overlay.source.heightPoints} transform={overlay.matrix}
            opacity={alpha/100} preserveAspectRatio="none" onLoad={()=>loaded(2)} onError={()=>fail(true)}/>
        </svg>}
        {marks.map(([letter,p])=>p&&<b key={letter} style={{position:'absolute',pointerEvents:'none',left:p.x/sheet.widthPoints*100+'%',top:p.y/sheet.heightPoints*100+'%',transform:'translate(-50%,-50%)',background:'#134b78',color:'white',padding:'2px 5px',borderRadius:'50%'}}>{letter}</b>)}
      </div>
    </div>
  </div>;
}

function Picker({path,version,...props}:Parameters<typeof Plan>[0]&{path:string;version:number}){
  const lines=useLoad<PlanLine[]>(path+'/calibration-lines?mappingVersion='+version);
  return <Plan {...props} lines={lines.data}/>;
}
function matrix(from:Calibration,to:Calibration){
  const project=(x:number,y:number)=>worldToSheet(sheetToWorldRaw({x,y},from),to);
  const o=project(0,0), x=project(1,0), y=project(0,1);
  return 'matrix('+[x.x-o.x,x.y-o.y,y.x-o.x,y.y-o.y,o.x,o.y].join(' ')+')';
}
export function GridAlignment({path,version,source,evidence,reload,saved,floorId,name}:{
  saved:import('./floor-calibration.tsx').SavedCalibration|null;floorId:string;name:string;
  path:string;version:number;source:Source;evidence:GridEvidence|null;reload:()=>void;
}) {
  const options=useLoad<GridOptions>(path+'/grid-alignment');
  const [choice,setChoice]=useState('');
  const [matches,setMatches]=useState<MatchInput[]>(empty);
  const [confirmed,setConfirmed]=useState(false);
  const write=useWrite();
  const reference=options.data?.references.find(r=>r.floorId===choice);
 useEffect(()=>{
   const data=options.data;
   if(!data?.grid||data.member||choice)return;
   const root=data.references.find(r=>r.calibrationId===data.grid?.referenceCalibrationId);
   if(root){setChoice(root.floorId);setConfirmed(false);setMatches(empty());}
 },[options.data,choice]);
  const grid=options.data?.grid;
  const copy=reference && reference.calibrationId!==grid?.referenceCalibrationId && reference.source.sourcePageId===source.sourcePageId && reference.source.sourceVersion===source.sourceVersion && reference.gridEvidence;
  const parsed=matches.map(m=>({reference:parse(m.reference),target:parse(m.target)}));
  const ready=parsed.every(p=>p.reference&&p.target);
  let preview:ReturnType<typeof alignGrid>|undefined;
  let error='';
  if(reference&&ready) try {
    preview=alignGrid(reference.transform,reference.source,source,parsed as GridMatch[],options.data?.cad?.scale);
  } catch(e) {error=e instanceof Error?e.message:'Check the grid points.';}
  function update(i:number,side:keyof MatchInput,point:TextPoint){
    setConfirmed(false);
    setMatches(prev=>prev.map((m,j)=>j===i?{...m,[side]:point}:m));
  }
  const [active,selectPoint]=useState(0);
  const [loaded,setLoaded]=useState(false);
  if(saved&&(!grid||options.data?.member)){
    const {inputs,verification}=saved;

    const marks=[['A',inputs.sheetAnchor],...(inputs.method==='distance'?[['B',inputs.sheetEnd] as const]:[]),['C',inputs.check.sheet]] as const;
    return <section className="panel form-stack">
      <h2>Building grid · {name}</h2>
      <p>A marks the origin anchor{inputs.method==='distance'?', B sets distance':''} and C checks scale. Verify these locations on the plan.</p>
      <Plan sheet={source} label={'Calibration points for '+name} marks={marks} onReady={setLoaded}/>
      {evidence&&<p>Aligned · maximum checkpoint error {Math.max(...evidence.errorsMm).toFixed(3)} mm.</p>}
      <p>Anchor X {inputs.worldAnchor.x} · Y {inputs.worldAnchor.y} mm · Rotation {inputs.rotationDegrees}° · C error {verification.errorMm.toFixed(3)} mm</p>
      {options.error?<p role="alert">{options.error.message}</p>:!options.data?<p>Loading grid…</p>:grid?.referenceFloorId===floorId?
        <p role="status">Reference floor confirmed. Return to the Risers tab to continue.</p>:
        <><p>{grid?'Changing the reference keeps all aligned floors and drawings in the same building coordinates.':'Set this floor as the reference, then match other floors to it.'}</p>
          <label className="inline"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I checked the marks and orientation. Use {name} as the reference.</label>
          <button disabled={!loaded||!confirmed||!verification.passed||!saved.id||write.busy} onClick={()=>void write.run(path+'/grid-reference',{mappingVersion:version,calibrationId:saved.id,previousId:grid?.referenceCalibrationId,confirmed:true},options.reload)}>{grid?'Change reference floor':'Confirm reference floor'}</button>
          {write.error&&<p role="alert">{write.error}</p>}</>}
    </section>;
  }
  const base=options.data?.baseRevision??0;
  return <section className="panel form-stack">
    <h2>Building grid alignment · {name}</h2>
    <p>{saved?'Calibrated independently. Align this floor to enable risers. ':''}Match A and B, then check C away from their line. Compare both plans before saving.</p>
    {base>0&&<p>Revision {base+1} will keep objects in place on the sheet and update their building coordinates. Earlier revisions stay available.</p>}
    {options.error&&<p role="alert">{options.error.message}</p>}
    {!options.data&&!options.error&&<p>Loading reference floors…</p>}
    {options.data&&!options.data.references.length&&<p>Confirm a reference floor calibration before aligning another floor.</p>}
    {Boolean(options.data?.references.length)&&<label>Reference floor<select aria-label="Reference floor" value={choice} onChange={event=>{
      const next=options.data?.references.find(r=>r.floorId===event.target.value);
      setChoice(event.target.value);setConfirmed(false);setLoaded(false);selectPoint(0);
      if(next?.gridEvidence&&next.calibrationId!==grid?.referenceCalibrationId&&next.source.sourcePageId===source.sourcePageId&&next.source.sourceVersion===source.sourceVersion) {
        setMatches(next.gridEvidence.matches.map(m=>({reference:asText(m.target),target:asText(m.target)})));
      } else setMatches(empty());
    }}><option value="">Select a confirmed reference floor</option>{options.data?.references.map(r=><option key={r.floorId} value={r.floorId}>{r.name}</option>)}</select></label>}
    {reference&&<>
      {copy?<p>Identical source sheet and version: reuse its verified grid points without refitting the calibration.</p>:<>
      <label>Point to match<select value={active} onChange={e=>selectPoint(Number(e.target.value))}>{['A','B','C'].map((letter,i)=><option key={letter} value={i}>{letter}</option>)}</select></label>
      <p>Tap the same location on both plans for each point. Use the coordinate fields for fine adjustments.</p>
      <div className="sheet-fields">{([{label:'Reference plan',sheet:reference.source},{label:'Target plan',sheet:source}]).map(({label,sheet})=><div key={label}>
        <h3>{label}</h3><a href={sheet.imageUrl} target="_blank" rel="noreferrer">Open full-size plan</a>
        <Picker key={sheet.imageUrl+label} label={label} sheet={sheet}
          path={sheet===source?path:path.slice(0,path.lastIndexOf('/')+1)+reference.floorId}
          version={sheet===source?version:reference.source.mappingVersion}
          marks={parsed.map((m,i)=>['ABC'[i]!,sheet===source?m.target:m.reference] as const)}
          pick={p=>update(active,sheet===source?'target':'reference',asText(p))}/>
      </div>)}</div>
      {matches.map((m,i)=><div className="setup-point-grid" key={i}>
        <MatchPoint label={'Reference '+['A','B','C'][i]} value={m.reference} cad={reference.cad} onChange={p=>update(i,'reference',p)}/>
        <MatchPoint label={'Target '+['A','B','C'][i]} value={m.target} cad={options.data?.cad??null} onChange={p=>update(i,'target',p)}/>
      </div>)}
      </>}
      {preview&&<p role="status">{preview.verification.passed?'Point distances passed · review overlay':'Grid check failed'} · {preview.errorsMm.map((e,i)=>['A','B','C'][i]+': '+e.toFixed(3)+' mm').join(' · ')} (limit 2 mm each).</p>}
      {error&&<p className="error" role="alert">{error}</p>}
      {preview?.verification.passed&&<>
        <h3>Check the overlay</h3>
        <p>Fade {name} over {reference.name}. Check columns or walls away from the marks. All three points can pass with the same offset.</p>
        <Plan key={reference.calibrationId} label="Reference overlay" sheet={reference.source} onReady={setLoaded}
          overlay={{source,matrix:matrix(copy?reference.transform:preview.transform,reference.transform)}}
          marks={parsed.map((m,i)=>['ABC'[i]!,m.reference] as const)}/>
        <label className="inline"><input type="checkbox" disabled={!loaded} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I checked the overlay and matching physical points.{saved?' Replace the active calibration with this alignment.':''}{base>0?' Create the new revision.':''}</label>
      </>}
      <button disabled={!loaded||!confirmed||!preview?.verification.passed||write.busy} onClick={()=>void write.run(path+'/grid-alignment',{mappingVersion:version,reviewedOverlay:true,priorId:saved?.id??null,baseRevision:base,referenceFloorId:reference.floorId,referenceCalibrationId:reference.calibrationId,matches:parsed},()=>{setConfirmed(false);options.reload();reload()})}>{write.busy?'Lining up floors…':'Apply building grid alignment'}</button>
      {write.error&&<p role="alert" className="error">{write.error}</p>}
    </>}
  </section>;
}
