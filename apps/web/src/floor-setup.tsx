import { useState, useEffect, useRef } from 'react';
import type { SheetEvidence } from '../../../src/domain/plan-sheets.ts';
import { floorFields, verificationToleranceMm } from '../../../src/domain/floor-setup.ts';
import type { CalibrationSource, FloorDecisions, FloorField, FloorSuggestions } from '../../../src/domain/floor-setup.ts';
import { useLoad, useWrite } from './api.ts';
import { GridAlignment } from './grid-alignment.tsx';
import { FloorCalibration } from './floor-calibration.tsx';
import type { SavedCalibration } from './floor-calibration.tsx';
import {Viewer,type PlanIndex} from './plans.tsx';
import {Icon} from './dashboard.tsx';
import './floor-layout.css';
import { LoadState, type ProjectDetails, floorSetup } from './projects.tsx';

type Setup = {
  floor: { id: string; name: string; sourcePageId: string | null; mappingVersion: number };
  sheets: { id: string; label: string; purpose: string; linkedFloors: { id: string; name: string }[] }[];
  source: (CalibrationSource & { imageUrl: string }) | null;
  details: { decisions: FloorDecisions | null; suggestions: FloorSuggestions; evidenceAvailable: boolean };
  calibration: SavedCalibration | null;
};
type Step = 'Sheet' | 'Floor details' | 'Calibration';
const steps: Step[] = ['Sheet', 'Floor details', 'Calibration'];

type Floor=ProjectDetails['floors'][number];
type Meta={purpose:string|undefined;number:string;title:string;source:string;scale:string;plans:string;ratio:number|undefined};
type Props={base:string;floor:Floor;reloadProject:()=>void};
export function FloorSetup(props:Props){
  const {base,floor}=props;
  const path=base+'/floors/'+floor.id;
  const state=useLoad<Setup>(path+'/setup');
  const [step,setStep]=useState<Step>(()=>steps[Number(new URLSearchParams(location.search).get('step'))-1]??'Sheet');
  if(!state.data)return <LoadState {...state}/>;
  const data=state.data;
  const common={...props,setup:data,path,step:data.source?step:'Sheet' as Step,setStep,
    reload:()=>{props.reloadProject();state.reload()}};
  return floor.source?.setId&&floor.linkedSheet&&floor.linkedSheet===data.floor.sourcePageId?
    <LinkedSetup {...common} setId={floor.source.setId}/>:<Workspace {...common}/>;
}
type WorkspaceProps=Props & {setup:Setup;path:string;step:Step;setStep:(s:Step)=>void;reload:()=>void};
function LinkedSetup({setId,...props}:WorkspaceProps & {setId:string}){
  const index=useLoad<PlanIndex>(props.base+'/plan-sets/'+setId+'/sheets');
  return <Workspace {...props} index={index.data}/>;
}
function Workspace({setup,path,base,floor,step,setStep,reload,index}:WorkspaceProps & {index?:PlanIndex|undefined}){
  const [focus,choose]=useState(step==='Sheet'||!floor.source?'':floor.id);
  const [large,expand]=useState(false);
  const [decisions,update]=useState<Partial<FloorDecisions>>(setup.details.decisions??{});
  const [tool,open]=useState<'Review calibration'|'Building grid alignment'|'Review setup'>();
  const modal=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(tool)modal.current?.showModal()},[tool]);
  useEffect(()=>{
    function escape(e:KeyboardEvent){if(e.key==='Escape')expand(false)}
    window.addEventListener('keydown',escape);
    return ()=>window.removeEventListener('keydown',escape);
  },[]);
  const source=setup.source;
  const sheet=index?.sheets.find(s=>s.id===setup.floor.sourcePageId);
  const page=sheet?.page??floor.source?.page??1;
  const cad=index?.cadSheets?.[page-1];
  const number=!source?'No sheet':sheet?.sheetNumber||floor.source?.sheetNumber||'Page '+page;
  const scale=setup.details.decisions?setup.details.decisions.scale.value:setup.details.suggestions.scale?.value;
  const meta={number,title:sheet?.title??'',purpose:sheet?.purpose.replaceAll('_',' '),source:cad?'DWG · '+cad.layout:floor.source?.fileName?.split('.').pop()?.toUpperCase()||'—',
    scale:cad?'1:'+cad.scale:scale||'Unknown',ratio:cad?.scale,
    plans:base+'/plans'+(floor.source?.setId?'?set='+floor.source.setId+'&page='+page:'')};
  function go(s:Step){
    setStep(s);
    choose(s==='Sheet'||!floor.source?'':floor.id);
    const url=new URL(location.href);
    if(s==='Sheet')url.searchParams.delete('step');
    else url.searchParams.set('step',String(steps.indexOf(s)+1));
    history.replaceState(null,'',url);
  }
  const changed=floorFields.some(([k])=>decisions[k]?.value!==setup.details.decisions?.[k].value||
    decisions[k]?.choice!==setup.details.decisions?.[k].choice);
  useEffect(()=>{
    if(!changed)return;
    const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true};
    window.addEventListener('beforeunload',guard);
    return ()=>window.removeEventListener('beforeunload',guard);
  },[changed]);
  const version=setup.floor.mappingVersion;
  const aligned=setup.calibration?.gridEvidence;
  return <>
    <nav className="progress" aria-label="Floor setup steps">
      {steps.map((s,i)=><button key={s} aria-label={i+1+'. '+s} aria-current={step===s?'step':undefined}
        disabled={!source&&i>0} onClick={()=>go(s)}><span>{i+1}</span>{s}</button>)}
    </nav>
    {changed&&step!=='Floor details'&&<button className="plain" onClick={()=>go('Floor details')}>Unsaved floor details · Return to review</button>}
    <div className="ps fsgrid">
      <section className="panel inspector">
        {step==='Sheet'?<SheetStep setup={setup} path={path} floor={floor} meta={meta}
          onSaved={linked=>{go(linked?'Floor details':'Sheet');reload()}} next={cal=>go(cal?'Calibration':'Floor details')}/>:
          step==='Floor details'?<DetailsStep setup={setup} path={path} decisions={decisions} update={update}
            back={()=>go('Sheet')} next={()=>{go('Calibration');reload()}}/>:<>
          <div className="fgroup">
            <div className="row spread"><h2>Calibration</h2><span className={'chip dot '+(floor.calibrated?'success':'warning')}>{floor.calibrated?'Confirmed':'Pending'}</span></div>
            <dl><div><dt>Linked sheet</dt><dd>{number}</dd></div><div><dt>Plot scale</dt><dd>{meta.scale}</dd></div>
            <div><dt>Calibration tolerance</dt><dd>{verificationToleranceMm} mm</dd></div></dl>
            {aligned&&<small>Aligned to building grid · {Math.max(...aligned.errorsMm).toFixed(3)} mm maximum error</small>}
          </div>
          <div className="fgroup"><h2>Drawing verification</h2>
            <dl><div><dt>Independent checks</dt><dd>3 minimum</dd></div><div><dt>Maximum deviation</dt><dd>2 mm</dd></div></dl>
            <small>Any check over 2 mm blocks sign-off.</small></div>
          <div className="fgroup">
            <button className="wide" onClick={()=>open('Review calibration')}>Review calibration <Icon k="arrow"/></button>
            <button className="wide" onClick={()=>open('Building grid alignment')}>Building grid alignment <Icon k="arrow"/></button></div>
          <div className="factions"><button onClick={()=>go('Floor details')}>Previous</button>
            <button className="primary" onClick={()=>open('Review setup')}>Review setup <Icon k="arrow"/></button></div>
        </>}
      </section>
      <section className={'panel viewer'+(large?' full':'')}>
        {source?<Viewer key={focus+version} src={source.imageUrl} base={base} current={focus&&floor.source?floor:undefined}
          linked={floor.source?[floor]:[]} choose={choose} large={large} expand={expand}
          sheet={{page,sheetNumber:number,excludedFromDrafting:!!sheet?.excludedFromDrafting}} scale={meta.ratio} pending={false} sourceLabel={meta.source.split(' · ')[0]}/>:
          <div className="noPlan"><Icon k="layers"/><h2>Link a reviewed sheet</h2><p>Select a sheet to start floor setup.</p><a href={base+'/plans'}>View Plan Sets →</a></div>}
      </section>
    </div>
    {tool&&source&&<dialog className="planDialog setupTool" ref={modal} aria-label={tool} onClose={()=>open(undefined)}>
      <button className="dismiss" aria-label="Close" onClick={()=>modal.current?.close()}>×</button>
      {tool==='Review calibration'?<FloorCalibration path={path} version={version} source={source} saved={setup.calibration} scale={scale??null} reload={reload}/>:
      tool==='Building grid alignment'?setup.calibration&&!aligned?<><h2>Building grid alignment</h2><p>This sheet already has a saved calibration. Grid alignment cannot replace it.</p></>:
      <GridAlignment path={path} version={version} source={source} evidence={aligned??null} reload={reload}/>:<>
        <h2>Review setup</h2><p>{floor.name} · {floorSetup(floor)}</p>
        {floorFields.map(([key,label])=><p key={key}>{label} · {setup.details.decisions?.[key].value??'Unknown'}</p>)}
        <p>Calibration · {floor.calibrated?'Confirmed':'Pending'}</p>
        <a href={base+'?tab=floors'}>View floors →</a>
      </>}
    </dialog>}
  </>;
}

function SheetStep({ setup, path, next, onSaved, floor,meta }: {
  floor:Floor;meta:Meta;
  setup: Setup; path: string; next: (calibration?:boolean) => void; onSaved: (linked: boolean) => void;
}) {
  const [selection, setSelection] = useState(setup.floor.sourcePageId ?? '');
  const write = useWrite();
  const current = setup.floor.sourcePageId;
  const picked = setup.sheets.find(({ id }) => id === selection);
  const linked = picked?.linkedFloors.filter(({ id }) => id !== setup.floor.id) ?? [];
  const assigned = linked.length === 1 ? linked[0] : undefined;
  const canShare = linked.length > 0 && picked?.purpose === 'floor_plan';
  const notice = 'Saved drawing geometry and revision history stay in place. Floor details and calibration will need to be reviewed again.';
  function save(sheetId: string | null, share = false) {
    const confirmation = share ? `Use this same source sheet on this floor as well? ${notice} The other floors are unchanged.` : assigned && sheetId ? `Move this sheet from ${assigned.name} to this floor? ${notice} This also removes the sheet from ${assigned.name}.`
      : current ? `${sheetId ? 'Change' : 'Unlink'} the plan sheet? ${notice}` : '';
    if (confirmation && !window.confirm(confirmation)) return;
    void write.run(path + '/page', {
      sourcePageId: sheetId, mappingVersion: setup.floor.mappingVersion,
      ...(share && sheetId ? { shareSource: true } : assigned && sheetId ? { moveFromFloorId: assigned.id } : {}),
    }, () => onSaved(Boolean(sheetId)));
  }
  return <>
    <div className="fgroup">
      <div className="row spread"><h2>Plan sheet</h2>{current&&<span className="chip success dot">Linked</span>}</div>
    <label className="sourcePick">Reviewed sheet<select value={selection} disabled={write.busy} onChange={(event) => setSelection(event.target.value)}>
      <option value="">Select a reviewed sheet</option>
      {setup.sheets.map((sheet) => <option value={sheet.id} key={sheet.id} title={sheet.label}>{sheet.id===current?meta.number+' · '+(meta.purpose||sheet.purpose).replaceAll('_',' ').replace(/^./,v=>v.toUpperCase()):sheet.label}
        {sheet.id!==current&&sheet.linkedFloors.some(({ id }) => id !== setup.floor.id) ? ` (linked to ${sheet.linkedFloors.filter(({ id }) => id !== setup.floor.id).map(({ name }) => name).join(', ')})` : ''}</option>)}
    </select></label>
    {current&&selection===current&&setup.source&&<a className="planThumb" href={meta.plans}>
      <img src={setup.source.imageUrl} alt=""/><span><b>{meta.number}</b><small>{meta.title||picked?.label}</small></span>
    </a>}
    {!setup.sheets.length&&<p>Review sheets in <a href={meta.plans}>Plan Sets</a> to link one here.</p>}
    {write.error&&<p className="error" role="alert">{write.error}</p>}
    </div>
    <div className="fgroup"><div className="row spread"><h2>Sheet information</h2><a className="plain" href={meta.plans}>Plan Sets <Icon k="arrow"/></a></div>
      {current&&selection===current?<dl>
        <div><dt>Source</dt><dd>{meta.source}</dd></div>
        <div><dt>Plot scale</dt><dd>{meta.scale}</dd></div>
        <div><dt>Also linked to</dt><dd>{linked.map(f=>f.name).join(', ')||'None'}</dd></div>
      </dl>:<p>{picked?.label||'Choose a reviewed sheet to continue.'}</p>}
    </div>
    <div className="fgroup"><h2>Setup progress</h2>
      <button className="jump" disabled={!current} onClick={()=>next()}>Floor details <span>{floor.detailsConfirmed?'Confirmed':'Needs review'}</span><Icon k="right"/></button>
      <button className="jump" disabled={!current} onClick={()=>next(true)}>Calibration <span>{floor.calibrated?'Confirmed':'Pending'}</span><Icon k="right"/></button>
    </div>
    <div className="factions">
      {current && <button type="button" className="plain" disabled={write.busy} onClick={() => save(null)}>Unlink sheet</button>}
      {current && selection === current
        ? <button type="button" className="primary" aria-label="Continue to floor details" onClick={()=>next()}>Floor details <Icon k="arrow"/></button>
        : <>
          {canShare && <button type="button" disabled={write.busy} onClick={() => save(selection, true)}>Share sheet with this floor</button>}
          {linked.length <= 1 && <button type="button" disabled={!selection || write.busy} onClick={() => save(selection)}>
            {assigned ? 'Move it to this floor' : current ? 'Change sheet' : 'Link sheet'}</button>}
        </>}
    </div>
  </>;
}

function DetailsStep({setup,path,decisions,update,back,next}:{
  setup:Setup;path:string;decisions:Partial<FloorDecisions>;update:(d:Partial<FloorDecisions>)=>void;back:()=>void;next:()=>void
}){
  const [field,select]=useState<FloorField>();
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(field)dialog.current?.showModal()},[field]);
  const write=useWrite();
  const {suggestions}=setup.details;
  const row=floorFields.find(([key])=>key===field);
  function save(){
    const missing=floorFields.find(([key])=>!decisions[key]);
    if(missing){select(missing[0]);return}
    void write.run(path+'/details',{mappingVersion:setup.floor.mappingVersion,decisions},next)
  }
  return <>
    <div className="fgroup"><div className="row spread"><h2>Floor details</h2>
      <small>{Object.keys(decisions).length} of {floorFields.length} reviewed</small></div>
      <small>{setup.details.evidenceAvailable?'Check each value against the sheet.':'Evidence unavailable. Enter a correction or keep the value unknown.'}</small></div>
    <div className="fgroup decisions">{floorFields.map(([key,label])=>{
      const d=decisions[key];
      return <button className="decision" key={key} disabled={write.busy} onClick={()=>select(key)}>
        <span><small>{label}</small><b>{(d?d.value:suggestions[key]?.value)||'Unknown'}</b></span>
        <em>{!d?'Review':d.choice==='unknown'?'Kept unknown':d.choice==='confirmed'?'Confirmed':'Corrected'}</em><Icon k="right"/>
      </button>
    })}</div>
    {write.error&&<p role="alert" className="error">{write.error}</p>}
    <div className="factions"><button onClick={back}>Previous</button>
      <button className="primary" aria-label="Confirm floor details" title="Save decisions and continue to calibration" onClick={save} disabled={write.busy}>{write.busy?'Saving…':'Calibration'} <Icon k="arrow"/></button></div>
    {field&&row&&<dialog className="planDialog" ref={dialog} aria-label={row[1]} onClose={()=>select(undefined)}>
      <button className="dismiss" aria-label="Close" onClick={()=>dialog.current?.close()}>×</button>
      <FieldEditor key={field} row={row} setup={setup} prior={decisions[field]} apply={d=>{update({...decisions,[field]:d});dialog.current?.close()}}/>
    </dialog>}
  </>;
}
function FieldEditor({row,setup,prior,apply}:{row:typeof floorFields[number];setup:Setup;prior:FloorDecisions[FloorField]|undefined;apply:(d:FloorDecisions[FloorField])=>void}){
  const [key,label,max]=row;
  const hint=setup.details.suggestions[key];
  const [choice,choose]=useState<string>(prior?.choice??'');
  const [value,setValue]=useState(prior?.value??hint?.value??'');
  const [show,toggle]=useState(false);
  return <form onSubmit={e=>{
    e.preventDefault();
    if(choice==='confirmed'&&hint)apply({choice,value:hint.value});
    if(choice==='unknown')apply({choice,value:null});
    if(choice==='corrected'&&value.trim())apply({choice,value:value.trim()});
  }}>
    <h2>{label}</h2>
    {hint?<p>Read from plan · <strong>{hint.value}</strong> <button type="button" className="plain" aria-expanded={show} onClick={()=>toggle(!show)}>{show?'Hide evidence':'Show evidence'}</button></p>:<p>No plan value found.</p>}
    {show&&hint&&setup.source&&<EvidenceCrop source={setup.source} evidence={hint.evidence}/>}
    <label>Review decision<select aria-label={label+' decision'} required value={choice} onChange={e=>choose(e.target.value)}>
      <option value="">Choose an answer</option>
      {hint&&<option value="confirmed">Confirm plan value</option>}
      <option value="corrected">Correct or enter value</option><option value="unknown">Keep unknown</option>
    </select></label>
    {choice==='corrected'&&<label>Corrected {label.toLowerCase()}<input required pattern=".*\S.*" value={value} maxLength={max} onChange={e=>setValue(e.target.value)}/></label>}
    <small>Choose Calibration on Floor details to save your decisions.</small>
    <button className="primary">Apply decision</button>
  </form>
}

function EvidenceCrop({ source, evidence }: { source: NonNullable<Setup['source']>; evidence: SheetEvidence }) {
  const [left, top, width, height] = evidence.box;
  const x = Math.max(0, left - 0.025);
  const y = Math.max(0, top - 0.012);
  const cropWidth = Math.min(1 - x, Math.max(0.22, width + 0.05));
  const cropHeight = Math.min(1 - y, Math.max(0.045, height + 0.024));
  return <figure className="setup-evidence">
    <div className="setup-evidence-crop" style={{ aspectRatio: cropWidth * source.widthPoints / (cropHeight * source.heightPoints) }}>
      <img src={source.imageUrl} alt={`Highlighted title block on plan page ${evidence.page}`} style={{
        width: 100 / cropWidth + '%', left: -100 * x / cropWidth + '%', top: -100 * y / cropHeight + '%',
      }} />
      <span className="sheet-evidence-box" style={{
        left: 100 * (left - x) / cropWidth + '%', top: 100 * (top - y) / cropHeight + '%',
        width: 100 * width / cropWidth + '%', height: 100 * height / cropHeight + '%',
      }} />
    </div>
    <figcaption>Page {evidence.page} · {evidence.text}</figcaption>
  </figure>;
}
