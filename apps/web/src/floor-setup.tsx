import { useState } from 'react';
import type { SheetEvidence } from '../../../src/domain/plan-sheets.ts';
import { floorFields } from '../../../src/domain/floor-setup.ts';
import type { CalibrationSource, FloorDecisions, FloorField, FloorSuggestions } from '../../../src/domain/floor-setup.ts';
import { useLoad, useWrite } from './api.ts';
import { GridAlignment } from './grid-alignment.tsx';
import { FloorCalibration } from './floor-calibration.tsx';
import type { SavedCalibration } from './floor-calibration.tsx';
import { LoadState } from './projects.tsx';

type Setup = {
  floor: { id: string; name: string; sourcePageId: string | null; mappingVersion: number };
  sheets: { id: string; label: string; purpose: string; linkedFloors: { id: string; name: string }[] }[];
  source: (CalibrationSource & { imageUrl: string }) | null;
  details: { decisions: FloorDecisions | null; suggestions: FloorSuggestions; evidenceAvailable: boolean };
  calibration: SavedCalibration | null;
};
type Step = 'Sheet' | 'Floor details' | 'Calibration';
const steps: Step[] = ['Sheet', 'Floor details', 'Calibration'];

export function FloorSetup({ projectId, floorId }: { projectId: string; floorId: string }) {
  const path = `/projects/${projectId}/floors/${floorId}`;
  const state = useLoad<Setup>(path + '/setup');
  const [step, setStep] = useState<Step>('Sheet');
  if (!state.data) return <LoadState {...state} />;
  const setup = state.data;
  const active = setup.source ? step : 'Sheet';
  return <>
    <header className="page-title">
      <div><h1>{setup.details.decisions?.floorName.value ?? setup.floor.name}</h1><p className="page-subtitle">Floor setup</p></div>
      <div className="actions">
        <a className="secondary-link" href={`/projects/${projectId}`}>Back to project</a>
        <a className="primary-link" href={path + '/draft'}>Open drawing</a>
      </div>
    </header>
    <nav className="actions setup-steps" aria-label="Floor setup steps">
      {steps.map((label, index) => <button className={active === label ? '' : 'secondary'} type="button" key={label}
        aria-current={active === label ? 'step' : undefined} disabled={!setup.source && index > 0}
        onClick={() => setStep(label)}>{index + 1}. {label}</button>)}
    </nav>
    {active === 'Sheet' ? <SheetStep key={setup.floor.mappingVersion} setup={setup} path={path}
      onSaved={(linked) => { setStep(linked ? 'Floor details' : 'Sheet'); state.reload(); }}
      next={() => setStep('Floor details')} /> :
      active === 'Floor details' ? <DetailsStep setup={setup} path={path} next={() => { setStep('Calibration'); state.reload(); }} /> :
        setup.source && <>{(!setup.calibration || setup.calibration.gridEvidence) && <GridAlignment path={path} version={setup.floor.mappingVersion} source={setup.source} evidence={setup.calibration?.gridEvidence ?? null} reload={state.reload} />}<FloorCalibration path={path} version={setup.floor.mappingVersion}
          source={setup.source} scale={setup.details.decisions?.scale.value ?? setup.details.suggestions.scale?.value}
          saved={setup.calibration} reload={state.reload} /></>}
  </>;
}

function SheetStep({ setup, path, next, onSaved }: {
  setup: Setup; path: string; next: () => void; onSaved: (linked: boolean) => void;
}) {
  const [selection, setSelection] = useState(setup.floor.sourcePageId ?? '');
  const write = useWrite();
  const current = setup.floor.sourcePageId;
  const picked = setup.sheets.find(({ id }) => id === selection);
  const linked = picked?.linkedFloors.filter(({ id }) => id !== setup.floor.id) ?? [];
  const assigned = linked.length === 1 ? linked[0] : undefined;
  const canShare = linked.length > 0 && picked?.purpose === 'floor_plan';
  const notice = 'Saved drawing geometry and revision history stay in place. Floor details and calibration will need to be reviewed again.';
  function save(sheetId: string | null, share = false) {
    const confirmation = share ? `Use this same source sheet on this floor as well? ${notice} The other floors are unchanged.` : assigned && sheetId ? `Move this sheet from ${assigned.name} to this floor? ${notice} This also removes the sheet from ${assigned.name}.`
      : current ? `${sheetId ? 'Change' : 'Unlink'} the plan sheet? ${notice}` : '';
    if (confirmation && !window.confirm(confirmation)) return;
    void write.run(path + '/page', {
      sourcePageId: sheetId, mappingVersion: setup.floor.mappingVersion,
      ...(share && sheetId ? { shareSource: true } : assigned && sheetId ? { moveFromFloorId: assigned.id } : {}),
    }, () => onSaved(Boolean(sheetId)));
  }
  return <section className="panel setup-panel form-stack">
    <h2>Plan sheet</h2>
    <label>Reviewed sheet<select value={selection} disabled={write.busy} onChange={(event) => setSelection(event.target.value)}>
      <option value="">Select a reviewed sheet</option>
      {setup.sheets.map((sheet) => <option value={sheet.id} key={sheet.id}>{sheet.label}
        {sheet.linkedFloors.some(({ id }) => id !== setup.floor.id) ? ` (linked to ${sheet.linkedFloors.filter(({ id }) => id !== setup.floor.id).map(({ name }) => name).join(', ')})` : ''}</option>)}
    </select></label>
    {!setup.sheets.length && <p>Review a PDF sheet in <a href={path.split('/floors/')[0] + '/plans'}>Plan Sets</a> to link it here.</p>}
    {write.error && <p className="error" role="alert">{write.error}</p>}
    <div className="actions">
      {current && <button type="button" className="secondary" disabled={write.busy} onClick={() => save(null)}>Unlink sheet</button>}
      {current && selection === current
        ? <button type="button" onClick={next}>Continue to floor details</button>
        : <>
          {canShare && <button type="button" disabled={write.busy} onClick={() => save(selection, true)}>Share sheet with this floor</button>}
          {linked.length <= 1 && <button type="button" disabled={!selection || write.busy} onClick={() => save(selection)}>
            {assigned ? 'Move it to this floor' : current ? 'Change sheet' : 'Link sheet'}</button>}
        </>}
    </div>
  </section>;
}

function DetailsStep({ setup, path, next }: { setup: Setup; path: string; next: () => void }) {
  const [decisions, setDecisions] = useState<Partial<FloorDecisions>>(setup.details.decisions ?? {});
  const [show, setShow] = useState<FloorField>();
  const write = useWrite();
  const { suggestions } = setup.details;
  const selectedEvidence = show ? suggestions[show]?.evidence : undefined;
  return <section className="panel setup-panel">
    <h2>Floor details</h2>
    {!setup.details.evidenceAvailable && <p>Plan evidence is temporarily unavailable. Enter a correction or keep each detail unknown.</p>}
    <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      void write.run(path + '/details', { mappingVersion: setup.floor.mappingVersion, decisions }, next);
    }}>
      {floorFields.map(([key, label, max]) => {
        const hint = suggestions[key];
        const decision = decisions[key];
        return <fieldset key={key} className="setup-detail">
          <legend>{label}</legend>
          {hint ? <p>Read from plan: <strong>{hint.value}</strong>{' '}
            <button type="button" className="evidence-button" aria-expanded={show === key}
              onClick={() => setShow(show === key ? undefined : key)}>{show === key ? 'Hide evidence' : 'Show evidence'}</button>
          </p> : <p className="subtle">What does the plan specify for {label.toLowerCase()}?</p>}
          {show === key && setup.source && selectedEvidence &&
            <EvidenceCrop source={setup.source} evidence={selectedEvidence} />}
          <select aria-label={`${label} decision`} value={decision?.choice ?? ''} required onChange={(event) => {
            const choice = event.target.value;
            const value = choice === 'confirmed' && hint ? { choice, value: hint.value } as const :
              choice === 'corrected' ? { choice, value: hint?.value ?? '' } as const :
                choice === 'unknown' ? { choice, value: null } as const : undefined;
            setDecisions({ ...decisions, [key]: value });
          }}>
            <option value="">Choose an answer</option>
            {hint && <option value="confirmed">Confirm plan value</option>}
            <option value="corrected">Correct or enter value</option>
            <option value="unknown">Keep unknown</option>
          </select>
          {decision?.choice === 'corrected' && <label>Corrected {label.toLowerCase()}
            <input required maxLength={max} value={decision.value} onChange={(event) =>
              setDecisions({ ...decisions, [key]: { choice: 'corrected', value: event.target.value } })} />
          </label>}
        </fieldset>;
      })}
      {write.error && <p className="error" role="alert">{write.error}</p>}
      <div className="actions"><button disabled={write.busy}>Confirm floor details</button></div>
    </form>
  </section>;
}


function EvidenceCrop({ source, evidence }: { source: NonNullable<Setup['source']>; evidence: SheetEvidence }) {
  const [left, top, width, height] = evidence.box;
  const x = Math.max(0, left - 0.025);
  const y = Math.max(0, top - 0.012);
  const cropWidth = Math.min(1 - x, Math.max(0.22, width + 0.05));
  const cropHeight = Math.min(1 - y, Math.max(0.045, height + 0.024));
  return <figure className="setup-evidence">
    <div className="setup-evidence-crop" style={{ aspectRatio: cropWidth * source.widthPoints / (cropHeight * source.heightPoints) }}>
      <img src={source.imageUrl} alt={`Highlighted title block on plan page ${evidence.page}`} style={{
        width: 100 / cropWidth + '%', left: -100 * x / cropWidth + '%', top: -100 * y / cropHeight + '%',
      }} />
      <span className="sheet-evidence-box" style={{
        left: 100 * (left - x) / cropWidth + '%', top: 100 * (top - y) / cropHeight + '%',
        width: 100 * width / cropWidth + '%', height: 100 * height / cropHeight + '%',
      }} />
    </div>
    <figcaption>Page {evidence.page} · {evidence.text}</figcaption>
  </figure>;
}
