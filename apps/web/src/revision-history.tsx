import { useState } from 'react';
import { compareRevisions } from '../../../src/domain/revision-output.ts';
import type { RevisionOutput, RevisionSummary } from '../../../src/domain/revision-output.ts';
import { drawingKinds } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import { useLoad } from './api.ts';
import { DrawingCanvas } from './drawing-canvas.tsx';
import { LoadState } from './projects.tsx';

type History = { projectName: string; floorName: string; page: number; revisions: RevisionSummary[]; latestNumber: number | null; hasNext: boolean };
const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'short' });
const lengthFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function ignore() {}

export function RevisionHistory({ projectId, floorId }: { projectId: string; floorId: string }) {
  const path = `/projects/${projectId}/floors/${floorId}/revisions`;
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number>();
  const history = useLoad<History>(`${path}?page=${page}`);
  const details = history.data;
  if (!details) return <LoadState {...history} />;
  const selectedRow = details.revisions.find((row) => row.number === selected);
  return <section className="revision-history">
    <header className="page-title">
      <div><h1>Revisions &amp; output</h1><p className="page-subtitle">{details.projectName} · {details.floorName}</p></div>
      <a href={`/projects/${projectId}/floors/${floorId}/draft`}>Back to drawing</a>
    </header>
    <div className="panel revision-panel">
      {details.revisions.length === 0 ? <p className="empty-state">Saved drawings will appear here.</p> : <>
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
            <td role="cell" data-label="Review">Draft</td>
          </tr>)}</tbody>
        </table>
        {(page > 1 || details.hasNext) && <nav className="actions revision-pages" aria-label="Revision history pages">
          <button type="button" className="secondary" disabled={page === 1} onClick={() => { setSelected(undefined); setPage(page - 1); }}>Previous</button>
          <span>Page {page}</span>
          <button type="button" className="secondary" disabled={!details.hasNext} onClick={() => { setSelected(undefined); setPage(page + 1); }}>Next</button>
        </nav>}
      </>}
    </div>
    {selectedRow && <RevisionDetails key={selectedRow.number} path={path} selected={selectedRow.number} latest={details.latestNumber} />}
  </section>;
}

function RevisionDetails({ path, selected, latest }: { path: string; selected: number; latest: number | null }) {
  const [comparing, setComparing] = useState(false);
  const [takeoff, setTakeoff] = useState(false);
  const version = useLoad<RevisionOutput>(`${path}/${selected}/output`);
  if (!version.data) return <LoadState {...version} />;
  const output = version.data;
  const calibrated = output.revision.transform?.status === 'confirmed';
  const exportPath = '/api' + path + '/' + selected;
  return <section className="panel revision-preview">
    <header className="page-title">
      <h2>Revision {selected} · Read only</h2>
      <div className="actions">
        {latest && latest !== selected && <button type="button" className="secondary" aria-pressed={comparing}
          onClick={() => setComparing(!comparing)}>Compare with latest</button>}
        {calibrated && output.source ?
          <a className="primary-link" href={exportPath + '/pdf'}>Download PDF</a> :
          <button type="button" disabled>Download PDF</button>}
        <button type="button" className="secondary" aria-expanded={takeoff} onClick={() => setTakeoff(!takeoff)}>Material takeoff</button>
      </div>
    </header>
    {!calibrated ? <p>Confirm the scale before exporting.</p> : !output.source && <p>The original plan for this revision is unavailable.</p>}
    {comparing && latest ? <Comparison path={path} before={output} latest={latest} /> : <ReadOnlyCanvas output={output} />}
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
    underlay={revision.underlay} lines={[]} snap={false} frozen={false} tool="pan" selected=""
    anchor={null} cursor={null} setCursor={ignore} select={ignore} place={ignore} move={ignore} fitMarks />;
}
