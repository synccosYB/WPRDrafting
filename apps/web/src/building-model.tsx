import { Architecture } from './architecture.tsx';
import { useState } from 'react';
import type { BuildingFloorStatus } from '../../../src/domain/saved-building.ts';
import type { CoordinatedBuilding } from '../../../src/domain/coordination.ts';
import { CoordinationPanel } from './coordination.tsx';
import { useLoad } from './api.ts';

const floorStatus: Record<BuildingFloorStatus, string> = {
  'no-revision': 'No saved drawing',
  'stale-revision': 'Source changed — review',
  'unregistered': 'Grid alignment needed',
  'registered': 'XY registered',
};
export function BuildingInventory({ projectId }: { projectId: string }) {
  const state = useLoad<CoordinatedBuilding>(`/projects/${encodeURIComponent(projectId)}/building-model`);
  if (state.error) return <div role="alert"><p>{state.error.message}</p><button className="secondary" onClick={state.reload}>Retry</button></div>;
  if (!state.data) return <p role="status">Loading building model…</p>;
  const { gridStatus, floors } = state.data;
  const count = floors.reduce((n, f) => n + f.objectCount, 0);
  return <>
    <Architecture key={projectId} projectId={projectId}/>
    <div className="actions"><span className={`status-chip ${gridStatus === 'confirmed' ? 'status-info' : 'status-warning'}`}>
      {gridStatus === 'confirmed' ? 'Shared XY grid confirmed' : gridStatus === 'stale' ? 'Grid reference needs review' : 'Shared grid not confirmed'}</span>
      <span>{count} saved objects</span><button className="secondary" onClick={state.reload}>Refresh</button></div>
    <p className="page-subtitle">Derived from saved floor revisions. Elevations remain unknown until confirmed; this is not a construction-ready 3D model.</p>
    {!floors.length ? <p>No floors are available.</p> : <table className="responsive-table" role="table" aria-label="Building model inventory">
      <thead role="rowgroup"><tr role="row"><th role="columnheader">Floor</th><th role="columnheader">Source revision</th>
        <th role="columnheader">Registration</th><th role="columnheader">Floor elevation (mm)</th><th role="columnheader">Saved objects</th><th role="columnheader">Missing elevations</th></tr></thead>
      <tbody role="rowgroup">{floors.map(f => <tr role="row" key={f.floorId}>
        <td role="cell" className="primary-cell">{f.name}</td>
        <td role="cell" data-label="Source revision">{f.revisionNumber === null ? '—' :
          <a href={`/projects/${projectId}/floors/${f.floorId}/revisions?revision=${f.revisionNumber}`}>Revision {f.revisionNumber}</a>}</td>
        <td role="cell" data-label="Registration"><span className={`status-chip ${f.status === 'registered' ? 'status-info' : 'status-warning'}`}>{floorStatus[f.status]}</span></td>
        <td role="cell" data-label="Floor elevation (mm)">{f.floorElevationMm===null?'Unresolved':f.floorElevationMm.toLocaleString()}</td><td role="cell" data-label="Saved objects">{f.objectCount}</td><td role="cell" data-label="Missing elevations">{f.unresolvedElevationCount}</td>
      </tr>)}</tbody>
    </table>}
    <CoordinationPanel key={state.data.snapshotKey+':'+state.data.coordination.version} model={state.data} reload={state.reload}/>
  </>;
}
export function BuildingModel({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  return <section className="panel data-panel"><details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Building model</summary>{open && <BuildingInventory projectId={projectId}/>}
  </details></section>;
}
