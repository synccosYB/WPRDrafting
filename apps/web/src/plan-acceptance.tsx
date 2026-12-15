import { useState } from 'react';
import { acceptanceToleranceMm, checkpointPasses, maximumAcceptanceChecks, minimumAcceptancePoints } from '../../../src/domain/plan-acceptance.ts';
import type { AcceptanceCheck, PlanAcceptance } from '../../../src/domain/plan-acceptance.ts';
import { useWrite } from './api.ts';

type Entry = { id: string; kind: AcceptanceCheck['kind']; values: string[] };

const fields = {
  point: ['Evidence reference', 'Plan X (pt)', 'Plan Y (pt)', 'Expected X (mm)', 'Expected Y (mm)'],
  distance: ['Evidence reference', 'Start X (pt)', 'Start Y (pt)', 'End X (pt)', 'End Y (pt)', 'Expected distance (mm)'],
};

function inputs(check: AcceptanceCheck) {
  const common = [check.reference, String(check.sheet.x), String(check.sheet.y)];
  return check.kind === 'point' ? [...common, String(check.expected.x), String(check.expected.y)] :
    [...common, String(check.end.x), String(check.end.y), String(check.expectedMm)];
}

function checkpoint({ kind, values }: Entry): AcceptanceCheck {
  const [x, y, otherX, otherY, distance] = values.slice(1).map(Number);
  const common = { reference: values[0]!, sheet: { x: x!, y: y! } };
  return kind === 'point' ? { ...common, kind, expected: { x: otherX!, y: otherY! } } :
    { ...common, kind, end: { x: otherX!, y: otherY! }, expectedMm: distance! };
}

export function AcceptancePanel({ acceptance, path, sheet, onEdit, refresh }: {
  acceptance: PlanAcceptance; path: string; sheet: string | null; onEdit: (editing: boolean) => void; refresh: () => void;
}) {
  const [entries, setEntries] = useState<Entry[]>();
  const write = useWrite();
  const savedPoints = acceptance.checks.filter(({ kind }) => kind === 'point').length;

  function edit() {
    setEntries(acceptance.checks.map((check) => ({ id: crypto.randomUUID(), kind: check.kind, values: inputs(check) })));
    onEdit(true);
  }
  function close() {
    setEntries(undefined);
    onEdit(false);
  }
  function add(kind: Entry['kind']) {
    const entry = { id: crypto.randomUUID(), kind, values: fields[kind].map(() => '') };
    setEntries((current) => [...(current ?? []), entry]);
  }

  return <section className="revision-review" aria-label="Plan acceptance">
    <header className="page-title">
      <h2>Plan acceptance{sheet ? ' · ' + sheet : ''}</h2>
      {acceptance.editable && !entries && <button type="button" className="secondary" onClick={edit}>
        {acceptance.checks.length ? 'Edit checks' : 'Record checks'}
      </button>}
    </header>
    <p>{savedPoints} recorded · {minimumAcceptancePoints} coordinate checkpoints required. Every saved check must be within {acceptanceToleranceMm} mm.</p>
    {!entries && acceptance.blocker && <p role="status">{acceptance.blocker}</p>}
    {!entries && !acceptance.blocker && <p role="status">Acceptance checks passed.</p>}
    {!entries && acceptance.checks.length > 0 && <table className="responsive-table" role="table">
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader">Evidence</th><th role="columnheader">Check</th>
        <th role="columnheader">Plan coordinates (pt)</th><th role="columnheader">Expected (mm)</th>
        <th role="columnheader">Error (mm)</th><th role="columnheader">Result</th>
      </tr></thead>
      <tbody role="rowgroup">{acceptance.checks.map((check, index) => {
        const failed = !checkpointPasses(check.errorMm);
        return <tr key={index} role="row">
          <td role="cell" className="primary-cell">{check.reference}</td>
          <td role="cell" data-label="Check">{check.kind === 'point' ? 'Coordinate' : 'Dimension'}</td>
          <td role="cell" data-label="Plan coordinates">{check.sheet.x}, {check.sheet.y}
            {check.kind === 'distance' && <> → {check.end.x}, {check.end.y}</>}</td>
          <td role="cell" data-label="Expected">{check.kind === 'point' ? `${check.expected.x}, ${check.expected.y}` : check.expectedMm}</td>
          <td role="cell" data-label="Error (mm)">{check.errorMm.toFixed(3)}</td>
          <td role="cell" data-label="Result">{failed ? 'Over tolerance' : 'Within tolerance'}</td>
        </tr>;
      })}</tbody>
    </table>}
    {entries && <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      void write.run(path, { baseVersion: acceptance.version, checks: entries.map(checkpoint) }, () => { close(); refresh(); });
    }}>
      <p>Use PDF points measured from the top-left of the sheet and expected coordinates from CAD or a survey in the drawing’s millimetre datum. Use different locations from the calibration controls. Written dimensions can supplement coordinate checkpoints.</p>
      {entries.map((entry, index) => <fieldset key={entry.id} className="acceptance-check" disabled={write.busy}>
        <legend>{entry.kind === 'point' ? 'Coordinate checkpoint' : 'Written dimension'} {index + 1}</legend>
        {fields[entry.kind].map((name, field) => <label className="form-field" key={name}>{name}
          <input type={field === 0 ? 'text' : 'number'} step={field === 0 ? undefined : 'any'} required
            maxLength={field === 0 ? 240 : undefined} value={entry.values[field]} onChange={(event) => {
              const value = event.target.value;
              setEntries(entries.map((row) => row.id === entry.id ? {
                ...row, values: row.values.map((old, i) => i === field ? value : old),
              } : row));
            }} />
        </label>)}
        <button type="button" className="secondary" onClick={() => setEntries(entries.filter(({ id }) => id !== entry.id))}>Remove check</button>
      </fieldset>)}
      <div className="actions">
        <button type="button" className="secondary" disabled={write.busy || entries.length >= maximumAcceptanceChecks} onClick={() => add('point')}>Add checkpoint</button>
        <button type="button" className="secondary" disabled={write.busy || entries.length >= maximumAcceptanceChecks} onClick={() => add('distance')}>Add dimension</button>
        <button type="submit" disabled={write.busy || (!entries.length && !acceptance.checks.length)}>Save checks</button>
        <button type="button" className="secondary" disabled={write.busy} onClick={close}>Cancel</button>
      </div>
      {write.error && <p className="error" role="alert">{write.error}</p>}
    </form>}
  </section>;
}
