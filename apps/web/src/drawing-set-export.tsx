import {downloadProof,fromPdf} from './interactive-proof.tsx';
import { useState } from 'react';
import { disciplines } from '../../../src/domain/drawing.ts';
import { maximumExportSheets } from '../../../src/domain/revision-output.ts';
import type { RevisionSummary } from '../../../src/domain/revision-output.ts';
import { reviewLabels } from '../../../src/domain/review.ts';
import { useLoad } from './api.ts';

type Floor = import('./projects.tsx').ProjectDetails['floors'][number];
type Selection = Record<string, number>;
type ExportFormat = 'pdf' | 'csv' | 'html';

function PreviousRevisions({ projectId, floor, value, select }: {
  projectId: string; floor: Floor; value: number; select: (number: number) => void;
}) {
  const [page, setPage] = useState(1);
  const history = useLoad<{ revisions: RevisionSummary[]; hasNext: boolean }>(
    `/projects/${projectId}/floors/${floor.id}/revisions?page=${page}`,
  );
  if (!history.data) return history.error
    ? <p role="alert">{history.error.message} <button className="secondary" onClick={history.reload}>Retry</button></p>
    : <p role="status">Loading revisions…</p>;
  const { revisions, hasNext } = history.data;
  return <div className="actions">
    <label>Saved revision for {floor.name}<select value={value} onChange={(event) => select(Number(event.target.value))}>
      {!revisions.some(({ number }) => number === value) && <option value={value}>Revision {value}</option>}
      {revisions.map(({ number, reviewStatus, calibrated }) => <option key={number} value={number} disabled={!calibrated}>
        Revision {number} · {reviewLabels[reviewStatus]}{calibrated ? '' : ' · Unconfirmed scale'}
      </option>)}
    </select></label>
    {(page > 1 || hasNext) && <>
      <button className="secondary" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer revisions</button>
      <button className="secondary" type="button" disabled={!hasNext} onClick={() => setPage(page + 1)}>Older revisions</button>
    </>}
  </div>;
}

export function DrawingSetExport({ projectId, floors }: { projectId: string; floors: Floor[] }) {
  const [selected, setSelected] = useState<Selection>(()=>floors.filter(f=>f.number!==null).length<=maximumExportSheets?
    Object.fromEntries(floors.filter(f=>f.number!==null).map(f=>[f.id,f.number!])):{});
  const [openFloor, setOpenFloor] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [busy, setBusy] = useState<ExportFormat>();
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const candidates = floors.filter(({ number }) => number !== null);
  const included = candidates.filter(({ id }) => id in selected);

  function choose(floorId: string, number?: number) {
    setFeedback(undefined);
    setSelected((before) => {
      const next = { ...before };
      if (number !== undefined) next[floorId] = number;
      else delete next[floorId];
      return next;
    });
  }

  async function download(format: ExportFormat) {
    setBusy(format);
    setFeedback(undefined);
    const params = new URLSearchParams();
    for (const { id } of included) params.append('sheet', `${id}:${selected[id]}`);
    if (discipline) params.set('discipline', discipline);
    try {
      const response = await fetch(`/api/projects/${projectId}/drawing-set/${format==="html"?"pdf":format}?${params}`);
      if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(problem.message || 'Could not export the selected sheets.');
      }
      if(format==='html'){
        downloadProof(await fromPdf(response));
        setFeedback({message:'Interactive HTML ready.',error:false});
        return;
      }
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = /filename="([A-Za-z0-9._-]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? `drawing-set.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      setFeedback({ message: format === 'pdf' ? 'Drawing set downloaded.' : 'Takeoff CSV downloaded.', error: false });
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : 'Could not export the selected sheets.', error: true });
    } finally {
      setBusy(undefined);
    }
  }

  return <section className="panel data-panel" aria-labelledby="drawing-set-heading">
    <div className="sectionLine"><h2 id="drawing-set-heading">Export drawing set</h2>
      {candidates.length>0&&candidates.length<=maximumExportSheets&&<button className="secondary" disabled={!!busy} onClick={()=>{
        setSelected(Object.fromEntries(candidates.map(f=>[f.id,f.number!])));
        setFeedback(undefined);setOpenFloor('');
      }}>Select latest</button>}</div>
    {!candidates.length?<p>Save a drawing revision to export a drawing set.</p>:<>
      <fieldset className="exportOptions" disabled={!!busy}>
        <div className="exportArea"><div><h3>Saved sheets</h3>
        {floors.map(floor=>{
          const checked=floor.id in selected;
          return <div key={floor.id}>
            <div className="tick">
              <label className="inline"><input type="checkbox" checked={checked}
                disabled={!floor.number||(!checked&&included.length>=maximumExportSheets)}
                onChange={event=>choose(floor.id,event.target.checked?floor.number!:undefined)}/>{floor.name}</label>
              {checked?<button className="chip secondary" aria-expanded={openFloor===floor.id} aria-label={'Choose revision for '+floor.name}
                onClick={()=>setOpenFloor(openFloor===floor.id?'':floor.id)}>
                R{selected[floor.id]}{selected[floor.id]===floor.number?' · '+reviewLabels[floor.reviewStatus]:''} ⌄</button>:
                <span className="chip">{floor.number?'R'+floor.number:'No revision'}</span>}
            </div>
            {checked && openFloor === floor.id && <PreviousRevisions projectId={projectId} floor={floor} value={selected[floor.id]!}
              select={(number) => { choose(floor.id, number); setOpenFloor(''); }} />}
          </div>;
        })}
        {candidates.length>maximumExportSheets&&<p>Select up to {maximumExportSheets} sheets.</p>}
        </div><div><label>Discipline<select value={discipline} onChange={(event) => { setDiscipline(event.target.value); setFeedback(undefined); }}>
          <option value="">All disciplines</option>
          {disciplines.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        {discipline && <p>Only {discipline} drawing objects are included. The plan underlay stays visible on each selected sheet.</p>}
        <p className="sub">{included.length} sheets selected · {discipline||'All disciplines'}</p></div></div>
        <p className="info">Exports retain the selected revisions, scale and review status. The 2 mm checks remain in effect.</p>
        <div className="actions">
          <button type="button" className="primary" disabled={!included.length} onClick={()=>void download('html')}>{busy==='html'?'Preparing HTML…':'Interactive HTML'}</button>
          <button type="button" className="secondary" disabled={!included.length} onClick={() => void download('pdf')}>{busy === 'pdf' ? 'Preparing PDF…' : 'PDF for printing'}</button>
          <button className="secondary" type="button" disabled={!included.length} onClick={() => void download('csv')}>{busy === 'csv' ? 'Preparing CSV…' : 'Takeoff CSV'}</button>
        </div>
      </fieldset>
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'error' : undefined}>{feedback.message}</p>}
    </>}
  </section>;
}
