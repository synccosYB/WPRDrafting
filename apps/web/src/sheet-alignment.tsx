import { useState } from 'react';
import { alignSheets,mapSymbols } from '../../../src/domain/sheet-alignment.ts';
import type { AiReferenceOptions,Registration } from '../../../src/domain/ai-drafting.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';

export function AlignmentReport({registration}:{registration:Registration}) {
  const {result,input}=registration;
  const projections=mapSymbols(input.symbols,result);
  return <div className="form-stack">
    <strong>{result.passed?'Alignment passed':'Placement blocked'} · max {result.maximum.toFixed(4)} mm</strong>
    <small>{registration.label}</small>
    <table><thead><tr><th>Landmark</th><th>Role</th><th>Error (mm)</th></tr></thead>
      <tbody>{result.errors.map(r=><tr key={r.name}><td>{r.name}</td><td>{r.control?'Fit':'Check'}</td>
        <td>{r.mm.toFixed(4)}{r.mm>2?' ✕':''}</td></tr>)}</tbody></table>
    {!result.passed && <small>One or more points exceed 2 mm. Evidence review only.</small>}
    {projections.length>0 && <><strong>Projected centers · architectural PDF points</strong>
      {projections.map((p,i)=><small key={i}>{p.name} · {p.position.x.toFixed(4)}, {p.position.y.toFixed(4)} · {p.inside?'Review':'Outside control area — do not place'}</small>)}
      <small>Registration checks the sheets. Each fixture still needs independent verification.</small></>}
    <details><summary>Source coordinates</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{input.rows}{'\n'}{input.symbols}</pre></details>
  </div>;
}

export function AlignmentEditor({sheets,session,scope,change}:{sheets:AiReferenceOptions['sheets'];session:DraftSession;
  scope:AiReferenceOptions;change:(value:Registration['input']|null|undefined)=>void}) {
  const [id,select]=useState('');
  const [controls,setControls]=useState(3);
  const [rows,setRows]=useState('');
  const [symbols,setSymbols]=useState('');
  const [verified,verify]=useState(false);
  const sheet=sheets.find(s=>s.id===id);
  const {sourceId,fingerprint}=scope;
  let preview:Registration|undefined,message='';
  if(sheet?.widthPoints && sheet.heightPoints && session.source && session.calibration?.status==='confirmed' && fingerprint && sourceId && rows.trim()) {
    try {
      const result=alignSheets(rows,sheet as {widthPoints:number;heightPoints:number},
        {widthPoints:session.source.widthPoints,heightPoints:session.source.heightPoints},session.calibration.scale,controls);
      mapSymbols(symbols,result);
      preview={label:sheet.label,input:{controls,sheetId:id,sourceId,fingerprint,rows,symbols,verified:true},result};
    } catch(error) {message=error instanceof Error?error.message:'Check the coordinates.';}
  }
  function reset(active:boolean) {verify(false);change(active?null:undefined);}
  return <details><summary>Align plumbing to architecture</summary>
    <div className="form-stack">
      <label className="form-field">Plumbing reference<select style={{maxWidth:'100%'}} value={id} onChange={e=>{
        select(e.target.value);setRows('');setSymbols('');reset(Boolean(e.target.value));
      }}><option value="">No alignment</option>{sheets.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      {sheet && <>
        <a href={sheet.href} target="_blank" rel="noreferrer">Open reference sheet</a>
        <small>Use displayed PDF points from the top left. List fit controls first, then at least 3 separate checks. Maximum error 2 mm.</small>
        <label className="form-field">Fit controls<input type="number" min="3" max="29" value={controls} onChange={e=>{setControls(Number(e.target.value));reset(true);}}/></label>
        <label className="form-field">Common points<textarea rows={6} placeholder="Name, plumbing X, Y, architectural X, Y" maxLength={6000} value={rows}
          onChange={e=>{setRows(e.target.value);reset(true);}}/></label>
        <label className="form-field">Plumbing symbols (optional)<textarea rows={3} placeholder="Tag, plumbing X, Y" value={symbols} maxLength={4000}
          onChange={e=>{setSymbols(e.target.value);reset(true);}}/></label>
        {message && <small role="alert">{message}</small>}
        {preview && <><AlignmentReport registration={preview}/>
          <label><input type="checkbox" checked={verified} onChange={e=>{verify(e.target.checked);change(e.target.checked?preview?.input:null);}}/> I verified the paired landmarks and source symbols on these sheets.</label></>}
      </>}
    </div>
  </details>;
}
