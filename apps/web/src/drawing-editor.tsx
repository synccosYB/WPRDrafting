import { PlumbingProposal } from './plumbing-study.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { disciplines, drawingKinds, defaultUnderlay, isLine, maxCoordinateMm, maxDrawingEdits, maxDrawingObjects } from '../../../src/domain/drawing.ts';
import type { DrawingPackage, DraftSession, StagedFixtures } from '../../../src/domain/drawing.ts';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';
import { buildRevision } from '../../../src/domain/revisions.ts';
import type { DrawingObject, Edit, Revision, Underlay } from '../../../src/domain/revisions.ts';
import type { Point } from '../../../src/domain/calibration.ts';
import { effectiveLayout } from '../../../src/domain/risers.ts';
import { RiserWorkspace, useRiserWorkspace } from './riser-workspace.tsx';
import { HeatingSystemControl } from './heating-system.tsx';
import { AiDrafting } from './ai-drafting.tsx';
import { useLoad, useWrite } from './api.ts';
import { DrawingCanvas } from './drawing-canvas.tsx';
import { editablePoint } from './drawing-geometry.ts';
import type { Mark, Tool } from './drawing-geometry.ts';
import { DrawingInspector } from './drawing-inspector.tsx';
import type { LayerSettings } from './drawing-inspector.tsx';
import { SanitaryRouting } from './sanitary-routing.tsx';
import { LoadState } from './projects.tsx';

type History = { edits: Edit[]; redo: Edit[] };
const emptyHistory: History = { edits: [], redo: [] };
const emptyObjects: readonly DrawingObject[] = [];
const tools: readonly (readonly [Tool, string])[] = [['select', 'Select'], ['pan', 'Pan'], ...drawingKinds];

function packageFingerprint(drawing: DrawingPackage | null) {
  if (!drawing) return '';
  const { baseRevision, mappingVersion, setupCalibrationId, edits, redo, aiStage } = drawing;
  return JSON.stringify({ baseRevision, mappingVersion, setupCalibrationId, edits, redo, aiStage });
}

function sameObject(a: DrawingObject, b: DrawingObject) {
  return a.kind === b.kind && a.discipline === b.discipline && a.label === b.label &&
    a.material === b.material && a.nominalSize === b.nominalSize && a.points.length === b.points.length &&
    a.points.every((point, index) => point.x === b.points[index]?.x && point.y === b.points[index]?.y);
}

export function DrawingEditor({ projectId, floorId, sharedAnchor,onFloorName }: {sharedAnchor:Point|null; onFloorName:(name:string)=>void; projectId: string; floorId: string }) {
  const path = `/projects/${projectId}/floors/${floorId}`;
  const load = useLoad<DraftSession>(path + '/drawing');
  const name=load.data?.floorName;
  useEffect(()=>{if(name)onFloorName(name)},[name,onFloorName]);
  if (!load.data) return <LoadState {...load} />;
  return <Editor sharedAnchor={sharedAnchor} key={floorId} path={path} projectId={projectId} floorId={floorId} initial={load.data} reload={load.reload} />;
}

function PlanLineCanvas({ path, ...props }: Parameters<typeof DrawingCanvas>[0] & { path: string }) {
  const lines = useLoad<PlanLine[]>(path);
  return <DrawingCanvas {...props} lines={lines.data ?? props.lines} />;
}

function Editor({ sharedAnchor,path, projectId, floorId, initial, reload }: {
  sharedAnchor:Point|null;path: string; projectId: string; floorId: string; initial: DraftSession; reload: () => void;
}) {
  const riserWorkspace = useRiserWorkspace(projectId);
  const [riserOpen,setRiserOpen]=useState(false);
  const [floorLocked,setFloorLocked]=useState(false);
  const [riserPick,setRiserPick]=useState<{message:string;apply:(point:Point)=>void}>();
  const riserState=riserWorkspace.state;
  const gridFloor=riserState?.floors.find(f=>f.id===floorId);
  const riserLayout=gridFloor?.aligned && riserState?effectiveLayout(riserState.draft,floorId):undefined;
  const [dock,setDock]=useState<HTMLDivElement|null>(null);
  const side=useRef<HTMLDivElement>(null);
  const [sheetRequest,showSheet]=useState(0);
  const [fitRequest,setFitRequest]=useState(0);
  const write = useWrite();
  const autosave = useWrite();
  const { workingPackage } = initial;
  const reopened = workingPackage?.drawing;
  const compatible = reopened && reopened.baseRevision === (initial.revision?.number ?? 0) &&
    reopened.mappingVersion === initial.mapping.version && reopened.setupCalibrationId === initial.calibrationId;
  const [stale, setStale] = useState(Boolean(reopened && !compatible));
  const [packageVersion, setPackageVersion] = useState(workingPackage?.version ?? null);
  const reopenedFingerprint = useMemo(() => compatible ? packageFingerprint(reopened) : '', [compatible, reopened]);
  const [persisted, setPersisted] = useState(reopenedFingerprint);
  const [session, setSession] = useState(initial);
  const [history, setHistory] = useState<History>(compatible ? { edits: reopened.edits, redo: reopened.redo } : emptyHistory);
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
  const [studyOpen,setStudyOpen]=useState(true);
  const [measuring,measure]=useState(false);
  const [first,startMeasure]=useState<Point|null>(null);
  const [distance,readDistance]=useState<number|null>(null);
  const [picked,setPicked]=useState('');
  function inspectFixture(id:string){
    setPicked(id);
    requestAnimationFrame(()=>side.current?.querySelector('.fixture-data')?.scrollIntoView({block:'nearest'}));
  }
  const [target,locate]=useState<Point|null>(null);
  const [studyPreview,setStudyPreview]=useState<DrawingObject[]>([]);
  const [sanitaryPreview, setSanitaryPreview] = useState<DrawingObject[]>([]);
  const [aiPreview, setAiPreview] = useState<DrawingObject[]>([]);
  const [aiStage, setAiStage] = useState<StagedFixtures | undefined>(compatible ? reopened.aiStage : undefined);
  const aiAddIds = new Set(history.edits.flatMap((edit) => edit.type === 'add' ? [edit.object.id] : []));
  const aiActive = aiStage?.edits.some(({ object }) => aiAddIds.has(object.id));

  const liveDraft = useRef({ session, saving: write.busy, aiActive });
  liveDraft.current = { session, saving: write.busy, aiActive };
  const base = session.revision;
  const packageDraft = useMemo<DrawingPackage | null>(() => history.edits.length || history.redo.length ? {
    baseRevision: base?.number ?? 0, mappingVersion: session.mapping.version,
    setupCalibrationId: session.calibrationId, edits: history.edits, redo: history.redo, aiStage,
  } : null, [aiStage, base?.number, history, session.calibrationId, session.mapping.version]);
  const fingerprint = useMemo(() => packageFingerprint(packageDraft), [packageDraft]);
  const unsynced = fingerprint !== persisted;
  const autosavePath = path + '/drawing/package';
  const savePackage = useRef(autosave.run);
  savePackage.current = autosave.run;

  useEffect(() => {
    if (!unsynced || stale || write.busy || autosave.busy || autosave.error) return;
    const timer = window.setTimeout(() => {
      void savePackage.current<{ version: string | null }>(autosavePath, {
        expectedVersion: packageVersion, drawing: fingerprint ? JSON.parse(fingerprint) : null,
      }, ({ version }) => {
        setPackageVersion(version);
        setPersisted(fingerprint);
      });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [autosave.busy, autosave.error, autosavePath, fingerprint, packageVersion, stale, unsynced, write.busy]);

  function retryPackage() {
    const drawing = stale ? null : packageDraft;
    void autosave.run<{ version: string | null }>(autosavePath, { expectedVersion: packageVersion, drawing }, ({ version }) => {
      setPackageVersion(version);
      setPersisted(packageFingerprint(drawing));
      setStale(false);
    });
  }

  const riserPending=Boolean(gridFloor?.aligned&&riserState?.id&&riserState.id!==base?.riserDraftId&&(riserState.draft.layouts.some(row=>row.floorId===floorId)||base?.riserDraftId));
  const count = history.edits.length + Number(session.pendingCalibration) + Number(Boolean(session.pendingPlot)) + Number(riserPending);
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

  useEffect(() => {
    if (!unsynced) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsynced]);

  function append(edit: Edit) {
    if (write.busy) return;
    setHistory((previous) => ({ edits: [...previous.edits, edit], redo: [] }));
    setFeedback('');
    setSavedMessage('');
  }

  function undo() {
    if (riserOpen) { if(!riserPick&&!write.busy&&riserState?.canUndo&&!riserWorkspace.busy) riserWorkspace.apply({type:'undo'}); return; }
    if (write.busy) return;
    setAnchor(null);
    setHistory((state) => {
      const edit = state.edits.at(-1);
      return edit ? { edits: state.edits.slice(0, -1), redo: [edit, ...state.redo] } : state;
    });
  }

  function redo() {
    if (riserOpen) { if(!riserPick&&!write.busy&&riserState?.canRedo&&!riserWorkspace.busy) riserWorkspace.apply({type:'redo'}); return; }
    if (write.busy) return;
    setAnchor(null);
    setHistory((state) => {
      const [edit, ...rest] = state.redo;
      return edit ? { edits: [...state.edits, edit], redo: rest } : state;
    });
  }

  function chooseTool(next: Tool) {
    setRiserOpen(false);
    setTool(next);measure(false);startMeasure(null);readDistance(null);
    side.current?.scrollTo(0,0);
    setRiserPick(undefined);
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
    if (!count || write.busy || autosave.busy || riserWorkspace.busy || stale || anchor || riserPick) return;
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
      setupCalibrationId: session.calibrationId, plotVersionId: session.plotVersionId, packageVersion, edits: history.edits, aiReview: review,
      riserDraftId:riserPending?riserState?.id??undefined:undefined,
    }, ({ revision }) => {
      setSession({ ...session, revision, pendingCalibration: false, pendingPlot: false, calibration: revision.transform });
      setHistory(emptyHistory);
      setPackageVersion(null);
      setPersisted('');
      autosave.clearError();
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
      setRiserPick(undefined);
      setAnchor(null);
      setFeedback('');
      return;
    }
    if (!riserOpen && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); remove(); }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    if (event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
    if (event.key.toLowerCase() === 's') { event.preventDefault(); save(); }
  }

  const canvasProps = {
    sheetRequest,sharedAnchor,dock,target,picked,inspectFixture,session, objects: visible, marks, underlay, proposals: aiOpen ? aiPreview : undefined, lines: [], snap: layers.snap,
    sanitaryPreview: studyOpen&&!layers.hidden.has('Plumbing') ? studyPreview : routingOpen ? sanitaryPreview : undefined, riser: routingOpen ? riser : undefined,
    tool: measuring || pickingRiser || riserPick ? 'fixture' as const : tool, frozen: write.busy || riserWorkspace.busy,
    floorLocked:floorLocked||Boolean(riserPick),fitRequest,riserOverlay: layers.hidden.has('Plumbing')?undefined:riserLayout,
    riserDraft:riserState?.draft, inheritedRiserIds:riserState?.draft.rangeLinks.filter(link=>link.targetFloorId===floorId).map(link=>link.riserId), inheritedRisers: Boolean(riserLayout&&riserLayout.floorId!==floorId),
    selected, anchor:measuring?first:anchor, cursor, setCursor, select: setSelected, place: measuring&&!riserPick&&!pickingRiser?(p:Point)=>{
      if(first){readDistance(Math.hypot(p.x-first.x,p.y-first.y));startMeasure(null);}
      else{startMeasure(p);readDistance(null);}
    }:riserPick ? (point:Point)=>{setRiserPick(undefined);riserPick.apply(point);} : pickingRiser ? markRiser : place, move: replace,
  };
  const scaleReady = session.calibration?.status === 'confirmed' && session.source;
  return <section className="drawing-page" onKeyDown={key} aria-label="Drafting workspace">
    {riserPick && <div className="drawing-feedback actions riser-point-picking" role="status"><span>{riserPick.message}</span><button className="secondary" onClick={()=>setRiserPick(undefined)}>Cancel placement</button></div>}

    {stale && <div className="error drawing-feedback" role="alert">
      This autosaved package uses an older revision or floor setup. Discard it to work on the current drawing.{' '}
      <button className="secondary" type="button" disabled={autosave.busy} onClick={() => {
        if (window.confirm('Discard the older autosaved drawing package?')) retryPackage();
      }}>Discard old package</button>
    </div>}
    {autosave.error && <div className="error drawing-feedback" role="alert">
      Autosave failed. {autosave.error}{' '}
      {!stale && <button className="secondary" type="button" disabled={autosave.busy || write.busy} onClick={retryPackage}>Retry autosave</button>}
    </div>}
    {write.error && <div className="error drawing-feedback" role="alert">{write.error}{' '}
      <button className="secondary" type="button" disabled={write.busy} onClick={() => {
        if ((!history.edits.length && !anchor) || window.confirm('Reload the drawing? Edits made since the last autosave may be lost.')) reload();
      }}>Reload drawing</button></div>}
    {feedback && <p className="error drawing-feedback" role="alert">{feedback}</p>}
    {savedMessage && <p className="sr-only" role="status">{savedMessage}</p>}
    <div className="drawing-layout" style={{ '--drawing-inspector-width': `${inspectorWidth}px` } as CSSProperties}>
      <div className="drawing-workarea">    <div className="viewer-toolbar drawing-toolbar">
      <div className="drawing-tools" role="group" aria-label="Drawing tools">
        <select className="drawing-tool-picker" aria-label="Drawing tool" value={measuring?"measure":tool} disabled={write.busy}
          onChange={(event) => {
            if(event.target.value==='measure'){chooseTool('select');measure(true);return;}
            const choice = tools.find(([value]) => value === event.target.value);
            if (choice) chooseTool(choice[0]);
          }}>
          {tools.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
          <option value="measure" disabled={!scaleReady}>Measure</option>
        </select>
        <button type="button" className="secondary" disabled={write.busy || (riserOpen?Boolean(riserPick)||riserWorkspace.busy||!riserState?.canUndo:!history.edits.length)} title={riserOpen?'Undo project riser edit':'Undo drawing edit'} onClick={undo} aria-label="Undo">↶</button>
        <button type="button" className="secondary" disabled={write.busy || (riserOpen?Boolean(riserPick)||riserWorkspace.busy||!riserState?.canRedo:!history.redo.length)} title={riserOpen?'Redo project riser edit':'Redo drawing edit'} onClick={redo} aria-label="Redo">↷</button>
      </div>
      <div ref={setDock} className="editor-dock">
        <button type="button" onClick={()=>{
          const btn=side.current?.querySelector<HTMLButtonElement>('.layer-switch');
          btn?.click();btn?.closest('.drawing-inspector')?.scrollIntoView({block:'start'});
        }}>Layers</button>
      </div>
    </div>
        {scaleReady ? <PlanLineCanvas {...canvasProps} path={`${path}/calibration-lines?mappingVersion=${session.mapping.version}`} /> : <DrawingCanvas {...canvasProps} />}
        <div className="drawing-status">
          <span>{cursor ? `X ${cursor.x.toFixed(2)} · Y ${cursor.y.toFixed(2)} mm` : 'World coordinates in mm'}</span>
          {measuring&&<b>{distance!==null?'Measured '+distance.toFixed(2)+' mm · reference only':first?'Pick end point':'Pick start point'}</b>}
          <span>{session.pendingCalibration ? 'Calibration pending save' : scaleReady ? 'Calibrated' : <a href={path + '/setup'}>Unconfirmed calibration</a>}</span>
          {Boolean(fingerprint) && <span role="status">{autosave.busy ? 'Autosaving drawing…' :
            !unsynced ? persisted === reopenedFingerprint ? 'Autosaved drawing reopened' : 'Draft autosaved' : 'Draft edits pending autosave'}</span>}
          {session.pendingPlot && <span>Updated DWG plot pending save</span>}
          {riserPending&&<span>Riser draft pending revision</span>}
          {sharedAnchor&&<button className="plain" disabled={floorLocked||Boolean(riserPick)} onClick={()=>showSheet(n=>n+1)}>Full sheet</button>}
          <span>{count} pending {count === 1 ? 'change' : 'changes'}</span>
        </div>
      </div>
      <div className="drawing-side" ref={side}>
        <div className="inspect-title"><h2>Inspector</h2><span className="chip warning">{base?'R'+base.number+' · ':''}Draft</span></div>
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
        {scaleReady && base?.transform?.status === 'confirmed' && base.mappingVersion === session.mapping.version &&
          !session.pendingCalibration && <>
          {studyOpen&&<PlumbingProposal picked={picked} setPicked={inspectFixture} locate={locate} projectId={projectId} floor={session.floorName} preview={setStudyPreview}/>}
          <button type="button" className="secondary drawing-ai-toggle" aria-expanded={routingOpen}
            onClick={() => {
              setRiserPick(undefined);
              measure(false);setStudyOpen(false);setRoutingOpen(!routingOpen);
              setPickingRiser(false);
              if (routingOpen) setRiser(null);
            }}>Sanitary routing</button>
          <button type="button" className="secondary drawing-ai-toggle" aria-expanded={studyOpen}
            onClick={()=>{setStudyOpen(!studyOpen);setRoutingOpen(false);setPickingRiser(false);}}>Proposed plumbing</button>

        </>}
      <button type="button" className="drawing-save" disabled={!count || write.busy || autosave.busy || riserWorkspace.busy || stale || Boolean(anchor) || Boolean(riserPick)}
        onClick={save}>{write.busy ? 'Saving…' : `Save revision${count ? ` (${count})` : ''}`}</button>
        <small>{session.projectName} · {base ? "Revision "+base.number : "New drawing"}</small>
        <div className="editor-links"><a href={path+'/revisions'}>Revisions</a><a href={path+'/draft'} target="_blank" rel="noreferrer">New window</a></div>
        <HeatingSystemControl projectId={projectId} readOnly/>

        <button type="button" className="secondary drawing-ai-toggle" aria-expanded={riserOpen} onClick={()=>{measure(false);setRiserOpen(!riserOpen);setRiserPick(undefined);if(!riserOpen)riserWorkspace.reload();}}>Risers &amp; fixtures</button>
        {riserOpen && (riserState ? <RiserWorkspace key={riserWorkspace.historyEpoch} state={riserState} floorId={floorId} objects={base?.objects??emptyObjects} apply={riserWorkspace.apply} busy={riserWorkspace.busy} error={riserWorkspace.error} reload={riserWorkspace.reload} locked={floorLocked} setLocked={setFloorLocked} close={()=>{setRiserOpen(false);setRiserPick(undefined);}} pick={(message,apply)=>{setTool('select');setAnchor(null);setPickingRiser(false);setRiserPick({message,apply});}} /> : <p>{riserWorkspace.error||'Loading risers…'}</p>)}
        <button type="button" className="secondary drawing-ai-toggle" aria-expanded={aiOpen} onClick={() => setAiOpen(!aiOpen)}>AI drafting</button>
        {aiOpen && <AiDrafting path={path} session={session} busy={write.busy} staged={aiActive ? aiStage?.jobId ?? null : null}
          onStage={stageFixtures} setPreview={setAiPreview} />}
        {scaleReady && base?.transform?.status === 'confirmed' && base.mappingVersion === session.mapping.version &&
          !session.pendingCalibration && <>
          {routingOpen && <SanitaryRouting key={base.number} current={objects} saved={base.objects} source={scaleReady}
            calibration={base.transform} riser={riser} picking={pickingRiser} disabled={write.busy}
            onPick={() => { setAnchor(null); setTool('select'); setPickingRiser(!pickingRiser); }}
            onRiser={markRiser} preview={setSanitaryPreview} onApply={applyRoutes} />}
        </>}
        <DrawingInspector calibration={session.calibration} objects={objects} selected={active} choose={setSelected} replace={replace} remove={remove}
          layers={layers} setLayers={setLayers} underlay={underlay} setUnderlay={setUnderlay} disabled={write.busy} />
        {gridFloor?.aligned&&<details><summary>Floor actions</summary><button disabled={floorLocked} onClick={()=>setFitRequest(n=>n+1)}>Fit plan to screen</button>
        <button disabled={riserWorkspace.busy} onClick={()=>{if(window.confirm('Clear this floor’s riser working draft only? Saved drawing revisions remain unchanged.'))riserWorkspace.apply({type:'reset',floorId});}}>Start over</button></details>}
        <label className="drawing-inspector-width inline">Panel width<input type="range" min="320" max="600" step="20"
          value={inspectorWidth} onChange={(event) => setInspectorWidth(event.target.valueAsNumber)} /></label>
      </div>
    </div>
  </section>;
}
