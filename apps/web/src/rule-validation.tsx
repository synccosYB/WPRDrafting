import { agentNames } from '../../../src/domain/synccos-agents.ts';
import { useState } from 'react';
import { minimumValidationCases, validationToleranceMm } from '../../../src/domain/rule-validation.ts';
import type { RuleDiscipline, RuleVersionView, ValidationCaseView } from '../../../src/domain/wpr-rules.ts';
import { useLoad, useWrite } from './api.ts';
import { dateFormat, LoadState } from './projects.tsx';

function referenceNote(c: ValidationCaseView) {
  if (!c.revision) return '';
  const other = c.comparison;
  return ' · Reference R' + c.revision + (other && other.distanceMm > validationToleranceMm ?
    ' · ' + other.distanceMm.toFixed(3) + ' mm from R' + other.revision + ' — check intended fixture' : '');
}

export function ValidationCases({ cases, reload }: { cases: ValidationCaseView[]; reload: () => void }) {
  const [creating,create]=useState(false);
  const projects = useLoad<{ projects: { id: string; name: string; code: string }[] }>('/rules/teaching-projects');
  const [projectId, setProject] = useState('');
  const [floorId, setFloor] = useState('');
  const [notice, setNotice] = useState('');
  const write = useWrite();
  return <section className="panel">
    {!creating&&<>
      <p>Compare drafts with independent baseline and reference revisions.</p>
      {cases.length===0&&<p>No validation cases yet.</p>}
      {cases.map(c=><details key={c.id}><summary>{c.name}{referenceNote(c)}{!c.available?' · Used for teaching':''}</summary><p>{c.prompt}</p></details>)}
      <div className="actions"><button className="primary" onClick={()=>create(true)}>New case</button></div>
    </>}
    {creating&&<>
    <p>Choose a saved baseline and a later correct reference on the same calibrated floor. Use a different floor and plan page for each case.</p>
    <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      const element = event.currentTarget;
      const form = new FormData(element);
      void write.run('/validation-cases', {
        floorId, name: form.get('name'), prompt: form.get('prompt'),
        baseline: Number(form.get('baseline')), reference: Number(form.get('reference')),
      }, () => { element.reset(); setProject(''); setFloor(''); setNotice('Validation case saved.');create(false);reload(); });
    }}>
      <label>Case name<input name="name" required maxLength={160} /></label>
      {!projects.data ? <LoadState {...projects} /> : <label>Validation project
        <select required value={projectId} onChange={(event) => { setProject(event.target.value); setFloor(''); }}>
          <option value="">Choose project</option>
          {projects.data.projects.map(({ id, name, code }) => <option key={id} value={id}>{name} · {code}</option>)}
        </select>
      </label>}
      {projectId && <ValidationFloor key={projectId} projectId={projectId} floorId={floorId} setFloor={setFloor} />}
      <label>Baseline revision number<input name="baseline" required type="number" min={1} step={1} /></label>
      <label>Reference revision number<input name="reference" required type="number" min={2} step={1} /></label>
      <label>Drafting prompt<textarea name="prompt" required maxLength={1000} rows={2} /></label>
      <div className="actions"><button disabled={write.busy || !floorId}>Save validation case</button></div>
      {write.error && <p className="error" role="alert">{write.error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form></>}
    {!creating&&notice&&<p role="status">{notice}</p>}
  </section>;
}

function ValidationFloor({ projectId, floorId, setFloor }: { projectId: string; floorId: string; setFloor: (id: string) => void }) {
  const floors = useLoad<{ id: string; name: string }[]>(`/projects/${projectId}/floors`);
  if (!floors.data) return <LoadState {...floors} />;
  return <>
    <label>Validation floor<select required value={floorId} onChange={(event) => setFloor(event.target.value)}>
      <option value="">Choose floor</option>
      {floors.data.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {floorId && <a href={`/projects/${projectId}/floors/${floorId}/revisions`} target="_blank" rel="noreferrer">Open saved revisions</a>}
  </>;
}

export function RuleValidationControls({ ruleId, discipline, version, cases, configured, refresh }: {
  ruleId: string; discipline: RuleDiscipline; version: RuleVersionView; cases: ValidationCaseView[]; configured: boolean; refresh: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const write = useWrite();
  const current = version.validation;
  const running = current?.status === 'queued' || current?.status === 'running';
  const available = cases.filter(({ available }) => available);
  if (discipline !== 'Plumbing') return <p>Validation is available for plumbing fixture detection.</p>;
  return <div className="form-stack">
    <details>
      <summary>Validate version {version.version}</summary>
      <fieldset disabled={!configured || running || write.busy}>
        <legend>Choose at least three independent cases</legend>
        {available.map(c => { const {id,name}=c; return <label className="inline" key={id}>
          <input type="checkbox" checked={selected.includes(id)} onChange={(event) =>
            setSelected(event.target.checked ? [...selected, id] : selected.filter((caseId) => caseId !== id))} />{name}{referenceNote(c)}
        </label>})}
      </fieldset>
      <div className="actions"><button className="secondary" type="button"
        disabled={!configured || running || write.busy || available.filter(({ id }) => selected.includes(id)).length < minimumValidationCases}
        onClick={() => void write.run('/validations', { versionId: version.id, caseIds: selected }, refresh)}>Run validation</button></div>
    </details>
    {current && <>
      <p>Validation {current.status} · {current.outcomes.length} of {current.caseIds.length} cases · {agentNames[current.agent]}</p>
      <ul>{current.outcomes.map(({ caseId, passed, message }) => <li key={caseId}>
        {cases.find(({ id }) => id === caseId)?.name ?? 'Held-out case'} · {passed ? 'Passed' : 'Failed'} · {message}
      </li>)}</ul>
      <div className="actions">{running && <button type="button" className="secondary" onClick={refresh}>Refresh validation</button>}
        {current.eligible && !version.active && <button type="button" disabled={write.busy}
          onClick={() => void write.run(`/rules/${ruleId}/activate`, { validationId: current.id }, refresh)}>Activate version {version.version}</button>}
      </div>
    </>}
    {!version.active && current?.status === 'failed' && Boolean(version.activationHistory?.length) &&
      <p role="status">Inactive — latest validation failed after a recorded activation.</p>}
    {Boolean(version.validationHistory?.length || version.activationHistory?.length) && <details>
      <summary>Validation and activation history</summary>
      <ul className="form-stack">
        {version.validationHistory?.map(run => <li key={run.id}>
          <strong>{dateFormat.format(new Date(run.createdAt))} · Validation {run.status} · {agentNames[run.agent]}</strong>
          <p style={{ overflowWrap: 'anywhere' }}>Run ID: {run.id}</p>
          <ul>{run.outcomes.map(({ caseId, passed, message }) => <li key={caseId}>
            {cases.find(({ id }) => id === caseId)?.name ?? 'Held-out case'} · {passed ? 'Passed' : 'Failed'} · {message}
          </li>)}</ul>
        </li>)}
        {version.activationHistory?.map(receipt => <li key={receipt.id}>
          <strong>{dateFormat.format(new Date(receipt.createdAt))} · Activation recorded · {receipt.actor}</strong>
          <p style={{ overflowWrap: 'anywhere' }}>Run ID: {receipt.validationId} · Receipt ID: {receipt.id}</p>
        </li>)}
      </ul>
    </details>}
    {write.error && <p className="error" role="alert">{write.error}</p>}
  </div>;
}

