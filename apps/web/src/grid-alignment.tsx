import { useState } from 'react';
import { alignGrid } from '../../../src/domain/grid-alignment.ts';
import type { GridEvidence, GridMatch } from '../../../src/domain/grid-alignment.ts';
import type { Calibration, Point } from '../../../src/domain/calibration.ts';
import type { CalibrationSource } from '../../../src/domain/floor-setup.ts';
import { useLoad, useWrite } from './api.ts';

type Source = CalibrationSource & { imageUrl: string };
type Cad = { scale: number; dimensions: { id: string; label: string; lengthMm: number; start: Point; end: Point }[] };
type Reference = { floorId: string; name: string; calibrationId: number; transform: Calibration; source: Source; cad: Cad | null; gridEvidence: GridEvidence | null };
type GridOptions = { references: Reference[]; cad: Cad | null; grid: { referenceFloorId: string; referenceCalibrationId: number } | null };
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
export function GridAlignment({path,version,source,evidence,reload}:{
  path:string;version:number;source:Source;evidence:GridEvidence|null;reload:()=>void;
}) {
  const options=useLoad<GridOptions>(path+'/grid-alignment');
  const [choice,setChoice]=useState('');
  const [matches,setMatches]=useState<MatchInput[]>(empty);
  const [confirmed,setConfirmed]=useState(false);
  const write=useWrite();
  const reference=options.data?.references.find(r=>r.floorId===choice);
  const copy=reference && reference.source.sourcePageId===source.sourcePageId && reference.source.sourceVersion===source.sourceVersion && reference.gridEvidence;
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
  if(evidence) return <section className="panel"><h2>Building grid</h2>
    <p role="status">Aligned to building grid · maximum error {Math.max(...evidence.errorsMm).toFixed(3)} mm (limit 2 mm).</p>
    <p>Three checkpoint errors: {evidence.errorsMm.map(e=>e.toFixed(3)+' mm').join(', ')}.</p></section>;
  return <section className="panel form-stack">
    <h2>Building grid alignment</h2>
    <p>Pick three matching, non-collinear physical building points. A and B establish the alignment; C independently verifies it. Existing calibrations and drawing revisions are not replaced.</p>
    {options.error&&<p role="alert">{options.error.message}</p>}
    {!options.data&&!options.error&&<p>Loading reference floors…</p>}
    {options.data&&!options.data.references.length&&<p>Confirm a reference floor calibration before aligning another floor.</p>}
    {Boolean(options.data?.references.length)&&<label>Reference floor<select aria-label="Reference floor" value={choice} onChange={event=>{
      const next=options.data?.references.find(r=>r.floorId===event.target.value);
      setChoice(event.target.value);setConfirmed(false);
      if(next?.gridEvidence&&next.source.sourcePageId===source.sourcePageId&&next.source.sourceVersion===source.sourceVersion) {
        setMatches(next.gridEvidence.matches.map(m=>({reference:asText(m.target),target:asText(m.target)})));
      } else setMatches(empty());
    }}><option value="">Select a confirmed reference floor</option>{options.data?.references.map(r=><option key={r.floorId} value={r.floorId}>{r.name}</option>)}</select></label>}
    {reference&&<>
      {copy?<p>Identical source sheet and version: reuse its verified grid points without refitting the calibration.</p>:<>
      <div className="sheet-fields">{([{label:'Reference plan',sheet:reference.source},{label:'Target plan',sheet:source}]).map(({label,sheet})=><div key={label}>
        <h3>{label}</h3><a href={sheet.imageUrl} target="_blank" rel="noreferrer">Open full-size plan</a>
        <img src={sheet.imageUrl} alt={label} style={{width:'100%',height:'auto'}}/></div>)}</div>
      {matches.map((m,i)=><div className="setup-point-grid" key={i}>
        <MatchPoint label={'Reference '+['A','B','C'][i]} value={m.reference} cad={reference.cad} onChange={p=>update(i,'reference',p)}/>
        <MatchPoint label={'Target '+['A','B','C'][i]} value={m.target} cad={options.data?.cad??null} onChange={p=>update(i,'target',p)}/>
      </div>)}
      </>}
      {preview&&<p role="status">{preview.verification.passed?'Grid check passed':'Grid check failed'} · {preview.errorsMm.map((e,i)=>['A','B','C'][i]+': '+e.toFixed(3)+' mm').join(' · ')} (limit 2 mm each).</p>}
      {error&&<p className="error" role="alert">{error}</p>}
      <label className="inline"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I verified these are the same physical points on both plans.</label>
      <button disabled={!confirmed||!preview?.verification.passed||write.busy} onClick={()=>void write.run(path+'/grid-alignment',{mappingVersion:version,referenceFloorId:reference.floorId,referenceCalibrationId:reference.calibrationId,matches:parsed},reload)}>{write.busy?'Lining up floors…':'Apply building grid alignment'}</button>
      {write.error&&<p role="alert" className="error">{write.error}</p>}
    </>}
  </section>;
}
