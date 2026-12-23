import { DrawingCanvas } from './drawing-canvas.tsx';
import { useLoad } from './api.ts';
import { createPortal } from 'react-dom';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';
import type { Point } from '../../../src/domain/calibration.ts';
import { acceptanceToleranceMm } from '../../../src/domain/plan-acceptance.ts';
import { fixturePosition, overlapsFixture, withinFixtureTolerance } from '../../../src/domain/auto-fixtures.ts';
import { AlignmentEditor,AlignmentReport } from './sheet-alignment.tsx';
import type { FixtureArea, FixtureBoundary, Registration } from '../../../src/domain/ai-drafting.ts';
import { useEffect, useRef, useState } from 'react';
import {agentNames,effectiveDraftingAgent} from '../../../src/domain/synccos-agents.ts';
import type { DraftingAgentChoice } from '../../../src/domain/synccos-agents.ts';
import { fixtureTypes, validFixtureArea, referenceReviewNote } from '../../../src/domain/ai-drafting.ts';
import type { AiJobView, AiReferenceOptions, FixtureReview, FixtureSuggestion, FixtureType, ReferenceMode } from '../../../src/domain/ai-drafting.ts';

import type { DraftSession, StagedFixtures } from '../../../src/domain/drawing.ts';
import type { DrawingObject, Edit } from '../../../src/domain/revisions.ts';
import { formatAiCharge } from './ai-usage.tsx';
import { api, useWrite } from './api.ts';

type FixtureEdit = Extract<Edit, { type: 'add' | 'replace' }>;
type Jobs = { boundary:FixtureBoundary; sharedSheet:boolean; dwg:boolean; enabled: boolean; ready: boolean; jobs: AiJobView[]; references: AiReferenceOptions };

export function AiDrafting({ existing, path, session, busy, staged, onStage, setPreview }: {
  existing:readonly DrawingObject[]; path: string; session: DraftSession; busy: boolean; staged: string | null;
  onStage: (review: StagedFixtures) => boolean; setPreview: (objects: DrawingObject[]) => void;
}) {
  const url = path + '/ai/jobs';
  const [data, setData] = useState<Jobs>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [prompt, setPrompt] = useState('Detect visible plumbing fixtures on this floor plan.');
  const [corner,setCorner]=useState<{x:number;y:number}>();
  const areaWrite=useWrite();
  const [pendingArea,markArea]=useState<FixtureArea|null>();
  const boundary=data?.boundary;
  const currentSheet=boundary?.mappingVersion===session.mapping.version;
  const area=currentSheet ? (pendingArea===undefined?boundary?.area:pendingArea) : null;
  const areaReady=!!area && pendingArea===undefined && !corner && !areaWrite.busy;
  function saveArea(next:FixtureArea|null){
    if(!boundary || !currentSheet)return;
    markArea(next);
    void areaWrite.run<FixtureBoundary>(url+'/boundary',{
      mappingVersion:session.mapping.version,version:boundary.version,area:next,
    },saved=>{
      setData(prev=>prev&&{...prev,boundary:saved});
      markArea(undefined);
      setRefresh(n=>n+1);
    },true);
  }
  const [agent,setAgent]=useState<DraftingAgentChoice>('automatic');
  const [pendingAnswers,setPendingAnswers]=useState(false);
  const [selected, setSelected] = useState('');
  const [referenceMode, setReferenceMode] = useState<ReferenceMode>('recommended');
  const [alignment,setAlignment]=useState<Registration['input']|null>();
  const write = useWrite();
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await api<Jobs>(url, { signal: controller.signal });
        if (!controller.signal.aborted) { setData(prev=>prev && prev.boundary.mappingVersion===response.boundary.mappingVersion &&
          prev.boundary.version>response.boundary.version ? {...response,boundary:prev.boundary}:response); setError(''); }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Analysis status is unavailable.');
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void load(), 4000);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, refresh, session.revision?.number]);
  const current = data?.jobs.find((item) => item.id === selected) ?? data?.jobs[0];
  const results=useRef<HTMLParagraphElement>(null);
  const awaiting=useRef('');
  useEffect(()=>{
    if(current && current.id===awaiting.current && (current.status==='succeeded'||current.status==='failed')){
      results.current?.scrollIntoView({block:'start'});
      awaiting.current='';
    }
  },[current?.id,current?.status]);
  const active = data?.jobs.some(({ status, stale }) => !stale && (status === 'running' || status === 'queued'));
  const recommended = data?.references.sheets.filter(({ relevance }) => relevance === 'recommended') ?? [];
  const uncertain = data?.references.sheets.filter(({ relevance }) => relevance === 'review') ?? [];
  const referenceCount = referenceMode === 'source' ? 0 : referenceMode === 'recommended' ? recommended.length : data?.references.selected ?? 0;
  const reload = () => setRefresh((value) => value + 1);

  function run(text: string, mode: ReferenceMode,selectedAgent:DraftingAgentChoice=agent,pair=alignment,auto=false) {
    void write.run<{ id: string }>(url, {
      area:auto&&data?.sharedSheet?area??undefined:undefined,auto:auto||undefined, prompt: text, baseRevision: session.revision?.number ?? 0, mappingVersion: session.mapping.version, calibrationId: session.calibrationId,
      referenceMode: mode,agent:selectedAgent,alignment:mode==='source'?undefined:pair??undefined,
    }, ({ id }) => { awaiting.current=id;setSelected(id); reload(); });
  }
  return <section className="ai-drafting form-stack" aria-label="AI drafting">
    <h2>SyncCOS Agents · Fixture detection</h2>
    {(!data && !error) && <p role="status">Loading analysis…</p>}
    {data && !data.enabled && <p>The SyncCOS Agents are not available yet.</p>}
    {data?.enabled && !data.ready && <p>Link a plan and confirm calibration before running fixture detection.</p>}
    {data?.enabled && data.ready && <div className="form-stack">
      {data.sharedSheet && session.source && <>
        <strong>Shared sheet · {session.floorName}</strong>
        <small role="status">{!currentSheet?'Sheet changed. Reload the drawing.':areaWrite.busy?'Saving floor area…':areaWrite.error?'Area not saved.':corner?'Tap the opposite corner.':area?'Floor area saved. Check the highlight before scanning.':'Tap two opposite corners around this floor only.'}</small>
        {areaWrite.error&&<div role="alert">{areaWrite.error}
          {pendingArea!==undefined && <button type="button" onClick={()=>saveArea(pendingArea)}>Retry save</button>}
          <button type="button" onClick={()=>{markArea(undefined);areaWrite.clearError();reload()}}>Use saved area</button>
        </div>}
        <button type="button" aria-label="Mark floor area" disabled={active||write.busy||areaWrite.busy||!currentSheet||!!areaWrite.error||!!area} style={{opacity:1,position:'relative',display:'block',padding:0,width:'100%',height:'auto',border:0}}
          onClick={event=>{
            const r=event.currentTarget.getBoundingClientRect();
            const x=(event.clientX-r.left)/r.width,y=(event.clientY-r.top)/r.height;
            if(x<0||y<0||x>1||y>1)return;
            if(!corner){setCorner({x,y});return;}
            const next={left:Math.min(x,corner.x),top:Math.min(y,corner.y),right:Math.max(x,corner.x),bottom:Math.max(y,corner.y)};
            if(!validFixtureArea(next)){setError('Select two corners around only this floor.');return;}
            saveArea(next);
            setCorner(undefined);setError('');
          }}>
          <img alt="Shared plan for floor selection" src={session.source.imageUrl} style={{display:'block',width:'100%',height:'auto'}}/>
          {corner&&<span style={{position:'absolute',left:corner.x*100+'%',top:corner.y*100+'%',background:'#0045b5',borderRadius:8,width:10,height:10,transform:'translate(-50%,-50%)'}}/>}
          {area&&<span style={{position:'absolute',left:area.left*100+'%',top:area.top*100+'%',width:(area.right-area.left)*100+'%',height:(area.bottom-area.top)*100+'%',background:'#0065c522',border:'2px solid #005ab8'}}/>}
        </button>
        {(corner||area)&&<button type="button" className="secondary" disabled={active||areaWrite.busy||!!areaWrite.error||write.busy} onClick={()=>{if(area)saveArea(null);setCorner(undefined);setError('')}}>{corner?'Cancel selection':'Reset area'}</button>}
      </>}
      <button type="button" disabled={pendingAnswers||write.busy||busy||active||Boolean(staged)||(data.sharedSheet&&!areaReady)}
        onClick={()=>run('Auto-Detect Fixtures · Find every visible plumbing fixture, including dishwashers and washing machines. Report unresolved symbols and location conflicts.', 'source','drafting',undefined,true)}>
        Auto-Detect Fixtures</button>
      <small>{data.dwg?'DWG symbols first, then AI for missed fixtures.':'No DWG linked. AI will scan the calibrated plan.'} Current floor only. AI usage is billable. Review before applying.</small>
    </div>}
    {data?.enabled && data.ready && <details><summary>Advanced · custom prompts and reference sheets</summary><form className="form-stack" onSubmit={(event) => { event.preventDefault(); run(prompt, referenceMode); }}>
      <label className="form-field">Choose SyncCOS Agent<select value={agent} onChange={e=>setAgent(e.target.value as DraftingAgentChoice)}>
        <option value="automatic">Automatic — {agentNames.drafting}</option>
        <option value="drafting">{agentNames.drafting}</option>
        <option value="plan-analyst">{agentNames['plan-analyst']}</option>
      </select></label>
      {effectiveDraftingAgent(agent)==='plan-analyst'&&<small>Review fixture evidence and questions only. This specialist cannot stage or save drawing objects.</small>}
      <label className="form-field">Instructions<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={1000} rows={2} required /></label>
      {data.references.selected > 0 && <>
        <label className="form-field">Reference pages<select value={referenceMode}
          onChange={(event) => {setAlignment(undefined);setReferenceMode(event.target.value === 'source' ? 'source' : event.target.value === 'all' ? 'all' : 'recommended');}}>
          <option value="source">Current floor sheet only · No reference pages</option>
          <option value="recommended">Recommended for this floor ({recommended.length})</option>
          <option value="all">All pages selected in Plans ({data.references.selected})</option>
        </select></label>
        {referenceMode !== 'source' && <><AlignmentEditor key={referenceMode+'-'+data.references.fingerprint+'-'+session.calibrationId} session={session}
          scope={data.references} sheets={referenceMode==='all'?data.references.sheets:recommended} change={setAlignment}/>
        <details>
          <summary>Review page recommendations</summary>
          {recommended.length > 0 && <ReferenceLinks title="Recommended" sheets={recommended} />}
          {uncertain.length > 0 && <ReferenceLinks title="Relevance needs review" sheets={uncertain} />}
          <small>{data.references.selected - recommended.length - uncertain.length} pages match other floors, trades, or cover sheets.</small>
        </details></>}
      </>}
      {referenceMode === 'source' && <small>Only the calibrated floor sheet will be analyzed. No reference pages or plumbing alignment will be sent.</small>}
      {referenceMode !== 'source' && referenceCount === 0 && <small>This run will use the calibrated floor sheet. Select all pages to include references outside the recommendation.</small>}
      {referenceCount > data.references.perBatch && <small>
        AI will check {referenceCount} reference pages in {Math.ceil(referenceCount / data.references.perBatch)} batches.
      </small>}
      <small>Your charge appears in AI Usage as an estimate until reconciliation. Verified usage is billable even when an analysis is partial or fails.</small>
      <button type="submit" disabled={pendingAnswers || alignment===null || Boolean(alignment && (alignment.fingerprint!==data.references.fingerprint || alignment.sourceId!==data.references.sourceId)) || write.busy || busy || active || Boolean(staged) || !prompt.trim()}>{effectiveDraftingAgent(agent)==='plan-analyst'?'Analyze plan evidence':'Run custom analysis'}</button>
    </form></details>}
    {data && data.jobs.length > 1 && <label>Analysis history<select disabled={pendingAnswers} value={current?.id} onChange={(event) => setSelected(event.target.value)}>
      {data.jobs.map((job, i) => <option key={job.id} value={job.id}>{data.jobs.length - i}. {job.decision ?? job.status} · {job.prompt.slice(0, 60)}</option>)}
    </select></label>}
    {(error || write.error) && <p className="error" role="alert">{error || write.error}</p>}
    {current && <>
      <p ref={results} role="status">{current.decision === 'applied' ? 'Saved with drawing' : current.decision === 'discarded' ? 'Discarded' :
        current.stale && (current.status === 'queued' || current.status === 'running') ? 'Analysis is outdated. Start a fresh analysis.' :
        current.status === 'queued' ? 'Queued' : current.status === 'running' ? 'Analyzing plan…' :
          current.status === 'failed' ? current.error ?? 'Analysis failed.' : 'Analysis ready to review'}</p>
      {current.progress && !current.stale && (current.status === 'queued' || current.status === 'running') &&
        <small>{current.progress.batchesDone} of {current.progress.batchesTotal} batches finished · {current.progress.referencesReviewed} of {current.progress.referencesTotal} selected pages reviewed</small>}
      <small>{agentNames[current.agent]}{current.chargeNanoUsd != null && ` · ${formatAiCharge(current.chargeNanoUsd)} estimated`}</small>
      {current.registration && <details><summary>Saved sheet alignment · {current.registration.result.passed?'Passed':'Blocked'}</summary>
        <AlignmentReport registration={current.registration}/></details>}
      {!current.decision && (current.status === 'succeeded' || current.status === 'failed') && <>
        {current.stale && <p>This analysis is outdated. Answers stay with this analysis. Run a fresh analysis to apply suggestions.</p>}
        {current.result && <FixtureChoices pending={setPendingAnswers} refresh={reload} existing={existing} key={current.id} job={current} url={url} session={session}
          answerBusy={busy || Boolean(staged)} blocked={current.registration?.result.passed===false || current.stale || busy || Boolean(staged)} setPreview={setPreview} onStage={onStage} />}
        {current.id === staged && <p>Fixtures are staged as pending edits. Save the revision when you’re ready.</p>}
        <div className="actions">
          <button type="button" className="secondary" disabled={write.busy || busy || Boolean(staged)}
            onClick={() => void write.run(`${url}/${current.id}/discard`, {}, reload)}>Discard analysis</button>
          {current.status === 'failed' && <button type="button" className="secondary" onClick={() => run(current.prompt, current.referenceMode ?? 'all',current.agent,current.registration?.input??null,current.auto)}
            disabled={(current.auto&&data?.sharedSheet&&!areaReady)||!data?.ready || write.busy || active || busy || Boolean(staged)}>Retry analysis</button>}
        </div>
      </>}
    </>}
  </section>;
}

function ReferenceLinks({ title, sheets }: { title: string; sheets: AiReferenceOptions['sheets'] }) {
  return <div>
    <p>{title} ({sheets.length})</p>
    <ul>{sheets.map(({ href, label }) => <li key={href}><a href={href} target="_blank" rel="noreferrer">{label}</a></li>)}</ul>
  </div>;
}

function FixtureChoices({ pending,refresh,existing, job, url, session, blocked, answerBusy, setPreview, onStage }: {
  pending:(value:boolean)=>void;refresh:()=>void;
  existing:readonly DrawingObject[]; job: AiJobView; url: string; session: DraftSession; blocked: boolean; answerBusy:boolean;
  setPreview: (objects: DrawingObject[]) => void; onStage: (review: StagedFixtures) => boolean;
}) {
  const [confirmed,confirm]=useState<Record<number,boolean>>({});
  const [saved,setSaved] = useState(job.reviewDraft);
  const [checks,setChecks]=useState<Record<number,{x:string;y:string}>>(saved?.checks??{});
  const [choices, setChoices] = useState<Record<number, string>>(()=>({
    ...Object.fromEntries(job.result!.fixtures.flatMap((f,i)=>f.verified?[[i,f.type]]:[])), ...saved?.choices,
  }));
  const [resolutions, setResolutions] = useState<Record<number, string>>(saved?.resolutions ?? {});
  const [note, setNote] = useState(saved?.note ?? '');
  const clean = saved && JSON.stringify(saved.checks??{})===JSON.stringify(checks) && saved.note === note &&
    Object.keys({...choices,...saved.choices}).every(k=>choices[+k]===saved.choices[+k]) &&
    Object.keys({...resolutions,...saved.resolutions}).every(k=>resolutions[+k]===saved.resolutions[+k]);
  const [reviewing,review]=useState<number>();
  const [shown, setShown] = useState<number>();
  const write = useWrite();
  const { fixtures, questions, references } = job.result!;
  const calibration = session.calibration;
  const source = session.source;
  const summary=job.result!.auto;
  const positions=fixtures.map(f=>calibration&&source?fixturePosition({...source,calibration},f):null);
  const duplicate=(i:number)=>{
    const p=positions[i];
    return !!summary && !!p && (overlapsFixture(existing,p) ||
      positions.some((other,j)=>j<i && choices[j]!=='exclude' && !!other && withinFixtureTolerance(p,other)));
  };
  const measured=(i:number)=>{
    const c=checks[i];
    return c?.x.trim() && c.y.trim()?{x:Number(c.x),y:Number(c.y)}:undefined;
  };
  const passed=(i:number)=>{
    const p=positions[i],m=measured(i);
    return !!p && Math.hypot(p.x,p.y)<=200000 && (fixtures[i]?.verified || (!!m && withinFixtureTolerance(p,m)));
  };
  useEffect(() => {
    if (blocked || job.agent==='plan-analyst' || !calibration || !source) {
      setPreview([]);
      return;
    }
    const objects: DrawingObject[] = [];
    for (const [index, fixture] of fixtures.entries()) {
      if (choices[index] === 'exclude' || duplicate(index)) continue;
      const point = positions[index]!;
      if (Math.hypot(point.x, point.y) > 200_000) continue;
      objects.push({ id: `${job.id}-${index}`, kind: 'fixture', discipline: 'Plumbing', points: [point],
        label: choices[index] || fixture.type });
    }
    setPreview(objects);
    return () => setPreview([]);
  }, [blocked, calibration, choices, fixtures, job.id, job.agent, setPreview, source, summary, existing]);
  const dirtyAnswers=questions.some((_,i)=>(resolutions[i]??'')!==(saved?.resolutions[i]??''));
  const saveAnswers=()=>{
    if(!dirtyAnswers || answerBusy || write.busy)return;
    void write.run<NonNullable<AiJobView['reviewDraft']>>(
      url+'/'+job.id+'/review-draft',
      {version:saved?.version??0,answersOnly:true,choices:{},resolutions,note:''},
      draft=>{setSaved(draft);refresh()},true);
  };
  useEffect(()=>{
    pending(dirtyAnswers && (!write.error || write.busy));
    return ()=>pending(false);
  },[pending,dirtyAnswers,write.error,write.busy]);
  useEffect(()=>{
    if(dirtyAnswers || write.busy || !job.reviewDraft || job.reviewDraft.version<=(saved?.version??0))return;
    // Keep a concurrent editor's other decisions intact by requiring a reload
    // before writing a different review version.
    if(!clean && saved)return;
    if(!saved && (note || Object.keys(checks).length || Object.keys(choices).length))return;
    setSaved(job.reviewDraft);
    setResolutions(job.reviewDraft.resolutions);
    setChecks(job.reviewDraft.checks??{});
    setChoices(job.reviewDraft.choices);
    setNote(job.reviewDraft.note);
  },[job.reviewDraft,dirtyAnswers,write.busy,saved,clean,note,checks,choices]);
  const flush=useRef(saveAnswers);
  flush.current=saveAnswers;
  useEffect(()=>{
    if(!dirtyAnswers || answerBusy || write.busy || write.error)return;
    const timer=window.setTimeout(()=>flush.current(),450);
    return ()=>window.clearTimeout(timer);
  },[dirtyAnswers,resolutions,answerBusy,write.busy,write.error,saved]);
  useEffect(()=>{
    const send=()=>flush.current();
    const hide=()=>{if(document.hidden)send()};
    window.addEventListener('pagehide',send);
    document.addEventListener('visibilitychange',hide);
    return ()=>{
      window.removeEventListener('pagehide',send);
      document.removeEventListener('visibilitychange',hide);
      send();
    };
  },[]);
  const answered=questions.filter((_,i)=>resolutions[i]?.trim()).length;
  const advisory=job.agent==='plan-analyst';
  const uncheckedLocations=fixtures.flatMap((_,i)=>choices[i]!=='exclude'&&!duplicate(i)&&!passed(i)?[i]:[]);
  const canApply = !advisory && fixtures.length > 0 && fixtures.every((f, i) => Boolean(choices[i]) &&
      (!summary || choices[i]==='exclude' || (!duplicate(i)&&passed(i))) &&
      (f.plumbingSymbol===undefined || choices[i]==='exclude' || confirmed[i])) &&
    Object.values(choices).some((value) => value !== 'exclude') &&
    questions.every((_, i) => Boolean(resolutions[i]?.trim())) && Boolean(note.trim());
  return <div className="form-stack">
    {summary && <section className="form-stack" aria-label="Detection results">
      <strong>{fixtures.filter(f=>f.origin==='DWG').length} DWG · {fixtures.filter(f=>f.origin==='AI').length} AI · {summary.skipped} duplicates skipped</strong>
      <small>Verified symbols are preselected. Check each remaining symbol on the plan within {acceptanceToleranceMm} mm. Symbol centers do not confirm outlet positions.</small>
      <strong role="status">{uncheckedLocations.length} locations to check · {fixtures.filter((_,i)=>choices[i]==='exclude').length} excluded</strong>
      {!!uncheckedLocations.length&&<button type="button" disabled={blocked} onClick={()=>review(uncheckedLocations[0])}>Check next on drawing</button>}
      {reviewing!==undefined && positions[reviewing] && !blocked && <LocationCheck key={reviewing}
        path={url.slice(0,-'/ai/jobs'.length)} session={session} proposal={positions[reviewing]!}
        title={session.floorName+' · '+(reviewing+1)+'. '+fixtures[reviewing]!.type}
        remaining={uncheckedLocations.filter(i=>i!==reviewing).length} duplicate={duplicate(reviewing)}
        cancel={()=>review(undefined)} decide={point=>{
          const i=reviewing;
          if(point)setChecks(prev=>({...prev,[i]:{x:String(point.x),y:String(point.y)}}));
          setChoices(prev=>({...prev,[i]:point?(prev[i]||fixtures[i]!.type):'exclude'}));
          review(uncheckedLocations.find(j=>j!==i));
        }}/>}
      {summary.partial && <p role="alert">AI coverage is incomplete. Review the floor for missing fixtures.</p>}
      {fixtures.some((_,i)=>duplicate(i)||!passed(i)) && <button type="button" disabled={blocked}
        onClick={()=>setChoices({...choices,...Object.fromEntries(fixtures.flatMap((_,i)=>duplicate(i)||!passed(i)?[[i,'exclude']]:[]))})}>Exclude unchecked locations and duplicates</button>}
    </section>}
    {references && <details>
      <summary>Reference sheets reviewed ({references.sheets.filter(({ reviewed, sent }) => reviewed ?? sent).length} of {references.selected})</summary>
      {references.sheets.length > 0 && <ul>
        {references.sheets.map(({ reference, label, href, sent, reviewed }) => <li key={reference}>
          <a href={href} target="_blank" rel="noreferrer">{reference} · {label}</a>{!(reviewed ?? sent) && ' · Could not be verified'}
        </li>)}
      </ul>}
    </details>}
    {questions.length > 0 && <fieldset style={{minWidth:0}}><legend>Open questions</legend>
      <p>{answered} of {questions.length} answered. Explain any item you cannot verify.</p>
      {questions.map((question, i) => {
        const note = referenceReviewNote(question, references);
        const ids = new Set(question.match(/\bR\d+\b/g));
        return <div key={i}>
        {note && <strong>{note}</strong>}
        {note ? <details open><summary>Original batch observation</summary>{question}</details> : <span>{question}</span>}
        {references?.sheets.filter(s => ids.has(s.reference)).map(s =>
          <a key={s.reference} href={s.href} target="_blank" rel="noreferrer" title={s.label}>Open {s.reference} </a>)}
        <textarea rows={3} style={{width:"100%",boxSizing:"border-box",resize:"vertical"}} aria-label={`Resolve question ${i + 1}`} maxLength={500} placeholder="Answer or explain why you dismissed it"
          disabled={answerBusy} value={resolutions[i] ?? ''}
          onChange={(event) => {
            write.clearError();
            setResolutions({ ...resolutions, [i]: event.target.value });
          }} />
      </div>; })}
      <div className="actions">
        <button type="button" className="secondary" disabled={answerBusy||write.busy||!dirtyAnswers} onClick={saveAnswers}>
          {write.error&&dirtyAnswers?'Retry save':'Save answers'}</button>
        <small role="status">{answerBusy?'Finish pending edits before answering.':
          dirtyAnswers?(write.error?'Answers not saved.':write.busy?'Saving…':'Waiting to save…'):
          saved?(answered===questions.length?'Answers saved':'Partial answers saved'):'Answers save automatically'}</small>
      </div>
      <small>Saving does not rerun AI or change the drawing.</small>
    </fieldset>}
    {fixtures.length === 0 && <p>{summary?.skipped?'No new fixtures to add.':'No fixtures were detected. Check the plan before relying on this result.'}</p>}
    {fixtures.map((fixture, i) => {
      const panel=<fieldset key={i}>
      <legend>{i + 1}. {fixture.type}{fixture.room ? ` · ${fixture.room}` : ''}</legend>
      {summary && <>
        <strong>{fixture.origin} · {duplicate(i)?'Duplicate · exclude this location':fixture.verified?'Geometry checked within 2 mm':passed(i)?'Independent check passed':'Location check required'}</strong>
        {!fixture.verified && !duplicate(i) && choices[i]!=='exclude' && <div className="form-stack">
          <button type="button" disabled={blocked||!positions[i]} onClick={()=>review(i)}>{passed(i)?'Recheck':'Confirm'} on drawing</button>
          <details><summary>Enter measured coordinates manually</summary>
          {(['x','y'] as const).map(axis=><label key={axis}>Check {axis.toUpperCase()} (mm)
            <input type="number" step="0.01" disabled={blocked} value={checks[i]?.[axis]??''}
              onChange={e=>setChecks({...checks,[i]:{x:checks[i]?.x??'',y:checks[i]?.y??'',[axis]:e.target.value}})}/></label>)}
          </details>
          {measured(i)&&!passed(i)&&<p role="alert">Outside tolerance. Exclude this location or verify the source.</p>}
        </div>}
      </>}
      {fixture.plumbingSymbol!==undefined && <strong>Plumbing placement · manual review required</strong>}
      <p>{fixture.confidence} confidence · {fixture.evidence}</p>
      {!!fixture.referenceEvidence?.length && <ul aria-label="Reference evidence">
        {fixture.referenceEvidence.map(({ reference, evidence }, i) => <li key={i}>{reference} · {evidence}</li>)}
      </ul>}
      {fixture.uncertainty && <p className="ai-uncertain">{fixture.uncertainty}</p>}
      {fixture.plumbingSymbol!==undefined && <>
        {references?.sheets.filter(r=>r.reference===fixture.referenceEvidence?.[0]?.reference).map(r=>
          <a key={r.reference} href={r.href} target="_blank" rel="noreferrer">Open plumbing source · {r.reference}</a>)}
        {!advisory && choices[i] && choices[i]!=='exclude' && <label><input type="checkbox" disabled={blocked}
          checked={!!confirmed[i]} onChange={e=>confirm({...confirmed,[i]:e.target.checked})}/>
          I checked the source symbol, floor, location and duplicates for fixture {i+1}.</label>}
      </>}
      {job.evidenceUrl && <button type="button" className="secondary" aria-expanded={shown === i}
        onClick={() => setShown(shown === i ? undefined : i)}>{shown === i ? 'Hide plan evidence' : 'Show plan evidence'}</button>}
      {shown === i && <EvidenceCrop fixture={fixture} job={job} />}
      {!advisory&&<label>Fixture {i + 1} decision<select value={choices[i] ?? ''} disabled={blocked}
        onChange={(event) => {confirm({...confirmed,[i]:false});setChoices({ ...choices, [i]: event.target.value });}}>
        <option value="">Choose…</option>
        <option value={fixture.type}>Keep {fixture.type}</option>
        {fixtureTypes.filter((type) => type !== fixture.type).map((type) => <option key={type} value={type}>Change to {type}</option>)}
        <option value="exclude">Exclude fixture</option>
      </select></label>}
    </fieldset>;
      return fixture.verified && !duplicate(i)?<details key={i}><summary>{i+1}. {fixture.type} · {fixture.origin} · {choices[i]==='exclude'?'Excluded':'Verified'}</summary>{panel}</details>:panel;
    })}
    {advisory&&<p>Evidence review only. Run the Drafting Specialist to prepare proposed edits.</p>}
    {!advisory&&fixtures.length > 0 && <>
      <label className="form-field">Review note<textarea maxLength={500} rows={2} value={note} disabled={blocked}
        onChange={(event) => setNote(event.target.value)} /></label>
      <button type="button" disabled={blocked || write.busy || !!clean}
        onClick={()=>void write.run<NonNullable<AiJobView['reviewDraft']>>(
          `${url}/${job.id}/review-draft`, {version:saved?.version ?? 0,choices,resolutions,note,checks:summary?checks:undefined},
          draft=>setSaved(draft))}>Save review draft</button>
      {clean && <p role="status">Review draft saved. No drawing edits applied. Confirm placements before applying.</p>}
      <button type="button" disabled={blocked || write.busy || dirtyAnswers || !canApply} onClick={() => {
        const review: FixtureReview = {
          fixtures: fixtures.map((f, index) => ({ index, ...(summary&&!f.verified&&choices[index]!=='exclude'?{measured:measured(index)}:{}), ...(f.plumbingSymbol!==undefined?{plumbingConfirmed:!!confirmed[index]}:{}), type: choices[index] === 'exclude' ? null : choices[index] as FixtureType })),
          questions: questions.map((_, index) => ({ index, resolution: resolutions[index]! })), note,
        };
        void write.run<{ edits: FixtureEdit[] }>(`${url}/${job.id}/stage`, { review },
          ({ edits }) => { if (onStage({ jobId: job.id, review, edits })) setPreview([]); });
      }}>Apply as pending edits</button>
    </>}
    {write.error && <p className="error" role="alert">{write.error}</p>}
  </div>;
}

function EvidenceCrop({ fixture, job }: { fixture: FixtureSuggestion; job: AiJobView }) {
  const { x, y, width, height } = fixture.box;
  const aspectRatio = job.sheetAspect * width / height;
  return <div className="ai-evidence" style={{ aspectRatio, width: `min(100%, ${200 * aspectRatio}px)` }}>
    <img src={job.evidenceUrl} alt={`Plan crop for ${fixture.type}`} style={{
      width: `${100 / width}%`, left: `${-100 * x / width}%`, top: `${-100 * y / height}%`,
    }} />
  </div>;
}


function LocationCheck({path,session,proposal,title,remaining,duplicate,cancel,decide}:{
  path:string; session:DraftSession; proposal:Point; title:string; remaining:number; duplicate:boolean;
  cancel:()=>void; decide:(point?:Point)=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [target,focus]=useState(proposal);
  const [point,pick]=useState<Point>();
  const [snap,setSnap]=useState(true);
  const lines=useLoad<PlanLine[]>(path+'/calibration-lines?mappingVersion='+session.mapping.version);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const ok=point && Math.hypot(proposal.x,proposal.y)<=200000 && withinFixtureTolerance(proposal,point);
  const noop=()=>{};
  return createPortal(<dialog ref={dialog} aria-label="Check fixture on drawing" onCancel={cancel}
    onKeyDown={e=>e.stopPropagation()} style={{width:'min(96vw,940px)',maxHeight:'96dvh',padding:12,border:0,borderRadius:12}}>
    <div className="form-stack">
      <strong>{title} · {remaining} more to check</strong>
      <small>Orange ring = proposed location. Zoom and tap the actual symbol center on the plan. The blue cross marks your pick. Drag to pan.</small>
      <div className="fixture-check-plan">
        <DrawingCanvas session={session} target={target} fixtureReview={{proposal,measured:point}}
          objects={[]} marks={[]} underlay={{visible:true,opacity:1}} lines={lines.data??[]}
          tool="fixture" snap={snap} frozen={false} selected="" anchor={null} cursor={null}
          setCursor={noop} select={noop} move={noop} place={pick}/>
      </div>
      <div className="actions" style={{flexWrap:'wrap'}}>
        <button type="button" onClick={()=>focus({...proposal})}>Recenter</button>
        <label className="inline"><input type="checkbox" checked={snap&&!!lines.data?.length} disabled={!lines.data?.length}
          onChange={e=>setSnap(e.target.checked)}/>{lines.data?.length?'Snap to plan lines':'Free pick · no lines loaded'}</label>
      </div>
      <strong role="status">{duplicate?'Duplicate location. Exclude this fixture.':point?
        Math.hypot(point.x-proposal.x,point.y-proposal.y).toFixed(3)+' mm difference · '+(ok?'Within tolerance':'Outside tolerance. Pick again or exclude.'):'Waiting for a plan point · '+acceptanceToleranceMm+' mm maximum'}</strong>
      <div className="actions" style={{flexWrap:'wrap'}}>
        <button type="button" disabled={!ok||duplicate} onClick={()=>point&&decide(point)}>{remaining?'Confirm and continue':'Confirm location'}</button>
        <button type="button" className="secondary" onClick={()=>decide()}>Exclude</button>
        <button type="button" className="secondary" onClick={cancel}>Cancel</button>
      </div>
      <small>Updates this review only. Apply pending edits and save a revision to change the drawing.</small>
    </div>
  </dialog>,document.body);
}
