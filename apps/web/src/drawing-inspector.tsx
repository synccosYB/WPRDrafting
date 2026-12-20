import { useState } from 'react';
import { disciplines, drawingKinds, maxCoordinateMm } from '../../../src/domain/drawing.ts';
import type { DrawingObject, Underlay } from '../../../src/domain/revisions.ts';
import { worldToSheet, type Calibration, type Point } from '../../../src/domain/calibration.ts';
import { ink, translateObject } from './drawing-geometry.ts';

export type LayerSettings = { hidden: ReadonlySet<DrawingObject['discipline']>; marks: boolean; snap: boolean };

export function DrawingInspector({ calibration, objects, selected, choose, replace, remove, layers, setLayers, underlay, setUnderlay, disabled }: {
  calibration?: Calibration | null;
  objects: readonly DrawingObject[]; selected?: DrawingObject; choose: (id: string) => void;
  replace: (object: DrawingObject) => void; remove: () => void;
  layers: LayerSettings; setLayers: (layers: LayerSettings) => void; underlay: Underlay;
  setUnderlay: (underlay: Underlay) => void; disabled: boolean;
}) {
  const [tab, setTab] = useState<'objects' | 'layers'>('objects');
  const [expanded, setExpanded] = useState(true);
  return <div role="complementary" className="drawing-inspector" data-collapsed={!expanded} aria-label="Drawing properties">
    <div className="drawing-inspector-tabs" role="group" aria-label="Inspector views">
      <button type="button" className="secondary" aria-pressed={expanded && tab === 'objects'}
        onClick={() => { setTab('objects'); setExpanded(true); }}>Objects</button>
      <button type="button" className="secondary layer-switch" aria-pressed={expanded && tab === 'layers'}
        onClick={() => { setTab('layers'); setExpanded(true); }}>Layers</button>
      <button type="button" className="secondary inspector-toggle" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse' : 'Expand'}</button>
    </div>
    {expanded && <div className="drawing-inspector-body form-stack">
      {tab === 'objects' ? <>
        <label>Drawing object<select value={selected?.id ?? ''}
          onChange={(event) => choose(event.target.value)}>
          <option value="">Select an object ({objects.length})</option>
          {objects.map((object, index) => <option key={object.id} value={object.id}>
            {drawingKinds.find(([kind]) => kind === object.kind)?.[1]} {index + 1}{object.label ? ` · ${object.label}` : ''}
          </option>)}
        </select></label>
        {selected?.kind === 'fixture' && selected.points[0] && calibration?.status === 'confirmed' &&
          <SheetPosition point={selected.points[0]} calibration={calibration} />}
        {selected && <ObjectDetails key={JSON.stringify(selected)} object={selected} replace={replace} remove={remove} disabled={disabled} />}
      </> : <>
        <fieldset className="drawing-inspector-grid"><legend>Disciplines</legend>
          {disciplines.map((discipline) => <label className="inline" key={discipline}>
            <input type="checkbox" checked={!layers.hidden.has(discipline)} onChange={(event) => {
              const hidden = new Set(layers.hidden);
              if (event.target.checked) hidden.delete(discipline); else hidden.add(discipline);
              setLayers({ ...layers, hidden });
            }} />
            <span className="discipline-color" style={{ backgroundColor: ink[discipline] }} aria-hidden="true" />
            {discipline}
          </label>)}
        </fieldset>
        <fieldset disabled={disabled} className="form-stack">
          <legend>Plan underlay</legend>
          <label className="inline"><input type="checkbox" checked={underlay.visible}
            onChange={(event) => setUnderlay({ ...underlay, visible: event.target.checked })} />Show plan underlay</label>
          <OpacityControl key={underlay.opacity} value={underlay.opacity}
            change={(opacity) => setUnderlay({ ...underlay, opacity })} />
        </fieldset>
        <label className="inline"><input type="checkbox" checked={layers.marks}
          onChange={(event) => setLayers({ ...layers, marks: event.target.checked })} />Show change marks</label>
        <label className="inline"><input type="checkbox" checked={layers.snap}
          onChange={(event) => setLayers({ ...layers, snap: event.target.checked })} />Snap to plan lines and pipe ends</label>
      </>}
    </div>}
  </div>;
}

function OpacityControl({ value, change }: { value: number; change: (value: number) => void }) {
  const [percent, setPercent] = useState(Number((value * 100).toFixed(2)));
  const commit = (input: HTMLInputElement) => change(input.valueAsNumber / 100);
  return <label>Underlay opacity <span aria-hidden="true">{percent}%</span>
    <input type="range" min="0" max="100" step="0.01" value={percent} aria-label="Underlay opacity"
      onChange={(event) => setPercent(event.target.valueAsNumber)}
      onPointerUp={(event) => commit(event.currentTarget)} onKeyUp={(event) => commit(event.currentTarget)}
      onBlur={(event) => commit(event.currentTarget)} />
  </label>;
}

function ObjectDetails({ object, replace, remove, disabled }: {
  object: DrawingObject; replace: (object: DrawingObject) => void; remove: () => void; disabled: boolean;
}) {
  const [error, setError] = useState('');
  return <>
    <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const text = (key: string) => String(data.get(key) ?? '').trim() || undefined;
      const discipline = disciplines.find((choice) => choice === data.get('discipline')) ?? object.discipline;
      replace({ ...object, label: text('label'), material: text('material'), nominalSize: text('nominalSize'), discipline });
    }}>
      <fieldset className="drawing-inspector-grid" disabled={disabled}>
        <legend>Object details</legend>
        <label>Label<input name="label" maxLength={180} defaultValue={object.label} /></label>
        <label>Discipline<select name="discipline" defaultValue={object.discipline}>
          {disciplines.map((option) => <option key={option}>{option}</option>)}
        </select></label>
        <label>Material<input name="material" maxLength={80} defaultValue={object.material} /></label>
        <label>Nominal size<input name="nominalSize" maxLength={40} defaultValue={object.nominalSize} /></label>
        <button type="submit" className="secondary">Apply properties</button>
      </fieldset>
    </form>
    <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const delta: Point = { x: Number(data.get('x')), y: Number(data.get('y')) };
      const moved = translateObject(object, delta);
      if (moved.points.some(({ x, y }) => Math.abs(x) > maxCoordinateMm || Math.abs(y) > maxCoordinateMm)) {
        setError('That move would take the object outside the drawing limits.');
        return;
      }
      setError('');
      replace(moved);
    }}>
      <fieldset className="form-stack" disabled={disabled}>
        <legend>Move object</legend>
        <div className="drawing-fields">
          <label>Move X (mm)<input name="x" type="number" step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} defaultValue="0" required /></label>
          <label>Move Y (mm)<input name="y" type="number" step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} defaultValue="0" required /></label>
        </div>
        <button type="submit" className="secondary">Move by distance</button>
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
    <details><summary>World coordinates</summary>
      <ul className="drawing-coordinates">{object.points.map(({ x, y }, index) =>
        <li key={index}>X {x.toFixed(2)} · Y {y.toFixed(2)} mm</li>)}</ul>
    </details>
    <button type="button" className="secondary" disabled={disabled} onClick={remove}>Delete object</button>
  </>;
}

function SheetPosition({ point, calibration }: { point: Point; calibration: Calibration }) {
  const { x, y } = worldToSheet(point, calibration);
  return <small>PDF points from top left · X {x.toFixed(4)} · Y {y.toFixed(4)} · {calibration.scale.toFixed(5)} mm/pt · rotation {calibration.rotation} rad · Y sign {calibration.handedness}</small>;
}

