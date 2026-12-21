import {useState} from 'react';
import type {Geometry} from '../../../src/domain/trade-drawing.ts';
import type {Question,Register} from '../../../src/domain/clarifications.ts';
import type {Decision} from '../../../src/domain/trade-routing.ts';
import {validateDecision} from '../../../src/domain/clarifications.ts';
import {useWrite} from './api.ts';

export function Clarifications({path,g,prompts,register,onSave}:{path:string;g:Geometry;prompts:Question[];register:Register;onSave:(r:Register,trade:string)=>void}){
  const writer=useWrite();
  const [selected,setSelected]=useState('');
  const [message,notify]=useState('');
  const [error,fail]=useState('');
  const q=prompts.find(p=>p.key===selected)??prompts[0];
  if(!q)return null;
  const answer=register.answers[q.key];
  function submit(question:Question,decision:Decision|null){
    notify('');fail('');
    const problem=decision&&validateDecision(question,decision,g);
    if(problem){fail(problem);return;}
    void writer.run<Register>(path+'/clarifications',{source:register.source,version:register.version,question:question.key,decision},updated=>{
      onSave(updated,question.trade);
      notify('Revision '+updated.version+' saved. '+question.trade+' drawing regenerated for review.');
    });
  }
  return <details>
    <summary>Engineering clarifications · {prompts.filter(p=>register.answers[p.key]).length} of {prompts.length} answered</summary>
    <p>Answers update review drawings only. Independent 2 mm checks and engineering approval remain required.</p>
    <label className="form-field">Question
      <select value={q.key} disabled={writer.busy} onChange={e=>{setSelected(e.target.value);fail('');notify('');writer.clearError();}}>
        {prompts.map(p=><option key={p.key} value={p.key}>{register.answers[p.key]?'Answered':'Open'} · {p.trade} · {p.title}</option>)}
      </select>
    </label>
    <p><strong>{q.title}</strong> {q.paths.length} affected paths · {q.paths.join(', ')}</p>
    <p>{q.walls.length?'Wall handles '+q.walls.join(', ')+'. First contact':'Block origin'} · X {(q.origin.x*g.mmPerPoint).toFixed(3)} · Y {(-q.origin.y*g.mmPerPoint).toFixed(3)} mm.</p>
    <p>Use absolute sheet coordinates in mm from the upper left, X right and Y up. Z is the center height above the floor. Cite the detail or field measurement.</p>
    <form key={q.key+':'+register.version} onSubmit={e=>{
      e.preventDefault();const data=new FormData(e.currentTarget);
      submit(q,{xMm:Number(data.get('x')),yMm:Number(data.get('y')),zMm:Number(data.get('z')),reference:String(data.get('ref')).trim()});
    }}>
      <fieldset disabled={!register.canEdit||writer.busy} style={{minWidth:0}}>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(120px,1fr))',gap:8}}>
          {(['x','y','z'] as const).map(k=><label className="form-field" key={k}>{k.toUpperCase()} mm
            <input name={k} required type="number" step="any" defaultValue={answer?.[k==='x'?'xMm':k==='y'?'yMm':'zMm']} />
          </label>)}
        </div>
        <label className="form-field">Evidence reference<input required name="ref" maxLength={500} defaultValue={answer?.reference}/></label>
        {register.canEdit&&<button type="submit">{writer.busy?'Checking source…':'Save and regenerate'}</button>}
        {register.canEdit&&answer&&<button type="button" onClick={()=>submit(q,null)}>Reopen and regenerate</button>}
      </fieldset>
    </form>
    {!register.canEdit&&<p>Drawing reviewer access is required to answer.</p>}
    {(error||writer.error)&&<p role="alert">{error||writer.error}</p>}
    {message&&<p role="status">{message}</p>}
  </details>;
}
