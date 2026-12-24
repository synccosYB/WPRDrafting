import {useState} from 'react';
import {penetrationLine,penetrationRegister} from '../../../src/domain/penetrations.ts';
import {verify,type CoordinatedBuilding} from '../../../src/domain/coordination.ts';
import {useLoad,useWrite} from './api.ts';

export function Penetrations({path,onSave}:{path:string;onSave:()=>void}){
  const {data,error,reload}=useLoad<CoordinatedBuilding>(path);
  const [kind,choose]=useState('Sleeve');
  const [issue,setIssue]=useState('');
  const save=useWrite();
  if(error)return <p role="alert">{error.message} <button type="button" onClick={reload}>Retry</button></p>;
  if(!data)return <p role="status">Checking structural crossings…</p>;
  const register=penetrationRegister(data);
  const rows=register.rows.filter(row=>row.kind===kind);
  return <section aria-label="Structural crossings" style={{overflowWrap:'anywhere'}}>
    {['Sleeve','Opening'].map(k=><button type="button" key={k} aria-pressed={k===kind} className={k===kind?'':'secondary'}
      onClick={()=>{choose(k);setIssue('');save.clearError()}}>{k}s · {register.rows.filter(r=>r.kind===k).length}</button>)}
    <p>Saved model · R{data.coordination.version} · {rows.filter(r=>r.decision?.state==='accepted').length} of {rows.length} details accepted. Geometry changes require a fresh review.</p>
    <p>Recorded details do not authorize cutting. Follow the structural engineer’s detail and firestop system. All dimensions in mm.</p>
    {register.holds.map(h=><p key={h}>{h}</p>)}
    {!rows.length&&<p>No matching crossings in the measured geometry. Check structural envelopes and riser links.</p>}
    {(issue||save.error)&&<p role="alert">{issue||save.error}</p>}
    {rows.map((row,i)=>{
      const pending=row.decision?.state==='pending';
      const names=['Opening width','Opening height',...(row.kind==='Sleeve'?['Sleeve inside diameter','Sleeve outside diameter']:[])];
      return <details key={row.key}>
        <summary>{row.kind} {i+1} · {row.floor} · {row.service} · {row.holds.length?'Held':row.decision?.state??'Needs detail'}</summary>
        <p>{penetrationLine(row)}</p>
        {!!row.decision&&<details><summary>Measurement evidence</summary>
          {[...row.decision.opening,...(row.decision.sleeve??[])].map((m,j)=><p key={j}>{names[j]} · {m.valueMm} mm ({m.source}) · {m.checkMm} mm ({m.checkSource})</p>)}
        </details>}
        {!register.holds.length&&!row.holds.length&&row.decision?.state!=='accepted'&&
          <form onSubmit={event=>{
            event.preventDefault();
            const form=new FormData(event.currentTarget);
            const read=(k:string)=>String(form.get(k)??'').trim();
            try{
              const measures=pending?[]:names.map((_,j)=>{
                const e={source:read('source'),checkSource:read('second'),valueMm:Number(read('v'+j)),checkMm:Number(read('c'+j))};
                verify(e);return e;
              });
              const action=pending?{type:read('decision'),review:read('review')}:
                {type:'submit',opening:measures.slice(0,2),sleeve:row.kind==='Sleeve'?measures.slice(2):undefined,
                  detail:read('detail'),firestop:read('firestop')};
              setIssue('');
              void save.run(path,{key:row.key,action,baseVersion:data.coordination.version,sourceSnapshotKey:data.snapshotKey},
                ()=>{onSave();reload()});
            }catch(e){setIssue(e instanceof Error?e.message:'Check the measurements.')}
          }}>
            <fieldset disabled={save.busy} style={{minWidth:0}}>
              <legend>{pending?'Independent reviewer':'Submit documented detail'}</legend>
              {pending?<><select name="decision" required defaultValue="" aria-label="Review decision">
                <option value="">Choose decision</option><option value="accept">Accept detail</option><option value="reject">Return for correction</option>
              </select><label>Review reference or reason <input required maxLength={500} name="review" style={{maxWidth:"100%"}}/></label></>:
              <>
                <p>Opening axes · {row.axis==='Z'?'X / Y':row.axis==='Y'?'X / Z':'Y / Z'}</p>
                {names.map((name,j)=><div key={name}>{name}
                  <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
                    {['v','c'].map(k=><input key={k} name={k+j} type="number" step="any" min="0.01" required style={{minWidth:0}}
                      aria-label={name+(k==='v'?' measured':' independent check')} placeholder={k==='v'?'Measured':'Independent check'}/>)}
                  </div>
                </div>)}
                {Object.entries({source:'Measurement source',second:'Independent source',detail:'Structural detail reference',firestop:'Firestop detail or exemption reference'}).map(([key,title])=>
                  <label key={key} style={{display:'block'}}>{title}<input style={{width:'100%',boxSizing:'border-box'}} required name={key} maxLength={500}/></label>)}
              </>}
              <button type="submit">{save.busy?'Saving…':pending?'Record review':'Submit for separate review'}</button>
            </fieldset>
          </form>}
      </details>;
    })}
  </section>;
}