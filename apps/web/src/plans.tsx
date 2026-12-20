import {worldToSheet} from '../../../src/domain/calibration.ts';
import type {Revision} from '../../../src/domain/revisions.ts';
import type {ProjectDetails} from './projects.tsx';
import { useRef, useState } from 'react';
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
type CadDimension = { id: string; label: string; lengthMm: number };
type CadSheet = { layout: string; scale: number; dimensions: CadDimension[] };
type PlanIndex = Plan & { sheets: Sheet[]; cadSheets?: CadSheet[] | null; canRegenerate?: boolean; plotVersionId?: string | null };
type QueuedFile = PlanUploadJob & { key: string; percent: number; result?: 'done' | 'retry' | 'invalid'; message: string };
const purposes = Object.fromEntries(sheetPurposes);
const imageWidths = [800, 1400, 2000] as const;

function UploadPlanSet({ path, project, onUploaded }: {
  path: string; project: { name: string; code: string }; onUploaded: (id: string) => void;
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
    try {
      for (const job of items) {
        update(job.key, { result: undefined });
        try {
          const result = await uploadPlanFile(path, job, (message, percent) => update(job.key, { message, percent }));
          last = result.id;
          update(job.key, { result: 'done', message: 'Indexed', percent: 100 });
        } catch (error) {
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
    if (last) onUploaded(last);
  }

  function select(files: File[]) {
    if (lock.current || !files.length) return;
    const items = files.map((file) => ({ file, key: crypto.randomUUID(), percent: 0, message: 'Waiting…' }));
    setJobs((queue) => [...queue.filter((job) => job.result === 'retry'), ...items]);
    void processJobs(items);
  }

  return <section className="panel plan-upload">
    <h2>Upload plan sets</h2>
    <p id="plan-upload-destination">Uploading to <strong>{project.name}</strong> ({project.code})</p>
    <div className={`plan-drop${dragging ? ' dragging' : ''}`}
      onDragOver={(event) => { event.preventDefault(); if (!working) setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => { event.preventDefault(); setDragging(false); select(Array.from(event.dataTransfer.files)); }}>
      <label>Choose PDFs<input type="file" accept="application/pdf,.pdf" multiple disabled={working} aria-describedby="plan-upload-destination"
        onChange={(event) => { select(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
      <label>Choose DWGs<input type="file" accept=".dwg" multiple disabled={working} aria-describedby="plan-upload-destination"
        onChange={(event) => { select(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
      <p>Drop PDFs or plotted DWGs here. Up to 100 MB per file. Bind any DWG external references before uploading.</p>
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

export function PlanSets({ id, project }: { id: string; project:{name:string;code:string} }) {
  const projectPath = `/projects/${encodeURIComponent(id)}`;

  const path = `${projectPath}/plan-sets`;
  const index = useLoad<{ planSets: PlanSummary[] }>(path);
  const [organizations, setOrganizations] = useState<Record<string, SheetOrder>>({});
  const params = new URLSearchParams(window.location.search);
  const [setId, setSetId] = useState(params.get('set'));
  const [page, setPage] = useState(Number(params.get('page')) || 1);
  const activeId = setId ?? index.data?.planSets[0]?.id;

  function select(set: string, number: number) {
    setSetId(set);
    setPage(number);
    const url = new URL(window.location.href);
    url.searchParams.set('set', set);
    url.searchParams.set('page', String(number));
    window.history.replaceState(null, '', url);
  }

  return <>

    <div className="page-title"><h1>Plan Sets</h1></div>
    <UploadPlanSet path={path} project={project}
      onUploaded={(nextId) => { select(nextId, 1); index.reload(); }} />
    {!index.data ? <LoadState {...index} /> : index.data.planSets.length ? <>
      <label className="plan-picker">Plan set
        <select aria-label="Plan set" value={activeId ?? ''} onChange={(event) => select(event.target.value, 1)}>
          {groupedPlanSets(index.data.planSets.map((plan) => ({ ...plan, organization: organizations[plan.id] ?? plan.organization })))
            .map(({ group, label, items }) => <optgroup key={group} label={label}>
              {items.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.pageCount} pages</option>)}
            </optgroup>)}
        </select>
      </label>
      {activeId && <SheetIndex key={activeId} path={`${path}/${activeId}`} projectPath={projectPath}
        selected={page} select={(number) => select(activeId, number)}
        onOrganizationChanged={(organization) => setOrganizations((current) => ({ ...current, [activeId]: organization }))} />}
    </> : <p>No plan sets have been uploaded.</p>}
  </>;
}

const imageUrl = (path: string, page: number, width: number, plot?: string | null) => `/api${path}/pages/${page}/image?width=${width}&plot=${plot ?? 'original'}`;

function SheetIndex({ path, projectPath, selected, select, onOrganizationChanged }: {
  path: string; projectPath: string; selected: number; select: (page: number) => void;
  onOrganizationChanged: (organization: SheetOrder) => void;
}) {
  const index = useLoad<PlanIndex>(`${path}/sheets`);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<Record<number, boolean>>({});
  const writeScope = useWrite();
  const regenerate = useWrite();
  if (!index.data) return <LoadState {...index} />;
  const { sheets } = index.data;
  const active = sheets.find(({ page }) => page === selected) ?? sheets[0];
  const floorPath = active?.floorId ? `${projectPath}/floors/${encodeURIComponent(active.floorId)}` : undefined;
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

  return <>
    {!!notice && <p role="status">{notice}</p>}
    {index.data.canRegenerate && <div className="actions">
      <button type="button" className="secondary" disabled={regenerate.busy || Boolean(index.data.plotVersionId)}
        onClick={() => void regenerate.run<{ created: boolean }>(path + '/regenerate-plot', {}, (result) => {
          setNotice(result.created ? 'CAD plot regenerated. Existing revisions are unchanged; save a new drafting revision to use the corrected plot.' : 'CAD plot is already up to date.');
          index.reload();
        })}>{regenerate.busy ? 'Regenerating CAD plot…' : index.data.plotVersionId ? 'CAD plot regenerated' : 'Regenerate CAD plot'}</button>
      {regenerate.error && <p role="alert" className="error">{regenerate.error}</p>}
    </div>}
    {writeScope.error && <p className="error" role="alert">{writeScope.error}</p>}
    <div className="sheet-workspace">
      <nav className="panel sheet-sidebar" aria-label="Sheet index">
        <h2>Sheets <span className="subtle">{sheets.length}</span></h2>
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
              onClick={() => { select(sheet.page); setNotice(''); }}>
              <img src={imageUrl(path, sheet.page, 200, index.data?.plotVersionId)} loading="lazy" alt="" />
              <span><strong>{sheet.sheetNumber || `Page ${sheet.page}`}</strong><small>{sheet.title || 'Title not found'}</small>
                <small>{purposes[sheet.purpose]}</small></span>
            </button>
              </li>)}
            </ol>
          </section>)}
        </div> : <p>No sheets were found.</p>}
      </nav>
      {active && <SheetReview key={active.id} path={path} sheet={active} scopeBusy={writeScope.busy} includeForDrafting={included(active)}
        floorPath={floorPath} projectPath={projectPath} cad={index.data.cadSheets?.[active.page - 1]} plotVersionId={index.data.plotVersionId}
        onSaved={(floorCreated, updated) => {
          onOrganizationChanged(planSetOrder(sheets.map((sheet) => sheet.id === active.id ? { ...sheet, ...updated } : sheet)));
          if (floorCreated) setPending((current) => ({ ...current, [active.page]: true }));
          setNotice(floorCreated ? 'Sheet review saved and linked to a drafting floor.' : 'Sheet review saved.');
          index.reload();
        }} />}
    </div>
  </>;
}

function SheetReview({ path, sheet, scopeBusy, includeForDrafting, floorPath, projectPath, cad, plotVersionId, onSaved }: {
  path: string; sheet: Sheet; scopeBusy: boolean; includeForDrafting: boolean;
  floorPath?: string; projectPath: string; cad?: CadSheet; plotVersionId?: string | null; onSaved: (floorCreated: boolean, updated: SheetReviewFields) => void;
}) {
  const [purpose, setPurpose] = useState<SheetPurpose>(sheet.purpose);
  const [createFloor, setCreateFloor] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [evidence, setEvidence] = useState<SheetEvidence>();
  const [previewError, setPreviewError] = useState(false);
  const [retry, setRetry] = useState(0);
  const write = useWrite();
  const mayCreateFloor = includeForDrafting && !sheet.excludedFromDrafting;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const shouldCreate = createFloor && purpose === 'floor_plan' && mayCreateFloor;
    const updated = { purpose, sheetNumber: String(form.get('sheetNumber') ?? '').trim() || null,
      title: String(form.get('title') ?? '').trim() || null, floorRange: String(form.get('floorRange') ?? '').trim() || null };
    void write.run<{ floorId: string | null }>(`${path}/sheets/${sheet.page}`, {
      reviewVersion: sheet.reviewVersion, ...updated, createFloor: shouldCreate, floorName: form.get('floorName') ?? undefined,
      ...(shouldCreate && sheet.floorId ? { createAdditionalFloor: true } : {}),
    }, (result) => { setCreateFloor(false); onSaved(shouldCreate && Boolean(result.floorId), updated); });
  }

  function source(field: keyof ReadFromPlan) {
    const found = sheet.readFromPlan[field];
    return found ? <button type="button" className="evidence-button" onClick={() => setEvidence(found)}>Read from plan</button> :
      <small className="subtle">Not found</small>;
  }
  const [left, top, width, height] = evidence?.box ?? [];

  return <div className="sheet-main">
    <section className="panel">
      <div className="page-title">
        <h2>Page {sheet.page}</h2>
        <div className="actions" aria-label="Preview zoom">
          <button className="secondary" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>−</button>
          <span>{zoom === 0 ? 'Fit' : zoom === 1 ? '150%' : '200%'}</span>
          <button className="secondary" aria-label="Zoom in" disabled={zoom === 2} onClick={() => setZoom(zoom + 1)}>+</button>
        </div>
      </div>
      {cad && <div className="cad-plan-details">
        <p>DWG layout {cad.layout} · Main viewport 1:{cad.scale}</p>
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
      {previewError && <p role="alert">The page preview could not load. <button className="secondary" onClick={() => { setPreviewError(false); setRetry(retry + 1); }}>Retry preview</button></p>}
      <div className="sheet-preview">
        <div className="sheet-image" style={{ width: `${100 + zoom * 50}%` }}>
          <img src={`${imageUrl(path, sheet.page, imageWidths[zoom] ?? 800, plotVersionId)}&retry=${retry}`} alt={`Drawing on page ${sheet.page}`}
            onError={() => setPreviewError(true)} onLoad={() => setPreviewError(false)} />
          {evidence && !previewError && <span className="sheet-evidence-box" style={{
            left: `${(left ?? 0) * 100}%`, top: `${(top ?? 0) * 100}%`,
            width: `${(width ?? 0) * 100}%`, height: `${(height ?? 0) * 100}%`,
          }} />}
        </div>
      </div>
      {evidence && <p className="evidence-text" role="status">Page {evidence.page} · {evidence.text}</p>}
    </section>
    <section className="panel">
      <div className="page-title">
        <h2>Review sheet</h2>
        {floorPath && sheet.linkedFloors.length === 1 && <a className="primary-link" href={floorPath + '/draft'}>Open drawing</a>}
      </div>
      <form className="form-stack" onSubmit={save}>
        <div className="sheet-fields">
          <div><label>Sheet number<input name="sheetNumber" defaultValue={sheet.sheetNumber ?? ''} maxLength={40} /></label>{source('sheetNumber')}</div>
          <div><label>Title<input name="title" defaultValue={sheet.title ?? ''} maxLength={160} /></label>{source('title')}</div>
          <div><label>Purpose<select value={purpose} onChange={(event) => {
            const next = event.target.value as SheetPurpose;
            setPurpose(next);
            if (next !== 'floor_plan') setCreateFloor(false);
          }}>{sheetPurposes.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>{source('purpose')}</div>
          <div><label>Floor or level range<input name="floorRange" defaultValue={sheet.floorRange ?? ''} maxLength={80} /></label>{source('floorRange')}</div>
        </div>
        {floorPath && sheet.linkedFloors.length === 1 && <p>To exclude this page from drafting, unlink it in <a href={floorPath + '/setup'}>Floor setup</a>.</p>}
        {sheet.linkedFloors.length > 1 && <div className="form-stack">
          <strong>Linked drafting floors ({sheet.linkedFloors.length})</strong>
          {sheet.linkedFloors.map((floor) => <div className="actions" key={floor.id}>
            <a href={projectPath + '/floors/' + floor.id + '/draft'}>Open {floor.name}</a>
            <a href={projectPath + '/floors/' + floor.id + '/setup'}>Setup {floor.name}</a>
          </div>)}
          <p>Each floor has its own calibration and drawing revisions. Unlink every floor before excluding this sheet.</p>
        </div>}
        {mayCreateFloor && <>
          <label className="inline"><input type="checkbox" checked={createFloor} disabled={purpose !== 'floor_plan'}
            onChange={(event) => setCreateFloor(event.target.checked)} />{sheet.floorId ? 'Create another drafting floor from this sheet' : 'Create a drafting floor from this sheet'}</label>
          {createFloor && <label>Floor name<input name="floorName" required maxLength={120} defaultValue={sheet.floorId ? '' : sheet.floorRange ?? ''} /></label>}
        </>}
        {write.error && <p className="error" role="alert">{write.error}</p>}
        <button disabled={write.busy || scopeBusy}>{write.busy ? 'Saving…' : 'Save sheet'}</button>
      </form>
    </section>
  </div>;
}

export function SourcePreview({base,floors}:{base:string;floors:ProjectDetails['floors']}){
  const linked=floors.filter(f=>f.source?.fileName);
  const [focus,setFocus]=useState('');
  const floor=linked.find(f=>f.id===focus)??linked[0];
  const source=floor?.source;
  if(!source||!floor)return <a href={base+'/plans'}>Manage plan sets</a>;
  return <section className="panel planPreview">
    <div className="sectionLine">
      <div><h2>{source.sheetNumber||'Page '+source.page}</h2><p className="sub">{source.fileName}</p></div>
      <select aria-label="Plan view" value={focus} onChange={event=>setFocus(event.target.value)}>
        <option value="">Full sheet</option>
        {linked.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
      </select>
    </div>
    <PreviewImage key={source.setId+':'+source.page} base={base} floor={floor} focused={!!focus}/>
    <div className="split"><small>Source preview · {focus?floor?.name:'Full sheet'}</small>
      <div className="tools"><a href={base+'/plans?set='+source.setId+'&page='+source.page}>Manage plan sets</a>
        {focus&&<a href={base+'/floors/'+focus+'/draft'}>Open drawing</a>}
        <button onClick={()=>location.assign('?tab=floors')}>View floors →</button></div>
    </div>
  </section>;
}

type PreviewFloor=ProjectDetails['floors'][number];
function PreviewImage({base,floor,focused}:{base:string;floor:PreviewFloor;focused:boolean}){
  const {setId,page}=floor.source!;
  const path=base+'/plan-sets/'+setId;
  const index=useLoad<PlanIndex>(path+'/sheets');
  const [failed,fail]=useState(false);
  if(!index.data)return <LoadState {...index}/>;
  const src=imageUrl(path,page,2000,index.data.plotVersionId);
  return failed?<p role="alert">Preview unavailable. Open Manage plan sets to review this sheet.</p>:
    <a className="paper" href={src} target="_blank" rel="noreferrer">
      {focused&&floor.number?<RevisionPreview key={floor.id} base={base} floor={floor} src={src} fail={()=>fail(true)}/>:
        focused?<FocusView floor={floor} src={src} fail={()=>fail(true)}/>:
        <img alt={'Source plan page '+page} src={src} onError={()=>fail(true)}/>}
    </a>;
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
  const {width:w,height:h}=floor.source!;
  const t=revision?.transform;
  const points=t?.status==='confirmed'&&t.sourcePageId===floor.linkedSheet&&revision?.mappingVersion===floor.mappingVersion
    ?revision?.objects.flatMap(o=>o.points.map(p=>worldToSheet(p,t)))??[]:[];
  if(!points.length&&floor.anchor)points.push(floor.anchor);
  let left=w,right=0,top=h,bottom=0;
  for(const {x,y} of points){
    if(!(x>=0&&x<=w&&y>=0&&y<=h))continue;
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  if(left>right)return <div><small>No verified location for this floor. Showing the full sheet.</small><img alt="Full sheet" src={src} onError={fail}/></div>;
  const width=Math.min(w,Math.max(w*.7,(right-left)*1.25));
  const height=Math.min(h,Math.max(h*.42,(bottom-top)*1.25));
  const x=Math.max(0,Math.min(w-width,(left+right-width)/2));
  const y=Math.max(0,Math.min(h-height,(top+bottom-height)/2));
  return <svg role="img" aria-label={floor.name+' source preview'} viewBox={'0 0 '+width+' '+height}>
    <defs><clipPath id="planWindow"><rect width={width} height={height}/></clipPath></defs>
    <g clipPath="url(#planWindow)"><image x={-x} y={-y} href={src} width={w} height={h} onError={fail}/></g>
  </svg>;
}
