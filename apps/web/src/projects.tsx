import { reviewLabels } from '../../../src/domain/review.ts';
import type { ReviewStatus } from '../../../src/domain/review.ts';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';
import { ProjectRiserSettings } from './riser-workspace.tsx';
import { HeatingSystemControl } from './heating-system.tsx';
import { RiserSchedule } from './riser-schedule.tsx';
import { ProjectArchiveOpen } from './project-archive.tsx';
import { DrawingSetExport } from './drawing-set-export.tsx';
import { BuildingModel } from './building-model.tsx';

export const dateFormat = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
type Project = { id: string; code: string; name: string; address: string | null };
type ProjectRow = Project & { floorCount: number; lastSaved: string | null };
type Directory = Account & { invited: boolean };

export function LoadState({ error, reload }: { error?: Error; reload: () => void }) {
  if (!error) return <div className="load-state" role="status">
    <span className="sr-only">Loading…</span>
    <span className="skeleton-row" /><span className="skeleton-row" /><span className="skeleton-row" />
  </div>;
  return <p className="error load-error" role="alert">{error.message} <button className="secondary" onClick={reload}>Try again</button></p>;
}

type ProjectListProps = { actor: Account; query: string; page: number; setPage: (page: number) => void };

export function ProjectList({ actor, query, page, setPage }: ProjectListProps) {
  const [create, setCreate] = useState(false);
  const items = useLoad<{ projects: ProjectRow[]; hasNext: boolean }>(`/projects?page=${page}&q=${encodeURIComponent(query)}`);

  return <>
    <div className="page-title"><h1>Projects</h1>
      <div className="actions">{actor.role === 'admin' && <button onClick={() => setCreate(true)}>New project</button>}<ProjectArchiveOpen admin={actor.role==='admin'}/></div>
    </div>
    {create && <ProjectForm close={() => setCreate(false)} />}
    <section className="panel data-panel" aria-label="Project list">
      {!items.data ? <LoadState {...items} /> : items.data.projects.length === 0 ? (
        <p className="empty-state">{query ? 'No projects match that search.' :
          actor.role === 'admin' ? 'No projects yet. Use New project to add one.' : 'No projects are assigned to you yet.'}</p>
      ) : <table className="responsive-table project-table" role="table">
        <thead role="rowgroup"><tr role="row">
          <th role="columnheader">Project</th><th role="columnheader">Address</th><th role="columnheader">Floors</th>
          <th role="columnheader">Last saved drawing</th><th role="columnheader">Status</th>
        </tr></thead>
        <tbody role="rowgroup">{items.data.projects.map((project) => <tr role="row" key={project.id}>
          <td role="cell" className="primary-cell"><a href={`/projects/${project.id}`} className="project-name" title={project.name}>{project.name}</a>
            <span className="cell-secondary">{project.code}</span></td>
          <td role="cell" data-label="Address">{project.address ?? '—'}</td>
          <td role="cell" data-label="Floors">{project.floorCount}</td>
          <td role="cell" data-label="Last saved drawing">{project.lastSaved ? dateFormat.format(new Date(project.lastSaved)) : '—'}</td>
          <td role="cell" data-label="Status"><span className={`status-chip ${project.lastSaved ? 'status-info' : 'status-warning'}`}>{project.lastSaved ? 'Drafting' : 'Setting up'}</span></td>
        </tr>)}</tbody>
      </table>}
      {(page > 1 || items.data?.hasNext) && <nav className="actions pagination" aria-label="Project pages">
        <button className="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page}</span>
        <button className="secondary" disabled={!items.data?.hasNext} onClick={() => setPage(page + 1)}>Next</button>
      </nav>}
    </section>
  </>;
}

function ProjectForm({ close, initial }: { close: () => void; initial?: ProjectDetails }) {
  const directory = useLoad<Directory[]>('/users');
  const write = useWrite();
  const dialog = useRef<HTMLDialogElement>(null);
  const dirty = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  function requestClose() {
    if (write.busy || (dirty.current && !window.confirm('Discard changes?'))) return;
    dialog.current?.close();
    close();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = { ...Object.fromEntries(form), members: form.getAll('members') };
    void write.run<{ id: string }>(initial ? `/projects/${initial.project.id}` : '/projects', input, ({ id }) => window.location.assign(`/projects/${id}`));
  }

  return <dialog ref={dialog} className="project-dialog" aria-labelledby="create-title" onCancel={(event) => {
    event.preventDefault();
    requestClose();
  }}>
    <div className="dialog-header">
      <h2 id="create-title">{initial ? 'Edit project' : 'New project'}</h2>
      <button className="quiet dialog-close" type="button" aria-label="Close project dialog" disabled={write.busy}
        onClick={requestClose}>×</button>
    </div>
    <form onSubmit={submit} onChange={() => { dirty.current = true; }}>
      <div className="form-stack dialog-body">
        <label>Project code<input name="code" defaultValue={initial?.project.code} maxLength={40} required /></label>
        <label>Project name<input name="name" defaultValue={initial?.project.name} maxLength={120} required /></label>
        <label>Address<input name="address" defaultValue={initial?.project.address ?? ''} maxLength={240} /></label>
        <fieldset><legend>Members</legend>
          {directory.data ? directory.data.filter((person) => person.active).map((person) =>
            <label key={person.id} className="inline"><input type="checkbox" name="members" value={person.id} defaultChecked={initial?.members.some(({ id }) => id === person.id)} />{person.name}</label>
          ) : <LoadState {...directory} />}
        </fieldset>
        {write.error && <p className="error" role="alert">{write.error}</p>}
      </div>
      <div className="actions dialog-actions">
        <button type="button" className="secondary" disabled={write.busy} onClick={requestClose}>Cancel</button>
        <button disabled={write.busy || !directory.data}>{write.busy ? 'Saving…' : initial ? 'Save project' : 'Create project'}</button>
      </div>
    </form>
  </dialog>;
}

type ProjectDetails = {
  project: Project;
  members: { id: string; name: string }[];
  floors: { id: string; name: string; linkedSheet: string | null; number: number | null; calibrated: boolean; detailsConfirmed: boolean; reviewStatus: ReviewStatus }[];
};

export function ProjectHome({ id, actor }: { id: string; actor: Account }) {
  const [edit, setEdit] = useState(false);
  const [createFloor, setCreateFloor] = useState(false);
  const write = useWrite();
  const state = useLoad<ProjectDetails>(`/projects/${encodeURIComponent(id)}`);
  if (!state.data) return <LoadState {...state} />;
  const { project, members, floors } = state.data;
  return <>
    <header className="page-title"><div><h1>{project.name}</h1><p className="page-subtitle">{project.code}</p></div>
      <div className="actions">
        {actor.role === 'admin' && <button className="secondary" onClick={() => setEdit(true)}>Edit project</button>}
        <a className="secondary" href={`/api/projects/${id}/project-file`}>Save project file</a>
        <a className="primary-link" href={`/projects/${id}/plans`}>Plan Sets</a>
      </div>
    </header>
    {edit && <ProjectForm initial={state.data} close={() => setEdit(false)} />}
    <section className="panel project-summary">
      <div><h2>Address</h2><p>{project.address || 'Not provided'}</p></div>
      <div><h2>Members</h2><p>{members.map(({ name }) => name).join(', ') || 'Unassigned'}</p></div>
    </section>
    <HeatingSystemControl projectId={id} />
    <ProjectRiserSettings projectId={id} />
    <section className="panel data-panel">
      <div className="floor-table-heading"><h2>Floors</h2><button className="secondary"
        onClick={() => setCreateFloor(!createFloor)}>{createFloor ? 'Cancel' : 'New floor'}</button></div>
      {createFloor && <form className="actions floor-create" onSubmit={(event) => {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get('name');
        void write.run<{ floorId: string }>(`/projects/${id}/floors`, { name }, ({ floorId }) =>
          window.location.assign(`/projects/${id}/floors/${floorId}/setup`));
      }}>
        <label>Floor name<input name="name" maxLength={120} required /></label>
        <button disabled={write.busy}>Create floor</button>
        {write.error && <p className="error" role="alert">{write.error}</p>}
      </form>}
      {!floors.length ? <p className="empty-state">There are no floors yet. Add them after the architectural plan set is available.</p> :
        <table className="responsive-table" role="table"><thead role="rowgroup"><tr role="row">
          <th role="columnheader">Floor</th><th role="columnheader">Setup</th><th role="columnheader">Latest revision</th><th role="columnheader">Action</th>
        </tr></thead>
          <tbody role="rowgroup">{floors.map((floor) => <tr role="row" key={floor.id}>
            <td role="cell" className="primary-cell">{floor.name}</td>
            <td role="cell" data-label="Setup"><span className={`status-chip ${floor.calibrated && floor.detailsConfirmed ? 'status-success' : 'status-warning'}`}>
              {!floor.linkedSheet ? 'Sheet missing' : !floor.calibrated ? 'Needs calibration' : !floor.detailsConfirmed ? 'Needs review' : 'Ready'}</span></td>
            <td role="cell" data-label="Latest revision">{floor.number ?
              <><a href={`/projects/${id}/floors/${floor.id}/revisions?revision=${floor.number}`}>Revision {floor.number}</a>
                <span className="floor-review-status">{reviewLabels[floor.reviewStatus]}</span></> : '—'}</td>
            <td role="cell" data-label="Action"><div className="actions"><a href={`/projects/${id}/floors/${floor.id}/setup`}
              aria-label={`Set up ${floor.name}`}>Set up</a>
              <a href={`/projects/${id}/floors/${floor.id}/draft`} aria-label={`Open drawing for ${floor.name}`}>Open drawing</a>
            </div></td>
          </tr>)}</tbody>
        </table>}
    </section>
    <BuildingModel projectId={id} />
    <RiserSchedule projectId={id} />
    <DrawingSetExport projectId={id} floors={floors} />
  </>;
}
