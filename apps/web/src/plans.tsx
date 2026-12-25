import { isCoverTitle } from '../../../src/domain/plan-sheets.ts';
import {detectedFloors} from '../../../src/domain/detected-floors.ts';
import {floorBand} from './floor-band.ts';
import {worldToSheet} from '../../../src/domain/calibration.ts';
import type {Revision} from '../../../src/domain/revisions.ts';
import type {ProjectDetails} from './projects.tsx';
import { useRef, useState, useEffect, useId } from 'react';
import type { FormEvent } from 'react';
import { groupedPlanSets, groupedSheets, planSetOrder } from '../../../src/domain/sheet-order.ts';
import type { SheetOrder, SheetOrderInput } from '../../../src/domain/sheet-order.ts';
import { sheetPurposes } from '../../../src/domain/plan-sheets.ts';
import type { ReadFromPlan, SheetEvidence, SheetPurpose } from '../../../src/domain/plan-sheets.ts';
import { ApiError, useLoad, useWrite } from './api.ts';
import { uploadPlanFile } from './plan-upload.ts';
import type { PlanUploadJob } from './plan-upload.ts';
import { LoadState } from './projects.tsx';

type Plan = { id: string; name: string; pageCount: number };
type PlanSummary = Plan & { organization: SheetOrder };
type SheetReviewFields = Pick<SheetOrderInput, 'purpose' | 'sheetNumber' | 'title' | 'floorRange'>;
type Sheet = {
  id: string; page: number; sheetNumber: string | null; title: string | null; purpose: SheetPurpose;
  excludedFromDrafting: boolean; floorRange: string | null; readFromPlan: ReadFromPlan; reviewVersion: number; reviewedAt: string | null; floorId: string | null;
  linkedFloors: { id: string; name: string }[];
};
type CadDimension = { id: string; label: string; lengthMm: number; start?: { x: number; y: number }; end?: { x: number; y: number } };
type CadSheet = { modelFrame?:{left:number;bottom:number;right:number;top:number;mmPerUnit:number}; layout: string; scale: number; dimensions: CadDimension[] };
export type PlanIndex = Plan & { sheets: Sheet[]; cadSheets?: CadSheet[] | null; canRegenerate?: boolean; plotVersionId?: string | null };
type QueuedFile = PlanUploadJob & { key: string; percent: number; result?: 'done' | 'retry' | 'invalid'; message: string };
const purposes = Object.fromEntries(sheetPurposes);
import {floorSetup} from './projects.tsx';
import {Icon} from './shell.tsx';
import {setupLink} from './progress.ts';
type RailProps={floors:ProjectDetails['floors'];drawer:boolean;refreshProject:()=>void;close:()=>void};
type PreviewFloor=ProjectDetails['floors'][number];

function UploadPlanSet({ path, project, onUploaded }: {
  path: string; project: { name: string; code: string }; onUploaded: (id: string, complete:boolean) => void;
}) {
  const [jobs, setJobs] = useState<QueuedFile[]>([]);
  const [working, setWorking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const lock = useRef(false);

  async function processJobs(items: QueuedFile[]) {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    const update = (key: string, patch: Partial<QueuedFile>) => setJobs((queue) =>
      queue.map((job) => job.key === key ? { ...job, ...patch } : job));
    let last: string | undefined;
    let complete=true;
    const completed=new Map<string,string>();
    try {
      for (const job of items) {
        update(job.key, { result: undefined });
        try {
          const result = await uploadPlanFile(path, job, (message, percent) => update(job.key, { message, percent }),completed);
          last = result.id;
          update(job.key, { result: 'done', message: 'duplicate' in result?'Identical file already indexed':'Indexed', percent: 100 });
        } catch (error) {
          complete=false;
          const invalid = error instanceof ApiError && error.status === 422;
          update(job.key, {
            requestId: job.requestId, resumeKey: job.resumeKey, result: invalid ? 'invalid' : 'retry',
            message: error instanceof Error ? error.message : 'Upload failed. Try again.',
          });
        }
      }
    } finally {
      lock.current = false;
      setWorking(false);
    }
    if (last) onUploaded(last,complete);
  }

  function select(files: File[]) {
    if (lock.current || !files.length) return;
    const items = files.map((file) => ({ file, key: crypto.randomUUID(), percent: 0, message: 'Waiting…' }));
    setJobs((queue) => [...queue.filter((job) => job.result === 'retry'), ...items]);
    void processJobs(items);
  }

  return <section className="panel plan-upload">
    <h2>Add architectural plans</h2><p>Start with the original DWG. We read the sheet type, title and floor information for you to confirm. PDFs are supporting references.</p>
    <p id="plan-upload-destination">Uploading to <strong>{project.name}</strong> ({project.code})</p>
    <div className={`plan-drop${dragging ? ' dragging' : ''}`}
      onDragOver={(event) => { event.preventDefault(); if (!working) setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => { event.preventDefault(); setDragging(false); select(Array.from(event.dataTransfer.files)); }}>
      <label>Choose DWGs<input type="file" accept=".dwg" multiple disabled={working} aria-describedby="plan-upload-destination"
        onChange={(event) => { select(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
      <label>Choose PDFs<input type="file" accept="application/pdf,.pdf" multiple disabled={working} aria-describedby="plan-upload-destination"
        onChange={(event) => { select(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
      <p>Drop DWGs or PDFs here. The file can have any name. Model space needs drawing units but no paper size or border. Up to 100 MB per file. Bind any DWG external references before uploading.</p>
    </div>
    {!!jobs.length && <ul className="upload-list" aria-label="Plan uploads">
      {jobs.map((job) => <li key={job.key}>
        <div><strong>{job.file.name}</strong><p role={job.result === 'retry' || job.result === 'invalid' ? 'alert' : 'status'}>{job.message}</p></div>
        {!job.result && <progress max={100} value={job.percent} aria-label={`Upload progress for ${job.file.name}`} />}
        {job.result === 'retry' && <button className="secondary" disabled={working} onClick={() => void processJobs([job])}>Try again</button>}
      </li>)}
    </ul>}
  </section>;
}

export function PlanSets({ id, project,upload,...rail }: RailProps & { upload:React.RefObject<HTMLDialogElement|null>;id: string; project:{name:string;code:string} }) {
  const projectPath = `/projects/${encodeURIComponent(id)}`;

  const path = `${projectPath}/plan-sets`;
  const index = useLoad<{ planSets: PlanSummary[] }>(path);
  const [organizations, setOrganizations] = useState<Record<string, SheetOrder>>({});
  const params = new URLSearchParams(window.location.search);
  useEffect(()=>{
    if(params.get('upload')==='1'&&upload.current&&!upload.current.open){
      upload.current.showModal();
      const url=new URL(location.href);url.searchParams.delete('upload');
      history.replaceState(null,'',url);
    }
  },[upload]);
  const linked=rail.floors.find(f=>f.source?.setId)?.source;
  const [setId, setSetId] = useState(params.get('set')??linked?.setId);
  const [page, setPage] = useState(Number(params.get('page')) || (!params.has('set')&&linked?.page)||1);
  const activeId = index.data?.planSets.find(s=>s.id===setId)?.id ?? index.data?.planSets[0]?.id;

  function select(set: string, number: number) {
    setSetId(set);
    setPage(number);
    const url = new URL(projectPath+'/plans',window.location.origin);
    url.searchParams.set('set', set);
    url.searchParams.set('page', String(number));
    window.history.replaceState(null, '', url);
  }

  return <>
    <dialog className="planDialog" aria-label="Upload plans" ref={upload}>
      <button className="dismiss" aria-label="Close upload" onClick={()=>upload.current?.close()}>×</button>
      <UploadPlanSet path={path} project={project} onUploaded={(nextId,complete)=>{
        select(nextId,1);index.reload();rail.refreshProject();if(complete)upload.current?.close();
      }}/>
    </dialog>
    {!index.data?<LoadState {...index}/>:activeId?
      <SheetIndex {...rail} key={activeId} path={path+'/'+activeId} projectPath={projectPath}
        selected={page} select={number=>select(activeId,number)} multiple={index.data.planSets.length>1}
        onOrganizationChanged={organization=>setOrganizations(current=>({...current,[activeId]:organization}))}
        picker={
      <label className="plan-picker">Plan set
        <select aria-label="Plan set" value={activeId ?? ''} onChange={(event) => select(event.target.value, 1)}>
          {groupedPlanSets(index.data!.planSets.map((plan) => ({ ...plan, organization: organizations[plan.id] ?? plan.organization })))
            .map(({ group, label, items }) => <optgroup key={group} label={label}>
              {items.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.pageCount} pages</option>)}
            </optgroup>)}
        </select>
      </label>
        }/>:<section className="empty-plans"><h1>Add the plans</h1><p>Upload the architect’s PDFs or DWGs, including model space. The app reads each sheet’s number, title and scale for you to check.</p>
      <button className="primary" onClick={()=>upload.current?.showModal()}><Icon k="upload"/>Choose files</button></section>}
  </>;
}

const imageUrl = (path: string, page: number, width: number, plot?: string | null) => `/api${path}/pages/${page}/image?width=${width}&plot=${plot ?? 'original'}`;

function SheetIndex({ path, projectPath, selected, select, onOrganizationChanged, picker, multiple, floors, drawer, close, refreshProject }: RailProps & {
  picker:React.ReactNode; multiple:boolean;
  path: string; projectPath: string; selected: number; select: (page: number) => void;
  onOrganizationChanged: (organization: SheetOrder) => void;
}) {
  const index = useLoad<PlanIndex>(`${path}/sheets`);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const review=useRef<HTMLDialogElement>(null);
  const alignment=useRef<HTMLDialogElement>(null);
  const [focus,choose]=useState('');
  const [large,expand]=useState(false);
  useEffect(()=>{function esc(e:KeyboardEvent){if(e.key==='Escape'&&!document.querySelector('dialog[open]')){expand(false);close()}}
    window.addEventListener('keydown',esc);return ()=>window.removeEventListener('keydown',esc)},[close]);
  const writeScope = useWrite();
  const regenerate = useWrite();
  if (!index.data) return <LoadState {...index} />;
  const { sheets } = index.data;
  const active = sheets.find(({ page }) => page === selected) ?? sheets[0];

  const included = (sheet: Sheet) => pending[sheet.page] ?? !sheet.excludedFromDrafting;
  const editable = sheets.filter((sheet) => !sheet.floorId);
  const selectedEditable = editable.filter(included).length;
  const selectedCount = sheets.filter(included).length;
  const changes = editable.flatMap((sheet) => {
    const excluded = !included(sheet);
    return excluded === sheet.excludedFromDrafting ? [] : [{ page: sheet.page, reviewVersion: sheet.reviewVersion, excluded }];
  });

  function saveDraftingSheets() {
    if (!changes.length) return;
    void writeScope.run(path + '/drafting-scope', { changes }, () => {
      setPending({});
      setNotice('Drafting sheets saved.');
      index.reload();
    });
  }

  if(!active)return <p>No sheets were found.</p>;
  const cad=index.data.cadSheets?.[active.page-1];
  const plot=index.data.plotVersionId;
  const linked=floors.filter(f=>f.linkedSheet===active.id&&f.source?.setId);
  const current=linked.find(f=>f.id===focus);
  const src=imageUrl(path,active.page,2000,plot);
  const status=linked.some(f=>floorSetup(f)!=='Ready')?'Needs review':'Ready';
  const thumbs=linked.length>0&&<div className="views"><div className="choices">
    {linked.map(f=><button key={f.id} className={focus===f.id?'active':''} onClick={()=>{choose(f.id);close()}}>
      <span aria-hidden="true">{!f.anchor&&f.number?<RevisionPreview base={projectPath} floor={f} src={src} fail={()=>{}}/>:<FocusView floor={f} src={src} fail={()=>{}}/>}</span>{f.name}
    </button>)}
  </div></div>;
  return <div className="split plans">
    {drawer&&<button className="veil narrow-only" aria-label="Close sheet drawer" onClick={close}/>}
    <section className={'split-side rail'+(drawer?' opened':'')} aria-label="Sheets">
      <div className="split-head">
        <div className="row spread"><h1>{sheets.length===1?'1 sheet':sheets.length+' sheets'}</h1>
          <button className="plain narrow-only" aria-label="Close sheets" onClick={close}>×</button></div>
        <p>{sheets.length>1?'Pick a sheet to check its details. Tick the ones to draft from.':'Check its details, then set up the floors on it.'}</p>
        {(multiple||sheets.length>1)&&picker}</div>
      <nav aria-label="Sheet index">
        {sheets.length>1?<>
        <div className="sheet-scope-controls">
          <label className="inline"><input type="checkbox" checked={editable.length > 0 && selectedEditable === editable.length}
            ref={(input) => { if (input) input.indeterminate = selectedEditable > 0 && selectedEditable < editable.length; }}
            disabled={!editable.length || writeScope.busy} onChange={(event) => {
              const checked = event.target.checked;
              setPending(Object.fromEntries(editable.map(({ page }) => [page, checked])));
            }} />Select all editable sheets</label>
          <p className="subtle">{selectedCount} of {sheets.length} for drafting</p>
          <button type="button" className="secondary" onClick={saveDraftingSheets} disabled={!changes.length || writeScope.busy}>
            {writeScope.busy ? 'Saving…' : 'Save drafting selection'}
          </button>
        </div>
        {sheets.length ? <div className="sheet-list">
          {groupedSheets(sheets).map(({ group, label, items }) => <section key={group} className="sheet-group" aria-label={label}>
            <h3>{label}</h3><ol>
              {items.map((sheet) => <li key={sheet.id} className="sheet-select-row">
            <input type="checkbox" aria-label={`Use page ${sheet.page}${sheet.sheetNumber ? ` (${sheet.sheetNumber})` : ''} for drafting`}
              title={sheet.floorId ? 'This sheet is linked to a floor.' : 'Use for drafting'}
              checked={included(sheet)} disabled={Boolean(sheet.floorId) || writeScope.busy} onChange={(event) => {
                const checked = event.target.checked;
                setPending((current) => ({ ...current, [sheet.page]: checked }));
              }} />
            <button className="sheet-row" aria-current={active?.page === sheet.page ? 'page' : undefined}
              onClick={() => { choose(''); select(sheet.page); setNotice(''); close(); }}>
              <img src={imageUrl(path, sheet.page, 200, index.data?.plotVersionId)} loading="lazy" alt="" />
              <span><strong>{sheet.sheetNumber || `Page ${sheet.page}`}</strong><small>{sheet.title || 'Title not found'}</small>
                <small>{purposes[sheet.purpose]}</small></span>
            </button>
              </li>)}
            </ol>
          </section>)}
        </div> : <p>No sheets were found.</p>}

        </>:<>
          <div className="sheet"><img src={imageUrl(path,active.page,200,plot)} alt=""/>
            <div><b>{active.sheetNumber||'Page '+active.page}</b><small>{active.title||'Title not found'}</small></div></div>
          <label className="incl"><input type="checkbox" checked={included(active)} disabled={!!active.floorId||writeScope.busy}
            title={active.floorId?'Unlink its floors before excluding this page.':undefined}
            onChange={e=>setPending({[active.page]:e.target.checked})}/>Include for drafting</label>
          {!!changes.length&&<button disabled={writeScope.busy} onClick={saveDraftingSheets}>Save drafting selection</button>}
        </>}
      </nav>
      {writeScope.error&&<p role="alert" className="error">{writeScope.error}</p>}
    </section>
    <section className="split-main" aria-label={'Sheet '+(active.sheetNumber||'page '+active.page)}>
      <h2 className="sr-only">Page {active.page}</h2>
      <div className="sheet-title"><div><h2><span className="mono">{active.sheetNumber||'Page '+active.page}</span>{active.title||'Title not found'}</h2>
        <p>{!included(active)?'Left out of drafting. Include this sheet to use it.':!active.reviewedAt?'Check the sheet here, or confirm every floor at once in Check floors.':active.linkedFloors.length?'Checked and linked.':active.purpose==='floor_plan'?'Select Edit to link a drafting floor.':'Choose a floor plan from Sheets.'}</p></div>
        <div className="actions">{(cad||index.data.name.toLowerCase().endsWith(".dwg"))&&active.purpose==="floor_plan"&&included(active)&&active.reviewedAt&&linked.length>0&&!changes.length&&<a className="button-link" href={projectPath}>Check floors</a>}{linked.length===1?<a className="button-link" href={setupLink(projectPath.split('/')[2]!,linked[0]!)}>Set up {linked[0]!.name}<Icon k="right"/></a>:
          <a className="button-link" href={projectPath}>{linked.length?linked.length+' floors use this sheet':'View floors'}<Icon k="right"/></a>}</div></div>
      {!!notice && <p role="status" className="notice">{notice}</p>}
      <div className={'viewer'+(large?' full':'')}>
      <Viewer key={active.id+focus} base={projectPath} src={src} current={current} linked={linked} choose={choose}
        large={large} expand={expand} sheet={active} scale={cad?.scale} pending={!!changes.length}/>
      </div>
      {thumbs}
      <div className="sheet-facts">
        <div className="row spread"><h3>Read from the sheet</h3><div className="actions"><button className="text" aria-label="Inspect alignment" onClick={()=>alignment.current?.showModal()}>Inspect alignment</button>
          <button className={active.reviewedAt?'':'primary'} onClick={()=>review.current?.showModal()}>{active.reviewedAt?'Edit':'Check sheet'}</button></div></div>
        <dl><div><dt>Purpose</dt><dd>{purposes[active.purpose]}</dd></div>
          <div><dt>Floor range</dt><dd>{active.floorRange||'Not set'}</dd></div>
          <div><dt>Source</dt><dd>{cad?'DWG, '+cad.layout:index.data.name.toLowerCase().endsWith('.dwg')?'DWG':'PDF'}</dd></div>
          <div><dt>Plot scale</dt><dd>{cad?'1:'+cad.scale:'Set in floor setup'}</dd></div>
          <div><dt>Linked floors</dt><dd>{active.linkedFloors.length?active.linkedFloors.map(f=>f.name).join(', '):'None'}{linked.length>0&&status!=='Ready'&&<span className="chip warning">{status}</span>}</dd></div></dl>
      </div>
    </section>
    <dialog ref={alignment} className="planDialog" aria-label="Inspect alignment">
      <button className="dismiss" aria-label="Close alignment" onClick={()=>alignment.current?.close()}>×</button>
      <h2>Inspect alignment</h2>
      <p>Sign-off requires at least three independent checkpoints per plan. Any deviation over 2 mm blocks approval.</p>
      {linked.map(f=><p key={f.id}>{f.name} · {floorSetup(f)}</p>)}
      {cad && <div className="cad-plan-details">
        {cad.modelFrame?<p>Model space · Generated preview 1:{cad.scale}. Native coordinates preserved. Confirm the floor, sheet number and scale before drafting.</p>:
        <p>DWG layout {cad.layout} · Main viewport 1:{cad.scale}</p>}
        {cad.dimensions.length > 0 && <details>
          <summary>Native CAD dimensions ({cad.dimensions.length})</summary>
          <table aria-label="Native CAD dimensions">
            <thead><tr><th>Drawing label</th><th>CAD measurement (mm)</th></tr></thead>
            <tbody>{cad.dimensions.map(({ id, label, lengthMm }) => <tr key={id}>
              <td>{label || 'Unlabeled'} <small>({id})</small></td><td>{lengthMm.toFixed(2)}</td>
            </tr>)}</tbody>
          </table>
        </details>}
      </div>}

    {index.data.canRegenerate && <div className="actions">
      <button type="button" className="secondary" disabled={regenerate.busy || Boolean(index.data.plotVersionId)}
        onClick={() => void regenerate.run<{ created: boolean }>(path + '/regenerate-plot', {}, (result) => {
          setNotice(result.created ? 'CAD plot regenerated. Existing revisions are unchanged; save a new drafting revision to use the corrected plot.' : 'CAD plot is already up to date.');
          index.reload();
        })}>{regenerate.busy ? 'Regenerating CAD plot…' : index.data.plotVersionId ? 'CAD plot regenerated' : 'Regenerate CAD plot'}</button>
      {regenerate.error && <p role="alert" className="error">{regenerate.error}</p>}
    </div>}

      <a href={projectPath}>View floors →</a>
    </dialog>
    <dialog ref={review} className="planDialog" aria-label="Review sheet">
      <button className="dismiss" aria-label="Close classification" onClick={()=>review.current?.close()}>×</button>
      {active && <SheetReview key={active.id+":"+active.reviewVersion} path={path} sheet={active} scopeBusy={writeScope.busy} includeForDrafting={included(active)}
         plotVersionId={index.data.plotVersionId}
        onSaved={(floorCreated, updated) => {
          onOrganizationChanged(planSetOrder(sheets.map((sheet) => sheet.id === active.id ? { ...sheet, ...updated } : sheet)));
          if (floorCreated) setPending((current) => ({ ...current, [active.page]: true }));
          setNotice(floorCreated ? 'Sheet review saved and linked to a drafting floor.' : 'Sheet review saved.');
          review.current?.close();index.reload();refreshProject();
        }} />}

    </dialog>
  </div>;
}

function SheetReview({ path, sheet, scopeBusy, includeForDrafting, plotVersionId, onSaved }: {
  path: string; sheet: Sheet; scopeBusy: boolean; includeForDrafting: boolean;
  plotVersionId?: string | null; onSaved: (floorCreated: boolean, updated: SheetReviewFields) => void;
}) {
  const cover = isCoverTitle(sheet.title);
  const [purpose, setPurpose] = useState<SheetPurpose>(cover ? 'cover' : sheet.purpose);
  const [range,setRange]=useState(cover ? '' : sheet.floorRange??'');
  const [caption,setCaption]=useState(sheet.title??'');
  const foundFloors=detectedFloors(range.trim()||caption);
  const canDetect = foundFloors.length > 0 && !sheet.linkedFloors.length;

  const [evidence, setEvidence] = useState<SheetEvidence>();
  const [previewError, setPreviewError] = useState(false);
  const [retry, setRetry] = useState(0);
  const write = useWrite();
  const mayCreateFloor = !isCoverTitle(caption) && purpose === "floor_plan" && includeForDrafting && !sheet.excludedFromDrafting;
  // A new floor plan starts on creating its floor. Saving without one is a choice.
  const [chosen,setAction]=useState<string>();
  const action = chosen === 'detected' && !canDetect ? undefined : chosen;
  const preset = !mayCreateFloor || sheet.linkedFloors.length || sheet.floorId ? 'none' : canDetect ? 'detected' : range.trim() ? 'manual' : 'none';
  const plan = action ?? preset;
  const createFloor = plan === 'manual', link = plan === 'detected';

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const auto=link&&!createFloor&&purpose==="floor_plan"&&mayCreateFloor&&foundFloors.length>0;
    const shouldCreate = createFloor && purpose === 'floor_plan' && mayCreateFloor;
    const updated = { purpose, sheetNumber: String(form.get('sheetNumber') ?? '').trim() || null,
      title: String(form.get('title') ?? '').trim() || null, floorRange: String(form.get('floorRange') ?? '').trim() || null };
    void write.run<{ floorId: string | null }>(`${path}/sheets/${sheet.page}`, {
      reviewVersion: sheet.reviewVersion, ...updated, ...(auto?{linkDetected:true}:{}), createFloor: shouldCreate, floorName: form.get('floorName') ?? undefined,
      ...(shouldCreate && sheet.floorId ? { createAdditionalFloor: true } : {}),
    }, (result) => { setAction(undefined); onSaved((auto||shouldCreate) && Boolean(result.floorId), updated); });
  }

  function source(field: keyof ReadFromPlan) {
    if (field === 'floorRange' && purpose === 'cover') return <small>Not applicable</small>;
    if (field === 'floorRange' && range.trim() && range !== sheet.floorRange) return <small>Entered manually</small>;
    if (field === 'purpose' && purpose !== sheet.purpose) return <small>Review selection</small>;
    const found = sheet.readFromPlan[field];
    if (!found && field === 'floorRange' && foundFloors.length) return <small>{range.trim() ? 'From floor entry' : 'From title'}</small>;
    return found ? <button type="button" className="evidence-button" onClick={() => setEvidence(found)}>Read from plan</button> :
      <small className="subtle">Not found</small>;
  }
  const [left, top, width, height] = evidence?.box ?? [];

  return <>
    <h2>Review sheet</h2>
    {evidence&&<div>
      {previewError && <p role="alert">The page preview could not load. <button className="secondary" onClick={() => { setPreviewError(false); setRetry(retry + 1); }}>Retry preview</button></p>}
      <div className="sheet-preview">
        <div className="sheet-image" >
          <img src={`${imageUrl(path, sheet.page, 1400, plotVersionId)}&retry=${retry}`} alt={`Drawing on page ${sheet.page}`}
            onError={() => setPreviewError(true)} onLoad={() => setPreviewError(false)} />
          {evidence && !previewError && <span className="sheet-evidence-box" style={{
            left: `${(left ?? 0) * 100}%`, top: `${(top ?? 0) * 100}%`,
            width: `${(width ?? 0) * 100}%`, height: `${(height ?? 0) * 100}%`,
          }} />}
        </div>
      </div>
      {evidence && <p className="evidence-text" role="status">Page {evidence.page} · {evidence.text}</p>}
    </div>}
      <form className="form-stack" onSubmit={save}>
        <div className="sheet-fields">
          <div><label>Sheet number<input name="sheetNumber" defaultValue={sheet.sheetNumber ?? ''} maxLength={40} /></label>{source('sheetNumber')}</div>
          <div><label>Title<input name="title" value={caption} onChange={e=>{setCaption(e.target.value);
              if (isCoverTitle(e.target.value)) { setPurpose('cover'); setRange(''); }
              setAction(undefined)}} maxLength={160} /></label>{source('title')}</div>
          <div><label>Purpose<select value={purpose} onChange={(event) => {
            const next = event.target.value as SheetPurpose;
            setPurpose(next);setAction(undefined);
            if (next === 'cover') setRange('');
          }}>{sheetPurposes.map(([key, label]) => <option key={key} value={key} disabled={key==='floor_plan' && isCoverTitle(caption)}>{label}</option>)}</select></label>{source('purpose')}</div>
          <div><label>Floor or level range<input name="floorRange" disabled={purpose==="cover"} value={range} onChange={e=>{setRange(e.target.value);setAction(undefined)}} maxLength={80} /></label>{source('floorRange')}</div>
        </div>
        {sheet.linkedFloors.length>0&&<p>Linked drafting floors ({sheet.linkedFloors.length})</p>}
        {isCoverTitle(caption) && <small>Cover sheet · Check the sheet number against the title block. No floors will be created.</small>}
        {mayCreateFloor && <>
          <label>Drafting floors
            <select value={plan} onChange={e=>setAction(e.target.value)}>
              <option value="none">Save sheet only</option>
              {canDetect && <option value="detected">Create and link {foundFloors.join(', ')}</option>}
              <option value="manual">{sheet.floorId ? 'Add another named floor' : 'Create a named floor'}</option>
            </select>
          </label>
          {createFloor && <label>Floor name<input name="floorName" required maxLength={120} defaultValue={sheet.floorId ? '' : range} /></label>}
        </>}
        {write.error && <p className="error" role="alert">{write.error}</p>}
        <button disabled={write.busy || scopeBusy || (isCoverTitle(caption) && purpose==='floor_plan')}>{write.busy ? 'Saving…' : 'Save sheet'}</button>
      </form>
  </>;
}

export function Viewer({base,src,current,linked,choose,large,expand,sheet,scale,pending,sourceLabel}:{
  base:string;src:string;current:PreviewFloor|undefined;linked:PreviewFloor[];choose:(id:string)=>void;
  large:boolean;expand:(v:boolean)=>void;sheet:Pick<Sheet,'page'|'sheetNumber'|'excludedFromDrafting'>;scale:number|undefined;pending:boolean;sourceLabel?:string|undefined;
}){
  const [angle,rotate]=useState(0);
  const [zoom,setZoom]=useState(1);
  const [pos,move]=useState({x:0,y:0});
  const [failed,fail]=useState(false);
  const [retry,refresh]=useState(0);
  const canvas=useRef<HTMLDivElement>(null);
  const drag=useRef<{x:number;y:number}|null>(null);
  const url=retry?src+(src.includes('?')?'&':'?')+'retry='+retry:src;
  function fit(){setZoom(1);move({x:0,y:0})}
  function change(f:number){setZoom(z=>Math.min(10,Math.max(.5,z*f)))}
  useEffect(()=>{
    const el=canvas.current;
    function wheel(e:WheelEvent){e.preventDefault();change(e.deltaY<0?1.15:1/1.15)}
    el?.addEventListener('wheel',wheel,{passive:false});
    return ()=>el?.removeEventListener('wheel',wheel);
  },[]);
  return <>
    <div className="viewer-toolbar">
      <div className="row"><select aria-label="Plan view" value={current?.id??''} onChange={e=>choose(e.target.value)}>
        <option value="">Full sheet</option>{linked.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
      </select><button aria-label="Rotate view" onClick={()=>{rotate((angle+90)%360);fit()}}>↻</button></div>
      <div className="row"><button aria-label="Zoom out" onClick={()=>change(.8)}>−</button>
        <button onClick={fit}>Fit</button><button aria-label="Zoom in" onClick={()=>change(1.25)}><Icon k="plus"/></button>
        <button aria-label={large?'Restore viewer':'Expand viewer'} onClick={()=>{expand(!large);fit()}}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/></svg>
        </button></div>
    </div>
    <div className="canvas" ref={canvas} onPointerDown={e=>{
        e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX-pos.x,y:e.clientY-pos.y}
      }} onPointerMove={e=>{if(drag.current)move({x:e.clientX-drag.current.x,y:e.clientY-drag.current.y})}}
      onLostPointerCapture={()=>{drag.current=null}}>
      {failed?<button onClick={()=>{refresh(retry+1);fail(false)}}>Retry preview</button>:
        <div className={'plot'+(angle%180?' sideways':'')} style={{transform:'translate('+pos.x+'px,'+pos.y+'px) rotate('+angle+'deg) scale('+zoom+')'}}>
          {current?current.number?<RevisionPreview base={base} floor={current} src={url} fail={()=>fail(true)}/>:
            <FocusView floor={current} src={url} fail={()=>fail(true)}/>:<img src={url} draggable={false} alt={'Source plan page '+sheet.page} onError={()=>fail(true)}/>}
        </div>}
    </div>
    <div className="vfoot"><span><b>{sheet.sheetNumber||'Page '+sheet.page}</b>{scale?' · 1:'+scale:''}</span>
      <span className="hint">Drag to pan</span><span>{sourceLabel??(pending?'Unsaved':sheet.excludedFromDrafting?'Excluded':'Included')}</span><b>{Math.round(zoom*100)}%</b></div>
  </>;
}

type PreviewProps={floor:PreviewFloor;src:string;fail:()=>void};
function RevisionPreview({base,...props}:PreviewProps & {base:string}){
  const {floor}=props;
  const revision=useLoad<Revision>(base+'/floors/'+floor.id+'/revisions/'+floor.number);
  if(!revision.data&&!revision.error)return <span>Loading floor…</span>;
  return <FocusView {...props} revision={revision.data??null}/>;
}

// Camera only. Never write preview coordinates back into the drawing or calibration.
function FocusView({floor,src,fail,revision}:PreviewProps & {revision?:Revision|null}){
  const clip=useId().replace(/:/g,'');
  const {width:w,height:h}=floor.source!;
  const t=revision?.transform;
  const points=t?.status==='confirmed'&&t.sourcePageId===floor.linkedSheet&&revision?.mappingVersion===floor.mappingVersion
    ?revision?.objects.flatMap(o=>o.points.map(p=>worldToSheet(p,t)))??[]:[];
  if(!points.length&&floor.anchor)points.push(floor.anchor);
  const band=floorBand(w,h,points);
  if(!band)return <div><small>No verified location for this floor. Showing the full sheet.</small><img alt="Full sheet" src={src} onError={fail}/></div>;
  const {x,y,width,height}=band;
  return <svg role="img" aria-label={floor.name+' source preview'} viewBox={'0 0 '+width+' '+height}>
    <defs><clipPath id={clip}><rect width={width} height={height}/></clipPath></defs>
    <g clipPath={'url(#'+clip+')'}><image x={-x} y={-y} href={src} width={w} height={h} onError={fail}/></g>
  </svg>;
}
