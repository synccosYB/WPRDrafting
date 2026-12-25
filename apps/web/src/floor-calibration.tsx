import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { MouseEvent } from 'react';
import { sheetToWorld } from '../../../src/domain/calibration.ts';
import type { GridEvidence } from '../../../src/domain/grid-alignment.ts';
import type { Calibration, Point } from '../../../src/domain/calibration.ts';
import { floorCalibrationTransform, verifyFloorCalibration } from '../../../src/domain/floor-setup.ts';
import type { CalibrationCheck, CalibrationSource, FloorCalibrationDraft, FloorCalibrationInput } from '../../../src/domain/floor-setup.ts';
import { snapToPlanLine } from '../../../src/domain/plan-lines.ts';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';
import { useLoad, useWrite } from './api.ts';

export type SavedCalibration = { id?:number; inputs: FloorCalibrationInput; verification: CalibrationCheck; gridEvidence?: GridEvidence | null };
type SheetPoint = 'A' | 'B' | 'C';
type PointInput = { x: string; y: string };
const blank = { x: '', y: '' };

function readPoint({ x, y }: PointInput): Point | null {
  if (!x.trim() || !y.trim() || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return null;
  return { x: Number(x), y: Number(y) };
}

function pointInput(point?: Point, precision?: number): PointInput {
  if (!point) return blank;
  return precision === undefined ? { x: String(point.x), y: String(point.y) } :
    { x: point.x.toFixed(precision), y: point.y.toFixed(precision) };
}

function Coordinates({ label, units, value, change }: {
  label: string; units: string; value: PointInput; change: (point: PointInput) => void;
}) {
  return <fieldset className="setup-coordinates"><legend>{label} ({units})</legend>
    <label>X<input aria-label={`${label} X`} type="number" step="any" value={value.x}
      onChange={(event) => change({ ...value, x: event.target.value })} /></label>
    <label>Y<input aria-label={`${label} Y`} type="number" step="any" value={value.y}
      onChange={(event) => change({ ...value, y: event.target.value })} /></label>
  </fieldset>;
}

export function FloorCalibration({ path, version, source, scale, saved, reload, plan, dwg }: {
  dwg?: FloorCalibrationInput | null;
  plan: HTMLElement | null; path: string; version: number; source: CalibrationSource & { imageUrl: string };
  scale?: string | null; saved: SavedCalibration | null; reload: () => void;
}) {
  const prior = saved?.inputs;
  const [method, setMethod] = useState<FloorCalibrationInput['method']>(prior?.method ?? 'printed');
  const [scaleText, setScale] = useState(prior?.method === 'printed' ? prior.scaleText : scale ?? '');
  const [distance, setDistance] = useState(prior?.method === 'distance' ? String(prior.distanceMm) : '');
  const [points, setPoints] = useState<Record<SheetPoint, PointInput>>({
    A: pointInput(prior?.sheetAnchor),
    B: pointInput(prior?.method === 'distance' ? prior.sheetEnd : undefined),
    C: pointInput(prior?.check.sheet),
  });
  const [origin, setOrigin] = useState(pointInput(prior?.worldAnchor ?? { x: 0, y: 0 }));
  const [expected, setExpected] = useState(pointInput(prior?.check.expected));
  const [orientation, setOrientation] = useState({ degrees: String(prior?.rotationDegrees ?? 0), handedness: prior?.handedness ?? -1 });
  const [pick, setPick] = useState<SheetPoint>('A');
  const linework = useLoad<PlanLine[]>(`${path}/calibration-lines?mappingVersion=${version}`);
  const [snap, setSnap] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [imageError, setImageError] = useState(false);
  const write = useWrite();
  const pointNames: SheetPoint[] = method === 'distance' ? ['A', 'B', 'C'] : ['A', 'C'];
  const a = readPoint(points.A);
  const b = readPoint(points.B);
  const c = readPoint(points.C);
  const worldAnchor = readPoint(origin);
  const expectedWorld = readPoint(expected);
  let draft: FloorCalibrationDraft | undefined;
  if (a && worldAnchor && orientation.degrees.trim()) {
    const common = {
      sheetAnchor: a, worldAnchor, rotationDegrees: Number(orientation.degrees), handedness: orientation.handedness,
    };
    if (method === 'printed' && scaleText.trim()) draft = { ...common, method, scaleText };
    if (method === 'distance' && b && distance.trim()) draft = { ...common, method, sheetEnd: b, distanceMm: Number(distance) };
  }
  const calibration = draft && c && expectedWorld ? { ...draft, check: { sheet: c, expected: expectedWorld } } : null;
  let transform: Calibration | undefined;
  let cursorWorld: Point | null = null;
  let result: ReturnType<typeof verifyFloorCalibration> | undefined;
  let problem = '';
  try {
    if (draft) transform = floorCalibrationTransform(source, draft);
    if (calibration) result = verifyFloorCalibration(source, calibration);
    if (cursor && transform) cursorWorld = sheetToWorld(cursor, transform);
  } catch (error) {
    problem = error instanceof Error ? error.message : 'Check calibration inputs.';
  }

  function sheetPoint(event: MouseEvent<HTMLImageElement>): Point {
    const box = event.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(source.widthPoints, (event.clientX - box.left) / box.width * source.widthPoints)),
      y: Math.max(0, Math.min(source.heightPoints, (event.clientY - box.top) / box.height * source.heightPoints)),
    };
    if (!snap || !linework.data?.length) return point;
    const snapped = snapToPlanLine(point, linework.data, 8 * source.widthPoints / box.width);
    return snapped.x >= 0 && snapped.y >= 0 && snapped.x <= source.widthPoints && snapped.y <= source.heightPoints ? snapped : point;
  }
  const currentPick = pointNames.includes(pick) ? pick : 'A';
  const planView = <section className="split-main calibration-plan" aria-label="Plan">
    <div className="viewer-toolbar"><div className="row" role="group" aria-label="Point to pick">
        {pointNames.map((name) => <button key={name} type="button" aria-pressed={currentPick === name}
          onClick={() => setPick(name)}>Pick {name}</button>)}
        <label className="inline"><input type="checkbox" checked={snap} disabled={!linework.data?.length}
          onChange={(event) => setSnap(event.target.checked)} />Snap to PDF lines</label>
        <label className="inline">Plan zoom<select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
          {[100, 200, 400, 800].map((value) => <option key={value} value={value}>{value}%</option>)}
        </select></label>
      </div></div>
      {imageError && <p className="error" role="alert">The plan preview could not load. Reload floor setup or enter verified PDF coordinates.</p>}
      <div className="sheet-preview calibration-preview">
        <div className="sheet-image" style={{ width: `${zoom}%`, aspectRatio: source.widthPoints / source.heightPoints }}>
          <img src={source.imageUrl} alt="Linked plan for picking calibration points" draggable={false}
            onError={() => setImageError(true)} onMouseMove={(event) => setCursor(sheetPoint(event))}
            onMouseLeave={() => setCursor(null)} onClick={(event) => {
              setPoints({ ...points, [currentPick]: pointInput(sheetPoint(event), 4) });
              setPick(pointNames[pointNames.indexOf(currentPick) + 1] ?? currentPick);
            }} />
          {pointNames.map((name) => {
            const point = readPoint(points[name]);
            if (!point || point.x < 0 || point.y < 0 || point.x > source.widthPoints || point.y > source.heightPoints) return null;
            return <span key={name} className="calibration-marker" aria-hidden="true" style={{
              left: point.x / source.widthPoints * 100 + '%', top: point.y / source.heightPoints * 100 + '%',
            }}>{name}</span>;
          })}
        </div>
      </div>
    <div className="plan-status"><output className="calibration-readout">{cursorWorld
        ? `World X ${cursorWorld.x.toFixed(2)} mm · Y ${cursorWorld.y.toFixed(2)} mm`
        : 'Move over the plan to view world coordinates after entering the calibration values.'}</output></div>
  </section>;
  return <>
    {plan && createPortal(planView, plan)}
    {saved && <p className="done-line">Scale confirmed. The check point is {saved.verification.errorMm.toFixed(3)} mm off.</p>}
    {dwg && !saved && <div className="dwg-scale"><p>The DWG already holds its scale, {dwg.method === 'printed' ? dwg.scaleText : ''}. It was checked against a dimension in the file.</p>
      <button type="button" className="primary" disabled={write.busy} onClick={() => void write.run(path + '/calibration', { mappingVersion: version, calibration: dwg }, reload)}>Use the scale from the DWG</button>
      {write.error && <p className="error" role="alert">{write.error}</p>}</div>}
    <details className="manual-scale" open={!dwg || !!saved}><summary>{dwg ? 'Set the scale by hand' : 'Scale'}</summary>
    <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      if (calibration && result?.verification.passed) void write.run(path + '/calibration', { mappingVersion: version, calibration }, reload);
    }}>
      <div className="sheet-fields">
        <label>Method<select value={method} onChange={(event) => setMethod(event.target.value === 'printed' ? 'printed' : 'distance')}>
          <option value="printed">Printed scale</option><option value="distance">Known distance</option>
        </select></label>
        {method === 'printed' ? <label>Printed scale<input maxLength={60} value={scaleText} onChange={(event) => setScale(event.target.value)}
          placeholder={'1:100 or 1/8" = 1\'-0"'} /></label> :
          <label>Known distance A to B (mm)<input type="number" min="0.01" max="10000000000" step="any" value={distance}
            onChange={(event) => setDistance(event.target.value)} /></label>}
      </div>
      <p className="subtle">Pick point {currentPick} on the plan, or type its position below. Point C must be a spot whose position you know from somewhere else.</p>
      {(linework.error || linework.data?.length === 0) &&
        <p className="subtle">Line snapping is unavailable for this sheet. You can still select points or enter coordinates.</p>}
      <details open><summary>Points and direction</summary>
      <div className="setup-point-grid">
        {pointNames.map((name) => <Coordinates key={name} label={`Plan point ${name}`} units="PDF points" value={points[name]}
          change={(point) => setPoints({ ...points, [name]: point })} />)}
        <Coordinates label="A drawing origin" units="mm" value={origin} change={setOrigin} />
        <Coordinates label="C expected world position" units="mm" value={expected} change={setExpected} />
      </div>
      <div className="sheet-fields">
        <label>Rotation (degrees)<input type="number" min="-360" max="360" step="any" value={orientation.degrees}
          onChange={(event) => setOrientation({ ...orientation, degrees: event.target.value })} /></label>
        <label>World Y direction<select value={orientation.handedness}
          onChange={(event) => setOrientation({ ...orientation, handedness: event.target.value === '1' ? 1 : -1 })}>
          <option value="-1">Up</option><option value="1">Down</option>
        </select></label>
      </div>
      </details>
      {result && <div role="status" className={'measure ' + (result.verification.passed ? 'ok' : 'bad')}>
        <b>{result.verification.errorMm.toFixed(3)} mm</b><span>{result.verification.passed ? 'Check passed' : 'Check failed'}. That is how far off point C is. The limit here is 0.5 mm.
        {' '}Calculated C: X {result.verification.actual.x.toFixed(2)} mm, Y {result.verification.actual.y.toFixed(2)} mm.</span>
      </div>}
      {(write.error || problem) && <p className="error" role="alert">{write.error || problem}</p>}
      <button className="primary" disabled={write.busy || !result?.verification.passed}>Apply verified calibration</button>
    </form></details>
    <VectorMeasure key={path + version} url={`${path}/calibration-lines?mappingVersion=${version}`} />
  </>;
}

function VectorMeasure({url}:{url:string}) {
  const [center,setCenter] = useState<Point>();
  return <details><summary>Measure source vectors</summary>
    <p>Enter a location in PDF points from the top left. This read-only view shows line intersections without changing calibration.</p>
    <form className="drawing-fields" onSubmit={event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      setCenter({x:Number(data.get('x')), y:Number(data.get('y'))});
    }}>
      <label>Inspect X<input required type="number" min="0" step="any" name="x" /></label>
      <label>Inspect Y<input required type="number" min="0" step="any" name="y" /></label>
      <button type="submit" className="secondary">Inspect vectors</button>
    </form>
    {center && <CrossSection url={url} center={center} />}
  </details>;
}

function CrossSection({url,center:{x,y}}:{url:string;center:Point}) {
  const {data,error} = useLoad<PlanLine[]>(url+'&x='+x+'&y='+y);
  if(error || !data?.length) return <p>{error?.message || (data ? 'No measurable vectors in this region.' : 'Reading vectors…')}</p>;
  const hits = (vertical:boolean) => {
    const results=new Set<string>();
    for(const [a,b,c,d] of data) {
      const [u,v,m,n,k,h] = vertical ? [a,c,b,d,x,y] as const : [b,d,a,c,y,x] as const;
      if(u===v || k<Math.min(u,v) || k>Math.max(u,v)) continue;
      const value=m+(n-m)*(k-u)/(v-u);
      if(Math.abs(value-h)<=40) results.add(value.toFixed(4));
    }
    return [...results].sort((a,b)=>Number(a)-Number(b)).slice(0,60).join(', ') || 'None';
  };
  return <>
    <svg role="img" aria-label="Source vector detail" viewBox={`${x-40} ${y-40} 80 80`} style={{width:'100%',maxWidth:440,background:'white'}}>
      <path d={data.map(([a,b,c,d])=>'M'+a+' '+b+'L'+c+' '+d).join(' ')} stroke="black" strokeWidth={0.15} fill="none"/>
      <path d={`M${x-40} ${y}h80 M${x} ${y-40}v80`} stroke="#0077cc" strokeWidth={0.18}/>
    </svg>
    <p>Horizontal intersections (X) · {hits(false)}</p>
    <p>Vertical intersections (Y) · {hits(true)}</p>
  </>;
}
