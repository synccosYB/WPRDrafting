import { useEffect, useRef, useState } from 'react';
import type { Point } from '../../../src/domain/calibration.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import { effectiveLayout, riserLoad, riserSystems, riserZones, tagShapes } from '../../../src/domain/risers.ts';
import type { Fixture, FixtureCircle, FixtureUnit, GridFloor, HeatingMode, RiserDraft, RiserCommand, RiserOperation, RiserPatch, RiserSystem, RiserZone, TagShape } from '../../../src/domain/risers.ts';
import { useLoad, useWrite } from './api.ts';

export type RiserState={id:string|null;draft:RiserDraft;version:number;heating:{mode:HeatingMode|null;version:number};floors:(GridFloor & {calibrationId:number|null;mappingVersion:number})[];canUndo:boolean;canRedo:boolean};
export type RiserPicker=(message:string,apply:(point:Point)=>void)=>void;
export function useRiserWorkspace(projectId:string) {
  const path='/projects/'+projectId+'/risers';
  const load=useLoad<RiserState>(path);
  const write=useWrite();
  const [saved,setSaved]=useState<RiserState>();
  const [historyEpoch,setHistoryEpoch]=useState(0);
  const current=saved??load.data;
  function apply(operation:RiserCommand,onSuccess?:(state:RiserState)=>void) {
    if(!current||write.busy)return;
    void write.run<RiserState>(path,{version:current.version,heatingVersion:current.heating.version,operation},result=>{setSaved(result);if(operation.type==='undo'||operation.type==='redo')setHistoryEpoch(n=>n+1);onSuccess?.(result);});
  }
  return {state:current,historyEpoch,error:load.error?.message||write.error,busy:write.busy,apply,reload:()=>{write.clearError();setSaved(undefined);load.reload();}};
}

function unitEditorRows(draft:RiserDraft) {
  return draft.units.map(row=>({...row}));
}
export function Units({draft,apply,busy,embedded}:{embedded?:boolean;draft:RiserDraft;apply:(operation:RiserOperation)=>void;busy:boolean}) {
  const [rows,setRows]=useState<FixtureUnit[]>(()=>unitEditorRows(draft));
  function change(i:number,patch:Partial<FixtureUnit>){setRows(old=>old.map((row,j)=>j===i?{...row,...patch}:row));}
  const editor=<><p className="subtle">Enter approved cold and hot fixture-unit values. No plumbing code is assumed. HWR is not included in load totals pending confirmation.</p>
    <form className="form-stack" onSubmit={event=>{event.preventDefault();apply({type:'units',units:rows});}}>
      {rows.map((row,i)=><div className="riser-unit-row" key={i}>
        <label>Fixture type<input required value={row.type} onChange={event=>change(i,{type:event.target.value})}/></label>
        <label>Cold WSFU<input required type="number" min="0" step="0.01" value={Number.isFinite(row.cold)?row.cold:''} onChange={event=>change(i,{cold:event.target.valueAsNumber})}/></label>
        <label>Hot WSFU<input required type="number" min="0" step="0.01" value={Number.isFinite(row.hot)?row.hot:''} onChange={event=>change(i,{hot:event.target.valueAsNumber})}/></label>
        <button type="button" className="secondary" onClick={()=>setRows(old=>old.filter((_,j)=>i!==j))}>Remove</button>
      </div>)}
      <div className="actions"><button type="button" className="secondary" onClick={()=>setRows(old=>[...old,{type:'',cold:NaN,hot:NaN}])}>Add fixture type</button><button disabled={busy}>Save WSFU table</button></div>
    </form></>;
  return embedded?editor:<details><summary>Project WSFU settings</summary>{editor}</details>;
}

export function RiserWorkspace({setupPath,state,floorId,objects,apply,pick,busy,locked,setLocked,error,reload}:{
  setupPath:string;state:RiserState;floorId:string;objects:readonly DrawingObject[];apply:(operation:RiserCommand,onSuccess?:(state:RiserState)=>void)=>void;pick:RiserPicker;
  busy:boolean;locked:boolean;setLocked:(value:boolean)=>void;error?:string;reload:()=>void;
}) {
  const awaitingSetup=useRef(false);
  useEffect(()=>{
    function refreshOnReturn(){
      if(!awaitingSetup.current || busy || document.hidden || !document.hasFocus())return;
      awaitingSetup.current=false;
      reload();
    }
    window.addEventListener('focus',refreshOnReturn);
    document.addEventListener('visibilitychange',refreshOnReturn);
    return ()=>{
      window.removeEventListener('focus',refreshOnReturn);
      document.removeEventListener('visibilitychange',refreshOnReturn);
    };
  },[reload,busy]);
  const {draft,floors,heating}=state;
  const floor=floors.find(f=>f.id===floorId);
  const row=draft.layouts.find(f=>f.floorId===floorId);
  const layout=effectiveLayout(draft,floorId);
  const following=Boolean(row?.follows);
  const incoming=draft.rangeLinks.filter(link=>link.targetFloorId===floorId);
  const [system,setSystem]=useState<RiserSystem>('Cold');
  const [zone,setZone]=useState<RiserZone>('Low');
  const [chosen,setChosen]=useState<string[]>([]);
  const [patch,setPatch]=useState<RiserPatch>({});
  const [targets,setTargets]=useState<string[]>([]);
  const [rangeTargets,setRangeTargets]=useState<string[]>([]);
  const [rangeCarry,setRangeCarry]=useState(false);
  const [carry,setCarry]=useState(true);
  const [circle,setCircle]=useState<FixtureCircle>();
  const [manualTag,setManualTag]=useState('');
  const [manualType,setManualType]=useState('');
  const [notice,setNotice]=useState('');
  const [carryPrompt,setCarryPrompt]=useState<{riserId:string;targets:string[];count:number}>();
  const selected=layout.risers.filter(r=>chosen.includes(r.id));
  const single=selected.length===1?selected[0]:undefined;
  const selectedLinked=following||selected.some(r=>!row?.risers.some(owned=>owned.id===r.id));
  const feed=single?draft.feeds.find(f=>f.floorId===floorId&&f.riserId===single.id):undefined;
  const pipes=objects.filter(o=>o.kind==='pipe'&&o.discipline==='Plumbing');
  const disabled=busy||!floor?.aligned||following;
  function toggle(id:string){const next=chosen.includes(id)?chosen.filter(x=>x!==id):[...chosen,id];setChosen(next);setRangeTargets([...new Set(draft.rangeLinks.filter(link=>link.sourceFloorId===floorId&&next.includes(link.riserId)).map(link=>link.targetFloorId))]);setPatch({});setCircle(undefined);}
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
    <h2>Risers on this floor</h2>
    <p role="status">{busy?'Saving riser draft…':state.version?'Riser draft saved · version '+state.version:'No saved riser points'}</p>
    <div className="actions" aria-label="Project riser history"><button className="secondary" disabled={busy||!state.canUndo} onClick={()=>{setCircle(undefined);setChosen([]);setCarryPrompt(undefined);apply({type:'undo'});}}>Undo riser edit</button><button className="secondary" disabled={busy||!state.canRedo} onClick={()=>{setCircle(undefined);setChosen([]);setCarryPrompt(undefined);apply({type:'redo'});}}>Redo riser edit</button></div>
    <p className="subtle">Riser history applies to your latest project riser changes, including linked floors. Saved drawing revisions are unchanged.</p>
    {error&&<p role="alert" className="error">{error} <button className="secondary" onClick={reload}>Reload risers</button></p>}
    {floor?.aligned?<p role="status">Building grid confirmed</p>:<section>
      <strong>Align this floor before placing risers</strong>
      <p>Use the first calibrated plan as the building reference. Match later floors to its points.</p>
      <a onClick={()=>{awaitingSetup.current=true}} href={setupPath} target="_blank" rel="noreferrer" className="button-link">Review floor alignment ↗</a>
      <p>Confirm alignment in the new tab. Risers refresh when you return here.</p>
    </section>}
    {following&&<p>Follows another floor here: {floors.find(f=>f.id===layout.floorId)?.name}. <button disabled={busy||!floor?.aligned} onClick={()=>apply({type:'activate',floorId})}>Make active on this floor</button></p>}
    {!following&&incoming.length>0&&<p>{incoming.length} risers follow their source here. <button disabled={busy||!floor?.aligned} onClick={()=>apply({type:'activate',floorId})}>Make active on this floor</button></p>}
    {!heating.mode&&<p>Choose the project heating system on the Building page, then reload risers.</p>}
    <small>Floor lock only controls editing.</small><div className="actions"><button className="secondary" aria-pressed={locked} onClick={()=>setLocked(!locked)}>{locked?'Unlock floor':'Lock floor'}</button><button className="secondary" onClick={reload}>Refresh risers</button></div>
    <div className="riser-placement-grid">
      <label>Placement system<select value={system} disabled={heating.mode==='central'} onChange={e=>setSystem(e.target.value as RiserSystem)}>{riserSystems.map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Zone<select value={zone} onChange={e=>setZone(e.target.value as RiserZone)}>{riserZones.map(s=><option key={s}>{s}</option>)}</select></label>
      <button disabled={disabled||!heating.mode} onClick={()=>pick('Tap to place '+(heating.mode==='central'?'cold/hot pair':'riser'),point=>apply({type:'place',floorId,point,ids:Array.from({length:heating.mode==='central'?2:1},()=>crypto.randomUUID()),pair:heating.mode==='central'?crypto.randomUUID():null,system,zone}))}>Place {heating.mode==='central'?'riser pair':'riser'}</button>
    </div>
    <div className="riser-list">{layout.risers.map(r=>{
      const load=riserLoad(draft,layout,r.id);
      const staleFixture=!following&&!incoming.some(link=>link.riserId===r.id)&&load.fixtures.some(f=>f.sourceObjectId&&!objects.some(o=>o.id===f.sourceObjectId&&o.label===f.tag&&o.points[0]?.x===f.point.x&&o.points[0]?.y===f.point.y));
      const served=floors.filter(f=>effectiveLayout(draft,f.id).risers.some(item=>item.id===r.id)).map(f=>f.name);
      const connected=draft.feeds.find(f=>f.floorId===floorId&&f.riserId===r.id);
      return <label key={r.id} className="riser-row"><input type="checkbox" checked={chosen.includes(r.id)} onChange={()=>toggle(r.id)}/><span><strong style={{color:r.color}}>{r.name}</strong> · {r.system} · {r.zone}{r.pair?' · Pair '+(layout.risers.find(other=>other.id!==r.id&&other.pair===r.pair)?.name??'on source floor'):''}{r.confirmed?' · Placement confirmed':''}{incoming.some(link=>link.riserId===r.id)?' · Follows source':''}<br/>{served.join(', ')}<br/>{load.count} fixtures · {load.applicable===null?'HWR pending':staleFixture?'Fixture links need review':load.missing.length?'WSFU incomplete':load.applicable+' WSFU'}<br/>{connected&&pipes.some(p=>p.id===connected.pipeId)?'Feed linked':(connected?'Feed needs review':'No '+r.zone.toLowerCase()+' '+r.system.toLowerCase()+' line yet')}</span></label>;
    })}</div>
    {selected.length>0&&<details open><summary>More · {selected.length===1?selected[0]!.name:'Set several risers at once'}</summary>
      <div className="riser-placement-grid">
        {single&&<label>Riser name<input value={patch.name??single.name} onChange={e=>setPatch({...patch,name:e.target.value})}/></label>}
        <label>System<select value={patch.system??''} onChange={e=>setPatch({...patch,system:e.target.value?e.target.value as RiserSystem:undefined})}><option value="">Keep system</option>{riserSystems.map(s=><option key={s}>{s}</option>)}</select></label>
        <label>Zone<select value={patch.zone??''} onChange={e=>setPatch({...patch,zone:e.target.value?e.target.value as RiserZone:undefined})}><option value="">Keep zone</option>{riserZones.map(s=><option key={s}>{s}</option>)}</select></label>
        <label>Tag color<input type="color" value={patch.color??single?.color??'#0A64AD'} onChange={e=>setPatch({...patch,color:e.target.value})}/></label>
        <label>Tag shape<select value={patch.shape??''} onChange={e=>setPatch({...patch,shape:e.target.value?e.target.value as TagShape:undefined})}><option value="">Keep shape</option>{tagShapes.map(s=><option key={s}>{s}</option>)}</select></label>
      </div>
      <div className="actions"><button disabled={disabled||selectedLinked||!Object.values(patch).some(x=>x!==undefined)} onClick={()=>{apply({type:'edit',floorId,ids:selected.map(r=>r.id),patch},()=>setPatch({}));}}>Apply edit</button><button disabled={disabled||selectedLinked} onClick={()=>apply({type:'edit',floorId,ids:selected.map(r=>r.id),patch:{confirmed:true}})}>Confirm</button><button className="secondary" disabled={disabled||selectedLinked} onClick={()=>{if(window.confirm('Remove selected risers and their fixture circles from the working draft?')){apply({type:'delete',floorId,ids:selected.map(r=>r.id)},()=>setChosen([]));}}}>Delete risers</button></div>
      {!selectedLinked&&<details><summary>Set floor range for selected risers</summary><p>Replace the additional floor references for the selected risers; active target work is never overwritten.</p>
        {floors.filter(f=>f.id!==floorId&&f.aligned&&f.gridKey===floor?.gridKey).map(f=><label className="inline" key={f.id}><input type="checkbox" checked={rangeTargets.includes(f.id)} onChange={e=>setRangeTargets(old=>e.target.checked?[...old,f.id]:old.filter(id=>id!==f.id))}/>{f.name}</label>)}
        <label className="inline"><input type="checkbox" checked={rangeCarry} onChange={e=>setRangeCarry(e.target.checked)}/>Carry fixture circles too</label>
        <button disabled={disabled} onClick={()=>apply({type:'range',floorId,ids:selected.map(r=>r.id),targets:rangeTargets,carryFixtures:rangeCarry})}>Apply floor range</button>
      </details>}
      {single&&<><p className="subtle">Select a saved water-supply pipe. Verify system and zone compatibility before approval.</p><label>Fed by saved line<select disabled={busy||!floor?.aligned} value={feed?.pipeId??''} onChange={e=>apply({type:'feed',floorId,riserId:single.id,pipeId:e.target.value||null})}><option value="">No feed line</option>{pipes.map(p=><option key={p.id} value={p.id}>{p.label||p.id.slice(0,8)}</option>)}</select></label>
      <div className="actions"><button disabled={disabled||selectedLinked} onClick={newCircle}>Fixtures · draw circle</button></div>
      {layout.circles.filter(c=>c.riserId===single.id).map(c=><div className="actions" key={c.id}><span>{c.fixtures.map(f=>f.tag).join(', ')||'Empty circle'}</span><button className="secondary" disabled={disabled||selectedLinked} onClick={()=>setCircle(structuredClone(c))}>Edit fixture circle</button><button className="secondary" disabled={disabled||selectedLinked} onClick={()=>apply({type:'removeCircle',floorId,id:c.id})}>Remove circle</button></div>)}
      </>}
    </details>}
    {circle&&<div className="form-stack">
      <strong>Fixture circle · {circle.fixtures.length} selected</strong>
      <div className="actions">{circle.fixtures.map(f=><button className="secondary" key={f.id} onClick={()=>setCircle({...circle,fixtures:circle.fixtures.filter(x=>x.id!==f.id)})}>{f.tag} ×</button>)}</div>
      <label>Fixture tag<input value={manualTag} onChange={e=>setManualTag(e.target.value)}/></label><label>Fixture type<input value={manualType} onChange={e=>setManualType(e.target.value)} placeholder="WC, LAV, BT"/></label>
      <button className="secondary" disabled={!manualTag.trim()||!manualType.trim()||disabled} onClick={()=>pick('Mark the fixture on the plan',point=>{setCircle({...circle,fixtures:[...circle.fixtures,{id:crypto.randomUUID(),tag:manualTag.trim(),type:manualType.trim(),point,sourceObjectId:null}]});setManualTag('');setManualType('');})}>Mark fixture by hand</button>
      <div className="actions"><button disabled={disabled} onClick={()=>{apply({type:'circle',floorId,circle},result=>{const candidateIds=[...result.draft.rangeLinks.filter(link=>link.sourceFloorId===floorId&&link.riserId===circle.riserId&&!link.carryFixtures).map(link=>link.targetFloorId),...result.draft.layouts.filter(row=>row.follows===floorId&&row.carryFixtures===false&&!row.fixtureRiserIds?.includes(circle.riserId)).map(row=>row.floorId)];if(candidateIds.length&&circle.fixtures.length)setCarryPrompt({riserId:circle.riserId,targets:[...new Set(candidateIds)],count:circle.fixtures.length});setCircle(undefined);});}}>Save fixture circle</button><button className="secondary" onClick={()=>setCircle(undefined)}>Cancel circle</button></div>
    </div>}
    {carryPrompt&&<section className="acceptance-check"><strong>Put the same {carryPrompt.count} fixtures on the matching riser in {carryPrompt.targets.length} other floors?</strong><p>{floors.filter(f=>carryPrompt.targets.includes(f.id)).map(f=>f.name).join(', ')}</p><div className="actions"><button disabled={busy} onClick={()=>apply({type:'carry',floorId,riserId:carryPrompt.riserId,targets:carryPrompt.targets},()=>{setNotice('Carried fixtures to '+carryPrompt.targets.length+' linked floors.');setCarryPrompt(undefined);})}>Yes, carry fixtures</button><button className="secondary" onClick={()=>setCarryPrompt(undefined)}>No</button></div></section>}
    <details><summary>Copy floor / floor range</summary>
      {floors.filter(f=>f.id!==floorId&&f.aligned&&f.gridKey===floor?.gridKey).map(f=><label className="inline" key={f.id}><input type="checkbox" checked={targets.includes(f.id)} onChange={e=>setTargets(old=>e.target.checked?[...old,f.id]:old.filter(id=>id!==f.id))}/>{f.name}{f.layoutKey===floor?.layoutKey?' · Same layout':''}</label>)}
      <label className="inline"><input type="checkbox" checked={carry} onChange={e=>setCarry(e.target.checked)}/>Carry same fixtures and follow the source floor</label>
      <button disabled={disabled||!targets.length||!layout.risers.length} onClick={()=>{apply({type:'follow',floorId,targets,carryFixtures:carry},()=>{setNotice('Copied '+layout.risers.length+' risers'+(carry?' and '+layout.circles.length+' fixture circles':'')+' to '+targets.length+' floors.');setTargets([]);});}}>Copy to selected floors</button>
      {notice&&<p>{notice}</p>}
    </details>
    <Units key={JSON.stringify(draft.units)} draft={draft} apply={apply} busy={busy}/>
  </section>;
}

export function ProjectRiserSettings({projectId}:{projectId:string}){
  const workspace=useRiserWorkspace(projectId);
  if(!workspace.state)return workspace.error?<p className="error">{workspace.error} <button className="secondary" onClick={workspace.reload}>Retry WSFU settings</button></p>:null;
  return <section className="panel" aria-label="Project fixture-unit settings">{workspace.error&&<p role="alert">{workspace.error} <button className="secondary" onClick={workspace.reload}>Reload</button></p>}<Units key={JSON.stringify(workspace.state.draft.units)} draft={workspace.state.draft} apply={workspace.apply} busy={workspace.busy}/></section>;
}
