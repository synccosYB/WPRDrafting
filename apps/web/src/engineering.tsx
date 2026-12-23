import {useState} from 'react';
import {acceptable,engineering,resolveStudies,roomDecision,plumbingFields,routeFields,fields,inputs,type Basis,type Field,type Study} from '../../../src/domain/engineering.ts';
import type {assemble} from '../../../src/domain/dwg-building.ts';
import {useWrite} from './api.ts';

type Level=ReturnType<typeof assemble>['levels'][number];
type Worksheet={initialTrade?:number;level:Level;room:Level['spaces'][number];path:string;source:string;canEdit:boolean;
  resolve:ReturnType<typeof resolveStudies>;saved?:Study;onSave:(s:Study)=>void};
const notes=[
  'Use confirmed fixture groups and an exact WPR demand row. Velocity alone does not establish residual pressure.',
  'Sensible load estimate only. Confirm envelope, latent loads, occupancy and ventilation independently.',
  'Enter watts per device to group circuits. A saved room total takes precedence. Verify balanced three-phase loads, conductor sizes and protection.',
  'Enter a referenced operating group and water supply at the same flow and pressure condition. Use zero hose allowance only with a documented basis. Verify ceiling obstructions and hydraulic losses.'
];
export function Engineering({initialTrade=0,level,room,path,source,canEdit,saved,onSave,resolve}:Worksheet){
  const [draft,edit]=useState<Basis>(()=>saved?.basis??{reference:'',values:{}});
  const [trade,choose]=useState(initialTrade);
  const [service,selectService]=useState(()=>/\broof\b/i.test(room.name)?2:0);
  const [dirty,change]=useState(false);
  const write=useWrite();
  const effective=resolve(room,draft);
  const fromSaved=resolve(room);
  const result=engineering(level,room,effective.basis);
  const row=result.reviews[trade]!;
  const savedRows=roomDecision(level,room,fromSaved.study,fromSaved.shared);
  const active=savedRows[trade]!;
  const viewport=level.source.geometry?.viewport;
  const handle=room.handles[0];
  const invalid=Object.entries(draft.values).some(([k,n])=>!acceptable(k as Field,n));
  const set=(next:Basis)=>{change(true);edit(next);write.clearError();};
  function update(k:Field,value:string){
    const values={...draft.values};
    if(value==='')delete values[k];else values[k]=Number(value);
    set({...draft,values});
  }
  return <section aria-label="Engineering calculations" style={{minWidth:0,overflowWrap:'anywhere',marginBlock:12}}>
    <strong>Engineering calculations · {room.name} · CAD {handle}</strong>
    <p>{result.area===null?'Area held pending geometry checks':result.area.toFixed(3)+' m² checked footprint'} · {dirty?'Unsaved changes':saved?'Saved revision '+saved.version:fromSaved.shared.length?'Shared criteria':'No saved inputs'}</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
      {savedRows.map((r,i)=><button key={r.discipline} type="button" className="secondary" aria-pressed={i===trade}
        onClick={()=>choose(i)}>{r.discipline} · {r.proposal?'Ready':'Held'}</button>)}
    </div>
    <p><strong>{row.discipline} · {dirty?'Unsaved preview':active.proposal?'Sizing proposal ready':'Sizing held'}</strong></p>
    {!dirty&&active.proposal&&<small>Revision {active.proposal.revision} · {active.proposal.reference} · {active.proposal.source.slice(0,12)} · CAD {handle}</small>}
    {row.reasons.map(r=><div key={r}>{r}</div>)}
    {row.marks.length>0&&<p>Assigned CAD evidence · {row.marks.join(', ')}</p>}
    {trade===0&&result.automatic.includes('baths')&&canEdit&&<button type="button" className="secondary"
      disabled={write.busy} onClick={()=>set({...draft,values:{...draft.values,baths:result.values.baths,kitchens:result.values.kitchens}})}>
      Confirm suggested fixture groups
    </button>}
    <p>{notes[trade]}</p>
    {effective.shared.length>0&&<p>Shared criteria · {effective.basis.reference}. Enter a room value to override.</p>}
    {effective.conflicts.filter(k=>fields[trade]!.includes(k)).map(k=><p key={k}>Shared values disagree. Enter {inputs[k]} for this room.</p>)}
    {!room.recovered&&!room.kind&&!room.flags.length&&canEdit&&<label style={{display:'block'}}>
      <input type="checkbox" disabled={write.busy} checked={!!draft.reuse} onChange={e=>set({...draft,reuse:e.target.checked})}/>
      Use my referenced rates and limits for other “{room.name}” rooms on this floor
    </label>}
    <small>Room totals, circuit reservations, pressure readings and equipment sizes stay local. Calculated values update with the drawing.</small>
    <label className="form-field">Design basis or reference
      <input maxLength={500} placeholder="Drawing, schedule or approved calculation" value={draft.reference} disabled={write.busy||!canEdit} onChange={e=>set({...draft,reference:e.target.value})}/>
    </label>
    {trade===0&&<label className="form-field">Plumbing service
      <select value={service} onChange={e=>selectService(Number(e.target.value))}>
        {plumbingFields.map((group,i)=><option key={group.name} value={i}>{group.name}</option>)}
      </select>
    </label>}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,210px),1fr))',gap:8}}>
      {(trade===0?plumbingFields[service]!.keys:fields[trade]!).map(k=><label key={k} className="form-field" style={{minWidth:0}}>{inputs[k]}{routeFields[trade]!.includes(k)&&" · route check"}
        <input type="number" min={k==='sanitaryInvert'||k==='stormInvert'?undefined:0} step="any" inputMode="decimal" style={{minWidth:0,width:'100%'}}
          disabled={write.busy||!canEdit} value={draft.values[k]??''}
          aria-invalid={draft.values[k]!==undefined&&!acceptable(k,draft.values[k]!)}
          placeholder={draft.values[k]===undefined&&result.values[k]!==undefined?String(result.values[k]):undefined}
          onChange={e=>update(k,e.target.value)}/>
        {result.automatic.includes(k)&&<small>Calculated · {result.values[k]}</small>}
        {effective.shared.includes(k)&&<small>Shared · {result.values[k]}</small>}
      </label>)}
    </div>
    <div aria-live="polite">
      {!!row.missing.length&&<p>Pending · {row.missing.join(' · ')}</p>}
      {row.layoutPoints.length>0&&<details><summary>Proposed sprinkler centers · {row.layoutPoints.length} · sheet coordinates</summary>
        {row.layoutPoints.map((p,i)=><div key={i}>{i+1} · X {p.x.toFixed(4)} · Y {p.y.toFixed(4)}</div>)}
      </details>}
      {!row.geometryHeld&&Object.entries(row.output).map(([label,n])=><div key={label}>{label} <strong>{Number(n.toPrecision(7))}</strong></div>)}
    </div>
    {canEdit&&<button type="button" className="secondary" disabled={!dirty||!viewport||!handle||write.busy||invalid||!draft.reference.trim()||!Object.keys(draft.values).length}
      onClick={()=>void write.run<Study>(path+'/engineering',{source,viewport,handle,version:saved?.version??0,basis:draft},
        s=>{onSave(s);edit(s.basis);change(false);})}>{write.busy?'Saving…':'Save room inputs'}</button>}
    {invalid&&<p role="alert">Correct invalid values before saving. Check all disciplines.</p>}
    {write.error&&<p role="alert">{write.error}</p>}
    <small> One saved room revision drives all disciplines. Drawing approval requires separate review.</small>
  </section>;
}
