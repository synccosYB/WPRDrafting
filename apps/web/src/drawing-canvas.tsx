import {floorBand} from './floor-band.ts';
import {createPortal} from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { sheetToWorldRaw, worldToSheet } from '../../../src/domain/calibration.ts';
import type { Point } from '../../../src/domain/calibration.ts';
import { riserLoad } from '../../../src/domain/risers.ts';
import type { Layout, RiserDraft } from '../../../src/domain/risers.ts';
import { isLine } from '../../../src/domain/drawing.ts';
import type { DraftSession } from '../../../src/domain/drawing.ts';
import { resolveDrawingSnap, snapToPlanLine } from '../../../src/domain/plan-lines.ts';
import type { PlanLine } from '../../../src/domain/plan-lines.ts';
import type { DrawingObject, Underlay } from '../../../src/domain/revisions.ts';
import { editablePoint, fitView, hitObject, ink, markColor, objectEndpoint, toScreen, toWorld, translateObject, zoomAt } from './drawing-geometry.ts';
import type { Mark, Size, Tool, View } from './drawing-geometry.ts';

type ShapeMark = { object: DrawingObject; kind: Mark };
type CanvasProps = {
  fixtureReview?: {proposal:Point; measured?:Point};
  snapHint?: { point: Point; label: string } | null;
  sheetRequest?:number;sharedAnchor?:Point|null; picked?:string;inspectFixture?:(id:string)=>void;
  dock?:HTMLDivElement|null; target?:Point|null;
  proposals?: readonly DrawingObject[];
  floorLocked?:boolean;fitRequest?:number;riserOverlay?:Layout;riserDraft?:RiserDraft;inheritedRisers?:boolean;inheritedRiserIds?:readonly string[];
  sanitaryPreview?: readonly DrawingObject[]; riser?: Point | null;
  session: DraftSession; objects: readonly DrawingObject[]; marks: readonly ShapeMark[]; underlay: Underlay;
  lines: readonly PlanLine[]; snap: boolean; frozen: boolean; fitMarks?: boolean;
  tool: Tool; selected: string; anchor: Point | null; cursor: Point | null;
  setCursor: (point: Point | null) => void; select: (id: string) => void;
  place: (point: Point, start?: Point) => void; move: (object: DrawingObject) => void;
};
type Drag = {
  pointer: number; start: Point; camera: View; moved: boolean;
  type: 'pan' | 'object'; object?: DrawingObject; pointIndex?: number;
};

function shape(ctx: CanvasRenderingContext2D, object: DrawingObject, view: View, style?: { color: string; width: number }) {
  const points = object.points.map((point) => toScreen(point, view));
  const start = points[0];
  if (!start) return;
  const label = object.label || (object.kind === 'note' ? 'Note' : '');
  ctx.strokeStyle = ctx.fillStyle = style?.color ?? (object.kind === 'note' ? '#16263a' : ink[object.discipline]);
  ctx.lineWidth = style?.width ?? (object.kind === 'duct' ? 5 : 2.5);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (isLine(object.kind)) {
    ctx.moveTo(start.x, start.y);
    for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  } else if (object.kind === 'head') {
    ctx.arc(start.x, start.y, 5, 0, Math.PI * 2);
    ctx.moveTo(start.x - 8, start.y);
    ctx.lineTo(start.x + 8, start.y);
    ctx.moveTo(start.x, start.y - 8);
    ctx.lineTo(start.x, start.y + 8);
  } else if (object.kind === 'fixture') {
    ctx.rect(start.x - 6, start.y - 6, 12, 12);
  } else {
    ctx.moveTo(start.x - 4, start.y);
    ctx.lineTo(start.x + 4, start.y);
  }
  ctx.stroke();
  if (label && !style) {
    ctx.font = '12px Inter Variable, system-ui, sans-serif';
    ctx.fillText(label, start.x + 9, start.y - 8);
  }
}

type Detail = { url:string; image:HTMLImageElement; left:number; top:number; spanX:number; spanY:number; density:number };

function render(canvas: HTMLCanvasElement, size: Size, view: View, props: CanvasProps, image: HTMLImageElement | null, detail: Detail | null, draft: DrawingObject | null, split: number | null, band:ReturnType<typeof floorBand>) {
  const ctx = canvas.getContext('2d');
  if (!ctx || !size.width || !size.height) return;
  ctx.setTransform(canvas.width / size.width, 0, 0, canvas.height / size.height, 0, 0);
  ctx.clearRect(0, 0, size.width, size.height);
  const { source, calibration } = props.session;
  if (source && calibration && props.underlay.visible && image) {
    const { origin, rotation, handedness, scale } = calibration;
    const cos = Math.cos(rotation) * scale;
    const sin = Math.sin(rotation) * scale;
    const offset = toScreen(origin, view);
    ctx.save();
    ctx.globalAlpha = props.underlay.opacity;
    ctx.filter = 'grayscale(1)';
    ctx.translate(offset.x, offset.y);
    ctx.scale(view.scale, -view.scale);
    ctx.transform(cos, sin, -sin * handedness, cos * handedness, 0, 0);
    if(band){ctx.beginPath();ctx.rect(band.x,band.y,band.width,band.height);ctx.clip();}
    if (detail?.image.complete && detail.image.naturalWidth > 0) {
      const {left,top,spanX,spanY,density} = detail;
      const factor = Math.min(density,2400/Math.max(spanX,spanY));
      ctx.drawImage(detail.image,0,0,spanX*factor,spanY*factor,left,top,spanX,spanY);
    } else ctx.drawImage(image, 0, 0, source.widthPoints, source.heightPoints);
    ctx.restore();
  }
  if (split !== null) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(size.width * split / 100, 0, size.width * (100 - split) / 100, size.height);
    ctx.clip();
  }
  for (const { object, kind } of props.marks) {
    if (object.id === draft?.id) continue;
    ctx.setLineDash(kind === 'removed' ? [5, 4] : []);
    ctx.globalAlpha = kind === 'removed' ? 0.85 : 0.65;
    shape(ctx, object, view, { color: markColor[kind], width: kind === 'removed' ? 2 : 8 });
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  for (const object of props.objects) {
    const visible = draft?.id === object.id ? draft : object;
    if (object.id === props.selected) shape(ctx, visible, view, { color: '#77b9e1', width: 7 });
    shape(ctx, visible, view);
    if (object.id === props.selected) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#0A64AD';
      ctx.lineWidth = 1.5;
      for (const point of visible.points) {
        const screen = toScreen(point, view);
        ctx.fillRect(screen.x - 3, screen.y - 3, 6, 6);
        ctx.strokeRect(screen.x - 3, screen.y - 3, 6, 6);
      }
    }
  }
  if(props.riserOverlay&&props.riserDraft){
    ctx.save();
    ctx.globalAlpha=props.inheritedRisers?0.48:1;
    for(const circle of props.riserOverlay.circles){
      ctx.globalAlpha=props.inheritedRisers||props.inheritedRiserIds?.includes(circle.riserId)?0.48:1;
      const center=toScreen(circle.center,view);ctx.beginPath();ctx.strokeStyle='#0A64AD';ctx.lineWidth=1.5;ctx.setLineDash([5,3]);ctx.arc(center.x,center.y,circle.radius*view.scale,0,Math.PI*2);ctx.stroke();ctx.setLineDash([]);
      for(const fixture of circle.fixtures){const p=toScreen(fixture.point,view);ctx.fillStyle='#0A64AD';ctx.fillRect(p.x-2,p.y-2,4,4);}
    }
    for(const riser of props.riserOverlay.risers){
      ctx.globalAlpha=props.inheritedRisers||props.inheritedRiserIds?.includes(riser.id)?0.48:1;
      const p=toScreen(riser.point,view);const offset=riser.pair?(riser.system==='Cold'?-7:7):0;const x=p.x+offset,y=p.y;
      ctx.fillStyle=ctx.strokeStyle=riser.color;ctx.lineWidth=2;ctx.beginPath();
      if(riser.shape==='circle')ctx.arc(x,y,5,0,Math.PI*2);else if(riser.shape==='square')ctx.rect(x-5,y-5,10,10);else{ctx.moveTo(x,y-6);ctx.lineTo(x+6,y);ctx.lineTo(x,y+6);ctx.lineTo(x-6,y);ctx.closePath();}
      if(riser.confirmed)ctx.fill();else ctx.stroke();
      const load=riserLoad(props.riserDraft,props.riserOverlay,riser.id);const counts=new Map<string,number>();for(const f of load.fixtures)counts.set(f.type,(counts.get(f.type)??0)+1);
      const label=riser.name+[...counts].map(([type,count])=>' · '+count+' '+type).join('');
      ctx.font='12px Inter Variable, system-ui, sans-serif';ctx.textAlign=riser.pair&&riser.system==='Cold'?'right':'left';ctx.fillText(label,x+(ctx.textAlign==='right'?-8:8),y-9);
    }
    ctx.restore();
  }
  if (props.proposals?.length) {
    ctx.save();
    ctx.globalAlpha = 0.75;
    ctx.setLineDash([3, 3]);
    for (const object of props.proposals) {
      shape(ctx, object, view, { color: '#0A64AD', width: 2 });
      const first = object.points[0];
      if (first) {
        const point = toScreen(first, view);
        ctx.font = '11px Inter Variable, system-ui, sans-serif';
        ctx.fillStyle = '#0A64AD';
        ctx.fillText('AI', point.x + 9, point.y - 7);
      }
    }
    ctx.restore();
  }
  if (props.sanitaryPreview?.length || props.riser) {
    ctx.save();
    ctx.setLineDash([6, 4]);
    const preview=props.sanitaryPreview??[];
    for(const item of preview){
      if(item.id.startsWith('fixture-'))continue;
      ctx.setLineDash(item.id.startsWith('shared-')?[]:[6,4]);
      shape(ctx,item,view,{color:item.id.startsWith('appliance-')?markColor.changed:ink.Plumbing,width:2});
    }
    ctx.setLineDash([]);
    for(const item of preview){
      if(!item.id.startsWith('fixture-'))continue;
      const id=item.id.slice(8),p=toScreen(item.points[0]!,view);
      ctx.beginPath();ctx.arc(p.x,p.y,props.picked===id?12:8,0,Math.PI*2);
      ctx.fillStyle=item.label==='DW'?markColor.changed:ink.Plumbing;ctx.fill();
      ctx.strokeStyle=props.picked===id?'#16263a':'white';ctx.lineWidth=2;ctx.stroke();
      ctx.font='bold 10px system-ui';ctx.textAlign='center';ctx.fillStyle='white';ctx.fillText(id.slice(-2),p.x,p.y+3);
    }
    ctx.setLineDash([]);
    if (props.riser) {
      const point = toScreen(props.riser, view);
      ctx.strokeStyle = ctx.fillStyle = '#6b4f2a';
      ctx.lineWidth = 2;
      ctx.strokeRect(point.x - 6, point.y - 6, 12, 12);
      ctx.font = '12px Inter Variable, system-ui, sans-serif';
      ctx.fillText('Sanitary riser', point.x + 9, point.y - 8);
    }
    ctx.restore();
  }
  if (props.anchor) {
    const start=toScreen(props.anchor,view);
    ctx.save();
    ctx.beginPath();
    ctx.arc(start.x,start.y,5,0,Math.PI*2);
    ctx.fillStyle='#0A64AD';
    ctx.fill();
    ctx.lineWidth=2;
    ctx.strokeStyle='white';
    ctx.stroke();
    ctx.restore();
  }
  if (props.anchor && props.cursor && (props.anchor.x!==props.cursor.x || props.anchor.y!==props.cursor.y)) {
    const a = toScreen(props.anchor, view);
    const b = toScreen(props.cursor, view);
    ctx.strokeStyle = ctx.fillStyle = '#0A64AD';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '12px Inter Variable, system-ui, sans-serif';
    ctx.fillText(`${Math.hypot(props.cursor.x - props.anchor.x, props.cursor.y - props.anchor.y).toFixed(2)} mm`, b.x + 10, b.y - 10);
  }
  if (props.fixtureReview) {
    ctx.save();
    const a=toScreen(props.fixtureReview.proposal,view);
    ctx.strokeStyle='#b45309';
    ctx.lineWidth=2;
    ctx.beginPath();
    ctx.arc(a.x,a.y,12,0,Math.PI*2);
    ctx.stroke();
    if(props.fixtureReview.measured){
      const b=toScreen(props.fixtureReview.measured,view);
      ctx.strokeStyle='#005ec5';
      ctx.beginPath();
      ctx.moveTo(b.x-9,b.y);ctx.lineTo(b.x+9,b.y);
      ctx.moveTo(b.x,b.y-9);ctx.lineTo(b.x,b.y+9);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (split === null && props.snapHint) {
    const {point,label}=props.snapHint;
    const {x,y}=toScreen(point,view);
    ctx.save();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x,y,8,0,Math.PI*2);
    ctx.strokeStyle='#fff';
    ctx.lineWidth=5;
    ctx.stroke();
    ctx.strokeStyle='#006450';
    ctx.lineWidth=3;
    ctx.stroke();
    ctx.font='600 12px system-ui, sans-serif';
    const width=ctx.measureText(label).width+16;
    const left=Math.max(0,Math.min(size.width-width,x-width/2));
    const top=y>65?y-60:y+24;
    ctx.fillStyle='#006450';
    ctx.fillRect(left,top,width,24);
    ctx.fillStyle='#fff';
    ctx.textAlign='left';
    ctx.textBaseline='middle';
    ctx.fillText(label,left+8,top+12);
    ctx.restore();
  }
  if (split !== null) {
    ctx.restore();
    ctx.fillStyle = '#0A64AD';
    ctx.fillRect(size.width * split / 100 - 1, 0, 2, size.height);
  }
}

export function DrawingCanvas(props: CanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hint,setHint]=useState<CanvasProps['snapHint']>(null);
  const previewStart = useRef<{ cursor: Point; anchor: Point; start: Point } | null>(null);
  const firstPick = useRef<{ anchor: Point; raw: Point } | null>(null);
  const activeDrag = useRef<Drag | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [camera, setCamera] = useState<View>();
  const [dragPreview, setDragPreview] = useState<DrawingObject | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageError, setImageError] = useState(false);
  const [comparison, setComparison] = useState<number | null>(null);
  const canCompare = Boolean(!props.fixtureReview && image && !imageError && props.session.calibration && props.underlay.visible && props.underlay.opacity > 0);
  const split = canCompare ? comparison : null;
  useEffect(()=>{setHint(null)},[props.tool,props.snap,props.frozen,props.underlay.visible,split]);
  const sourceUrl = props.session.source?.imageUrl;
  const fitObjects = useMemo(() => props.fitMarks ?
    [...props.objects, ...props.marks.filter(({ kind }) => kind === 'removed').map(({ object }) => object)] : props.objects,
  [props.fitMarks, props.objects, props.marks]);
  const band=useMemo(()=>{
    const {source,calibration,revision,mapping}=props.session;
    if(!props.sharedAnchor||!source||calibration?.status!=='confirmed')return null;
    const points=revision?.mappingVersion===mapping.version&&revision.transform?.status==='confirmed'&&revision.transform.sourcePageId===calibration.sourcePageId
      ?revision.objects.flatMap(o=>o.points.map(p=>worldToSheet(p,calibration))):[];
    return floorBand(source.widthPoints,source.heightPoints,points.length?points:[props.sharedAnchor]);
  },[props.session,props.sharedAnchor]);
  const view=useMemo(()=>{
    if(camera)return camera;
    const {source,calibration}=props.session;
    if(!band||!calibration)return fitView(size,fitObjects,source,calibration);
    const mid=sheetToWorldRaw({x:band.width/2,y:band.y+band.height/2},calibration);
    const c=Math.abs(Math.cos(calibration.rotation)),s=Math.abs(Math.sin(calibration.rotation));
    const scale=Math.max(1e-8,Math.min((size.width-16)/(band.width*c+band.height*s),(size.height-16)/(band.height*c+band.width*s))/calibration.scale);
    return {scale,x:size.width/2-mid.x*scale,y:size.height/2+mid.y*scale};
  },[camera,band,size,fitObjects,props.session]);
  useEffect(()=>{
    if(!props.target||props.floorLocked)return;
    const {x,y}=props.target;
    const scale=props.fixtureReview ? Math.min(size.width,size.height)/600 : Math.min(size.width/3200,size.height/2200);
    if(scale>0)setCamera({scale,x:size.width/2-x*scale,y:size.height/2+y*scale});
  },[props.target,size.width,size.height]);
  const wheelView = useRef(view);
  const lockRef=useRef(props.floorLocked);lockRef.current=props.floorLocked;
  useEffect(()=>{
    if(props.sheetRequest&&!props.floorLocked)setCamera(fitView(size,fitObjects,props.session.source,props.session.calibration));
  },[props.sheetRequest]);
  const fitRef=useRef(props.fitRequest);
  useEffect(()=>{if(fitRef.current!==props.fitRequest){fitRef.current=props.fitRequest;setCamera(undefined);}},[props.fitRequest]);
  wheelView.current = view;

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(target);
    function zoom(event: WheelEvent) {
      if (!target) return;
      event.preventDefault();
      if(lockRef.current)return;
      const box = target.getBoundingClientRect();
      const factor = Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.007);
      setCamera(zoomAt(wheelView.current, { x: event.clientX - box.left, y: event.clientY - box.top }, factor));
    }
    target.addEventListener('wheel', zoom, { passive: false });
    return () => {
      observer.disconnect();
      target.removeEventListener('wheel', zoom);
    };
  }, []);

  useEffect(() => {
    if (!sourceUrl) return;
    const picture = new Image();
    picture.onload = () => { setImage(picture); setImageError(false); };
    picture.onerror = () => { setImage(null); setImageError(true); };
    picture.src = sourceUrl;
    return () => { picture.onload = picture.onerror = null; };
  }, [sourceUrl]);

  const [detail,setDetail] = useState<Detail | null>(null);
  const calibration = props.session.calibration;
  const source = props.session.source;
  const crop = useMemo(() => {
    if (!source || !calibration || !sourceUrl || !size.width || !size.height || !props.underlay.visible) return;
    const density = Math.min(512,view.scale * calibration.scale * 2);
    if (density < 0.01 || density * Math.max(source.widthPoints,source.heightPoints) <= 2000) return;
    const corners = [0,size.width].flatMap(x=>[0,size.height].map(y=>worldToSheet(toWorld({x,y},view),calibration)));
    const xs=corners.map(p=>p.x), ys=corners.map(p=>p.y);
    const left=Math.max(0,Math.min(...xs)), top=Math.max(0,Math.min(...ys));
    const spanX=Math.min(source.widthPoints,Math.max(...xs))-left;
    const spanY=Math.min(source.heightPoints,Math.max(...ys))-top;
    if (spanX<=0 || spanY<=0) return;
    const url = new URL(sourceUrl,window.location.origin);
    for(const [key,value] of Object.entries({left,top,spanX,spanY,density})) url.searchParams.set(key,String(value));
    return {url:url.href,left,top,spanX,spanY,density};
  },[source,sourceUrl,calibration,size,view,props.underlay.visible]);
  const detailUrl = crop?.url;
  useEffect(()=>{
    if (!crop) return;
    const picture=new Image();
    const timer=window.setTimeout(()=>{
      picture.onload=()=>{
        // A completed image belongs to the canvas even after this effect is cleaned up.
        picture.onload=null;
        setDetail({...crop,image:picture});
      };
      picture.src=crop.url;
    },220);
    return ()=>{window.clearTimeout(timer);if (picture.onload) { picture.onload=null; picture.removeAttribute('src'); }};
  },[detailUrl]);

  useEffect(() => {
    const preview = previewStart.current;
    const drawing = preview && preview.cursor === props.cursor && preview.anchor === props.anchor
      ? { ...props, anchor: preview.start } : props;
    if (canvas.current) render(canvas.current, size, view, { ...drawing, snapHint: props.snap ? hint : null }, image, detail?.url===detailUrl ? detail : null, dragPreview, split,camera?null:band);
  });

  function position(event: PointerEvent<HTMLCanvasElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  function pick(point: Point, camera: View, exclude?: string) {
    const world = toWorld(point, camera);
    if (!props.snap) return { point: editablePoint(world), start: undefined, label: undefined };
    const anchor = exclude ? null : props.anchor;
    const firstRaw = firstPick.current?.anchor === anchor ? firstPick.current.raw : undefined;
    let label = 'Plan line';
    const result = resolveDrawingSnap(world, camera.scale, (radius) => {
      const endpoint = objectEndpoint(world, exclude ? props.objects.filter(({ id }) => id !== exclude) : props.objects, radius);
      if (endpoint) {
        label='Pipe end';
        return endpoint;
      }
      const transform = props.session.calibration;
      if (!transform || !props.underlay.visible || props.underlay.opacity<=0 || !props.lines.length) return undefined;
      const source = props.session.source;
      const raw = worldToSheet(world, transform);
      const snapped = snapToPlanLine(raw, props.lines, radius / transform.scale);
      return snapped !== raw && source && snapped.x >= 0 && snapped.y >= 0 &&
        snapped.x <= source.widthPoints && snapped.y <= source.heightPoints ? sheetToWorldRaw(snapped, transform) : undefined;
    }, anchor, firstRaw);
    const offset = Math.hypot(result.point.x-world.x,result.point.y-world.y);
    return {...result,label:result.target ? label+' · '+offset.toFixed(1)+' mm away' : undefined};
  }

  function previewPick(point:Point,camera:View,exclude?:string) {
    const { point: cursor, start, label } = pick(point,camera,exclude);
    setHint(label ? {point:cursor,label} : null);
    if (!exclude) {
      previewStart.current = start && props.anchor ? { cursor, start, anchor: props.anchor } : null;
      props.setCursor(cursor);
    }
    return cursor;
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (props.fixtureReview && (!image || imageError)) return;
    if ((event.button !== 0 && event.button !== 1) || activeDrag.current || props.frozen) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const point = position(event);
    setCamera(view);
    const selecting = split === null && event.button !== 1 && props.tool === 'select';
    const world = toWorld(point, view);
    const selected = selecting ? props.objects.find(({ id }) => id === props.selected) : undefined;
    const index = selected?.points.findIndex((vertex) => Math.hypot(world.x - vertex.x, world.y - vertex.y) <= 7 / view.scale) ?? -1;
    const hit = selecting ? (index >= 0 ? selected : hitObject(world, props.objects, 10 / view.scale)) : undefined;
    if (hit) props.select(hit.id);
    activeDrag.current = {
      pointer: event.pointerId, start: point, camera: view, moved: false,
      type: hit ? 'object' : 'pan', object: hit, pointIndex: index >= 0 ? index : undefined,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.button===0 && split===null && props.tool!=='pan' && props.tool!=='select') previewPick(point,view);
  }

  function moveObject(drag: Drag, point: Point) {
    if (!drag.object) return null;
    if (drag.pointIndex !== undefined) {
      const next = previewPick(point, drag.camera, drag.object.id);
      return { ...drag.object, points: drag.object.points.map((p, i) => i === drag.pointIndex ? next : p) };
    }
    return translateObject(drag.object, {
      x: (point.x - drag.start.x) / drag.camera.scale, y: (drag.start.y - point.y) / drag.camera.scale,
    });
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const point = position(event);
    const drag = activeDrag.current;
    if (!drag || drag.pointer !== event.pointerId) {
      if (props.tool === 'select' || props.tool === 'pan') props.setCursor(editablePoint(toWorld(point, view)));
      else if (!props.frozen && split===null) previewPick(point,view);
      return;
    }
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) {
      if (props.tool!=='select' && props.tool!=='pan' && split===null && event.buttons===1) previewPick(point,drag.camera);
      return;
    }
    setHint(null);
    if (drag.type === 'pan') {if(!props.floorLocked)setCamera({ ...drag.camera, x: drag.camera.x + dx, y: drag.camera.y + dy });}
    else setDragPreview(moveObject(drag, point));
  }

  function finish(event: PointerEvent<HTMLCanvasElement>, cancelled = false) {
    const drag = activeDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    activeDrag.current = null;
    setDragPreview(null);
    setHint(null);
    if (cancelled || props.frozen || split !== null) return;
    const point = position(event);
    if (drag.moved) {
      const moved = moveObject(drag, point);
      setHint(null);
      if (moved) props.move(moved);
    } else if (props.tool === 'select' && !drag.object) {
      props.select('');
      const fixture=props.sanitaryPreview?.filter(o=>o.id.startsWith('fixture-')).map(o=>{
        const p=toScreen(o.points[0]!,drag.camera);
        return {id:o.id.slice(8),d:Math.hypot(p.x-point.x,p.y-point.y)};
      }).sort((a,b)=>a.d-b.d)[0];
      if(fixture&&fixture.d<=12)props.inspectFixture?.(fixture.id);
    } else if (event.button === 0 && props.tool !== 'pan' && props.tool !== 'select') {
      const { point: placed, start } = pick(point, drag.camera);
      if (!props.anchor) firstPick.current = { anchor: placed, raw: editablePoint(toWorld(point, drag.camera)) };
      props.place(placed, start);
    }
  }

  return <div className="drawing-stage">
    <canvas ref={canvas} tabIndex={0} role="img" aria-label="Drawing canvas" width={Math.round(size.width * Math.min(2, window.devicePixelRatio))}
      height={Math.round(size.height * Math.min(2, window.devicePixelRatio))}
      data-frame={band&&!camera?"floor":"sheet"} data-tool={props.tool} onPointerDown={start} onPointerMove={move} onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)} onLostPointerCapture={(event) => finish(event, true)}
      onPointerLeave={() => {setHint(null);props.setCursor(null)}} />
    {props.dock?createPortal(<>
      {canCompare&&<div className="compare-tools">
      {split !== null && <>
        <span>Plan</span>
        <input type="range" aria-label="Compare plan and drawing" aria-valuetext={`${split}% plan only, ${100-split}% with drawing`}
          min={0} max={100} value={split} style={{width:'min(18vw,150px)',minWidth:36}}
          onChange={event=>setComparison(Number(event.currentTarget.value))} />
        <span>Drawing</span>
      </>}
      <button type="button" className="secondary" aria-pressed={split !== null}
        onClick={()=>{ if (!activeDrag.current) setComparison(split === null ? 50 : null); }}>
        {split === null ? 'Compare' : 'Done'}
      </button>
    </div>}
    <div className="drawing-zoom" role="group" aria-label="Canvas zoom">
      <button className="secondary" type="button" aria-label="Zoom out" disabled={props.floorLocked}
        onClick={() => setCamera(zoomAt(view, { x: size.width / 2, y: size.height / 2 }, 0.8))}>−</button>
      <button className="secondary" type="button" aria-label="Fit drawing" disabled={props.floorLocked} onClick={() => setCamera(undefined)}>Fit</button>
      <button className="secondary" type="button" aria-label="Zoom in" disabled={props.floorLocked}
        onClick={() => setCamera(zoomAt(view, { x: size.width / 2, y: size.height / 2 }, 1.25))}>+</button>
    </div>
    </>,props.dock):<>    <div className="drawing-zoom" role="group" aria-label="Canvas zoom">
      <button className="secondary" type="button" aria-label="Zoom out" disabled={props.floorLocked}
        onClick={() => setCamera(zoomAt(view, { x: size.width / 2, y: size.height / 2 }, 0.8))}>−</button>
      <button className="secondary" type="button" aria-label="Zoom in" disabled={props.floorLocked}
        onClick={() => setCamera(zoomAt(view, { x: size.width / 2, y: size.height / 2 }, 1.25))}>+</button>
      <button className="secondary" type="button" disabled={props.floorLocked} onClick={() => setCamera(fitView(size, fitObjects, props.session.source, props.session.calibration))}>Fit drawing</button>
    </div>
    {canCompare && <div style={{position:'absolute',left:'50%',bottom:8,transform:'translateX(-50%)',
      background:'white',borderRadius:6,padding:4,maxWidth:'96%',display:'flex',gap:6,alignItems:'center',fontSize:12}}>
      {split !== null && <>
        <span>Plan</span>
        <input type="range" aria-label="Compare plan and drawing" aria-valuetext={`${split}% plan only, ${100-split}% with drawing`}
          min={0} max={100} value={split} style={{width:'min(18vw,150px)',minWidth:36}}
          onChange={event=>setComparison(Number(event.currentTarget.value))} />
        <span>Drawing</span>
      </>}
      <button type="button" className="secondary" aria-pressed={split !== null}
        onClick={()=>{ if (!activeDrag.current) setComparison(split === null ? 50 : null); }}>
        {split === null ? 'Compare' : 'Done'}
      </button>
    </div>}
</>}
    {imageError && props.underlay.visible && <p className="drawing-underlay-error" role="status">The plan preview could not load. Drawing geometry is still available.</p>}
  </div>;
}

