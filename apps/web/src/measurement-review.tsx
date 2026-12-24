import {crossSheet,inspectMeasurements,type PlanRead,type Annotation} from '../../../src/domain/plan-measurements.ts';
import {gridToleranceMm} from '../../../src/domain/grid-alignment.ts';
import {useEffect,useState} from 'react';
import {missingMeasurements,verify,validServicePadding,type CoordinatedBuilding,type Evidence,type Envelope} from '../../../src/domain/coordination.ts';
import {api,useLoad,useWrite} from './api.ts';

function Reading({note}:{note:Annotation}){
  return <div style={{overflowWrap:'anywhere'}}>
    {note.preview&&<img style={{display:'block',maxWidth:'100%',height:'auto'}} src={'data:image/png;base64,'+note.preview} alt="Original plan annotation"/>}
    {note.text} · {note.ref}{note.confidence!==undefined?' · OCR confidence '+note.confidence+'%':''}
  </div>;
}
export function MeasurementReview({path,onSave}:{path:string;onSave:()=>void}){
  const {data,error,reload}=useLoad<CoordinatedBuilding>(path);
  const [index,select]=useState(0);
  const [issue,warn]=useState('');
  const save=useWrite();
  const items=data?missingMeasurements(data):[],item=items[index]??items[0];
  const [retry,rescan]=useState(0);
  const [audit,choose]=useState('');
  const floorId=item?.floorId||audit||data?.floors[0]?.floorId;
  const [plan,setPlan]=useState<{id:string;scan?:PlanRead;error?:string;others?:PlanRead[];failed?:string[];progress?:string}>();
  useEffect(()=>{
    if(!floorId)return;
    setPlan(undefined);
    const controller=new AbortController();
    const signal=controller.signal;
    void api<PlanRead>(path.replace(/building-model$/,'measurements/'+floorId),{signal,cache:'no-store'})
      .then(async scan=>{
        const others:PlanRead[]=[],failed:string[]=[];
        const peers=scan.peers??[];
        for(const [i,peer] of peers.entries()){
          if(signal.aborted)return;
          setPlan({id:floorId,progress:'Checking '+peer.title+' · '+(i+1)+' of '+peers.length});
          try{
            const url=path.replace(/building-model$/,'measurements/'+floorId);
            const read=await api<PlanRead>(url+'?peer='+peer.id+'&pin='+scan.pin,{signal,cache:'no-store'});
            if(!scan.pin||scan.pin!==read.pin)throw new Error('Sheet changed');
            others.push(read);
            if(read.ocr?.includes('unavailable')||read.ocr?.includes('limit reached'))failed.push(peer.title);
          }catch{failed.push(peer.title)}
        }
        if(!signal.aborted)setPlan({id:floorId,scan,others,failed});
      })
      .catch(e=>{if(!signal.aborted)setPlan({id:floorId,error:e.message})});
    return ()=>controller.abort();
  },[floorId,path,retry]);
  if(error)return <p role="alert">{error.message} <button type="button" onClick={reload}>Retry</button></p>;
  if(!data)return <p role="status">Reading current floor measurements…</p>;
  if(data.gridStatus!=='confirmed'||data.floors.some(f=>f.status!=='registered')||data.coordination.status==='stale')
    return <p>Refresh floor registration and stale coordination records in <a href={path.replace(/\/building-model$/,'')}>Building alignment</a> before adding measurements.</p>;
  if(!floorId)return <p>Link a floor first.</p>;
  const scan=plan?.id===floorId?plan.scan:undefined;
  if(plan?.id===floorId&&plan.progress)return <p role="status">{plan.progress}</p>;
  const comparisons=scan?crossSheet(data,floorId,[scan,...(plan?.others??[])]):[];
  const incomplete=!!plan?.failed?.length||!!scan?.ocr?.match(/unavailable|limit reached/);
  const accepted=comparisons.filter(c=>c.proof&&!incomplete);
  const review=scan?inspectMeasurements(data,floorId,scan):null;
  const matches=review?.matches,ambiguous=review?.ambiguous??[];
  const dims=scan?.dimensions??[];
  const floor=data.floors.find(f=>f.floorId===floorId);
  const summary=plan?.id!==floorId?<p role="status">Reading linked plan…</p>:plan.error?<p role="alert">{plan.error} Enter evidence manually.</p>:
    !matches?<p role="alert">Calibration changed. Reload the model.</p>:
    <details open={incomplete||accepted.length>0||comparisons.some(c=>c.conflict)||!!ambiguous.length||matches.some(m=>m.conflict||!m.unique)}>
      <summary>{scan?.source.slice(0,3)} · {dims.filter(d=>d.error!==null&&d.error<=gridToleranceMm).length}/{dims.length} dimension checks within 2 mm · {matches.filter(m=>m.matched).length} saved values agree · {matches.filter(m=>m.conflict).length} conflicts · {ambiguous.length} unclear labels</summary>
      <small style={{overflowWrap:'anywhere'}}>{scan?.source}</small>
      <details open={incomplete||comparisons.some(c=>c.conflict)||accepted.length>0}>
        <summary>Cross-sheet review · {plan.others?.length??0} additional sheets · {accepted.length} verified</summary>
        {incomplete&&<p role="alert">Scan incomplete. Automatic verification paused. {plan.failed?.join(', ')} <button type="button" onClick={()=>rescan(n=>n+1)}>Retry sheets</button></p>}
        {!scan?.peers?.length&&<p>No additional reviewed plan matches this floor. Use an independent measurement.</p>}
        {comparisons.map((c,i)=><details key={i}>
          <summary>{floor?.objects.find(o=>o.key===c.key)?.object.id} {c.field} · {c.conflict?'Review conflicting or ambiguous evidence':c.proof&&!incomplete?(c.ocr?'OCR resolved':'Verified'):'Independent check needed'}</summary>
          {c.list.map((r,j)=><div key={j}><strong>{r.title} · {r.mm} mm</strong><Reading note={r.note}/></div>)}
        </details>)}
      </details>
      {scan?.ocr&&<p>{scan.ocr} {scan.ocr.includes('unavailable')&&<button type="button" onClick={()=>rescan(n=>n+1)}>Retry OCR</button>}</p>}
      {ambiguous.map(({note,keys},i)=><div key={i}><Reading note={note}/>
        <small>{keys.length?'Check object '+floor?.objects.filter(o=>keys.includes(o.key)).map(o=>o.object.id).join(' / '):'Check label and units manually'}</small></div>)}
      {!matches.length&&<p>No unique floor or object measurements. Review the original plan.</p>}
      {matches.map((m,i)=><p key={i}>{floor?.objects.find(o=>o.key===m.key)?.object.id} {m.field} · {m.mm} mm · {m.conflict?'Conflict, spread '+m.spread.toFixed(3)+' mm':m.sameSource?'Same source · independent check needed':m.matched?'Agrees with saved measurements':'Independent check needed'} · {m.ref}</p>)}
      {matches.flatMap(m=>m.rows).filter(r=>r.note.confidence!==undefined||matches.some(m=>!m.unique&&m.rows.includes(r))).map((r,i)=><Reading key={i} note={r.note}/>)}
      <details><summary>Dimension checks</summary>
        {dims.map((d,i)=><p key={i}>{d.ref} · {d.mm} mm · {d.error===null?'No unique check':(d.error<=gridToleranceMm?'Within tolerance':'Review')+' · Δ '+d.error.toFixed(3)+' mm'}</p>)}
      </details>
    </details>;
  if(!item)return <><p>All fields filled. Compare the saved measurements with each plan.</p>
    <select value={floorId} aria-label="Check floor" onChange={e=>choose(e.target.value)}>
      {data.floors.map(f=><option key={f.floorId} value={f.floorId}>{f.name}</option>)}
    </select>{summary}</>;
  const proofs=item.fields.map(field=>accepted.find(c=>c.key===item.key&&c.field===field.split(' · ')[0])?.proof);
  const manual=proofs.some(p=>!p);
  const readings=item.fields.map(field=>matches?.find(m=>m.key===item.key&&m.field===field.split(' · ')[0]&&m.unique&&!m.conflict));
  const choices=item.fields.map(field=>{
    const name=field.split(' · ')[0];
    const exact=matches?.find(m=>m.key===item.key&&m.field===name);
    const options:{note:Annotation;mm:number}[]=[];
    if(exact&&(!exact.unique||exact.conflict||exact.note.confidence!==undefined))options.push(...exact.rows);
    for(const a of ambiguous)if(a.mm!==null&&a.field===name&&item.key&&a.keys.includes(item.key))
      options.push({note:a.note,mm:a.mm});
    return options;
  });
  const hasReading=readings.some((r,i)=>!proofs[i]&&r&&choices[i]?.length===0);
  return <form key={JSON.stringify([item.floorId,item.key,data.coordination.version,scan?.source])} onSubmit={event=>{
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const read=(key:string)=>String(form.get(key)??'').trim();
    const draft=structuredClone(data.coordination.draft);
    try{
      const measured=item.fields.map((field,i)=>{
        const proof=proofs[i];
        if(proof){verify(proof);return proof}
        const e={source:read('source'),checkSource:read('checkSource'),valueMm:Number(read('v'+i)),checkMm:Number(read('c'+i))};
        const choice=read('pick'+i);
        const selected=choice&&choice!=='manual'?choices[i]?.[Number(choice)]:undefined;
        if(selected&&scan){
          e.source=scan.source+' · annotation '+selected.note.ref;
          e.valueMm=selected.mm;
        }
        if((!selected&&!read('v'+i))||!read('c'+i))throw new Error('Enter both measurements.');
        if(!choices[i]?.length&&readings[i]&&scan&&e.source===scan.source&&e.valueMm!==readings[i]!.mm)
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
      void save.run(path,{cross:proofs.some(Boolean)?{floorId,pin:scan?.pin}:undefined,baseVersion:data.coordination.version,sourceSnapshotKey:data.snapshotKey,draft},()=>{
        onSave();select(0);reload();
      });
    }catch(e){warn(e instanceof Error?e.message:'Check the measurements.')}
  }}>
    <fieldset disabled={save.busy||plan?.id!==floorId||!!scan&&!matches} style={{minWidth:0}}>
      <legend>{items.length} pending · Floor datums come first</legend>
      <select aria-label="Measurement to resolve" style={{width:'100%'}} value={items.indexOf(item)}
        onChange={e=>{select(Number(e.target.value));warn('');save.clearError()}}>
        {items.map((entry,i)=><option key={i} value={i}>{entry.label}</option>)}
      </select>
      {summary}
      {proofs.some(Boolean)&&<p>Check the paired readings above. Save records both sources together.</p>}
      {manual&&hasReading&&<p>Plan values filled where uniquely identified. Verify against a separate source.</p>}
      <p>{item.label} · Use absolute building heights and clearance padding in mm.</p>
      {item.key&&!item.service&&<label>Obstacle type <select required name="kind" defaultValue="">
        <option value="">Choose type</option>{['equipment','structure','slab','clearance-zone','opening','shaft'].map(k=><option key={k}>{k}</option>)}
      </select></label>}
      {manual&&<div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
        {['source','checkSource'].map((key,i)=><label key={key}>{i?'Independent source':'Source'}
          <input name={key} defaultValue={key==='source'&&(hasReading||choices.some(c=>c.length))?scan?.source:''} maxLength={500} required style={{width:'100%',boxSizing:'border-box'}}/></label>)}
      </div>}
      {item.fields.map((field,i)=>proofs[i]?<p key={field}><strong>{field}</strong> · {proofs[i]!.valueMm} mm · Checked against {proofs[i]!.checkMm} mm</p>:<div key={field}>
        <strong>{field}</strong>
        {!!choices[i]?.length&&<div>
          {choices[i]!.map((option,j)=><Reading key={j} note={option.note}/>)}
          <label>Confirm the value for {item.label}
            <select style={{maxWidth:'100%'}} name={'pick'+i} required defaultValue="" onChange={event=>{
              const input=event.currentTarget.form?.elements.namedItem('v'+i) as HTMLInputElement|null;
              if(!input)return;
              const value=event.currentTarget.value;
              input.readOnly=value!==''&&value!=='manual';
              input.value=input.readOnly?String(choices[i]![Number(value)]!.mm):'';
            }}>
              <option value="">Choose after checking the plan</option>
              {choices[i]!.map((option,j)=><option key={j} value={j}>{option.mm} mm · {option.note.ref}</option>)}
              <option value="manual">Enter corrected measurement</option>
            </select>
          </label>
        </div>}
        <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:6}}>
          {['v','c'].map(key=><input key={key} defaultValue={key==='v'&&!choices[i]?.length?readings[i]?.mm:undefined} type="number" step="any" required name={key+i}
            aria-label={field+(key==='v'?' measurement':' independent check')} placeholder={key==='v'?'Measured mm':'Check mm'} style={{minWidth:0,width:'100%',boxSizing:'border-box'}}/>)}
        </div>
      </div>)}
      <button type="submit">{save.busy?'Saving…':'Save and review next'}</button>
      {(issue||save.error)&&<p role="alert">{issue||save.error}</p>}
    </fieldset>
  </form>;
}
