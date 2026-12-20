import { useEffect, useRef, useState } from 'react';
import { useLoad, useWrite } from './api.ts';

type Mode = 'central' | 'individual';
type Setting = { mode: Mode | null; version: number };
const labels = { central: 'Central', individual: 'Individual' } as const;
export function HeatingSystemControl({projectId,readOnly=false,compact=false,summary=false,onSaved}:{projectId:string;readOnly?:boolean;compact?:boolean;summary?:boolean;onSaved?:()=>void}) {
  const path='/projects/'+projectId+'/heating-system';
  const state=useLoad<Setting>(path);
  const [selection,setSelection]=useState<Mode|''>('');
  const write=useWrite();
  const menu=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    if(!compact)return;
    function closeOutside(event:PointerEvent){if(menu.current&&event.target instanceof Node&&!menu.current.contains(event.target))menu.current.open=false;}
    function closeOnEscape(event:KeyboardEvent){if(event.key==='Escape'&&menu.current)menu.current.open=false;}
    document.addEventListener('pointerdown',closeOutside);document.addEventListener('keydown',closeOnEscape);
    return()=>{document.removeEventListener('pointerdown',closeOutside);document.removeEventListener('keydown',closeOnEscape);};
  },[compact]);
  if(state.error) return <div className="actions"><span>Heating setting unavailable.</span><button className="secondary" onClick={state.reload}>Retry heating setting</button></div>;
  if(!state.data) return <p className="subtle">Loading heating system…</p>;
  const {mode,version}=state.data;
  if(readOnly)return <a className="heat-link" href={'/projects/'+projectId}><span>Heating system: {mode?labels[mode]:'Not selected'}</span> · Overview ↗</a>;
  const content=<section aria-label="Project heating system" className="actions heating-system-content">
    <div className="actions">
      {!compact && <strong>Heating system: {mode?labels[mode]:'Not selected'}</strong>}
      {!mode&&<span>Choose the project heating system for plumbing riser setup.</span>}
    </div>
    <form className="actions" onSubmit={event=>{
      event.preventDefault();
      if(selection && selection!==mode) void write.run<Setting>(path,{mode:selection,version},()=>{if(menu.current)menu.current.open=false;setSelection('');state.reload();onSaved?.();});
    }}>
      <label>Heating system<select aria-label="Heating system" value={selection||mode||''} disabled={write.busy}
        onChange={event=>setSelection(event.target.value==='central'?'central':event.target.value==='individual'?'individual':'')}>
        <option value="">Select heating system</option><option value="central">Central (cold and hot pair)</option>
        <option value="individual">Individual (single riser)</option>
      </select></label>
      <button type="submit" disabled={!selection||selection===mode||write.busy}>{write.busy?'Saving…':'Save heating system'}</button>
    </form>
    {write.error&&<div role="alert" className="error">{write.error} <button className="secondary" onClick={()=>{write.clearError();setSelection('');state.reload();onSaved?.();}}>Reload heating setting</button></div>}
  </section>;
  return compact ? <details ref={menu} className="heating-system-compact"><summary aria-label="Heating system">{!summary&&"Heating system: "}{mode?labels[mode]:'Not selected'}</summary>{content}</details> : content;
}
