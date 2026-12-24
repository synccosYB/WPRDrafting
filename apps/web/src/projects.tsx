import type { ReviewStatus } from '../../../src/domain/review.ts';
import { useEffect, useRef } from 'react';
import type { FormEvent } from 'react';
import { useLoad, useWrite } from './api.ts';
import type { Account } from './api.ts';
export const dateFormat = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
type Project = { id: string; code: string; name: string; address: string | null };
type Directory = Account & { invited: boolean };

export function LoadState({ error, reload }: { error?: Error; reload: () => void }) {
  if (!error) return <div className="load-state" role="status">
    <span className="load-copy">Loading…</span>
    <span className="skeleton-row" /><span className="skeleton-row" /><span className="skeleton-row" />
  </div>;
  return <p className="error load-error" role="alert">{error.message} <button className="secondary" onClick={reload}>Try again</button></p>;
}

export function ProjectForm({ close, initial }: { close: () => void; initial?: ProjectDetails }) {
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
        {!initial&&<p>After creating the project, select <strong>Start AI Drafting</strong> to add your architectural DWG.</p>}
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

export type ProjectDetails = {
  project: Project;
  members: { id: string; name: string }[];
  floors: { id: string; name: string; linkedSheet: string | null; mappingVersion?:number; anchor?:{x:number;y:number}|null; source?: {width:number;height:number;sheetNumber:string|null;setId:string;page:number;fileName:string}|null; number: number | null; calibrated: boolean; detailsConfirmed: boolean; reviewStatus: ReviewStatus }[];
};

export function ProgressNote({children}:{children:import('react').ReactNode}){
  return <div className="workflow-note">{children}</div>;
}

export function floorSetup(floor:ProjectDetails['floors'][number]){
  return !floor.linkedSheet?'Sheet missing':!floor.detailsConfirmed?'Needs review':!floor.calibrated?'Needs calibration':'Ready';
}
