import { useState } from 'react';
import type { FormEvent } from 'react';
import { useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';

export const dateFormat = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
type Project = { id: string; code: string; name: string; address: string | null };
type ProjectRow = Project & { floorCount: number; lastSaved: string | null };
type Directory = Account & { invited: boolean };

export function LoadState({ error, reload }: { error?: Error; reload: () => void }) {
  if (!error) return <p role="status">Loading…</p>;
  return <p className="error" role="alert">{error.message} <button className="secondary" onClick={reload}>Retry</button></p>;
}

export function ProjectList({ actor }: { actor: Account }) {
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [create, setCreate] = useState(false);
  const items = useLoad<{ projects: ProjectRow[]; hasNext: boolean }>(`/projects?page=${page}&q=${encodeURIComponent(query)}`);

  return <>
    <div className="page-title"><h1>Projects</h1>
      {actor.role === 'admin' && <button className="primary" onClick={() => setCreate(true)}>New project</button>}
    </div>
    {create && <ProjectForm close={() => setCreate(false)} />}
    <section className="panel">
      <label className="search-label">Search projects<input type="search" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></label>
      {!items.data ? <LoadState {...items} /> : items.data.projects.length === 0 ? (
        <p>{query ? 'No projects match that search.' : 'No projects are assigned to you yet.'}</p>
      ) : <div className="table-wrap"><table>
        <thead><tr><th>Project</th><th>Address</th><th>Floors</th><th>Last saved drawing</th><th>Status</th></tr></thead>
        <tbody>{items.data.projects.map((project) => <tr key={project.id}>
          <td><a href={`/projects/${project.id}`}>{project.code} · {project.name}</a></td>
          <td>{project.address ?? '—'}</td><td>{project.floorCount}</td>
          <td>{project.lastSaved ? dateFormat.format(new Date(project.lastSaved)) : '—'}</td>
          <td>{project.lastSaved ? 'Drafting' : 'Setting up'}</td>
        </tr>)}</tbody>
      </table></div>}
      {(page > 1 || items.data?.hasNext) && <nav className="actions" aria-label="Project pages">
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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = { ...Object.fromEntries(form), members: form.getAll('members') };
    void write.run<{ id: string }>(initial ? `/projects/${initial.project.id}` : '/projects', input, ({ id }) => window.location.assign(`/projects/${id}`));
  }

  return <dialog open className="panel project-dialog" aria-labelledby="create-title">
    <h2 id="create-title">{initial ? 'Edit project' : 'New project'}</h2>
    <form className="form-stack" onSubmit={submit}>
      <label>Project code<input name="code" defaultValue={initial?.project.code} maxLength={40} required /></label>
      <label>Project name<input name="name" defaultValue={initial?.project.name} maxLength={120} required /></label>
      <label>Address<input name="address" defaultValue={initial?.project.address ?? ''} maxLength={240} /></label>
      <fieldset><legend>Members</legend>
        {directory.data ? directory.data.filter((person) => person.active).map((person) =>
          <label key={person.id} className="inline"><input type="checkbox" name="members" value={person.id} defaultChecked={initial?.members.some(({ id }) => id === person.id)} />{person.name}</label>
        ) : <LoadState {...directory} />}
      </fieldset>
      {write.error && <p className="error" role="alert">{write.error}</p>}
      <div className="actions"><button disabled={write.busy || !directory.data}>{initial ? 'Save project' : 'Create project'}</button><button type="button" className="secondary" onClick={close}>Cancel</button></div>
    </form>
  </dialog>;
}

type ProjectDetails = {
  project: Project;
  members: { id: string; name: string }[];
  floors: { id: string; name: string; linkedSheet: string | null; number: number | null; calibrated: boolean }[];
};

export function ProjectHome({ id, actor }: { id: string; actor: Account }) {
  const [edit, setEdit] = useState(false);
  const state = useLoad<ProjectDetails>(`/projects/${encodeURIComponent(id)}`);
  if (!state.data) return <><a href="/projects">All projects</a><LoadState {...state} /></>;
  const { project, members, floors } = state.data;
  return <>
    <a href="/projects">All projects</a>
    <header className="page-title"><h1>{project.name}</h1><span>{project.code}</span><a href={`/projects/${id}/plans`}>Plan Sets</a>{actor.role === 'admin' && <button onClick={() => setEdit(true)}>Edit project</button>}</header>
    {edit && <ProjectForm initial={state.data} close={() => setEdit(false)} />}
    <section className="panel">
      {project.address && <p>{project.address}</p>}
      <h2>Members</h2>
      <p>{members.map(({ name }) => name).join(', ') || 'No members assigned.'}</p>
    </section>
    <section className="panel">
      <h2>Floors</h2>
      {!floors.length ? <p>There are no floors yet. Add them after the architectural plan set is available.</p> :
        <div className="table-wrap"><table><thead><tr><th>Floor</th><th>Setup</th><th>Latest revision</th></tr></thead>
          <tbody>{floors.map((floor) => <tr key={floor.id}>
            <td>{floor.name}</td><td>{!floor.linkedSheet ? 'Sheet missing' : floor.calibrated ? 'Ready' : 'Needs calibration'}</td><td>{floor.number ?? '—'}</td>
          </tr>)}</tbody>
        </table></div>}
    </section>
  </>;
}
