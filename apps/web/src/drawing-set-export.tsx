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

export function DrawingSetExport({ projectId, floors, open, children }: { projectId: string; floors: Floor[]; open?: string | undefined; children?: import('react').ReactNode }) {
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

  const latest = candidates.length>0&&candidates.length<=maximumExportSheets&&<button className="text" disabled={!!busy} onClick={()=>{
    setSelected(Object.fromEntries(candidates.map(f=>[f.id,f.number!])));setFeedback(undefined);setOpenFloor('');
  }}>Select latest</button>;
  const older=included.filter(f=>selected[f.id]!==f.number).length;
 const unapproved=included.filter(f=>selected[f.id]===f.number&&f.reviewStatus!=='approved').length;
 const kind = included.length + (included.length === 1 ? ' drawing' : ' drawings');
  return <section className="split-side" aria-label="Saved drawings">
    <div className="split-head"><div className="row spread"><h1>Saved drawings</h1>{latest}</div>
      <p>{candidates.length ? 'Open a revision to review it. Select drawings for export.' : 'Save a drawing revision to review it and export it here.'}</p></div>
    {children}
    <fieldset className="saved-drawings" disabled={!!busy}>
      <ul>{[...floors].reverse().map(floor=>{
        const checked=floor.id in selected;
        return <li key={floor.id} aria-current={open===floor.id?'true':undefined}><div>
          <input type="checkbox" checked={checked} aria-label={'Include '+floor.name} disabled={!floor.number||(!checked&&included.length>=maximumExportSheets)}
            onChange={event=>choose(floor.id,event.target.checked?floor.number!:undefined)}/>
          {floor.number?<a href={`/projects/${projectId}/floors/${floor.id}/revisions?revision=${floor.number}`}><b>{floor.name}</b><small>Latest revision {floor.number}</small></a>:<span><b>{floor.name}</b><small>No revision yet</small></span>}
          {floor.number&&<span className={'chip'+({draft:'',submitted:' info',approved:' success',rejected:' danger'})[floor.reviewStatus]}>{floor.reviewStatus==='draft'?'Not sent':reviewLabels[floor.reviewStatus]}</span>}</div>
          {checked&&<button className="text" aria-expanded={openFloor===floor.id} aria-label={'Choose revision for '+floor.name}
            onClick={()=>setOpenFloor(openFloor===floor.id?'':floor.id)}>Exports revision {selected[floor.id]}. Change</button>}
          {checked&&openFloor===floor.id&&<PreviousRevisions projectId={projectId} floor={floor} value={selected[floor.id]!}
            select={(number)=>{choose(floor.id,number);setOpenFloor('');}}/>}
        </li>;
      })}</ul>
      {candidates.length>maximumExportSheets&&<p>Choose up to {maximumExportSheets} drawings.</p>}
      {candidates.length>0&&<div className="export-box"><h2>Export {kind}</h2>
 <div role="status" className="selection-note">
 {included.length} of {candidates.length} selected{unapproved>0&&<> · {unapproved} awaiting approval</>}{older>0&&<> · {older} earlier revisions. Verify their approval separately.</>}
 {!!included.length&&<button type="button" className="text" disabled={!!busy} onClick={()=>{setSelected({});setFeedback(undefined);setOpenFloor('')}}>Clear selection</button>}
 </div>
        <label>Discipline<select value={discipline} onChange={(event) => { setDiscipline(event.target.value); setFeedback(undefined); }}>
          <option value="">All disciplines</option>
          {disciplines.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        {discipline && <p>Only {discipline.toLowerCase()} objects are included. The plan stays visible.</p>}
        <button type="button" className="primary" disabled={!included.length} onClick={() => void download('pdf')}>{busy === 'pdf' ? 'Preparing PDF…' : 'PDF for printing'}</button>
        <div className="export-pair"><button type="button" disabled={!included.length} onClick={()=>void download('html')}>{busy==='html'?'Preparing HTML…':'Interactive HTML'}</button>
          <button type="button" disabled={!included.length} onClick={() => void download('csv')}>{busy === 'csv' ? 'Preparing CSV…' : 'Takeoff CSV'}</button></div>
        <p>Drawings that are not approved are marked NOT APPROVED.</p>
        {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'error' : 'success-message'}>{feedback.message}</p>}
      </div>}
    </fieldset>
  </section>;
}
