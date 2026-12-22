import {ProjectShell,Icon,type Props} from './dashboard.tsx';
import {minimumValidationCases} from '../../../src/domain/rule-validation.ts';
import {ink} from './drawing-geometry.ts';
import './rules-layout.css';
import { useLayoutEffect,useRef,useState } from 'react';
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

export function WprRules(props:Props) {
  const result = useLoad<{ rules: WprRuleView[]; available: boolean }>('/rules');
  const validationCases = useLoad<{ cases: ValidationCaseView[] }>('/validation-cases');
  const [ruleId, setRule] = useState('');
  const [sheetId, setSheet] = useState('');
  const [notice, setNotice] = useState('');
  const form = useWrite();
  const rule = result.data?.rules.find(({ id }) => id === ruleId);
  const menu=useRef<HTMLDialogElement>(null);
  const modal=useRef<HTMLDialogElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const [mode,setMode]=useState<'detail'|'teach'|'cases'>();
  const [versionId,chooseVersion]=useState('');
  const [q,search]=useState('');
  const [discipline,filter]=useState('');
  const [state,selectStatus]=useState('');
  const [page,turn]=useState(0);
  const version=rule?.versions.find(v=>v.id===versionId)??rule?.versions[0];
  const active=rule?.versions.find(v=>v.active);
  const rules=result.data?.rules??[];
  const rows=rules.filter(r=>{
    const v=r.versions[0];
    return (!discipline||r.discipline===discipline)&&(!state||state===status(v))&&
      [r.title,v?.instruction,v?.source.label].join(' ').toLowerCase().includes(q.trim().toLowerCase());
  });
  const pages=Math.max(1,Math.ceil(rows.length/20));
  const index=Math.min(page,pages-1),start=index*20;
  useLayoutEffect(()=>{scroll.current?.scrollTo(0,0)},[index,q,discipline,state]);
  useLayoutEffect(()=>{if(mode){modal.current?.showModal();modal.current?.scrollTo(0,0)}},[mode,versionId]);
  function reset(d=''){menu.current?.close();search('');filter(d);selectStatus('');turn(0)}
  function show(next:NonNullable<typeof mode>,id=''){
    form.clearError();setNotice('');setRule(id);chooseVersion('');setSheet('');setMode(next);
  }
  const shortcuts=<section><label>Quick filters</label><div className="shortcuts">
    {['',...ruleDisciplines].map(d=><button key={d} className={discipline===d?'active':''} onClick={()=>reset(d)}>
      {d?<Trade name={d}/>:<span>All rules</span>}<b>{rules.filter(r=>!d||r.discipline===d).length}</b>
    </button>)}</div></section>;
  return <ProjectShell {...props} menu={menu} variant=" settings-users rules-page" crumb="WPR Rules" context={shortcuts}>
    <main id="main-content">
      <div className="row spread"><h1>Settings</h1><div className="row">
        <button onClick={()=>show('cases')}>Validation cases</button>
        <button className="primary" disabled={!result.data} onClick={()=>show('teach')}><Icon k="plus"/>New rule</button>
      </div></div>
      <SettingsTabs active="rules" superAdmin={props.actor.isSuperAdmin}/>
      <div className="workflow-note"><strong>Drafting rules</strong> · Open a rule to check its latest version and validation results. Test new instructions before approval.</div>
      {props.error&&<p role="alert">{props.error}</p>}
      <section id="directory" aria-label="WPR Rules">
        <div className="table-toolbar" id="filters"><h2>WPR Rules <small id="count">{rows.length}</small></h2>
          <label id="lookup"><i><Icon k="search"/></i><input type="search" placeholder="Search rules or instructions" aria-label="Search rules or instructions" value={q} onChange={e=>{search(e.target.value);turn(0)}}/></label>
          <select aria-label="Discipline" value={discipline} onChange={e=>{filter(e.target.value);turn(0)}}><option value="">All disciplines</option>{ruleDisciplines.map(d=><option key={d}>{d}</option>)}</select>
          <select aria-label="Status" value={state} onChange={e=>{selectStatus(e.target.value);turn(0)}}><option value="">All statuses</option><option>Active</option><option>Draft</option></select>
        </div>
        <div id="scroll" ref={scroll}>
          <div className="rule-row rule-header">{['Rule name','Discipline','Version','Validation','Status','Updated'].map(t=><span key={t}>{t}</span>)}</div>
          <div id="records">
          {!result.data?<LoadState {...result}/>:!rows.length?<div className="empty-rules">
            {rules.length?<><p>No rules match these filters.</p><button onClick={()=>reset()}>Clear filters</button></>:<>
            <h2>No drafting rules yet</h2><p>Choose a teaching sheet and save a drafting instruction as a draft.</p>
            <p>Validation requires at least {minimumValidationCases} independent cases. Any drawing check over 2 mm blocks sign-off.</p>
            <button className="primary" onClick={()=>show('teach')}>Create first rule</button></>}
          </div>:rows.slice(start,start+20).map(r=>{
            const v=r.versions[0];
            return <button key={r.id} className="rule-row" onClick={()=>show('detail',r.id)}>
              <b>{r.title}</b><Trade name={r.discipline}/><span>{v?'v'+v.version:'—'}</span>
              <Progress discipline={r.discipline} version={v}/><Badge version={v}/>
              <span>{v?dateFormat.format(new Date(v.createdAt)):'—'}</span><Icon k="arrow"/>
            </button>
          })}
          </div>
          {rows.length===1&&rows[0]&&<RuleSummary rule={rows[0]} inspect={id=>show('detail',id)}/>}
        </div>
        <div id="pager"><small aria-live="polite">{rows.length?start+1:0}–{Math.min(rows.length,start+20)} of {rows.length} rules</small>
          <div className="row"><button aria-label="Previous page" disabled={!index} onClick={()=>turn(index-1)}>‹</button><b>{index+1} / {pages}</b><button aria-label="Next page" disabled={index+1>=pages} onClick={()=>turn(index+1)}>›</button></div>
        </div>
      </section>
      <dialog ref={modal} id="modal" aria-labelledby="rules-title" onCancel={e=>{if(form.busy)e.preventDefault()}} onClose={()=>setMode(undefined)}>
        <div className="row spread"><h2 id="rules-title">{mode==='cases'?'Validation cases':mode==='teach'?ruleId?'New version':'New rule':rule?.title??'Rule details'}</h2>
          <button className="plain" aria-label="Close" disabled={form.busy} onClick={()=>modal.current?.close()}><Icon k="x"/></button></div>
        {notice&&<p role="status">{notice}</p>}
        {mode==='cases'?<>
          {validationCases.data?<ValidationCases cases={validationCases.data.cases} reload={validationCases.reload}/>:<LoadState {...validationCases}/>}
          {rule&&<button onClick={()=>setMode('detail')}>Back to rule</button>}
        </>:!result.data?<LoadState {...result}/>:mode==='teach'?<>
          {rule&&<p>{rule.title} · {rule.discipline}</p>}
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
            setRule(savedRule);chooseVersion('');setMode('detail');reset();
            setSheet('');
            setNotice(`Draft version ${version} saved.`);
            result.reload();
            validationCases.reload();
          });
        }}>
          {!rule && <>
            <label>Rule name<input name="title" required maxLength={160} /></label>
            <label>Discipline<select name="discipline" required>
              {ruleDisciplines.map((discipline) => <option key={discipline}>{discipline}</option>)}
            </select></label>
          </>}
          <TeachingSheetPicker onSelect={setSheet} />
          <label>Drafting instruction<textarea defaultValue={version?.instruction} name="instruction" required maxLength={4000} rows={4} /></label>
          <div className="actions"><button className="primary" type="submit" disabled={form.busy || !sheetId}>Save draft version</button></div>
          {form.error && <p className="error" role="alert">{form.error}</p>}

        </form>
          <small>Draft versions require validation before use in AI Drafting.</small>
        </>:mode==='detail'&&rule&&version?<>
          <div className="rule-summary"><Trade name={rule.discipline}/><Badge version={version}/></div>
          <label>Version<select aria-label="Version" value={version.id} onChange={e=>chooseVersion(e.target.value)}>
            {rule.versions.map(v=><option key={v.id} value={v.id}>v{v.version} · {status(v)} · {dateFormat.format(new Date(v.createdAt))}</option>)}
          </select></label>
          <Instruction version={version}/>
          <div className="rule-summary"><b>Independent checks</b><Progress discipline={rule.discipline} version={version}/></div>
          <p className="rule-note">{active?'Version '+active.version+' is active.':'No version is active.'} Drafts require at least {minimumValidationCases} independent passing checks before activation. Any drawing check over 2 mm blocks sign-off.</p>
          <div className="actions"><button onClick={()=>setMode('cases')}>Validation cases</button><button className="primary" onClick={()=>{form.clearError();setNotice('');setSheet('');setMode('teach')}}>New version</button></div>
          {validationCases.data?<RuleValidationControls key={version.id} ruleId={rule.id} discipline={rule.discipline} version={version} cases={validationCases.data.cases} configured={result.data.available} refresh={result.reload}/>:<LoadState {...validationCases}/>}
        </>:null}
      </dialog>
    </main>
  </ProjectShell>
}
type Version=WprRuleView['versions'][number]|undefined;
const status=(v:Version)=>v?.active?'Active':'Draft';
function Badge({version}:{version:Version}){return <span className={'chip '+status(version)}>{status(version)}</span>}
function Trade({name}:{name:string}){
  return <span className="trade"><i style={{background:ink[name as keyof typeof ink]}}/>{name}</span>
}
function Progress({discipline,version}:{discipline:string;version:Version}){
  if(discipline!=='Plumbing')return <small>Unavailable</small>;
  const run=version?.validation;
  const n=new Set(run?.outcomes.filter(o=>o.passed).map(o=>o.caseId)).size;
  const total=Math.max(minimumValidationCases,run?.caseIds.length??0);
  return <span className="check-progress" title={run?.status??'No validation yet'}>
    <span className="track" aria-hidden="true">{Array.from({length:minimumValidationCases},(_,i)=><i key={i} className={i<n?'pass':''}/>)}</span>{n} / {total}
  </span>
}

function Instruction({version}:{version:NonNullable<Version>}){
  return <>
          <p style={{whiteSpace:'pre-wrap'}}>{version.instruction}</p>
          <a href={'/projects/'+version.source.projectId+'/plans?set='+version.source.planSetId+'&page='+version.source.page} target="_blank" rel="noreferrer">Teaching sheet · {version.source.label} ↗</a>
  </>
}
function RuleSummary({rule,inspect}:{rule:WprRuleView;inspect:(id:string)=>void}){
  const latest=rule.versions[0];
  if(!latest)return null;
  const active=rule.versions.find(v=>v.active);
  const run=latest.validation;
  return <section className="single-rule" aria-label="Latest rule details">
    <div><h2>Drafting instruction</h2><Instruction version={latest}/></div>
    <div><h2>Validation</h2>
      <p>{rule.discipline!=='Plumbing'?'Automated validation is available for plumbing only.':run?'Latest validation '+run.status+'.':'No validation recorded for this version.'} {active?'Version '+active.version+' is active.':'No version is active.'}</p>
      <small>Any drawing check over 2 mm blocks sign-off.</small>
    </div>
    <div className="rule-history"><b>{rule.versions.length} {rule.versions.length===1?'version':'versions'} · {dateFormat.format(new Date(latest.createdAt))}</b>
      <button onClick={()=>inspect(rule.id)}>View history <Icon k="arrow"/></button></div>
  </section>
}
