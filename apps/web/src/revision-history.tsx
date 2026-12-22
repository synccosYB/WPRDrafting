import {HtmlDownload} from './interactive-proof.tsx';
import { useState } from 'react';
import { compareRevisions } from '../../../src/domain/revision-output.ts';
import type { RevisionOutput, RevisionSummary } from '../../../src/domain/revision-output.ts';
import { drawingKinds } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import { reviewLabels } from '../../../src/domain/review.ts';
import type { RevisionReview } from '../../../src/domain/review.ts';
import { useLoad, useWrite } from './api.ts';
import { AcceptancePanel } from './plan-acceptance.tsx';
import { DrawingCanvas } from './drawing-canvas.tsx';
import { RiserSchedule } from './riser-schedule.tsx';
import { LoadState } from './projects.tsx';

type History = { projectName: string; floorName: string; page: number; revisions: RevisionSummary[]; latestNumber: number | null; hasNext: boolean };
const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'short' });
const lengthFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function ignore() {}

export function RevisionHistory({ projectId, floorId }: { projectId: string; floorId: string }) {
  const path = `/projects/${projectId}/floors/${floorId}/revisions`;
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number | undefined>(() => {
    const revision = Number(new URLSearchParams(window.location.search).get('revision'));
    return Number.isSafeInteger(revision) && revision > 0 ? revision : undefined;
  });
  const history = useLoad<History>(`${path}?page=${page}`);
  const details = history.data;
  if (!details) return <LoadState {...history} />;

  return <section className="revision-history">
    <header className="page-title">
      <div><h1>Revisions &amp; output</h1><p className="page-subtitle">{details.projectName} · {details.floorName}</p></div>
      <a href={`/projects/${projectId}/floors/${floorId}/draft`}>Back to drawing</a>
    </header>
    {details.revisions.length>0&&<div className="workflow-note"><strong>Latest saved revision · {details.latestNumber}</strong> · {selected?'Check the selected drawing and review status below.':'Select a revision to inspect checks and output.'} <a href={'/projects/'+projectId}>Project overview →</a></div>}
    <div className="panel revision-panel">
      {details.revisions.length === 0 ? <p className="empty-state">No revisions saved. Go back to the drawing and save your work.</p> : <>
        <table className="responsive-table" role="table">
          <thead role="rowgroup"><tr role="row">
            <th role="columnheader">Revision</th><th role="columnheader">Saved by</th><th role="columnheader">Date</th>
            <th role="columnheader">Objects</th><th role="columnheader">Calibration</th><th role="columnheader">Review</th>
          </tr></thead>
          <tbody role="rowgroup">{details.revisions.map((row) => <tr key={row.number} role="row">
            <td role="cell" className="primary-cell"><button type="button" className="secondary"
              aria-pressed={row.number === selected} onClick={() => setSelected(row.number)}>Revision {row.number}</button></td>
            <td role="cell" data-label="Saved by">{row.savedBy}</td>
            <td role="cell" data-label="Date">{dateFormat.format(new Date(row.createdAt))}</td>
            <td role="cell" data-label="Objects">{row.objectCount}</td>
            <td role="cell" data-label="Calibration">{row.calibrated ? 'Confirmed' : 'Unconfirmed'}</td>
            <td role="cell" data-label="Review">{reviewLabels[row.reviewStatus]}</td>
          </tr>)}</tbody>
        </table>
        {(page > 1 || details.hasNext) && <nav className="actions revision-pages" aria-label="Revision history pages">
          <button type="button" className="secondary" disabled={page === 1} onClick={() => { setSelected(undefined); setPage(page - 1); }}>Previous</button>
          <span>Page {page}</span>
          <button type="button" className="secondary" disabled={!details.hasNext} onClick={() => { setSelected(undefined); setPage(page + 1); }}>Next</button>
        </nav>}
      </>}
    </div>
    {selected && <RevisionDetails key={selected} path={path} selected={selected} latest={details.latestNumber} refresh={history.reload} />}
  </section>;
}

function RevisionDetails({ path, selected, latest, refresh }: { path: string; selected: number; latest: number | null; refresh: () => void }) {
  const [comparing, setComparing] = useState(false);
  const [takeoff, setTakeoff] = useState(false);
  const [preview, setPreview] = useState(false);
  const [editingChecks, setEditingChecks] = useState(false);
  const version = useLoad<RevisionOutput>(`${path}/${selected}/output`);
  if (!version.data) return <LoadState {...version} />;
  const output = version.data;
  const calibrated = output.revision.transform?.status === 'confirmed';
  const exportPath = '/api' + path + '/' + selected;
  return <section className="panel revision-preview">
    <header className="page-title">
      <h2>Revision {selected} · Read only</h2>{output.riserSnapshot&&<p>Riser draft version {output.riserSnapshot.version} · {output.riserSnapshot.layout.risers.length} risers. Riser points and schedule are generated from this saved version.</p>}
      <div className="actions">
        {latest && latest !== selected && <button type="button" className="secondary" aria-pressed={comparing}
          onClick={() => setComparing(!comparing)}>Compare with latest</button>}
        {calibrated && output.source ?
          <a className="primary-link" href={exportPath + '/pdf'}>Download PDF</a> :
          <button type="button" disabled>Download PDF</button>}
        {calibrated && output.source && <HtmlDownload url={exportPath+'/pdf'}/>}
        {calibrated && output.source && <button type="button" className="secondary" aria-expanded={preview}
          onClick={() => setPreview(!preview)}>Preview PDF</button>}
        <button type="button" className="secondary" aria-expanded={takeoff} onClick={() => setTakeoff(!takeoff)}>Material takeoff</button>
      </div>
    </header>
    {!calibrated ? <p>Confirm the scale before exporting.</p> : !output.source && <p>The original plan for this revision is unavailable.</p>}
    {comparing && latest ? <Comparison path={path} before={output} latest={latest} /> : <ReadOnlyCanvas output={output} />}
    {output.riserSnapshot&&<RiserSchedule projectId={path.split('/')[2]!} version={output.riserSnapshot.version}/>}
    {preview && <iframe className="revision-pdf" title={`PDF preview of revision ${selected}`} src={exportPath + '/pdf?preview=1'} />}
    <AcceptancePanel acceptance={output.review.acceptance} path={`${path}/${selected}/acceptance`}
      sheet={output.sheetNumber} onEdit={setEditingChecks} refresh={version.reload} />
    <ReviewControls review={output.review} submitPath={`${path}/${selected}/submit`} editingChecks={editingChecks}
      refresh={() => { version.reload(); refresh(); }} />
    {takeoff && <section className="revision-takeoff">
      <div className="page-title"><h2>Material takeoff</h2><a href={exportPath + '/takeoff.csv'}>Download CSV</a></div>
      {!calibrated && <p>Lengths are available on revisions saved with confirmed calibration.</p>}
      {output.takeoff.length === 0 ? <p>No material items in this revision.</p> : <table className="responsive-table" role="table">
        <thead role="rowgroup"><tr role="row">
          <th role="columnheader">Discipline</th><th role="columnheader">Kind</th><th role="columnheader">Material</th>
          <th role="columnheader">Nominal size</th><th role="columnheader">Description</th>
          <th role="columnheader">Count</th><th role="columnheader">Length (mm)</th>
        </tr></thead>
        <tbody role="rowgroup">{output.takeoff.map((row, index) => <tr role="row" key={index}>
          <td role="cell" data-label="Discipline">{row.discipline}</td>
          <td role="cell" data-label="Kind">{drawingKinds.find(([kind]) => kind === row.kind)?.[1]}</td>
          <td role="cell" data-label="Material">{row.material || '—'}</td>
          <td role="cell" data-label="Nominal size">{row.nominalSize || '—'}</td>
          <td role="cell" data-label="Description">{row.description || '—'}</td>
          <td role="cell" data-label="Count">{row.count}</td>
          <td role="cell" data-label="Length (mm)">{row.lengthMm === null ? '—' : lengthFormat.format(row.lengthMm)}</td>
        </tr>)}</tbody>
      </table>}
    </section>}
  </section>;
}

function ReviewControls({ review, submitPath, editingChecks, refresh }: {
  review: RevisionReview; submitPath: string; editingChecks: boolean; refresh: () => void;
}) {
  const write = useWrite();
  const [reason, setReason] = useState('');
  const decisionPath = `/reviews/${review.submissionId}/decision`;
  return <section className="revision-review" aria-label="Review status">
    <div className="actions">
      <strong>{reviewLabels[review.status]}</strong>
      <span>{review.canDecide?'Check accuracy and record your decision.':review.status==='draft'?'Check the drawing before submitting.':review.status==='submitted'?'Waiting for a reviewer.':review.status==='rejected'?'Read the feedback and save a corrected revision.':'Review complete.'}</span>
      {review.status === 'draft' && <button type="button" disabled={write.busy} onClick={() => void write.run(submitPath, {}, refresh)}>Submit for review</button>}
    </div>
    {review.reason && <p>{review.reason}</p>}
    {review.canDecide && <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      if (reason.trim()) void write.run(decisionPath, { decision: 'rejected', reason }, refresh);
    }}>
      <label className="form-field">Reason for returning<textarea maxLength={2000} rows={3}
        value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="actions">
        <button type="button" disabled={write.busy || editingChecks || Boolean(review.acceptance.blocker)} onClick={() => void write.run(decisionPath, { decision: 'approved' }, refresh)}>Approve</button>
        <button type="submit" className="secondary" disabled={write.busy || editingChecks || !reason.trim()}>Return revision</button>
      </div>
    </form>}
    {write.error && <p role="alert" className="error">{write.error}</p>}
  </section>;
}

function Comparison({ path, before, latest }: { path: string; before: RevisionOutput; latest: number }) {
  const load = useLoad<RevisionOutput>(`${path}/${latest}/output`);
  if (!load.data) return <LoadState {...load} />;
  const after = load.data;
  const changes = compareRevisions(before.revision.objects, after.revision.objects);
  return <>
    <div className="revision-legend actions" aria-label="Revision differences">
      <strong>Revision {before.revision.number} → {after.revision.number}</strong>
      <span className="revision-added">{changes.filter(({ kind }) => kind === 'added').length} added</span>
      <span className="revision-changed">{changes.filter(({ kind }) => kind === 'changed').length} changed</span>
      <span className="revision-removed">{changes.filter(({ kind }) => kind === 'removed').length} removed</span>
    </div>
    <ReadOnlyCanvas output={after} changes={changes} />
  </>;
}

function ReadOnlyCanvas({ output, changes = [] }: { output: RevisionOutput; changes?: ReturnType<typeof compareRevisions> }) {
  const { revision, source, floorName, projectName } = output;
  const session: DraftSession = {
    floorName, projectName, revision, source,
    mapping: {
      version: revision.mappingVersion, sourcePageId: source?.sourcePageId ?? null,
      sourceVersion: source?.sourceVersion ?? null, sourceChecksum: revision.sourceChecksum,
    },
    calibration: revision.transform, calibrationId: null, pendingCalibration: false,
  };
  return <DrawingCanvas key={revision.number} session={session} objects={revision.objects} marks={changes}
    riserOverlay={output.riserSnapshot?.layout} riserDraft={output.riserSnapshot?.draft}
    underlay={revision.underlay} lines={[]} snap={false} frozen={false} tool="pan" selected=""
    anchor={null} cursor={null} setCursor={ignore} select={ignore} place={ignore} move={ignore} fitMarks />;
}
