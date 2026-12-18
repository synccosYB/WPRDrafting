import { CoordinationProposalPanel } from './coordination-proposals.tsx';
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CoordinatedBuilding, CoordinationDraft, Evidence, Envelope, Endpoint } from '../../../src/domain/coordination.ts';
import { useWrite } from './api.ts';

const mm=(value:number|null)=>value===null?'Unresolved':value.toLocaleString(undefined,{maximumFractionDigits:2})+' mm';
const envelopeKinds=['structure','shaft','slab','opening','equipment','clearance-zone'] as const;
function EvidenceFields({name,label,evidence}:{name:string;label:string;evidence?:Evidence}) {
  return <fieldset><legend>{label}</legend><div className="form-grid">
    <label>Measured (mm)<input name={name+'v'} type="number" step="any" required defaultValue={evidence?.valueMm}/></label>
    <label>Independent check (mm)<input name={name+'c'} type="number" step="any" required defaultValue={evidence?.checkMm}/></label>
    <label>Evidence reference<input name={name+'s'} required maxLength={500} defaultValue={evidence?.source}/></label>
    <label>Independent reference<input name={name+'t'} required maxLength={500} defaultValue={evidence?.checkSource}/></label>
  </div></fieldset>;
}
function evidence(form:FormData,name:string):Evidence {
  const number=(key:string)=>{const raw=String(form.get(name+key)??'').trim();return raw?Number(raw):NaN};
  return {valueMm:number('v'),checkMm:number('c'),source:String(form.get(name+'s')??''),checkSource:String(form.get(name+'t')??'')};
}
function Projection({model}:{model:CoordinatedBuilding}) {
  const objects=model.floors.flatMap(f=>f.objects).filter(o=>!o.needsReview&&o.points?.length);
  const project=(p:{x:number;y:number;z:number|null})=>({x:(p.x-p.y)*.866,y:(p.x+p.y)*.5-p.z!});
  const paths=[...objects.map(o=>({key:o.key,label:o.object.label??o.object.id,points:o.points!.map(project),link:false,blocked:false})),
    ...model.links.map(l=>({key:JSON.stringify(l.from),label:'Cross-floor connection',points:l.points.map(project),link:true,blocked:l.status==='blocked'}))];
  const boxes=objects.flatMap(o=>{
    if(!o.envelope)return [];
    const {min,max}=o.envelope.bounds;
    const vertices=[0,1,2,3,4,5,6,7].map(i=>project({x:i&1?max.x:min.x,y:i&2?max.y:min.y,z:i&4?max.z:min.z}));
    const edges=vertices.flatMap((v,i)=>[1,2,4].filter(bit=>!(i&bit)).map(bit=>[v,vertices[i|bit]!] as const));
    return [{key:o.key,kind:o.envelope.kind,vertices,edges}];
  });
  const pts=[...paths.flatMap(p=>p.points),...boxes.flatMap(b=>b.vertices)];
  if(!pts.length) return <p>No verified 3D geometry. Register floor datums and object elevations to show geometry here.</p>;
  const x=Math.min(...pts.map(p=>p.x)), y=Math.min(...pts.map(p=>p.y));
  const w=Math.max(1,Math.max(...pts.map(p=>p.x))-x), h=Math.max(1,Math.max(...pts.map(p=>p.y))-y);
  const scale=Math.min(700/w,310/h);
  const xy=(p:{x:number;y:number})=>[30+(p.x-x)*scale,30+(p.y-y)*scale];
  return <figure style={{margin:0}}><svg role="img" aria-label="Isometric projection of verified building geometry" viewBox="0 0 760 370" style={{width:'100%',maxHeight:370,background:'#f3f6fa',borderRadius:8}}>
    {boxes.map(b=><g key={'envelope:'+b.key} stroke="#64748b" strokeDasharray="3 3" strokeWidth="1.2"><title>{b.kind} envelope</title>{b.edges.map(([a,c],i)=><line key={i} x1={xy(a)[0]} y1={xy(a)[1]} x2={xy(c)[0]} y2={xy(c)[1]}/>)}</g>)}
    {paths.map(p=><g key={p.key}><title>{p.label}</title>{p.points.length===1?
      <circle cx={xy(p.points[0]!)[0]} cy={xy(p.points[0]!)[1]} r="4" fill="#204b7c"/>:
      <polyline points={p.points.map(q=>xy(q).join(',')).join(' ')} fill="none" stroke={p.blocked?'#b42318':p.link?'#087d75':'#204b7c'} strokeWidth={p.link?3:2} strokeDasharray={p.link?'6 3':undefined}/>}</g>)}
  </svg><figcaption>Verified-coordinate isometric preview. Colored dashed lines are cross-floor links; red means a recorded envelope is intersected. Gray wireframes are conservative recorded envelopes. Unknown geometry is omitted. Not a clearance certification.</figcaption></figure>;
}
export function CoordinationPanel({model,reload}:{model:CoordinatedBuilding;reload:()=>void}) {
  const {coordination,floors,schedule,links}=model;
  const draft=coordination.draft;
  const write=useWrite();
  const registered=floors.filter(f=>f.status==='registered');
  const [floorId,setFloorId]=useState(registered[0]?.floorId??'');
  const floor=registered.find(f=>f.floorId===floorId);
  const datum=draft.datums.find(d=>d.floorId===floorId);
  const [objectKey,setObjectKey]=useState('');
  const object=floor?.objects.find(o=>o.key===objectKey);
  const entry=draft.elevations.find(e=>e.key===objectKey);
  const [kind,setKind]=useState<Envelope['kind']|''>('');
  const save=(updated:CoordinationDraft)=>void write.run('/projects/'+encodeURIComponent(model.projectId)+'/building-model',
    {sourceSnapshotKey:model.snapshotKey,baseVersion:coordination.version,draft:updated},reload);
  const submitDatum=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();if(!floor)return;
    save({...draft,datums:[...draft.datums.filter(d=>d.floorId!==floorId),{floorId,evidence:evidence(new FormData(e.currentTarget),'datum')}]});};
  const withdrawDatum=()=>{const keys=new Set(floor?.objects.map(o=>o.key)??[]);
    save({...draft,datums:draft.datums.filter(d=>d.floorId!==floorId),elevations:draft.elevations.filter(o=>!keys.has(o.key)),
      links:draft.links.filter(l=>!keys.has(l.from.key)&&!keys.has(l.to.key))});};
  const submitObject=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();if(!object?.points)return;const form=new FormData(e.currentTarget);
    const row={key:object.key,vertices:object.points.map((_,i)=>evidence(form,'p'+i)),
      ...(kind?{envelope:{kind,padding:['x','y','z'].map(a=>evidence(form,a)) as Envelope['padding']}}:{})};
    save({...draft,elevations:[...draft.elevations.filter(o=>o.key!==object.key),row]});
  };
  const endpoints=floors.flatMap(f=>f.objects.filter(o=>!o.needsReview&&o.points?.length&&['pipe','duct'].includes(o.object.kind)).flatMap(o=>
    [...new Set([0,o.points!.length-1])].map(vertex=>({value:JSON.stringify({key:o.key,vertex}),label:f.name+' / '+(o.object.label??o.object.id)+' / '+o.object.discipline+' / vertex '+(vertex+1)}))));
  const submitLink=(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const form=new FormData(e.currentTarget);
    const from=JSON.parse(String(form.get('from'))) as Endpoint, to=JSON.parse(String(form.get('to'))) as Endpoint;
    save({...draft,links:[...draft.links,{from,to}]});};
  const objectLabel=(key:string)=>{for(const f of floors){const o=f.objects.find(x=>x.key===key);if(o)return f.name+' / '+(o.object.label??o.object.id)}return key};
  return <div className="stack">
    <div className="actions"><strong>Coordination revision {coordination.version||'—'}</strong>
      <span className={'status-chip '+(coordination.status==='current'?'status-info':'status-warning')}>{coordination.status==='current'?'Current source':coordination.status==='stale'?'Source changed — reverify':'No elevation evidence'}</span></div>
    {coordination.status==='stale'&&<p role="alert">A saved floor or calibration changed. Previous evidence remains in history but is not used in this snapshot.</p>}
    {write.error&&<p role="alert">{write.error}</p>}
    <CoordinationProposalPanel projectId={model.projectId} reloadModel={reload}/>
    <details><summary>Manage verified elevations and envelopes</summary>
      <p>Use the same building datum for all floors. Enter two independent measured values and their actual plan or survey references. Agreement must be within 2 mm. Absolute Z values are never inferred from floor numbers.</p>
      {!registered.length?<p>No registered floor is available.</p>:<>
        <label>Registered floor<select value={floorId} disabled={write.busy} onChange={e=>{setFloorId(e.target.value);setObjectKey('');setKind('')}}>{registered.map(f=><option key={f.floorId} value={f.floorId}>{f.name}</option>)}</select></label>
        <form key={floorId} onSubmit={submitDatum}>
          <EvidenceFields name="datum" label="Floor datum — absolute elevation" evidence={datum?.evidence}/>
          <div className="actions"><button disabled={write.busy}>Save verified floor datum</button>
            {datum&&<button type="button" className="secondary" disabled={write.busy} onClick={withdrawDatum}>Withdraw datum, elevations and links on this floor</button>}</div>
        </form>
        {datum&&<>
          <label>Saved drawing object<select value={objectKey} disabled={write.busy} onChange={e=>{setObjectKey(e.target.value);setKind(draft.elevations.find(o=>o.key===e.target.value)?.envelope?.kind??'')}}>
            <option value="">Select object</option>{floor?.objects.filter(o=>o.points?.length).map(o=><option key={o.key} value={o.key}>{o.object.label??o.object.id} — {o.object.kind} ({o.object.discipline})</option>)}</select></label>
          {object?.points&&<form key={object.key} onSubmit={submitObject}>
            {object.points.map((p,i)=><EvidenceFields key={i} name={'p'+i} label={'Vertex '+(i+1)+' — XY '+p.x+', '+p.y+' mm; absolute Z'} evidence={entry?.vertices[i]}/>)}
            <label>Coordination envelope (optional)<select value={kind} onChange={e=>setKind(e.target.value as Envelope['kind']|'')}><option value="">None</option>
              {envelopeKinds.map(k=><option key={k} value={k}>{k}</option>)}</select></label>
            {kind&&<><p>Verified nonnegative padding from the saved geometry's bounding extent on each side. This conservative box is not exact solid geometry.</p>
              {['x','y','z'].map((a,i)=><EvidenceFields key={a} name={a} label={a.toUpperCase()+' padding on each side'} evidence={entry?.envelope?.padding[i]}/>)}</>}
            <div className="actions"><button disabled={write.busy}>Save verified object elevations</button>
              {entry&&<button type="button" className="secondary" disabled={write.busy} onClick={()=>save({...draft,elevations:draft.elevations.filter(o=>o.key!==objectKey),
                links:draft.links.filter(l=>l.from.key!==objectKey&&l.to.key!==objectKey)})}>Withdraw object evidence and links</button>}</div>
          </form>}
        </>}
      </>}
    </details>
    <details><summary>Cross-floor connections ({links.length})</summary>
      <p>Connect independently verified pipe or duct endpoints across different floors of the same trade. The XY discrepancy must not exceed 2 mm.</p>
      {endpoints.length>=2&&<form onSubmit={submitLink}><div className="form-grid">
        <label>From<select name="from" required defaultValue=""><option value="">Select endpoint</option>{endpoints.map(e=><option key={e.value} value={e.value}>{e.label}</option>)}</select></label>
        <label>To<select name="to" required defaultValue=""><option value="">Select endpoint</option>{endpoints.map(e=><option key={e.value} value={e.value}>{e.label}</option>)}</select></label></div>
        <button disabled={write.busy}>Save cross-floor connection</button></form>}
      {!links.length?<p>No cross-floor connections recorded.</p>:<table className="responsive-table"><thead><tr><th>Connection</th><th>Length</th><th>Recorded conflicts</th><th>Action</th></tr></thead><tbody>{links.map((l,i)=><tr key={JSON.stringify(l.from)}>
        <td>{objectLabel(l.from.key)} → {objectLabel(l.to.key)}<br/>XY difference {mm(l.horizontalErrorMm)}</td><td>{mm(l.lengthMm)}</td>
        <td>{l.status==='blocked'?'Blocked: '+l.conflicts.map(objectLabel).join(', '):'No recorded intersection — not clearance approval'}</td>
        <td><button className="secondary" disabled={write.busy} onClick={()=>save({...draft,links:draft.links.filter((_,j)=>i!==j)})}>Remove link</button></td></tr>)}</tbody></table>}
    </details>
    <details><summary>Synchronized 3D preview</summary><Projection model={model}/></details>
    <details><summary>Coordination schedule ({schedule.length} objects, {links.length} links)</summary>
      <p>Lengths include verified Z where applicable. Unresolved objects are counted but excluded from verified length quantities. Cross-floor lengths are listed separately below to avoid double counting. This is not a fabrication takeoff.</p>
      <table className="responsive-table" aria-label="Coordination schedule"><thead><tr><th>Saved object</th><th>Trade</th><th>Quantity</th><th>3D length</th><th>Absolute elevation</th></tr></thead><tbody>
        {schedule.map(s=><tr key={s.key}><td>{objectLabel(s.key)} ({s.kind})<br/>Revision {s.revisionNumber}{s.nominalSize?' · '+s.nominalSize:''}{s.material?' · '+s.material:''}{s.envelopeKind&&s.envelopeDimensionsMm&&<><br/>{s.envelopeKind}: {mm(s.envelopeDimensionsMm.x)} × {mm(s.envelopeDimensionsMm.y)} × {mm(s.envelopeDimensionsMm.z)}</>}</td>
          <td>{s.discipline}</td><td>{s.quantity}</td><td>{s.lengthMm===null?(s.needsReview?'Unresolved':'—'):mm(s.lengthMm)}</td><td>{s.elevationMinMm===null?'Unresolved':mm(s.elevationMinMm)+' to '+mm(s.elevationMaxMm)}</td></tr>)}
        {links.map(l=><tr key={'schedule:'+JSON.stringify(l.from)}><td>Cross-floor link: {objectLabel(l.from.key)} → {objectLabel(l.to.key)}{l.status==='blocked'?' — BLOCKED':''}</td><td>{l.discipline}</td><td>1</td><td>{mm(l.lengthMm)}</td><td>{mm(l.points[0]!.z)} to {mm(l.points[1]!.z)}</td></tr>)}
      </tbody></table>
    </details>
  </div>;
}
