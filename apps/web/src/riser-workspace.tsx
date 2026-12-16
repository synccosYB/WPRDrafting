import { useState } from 'react';
import type { Point } from '../../../src/domain/calibration.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import { effectiveLayout, riserLoad, riserSystems, riserZones, tagShapes } from '../../../src/domain/risers.ts';
import type { Fixture, FixtureCircle, FixtureUnit, GridFloor, HeatingMode, RiserDraft, RiserOperation, RiserPatch, RiserSystem, RiserZone, TagShape } from '../../../src/domain/risers.ts';
import { useLoad, useWrite } from './api.ts';

export type RiserState={id:string|null;draft:RiserDraft;version:number;heating:{mode:HeatingMode|null;version:number};floors:GridFloor[]};
export type RiserPicker=(message:string,apply:(point:Point)=>void)=>void;
export function useRiserWorkspace(projectId:string) {
  const path='/projects/'+projectId+'/risers';
  const load=useLoad<RiserState>(path);
  const write=useWrite();
  const [saved,setSaved]=useState<RiserState>();
  const current=saved??load.data;
  function apply(operation:RiserOperation) {
    if(!current||write.busy)return;
    void write.run<RiserState>(path,{version:current.version,heatingVersion:current.heating.version,operation},setSaved);
  }
  return {state:current,error:load.error?.message||write.error,busy:write.busy,apply,reload:()=>{write.clearError();setSaved(undefined);load.reload();}};
}

function unitEditorRows(draft:RiserDraft) {
  return draft.units.map(row=>({...row}));
}
function Units({draft,apply,busy}:{draft:RiserDraft;apply:(operation:RiserOperation)=>void;busy:boolean}) {
  const [rows,setRows]=useState<FixtureUnit[]>(()=>unitEditorRows(draft));
  function change(i:number,patch:Partial<FixtureUnit>){setRows(old=>old.map((row,j)=>j===i?{...row,...patch}:row));}
  return <details><summary>Project WSFU settings</summary><p className="subtle">Enter approved cold and hot fixture-unit values. No plumbing code is assumed. HWR is not included in load totals pending confirmation.</p>
    <form className="form-stack" onSubmit={event=>{event.preventDefault();apply({type:'units',units:rows});}}>
      {rows.map((row,i)=><div className="riser-unit-row" key={i}>
        <label>Fixture type<input required value={row.type} onChange={event=>change(i,{type:event.target.value})}/></label>
        <label>Cold WSFU<input required type="number" min="0" step="0.01" value={Number.isFinite(row.cold)?row.cold:''} onChange={event=>change(i,{cold:event.target.valueAsNumber})}/></label>
        <label>Hot WSFU<input required type="number" min="0" step="0.01" value={Number.isFinite(row.hot)?row.hot:''} onChange={event=>change(i,{hot:event.target.valueAsNumber})}/></label>
        <button type="button" className="secondary" onClick={()=>setRows(old=>old.filter((_,j)=>i!==j))}>Remove</button>
      </div>)}
      <div className="actions"><button type="button" className="secondary" onClick={()=>setRows(old=>[...old,{type:'',cold:NaN,hot:NaN}])}>Add fixture type</button><button disabled={busy}>Save WSFU table</button></div>
    </form></details>;
}

export function RiserWorkspace({state,floorId,objects,apply,pick,busy,locked,setLocked,error,reload,close}:{
  state:RiserState;floorId:string;objects:readonly DrawingObject[];apply:(operation:RiserOperation)=>void;pick:RiserPicker;
  busy:boolean;locked:boolean;setLocked:(value:boolean)=>void;error?:string;reload:()=>void;close:()=>void;
}) {
  const {draft,floors,heating}=state;
  const floor=floors.find(f=>f.id===floorId);
  const row=draft.layouts.find(f=>f.floorId===floorId);
  const layout=effectiveLayout(draft,floorId);
  const following=Boolean(row?.follows);
  const [system,setSystem]=useState<RiserSystem>('Cold');
  const [zone,setZone]=useState<RiserZone>('Low');
  const [chosen,setChosen]=useState<string[]>([]);
  const [patch,setPatch]=useState<RiserPatch>({});
  const [targets,setTargets]=useState<string[]>([]);
  const [carry,setCarry]=useState(true);
  const [circle,setCircle]=useState<FixtureCircle>();
  const [manualTag,setManualTag]=useState('');
  const [manualType,setManualType]=useState('');
  const [notice,setNotice]=useState('');
  const selected=layout.risers.filter(r=>chosen.includes(r.id));
  const single=selected.length===1?selected[0]:undefined;
  const feed=single?draft.feeds.find(f=>f.floorId===floorId&&f.riserId===single.id):undefined;
  const pipes=objects.filter(o=>o.kind==='pipe'&&o.discipline==='Plumbing');
  const disabled=busy||!floor?.aligned||following;
  function toggle(id:string){setChosen(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);setPatch({});setCircle(undefined);}
  function newCircle(){
    if(!single)return;
    const riserId=single.id;
    pick('Pick fixture circle center',center=>pick('Pick fixture circle edge',edge=>{
      const radius=Math.hypot(edge.x-center.x,edge.y-center.y);
      if(radius<=0)return;
      const fixtures:Fixture[]=objects.filter(o=>o.kind==='fixture'&&o.discipline==='Plumbing'&&o.label&&o.points[0]&&Math.hypot(o.points[0].x-center.x,o.points[0].y-center.y)<=radius).map(o=>({id:crypto.randomUUID(),tag:o.label!,type:o.label!.split(/\s+/)[0]!,point:o.points[0]!,sourceObjectId:o.id}));
      setCircle({id:crypto.randomUUID(),riserId,center,radius,fixtures});
    }));
  }
  return <section className="panel riser-workspace" aria-label="Plumbing risers">
    <div className="actions"><h2>Plumbing risers</h2><button className="secondary" type="button" onClick={close}>Close risers</button></div>
    <p role="status">{busy?'Saving riser draft…':state.version?'Riser draft saved · version '+state.version:'No saved riser points'}</p>
    {error&&<p role="alert" className="error">{error} <button className="secondary" onClick={reload}>Reload risers</button></p>}
    {!floor?.aligned&&<p className="error">Confirm this floor on the common building grid before placing risers.</p>}
    {following&&<p>Follows another floor here: {floors.find(f=>f.id===layout.floorId)?.name}. <button disabled={busy||!floor?.aligned} onClick={()=>apply({type:'activate',floorId})}>Make active on this floor</button></p>}
    {!heating.mode&&<p>Choose the project heating system in the top bar, then reload risers.</p>}
    <div className="actions"><button className="secondary" aria-pressed={locked} onClick={()=>setLocked(!locked)}>{locked?'Unlock floor':'Lock floor'}</button><button className="secondary" onClick={reload}>Refresh risers</button></div>
    <div className="riser-placement-grid">
      <label>Placement system<select value={system} disabled={heating.mode==='central'} onChange={e=>setSystem(e.target.value as RiserSystem)}>{riserSystems.map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Zone<select value={zone} onChange={e=>setZone(e.target.value as RiserZone)}>{riserZones.map(s=><option key={s}>{s}</option>)}</select></label>
      <button disabled={disabled||!heating.mode} onClick={()=>pick('Tap to place '+(heating.mode==='central'?'cold/hot pair':'riser'),point=>apply({type:'place',floorId,point,ids:Array.from({length:heating.mode==='central'?2:1},()=>crypto.randomUUID()),pair:heating.mode==='central'?crypto.randomUUID():null,system,zone}))}>Place {heating.mode==='central'?'riser pair':'riser'}</button>
    </div>
    <div className="riser-list">{layout.risers.map(r=>{
      const load=riserLoad(draft,layout,r.id);
      const served=floors.filter(f=>effectiveLayout(draft,f.id).risers.some(item=>item.id===r.id)).map(f=>f.name);
      const connected=draft.feeds.find(f=>f.floorId===floorId&&f.riserId===r.id);
      return <label key={r.id} className="riser-row"><input type="checkbox" checked={chosen.includes(r.id)} onChange={()=>toggle(r.id)}/><span><strong style={{color:r.color}}>{r.name}</strong> · {r.system} · {r.zone}{r.confirmed?' · Placement confirmed':''}<br/>{served.join(', ')}<br/>{load.count} fixtures · {load.applicable===null?'HWR pending':load.missing.length?'WSFU incomplete':load.applicable+' WSFU'}<br/>{connected&&pipes.some(p=>p.id===connected.pipeId)?'Feed linked':(connected?'Feed needs review':'No '+r.zone.toLowerCase()+' '+r.system.toLowerCase()+' line yet')}</span></label>;
    })}</div>
    {selected.length>0&&<details open><summary>More · {selected.length===1?selected[0]!.name:'Set several risers at once'}</summary>
      <div className="riser-placement-grid">
        {single&&<label>Riser name<input value={patch.name??single.name} onChange={e=>setPatch({...patch,name:e.target.value})}/></label>}
        <label>System<select value={patch.system??''} onChange={e=>setPatch({...patch,system:e.target.value?e.target.value as RiserSystem:undefined})}><option value="">Keep system</option>{riserSystems.map(s=><option key={s}>{s}</option>)}</select></label>
        <label>Zone<select value={patch.zone??''} onChange={e=>setPatch({...patch,zone:e.target.value?e.target.value as RiserZone:undefined})}><option value="">Keep zone</option>{riserZones.map(s=><option key={s}>{s}</option>)}</select></label>
        <label>Tag color<input type="color" value={patch.color??single?.color??'#17628b'} onChange={e=>setPatch({...patch,color:e.target.value})}/></label>
        <label>Tag shape<select value={patch.shape??''} onChange={e=>setPatch({...patch,shape:e.target.value?e.target.value as TagShape:undefined})}><option value="">Keep shape</option>{tagShapes.map(s=><option key={s}>{s}</option>)}</select></label>
      </div>
      <div className="actions"><button disabled={disabled||!Object.values(patch).some(x=>x!==undefined)} onClick={()=>{apply({type:'edit',floorId,ids:selected.map(r=>r.id),patch});setPatch({});}}>Apply edit</button><button disabled={disabled} onClick={()=>apply({type:'edit',floorId,ids:selected.map(r=>r.id),patch:{confirmed:true}})}>Confirm</button><button className="secondary" disabled={disabled} onClick={()=>{if(window.confirm('Remove selected risers and their fixture circles from the working draft?')){apply({type:'delete',floorId,ids:selected.map(r=>r.id)});setChosen([]);}}}>Delete risers</button></div>
      {single&&<><label>Fed by saved line<select disabled={busy||!floor?.aligned} value={feed?.pipeId??''} onChange={e=>apply({type:'feed',floorId,riserId:single.id,pipeId:e.target.value||null})}><option value="">No feed line</option>{pipes.map(p=><option key={p.id} value={p.id}>{p.label||p.id.slice(0,8)}</option>)}</select></label>
      <div className="actions"><button disabled={disabled} onClick={newCircle}>Fixtures · draw circle</button></div>
      {layout.circles.filter(c=>c.riserId===single.id).map(c=><div className="actions" key={c.id}><span>{c.fixtures.map(f=>f.tag).join(', ')||'Empty circle'}</span><button className="secondary" disabled={disabled} onClick={()=>setCircle(structuredClone(c))}>Edit fixture circle</button><button className="secondary" disabled={disabled} onClick={()=>apply({type:'removeCircle',floorId,id:c.id})}>Remove circle</button></div>)}
      </>}
    </details>}
    {circle&&<div className="form-stack">
      <strong>Fixture circle · {circle.fixtures.length} selected</strong>
      <div className="actions">{circle.fixtures.map(f=><button className="secondary" key={f.id} onClick={()=>setCircle({...circle,fixtures:circle.fixtures.filter(x=>x.id!==f.id)})}>{f.tag} ×</button>)}</div>
      <label>Fixture tag<input value={manualTag} onChange={e=>setManualTag(e.target.value)}/></label><label>Fixture type<input value={manualType} onChange={e=>setManualType(e.target.value)} placeholder="WC, LAV, BT"/></label>
      <button className="secondary" disabled={!manualTag.trim()||!manualType.trim()||disabled} onClick={()=>pick('Mark the fixture on the plan',point=>{setCircle({...circle,fixtures:[...circle.fixtures,{id:crypto.randomUUID(),tag:manualTag.trim(),type:manualType.trim(),point,sourceObjectId:null}]});setManualTag('');setManualType('');})}>Mark fixture by hand</button>
      <div className="actions"><button disabled={disabled} onClick={()=>{apply({type:'circle',floorId,circle});setCircle(undefined);}}>Save fixture circle</button><button className="secondary" onClick={()=>setCircle(undefined)}>Cancel circle</button></div>
    </div>}
    <details><summary>Copy floor / floor range</summary>
      {floors.filter(f=>f.id!==floorId&&f.aligned&&f.gridKey===floor?.gridKey).map(f=><label className="inline" key={f.id}><input type="checkbox" checked={targets.includes(f.id)} onChange={e=>setTargets(old=>e.target.checked?[...old,f.id]:old.filter(id=>id!==f.id))}/>{f.name}{f.layoutKey===floor?.layoutKey?' · Same layout':''}</label>)}
      <label className="inline"><input type="checkbox" checked={carry} onChange={e=>setCarry(e.target.checked)}/>Carry same fixtures and follow the source floor</label>
      <button disabled={disabled||!targets.length||!layout.risers.length} onClick={()=>{apply({type:'follow',floorId,targets,carryFixtures:carry});setNotice('Copy requested for '+targets.length+' floors. Check saved version and floor list.');setTargets([]);}}>Copy to selected floors</button>
      {notice&&<p>{notice}</p>}
    </details>
    <Units key={JSON.stringify(draft.units)} draft={draft} apply={apply} busy={busy}/>
  </section>;
}
