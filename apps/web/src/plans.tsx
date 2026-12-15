import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { sheetPurposes } from '../../../src/domain/plan-sheets.ts';
import type { ReadFromPlan, SheetEvidence, SheetPurpose } from '../../../src/domain/plan-sheets.ts';
import { ApiError, useLoad, useWrite } from './api.ts';
import { uploadPlanFile } from './plan-upload.ts';
import type { PlanUploadJob } from './plan-upload.ts';
import { LoadState } from './projects.tsx';

type Plan = { id: string; name: string; pageCount: number };
type Sheet = {
  id: string; page: number; sheetNumber: string | null; title: string | null; purpose: SheetPurpose;
  excludedFromDrafting: boolean; floorRange: string | null; readFromPlan: ReadFromPlan; reviewVersion: number; reviewedAt: string | null; floorId: string | null;
};
type PlanIndex = Plan & { sheets: Sheet[] };
type DraftingChange = { page: number; reviewVersion: number; excluded: boolean };
type QueuedFile = PlanUploadJob & { key: string; percent: number; result?: 'done' | 'retry' | 'invalid'; message: string };
const purposes = Object.fromEntries(sheetPurposes);
const imageWidths = [800, 1400, 2000] as const;

function UploadPlanSet({ path, onUploaded }: { path: string; onUploaded: (id: string) => void }) {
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
    <div className={`plan-drop${dragging ? ' dragging' : ''}`}
      onDragOver={(event) => { event.preventDefault(); if (!working) setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => { event.preventDefault(); setDragging(false); select(Array.from(event.dataTransfer.files)); }}>
      <label>Choose PDFs<input type="file" accept="application/pdf,.pdf" multiple disabled={working}
        onChange={(event) => { select(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
      <p>Drop PDFs here or choose files. Up to 100 MB and 200 pages per PDF.</p>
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

export function PlanSets({ id }: { id: string }) {
  const path = `/projects/${encodeURIComponent(id)}/plan-sets`;
  const index = useLoad<{ planSets: Plan[] }>(path);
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
    <a href={`/projects/${encodeURIComponent(id)}`}>Project overview</a>
    <div className="page-title"><h1>Plan Sets</h1></div>
    <UploadPlanSet path={path} onUploaded={(nextId) => { select(nextId, 1); index.reload(); }} />
    {!index.data ? <LoadState {...index} /> : index.data.planSets.length ? <>
      <label className="plan-picker">Plan set
        <select value={activeId ?? ''} onChange={(event) => select(event.target.value, 1)}>
          {index.data.planSets.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {plan.pageCount} pages</option>)}
        </select>
      </label>
      {activeId && <SheetIndex key={activeId} path={`${path}/${activeId}`} selected={page} select={(number) => select(activeId, number)} />}
    </> : <p>No plan sets have been uploaded.</p>}
  </>;
}

const imageUrl = (path: string, page: number, width: number) => `/api${path}/pages/${page}/image?width=${width}`;

function SheetIndex({ path, selected, select }: { path: string; selected: number; select: (page: number) => void }) {
  const index = useLoad<PlanIndex>(`${path}/sheets`);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<'all' | 'drafting' | 'excluded'>('all');
  const [selection, setSelection] = useState<Set<number> | null>(null);
  const writeScope = useWrite();
  if (!index.data) return <LoadState {...index} />;
  const { sheets } = index.data;
  const visible = sheets.filter((sheet) => filter === 'all' || sheet.excludedFromDrafting === (filter === 'excluded'));
  const active = visible.find(({ page }) => page === selected) ?? visible[0];

  function applyScope(changes: DraftingChange[], nextFilter?: 'drafting') {
    const saved = () => {
      if (nextFilter) setFilter(nextFilter);
      setSelection(null);
      setNotice('Drafting sheets updated.');
      index.reload();
    };
    if (changes.length) void writeScope.run(path + '/drafting-scope', { changes }, saved);
    else saved();
  }

  function useSelected() {
    if (!selection?.size) return;
    applyScope(sheets.flatMap(({ page, reviewVersion, excludedFromDrafting }) => {
      const excluded = !selection.has(page);
      return excluded === excludedFromDrafting ? [] : [{ page, reviewVersion, excluded }];
    }), 'drafting');
  }

  return <>
    {!!notice && <p role="status">{notice}</p>}
    {writeScope.error && <p className="error" role="alert">{writeScope.error}</p>}
    <div className="sheet-workspace">
      <nav className="panel sheet-sidebar" aria-label="Sheet index">
        <h2>Sheets <span className="subtle">{sheets.length}</span></h2>
        {selection ? <div className="actions sheet-scope-controls">
          <button type="button" onClick={useSelected} disabled={!selection.size || writeScope.busy}>Use only selected sheets ({selection.size})</button>
          <button type="button" className="secondary" onClick={() => setSelection(null)} disabled={writeScope.busy}>Cancel</button>
        </div> : <div className="sheet-scope-controls">
          <label>Show sheets<select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
            <option value="all">All sheets</option><option value="drafting">For drafting</option><option value="excluded">Excluded</option>
          </select></label>
          <button type="button" className="secondary" onClick={() => { setFilter('all'); setSelection(new Set()); }}>Choose drafting sheets</button>
        </div>}
        {visible.length ? <ol className="sheet-list">
          {visible.map((sheet) => <li key={sheet.id} className={selection ? 'sheet-select-row' : undefined}>
            {selection && <input type="checkbox" aria-label={`Select page ${sheet.page}${sheet.sheetNumber ? ` (${sheet.sheetNumber})` : ''}`}
              checked={selection.has(sheet.page)} disabled={writeScope.busy} onChange={(event) => {
                const next = new Set(selection);
                if (event.target.checked) next.add(sheet.page);
                else next.delete(sheet.page);
                setSelection(next);
              }} />}
            <button className="sheet-row" aria-current={active?.page === sheet.page ? 'page' : undefined}
              onClick={() => { select(sheet.page); setNotice(''); }}>
              <img src={imageUrl(path, sheet.page, 200)} loading="lazy" alt="" />
              <span><strong>{sheet.sheetNumber || `Page ${sheet.page}`}</strong><small>{sheet.title || 'Title not found'}</small>
                <small>{purposes[sheet.purpose]}</small>{sheet.excludedFromDrafting && <small>Excluded from drafting</small>}</span>
            </button>
          </li>)}
        </ol> : <p>No sheets match this filter.</p>}
      </nav>
      {active && <SheetReview key={active.id} path={path} sheet={active}
        scopeBusy={writeScope.busy} onToggleScope={() => applyScope([{ page: active.page, reviewVersion: active.reviewVersion, excluded: !active.excludedFromDrafting }])}
        onSaved={(floorCreated) => {
          setNotice(floorCreated ? 'Sheet review saved and linked to a drafting floor.' : 'Sheet review saved.');
          index.reload();
        }} />}
    </div>
  </>;
}

function SheetReview({ path, sheet, scopeBusy, onToggleScope, onSaved }: {
  path: string; sheet: Sheet; scopeBusy: boolean; onToggleScope: () => void; onSaved: (floorCreated: boolean) => void;
}) {
  const [purpose, setPurpose] = useState<SheetPurpose>(sheet.purpose);
  const [createFloor, setCreateFloor] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [evidence, setEvidence] = useState<SheetEvidence>();
  const [previewError, setPreviewError] = useState(false);
  const [retry, setRetry] = useState(0);
  const write = useWrite();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const shouldCreate = createFloor && purpose === 'floor_plan' && !sheet.floorId && !sheet.excludedFromDrafting;
    void write.run<{ floorId: string | null }>(`${path}/sheets/${sheet.page}`, {
      reviewVersion: sheet.reviewVersion, purpose, sheetNumber: form.get('sheetNumber'), title: form.get('title'),
      floorRange: form.get('floorRange'), createFloor: shouldCreate, floorName: form.get('floorName') ?? undefined,
    }, (result) => onSaved(shouldCreate && Boolean(result.floorId)));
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
      {previewError && <p role="alert">The page preview could not load. <button className="secondary" onClick={() => { setPreviewError(false); setRetry(retry + 1); }}>Retry preview</button></p>}
      <div className="sheet-preview">
        <div className="sheet-image" style={{ width: `${100 + zoom * 50}%` }}>
          <img src={`${imageUrl(path, sheet.page, imageWidths[zoom] ?? 800)}&retry=${retry}`} alt={`Drawing on page ${sheet.page}`}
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
      <div className="actions">
        <h2>Review sheet</h2>
        <button type="button" className="secondary" disabled={write.busy || scopeBusy || Boolean(sheet.floorId)} onClick={onToggleScope}>
          {sheet.excludedFromDrafting ? 'Include in drafting' : 'Exclude from drafting'}
        </button>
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
        {sheet.floorId ? <p>Unlink this sheet from its floor before excluding it.</p> : sheet.excludedFromDrafting ? null : <>
          <label className="inline"><input type="checkbox" checked={createFloor} disabled={purpose !== 'floor_plan'}
            onChange={(event) => setCreateFloor(event.target.checked)} />Create a drafting floor from this sheet</label>
          {createFloor && <label>Floor name<input name="floorName" required maxLength={120} defaultValue={sheet.floorRange ?? ''} /></label>}
        </>}
        {write.error && <p className="error" role="alert">{write.error}</p>}
        <button disabled={write.busy || scopeBusy}>{write.busy ? 'Saving…' : 'Save sheet'}</button>
      </form>
    </section>
  </div>;
}
