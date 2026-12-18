import { useState } from 'react';
import { ruleDisciplines } from '../../../src/domain/wpr-rules.ts';
import type { ValidationCaseView, WprRuleView } from '../../../src/domain/wpr-rules.ts';
import { useLoad, useWrite } from './api.ts';
import { dateFormat, LoadState } from './projects.tsx';
import { SettingsTabs } from './settings-tabs.tsx';
import { RuleValidationControls, ValidationCases } from './rule-validation.tsx';

function TeachingSheetPicker({ onSelect }: { onSelect: (id: string) => void }) {
  const result = useLoad<{ projects: { id: string; name: string; code: string }[] }>('/rules/teaching-projects');
  const [projectId, setProject] = useState('');
  return <fieldset className="form-stack">
    <legend>Teaching sheet</legend>
    {!result.data ? <LoadState {...result} /> : result.data.projects.length === 0
      ? <p>Upload a teaching PDF in a project's Plan Sets first.</p>
      : <label>Project<select required value={projectId} onChange={(event) => { setProject(event.target.value); onSelect(''); }}>
        <option value="">Choose project</option>
        {result.data.projects.map(({ id, name, code }) => <option key={id} value={id}>{name} · {code}</option>)}
      </select></label>}
    {projectId && <TeachingPlanPicker key={projectId} projectId={projectId} onSelect={onSelect} />}
  </fieldset>;
}

function TeachingPlanPicker({ projectId, onSelect }: { projectId: string; onSelect: (id: string) => void }) {
  const result = useLoad<{ planSets: { id: string; name: string }[] }>(`/projects/${projectId}/plan-sets`);
  const [setId, setPlanSet] = useState('');
  if (!result.data) return <LoadState {...result} />;
  return <>
    <label>Plan PDF<select required value={setId} onChange={(event) => { setPlanSet(event.target.value); onSelect(''); }}>
      <option value="">Choose PDF</option>
      {result.data.planSets.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {setId && <TeachingPagePicker key={setId} projectId={projectId} setId={setId} onSelect={onSelect} />}
  </>;
}

function TeachingPagePicker({ projectId, setId, onSelect }: { projectId: string; setId: string; onSelect: (id: string) => void }) {
  const path = `/projects/${projectId}/plan-sets/${setId}`;
  const result = useLoad<{ sheets: { id: string; page: number; sheetNumber: string | null; title: string | null }[] }>(path + '/sheets');
  const [id, setSheet] = useState('');
  const sheet = result.data?.sheets.find((item) => item.id === id);
  if (!result.data) return <LoadState {...result} />;
  return <>
    <label>Page<select required value={id} onChange={(event) => { setSheet(event.target.value); onSelect(event.target.value); }}>
      <option value="">Choose page</option>
      {result.data.sheets.map((item) => <option key={item.id} value={item.id}>
        {[`Page ${item.page}`, item.sheetNumber, item.title].filter(Boolean).join(' · ')}
      </option>)}
    </select></label>
    {sheet && <a href={`/projects/${projectId}/plans?set=${setId}&page=${sheet.page}`} target="_blank" rel="noreferrer">Open teaching sheet</a>}
  </>;
}

export function WprRules({superAdmin=false}:{superAdmin?:boolean}) {
  const result = useLoad<{ rules: WprRuleView[]; available: boolean }>('/rules');
  const validationCases = useLoad<{ cases: ValidationCaseView[] }>('/validation-cases');
  const [ruleId, setRule] = useState('');
  const [sheetId, setSheet] = useState('');
  const [notice, setNotice] = useState('');
  const form = useWrite();
  const rule = result.data?.rules.find(({ id }) => id === ruleId);
  return <>
    <div className="page-title"><h1>WPR Rules</h1></div>
    <SettingsTabs active="rules" superAdmin={superAdmin}/>
    {!result.data ? <LoadState {...result} /> : <>
      <section className="panel">
        <h2>Admin Teaching</h2>
        <p>Save drafting instructions with a source sheet. Draft versions await validation before AI Drafting can use them.</p>
        <form className="form-stack" onSubmit={(event) => {
          event.preventDefault();
          const element = event.currentTarget;
          const data = new FormData(element);
          const latest = rule?.versions[0];
          void form.run<{ ruleId: string; version: number }>('/teaching', {
            sheetId, instruction: data.get('instruction'),
            rule: rule && latest ? { id: rule.id, expectedVersion: latest.version }
              : { title: data.get('title'), discipline: data.get('discipline') },
          }, ({ ruleId: savedRule, version }) => {
            element.reset();
            setRule(savedRule);
            setSheet('');
            setNotice(`Draft version ${version} saved.`);
            result.reload();
            validationCases.reload();
          });
        }}>
          <label>Rule<select value={ruleId} onChange={(event) => setRule(event.target.value)}>
            <option value="">Create a rule</option>
            {result.data.rules.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.discipline}</option>)}
          </select></label>
          {!rule && <>
            <label>Rule name<input name="title" required maxLength={160} /></label>
            <label>Discipline<select name="discipline" required>
              {ruleDisciplines.map((discipline) => <option key={discipline}>{discipline}</option>)}
            </select></label>
          </>}
          <TeachingSheetPicker onSelect={setSheet} />
          <label>Drafting instruction<textarea name="instruction" required maxLength={4000} rows={4} /></label>
          <div className="actions"><button type="submit" disabled={form.busy || !sheetId}>Save draft version</button></div>
          {form.error && <p className="error" role="alert">{form.error}</p>}
          {notice && <p role="status">{notice}</p>}
        </form>
      </section>
      {validationCases.data ? <ValidationCases cases={validationCases.data.cases} reload={validationCases.reload} /> : <LoadState {...validationCases} />}
      <section className="panel">
        <h2>Rule versions</h2>
        {result.data.rules.length === 0 && <p>No drafting rules yet.</p>}
        {result.data.rules.map((item) => <details key={item.id}>
          <summary>{item.title} · {item.discipline}</summary>
          <ol className="usage-list">{item.versions.map((version) => <li key={version.id}>
            <div>
              <strong>Version {version.version} · {version.active ? 'Active' : 'Draft'}</strong>
              <p>{version.instruction}</p>
              <a href={`/projects/${version.source.projectId}/plans?set=${version.source.planSetId}&page=${version.source.page}`} target="_blank" rel="noreferrer">{version.source.label}</a>
              <RuleValidationControls ruleId={item.id} discipline={item.discipline} version={version}
                cases={validationCases.data?.cases ?? []} configured={result.data!.available} refresh={result.reload} />
            </div>
            <small>{dateFormat.format(new Date(version.createdAt))}</small>
          </li>)}</ol>
        </details>)}
      </section>
    </>}
  </>;
}
