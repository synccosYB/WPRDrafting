import { useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { disciplines, drawingKinds, defaultUnderlay, isLine, maxCoordinateMm, maxDrawingEdits, maxDrawingObjects } from '../../../src/domain/drawing.ts';
import type { DraftSession, StagedFixtures } from '../../../src/domain/drawing.ts';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';
import { buildRevision } from '../../../src/domain/revisions.ts';
import type { DrawingObject, Edit, Revision, Underlay } from '../../../src/domain/revisions.ts';
import type { Point } from '../../../src/domain/calibration.ts';
import { AiDrafting } from './ai-drafting.tsx';
import { useLoad, useWrite } from './api.ts';
import { DrawingCanvas } from './drawing-canvas.tsx';
import { editablePoint } from './drawing-geometry.ts';
import type { Mark, Tool } from './drawing-geometry.ts';
import { DrawingInspector } from './drawing-inspector.tsx';
import type { LayerSettings } from './drawing-inspector.tsx';
import { SanitaryRouting } from './sanitary-routing.tsx';
import { LoadState } from './projects.tsx';
import { emptyDraft, recoverDraft, useWorkingDraft } from './working-draft.ts';

type History = { edits: Edit[]; redo: Edit[] };
const emptyHistory: History = { edits: emptyDraft.edits, redo: [] };
const emptyObjects: readonly DrawingObject[] = [];
const tools: readonly (readonly [Tool, string])[] = [['select', 'Select'], ['pan', 'Pan'], ...drawingKinds];

function sameObject(a: DrawingObject, b: DrawingObject) {
  return a.kind === b.kind && a.discipline === b.discipline && a.label === b.label &&
    a.material === b.material && a.nominalSize === b.nominalSize && a.points.length === b.points.length &&
    a.points.every((point, index) => point.x === b.points[index]?.x && point.y === b.points[index]?.y);
}

export function DrawingEditor({ projectId, floorId }: { projectId: string; floorId: string }) {
  const path = `/projects/${projectId}/floors/${floorId}`;
  const load = useLoad<DraftSession>(path + '/drawing');
  if (!load.data) return <LoadState {...load} />;
  return <Editor path={path} projectId={projectId} initial={load.data} reload={load.reload} />;
}

function PlanLineCanvas({ path, ...props }: Parameters<typeof DrawingCanvas>[0] & { path: string }) {
  const lines = useLoad<PlanLine[]>(path);
  return <DrawingCanvas {...props} lines={lines.data ?? props.lines} />;
}

function Editor({ path, projectId, initial, reload }: {
  path: string; projectId: string; initial: DraftSession; reload: () => void;
}) {
  const write = useWrite();
  const [session, setSession] = useState(initial);
  const recovered = recoverDraft(initial);
  const [history, setHistory] = useState<History>(() => ({ edits: recovered.edits, redo: [] }));
  const [tool, setTool] = useState<Tool>('select');
  const [discipline, setDiscipline] = useState<DrawingObject['discipline']>('Plumbing');
  const [anchor, setAnchor] = useState<Point | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [selected, setSelected] = useState('');
  const [inspectorWidth, setInspectorWidth] = useState(340);
  const [layers, setLayers] = useState<LayerSettings>({ hidden: new Set(), marks: true, snap: true });
  const [feedback, setFeedback] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [pickingRiser, setPickingRiser] = useState(false);
  const [riser, setRiser] = useState<Point | null>(null);
  const [sanitaryPreview, setSanitaryPreview] = useState<DrawingObject[]>([]);
  const [aiPreview, setAiPreview] = useState<DrawingObject[]>([]);
  const [aiStage, setAiStage] = useState<StagedFixtures | undefined>(recovered.aiStage);
  const draftContent = useMemo(() => ({
    edits: history.edits.length ? history.edits : emptyDraft.edits,
    aiStage: history.edits.length ? aiStage : undefined,
  }), [history.edits, aiStage]);
  const autosave = useWorkingDraft(path, session, draftContent, write.busy);
  const aiAddIds = new Set(history.edits.flatMap((edit) => edit.type === 'add' ? [edit.object.id] : []));
  const aiActive = aiStage?.edits.some(({ object }) => aiAddIds.has(object.id));

  const liveDraft = useRef({ session, saving: write.busy, aiActive });
  liveDraft.current = { session, saving: write.busy, aiActive };
  const base = session.revision;
  const count = history.edits.length + Number(session.pendingCalibration);
  const draft = useMemo(() => history.edits.length ? buildRevision(base, session.mapping, {
    baseRevision: base?.number ?? 0, mappingVersion: session.mapping.version, edits: history.edits,
  }) : base, [base, history.edits, session.mapping]);
  const objects = draft?.objects ?? emptyObjects;
  const visible = useMemo(() => objects.filter((object) => !layers.hidden.has(object.discipline)), [objects, layers.hidden]);
  const active = objects.find((object) => object.id === selected);
  const underlay = draft?.underlay ?? defaultUnderlay;
  const marks = useMemo(() => {
    if (!layers.marks || !history.edits.length) return [];
    const before = new Map((base?.objects ?? []).map((object) => [object.id, object]));
    const after = new Set(objects.map(({ id }) => id));
    const result: { kind: Mark; object: DrawingObject }[] = [];
    for (const object of objects) {
      const old = before.get(object.id);
      if (!old || !sameObject(old, object)) result.push({ kind: old ? 'changed' : 'added', object });
    }
    for (const [id, object] of before) {
      if (!after.has(id)) result.push({ kind: 'removed', object });
    }
    return result.filter(({ object }) => !layers.hidden.has(object.discipline));
  }, [base, history.edits.length, layers.hidden, layers.marks, objects]);

  function append(edit: Edit) {
    if (write.busy) return;
    setHistory((previous) => ({ edits: [...previous.edits, edit], redo: [] }));
    setFeedback('');
    setSavedMessage('');
  }

  function undo() {
    if (write.busy) return;
    setAnchor(null);
    setHistory((state) => {
      const edit = state.edits.at(-1);
      return edit ? { edits: state.edits.slice(0, -1), redo: [edit, ...state.redo] } : state;
    });
  }

  function redo() {
    if (write.busy) return;
    setAnchor(null);
    setHistory((state) => {
      const [edit, ...rest] = state.redo;
      return edit ? { edits: [...state.edits, edit], redo: rest } : state;
    });
  }

  function chooseTool(next: Tool) {
    setTool(next);
    setPickingRiser(false);
    setAnchor(null);
    setFeedback('');
    if (next === 'pipe') setDiscipline('Plumbing');
    if (next === 'duct') setDiscipline('Mechanical');
    if (next === 'head') setDiscipline('Sprinkler');
  }

  function valid(object: DrawingObject) {
    const first = object.points[0];
    if (object.points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) ||
        Math.abs(x) > maxCoordinateMm || Math.abs(y) > maxCoordinateMm)) {
      setFeedback('That position is outside the drawing limits.');
      return false;
    }
    if (isLine(object.kind) && first && !object.points.some((point) => point.x !== first.x || point.y !== first.y)) {
      setFeedback('Choose two different points for this line.');
      return false;
    }
    return true;
  }

  function draw(kind: DrawingObject['kind'], points: Point[]) {
    if (objects.length >= maxDrawingObjects) {
      setFeedback('This drawing has reached the object limit.');
      return;
    }
    const object = { id: crypto.randomUUID(), kind, discipline, points };
    if (!valid(object)) return;
    if (layers.hidden.has(discipline)) {
      const hidden = new Set(layers.hidden);
      hidden.delete(discipline);
      setLayers({ ...layers, hidden });
    }
    append({ type: 'add', object });
    setSelected(object.id);
    setAnchor(null);
  }

  function place(point: Point) {
    if (write.busy || tool === 'select' || tool === 'pan') return;
    if (!isLine(tool)) draw(tool, [point]);
    else if (anchor) draw(tool, [anchor, point]);
    else {
      setAnchor(point);
      setFeedback('');
    }
  }

  function replace(object: DrawingObject) {
    const previous = objects.find(({ id }) => id === object.id);
    if (previous && !sameObject(previous, object) && valid(object)) append({ type: 'replace', object });
  }

  function remove() {
    if (!active || write.busy) return;
    append({ type: 'delete', id: active.id });
    setSelected('');
  }

  function setUnderlay(value: Underlay) {
    if (value.visible !== underlay.visible || value.opacity !== underlay.opacity) append({ type: 'underlay', value });
  }

  function stageFixtures(stage: StagedFixtures) {
    if (liveDraft.current.saving || liveDraft.current.aiActive || liveDraft.current.session !== session) {
      setFeedback('The drawing changed while staging. Review the analysis again.');
      return false;
    }
    if (objects.length + stage.edits.length > maxDrawingObjects) {
      setFeedback('The accepted fixtures exceed the drawing object limit.');
      return false;
    }
    setAiStage(stage);
    setHistory((previous) => ({ edits: [...previous.edits, ...stage.edits], redo: [] }));
    setFeedback('');
    setSavedMessage('');
    return true;
  }

  function applyRoutes(routes: DrawingObject[]) {
    if (write.busy || objects.length + routes.length > maxDrawingObjects ||
        history.edits.length + routes.length > maxDrawingEdits) {
      setFeedback('Could not add routes. Save other pending edits or reduce the number of routes.');
      return false;
    }
    if (!routes.every(valid)) return false;
    setHistory((previous) => ({ edits: [...previous.edits, ...routes.map((object) => ({ type: 'add' as const, object }))], redo: [] }));
    if (layers.hidden.has('Plumbing')) {
      const hidden = new Set(layers.hidden);
      hidden.delete('Plumbing');
      setLayers({ ...layers, hidden });
    }
    setFeedback('');
    setSavedMessage('');
    return true;
  }

  function markRiser(point: Point) {
    setRiser(point);
    setPickingRiser(false);
  }

  function save() {
    if (!count || write.busy || autosave.syncing || autosave.stale || anchor) return;
    const review = aiActive && aiStage ? {
      jobId: aiStage.jobId, review: {
        ...aiStage.review,
        fixtures: aiStage.review.fixtures.map((choice, index) => {
          if (!choice.type) return choice;
          const ordinal = aiStage.review.fixtures.slice(0, index).filter((item) => item.type).length;
          const staged = aiStage.edits[ordinal];
          return staged && aiAddIds.has(staged.object.id) ? choice : { ...choice, type: null };
        }),
      },
    } : undefined;
    void write.run<{ revision: Revision }>(path + '/revisions', {
      baseRevision: base?.number ?? 0, mappingVersion: session.mapping.version,
      setupCalibrationId: session.calibrationId, edits: history.edits, aiReview: review,
      workingDraftVersion: autosave.version ?? undefined,
    }, ({ revision }) => {
      setSession({ ...session, revision, pendingCalibration: false, calibration: revision.transform, workingDraft: undefined });
      autosave.revisionSaved();
      setHistory(emptyHistory);
      setAiStage(undefined);
      setSavedMessage(`Revision ${revision.number} saved.`);
    });
  }

  function key(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)) return;
    if (event.key === 'Escape') {
      setPickingRiser(false);
      setAnchor(null);
      setFeedback('');
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    if (event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
    if (event.key.toLowerCase() === 's') { event.preventDefault(); save(); }
  }

  const canvasProps = {
    session, objects: visible, marks, underlay, proposals: aiOpen ? aiPreview : undefined, lines: [], snap: layers.snap,
    sanitaryPreview: routingOpen ? sanitaryPreview : undefined, riser: routingOpen ? riser : undefined,
    tool: pickingRiser ? 'fixture' as const : tool, frozen: write.busy,
    selected, anchor, cursor, setCursor, select: setSelected, place: pickingRiser ? markRiser : place, move: replace,
  };
  const scaleReady = session.calibration?.status === 'confirmed' && session.source;
  return <section className="drawing-page" onKeyDown={key} aria-label="Drafting workspace">
    <header className="page-title drawing-heading">
      <div><h1>{session.floorName}</h1><p className="page-subtitle">{session.projectName} · {base ? `Revision ${base.number}` : 'New drawing'}</p></div>
      <nav className="actions" aria-label="Drawing navigation">
        <a href={`/projects/${projectId}`} aria-label="Project overview">Project</a>
        <a href={path + '/setup'}>Floor setup</a>
        <a href={path + '/revisions'}>Revisions</a>
        <a href={path + '/draft'} target="_blank" rel="noreferrer" aria-label="Open in new window">New window</a>
      </nav>
    </header>
    <div className="drawing-toolbar">
      <div className="drawing-tools" role="group" aria-label="Drawing tools">
        <div className="drawing-tool-buttons">
          {tools.map(([value, title]) => <button type="button" key={value} className="secondary"
            aria-pressed={tool === value} disabled={write.busy} onClick={() => chooseTool(value)}>{title}</button>)}
        </div>
        <select className="drawing-tool-picker" aria-label="Drawing tool" value={tool} disabled={write.busy}
          onChange={(event) => {
            const choice = tools.find(([value]) => value === event.target.value);
            if (choice) chooseTool(choice[0]);
          }}>
          {tools.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </select>
        <button type="button" className="secondary" disabled={!history.edits.length || write.busy} onClick={undo}>Undo</button>
        <button type="button" className="secondary" disabled={!history.redo.length || write.busy} onClick={redo}>Redo</button>
      </div>
      <button type="button" className="drawing-save" disabled={!count || write.busy || autosave.syncing || autosave.stale || Boolean(anchor)}
        onClick={save}>{write.busy ? 'Saving…' : `Save revision${count ? ` (${count})` : ''}`}</button>
    </div>
    {write.error && <div className="error drawing-feedback" role="alert">{write.error}{' '}
      <button className="secondary" type="button" disabled={write.busy} onClick={() => {
        if ((!history.edits.length && !anchor) || window.confirm('Discard unsaved edits and reload the latest revision?')) reload();
      }}>Reload drawing</button></div>}
    {autosave.stale && <div className="error drawing-feedback" role="alert">
      An older working draft uses a different revision or floor setup. It cannot be applied to this drawing safely.{' '}
      <button type="button" className="secondary" disabled={autosave.syncing} onClick={autosave.discard}>Discard older working draft</button>
    </div>}
    {autosave.error && !write.error && <div className="error drawing-feedback" role="alert">Autosave failed. {autosave.error}{' '}
      <button type="button" className="secondary" onClick={autosave.stale ? autosave.discard : autosave.retry}>Retry autosave</button>
    </div>}
    {feedback && <p className="error drawing-feedback" role="alert">{feedback}</p>}
    {savedMessage && <p className="sr-only" role="status">{savedMessage}</p>}
    <div className="drawing-layout" style={{ '--drawing-inspector-width': `${inspectorWidth}px` } as CSSProperties}>
      <div className="drawing-workarea">
        {scaleReady ? <PlanLineCanvas {...canvasProps} path={`${path}/calibration-lines?mappingVersion=${session.mapping.version}`} /> : <DrawingCanvas {...canvasProps} />}
        <div className="drawing-status">
          <span>{cursor ? `X ${cursor.x.toFixed(2)} · Y ${cursor.y.toFixed(2)} mm` : 'World coordinates in mm'}</span>
          <span>{session.pendingCalibration ? 'Calibration pending save' : scaleReady ? 'Calibrated' : <a href={path + '/setup'}>Unconfirmed calibration</a>}</span>
          <span>{count} pending {count === 1 ? 'change' : 'changes'}</span>
          {!autosave.stale && (history.edits.length > 0 || autosave.dirty) && <span role="status">
            {autosave.error ? 'Draft unsaved' : autosave.dirty ? 'Autosaving draft…' : 'Draft autosaved'}
          </span>}
        </div>
        {!pickingRiser && tool !== 'select' && tool !== 'pan' && <div className="drawing-placement">
          <label>Drawing discipline<select value={discipline}
            onChange={(event) => setDiscipline(disciplines.find((item) => item === event.target.value) ?? 'Plumbing')}>
            {disciplines.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <span>{isLine(tool) ? anchor ? 'Pick the end point.' : 'Pick the start point.' : 'Pick a position on the drawing.'}</span>
          {anchor && <button type="button" className="secondary" onClick={() => setAnchor(null)}>Cancel line</button>}
          <details><summary>Enter coordinates</summary>
            <form className="drawing-fields" onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              place(editablePoint({ x: Number(data.get('x')), y: Number(data.get('y')) }));
            }}>
              <label>Place X (mm)<input name="x" type="number" required step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} /></label>
              <label>Place Y (mm)<input name="y" type="number" required step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} /></label>
              <button type="submit" className="secondary" disabled={write.busy}>Place point</button>
            </form>
          </details>
        </div>}
      </div>
      <div className="drawing-side">
        <button type="button" className="secondary drawing-ai-toggle" aria-expanded={aiOpen} onClick={() => setAiOpen(!aiOpen)}>AI drafting</button>
        {aiOpen && <AiDrafting path={path} session={session} busy={write.busy} staged={aiActive ? aiStage?.jobId ?? null : null}
          onStage={stageFixtures} setPreview={setAiPreview} />}
        {scaleReady && base?.transform?.status === 'confirmed' && base.mappingVersion === session.mapping.version &&
          !session.pendingCalibration && <>
          <button type="button" className="secondary drawing-ai-toggle" aria-expanded={routingOpen}
            onClick={() => {
              setRoutingOpen(!routingOpen);
              setPickingRiser(false);
              if (routingOpen) setRiser(null);
            }}>Sanitary routing</button>
          {routingOpen && <SanitaryRouting key={base.number} current={objects} saved={base.objects} source={scaleReady}
            calibration={base.transform} riser={riser} picking={pickingRiser} disabled={write.busy}
            onPick={() => { setAnchor(null); setTool('select'); setPickingRiser(!pickingRiser); }}
            onRiser={markRiser} preview={setSanitaryPreview} onApply={applyRoutes} />}
        </>}
        <DrawingInspector objects={objects} selected={active} choose={setSelected} replace={replace} remove={remove}
          layers={layers} setLayers={setLayers} underlay={underlay} setUnderlay={setUnderlay} disabled={write.busy} />
        <label className="drawing-inspector-width inline">Panel width<input type="range" min="320" max="600" step="20"
          value={inspectorWidth} onChange={(event) => setInspectorWidth(event.target.valueAsNumber)} /></label>
      </div>
    </div>
  </section>;
}
