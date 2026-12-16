import { useEffect, useMemo, useState } from 'react';
import type { Calibration, Point } from '../../../src/domain/calibration.ts';
import { maxCoordinateMm, maxDrawingPoints } from '../../../src/domain/drawing.ts';
import type { CalibrationSource } from '../../../src/domain/floor-setup.ts';
import type { DrawingObject } from '../../../src/domain/revisions.ts';
import { onRoutingSheet, preliminaryBends, samePoint, sanitaryPath } from '../../../src/domain/sanitary-routing.ts';
import { editablePoint } from './drawing-geometry.ts';

type Proposal = { fixture: DrawingObject; id: string; bends: Point[]; reviewed: boolean };
type Props = {
  current: readonly DrawingObject[]; saved: readonly DrawingObject[];
  source: CalibrationSource; calibration: Calibration;
  riser: Point | null; picking: boolean; disabled: boolean;
  onPick: () => void; onRiser: (point: Point) => void;
  preview: (objects: DrawingObject[]) => void; onApply: (objects: DrawingObject[]) => boolean;
};

function available(fixture: DrawingObject, positions: ReadonlyMap<string, DrawingObject>) {
  const live = positions.get(fixture.id);
  return live?.kind === 'fixture' && live.discipline === 'Plumbing' && live.points[0] && fixture.points[0] &&
    samePoint(live.points[0], fixture.points[0]);
}

export function SanitaryRouting({ current, saved, source, calibration, riser, picking, disabled,
  onPick, onRiser, preview, onApply }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [notice, setNotice] = useState('');
  const fixtures = saved.filter((object) => object.kind === 'fixture' && object.discipline === 'Plumbing');
  const positions = useMemo(() => new Map(current.map((object) => [object.id, object])), [current]);
  const riserOnSheet = riser && onRoutingSheet(riser, source, calibration);
  const routes = useMemo(() => riser ? proposals.map((proposal) => {
    const { fixture, id, bends } = proposal;
    const result = sanitaryPath(fixture.points[0]!, riser, bends, source, calibration);
    const issue = !available(fixture, positions) ? 'The saved fixture has moved or was removed. Save the drawing and start again.' : result.issue;
    const object: DrawingObject = {
      id, kind: 'pipe', discipline: 'Plumbing', label: 'PRELIMINARY sanitary', points: result.points,
    };
    return { proposal, object, issue };
  }) : [], [proposals, riser, source, calibration, positions]);
  useEffect(() => {
    preview(routes.filter(({ issue }) => !issue).map(({ object }) => object));
  }, [preview, routes]);
  useEffect(() => () => preview([]), [preview]);

  function revise(id: string, bends: Point[]) {
    setProposals((previous) => previous.map((route) => route.id === id ? { ...route, bends, reviewed: false } : route));
  }

  return <section className="panel sanitary-routing" aria-label="Sanitary routing">
    <h2>Preliminary sanitary routing</h2>
    <p>Confirm the saved fixtures and mark the sanitary riser on this floor.</p>
    <button type="button" className="secondary" aria-pressed={picking} disabled={disabled || proposals.length > 0}
      onClick={onPick}>{picking ? 'Cancel riser pick' : 'Mark riser on drawing'}</button>
    {picking && <p role="status">Pick the connection point on the drawing.</p>}
    {riser && <p>Riser X {riser.x.toFixed(2)}, Y {riser.y.toFixed(2)} mm</p>}
    <details key={riser ? 'marked' : 'empty'}>
      <summary>Enter riser coordinates</summary>
      <form className="drawing-fields" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        onRiser(editablePoint({ x: Number(data.get('x')), y: Number(data.get('y')) }));
      }}>
        <label>Riser X (mm)<input name="x" type="number" step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} required defaultValue={riser?.x} /></label>
        <label>Riser Y (mm)<input name="y" type="number" step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} required defaultValue={riser?.y} /></label>
        <button type="submit" className="secondary" disabled={disabled || proposals.length > 0}>Set riser</button>
      </form>
    </details>
    {riser && !riserOnSheet && <p role="alert">Mark a riser inside the calibrated sheet.</p>}
    {fixtures.length ? <fieldset disabled={disabled || proposals.length > 0}>
      <legend>Confirm fixtures for routing</legend>
      {fixtures.map((fixture, i) => {
        const canUse = available(fixture, positions);
        return <label className="inline" key={fixture.id}>
          <input type="checkbox" disabled={!canUse} checked={selected.includes(fixture.id) && Boolean(canUse)}
            onChange={(event) => setSelected(event.target.checked ? [...selected, fixture.id] : selected.filter((id) => id !== fixture.id))} />
          {fixture.label || `Fixture ${i + 1}`}{!canUse && ' (changed since last save)'}
        </label>;
      })}
    </fieldset> : <p>Save at least one plumbing fixture before routing.</p>}
    {proposals.length === 0 && <button type="button" disabled={disabled || picking || !riserOnSheet ||
      !fixtures.some((fixture) => selected.includes(fixture.id) && available(fixture, positions))} onClick={() => {
      if (!riser) return;
      setNotice('');
      setProposals(fixtures.filter((fixture) => selected.includes(fixture.id) && available(fixture, positions)).map((fixture) => ({
        fixture, id: crypto.randomUUID(), bends: preliminaryBends(fixture.points[0]!, riser, 'x'), reviewed: false,
      })));
    }}>Propose routes</button>}
    {routes.length > 0 && <>
      <p><strong>Needs review.</strong> Verify the riser connection, elevations and slope, pipe size, fitting layout, and clearance.
        Crossings or overlapping branches do not establish a connection.</p>
      {routes.map(({ proposal, object, issue }) => <fieldset key={proposal.id} disabled={disabled}>
        <legend>{proposal.fixture.label || `Fixture ${fixtures.indexOf(proposal.fixture) + 1}`}</legend>
        {issue && <p role="alert">{issue}</p>}
        <p>{object.points.length - 1} segments · Preliminary</p>
        <div className="actions">
          <button type="button" className="secondary" disabled={!riser}
            onClick={() => { if (riser) revise(proposal.id, preliminaryBends(object.points[0]!, riser, 'x')); }}>X first</button>
          <button type="button" className="secondary" disabled={!riser}
            onClick={() => { if (riser) revise(proposal.id, preliminaryBends(object.points[0]!, riser, 'y')); }}>Y first</button>
          <button type="button" className="secondary" disabled={object.points.length >= maxDrawingPoints}
            onClick={() => {
              const last = object.points.at(-2)!;
              const end = object.points.at(-1)!;
              revise(proposal.id, [...proposal.bends, editablePoint({ x: (last.x + end.x) / 2, y: (last.y + end.y) / 2 })]);
            }}>Add bend</button>
        </div>
        {proposal.bends.map((point, index) => <div className="drawing-fields" key={index}>
          {(['x', 'y'] as const).map((axis) => <label key={axis}>Bend {index + 1} {axis.toUpperCase()} (mm)
            <input type="number" step="0.01" value={Number.isFinite(point[axis]) ? point[axis] : ''}
              onChange={(event) => {
                const raw = event.target.valueAsNumber;
                const value = Number.isFinite(raw) && Math.abs(raw) <= maxCoordinateMm ? Math.round(raw * 100) / 100 : NaN;
                revise(proposal.id, proposal.bends.map((bend, i) => i === index ? { ...bend, [axis]: value } : bend));
              }} />
          </label>)}
          <button type="button" className="secondary"
            onClick={() => revise(proposal.id, proposal.bends.filter((_, i) => i !== index))}>Remove bend {index + 1}</button>
        </div>)}
        <label className="inline"><input type="checkbox" checked={proposal.reviewed} disabled={Boolean(issue)}
          onChange={(event) => setProposals(proposals.map((item) => item.id === proposal.id ?
            { ...item, reviewed: event.target.checked } : item))} /> Reviewed as preliminary</label>
        <button type="button" className="secondary"
          onClick={() => setProposals(proposals.filter(({ id }) => id !== proposal.id))}>Discard route</button>
      </fieldset>)}
      <div className="actions">
        <button type="button" disabled={disabled || routes.some(({ issue, proposal }) => issue || !proposal.reviewed)} onClick={() => {
          if (onApply(routes.map(({ object }) => object))) {
            setProposals([]);
            setSelected([]);
            setNotice('Routes added as pending edits. Save the revision to keep them.');
          }
        }}>Apply reviewed routes</button>
        <button type="button" className="secondary" disabled={disabled} onClick={() => {
          setProposals([]);
          setNotice('Route proposals discarded.');
        }}>Discard all routes</button>
      </div>
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
