import {useState} from 'react';
import {acceptable,engineering,fields,inputs,type Basis,type Field,type Study} from '../../../src/domain/engineering.ts';
import type {assemble} from '../../../src/domain/dwg-building.ts';
import {useWrite} from './api.ts';

type Level=ReturnType<typeof assemble>['levels'][number];
type Worksheet={level:Level;room:Level['spaces'][number];path:string;source:string;canEdit:boolean;
  saved?:Study;onSave:(s:Study)=>void};
const notes=[
  'Use confirmed fixture groups and an exact WPR demand row. Velocity alone does not establish residual pressure.',
  'Sensible load estimate only. Confirm envelope, latent loads, occupancy and ventilation independently.',
  'Use line voltage and balanced loads for three phases. Verify dedicated circuits, protection and conductor sizes.',
  'Uniform discharge estimate only. Verify obstructions, actual spacing, remote area, hose demand and network losses.'
];
export function Engineering({level,room,path,source,canEdit,saved,onSave}:Worksheet){
  const [draft,edit]=useState<Basis>(()=>saved?.basis??{reference:'',values:{}});
  const [trade,choose]=useState(0);
  const [dirty,change]=useState(false);
  const write=useWrite();
  const result=engineering(level,room,draft);
  const row=result.reviews[trade]!;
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
    <p>Review only · {result.area===null?'Area held pending geometry checks':result.area.toFixed(3)+' m² checked footprint'} · {dirty?'Unsaved changes':saved?'Saved revision '+saved.version:'No saved inputs'}</p>
    <label className="form-field">Discipline
      <select value={trade} onChange={e=>choose(Number(e.target.value))}>
        {result.reviews.map((r,i)=><option key={i} value={i}>{r.discipline}</option>)}
      </select>
    </label>
    <p>{notes[trade]}</p>
    <label className="form-field">Design basis or reference
      <input maxLength={500} placeholder="Drawing, schedule or approved calculation" value={draft.reference} disabled={write.busy||!canEdit} onChange={e=>set({...draft,reference:e.target.value})}/>
    </label>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,210px),1fr))',gap:8}}>
      {fields[trade]!.map(k=><label key={k} className="form-field" style={{minWidth:0}}>{inputs[k]}
        <input type="number" min="0" step="any" inputMode="decimal" style={{minWidth:0,width:'100%'}}
          disabled={write.busy||!canEdit} value={draft.values[k]??''}
          aria-invalid={draft.values[k]!==undefined&&!acceptable(k,draft.values[k]!)}
          onChange={e=>update(k,e.target.value)}/>
      </label>)}
    </div>
    <div aria-live="polite">
      {!!row.missing.length&&<p>Pending · {row.missing.join(' · ')}</p>}
      {row.reasons.map(r=><p key={r}>{r}</p>)}
      {Object.entries(row.output).map(([label,n])=><div key={label}>{label} <strong>{Number(n.toPrecision(7))}</strong></div>)}
    </div>
    {canEdit&&<button type="button" className="secondary" disabled={!dirty||!viewport||!handle||write.busy||invalid||!draft.reference.trim()||!Object.keys(draft.values).length}
      onClick={()=>void write.run<Study>(path+'/engineering',{source,viewport,handle,version:saved?.version??0,basis:draft},
        s=>{onSave(s);edit(s.basis);change(false);})}>{write.busy?'Saving…':'Save room inputs'}</button>}
    {invalid&&<p role="alert">Correct invalid values before saving. Check all disciplines.</p>}
    {write.error&&<p role="alert">{write.error}</p>}
    <small> Inputs are shared across all four disciplines. Calculations do not release drawing holds.</small>
  </section>;
}
