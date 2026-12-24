import {measurementMatches,type PlanRead} from '../../../src/domain/plan-measurements.ts';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import {useEffect,useState} from 'react';
import {missingMeasurements,verify,validServicePadding,type CoordinatedBuilding,type Evidence,type Envelope} from '../../../src/domain/coordination.ts';
import {api,useLoad,useWrite} from './api.ts';

export function MeasurementReview({path,onSave}:{path:string;onSave:()=>void}){
  const {data,error,reload}=useLoad<CoordinatedBuilding>(path);
  const [index,select]=useState(0);
  const [issue,warn]=useState('');
  const save=useWrite();
  const items=data?missingMeasurements(data):[],item=items[index]??items[0];
  const [audit,choose]=useState('');
  const floorId=item?.floorId||audit||data?.floors[0]?.floorId;
  const [plan,setPlan]=useState<{id:string;scan?:PlanRead;error?:string}>();
  useEffect(()=>{
    if(!floorId)return;
    setPlan(undefined);
    const controller=new AbortController();
    const signal=controller.signal;
    void api<PlanRead>(path.replace(/building-model$/,'measurements/'+floorId),{signal,cache:'no-store'})
      .then(scan=>{if(!signal.aborted)setPlan({id:floorId,scan})})
      .catch(e=>{if(!signal.aborted)setPlan({id:floorId,error:e.message})});
    return ()=>controller.abort();
  },[floorId,path]);
  if(error)return <p role="alert">{error.message} <button type="button" onClick={reload}>Retry</button></p>;
  if(!data)return <p role="status">Reading current floor measurements…</p>;
  if(data.gridStatus!=='confirmed'||data.floors.some(f=>f.status!=='registered')||data.coordination.status==='stale')
    return <p>Refresh floor registration and stale coordination records in <a href={path.replace(/\/building-model$/,'')}>Building alignment</a> before adding measurements.</p>;
  if(!floorId)return <p>Link a floor first.</p>;
  const scan=plan?.id===floorId?plan.scan:undefined;
  const matches=scan?measurementMatches(data,floorId,scan):null;
  const dims=scan?.dimensions??[];
  const floor=data.floors.find(f=>f.floorId===floorId);
  const summary=plan?.id!==floorId?<p role="status">Reading linked plan…</p>:plan.error?<p role="alert">{plan.error} Enter evidence manually.</p>:
    !matches?<p role="alert">Calibration changed. Reload the model.</p>:
    <details open={matches.some(m=>m.conflict)}>
      <summary>{scan?.source.slice(0,3)} · {dims.filter(d=>d.error!==null&&d.error<=gridToleranceMm).length}/{dims.length} dimension checks within 2 mm · {matches.filter(m=>m.matched).length} saved values agree · {matches.filter(m=>m.conflict).length} conflicts</summary>
      <small style={{overflowWrap:'anywhere'}}>{scan?.source}</small>
      {!matches.length&&<p>No unique floor or object measurements. Review the original plan.</p>}
      {matches.map((m,i)=><p key={i}>{floor?.objects.find(o=>o.key===m.key)?.object.id} {m.field} · {m.mm} mm · {m.conflict?'Conflict, spread '+m.spread.toFixed(3)+' mm':m.matched?'Matches saved evidence':'Independent check needed'} · {m.ref}</p>)}
      <details><summary>Dimension checks</summary>
        {dims.map((d,i)=><p key={i}>{d.ref} · {d.mm} mm · {d.error===null?'No unique check':(d.error<=gridToleranceMm?'Within tolerance':'Review')+' · Δ '+d.error.toFixed(3)+' mm'}</p>)}
      </details>
    </details>;
  if(!item)return <><p>All fields filled. Compare the saved measurements with each plan.</p>
    <select value={floorId} aria-label="Check floor" onChange={e=>choose(e.target.value)}>
      {data.floors.map(f=><option key={f.floorId} value={f.floorId}>{f.name}</option>)}
    </select>{summary}</>;
  const readings=item.fields.map(field=>matches?.find(m=>m.key===item.key&&m.field===field.split(' · ')[0]&&m.unique&&!m.conflict));
  const hasReading=readings.some(Boolean);
  return <form key={JSON.stringify([item.floorId,item.key,data.coordination.version,scan?.source])} onSubmit={event=>{
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const read=(key:string)=>String(form.get(key)??'').trim();
    const draft=structuredClone(data.coordination.draft);
    try{
      const measured=item.fields.map((field,i)=>{
        const e={source:read('source'),checkSource:read('checkSource'),valueMm:Number(read('v'+i)),checkMm:Number(read('c'+i))};
        if(!read('v'+i)||!read('c'+i))throw new Error('Enter both measurements.');
        if(readings[i]&&scan&&e.source===scan.source&&e.valueMm!==readings[i]!.mm)
          throw new Error('The value differs from the extracted plan. Provide the corrected source.');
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
    <fieldset disabled={save.busy||plan?.id!==floorId} style={{minWidth:0}}>
      <legend>{items.length} pending · Floor datums come first</legend>
      <select aria-label="Measurement to resolve" style={{width:'100%'}} value={items.indexOf(item)}
        onChange={e=>{select(Number(e.target.value));warn('');save.clearError()}}>
        {items.map((entry,i)=><option key={i} value={i}>{entry.label}</option>)}
      </select>
      {summary}
      {hasReading&&<p>Plan values filled where uniquely identified. Verify against a separate source.</p>}
      <p>{item.label} · Use absolute building heights and clearance padding in mm.</p>
      {item.key&&!item.service&&<label>Obstacle type <select required name="kind" defaultValue="">
        <option value="">Choose type</option>{['equipment','structure','slab','clearance-zone','opening','shaft'].map(k=><option key={k}>{k}</option>)}
      </select></label>}
      <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
        {['source','checkSource'].map((key,i)=><label key={key}>{i?'Independent source':'Source'}
          <input name={key} defaultValue={key==='source'&&hasReading?scan?.source:''} maxLength={500} required style={{width:'100%',boxSizing:'border-box'}}/></label>)}
      </div>
      {item.fields.map((field,i)=><div key={field}>
        <strong>{field}</strong>
        <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
          {['v','c'].map(key=><input key={key} defaultValue={key==='v'?readings[i]?.mm:undefined} type="number" step="any" required name={key+i}
            aria-label={field+(key==='v'?' measurement':' independent check')} placeholder={key==='v'?'Measured mm':'Check mm'} style={{minWidth:0,width:'100%',boxSizing:'border-box'}}/>)}
        </div>
      </div>)}
      <button type="submit">{save.busy?'Saving…':'Save and review next'}</button>
      {(issue||save.error)&&<p role="alert">{issue||save.error}</p>}
    </fieldset>
  </form>;
}
