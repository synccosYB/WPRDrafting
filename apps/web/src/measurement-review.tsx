import {useState} from 'react';
import {missingMeasurements,verify,validServicePadding,type CoordinatedBuilding,type Evidence,type Envelope} from '../../../src/domain/coordination.ts';
import {useLoad,useWrite} from './api.ts';

export function MeasurementReview({path,onSave}:{path:string;onSave:()=>void}){
  const {data,error,reload}=useLoad<CoordinatedBuilding>(path);
  const [index,select]=useState(0);
  const [issue,warn]=useState('');
  const save=useWrite();
  if(error)return <p role="alert">{error.message} <button type="button" onClick={reload}>Retry</button></p>;
  if(!data)return <p role="status">Reading current floor measurements…</p>;
  if(data.gridStatus!=='confirmed'||data.floors.some(f=>f.status!=='registered')||data.coordination.status==='stale')
    return <p>Refresh floor registration and stale coordination records in <a href={path.replace(/\/building-model$/,'')}>Building alignment</a> before adding measurements.</p>;
  const items=missingMeasurements(data),item=items[index]??items[0];
  if(!item)return <p role="status">No missing measurements found. Generate again to review clashes.</p>;
  return <form key={JSON.stringify([item.floorId,item.key,data.coordination.version])} onSubmit={event=>{
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const read=(key:string)=>String(form.get(key)??'').trim();
    const draft=structuredClone(data.coordination.draft);
    try{
      const measured=item.fields.map((field,i)=>{
        const e={source:read('source'),checkSource:read('checkSource'),valueMm:Number(read('v'+i)),checkMm:Number(read('c'+i))};
        if(!read('v'+i)||!read('c'+i))throw new Error('Enter both measurements.');
        verify(e);
        if(field.startsWith('Padding')&&(item.service?!validServicePadding(e):Math.min(e.valueMm,e.checkMm)<0))
          throw new Error('Service padding must be positive. Obstacle padding cannot be negative.');
        return e;
      });
      if(!item.key)draft.datums.push({floorId:item.floorId,evidence:measured[0]!});
      else{
        const prior=draft.elevations.find(e=>e.key===item.key);
        const vertices=prior?.vertices??measured.filter((_,i)=>item.fields[i]!.startsWith('Z '));
        if(!vertices.length)throw new Error('Restore the missing drawing geometry first.');
        const padding=['X','Y','Z'].map((axis,i)=>measured[item.fields.indexOf('Padding '+axis)]??prior?.envelope?.padding[i]) as [Evidence,Evidence,Evidence];
        const kind=prior?.envelope?.kind??(item.service?'clearance-zone':read('kind') as Envelope['kind']);
        const envelope={kind,padding};
        if(prior)prior.envelope=envelope;
        else draft.elevations.push({key:item.key,vertices,envelope});
      }
      warn('');
      void save.run(path,{baseVersion:data.coordination.version,sourceSnapshotKey:data.snapshotKey,draft},()=>{
        onSave();select(0);reload();
      });
    }catch(e){warn(e instanceof Error?e.message:'Check the measurements.')}
  }}>
    <fieldset disabled={save.busy} style={{minWidth:0}}>
      <legend>{items.length} pending · Floor datums come first</legend>
      <select aria-label="Measurement to resolve" style={{width:'100%'}} value={items.indexOf(item)}
        onChange={e=>{select(Number(e.target.value));warn('');save.clearError()}}>
        {items.map((entry,i)=><option key={i} value={i}>{entry.label}</option>)}
      </select>
      <p>{item.label} · Use absolute building heights and clearance padding in mm.</p>
      {item.key&&!item.service&&<label>Obstacle type <select required name="kind" defaultValue="">
        <option value="">Choose type</option>{['equipment','structure','slab','clearance-zone','opening','shaft'].map(k=><option key={k}>{k}</option>)}
      </select></label>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
        {['source','checkSource'].map((key,i)=><label key={key}>{i?'Independent source':'Source'}
          <input name={key} maxLength={500} required style={{width:'100%',boxSizing:'border-box'}}/></label>)}
      </div>
      {item.fields.map((field,i)=><div key={field}>
        <strong>{field}</strong>
        <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
          {['v','c'].map(key=><input key={key} type="number" step="any" required name={key+i}
            aria-label={field+(key==='v'?' measurement':' independent check')} placeholder={key==='v'?'Measured mm':'Check mm'} style={{minWidth:0,width:'100%',boxSizing:'border-box'}}/>)}
        </div>
      </div>)}
      <button type="submit">{save.busy?'Saving…':'Save and review next'}</button>
      {(issue||save.error)&&<p role="alert">{issue||save.error}</p>}
    </fieldset>
  </form>;
}
