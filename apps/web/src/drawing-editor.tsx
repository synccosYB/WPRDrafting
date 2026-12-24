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
import { api, useLoad, useWrite } from './api.ts';
import { DrawingCanvas } from './drawing-canvas.tsx';
import { editablePoint } from './drawing-geometry.ts';
import type { Mark, Tool } from './drawing-geometry.ts';
import { DrawingInspector, objectName } from './drawing-inspector.tsx';
import type { LayerSettings } from './drawing-inspector.tsx';
import { SanitaryRouting } from './sanitary-routing.tsx';
import { LoadState } from './projects.tsx';
import type { ProjectDetails } from './projects.tsx';
import { Wordmark } from './brand.tsx';
import { Icon } from './shell.tsx';
import { setupLink } from './progress.ts';
import './drawing-editor.css';

type History = { edits: Edit[]; redo: Edit[] };
const emptyHistory: History = { edits: [], redo: [] };
const emptyObjects: readonly DrawingObject[] = [];
const tools: readonly (readonly [Tool, string])[] = [['select', 'Select'], ['pan', 'Pan'], ...drawingKinds];
const toolIcons = { select: 'select', pan: 'hand', pipe: 'pipe', duct: 'duct', fixture: 'fixture', head: 'head', note: 'note' } as const;
type Tab = 'risers' | 'object' | 'ai' | 'layers';
const tabs: readonly (readonly [Tab, string])[] = [['risers', 'Risers'], ['object', 'Object'], ['ai', 'AI'], ['layers', 'Layers']];
type Assist = 'fixtures' | 'study' | 'routing';
const assists: readonly (readonly [Assist, string])[] = [['fixtures', 'Find fixtures'], ['study', 'Proposed plumbing'], ['routing', 'Sanitary routing']];
type Floors = ProjectDetails['floors'];
type Place = { project: ProjectDetails['project']; floors: Floors };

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

export function DrawingEditor({ projectId, floorId, sharedAnchor, ...place }: Place & { sharedAnchor: Point | null; projectId: string; floorId: string }) {
  const path = `/projects/${projectId}/floors/${floorId}`;
  const load = useLoad<DraftSession>(path + '/drawing');
  if (!load.data) return <main id="main-content"><LoadState {...load} /><a href={'/projects/' + projectId}>Back to the project</a></main>;
  return <Editor {...place} sharedAnchor={sharedAnchor} key={floorId} path={path} projectId={projectId} floorId={floorId} initial={load.data} reload={load.reload} />;
}

function PlanLineCanvas({ path, ...props }: Parameters<typeof DrawingCanvas>[0] & { path: string }) {
  const lines = useLoad<PlanLine[]>(path);
  return <DrawingCanvas {...props} lines={lines.data ?? props.lines} />;
}

function Editor({ project, floors, sharedAnchor,path, projectId, floorId, initial, reload }: Place & {
  sharedAnchor:Point|null;path: string; projectId: string; floorId: string; initial: DraftSession; reload: () => void;
}) {
  const riserWorkspace = useRiserWorkspace(projectId);
  const [tab, setTab] = useState<Tab>('object');
  const [assist, setAssist] = useState<Assist>('study');
  const [aiVisited, setAiVisited] = useState(false);
  const checklist = useRef<HTMLDialogElement>(null);
  const riserOpen = tab === 'risers';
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
  // A run follows the actual last segment, including inspector edits.
  const [lineStart, setAnchor] = useState<Point | string | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [selected, setSelected] = useState('');
  const [inspectorWidth, setInspectorWidth] = useState(340);
  const [layers, setLayers] = useState<LayerSettings>({ hidden: new Set(), marks: true, snap: true });
  const [feedback, setFeedback] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const aiOpen = tab === 'ai' && assist === 'fixtures';
  const routingOpen = tab === 'ai' && assist === 'routing';
  const [pickingRiser, setPickingRiser] = useState(false);
  const [riser, setRiser] = useState<Point | null>(null);
  const [studyOpen,setStudyOpen]=useState(true);
  const [measuring,measure]=useState(false);
  const [first,startMeasure]=useState<Point|null>(null);
  const [distance,readDistance]=useState<number|null>(null);
  const [picked,setPicked]=useState('');
  function inspectFixture(id:string){
    setPicked(id);
    setTab('ai');
    setAssist('study');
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

  // Setup opens separately so local work stays mounted. Never edit risers
  // against an old transform after a grid migration.
  const gridChanged=!!gridFloor && (gridFloor.calibrationId!==session.calibrationId ||
    gridFloor.mappingVersion!==session.mapping.version);
  const [gridError,setGridError]=useState('');
  useEffect(()=>{
    if(!riserOpen || !gridChanged || packageDraft || unsynced || stale || write.busy || autosave.busy)return;
    const controller=new AbortController();
    setRiserPick(undefined);
    setGridError('');
    void api<DraftSession>(path+'/drawing',{signal:controller.signal}).then(next=>{
      if(controller.signal.aborted)return;
      if(next.workingPackage || next.calibrationId!==gridFloor?.calibrationId ||
          next.mapping.version!==gridFloor?.mappingVersion){
        setGridError('Drawing changed. Review the latest drawing before placing risers.');
        return;
      }
      setPackageVersion(null);
      setSession(next);
      setFitRequest(n=>n+1);
    }).catch(()=>{if(!controller.signal.aborted)setGridError('Unable to refresh the aligned drawing.');});
    return ()=>controller.abort();
  },[riserOpen,gridChanged,gridFloor,packageDraft,unsynced,stale,write.busy,autosave.busy,path]);
  const riserPending=Boolean(gridFloor?.aligned&&riserState?.id&&riserState.id!==base?.riserDraftId&&(riserState.draft.layouts.some(row=>row.floorId===floorId)||base?.riserDraftId));
  const count = history.edits.length + Number(session.pendingCalibration) + Number(Boolean(session.pendingPlot)) + Number(riserPending);
  const draft = useMemo(() => history.edits.length ? buildRevision(base, session.mapping, {
    baseRevision: base?.number ?? 0, mappingVersion: session.mapping.version, edits: history.edits,
  }) : base, [base, history.edits, session.mapping]);
  const objects = draft?.objects ?? emptyObjects;
  const continuing = typeof lineStart === 'string';
  const anchor = continuing ? objects.find(o=>o.id===lineStart)?.points.at(-1) ?? null : lineStart;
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

  function showTab(next: Tab) {
    if (next === tab) return;
    if (next !== 'object' && tool==='pipe') chooseTool('select');
    if (next === 'risers') { measure(false); setAnchor(null); setTool('select'); riserWorkspace.reload(); }
    if (next === 'ai' && assist === 'fixtures') setAiVisited(true);
    setRiserPick(undefined);
    setPickingRiser(false);
    setTab(next);
    side.current?.scrollTo(0, 0);
  }

  function showAssist(next: Assist) {
    setRiserPick(undefined);
    setPickingRiser(false);
    measure(false);
    if (next === 'fixtures') setAiVisited(true);
    if (next !== 'routing') setRiser(null);
    setAssist(next);
  }

  function selectObject(id: string) {
    setSelected(id);
    if (id && !riserPick && !pickingRiser) setTab('object');
  }

  function chooseTool(next: Tool) {
    if (next !== 'pan') setTab('object');
    if (next !== 'select' && next !== 'pan') setSelected('');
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
    selectObject(object.id);
    side.current?.scrollTo(0, 0);
    setAnchor(kind==='pipe' ? object.id : null);
    setCursor(null);
  }

  function place(point: Point, start?: Point) {
    if (write.busy || tool === 'select' || tool === 'pan') return;
    if (!isLine(tool)) draw(tool, [point]);
    else if (anchor) draw(tool, [continuing ? anchor : start ?? anchor, point]);
    else {
      setAnchor(point);
      setCursor(null);
      setFeedback('');
    }
  }

  function replace(object: DrawingObject) {
    const previous = objects.find(({ id }) => id === object.id);
    if (previous && !sameObject(previous, object) && valid(object)) append({ type: 'replace', object });
  }

  function remove() {
    if (!active || write.busy) return;
    if (active.id===lineStart) setAnchor(null);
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
    if (!count || write.busy || autosave.busy || riserWorkspace.busy || stale || gridChanged || anchor || riserPick) return;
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
      if (tool==='pipe') { chooseTool('select'); return; }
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
    sanitaryPreview: routingOpen ? sanitaryPreview : studyOpen&&!layers.hidden.has('Plumbing') ? studyPreview : undefined, riser: routingOpen ? riser : undefined,
    tool: measuring || pickingRiser || riserPick ? 'fixture' as const : tool, frozen: write.busy || riserWorkspace.busy || (riserOpen && gridChanged),
    floorLocked:floorLocked||Boolean(riserPick),fitRequest,riserOverlay: gridChanged || layers.hidden.has('Plumbing')?undefined:riserLayout,
    riserDraft:riserState?.draft, inheritedRiserIds:riserState?.draft.rangeLinks.filter(link=>link.targetFloorId===floorId).map(link=>link.riserId), inheritedRisers: Boolean(riserLayout&&riserLayout.floorId!==floorId),
    selected, anchor:measuring?first:anchor, cursor, setCursor, select: selectObject, place: measuring&&!riserPick&&!pickingRiser?(p:Point,start?:Point)=>{
      if(first){const origin=start??first;readDistance(Math.hypot(p.x-origin.x,p.y-origin.y));startMeasure(null);}
      else{startMeasure(p);readDistance(null);}
    }:riserPick ? (point:Point)=>{setRiserPick(undefined);riserPick.apply(point);} : pickingRiser ? markRiser : place, move: replace,
  };
  const scaleReady = session.calibration?.status === 'confirmed' && session.source;
  const confirmed = scaleReady && base?.transform?.status === 'confirmed' && base.mappingVersion === session.mapping.version && !session.pendingCalibration;
  const here = floors.find((floor) => floor.id === floorId);
  const nextNumber = (base?.number ?? 0) + 1;
  const cannotSave = !count || write.busy || autosave.busy || riserWorkspace.busy || stale || gridChanged || Boolean(anchor) || Boolean(riserPick);
  const changes = count + (count === 1 ? ' change' : ' changes');
  const kept = !fingerprint ? count ? changes + ' to save' : base ? 'All changes saved' : 'Nothing drawn yet' :
    autosave.busy ? 'Keeping your draft…' : unsynced ? autosave.error ? 'Draft not kept, ' + changes : 'Keeping your draft…' :
      (persisted === reopenedFingerprint ? 'Draft reopened, ' : 'Draft kept, ') + changes;
  const cannotUndo = write.busy || (riserOpen ? Boolean(riserPick) || riserWorkspace.busy || !riserState?.canUndo : !history.edits.length);
  const cannotRedo = write.busy || (riserOpen ? Boolean(riserPick) || riserWorkspace.busy || !riserState?.canRedo : !history.redo.length);
  const placement = !pickingRiser && !riserPick && !measuring && tool !== 'select' && tool !== 'pan';
  const toolName = tools.find(([value]) => value === tool)?.[1].toLowerCase();
  const instruction = placement && isLine(tool)
    ? tool==='pipe' ? continuing ? 'Tap next bend or finish.' : anchor ? 'Tap the second endpoint.' : 'Tap the pipe start.'
    : anchor ? '2 of 2 · Tap the end point on the plan.' : '1 of 2 · Tap the start point on the plan.'
    : `Tap the plan to place ${active ? 'another' : 'a'} ${toolName}.`;
  const hint = riserPick ? '' : measuring ? distance !== null ? 'Measured ' + distance.toFixed(2) + ' mm, for reference only' : first ? 'Pick the end point' : 'Pick the start point' :
    tool === 'select' ? 'Click a line or symbol to edit it' : tool === 'pan' ? 'Drag to move the plan' :
      instruction;
  const floorUrl = (id: string) => `/projects/${projectId}/floors/${id}/draft`;
  return <section className="editor" onKeyDown={key} aria-label="Drafting workspace">
    <header className="editor-bar">
      <a className="editor-back" href={'/projects/' + projectId} aria-label={'Back to ' + project.name}><Icon k="left" /><Wordmark /></a>
      <div className="editor-title"><h1>{session.floorName}<span>, {session.projectName}</span></h1>
        <small>{here?.source?.sheetNumber && <span className="mono">{here.source.sheetNumber}</span>}<span>{base ? 'Revision ' + base.number : 'New drawing'}</span></small></div>
      <span className="editor-kept" role="status">{kept}</span>
      <div className="editor-history">
        <button type="button" disabled={cannotUndo} title={riserOpen ? 'Undo riser change' : 'Undo drawing change'} onClick={undo} aria-label="Undo"><Icon k="undo" /></button>
        <button type="button" disabled={cannotRedo} title={riserOpen ? 'Redo riser change' : 'Redo drawing change'} onClick={redo} aria-label="Redo"><Icon k="redo" /></button>
      </div>
      <nav className="editor-links" aria-label="This floor">
        <a href={here ? setupLink(projectId, here) : path + '/setup'}>Floor setup</a><a href={path + '/revisions'}>Revisions</a>
        <button type="button" onClick={() => checklist.current?.showModal()}>Checklist</button>
      </nav>
      <button type="button" className="editor-save" aria-label={write.busy ? undefined : 'Save revision ' + nextNumber} disabled={cannotSave} onClick={save}>
        {write.busy ? 'Saving…' : 'Save revision ' + nextNumber}</button>
    </header>
    <dialog className="planDialog" ref={checklist} aria-label="Before you send it for review">
      <button className="dismiss" aria-label="Close" onClick={() => checklist.current?.close()}>×</button>
      <h2>Before you send it for review</h2>
      <p>Check flagged fixtures, outlets and fittings. Proposed connections are suggestions only.</p>
      <p>Sign-off needs at least 3 independent checks. Any deviation over 2 mm blocks sign-off.</p>
      <div className="actions"><a href={path + '/setup?step=3'}>Check the scale</a><a className="button-link" href={path + '/draft'} target="_blank" rel="noreferrer">Open in a new window</a>
        <a className="button-link primary" href={path + '/revisions'}>Revisions and checks</a></div>
    </dialog>
    <div className="editor-alerts">
      {riserPick && <div className="picking" role="status"><span>{riserPick.message}</span><button onClick={()=>setRiserPick(undefined)}>Cancel placement</button></div>}
      {stale && <div className="error" role="alert">
        This kept draft uses an older revision or floor setup. Discard it to work on the current drawing.{' '}
        <button className="secondary" type="button" disabled={autosave.busy} onClick={() => {
          if (window.confirm('Discard the older draft?')) retryPackage();
        }}>Discard old draft</button>
      </div>}
      {autosave.error && <div className="error" role="alert">
        Your draft could not be kept. {autosave.error}{' '}
        {!stale && <button className="secondary" type="button" disabled={autosave.busy || write.busy} onClick={retryPackage}>Try again</button>}
      </div>}
      {write.error && <div className="error" role="alert">{write.error}{' '}
        <button className="secondary" type="button" disabled={write.busy} onClick={() => {
          if ((!history.edits.length && !anchor) || window.confirm('Reload the drawing? Edits made since the last autosave may be lost.')) reload();
        }}>Reload drawing</button></div>}
      {feedback && <p className="error" role="alert">{feedback}</p>}
      {savedMessage && <p className="sr-only" role="status">{savedMessage}</p>}
    </div>
    <main id="main-content" className="editor-work" style={{ '--panel-width': `${inspectorWidth}px` } as CSSProperties}>
      <div className="editor-rail" role="group" aria-label="Drawing tools">
        {tools.map(([value, title]) => <button type="button" key={value} aria-pressed={!measuring && !riserPick && !riserOpen && tool === value} disabled={write.busy} aria-label={title}
          onClick={() => chooseTool(value)}><Icon k={toolIcons[value]} /><span>{value === 'head' ? 'Head' : title}</span></button>)}
        <button type="button" aria-pressed={riserOpen} onClick={() => showTab('risers')}><Icon k="riser" /><span>Riser</span></button>
        <button type="button" aria-pressed={measuring} disabled={write.busy || !scaleReady} title={scaleReady ? undefined : 'Set the scale first'} onClick={() => { chooseTool('select'); measure(true); }}><Icon k="measure" /><span>Measure</span></button>
      </div>
      <section className="editor-canvas" aria-label="Drawing">
        {scaleReady ? <PlanLineCanvas {...canvasProps} path={`${path}/calibration-lines?mappingVersion=${session.mapping.version}`} /> : <DrawingCanvas {...canvasProps} />}
        {!scaleReady && !count && <div className="canvas-note"><h2>{here?.linkedSheet ? 'Finish the setup to see the plan here' : 'No sheet is linked to this floor'}</h2>
          <a className="button-link" href={here ? setupLink(projectId, here) : path + '/setup'}>{here?.linkedSheet ? 'Continue setup' : 'Link a sheet'}</a></div>}
        <nav className="floor-switch" aria-label="Floors">{[...floors].reverse().map((floor) => <a key={floor.id} href={floorUrl(floor.id)} aria-current={floor.id === floorId ? 'page' : undefined}>
          {floor.id === floorId ? session.floorName : floor.name}</a>)}</nav>
        <select className="floor-picker" aria-label="Current floor" value={floorId} onChange={(event) => { const target = event.target.value; event.target.value = floorId; window.location.assign(floorUrl(target)); }}>
          {floors.map((floor) => <option key={floor.id} value={floor.id}>{floor.id === floorId ? session.floorName : floor.name}</option>)}</select>
        <div ref={setDock} className="canvas-dock" />
        <div className="drawing-status" data-pipe={tool==="pipe" && Boolean(anchor)}>
          <span className="mono">{cursor ? `X ${cursor.x.toFixed(2)}  Y ${cursor.y.toFixed(2)} mm` : 'X –  Y – mm'}</span>
          <span aria-live="polite">{hint}</span>
          {tool==='pipe' && anchor && <button type="button" className="text pipe-finish" onClick={()=>chooseTool('select')}>{continuing?'Finish':'Cancel'}</button>}
          {sharedAnchor&&<button className="text" disabled={floorLocked||Boolean(riserPick)} onClick={()=>showSheet(n=>n+1)}>Full sheet</button>}
          <span className="scale-state">{session.pendingPlot ? 'New DWG plot, not saved yet' : riserPending ? 'Riser changes are saved with the next revision' : session.pendingCalibration ? 'New scale, not saved yet' : scaleReady ? 'Scale confirmed' : <a href={path + '/setup?step=3'}>Set the scale</a>}</span>
        </div>
      </section>
      <aside className="editor-panel" aria-label="Details">
        <div className="editor-tabs" role="group" aria-label="Details">{tabs.map(([value, title]) =>
          <button type="button" key={value} aria-pressed={tab === value} onClick={() => showTab(value)}>{title}</button>)}</div>
        <div className="editor-panel-body" ref={side}>
          {tab === 'risers' && <>
            <HeatingSystemControl projectId={projectId} readOnly/>
            {gridChanged ? <p role="status">{gridError || (packageDraft||stale||unsynced?'Alignment changed. Review pending drawing changes before reloading.':'Refreshing aligned drawing…')}</p> : riserState ? <RiserWorkspace setupPath={path+"/setup?step=3&grid=1"} key={riserWorkspace.historyEpoch} state={riserState} floorId={floorId} objects={base?.objects??emptyObjects} apply={riserWorkspace.apply} busy={riserWorkspace.busy} error={riserWorkspace.error} reload={riserWorkspace.reload} locked={floorLocked} setLocked={setFloorLocked}
              pick={(message,apply)=>{setTool('select');setAnchor(null);setPickingRiser(false);setRiserPick({message,apply});}} /> : <p>{riserWorkspace.error||'Loading risers…'}</p>}
            {gridFloor?.aligned&&<details><summary>Floor actions</summary><div className="actions"><button disabled={floorLocked} onClick={()=>setFitRequest(n=>n+1)}>Fit plan to screen</button>
              <button disabled={riserWorkspace.busy} onClick={()=>{if(window.confirm('Clear this floor’s riser working draft only? Saved drawing revisions remain unchanged.'))riserWorkspace.apply({type:'reset',floorId});}}>Start over</button></div></details>}
          </>}
          {tab === 'object' && <>
            {placement && <div className="drawing-placement">
              <div className="actions"><h2>New {toolName}</h2>
                <button type="button" className="text" onClick={() => chooseTool('select')}>{tool==='pipe' && continuing ? 'Finish run' : anchor ? 'Cancel line' : 'Done'}</button>
              </div>
              <div><strong>{instruction}</strong>
                <div className="subtle">{tool==='pipe' ? continuing ? 'Last segment selected. Each tap adds a connected segment. Escape finishes the run.' : 'Tap each bend in order. Drag to pan.' : anchor ? "Choose a different point to finish the line."  : active ? `${objectName(active, objects.indexOf(active))} selected. Choose Done to stop drawing.` : 'The completed object will be selected here.'}</div>
              </div>
              <label>Drawing discipline<select value={discipline}
                onChange={(event) => setDiscipline(disciplines.find((item) => item === event.target.value) ?? 'Plumbing')}>
                {disciplines.map((name) => <option key={name}>{name}</option>)}
              </select></label>
              <details><summary>Enter coordinates</summary>
                <form className="drawing-fields" onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  place(editablePoint({ x: Number(data.get('x')), y: Number(data.get('y')) }));
                }}>
                  <label>Place X (mm)<input name="x" type="number" required step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} /></label>
                  <label>Place Y (mm)<input name="y" type="number" required step="0.01" min={-maxCoordinateMm} max={maxCoordinateMm} /></label>
                  <button type="submit" disabled={write.busy}>Place point</button>
                </form>
              </details>
            </div>}
            {!objects.length && !placement && !measuring && !pickingRiser && <section aria-label="Drawing object" className="subtle"><strong>No objects placed yet.</strong> Choose a drawing tool, then tap the plan. Pipes and ducts need two points.</section>}
            {objects.length > 0 && <DrawingInspector tab="object" calibration={session.calibration} objects={objects} selected={active} choose={selectObject} replace={replace} remove={remove}
              layers={layers} setLayers={setLayers} underlay={underlay} setUnderlay={setUnderlay} disabled={write.busy} />}</>}
          {tab === 'layers' && <DrawingInspector tab="layers" calibration={session.calibration} objects={objects} selected={active} choose={selectObject} replace={replace} remove={remove}
            layers={layers} setLayers={setLayers} underlay={underlay} setUnderlay={setUnderlay} disabled={write.busy}>
            {confirmed && <label className="inline"><input type="checkbox" checked={studyOpen} onChange={(event) => setStudyOpen(event.target.checked)} />Show proposed plumbing</label>}
            <label className="panel-width">Panel width<input type="range" min="320" max="600" step="20"
              value={inspectorWidth} onChange={(event) => setInspectorWidth(event.target.valueAsNumber)} /></label>
          </DrawingInspector>}
          <div hidden={tab !== 'ai'} className="editor-assist">
            <div className="assist-switch" role="group" aria-label="Suggestions">{assists.map(([value, title]) =>
              <button type="button" key={value} aria-pressed={assist === value} onClick={() => showAssist(value)}>{title}</button>)}</div>
            {aiVisited && <div hidden={assist !== 'fixtures'}><AiDrafting existing={objects} path={path} session={session} busy={write.busy} staged={aiActive ? aiStage?.jobId ?? null : null}
              onStage={stageFixtures} setPreview={setAiPreview} /></div>}
            {!confirmed && assist !== 'fixtures' && <p className="subtle">Confirm the scale and save a revision to use this.</p>}
            {confirmed && <>
              {studyOpen && <div hidden={assist !== 'study'}><PlumbingProposal picked={picked} setPicked={inspectFixture} locate={locate} projectId={projectId} floor={session.floorName} preview={setStudyPreview}/></div>}
              {!studyOpen && assist === 'study' && <button type="button" onClick={() => setStudyOpen(true)}>Show proposed plumbing</button>}
              {routingOpen && <SanitaryRouting key={base.number} current={objects} saved={base.objects} source={scaleReady}
                calibration={base.transform!} riser={riser} picking={pickingRiser} disabled={write.busy}
                onPick={() => { setAnchor(null); setTool('select'); setPickingRiser(!pickingRiser); }}
                onRiser={markRiser} preview={setSanitaryPreview} onApply={applyRoutes} />}
            </>}
          </div>
        </div>
      </aside>
    </main>
  </section>;
}
