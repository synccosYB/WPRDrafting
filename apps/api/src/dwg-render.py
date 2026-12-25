"""Plot authored layouts or native model space from the isolated decoder's DXF output."""
import json
import math
import re
import sys
from types import SimpleNamespace
from ezdxf import bbox

import ezdxf
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from ezdxf.addons.drawing import RenderContext, config
from ezdxf.addons.drawing.frontend import UniversalFrontend
from ezdxf.addons.drawing.pipeline import RenderPipeline2d
from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
from ezdxf.addons.drawing.properties import LayoutProperties
from ezdxf.math import Vec2
from matplotlib.backends.backend_pdf import PdfPages

MM_PER_UNIT = {1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000}
SHEET_CODE = re.compile(r"[A-Z]{1,5}-\d{2,6}(?:\.\d{1,3})?", re.I)
SHEET_TITLE = re.compile(r"\b(?:plans?|sections?|elevations?|details?|schedules?|index)\b", re.I)


class PaperPlotPipeline(RenderPipeline2d):
    """Preserve white annotation masks while plotting black linework."""
    def get_backend_properties(self, properties):
        resolved = super().get_backend_properties(properties)
        # The BLACK policy also changes a paper-colored MTEXT background to
        # black, making the overlaid black note or dimension unreadable.
        if properties.color[:7].lower() == "#ffffff":
            return resolved._replace(color=properties.color)
        return resolved


def text(entity):
    return (entity.plain_text() if entity.dxftype() == "MTEXT" else entity.dxf.text).strip()


def paper_bounds(layout, views=None):
    # A drawn outer frame is useful when a Revit export has empty plot settings.
    frames = []
    for insert in layout.query("INSERT"):
        p = layout.dxf_layout.dxf
        title_layer = (p.paper_width <= 0 or p.paper_height <= 0) and re.search(
            r"(?:^|-)TTLB$", insert.dxf.layer, re.I)
        if not title_layer and not re.search(r"title[ _-]*block|sheet[ _-]*border", insert.dxf.name, re.I):
            continue
        sides = []
        for entity in insert.virtual_entities():
            if entity.dxftype() != "LINE":
                continue
            a, b = Vec2(entity.dxf.start), Vec2(entity.dxf.end)
            if a.distance(b) > 0 and (abs(a.x - b.x) < 1e-6 or abs(a.y - b.y) < 1e-6):
                sides.append((a, b))
        for a, b in sides:
            if abs(a.y - b.y) > 1e-6:
                continue
            left, right = sorted((a.x, b.x))
            for c, d in sides:
                if abs(c.y - d.y) > 1e-6 or c.y <= a.y:
                    continue
                x1, x2 = sorted((c.x, d.x))
                if abs(left - x1) > 1e-6 or abs(right - x2) > 1e-6:
                    continue
                if all(any(abs(u.x-x) < 1e-6 and abs(w.x-x) < 1e-6
                           and abs(min(u.y,w.y)-a.y) < 1e-6 and abs(max(u.y,w.y)-c.y) < 1e-6
                           for u,w in sides) for x in (left, right)):
                    frames.append((left, a.y, right, c.y))
    if frames:
        return max(frames, key=lambda b: (b[2]-b[0]) * (b[3]-b[1]))
    p = layout.dxf_layout.dxf
    # DXF plot dimensions and margins are stored in mm, even for inch plots.
    factor = 25.4 if p.plot_paper_units == 0 else 1
    if p.paper_width > 0 and p.paper_height > 0:
        if not math.isclose(p.scale_numerator, p.scale_denominator, rel_tol=1e-8):
            raise ValueError("Set the DWG paper plot to 1:1 before importing.")
        return (0, 0, p.paper_width / factor, p.paper_height / factor)
    # No paper definition. Keep the authored viewport scale and translation.
    return enclosing_bounds([(Vec2(v.dxf.center),v.dxf.width,v.dxf.height)
                             for v in (views or model_views(layout))], factor)


def enclosing_bounds(rectangles, mm_per_unit):
    if not rectangles:
        raise ValueError("No usable view of the model was found.")
    left=min(c.x-w/2 for c,w,h in rectangles)
    bottom=min(c.y-h/2 for c,w,h in rectangles)
    right=max(c.x+w/2 for c,w,h in rectangles)
    top=max(c.y+h/2 for c,w,h in rectangles)
    if not all(math.isfinite(v) for v in (left,bottom,right,top,mm_per_unit)) or mm_per_unit<=0:
        raise ValueError("Invalid CAD extents or units.")
    # Physical margin for the preview caption only. Never transform entities.
    pad=16/mm_per_unit
    return left-pad,bottom-pad,right+pad,top+pad


def projection(viewport, bounds, unit):
    """Native XY to PDF points, shared by dimensions and both scanners."""
    v=viewport.dxf
    ratio=v.height/v.view_height
    center=Vec2(v.center)
    origin=Vec2(v.view_center_point)
    def project(point):
        rel=(Vec2(point)-origin).rotate(v.view_twist_angle)*ratio
        if abs(rel.x)>v.width/2 or abs(rel.y)>v.height/2:
            return None
        pos=center+rel
        return dict(x=(pos.x-bounds[0])*unit,y=(bounds[3]-pos.y)*unit)
    return project


def cad_dimensions(drawing, viewport, bounds, paper_mm, model_mm, evidence=False):
    project=projection(viewport,bounds,paper_mm*72/25.4)
    result = []
    for dim in drawing.modelspace().query("DIMENSION"):
        if dim.dimtype not in (0, 1) or not dim.dxf.hasattr("defpoint2") or not dim.dxf.hasattr("defpoint3"):
            continue
        a, b = Vec2(dim.dxf.defpoint2), Vec2(dim.dxf.defpoint3)
        if a.isclose(b):
            continue
        direction = (b-a).normalize() if dim.dimtype == 1 else Vec2.from_deg_angle(dim.dxf.angle)
        base = Vec2(dim.dxf.defpoint)
        start = base + direction * (a-base).dot(direction)
        end = base + direction * (b-base).dot(direction)
        first,last=project(start),project(end)
        if first is None or last is None:
            continue
        length_mm = start.distance(end)*model_mm
        if not math.isfinite(length_mm) or length_mm <= 0:
            continue
        label = dim.dxf.text.strip()
        if label in ("", "<>"):
            block = dim.get_geometry_block()
            label = next((text(e) for e in block or [] if e.dxftype() in ("MTEXT","TEXT")), "")
        result.append({"id": dim.dxf.handle, "label": label[:100], "lengthMm": round(length_mm, 6),
                       "start": first, "end": last})
        if evidence:
            result[-1]["anchors"]=[dict(point=p,model=dict(x=m.x*model_mm,y=m.y*model_mm))
                for p,m in ((first,start),(last,end))]
        if len(result) >= 2000:
            raise ValueError("This DWG layout contains too many linear dimensions.")
    return result


def model_views(layout):
    overview = layout.dxf_layout.dxf.get("viewport_handle", "0")
    def is_paper_view(viewport):
        v = viewport.dxf
        return v.handle == overview and (v.status == 1 or v.id == 1 or
            Vec2(v.center).isclose(Vec2(v.view_center_point)))

    return [v for v in layout.viewports() if v.dxf.status > 0 and not is_paper_view(v)]


def drawing_frames(drawing, saved=None):
    """Derive the same view, origin and scale for import and every rescan."""
    model_mm=MM_PER_UNIT.get(drawing.header.get("$INSUNITS"))
    if model_mm is None:
        raise ValueError("Set explicit model units in the DWG before importing.")
    # Reuse the imported coordinate frame even if the host font metrics
    # change. Recomputing text extents could move every detected fixture.
    if saved:
        bounds=tuple(saved[k] for k in ("left","bottom","right","top"))
        if (saved["mmPerUnit"]!=model_mm or not 1<=saved["scale"]<=10000 or
                not all(math.isfinite(n) for n in bounds) or
                bounds[0]>=bounds[2] or bounds[1]>=bounds[3]):
            raise ValueError("The stored CAD frame does not match the source units.")
        return model_frame(drawing.modelspace(),bounds,model_mm/saved["scale"])
    sheets=[]
    for layout in drawing.layouts:
        if layout.name=="Model" or not len(layout):
            continue
        views=model_views(layout)
        if not views:
            continue
        if any(not v.is_top_view or min(v.dxf.width,v.dxf.height,v.dxf.view_height)<=0 for v in views):
            raise ValueError("Only top-view CAD plans are supported.")
        paper_mm=25.4 if layout.dxf_layout.dxf.plot_paper_units==0 else 1
        sheets.append((layout,views,paper_bounds(layout,views),paper_mm))
    if sheets:
        if len(sheets)>20:
            raise ValueError("Split the DWG into files with at most 20 layouts.")
        return sheets

    # Model space has no paper scale. Use visible entity bounds, not the
    # often stale EXTMIN/EXTMAX header. The virtual view is an identity in
    # native units. Only the preview canvas has a display scale.
    model=drawing.modelspace()
    box=bbox.extents((e for e in model if layer_visible(drawing,e,set()) and
                      e.dxftype() not in ("XLINE","RAY","VIEWPORT")),fast=True)
    if not box.has_data:
        raise ValueError("No visible model geometry. Check layers and bind external references.")
    lo,hi=Vec2(box.extmin),Vec2(box.extmax)
    span=max(hi.x-lo.x,hi.y-lo.y)*model_mm
    if not math.isfinite(span) or span<=0:
        raise ValueError("Cannot determine the extent of the model. Check the drawing units.")
    scale=max(1,math.ceil(span/1000))
    if scale>10000:
        raise ValueError("Model extent is too large. Check for remote objects or incorrect units.")
    paper_mm=model_mm/scale
    center=(lo+hi)*.5
    bounds=enclosing_bounds([(center,hi.x-lo.x,hi.y-lo.y)],paper_mm)
    return model_frame(model,bounds,paper_mm)


def model_frame(model,bounds,paper_mm):
    center=Vec2((bounds[0]+bounds[2])/2,(bounds[1]+bounds[3])/2)
    width,height=bounds[2]-bounds[0],bounds[3]-bounds[1]
    v=SimpleNamespace(center=center,view_center_point=center,view_twist_angle=0.,
                      width=width,height=height,view_height=height,handle="MODEL",id=2,status=2)
    view=SimpleNamespace(dxf=v,frozen_layers=(),is_top_view=True)
    return [(model,[view],bounds,paper_mm)]


def render(drawing, output_path, source_hash, tolerance_mm):
    if any(b.block.is_xref or b.block.is_xref_overlay for b in drawing.blocks):
        raise ValueError("Bind the DWG external references before importing.")
    model_mm = MM_PER_UNIT.get(drawing.header.get("$INSUNITS"))
    if model_mm is None:
        raise ValueError("Set explicit model units in the DWG before importing.")
    frames=drawing_frames(drawing)
    result = []
    with PdfPages(output_path, metadata={"CreationDate": None, "Subject": "Source DWG SHA-256 " + source_hash}) as output:
        for layout,viewports,bounds,paper_mm in frames:
            native=layout.name=="Model"
            limits = [(bounds[2]-bounds[0])*paper_mm/25.4, (bounds[3]-bounds[1])*paper_mm/25.4]
            if any(not 1 <= v <= 120 for v in limits):
                raise ValueError("This DWG paper size is outside the supported range.")
            if not native:
                for v in layout.viewports():
                    v.dxf.status = max(v.dxf.status,2) if v in viewports else 0
            main = max(viewports, key=lambda v: v.dxf.width*v.dxf.height)
            ratio = round(main.dxf.view_height/main.dxf.height*model_mm/paper_mm, 8)
            if not 1 <= ratio <= 10000:
                raise ValueError("This DWG has an unsupported plotting scale.")
            paper_text = [text(e) for e in layout.query("MTEXT TEXT")]
            sheet = next((s for s in paper_text if SHEET_CODE.fullmatch(s)), None)
            title = next((s for s in paper_text if SHEET_TITLE.search(s) and 6 <= len(s) <= 100 and "\n" not in s), None)
            fig = plt.figure(figsize=limits)
            try:
                ax = fig.add_axes((0,0,1,1))
                ax.set_axis_off()
                props = LayoutProperties.from_layout(layout)
                props.set_colors("#ffffff")
                settings = config.Configuration(color_policy=config.ColorPolicy.BLACK,
                    image_policy=config.ImagePolicy.IGNORE, proxy_graphic_policy=config.ProxyGraphicPolicy.IGNORE,
                    hatching_timeout=1)
                UniversalFrontend(RenderContext(drawing), PaperPlotPipeline(MatplotlibBackend(ax,adjust_figure=False)),settings).draw_layout(
                    layout,layout_properties=props)
                ax.set_xlim(bounds[0],bounds[2]); ax.set_ylim(bounds[1],bounds[3])
                ax.set_aspect("equal")
                ax.apply_aspect()
                # Detect cropping, automatic axis padding and unequal scale at
                # the plotting boundary. This is not survey verification.
                for x in (bounds[0],bounds[2]):
                    for y in (bounds[1],bounds[3]):
                        px,py=ax.transData.transform((x,y))
                        dx=px/fig.dpi*25.4-(x-bounds[0])*paper_mm
                        dy=py/fig.dpi*25.4-(y-bounds[1])*paper_mm
                        if not math.hypot(dx,dy)*ratio<=tolerance_mm:
                            raise ValueError("DWG preview projection exceeds the permitted model tolerance.")
                # Searchable metadata occupies a small caption at the bottom edge. CAD
                # graphics remain vector paths and are never fitted to the output page.
                for index, label in enumerate(([f"Sheet No: {sheet}"] if sheet else []) +
                        ([f"Title: {title}"] if title else []) + [f"Scale: 1:{ratio:g}"]):
                    ax.text(.01,.002 + .008*index,label,transform=ax.transAxes,fontsize=7,
                            bbox={"facecolor":"white","edgecolor":"none","pad":1})
                output.savefig(fig)
            finally:
                plt.close(fig)
            dimensions = []
            seen = set()
            for view in [main] + [v for v in viewports if v is not main]:
                scale = view.dxf.view_height/view.dxf.height*model_mm/paper_mm
                if not math.isclose(scale, ratio, rel_tol=1e-9):
                    continue
                for dim in cad_dimensions(drawing, view, bounds, paper_mm, model_mm):
                    if dim["id"] in seen:
                        continue
                    seen.add(dim["id"])
                    dimensions.append(dim)
                    if len(dimensions) >= 2000:
                        raise ValueError("This DWG layout contains too many linear dimensions.")
            sheet_data={"layout":layout.name,"scale":ratio,"dimensions":dimensions}
            if native:
                sheet_data["modelFrame"]={"left":bounds[0],"bottom":bounds[1],"right":bounds[2],
                                          "top":bounds[3],"mmPerUnit":model_mm}
            result.append(sheet_data)
    return result


def secondary_anchor(parts, kind, center, name):
    """Independent linework or concentric geometry, never the detected entity itself."""
    c=Vec2(center)
    segments=[(Vec2(k.dxf.start),Vec2(k.dxf.end)) for k in parts if k.dxftype()=='LINE']
    points=[]
    method=''
    if kind=='Tub':
        method='Inner ring'
        points=[Vec2(k.dxf.center) for k in parts if k.dxftype()=='ELLIPSE' and abs(k.dxf.major_axis.magnitude-.425)<.002]
    elif kind=='Lav':
        method='Basin edge midpoint'
        points=[a.lerp(b) for a,b in segments if abs(a.distance(b)-30)<.01]
    elif kind=='Shower':
        method='Pan diagonal intersection'
        lines=[(a,b) for a,b in segments if abs(a.x-b.x)>5 and abs(a.y-b.y)>5]
        for a,b in lines:
            u=b-a
            for p,q in lines:
                v=q-p
                if abs(u.det(v))>1:
                    points.append(a+u*((p-a).det(v)/u.det(v)))
    elif kind=='WC':
        method='Side rail endpoints'
        ends=[a for segment in segments for a,b in [segment,segment[::-1]]
              if a.distance(c)<9 and 13<a.distance(b)<16]
        points=[a.lerp(b) for a in ends for b in ends if 14.4<a.distance(b)<14.6]
    elif kind=='Washer':
        method='Opposing appliance edges'
        edges=[(a.lerp(b),a.distance(b)) for a,b in segments if 23.9<a.distance(b)<26.1]
        points=[a.lerp(b) for a,l in edges for b,m in edges if abs(l-m)<.01 and abs(a.distance(b)-l)<.01]
    elif kind=='Sink':
        # This family has a second, displaced return curve. Require the
        # 105 degree fitting arc and a distinct half ellipse on the basin axis.
        arcs=[]
        halves=[]
        for k in parts:
            if k.dxftype()!='ELLIPSE' or abs(k.dxf.major_axis.magnitude-.591)>.002:
                continue
            span=math.degrees((k.dxf.end_param-k.dxf.start_param)%(2*math.pi))
            if abs(span-105)<.05:
                arcs.append(Vec2(k.dxf.center))
            if abs(span-180)<.05 and abs(k.dxf.ratio-.993599)<.00005:
                halves.append(Vec2(k.start_point).lerp(Vec2(k.end_point)))
        rails=[a.lerp(b) for a,b in segments if abs(a.distance(b)-19)<.01]
        for h in halves:
            if any(h.distance(a)*25.4<=2 for a in arcs) and any(
                    abs(u.distance(w)-24)<.01 and abs((h-u).dot((w-u).normalize())-12)*25.4<=2
                    and h.distance(u.lerp(w))<3 for u in rails for w in rails):
                points.append(h)
        method='Fitting arc, half ellipse and basin axis. Confirm drain separately.'
    elif kind=='DW':
        return None,'Lettering only. Confirm appliance outlet.'
    near=[p for p in points if p.distance(c)<2]
    if not near or any(p.distance(near[0])*25.4>2 for p in near):
        return None,'No unique secondary anchor.'
    if kind=='Washer' and 'DRYER' in name:
        method='Dryer footprint. Confirm washer box.'
    return near[0],method


def printed_inches(label):
    match = re.fullmatch(r"""(?:(\d+)'\s*-\s*)?(\d+)(?: (\d+)/([1-9]\d*))?" """.strip(),label)
    if not match:
        return None
    ft,inch,n,d = match.groups()
    return int(ft or 0)*12+int(inch)+int(n or 0)/int(d or 1)


def dimension_review(source,dim,automatic_suffix=False):
    """Explain only automatic architectural labels. Never substitute printed lengths."""
    import re
    shown = printed_inches(dim["label"])
    if shown is None:
        return None
    native=dim['lengthMm']
    delta=abs(native-shown*25.4)
    if round(delta,6)<=2:
        return None
    style=source.override()
    precision=style.get('dimdec',0)
    step=2.0**(-precision) if 0<=precision<=8 else 0
    exact=abs(source.get_measurement())*25.4
    auto=source.dxf.text.strip() in ('','<>') or (automatic_suffix and
          re.fullmatch(r'<>\s+(?:LOT|BUILDING)',source.dxf.text.strip(),re.I) is not None)
    explained=(auto and style.get('dimlunit')==4
               and style.get('dimlfac',1)==1 and step>0 and style.get('dimrnd',0) in (0,step)
               and abs(exact-native)<.00001
               and math.floor(exact/25.4/step+.5+1e-9)*step==shown)
    return dict(handle=dim['id'],label=dim['label'],native=native,delta=round(delta,6),
                step=step,explained=explained)


def laundry_labels(drawing,bbox):
    # Pair only one W/D annotation with one appliance enclosure. The label
    # establishes use, never the connection coordinate.
    labels=[e for e in drawing.modelspace().query('MTEXT TEXT')
            if e.dxf.layer.upper()=='A-AREA-IDEN' and text(e).upper()=='W/D']
    owners={}
    matches={}
    for block in drawing.modelspace().query('INSERT'):
        if 'WASHING MACHINE' not in block.dxf.name.upper():
            continue
        ext=bbox.extents(list(block.virtual_entities()))
        if not ext.has_data:
            continue
        for label in labels:
            p=label.dxf.insert
            if ext.extmin.x<p.x<ext.extmax.x and ext.extmin.y<p.y<ext.extmax.y:
                matches.setdefault(block.dxf.handle,[]).append(label.dxf.handle)
                owners.setdefault(label.dxf.handle,[]).append(block.dxf.handle)
    return {h:ids[0] for h,ids in matches.items() if len(ids)==1 and len(owners[ids[0]])==1}


def room_finder(drawing, visible, project):
    """Infer rectangular wall-face envelopes. Never close an opening silently."""
    mm = MM_PER_UNIT.get(drawing.header.get("$INSUNITS"))
    walls = [[], []]
    if not mm:
        return lambda p: None

    def add(p, q, handle):
        a, b = Vec2(p), Vec2(q)
        for axis in (0, 1):
            lo, hi = sorted((a[1-axis], b[1-axis]))
            if abs(a[axis]-b[axis])*mm < .001 and (hi-lo)*mm > 1:
                walls[axis].append((a[axis], lo, hi, handle))

    for entity in drawing.modelspace().query("LINE LWPOLYLINE"):
        if not visible(entity) or not re.fullmatch(r"(?:A|I)-WALL(?:-FULL|-EXTR|-INTR)?",entity.dxf.layer,re.I):
            continue
        if entity.dxftype()=="LINE":
            add(entity.dxf.start,entity.dxf.end,entity.dxf.handle)
        else:
            for part in entity.virtual_entities():
                if part.dxftype()=="LINE":
                    add(part.dxf.start,part.dxf.end,entity.dxf.handle)

    def find(p, anchor=None):
        bounds = []
        for axis in (0, 1):
            faces = [x for x,a,b,_ in walls[axis] if a<=p[1-axis]<=b]
            left = max((x for x in faces if x<p[axis]),default=None)
            right = min((x for x in faces if x>p[axis]),default=None)
            if left is None or right is None or (right-left)*mm < 450:
                return None
            bounds.append((left,right))
        handles = set()
        gaps = []
        breaks=[]
        for axis in (0,1):
            low,high = bounds[axis]
            lo,hi = bounds[1-axis]
            for x,a,b,_ in walls[axis]:
                if low < x < high and min(hi,b)-max(lo,a) > (hi-lo)*.25:
                    return None
            for face in (low,high):
                spans = sorted((max(lo,a),min(hi,b),h) for x,a,b,h in walls[axis]
                               if abs(x-face)*mm < .001 and b>lo and a<hi)
                def record_gap(start,stop):
                    if (stop-start)*mm>2:
                        breaks.append([((face,t) if axis==0 else (t,face)) for t in (start,stop)])
                end, covered, gap = lo, 0, 0
                for a,b,h in spans:
                    handles.add(h)
                    record_gap(end,a)
                    gap = max(gap,(a-end)*mm)
                    covered += max(0,b-max(a,end))
                    end = max(end,b)
                record_gap(end,hi)
                gap = max(gap,(hi-end)*mm)
                gaps.append(gap)
                if covered < (hi-lo)*.55 or gap>1300:
                    return None
        (x,X),(y,Y)=bounds
        if anchor is not None and not (x < anchor.x < X and y < anchor.y < Y):
            return None
        points=[project(Vec2(u,v)) for u,v in [(x,y),(X,y),(X,Y),(x,Y)]]
        if None in points:
            return None
        return dict(_breaks=breaks,points=points,width=(X-x)*mm,depth=(Y-y)*mm,gap=max(gaps),edgeGaps=[gaps[i] for i in (2,1,3,0)],walls=sorted(handles))
    def search(p):
        direct = find(p)
        if direct:
            return direct
        # An opening may interrupt a ray. Never move the label or snap a wall.
        options = {}
        for dx,dy in [(1,0),(-1,0),(0,1),(0,-1),(1,1),(1,-1),(-1,1),(-1,-1)]:
            candidate = find(p + Vec2(dx,dy)*(550/mm), p)
            if candidate:
                options[str(candidate["points"])] = candidate
        return next(iter(options.values())) if len(options)==1 else None
    return search


def wall_layer(layer):
    # Room topology and drawing/routing linework share layer recognition.
    return bool(re.fullmatch(r"(?:I|A|S)[-_](?:WALLS?|COLS|GLAZ|SHAFT)(?:[-_](?:FULL|EXST|NEW|INTR|EXTR))?",layer))


def floor_regions(drawing, visible, project, exterior=False):
    """Trace native faces and exact opening spans in model millimetres."""
    from shapely import LineString, Point, STRtree, get_parts, polygonize, union_all
    from ezdxf import bbox
    mm = MM_PER_UNIT.get(drawing.header.get("$INSUNITS"))
    if not mm:
        return lambda p: None
    frames={}
    elevator_doors=[]
    edges, handles, arcs, doors, straight = [], [], set(), [], [[], []]

    errors={}
    def xy(p):
        return (p[0]*mm, p[1]*mm)

    def add(e,h):
        if e.dxftype()=="LINE":
            a,b=xy(e.dxf.start),xy(e.dxf.end)
            if math.dist(a,b)<.01:
                return
            edges.append(LineString([a,b]))
            for axis in (0,1):
                if abs(a[axis]-b[axis])<.001:
                    lo,hi=sorted([a[1-axis],b[1-axis]])
                    straight[axis].append((a[axis],lo,hi))
        elif e.dxftype() in ("ARC","CIRCLE"):
            if not 0<e.dxf.radius*mm<1e7:
                return
            coords=[xy(p) for p in e.flattening(.2/mm)]
            if len(coords)<2:
                return
            if e.dxftype()=="CIRCLE":
                coords[-1]=coords[0]
            radius=e.dxf.radius*mm
            half=max(math.dist(a,b) for a,b in zip(coords,coords[1:]))/2
            errors[len(edges)]=radius-math.sqrt(max(0,radius**2-half**2))+.01
            arcs.add(len(edges))
            edges.append(LineString(coords))
        else:
            return
        handles.append(h)

    from ezdxf.path import from_hatch
    from shapely.ops import nearest_points
    sources={}
    for e in drawing.modelspace().query("LINE ARC CIRCLE LWPOLYLINE INSERT HATCH"):
        if not visible(e):
            continue
        layer=e.dxf.layer.upper()
        if not exterior and layer in ("A-FLOR","A-FLOR-HRAL","A-FLOR-PATT","A-FLOR-OTLN","C-PROP-LINE"):
            continue
        handle=e.dxf.handle
        sources[handle]=layer
        if e.dxftype()=="INSERT":
            if re.fullmatch(r"A-DOOR(?:-HDLN|-GLAZ)?",layer) or (layer=="A-DETL-GENF" and re.search(r"(?:^|[^A-Z])DOOR(?:[^A-Z]|$)",e.dxf.name.upper())):
                if e.mcount!=1:continue
                if re.search(r"\b(?:ELEVATOR|LIFT) DOORS?\b",re.sub("[^A-Z]+"," ",e.dxf.name.upper())):
                    box=bbox.extents([e],fast=True)
                    # Trace visible physical door linework before falling back to
                    # an uncertain jamb seam. Keep insert edges out of wall spans.
                    native=[part for part in e.virtual_entities() if part.dxf.layer.upper()=="A-DOOR"
                            and part.dxftype() in ("LINE","ARC") and visible(part)]
                    if len(native)>=3:
                        counts=[len(row) for row in straight]
                        for part in native:add(part,handle)
                        for row,count in zip(straight,counts):del row[count:]
                    elif box.has_data:elevator_doors.append((handle,xy(box.extmin),xy(box.extmax)))
                frame=[p for p in e.virtual_entities() if p.dxftype()=="LINE" and
                       p.dxf.layer.upper()=="A-DOOR-FRAM" and visible(p)]
                if not frame:continue
                box=bbox.extents(frame,fast=True)
                if box.has_data:
                    doors.append((handle,xy(box.extmin),xy(box.extmax)))
                    frames[handle]=[LineString([xy(p.dxf.start),xy(p.dxf.end)]) for p in frame]
                    for part in frame:
                        edges.append(LineString([xy(part.dxf.start),xy(part.dxf.end)]))
                        handles.append(handle)
            elif wall_layer(layer) or layer in ("A-GLAZ-CURT","A-GLAZ-CWMG","A-FLOR-HRAL","C-PROP-LINE"):
                for child in e.virtual_entities():
                    if child.dxf.layer!="0" and not visible(child):
                        continue
                    for part in child.virtual_entities() if child.dxftype()=="LWPOLYLINE" else [child]:
                        add(part,handle)
        elif e.dxftype()=="HATCH":
            if layer in ("A-FLOR-PATT","A-FLOR","A-WALL","I-WALL","A-WALL-PATT"):
                for outline in from_hatch(e):
                    coords=[xy(p) for p in outline.flattening(.2/mm)]
                    if len(coords)>2 and math.dist(coords[0],coords[-1])<.01:
                        edges.append(LineString(coords))
                        handles.append(handle)
        elif wall_layer(layer) or layer in ("A-FLOR","A-FLOR-OTLN","A-AREA"):
            for part in e.virtual_entities() if e.dxftype()=="LWPOLYLINE" else [e]:
                add(part,handle)
        if len(edges)>30000:
            raise ValueError("Split the wall geometry into smaller sheets.")
    if not edges:
        return lambda p: None
    bridges={}
    # A threshold must have two aligned wall ends at the exact extents of
    # one visible door insert. Retain actual endpoints, never snap a wall.
    for axis,spans in enumerate(straight):
        ends=sorted((hi,x) for x,lo,hi in spans)
        starts=sorted((lo,x) for x,lo,hi in spans)
        from bisect import bisect_left, bisect_right
        def near(values,y):
            return values[bisect_left(values,(y-1.98,)):bisect_right(values,(y+1.98,math.inf))]
        candidates={}
        for handle,a,b in doors:
            door=drawing.entitydb[handle]
            if abs(math.sin(math.radians(door.dxf.rotation+90*(1-axis))))>1e-7:continue
            lo,hi=a[1-axis],b[1-axis]
            if not 450<=hi-lo<=2600:continue
            for t,x in near(ends,lo):
                if not a[axis]<=x<=b[axis]:continue
                for u,y in near(starts,hi):
                    if not a[axis]<=y<=b[axis] or abs(x-y)>1.98:continue
                    if abs((u-t)-(hi-lo))>1.98:continue
                    pts=((x,t),(y,u)) if axis==0 else ((t,x),(u,y))
                    if len(candidates)>30000:raise ValueError("Split excessive door geometry.")
                    candidates.setdefault(pts,set()).add(handle)
        for pts,ids in candidates.items():
            if len(ids)!=1:continue
            handle=next(iter(ids))
            error=max(min(line.distance(Point(pt)) for line in frames[handle]) for pt in pts)
            if error>1.98:continue
            bridges[len(edges)]=dict(handle=handle,width=math.dist(*pts),error=error,_span=pts)
            edges.append(LineString(pts))
            handles.append(handle)
    # Topology only. Use an elevator door footprint across collinear
    # jamb seams. Never extend the physical wall or infer a penetration.
    for handle,a,b in elevator_doors:
        axis=0 if b[0]-a[0]<b[1]-a[1] else 1
        if b[axis]-a[axis]>450 or b[1-axis]-a[1-axis]<600:
            continue
        rows={}
        for x,lo,hi in straight[axis]:
            if a[axis]<=x<=b[axis]:
                rows.setdefault(round(x,2),[]).append((lo,hi))
        for x,row in rows.items():
            end=None
            for lo,hi in sorted(row):
                if end is not None and 2<lo-end<100 and a[1-axis]<=end<lo<=b[1-axis]:
                    pts=[(x,y) if axis==0 else (y,x) for y in (end,lo)]
                    # Keep rooms distinct, but never certify an oversized seam.
                    bridges[len(edges)]=dict(handle=handle,width=lo-end,error=lo-end)
                    edges.append(LineString(pts))
                    handles.append(handle)
                end=hi if end is None else max(end,hi)
    edge_index=STRtree(edges)
    # Leave room for rounding on the 0.01 mm topology grid.
    links=set()
    endpoints=set()
    for i,edge in enumerate(edges):
        for end in [edge.coords[0],edge.coords[-1]]:
            if end in endpoints:continue
            endpoints.add(end)
            pt=Point(end)
            for j in edge_index.query(pt,predicate="dwithin",distance=1.99):
                if j==i:continue
                length=pt.distance(edges[j])
                if .001<length<=1.99:
                    if len(links)>60000:raise ValueError("Too many boundary junctions.")
                    target=nearest_points(pt,edges[j])[1].coords[0]
                    links.add(tuple(sorted((end,target))))
    # Revit exports may repeat the same face thousands of times.
    # Keep provenance on the original edge index, deduplicate only topology.
    unique={tuple(edge.coords):edge for edge in edges}
    network=union_all([*unique.values(),*(LineString(pair) for pair in sorted(links))],grid_size=.01)
    polygons=[p for p in get_parts(polygonize(get_parts(network))) if p.area>=200000 and p.is_valid]
    index=STRtree(polygons)
    cache={}
    def locate(p):
        ids=index.query(Point(xy(p)),predicate="within")
        if len(ids)!=1:
            return None
        key=int(ids[0])
        if key in cache:
            return cache[key]
        poly=polygons[key]
        rings=[]
        for line in [poly.exterior,*poly.interiors]:
            pts=[project(Vec2(x/mm,y/mm)) for x,y in line.coords[:-1]]
            if None in pts or len(pts)>4096:
                return None
            rings.append(pts)
        border=poly.boundary.buffer(.02)
        used=[int(i) for i in edge_index.query(border,predicate="intersects") if edges[i].intersection(border).length>1]
        if not used:
            return None
        result=dict(rings=rings,supplemental=exterior,layers=sorted({sources.get(handles[i],"") for i in used}),printed=[],area=poly.area/1e6,curved=any(i in arcs for i in used),
                    doors=[bridges[i] for i in used if i in bridges],
                    walls=sorted(set(handles[i] for i in used if i not in bridges)))
        if result["curved"]:
            result["curveError"]=max(errors[i] for i in used if i in arcs)
        cache[key]=result
        return result
    def recover(labels, view):
        """Expose the remaining faces of the same noded wall network."""
        from hashlib import sha256
        from shapely import Polygon
        from shapely.ops import polylabel
        scale=view["mmPerPoint"]
        def xy_sheet(p):
            return p["x"]*scale,p["y"]*scale
        def shape(rings):
            coords=[[xy_sheet(p) for p in ring] for ring in rings]
            return Polygon(coords[0],coords[1:])
        occupied=[]
        loose=[]
        for tag in labels:
            if tag.get("annotation"):
                continue
            region=tag.get("region")
            room=tag.get("room")
            if region or room:
                poly=shape(region["rings"] if region else [room["points"]])
                if poly.is_valid:
                    occupied.append(poly)
            else:
                loose.append(tag)
        known=STRtree(occupied)
        tags=STRtree([Point(xy_sheet(t["point"])) for t in loose])
        recovered=[]
        skipped=0
        # A labelled void stays excluded even when it forms its own face.
        holes=STRtree([Polygon(h) for p in occupied for h in p.interiors])
        budget=65000
        # Work on full faces only. Sliver cells in wall cavities, clipped
        # outlines and standalone columns are not floor area.
        for poly in polygons:
            if poly.area<500000 or 2*poly.area/poly.length<180:
                continue
            if len(recovered)>=512 or len(recovered)+len(labels)>=10000 or budget<=0:
                skipped+=1
                continue
            p=poly.representative_point()
            region=locate(Vec2(p.x/mm,p.y/mm))
            if not region or not any("WALL" in layer for layer in region["layers"]):
                continue
            face=shape(region["rings"])
            if not face.is_valid:
                skipped+=1
                continue
            if len(holes.query(face,predicate="within")):
                continue
            if any(face.intersection(occupied[int(i)]).area>0 for i in known.query(face)):
                continue
            if face.buffer(-250).is_empty:
                continue
            if region.get("curveError",0)>2 or any(d.get("error",math.inf)>2 for d in region["doors"]):
                skipped+=1
                continue
            matches=[loose[int(i)] for i in tags.query(face,predicate="contains")]
            budget-=sum(len(r) for r in region["rings"])*max(1,len(matches))
            if budget<0:
                skipped+=1
                continue
            if matches:
                for tag in matches:
                    tag["region"]=region
                continue
            point=polylabel(poly,tolerance=25)
            anchor=project(Vec2(point.x/mm,point.y/mm))
            if anchor is None:
                continue
            # Native coordinates and viewport identity survive label order,
            # reversed edges and identical repeated linework.
            key=sha256(poly.normalize().wkb).hexdigest()[:24]
            recovered.append(dict(viewport=view["viewport"],layout=view["layout"],
                handle="CELL_"+key,kind="label",reason="Unclassified enclosure",
                point=anchor,region=region,check=None,method="Native wall enclosure"))
        view["skippedCells"]=skipped
        return sorted(recovered,key=lambda t:t["handle"])
    locate.recover=recover
    locate.traces=lambda labels: apartment_traces(labels,polygons,cache,project,mm)
    return locate



def apartment_traces(labels, polygons, cache, project, mm):
    """Review geometry only. Never extend an edge across open space."""
    from shapely import STRtree, union_all, get_parts
    keys={id(region):key for key,region in cache.items()}
    groups={}
    for h in labels:
        if h.get("annotation") or not h.get("region"):
            continue
        key=keys.get(id(h["region"]))
        if key is not None:
            groups.setdefault(key,set()).add(h.get("apartment"))
    if not groups:
        return []
    index=STRtree(polygons)
    additions={}
    for i,p in enumerate(polygons):
        # A closed thin cell between two tagged rooms is a possible wall.
        # Never borrow a common cell, shaft, or another apartment's face.
        if i in groups or p.area>2e6 or p.interiors or not p.buffer(-160).is_empty:
            continue
        adjacent={int(k) for k in index.query(p,predicate="touches") if k in groups
                  and p.boundary.intersection(polygons[k].boundary).length>2}
        names=set().union(*(groups[k] for k in adjacent))
        if len(adjacent)>=2 and len(names)==1 and None not in names:
            additions.setdefault(next(iter(names)),[]).append(p)
    result=[]
    for name in sorted({h["apartment"] for h in labels if h.get("apartment")}):
        ids={i for i,names in groups.items() if names=={name}}
        if not ids:
            continue
        walls=additions.get(name,[])
        merged=union_all([polygons[i] for i in ids]+walls)
        if not merged.is_valid:
            continue
        parts=[]
        for p in get_parts(merged):
            rings=[[project(Vec2(x/mm,y/mm)) for x,y in r.coords[:-1]] for r in [p.exterior,*p.interiors]]
            if any(None in r or len(r)>8192 for r in rings):
                break
            parts.append(rings)
        else:
            result.append(dict(name=name,parts=parts,cells=len(walls),
                               rooms=[h["handle"] for h in labels if h.get("apartment")==name and keys.get(id(h.get("region"))) in ids]))
    return result


def direct_room_paths(labels, marks, walls, scale):
    from shapely import LineString, STRtree, Polygon, Point
    def pair(p):
        return p["x"],p["y"]
    tree=STRtree([LineString([pair(a),pair(b)]) for a,b in walls])
    groups={}
    for h in labels:
        if h.get("region") and not h.get("annotation"):
            groups.setdefault(id(h["region"]),[]).append(h)
    for group in groups.values():
        h=group[0]
        if len(group)!=1 or not h.get("anchor") or not h.get("apartment"):
            continue
        if not (h.get("textPoint") or (h.get("room") or {}).get("gap",0)>2):
            continue
        rings=[[pair(p) for p in r] for r in h["region"]["rings"]]
        poly=Polygon(rings[0],rings[1:])
        if not poly.is_valid:
            continue
        for m in marks:
            if m["mode"]!="block" or m["code"] in ("PN","DB") or m.get("_touch",set())-{h["handle"]}:
                continue
            for p in [m["point"],m.get("strokeCenter",m["point"])]:
                ray=LineString([pair(p),pair(h["anchor"])])
                if not poly.contains(ray) or poly.boundary.distance(ray)*scale<=2 or len(tree.query(ray,predicate="dwithin",distance=2/scale)):
                    break
            else:
                m["directTag"]=h["handle"]


def room_tags(drawing, labels, visible, project, boundary):
    # The export writes a numbered tag as INSERT, name line(s), room ID.
    # Never group arbitrary neighbouring annotations by distance alone.
    by_handle={h["handle"]:h for h in labels}
    removed=set()
    for h in labels:
        if not re.match("[a-zA-Z]",h["reason"]) or h["handle"] in removed:
            continue
        n=int(h["handle"],16)
        block=drawing.entitydb.get(format(n-1,"X"))
        if not block or block.dxftype()!="INSERT" or not visible(block) or block.mcount!=1:
            continue
        if not re.search(r"TAG_ROOM.*NUMBER",block.dxf.name,re.I):
            continue
        lines=[]
        for i in range(3):
            k=format(n+i,"X")
            ent=drawing.entitydb.get(k)
            if not ent or ent.dxftype()!="MTEXT" or k not in by_handle or ent.dxf.layer!=block.dxf.layer:
                break
            if Vec2(ent.dxf.insert).distance(Vec2(block.dxf.insert))>8*ent.dxf.char_height:
                break
            if re.fullmatch(r"\d+[A-Z]\d+",by_handle[k]["reason"],re.I):
                anchor=project(Vec2(block.dxf.insert))
                traced=boundary(Vec2(block.dxf.insert))
                if not anchor or not traced:
                    break
                if traced is not h["region"]:
                    # An exported text origin can land inside the jamb. Never
                    # displace another full room or join lines across outlines.
                    old=h["region"]
                    if len(lines)!=1 or traced["supplemental"] or traced["area"]<1:
                        break
                    if old and not (old["area"]<1 and
                        {d["handle"] for d in old["doors"]} & {d["handle"] for d in traced["doors"]}):
                        break
                    h.update(jambVerified=bool(old),textPoint=h["point"],point=anchor,region=traced,room=None)
                if not lines:
                    break
                primary=h
                if len(lines)==2:
                    a,b=lines
                    if b["region"] is not a["region"] or b["point"]["y"]<=a["point"]["y"]:
                        break
                    name=a["reason"]+" "+b["reason"]
                    if not re.fullmatch(r"POWDER ROOM|PRIMARY BEDROOM|BEDROOM( \d+)?/ STUDY|STUDY/ BEDROOM",name,re.I):
                        break
                    primary=b if name.upper()=="PRIMARY BEDROOM" else a
                    primary["reason"]=name
                    primary["parts"]=[a["handle"],b["handle"]]
                    removed.add((a if primary is b else b)["handle"])
                if lines:
                    primary.update(anchor=anchor,tagHandle=block.dxf.handle,number=by_handle[k]["reason"].upper())
                break
            lines.append(by_handle[k])
    return [h for h in labels if h["handle"] not in removed]


def apartment_tags(drawing, labels, visible, project, boundary):
    # Follow model-space order. STYLE records can interrupt DXF handles.
    from collections import Counter
    by_id={h["handle"]:h for h in labels}
    numbers=Counter(h["reason"].upper() for h in labels)
    bubbles={}
    bubble_parts={}
    pending=[]
    for e in drawing.modelspace():
        if e.dxftype()=="INSERT":
            pending=[e] if visible(e) and e.mcount==1 and project(Vec2(e.dxf.insert)) else []
            continue
        if not pending:
            continue
        block=pending[0]
        if (len(pending)>3 or e.dxftype()!="MTEXT" or e.dxf.handle not in by_id or
                e.dxf.layer!=block.dxf.layer or not visible(e) or
                Vec2(e.dxf.insert).distance(Vec2(block.dxf.insert))>8*e.dxf.char_height):
            pending=[]
            continue
        pending.append(e)
        if len(pending)!=4:
            continue
        a,b,c=[by_id[p.dxf.handle] for p in pending[1:]]
        name=block.dxf.name.upper()
        if ("TAG_AREA-UNIT-BUBBLE" in name and re.fullmatch(r"[0-9,]+ SF",a["reason"],re.I)
                and re.fullmatch(r"\d+[A-Z]",b["reason"],re.I) and re.fullmatch(r"\d+ BED",c["reason"],re.I)):
            bubbles[b["reason"].upper()]=b["handle"]
            b["unitBubble"]=True
            bubble_parts[b["handle"]]=(a,b,c)
        if ("TAG-ROOM- KITCH_BATH" in name and a["reason"].upper()=="KITCHEN"
                and re.fullmatch(r"\d+[A-Z]\d+",b["reason"],re.I) and re.fullmatch(r"TYPE \w+",c["reason"],re.I)
                and a.get("region") and boundary(Vec2(block.dxf.insert)) is a["region"]):
            a.update(tagHandle=block.dxf.handle,anchor=project(Vec2(block.dxf.insert)),number=b["reason"].upper())
            c["annotation"]=True
    # Retain the raw tags. Only a unique linked component can be excluded
    # from the missing-room count. Orphan and duplicate labels stay visible.
    owners=Counter(h["number"] for h in labels if h.get("number") and h.get("tagHandle"))
    for h in labels:
        value=h["reason"].upper()
        if owners[value]==1 and numbers[value]==1 and not h.get("region"):
            h["annotation"]=True
        match=re.fullmatch(r"(\d+[A-Z])\d+",h.get("number",""))
        if match and match[1] in bubbles and numbers[match[1]]==numbers[match[0]]==1:
            h.update(apartment=match[1],bubble=bubbles[match[1]])
            parts=bubble_parts[h["bubble"]]
            if all(not part.get("region") for part in parts):
                for part in parts:
                    part["annotation"]=True


def partition_witnesses(group, marks, walls, handles, scale):
    # A clear route to one numbered tag must also be blocked by distinct
    # wall faces toward every rival. A tangent or endpoint proves nothing.
    from shapely import LineString, Point, STRtree
    if not 2<=len(group)<=32 or not all(h.get("anchor") and h.get("number") and h.get("apartment") for h in group):
        return
    if len({h["apartment"] for h in group})!=1 or len({h["number"] for h in group})!=len(group):
        return
    def xy(p):
        return p["x"],p["y"]
    lines=[LineString([xy(a),xy(b)]) for a,b in walls]
    tree=STRtree(lines)
    band=2/scale
    def verify(p,owner):
        proof=set()
        for h in group:
            ray=LineString([xy(p),xy(h["anchor"])])
            if ray.length<=band:
                return None
            if h["handle"]==owner:
                if len(tree.query(ray,predicate="dwithin",distance=band)):
                    return None
                continue
            points=[]
            for i in tree.query(ray,predicate="crosses"):
                wall=lines[i]
                hit=wall.intersection(ray)
                if not isinstance(hit,Point) or min(hit.distance(wall.boundary),hit.distance(ray.boundary))<=band:
                    continue
                if any(hit.distance(q)<=2*band for q in points):
                    continue
                points.append(hit)
                proof.add(handles[i])
            if len(points)<2:
                return None
        return proof
    for m in marks:
        owner=m.get("pathOwner")
        if not owner or owner!=m.get("zoneOwner",owner) or not any(h["handle"]==owner for h in group):
            continue
        proof=verify(m["point"],owner)
        if proof and len(proof)>=2 and ("strokeCenter" not in m or verify(m["strokeCenter"],owner)):
            m["partitions"]=sorted(proof)


def door_closures(labels, mm):
    # Every gap must coincide with both endpoints of a distinct measured
    # threshold. Never treat a matching width alone as evidence.
    for h in labels:
        room=h.get("room")
        gaps=room.pop("_breaks",[]) if room else []
        region=h.get("region")
        if not gaps or not region or region["supplemental"]:
            continue
        used=[]
        for gap in gaps:
            pts=[(x*mm,y*mm) for x,y in gap]
            matches=[d for d in region["doors"] if "_span" in d and d["error"]<=1.98 and
                     any(max(math.dist(a,b) for a,b in zip(pts,span))<=1.98
                         for span in (d["_span"],d["_span"][::-1]))]
            if len(matches)!=1 or matches[0]["handle"] in used:
                break
            used.append(matches[0]["handle"])
        else:
            room["thresholds"]=used
    for h in labels:
        for door in (h.get("region") or {}).get("doors",[]):
            door.pop("_span",None)


def recessed_paths(labels, marks, walls, scale):
    # A block can be hosted inside a partition. Require two returns at the
    # wall and an unobstructed path from both projecting tips to one tag.
    from shapely import LineString, Point, STRtree
    def xy(p):
        return p["x"],p["y"]
    band=2/scale
    index=STRtree([LineString([xy(a),xy(b)]) for a,b in walls])
    tags=[h for h in labels if re.match("[A-Za-z]",h["reason"])]
    for m in marks:
        if m["code"] not in ("PN","DB"):
            continue
        tips=set()
        for a,b in m.get("_lines",[]):
            for end,tip in ((a,b),(b,a)):
                p,q=Point(xy(end)),Point(xy(tip))
                if len(index.query(p,predicate="dwithin",distance=band)) and not len(
                        index.query(q,predicate="dwithin",distance=band)):
                    if (q.x-p.x)*(p.x-m["point"]["x"])+(q.y-p.y)*(p.y-m["point"]["y"])>0:
                        tips.add(xy(tip))
        if len(tips)!=2 or math.dist(*tips)<=band:
            continue
        candidates=[]
        for h in tags:
            target=xy(h.get("anchor",h["point"]))
            if all(not len(index.query(LineString([tip,target]),predicate="dwithin",distance=band))
                   for tip in tips):
                candidates.append(h)
        if len(candidates)==1 and candidates[0].get("region") and m.get("_touch")=={candidates[0]["handle"]}:
            m["wallOwner"]=candidates[0]["handle"]
        if len(candidates)==1 and not candidates[0].get("region") and not m.get("_touch"):
            m["openFaceOwner"]=candidates[0]["handle"]


def compartment_owners(poly, group, scale):
    # Separate fixture review only. A narrow service channel is not a
    # measured wall. Never replace rings, areas or native insertions.
    from shapely import get_parts, Point
    def point(p):
        return Point(p["x"],p["y"])
    def classify(clearance):
        parts=list(get_parts(poly.buffer(-clearance/scale)))
        if len(parts)<len(group) or len(parts)>64:
            return {}
        selected={}
        for h in group:
            ids=[i for i,part in enumerate(parts) if part.contains(point(h["anchor"]))]
            if len(ids)!=1 or ids[0] in selected:
                return {}
            selected[ids[0]]=h["handle"]
        return {handle:parts[i] for i,handle in selected.items()}
    # Require the same separation on both sides of the uncertainty band.
    low,high=classify(48),classify(52)
    if not low or not high:
        return None
    for h in group:
        h["compartment"]=True
    def owner(p):
        hits=[]
        for parts in (low,high):
            ids=[key for key,part in parts.items() if part.contains(p)]
            if len(ids)!=1:
                return None
            hits.append(ids[0])
        return hits[0] if hits[0]==hits[1] else None
    return owner


def ownership_paths(group, marks, scale):
    from shapely.geometry import Point, Polygon, LineString
    def xy(p):
        return (p["x"],p["y"])
    rings=[[xy(p) for p in line] for line in group[0]["region"]["rings"]]
    poly=Polygon(rings[0],rings[1:])
    if not poly.is_valid:
        return
    band=2/scale
    shared=1<len(group)<=32 and all(h.get("anchor") for h in group)
    if shared:
        outer=poly.buffer(band)
        shared=all(poly.contains(Point(xy(h["anchor"]))) and
                   poly.boundary.distance(Point(xy(h["anchor"])))>band for h in group)
    zone=compartment_owners(poly,group,scale) if shared else None
    if not shared and not any(m.get("_lines") for m in marks):
        return
    left,bottom,right,top=poly.bounds
    for m in marks:
        if m["mode"]!="block":
            continue
        start=Point(xy(m["point"]))
        if m.get("_lines"):
            for a,b in m["_lines"]:
                if (max(a["x"],b["x"])<left or min(a["x"],b["x"])>right or
                    max(a["y"],b["y"])<bottom or min(a["y"],b["y"])>top):
                    continue
                segment=LineString([xy(a),xy(b)])
                if not segment.intersects(poly):
                    continue
                m.setdefault("_touch",set()).add(group[0]["handle"])
                if not poly.covers(start) and segment.intersects(poly.exterior):
                    if segment.intersection(poly.exterior).length>band:
                        m["flush"]=group[0]["handle"] if len(group)==1 else ""
                    for end in (a,b):
                        q=Point(xy(end))
                        if poly.contains(q) and q.distance(poly.boundary)>band:
                            m["face"]=end
        if not shared or not poly.contains(start):
            continue
        component=zone(start) if zone else None
        clear=[]
        for h in group:
            path=LineString([start,xy(h["anchor"])])
            if poly.contains(path) and path.distance(poly.boundary)>band:
                clear.append(h["handle"])
            elif outer.covers(path):
                break  # grazing a wall is inconclusive, not a blocked path
        else:
            if component and (not clear or component in clear):
                m["zoneOwner"]=component
            if len(clear)==1 and (not component or component==clear[0]):
                m["pathOwner"]=clear[0]


# Visible block references and traced rooms are separate evidence classes.
# Only drawing proposals use these records. They never enter approved placements.
def symbol_picture(insert,visible):
    # Isolated block thumbnail only. No sheet title, coordinates or surrounding plan.
    from PIL import Image,ImageDraw
    from io import BytesIO
    import base64
    from itertools import islice
    from ezdxf.path import make_path
    try:
        paths=[]
        parts=insert.virtual_entities() if insert.dxftype()=="INSERT" else [insert]
        for part in islice(parts,96):
            if part.dxftype() not in ("LINE","ARC","CIRCLE","LWPOLYLINE","POLYLINE") or not visible(part):
                continue
            pts=[(v.x,v.y) for v in islice(make_path(part).flattening(0.05,segments=8),129)]
            if len(pts)>128:
                return ""
            if len(pts)>1:
                paths.append(pts)
        if not paths:
            return ""
        xs,ys=zip(*(p for row in paths for p in row))
        x,y=min(xs),max(ys)
        factor=116/max(max(xs)-x,y-min(ys))
        image=Image.new("L",(128,128),255)
        pen=ImageDraw.Draw(image)
        for row in paths:
            pen.line([((u-x)*factor+6,(y-v)*factor+6) for u,v in row],fill=0,width=2)
        buf=BytesIO()
        image.save(buf,format="PNG")
        return base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return ""


def trade_geometry(drawing, layout, visible, project, labels, mm_per_point):
    from shapely.geometry import Polygon
    from shapely.ops import polylabel
    rules = [
        ("P", "CWR", r"^(?:P )?(?:DOMESTIC )?COLD WATER RISER$"),
        ("P", "HWR", r"^(?:P )?(?:DOMESTIC )?HOT WATER RISER$"),
        ("M", "SAR", r"^(?:M )?SUPPLY (?:AIR |DUCT )?RISER$"),
        ("M", "RAR", r"^(?:M )?RETURN (?:AIR |DUCT )?RISER$"),
        ("M", "EAR", r"^(?:M )?EXHAUST (?:AIR |DUCT )?RISER$"),
        ("E", "ELR", r"^(?:E )?(?:ELECTRICAL|POWER|FEEDER) RISER$"),
        ("P", "SS", r"^(?:P )?(?:SANITARY|SOIL|WASTE) STACK$"),
        ("P", "VS", r"^(?:P )?VENT STACK$"),
        ("P", "ST", r"^(?:P )?(?:STORM|RAIN WATER|ROOF) (?:LEADER|STACK)$"),
        ("P", "RD", r"\bROOF DRAIN\b"),
        ("E", "SW", r"^(?:E )?(?:LIGHT|LIGHTING) SWITCH$"),
        ("FP", "FS", r"^(?:FP )?FIRE (?:SPRINKLER )?(?:SERVICE ENTRY|SUPPLY INLET)$"),
        ("P", "WS", r"^\s*(?:P )?(?:DOMESTIC (?:COLD )?WATER (?:SERVICE (?:ENTRY|INLET)|SUPPLY INLET)|DCW (?:SERVICE ENTRY|SUPPLY INLET))\s*$"),
        ("P", "DW", r"\bDISH ?WASHER\b"),
        ("P", "WM", r"\bWASHING MACHINE\b"),
        ("P", "HR", r"^(?:P )?(?:HWR|(?:DOMESTIC )?HOT WATER RETURN) (?:CONNECTION|RISER|TAKEOFF)$"),
        ("P", "WH", r"\b(?:DOMESTIC )?(?:HOT )?WATER HEATER\b"),
        ("P", "HY", r"\bWALL HYDRANT\b"),
        ("P", "SG", r"\bSTEAM GENERATOR\b"),
        ("P", "HS", r"\bHAND ?SHOWER\b"),
        ("P", "WC", r"\b(?:TOILET|WC|WATER CLOSET)\b"),
        ("P", "SK", r"\b(?:SINK|LAVATORY|LAV|WASHBASIN)\b"),
        ("P", "DR", r"\b(?:DRAIN|FD)\b"),
        ("P", "TB", r"\b(?:TUB|BATHTUB)\b"),
        ("P", "SH", r"\bSHOWER ?HEAD\b"),
        ("M", "OA", r"^(?:M )?(?:OUTSIDE AIR|OUTDOOR AIR|FRESH AIR|OA) (?:INTAKE|LOUVER)$"),
        ("M", "EA", r"^(?:M )?(?:EXHAUST AIR|EXHAUST|EA) (?:LOUVER|TERMINATION|DISCHARGE)$"),
        ("M", "DB", r"\bDRYER BOX\b"),
        ("M", "AH", r"\b(?:AHU|AIR HANDLING UNIT)\b"),
        ("M", "EX", r"\bEXHAUST (?:GRILLE|REGISTER|DIFFUSER)\b"),
        ("M", "RA", r"\bRETURN (?:AIR )?(?:GRILLE|REGISTER|DIFFUSER)\b"),
        ("M", "FC", r"\b(?:FAN COIL UNIT|FCU)\b"),
        ("M", "EF", r"\bEXHAUST FAN\b"),
        ("M", "SA", r"\b(?:DIFFUSER|SUPPLY GRILLE)\b"),
        ("E", "XF", r"\b(?:ELECTRICAL )?TRANSFORMER\b"),
        ("E", "IT", r"\b(?:NID|DATA PANEL)\b"),
        ("E", "PN", r"\b(?:ELECTRICAL PANEL|PANELBOARD|PANEL)\b"),
        ("E", "EQ", r"^(?:E )?(?:DEDICATED RECEPTACLE|EQUIPMENT POWER CONNECTION|APPLIANCE OUTLET)$"),
        ("E", "RE", r"\b(?:RECEPTACLE|OUTLET)\b"),
        ("E", "LT", r"\b(?:LIGHT FIXTURE|LUMINAIRE)\b"),
        ("FP", "FR", r"^(?:FP )?(?:FIRE|FIRE SPRINKLER|SPRINKLER) RISER(?: ASSEMBLY)?$"),
        ("FP", "SP", r"^(?:(?:F|FP|FIRE|UPRIGHT|PENDENT|PENDANT|CONCEALED|SIDEWALL) )*SPRINKLER(?: ?HEAD)?(?: (?:UPRIGHT|PENDENT|PENDANT|CONCEALED|SIDEWALL|[0-9]+))*$"),
    ]
    walls, marks, groups = [], [], {}
    unknown, pictures, overflow = [], {}, 0
    fire_refs=set()
    def fire_reference(value):
        return re.search(r"\b(?:SPRINKLERS?|SPRINKLERHEAD|SPRINK|SPRK|SPKL|FIRE PROTECTION|FIRE SUPPRESSION|FIRE RISER|STANDPIPE|CHUVEIRO AUTOMATICO)\b",
                         re.sub("[^A-Z0-9]+"," ",value.upper()))
    strokes=[]
    def collect(part,layer):
        nonlocal overflow
        if not re.match(r"^(P|M|E|FP|F|A|I)[-_]",layer) or re.search(r"TEXT|ANNO|HATCH|DIM|GRID|DOOR|FURN|WIND",layer):
            return
        if part.dxftype()=="LINE":
            pts=[part.dxf.start,part.dxf.end]
        elif part.dxftype()=="ARC":
            from itertools import islice
            pts=list(islice(part.flattening(0.01),130))
            if len(pts)>129:
                return
        else:
            return
        for start,end in zip(pts,pts[1:]):
            a,b=project(Vec2(start)),project(Vec2(end))
            if a and b and math.hypot(a["x"]-b["x"],a["y"]-b["y"])*mm_per_point<=2200:
                if len(strokes)>=30000:
                    overflow+=1
                    return
                strokes.append([layer[:100],a["x"],a["y"],b["x"],b["y"]])
    wall_handles=[]
    def mark(trade, code, point, handle, source, mode):
        marks.append(dict(trade=trade, code=code, point=point, handle=handle,
                          source=source[:240], mode=mode))
        if len(marks)>5000:
            raise ValueError("Too many trade symbols in this layout.")

    def unresolved(entity,point,key,label):
        nonlocal overflow
        if len(unknown)>=2000 or (key not in pictures and len(pictures)>=96):
            overflow+=1
            return
        if key not in pictures:
            pictures[key]=dict(name=label[:140],layer=entity.dxf.layer.upper()[:100],image=symbol_picture(entity,visible))
        unknown.append(dict(handle=entity.dxf.handle,point=point,kind=list(pictures).index(key)))

    for e in drawing.modelspace().query("LINE INSERT CIRCLE LWPOLYLINE ARC TEXT MTEXT"):
        if not visible(e):
            continue
        layer = e.dxf.layer.upper()
        if e.dxftype() in ("TEXT","MTEXT"):
            if fire_reference(text(e)) and project(Vec2(e.dxf.insert)):
                fire_refs.add("Note "+e.dxf.handle)
            continue
        if (re.match(r"^(?:FP|F)[-_]",layer) or fire_reference(layer)) and len(fire_refs)<128:
            if e.dxftype()=="LINE":
                pos=e.dxf.start
            elif e.dxftype()=="INSERT":
                pos=e.ocs().to_wcs(e.dxf.insert)
            elif e.dxftype()=="LWPOLYLINE":
                pos=e[0][:2] if len(e) else None
            else:
                pos=e.ocs().to_wcs(e.dxf.center)
            if pos is not None and project(Vec2(pos)):
                fire_refs.add("Layer "+layer[:100])
        wall=wall_layer(layer)
        if not wall and e.dxftype() in ("LINE","ARC","LWPOLYLINE"):
            for part in e.virtual_entities() if e.dxftype()=="LWPOLYLINE" else [e]:
                collect(part,layer)
            continue
        if e.dxftype()=="ARC":
            continue
        if e.dxftype()=="LWPOLYLINE":
            if wall:
                for part in e.virtual_entities():
                    if part.dxftype()!="LINE":
                        continue
                    a,b=project(Vec2(part.dxf.start)),project(Vec2(part.dxf.end))
                    if a and b and a!=b:
                        walls.append([a,b])
                        wall_handles.append(e.dxf.handle)
                        if len(walls)>30000:
                            raise ValueError("Too many wall segments in this layout.")
            continue
        if e.dxftype()=="CIRCLE":
            # Preserve the exact center for exploded circular symbols. Do not
            # invent an insertion from an arbitrary set of unrelated lines.
            if e.dxf.handle and re.match(r"^(?:P|M|E|F|FP)[-_]",layer):
                origin=Vec2(e.ocs().to_wcs(e.dxf.center))
                center=project(origin)
                edge=project(origin+Vec2(e.dxf.radius,0))
                if center and edge:
                    radius=math.hypot(edge["x"]-center["x"],edge["y"]-center["y"])*mm_per_point
                    if 5<=radius<=600:
                        unresolved(e,center,("circle",layer,radius),"Circle R %.3f mm"%radius)
            continue
        if e.dxftype()=="LINE":
            if wall:
                a,b = project(Vec2(e.dxf.start)),project(Vec2(e.dxf.end))
                if a and b:
                    walls.append([a,b])
                    wall_handles.append(e.dxf.handle)
                    if len(walls)>30000:
                        raise ValueError("Too many wall segments in this layout.")
            continue
        if e.mcount>1:
            continue
        point=project(Vec2(e.ocs().to_wcs(e.dxf.insert)))
        if not point:
            continue
        name=re.sub("[^A-Z0-9]+"," ",e.dxf.name.upper()).strip()
        if fire_reference(name):
            fire_refs.add("Block "+e.dxf.handle+" "+e.dxf.name[:100])
        # Architectural provisions are evidence of coordination demand, not
        # terminal locations. They never enter the routable service catalog.
        if e.dxf.handle and not re.search(r"\b(?:TAG|NOTE|LEGEND|CLEARANCE|SYMBOL|DETAIL|SCHEDULE)\b",name):
            code=next((c for c,pattern in [("PTAC",r"\bPTAC[0-9]*\b"),("REFR",r"\bREFRIGERATOR\b"),("COOK",r"\bCOOKTOP\b")]
                       if re.search(pattern,name)),None)
            if code:
                mark("M" if code=="PTAC" else "E",code,point,e.dxf.handle,e.dxf.name,"concept")
                continue
        if layer.split("-")[0].split("_")[0] in ("FP","F","A","I"):
            accessory=next((c for c,pattern in [
                ("FDC","FIRE DEPARTMENT CONNECTION|FDC"),("FCV","(?:FLOOR |ZONE )?CONTROL VALVE(?: ASSEMBLY)?"),
                ("FWS","(?:WATER )?FLOW SWITCH"),("FTS","TAMPER SWITCH"),
                ("FTD","TEST AND DRAIN(?: ASSEMBLY)?"),("FPU","FIRE PUMP"),
                ("FSP","STANDPIPE(?: RISER)?"),("FBF","BACKFLOW PREVENTER")
            ] if re.fullmatch(r"(?:(?:FP|SPRINKLER) )?(?:"+pattern+r")",name)),None)
            if accessory and e.dxf.handle and (layer.startswith("F") or name.startswith(("FP ","SPRINKLER ","FIRE ","FDC","STANDPIPE"))):
                mark("FP",accessory,point,e.dxf.handle,e.dxf.name,"block")
                continue
        if re.search(r"\b(?:HOLDER|ACCESSORY|CONTROLS?|CABINETS?|SCREEN|PAPER|TAG|CLEARANCE|SIGN|LEGEND|NOTE|COVER|DETAIL|FAUCET|VALVE|PIPING|PIPE)\b",name):
            continue
        if re.search(r"\bSWITCH\b",name) and not re.fullmatch(r"(?:E )?(?:LIGHT|LIGHTING) SWITCH",name):
            if e.dxf.handle:
                unresolved(e,point,(e.dxf.name,layer),e.dxf.name)
            continue
        for trade,code,pattern in rules:
            if layer.split("-")[0].split("_")[0] not in (trade,"A","I","F" if trade=="FP" else trade):
                continue
            if re.search(pattern,name) and not (code=="PN" and layer[0]!="E"):
                mark(trade,code,point,e.dxf.handle,e.dxf.name,"block")
                # Project visible symbol strokes only. Never substitute for the insert.
                if code in ("PN","DB","SG","IT","HS","SH","WC","TB","SK","RE"):
                    lines=[]
                    for part in e.virtual_entities():
                        if part.dxftype()=="LINE" and visible(part) and part.dxf.layer in ("0",e.dxf.layer):
                            a,b=project(Vec2(part.dxf.start)),project(Vec2(part.dxf.end))
                            if not a or not b or len(lines)>=256:
                                lines=[]
                                break
                            lines.append((a,b))
                    marks[-1]["_lines"]=lines
                if trade=="P" and code in ("SH","WC"):
                    insert_strokes=[]
                    for part in e.virtual_entities():
                        if part.dxftype()=="LINE" and visible(part):
                            insert_strokes.extend((Vec2(part.dxf.start),Vec2(part.dxf.end)))
                        if len(insert_strokes)>512:
                            break
                    if 4<=len(insert_strokes)<=512:
                        xs,ys=zip(*insert_strokes)
                        center=project(Vec2((min(xs)+max(xs))/2,(min(ys)+max(ys))/2))
                        if center:
                            marks[-1]["strokeCenter"]=center
                break

        else:
            if re.match(r"^(?:S-COLS|G-ANNO|A-ANNO)(?:-|$)",layer) and not fire_reference(name):
                continue
            if not e.dxf.handle or re.search(r"\b(?:TITLE|BORDER|LOGO|FURNITURE|CHAIR|TABLE|WINDOW|DOOR|STAIR|DIMENSION|GRID|TEXT|ANNOTATION)\b",name):
                continue
            unresolved(e,point,(e.dxf.name,layer),e.dxf.name)

    for hit in labels:
        r=hit.get("region")
        if hit.get("annotation") or not r or r["supplemental"]:
            continue
        groups.setdefault(id(r),[]).append(hit)
    from shapely import STRtree, points
    anchors=STRtree(points([[s["point"]["x"],s["point"]["y"]] for s in unknown])) if unknown else None
    skipped=0
    for group in groups.values():
        ownership_paths(group,marks,mm_per_point)
        partition_witnesses(group,marks,walls,wall_handles,mm_per_point)
        tags=[h for h in group if re.fullmatch(
            r"(?:(?:PRIMARY )?BEDROOM|BATH(?:ROOM)?|KITCHEN|FOYER|CORRIDOR|REFUSE|UTILITY ROOM|LIVING(?:/FAMILY)?|STUDY|BEDROOM(?: \d+)?/ STUDY|STUDY/ BEDROOM|POWDER(?: ROOM)?|WIC|GALLERY|VESTIBULE)(?: \d+)?",h["reason"].upper())]
        if not tags:
            continue
        if len(tags)!=1 or len(group)!=1:
            skipped+=1
            continue
        h=tags[0]
        rings=[[(p["x"],p["y"]) for p in ring] for ring in h["region"]["rings"]]
        poly=Polygon(rings[0],rings[1:])
        if not poly.is_valid or poly.is_empty or len(rings[0])>4096:
            skipped+=1
            continue
        if anchors is not None:
            for index in anchors.query(poly,predicate="contains"):
                item=unknown[index]
                item["room"]=h["handle"] if "room" not in item else ""
        center=polylabel(poly,tolerance=max(0.1,50/mm_per_point))
        if center.distance(poly.boundary)*mm_per_point<300:
            skipped+=1
            continue
        for trade,code in [("E","LT"),("FP","SP"),("M","EX" if re.search("BATH|REFUSE|POWDER",h["reason"],re.I) else "SA")]:
            if trade=="M" and h["reason"].upper() in ("WIC","VESTIBULE","GALLERY","FOYER","CORRIDOR","UTILITY ROOM","KITCHEN"):
                continue
            from shapely.geometry import Point
            if any(m["trade"]==trade and m["code"]==code and poly.covers(Point(m["point"]["x"],m["point"]["y"])) for m in marks):
                continue
            mark(trade,code,dict(x=center.x,y=center.y),h["handle"],h["reason"],"concept")
    direct_room_paths(labels,marks,walls,mm_per_point)
    recessed_paths(labels,marks,walls,mm_per_point)
    for m in marks:
        m.pop("_lines",None)
        if len(m.pop("_touch",()))!=1:
            m.pop("face",None)
            m.pop("flush",None)
    return dict(fireReferences=sorted(fire_refs)[:128],layout=layout.name,mmPerPoint=mm_per_point,walls=walls,wallHandles=wall_handles,marks=marks,skipped=skipped,strokes=strokes,unclassified=dict(symbols=unknown,types=list(pictures.values()),overflow=overflow))

def layer_visible(drawing, entity, frozen):
    layer = entity.dxf.layer
    if layer.upper() in frozen or entity.dxf.get("invisible", 0):
        return False
    if layer in drawing.layers:
        record = drawing.layers.get(layer)
        if record.is_off() or record.is_frozen():
            return False
    return True


def dimension_values(label):
    # Keep the original caption and limits. Compare every printed representation.
    value=re.sub(r"^(?:P\.?L\.|TOTAL TRAVEL DISTANCE:?)\s+", "",label.strip())
    value=re.sub(r"\s+(?:BALCONY|TYP\.|MAX\.|MIN\. REAR YARD)$","",value)
    def inches(s):
        if re.fullmatch(r"\d+(?:\.\d+)?'",s):
            return float(s[:-1])*12
        return printed_inches(s)
    parts=re.fullmatch(r"(.+?)\s+\((\d+(?:\.\d+)?')\)",value)
    numbers=[inches(x) for x in (parts.groups() if parts else [value])]
    return numbers if all(v is not None and math.isfinite(v) for v in numbers) else []


def revit_dimension_id(entity):
    if not entity.has_xdata("REVIT"):
        return None
    tags=entity.get_xdata("REVIT")
    ids=[tags[i+2].value for i in range(len(tags)-3)
         if tuple(tags[i])==(1002,"{") and tuple(tags[i+1])==(1070,1)
         and tags[i+2].code==1000 and tuple(tags[i+3])==(1002,"}")]
    if len(ids)==1 and re.fullmatch(r"[1-9][0-9]*",ids[0]):
        return ids[0]
    return None


def check_equal_chains(checks, drawing, mm, paper_scale, separate=False):
    """Only a contiguous, unbranched dimension string establishes EQ."""
    groups = {}
    for c in checks:
        if c["label"].strip().upper() != "EQ":
            continue
        entity = drawing.entitydb[c["handle"]]
        a,b = c["anchors"]
        start,end = sorted((p["model"]["x"],p["model"]["y"]) for p in (a,b))
        dx,dy=end[0]-start[0],end[1]-start[1]
        length=math.hypot(dx,dy)
        if not length or not math.isfinite(length):
            continue
        if abs(dx)<1e-6:
            axis,base=1,start[0]
        elif abs(dy)<1e-6:
            axis,base=0,start[1]
        else:
            continue
        projected=math.dist(*(tuple(p["point"][k] for k in ("x","y")) for p in (a,b)))*paper_scale
        native=abs(entity.get_measurement())*mm
        if not all(math.isfinite(x) for x in (native,projected)):
            continue
        # A pair of center dimensions references a common wall face and
        # a distinct center witness. Separate strings by their witness geometry.
        d=entity.dxf
        witness=tuple(sorted(round(p[1-axis]*mm,5) for p in (d.defpoint2,d.defpoint3)))
        key=(c["viewport"],d.layer,axis,round(base,5),witness if separate else None)
        groups.setdefault(key,[]).append((min(start[axis],end[axis]),max(start[axis],end[axis]),length,native,projected,c))
    for rows in groups.values():
        rows.sort(key=lambda r:r[:2])
        chains=[]
        high=-math.inf
        for row in rows:
            if row[0]>high+1e-5:
                chains.append([])
            chains[-1].append(row)
            high=max(high,row[1])
        for chain in chains:
            if len(chain)<2 or any(abs(r[1]-s[0])>1e-5 for r,s in zip(chain,chain[1:])):
                continue
            # Adjacent Revit dimensions can share both baseline and witnesses.
            # Partition by explicit source identity only when every segment
            # belongs to a complete, contiguous multi-segment dimension.
            sources={}
            for row in chain:
                source=revit_dimension_id(drawing.entitydb[row[-1]["handle"]])
                sources.setdefault(source,[]).append(row)
            if len(sources)>1 and None not in sources and all(
                len(rows)>1 and all(abs(a[1]-b[0])<=1e-5 for a,b in zip(rows,rows[1:]))
                for rows in sources.values()
            ):
                for source,segments in sources.items():
                    measurements=[v for row in segments for v in row[2:5]]
                    for *_,c in segments:
                        c["delta"]=max(measurements)-min(measurements)
                        c["display"]=f"EQ · Revit {source} · chain of {len(segments)}"
                continue
            values=[v for row in chain for v in row[2:5]]
            if not separate:
                # Refine only where independent witness groups cover the entire span.
                parts=[dict(r[-1],delta=None) for r in chain]
                check_equal_chains(parts,drawing,mm,paper_scale,True)
                if all(p["delta"] is not None for p in parts):
                    for row,part in zip(chain,parts):
                        row[-1].update(part)
                    continue
            for *_,c in chain:
                c["delta"]=max(values)-min(values)
                c["display"]="EQ · chain of "+str(len(chain))


def building_evidence(drawing, viewport, bounds, unit, mm, visible, project):
    # Layer names identify review candidates, never load capacity or clear height.
    restrictions, notes, checks = [], [], []
    axes=[[],[]]
    for e in drawing.modelspace().query("LINE LWPOLYLINE TEXT MTEXT INSERT"):
        if not visible(e):
            continue
        layer = e.dxf.layer.upper()
        if e.dxftype() in ("TEXT", "MTEXT"):
            value = " ".join(text(e).split())
            if re.search(r"\b(?:AFF|CLG|CLNG|CEILING|SLAB|TOS|FFE|FINISHED FLOOR ELEVATION|SOFFIT|PADDING|PAD|Z\s*#?\d+)\b", value, re.I):
                pos = project(Vec2(e.dxf.insert))
                if pos:
                    notes.append(dict(handle=e.dxf.handle, point=pos, text=value[:180]))
        elif layer in ("S-GRID","A-GRID") and e.dxftype()=="LINE":
            a,b=Vec2(e.dxf.start),Vec2(e.dxf.end)
            if (b-a).magnitude*mm<1000:continue
            for i in (0,1):
                if abs(a[i]-b[i])*mm<.001 and len(axes[i])<256:
                    axes[i].append((a[i],min(a[1-i],b[1-i]),max(a[1-i],b[1-i]),e.dxf.handle))
        elif re.fullmatch(r"[AS]-COLS|S-(?:BEAM|FRAM|WALL|SLAB)(?:-FULL)?", layer):
            for part in e.virtual_entities() if e.dxftype() in ("LWPOLYLINE","INSERT") else [e]:
                if part.dxftype() != "LINE" or not visible(part):
                    continue
                a,b = project(Vec2(part.dxf.start)),project(Vec2(part.dxf.end))
                if a and b and a != b:
                    restrictions.append(dict(handle=e.dxf.handle, layer=layer, start=a, end=b))
    v = viewport.dxf
    frozen = {layer.upper() for layer in viewport.frozen_layers}
    for dim in cad_dimensions(drawing,viewport,bounds,unit*25.4/72,mm,evidence=True):
        entity = drawing.entitydb[dim["id"]]
        if not layer_visible(drawing,entity,frozen):
            continue
        label = dim["label"]
        # Preserve the annotation. A placeholder may carry a second line of
        # prose, so accept only one explicit value in the rendered CAD block.
        display=label
        if label.startswith(r"<>\X"):
            values=[text(t).strip() for t in entity.get_geometry_block() or []
                    if t.dxftype() in ("TEXT","MTEXT") and printed_inches(text(t).strip()) is not None]
            if len(values)==1:
                display=values[0]
        elif label.endswith(" S.G."):
            display=label[:-5].strip()
        if re.fullmatch(r'<>\s+(?:LOT|BUILDING)',label,re.I):
            values=[text(t).strip() for t in entity.get_geometry_block() or [] if t.dxftype() in ("TEXT","MTEXT")]
            if len(values)==1:
                display=values[0]
        display=re.sub(r'(?<=")\s+(?:LOT|BUILDING)$','',display,flags=re.I)
        shown = printed_inches(display) if mm == 25.4 else None
        delta = abs(dim["lengthMm"]-shown*25.4) if shown is not None else None
        extra=[]
        if shown is None and mm==25.4:
            captions=[display]
            if label.startswith(r"<>\X") or label in ("TOTAL TRAVEL DISTANCE:<>","TOTAL TRAVEL DISTANCE<>"):
                captions=[text(t) for t in entity.get_geometry_block() or [] if t.dxftype() in ("TEXT","MTEXT")]
            readings=[(s,dimension_values(s)) for s in captions if dimension_values(s)]
            if len(readings)==1:
                display,extra=readings[0]
                delta=max(abs(dim["lengthMm"]-x*mm) for x in extra)
        check=dict(viewport=v.handle,handle=dim["id"],label=label,delta=delta,measuredMm=dim["lengthMm"],display=display,anchors=dim["anchors"])
        # A rounded caption is not a control point. Require independent entity
        # measurement, reprojection and an exact match to CAD display precision.
        a,b=dim["start"],dim["end"]
        if delta is None:
            projected=math.hypot(a["x"]-b["x"],a["y"]-b["y"])*mm*v.view_height/(unit*v.height)
            check["geometryDelta"]=max(abs(projected-dim["lengthMm"]),abs(abs(entity.get_measurement())*mm-dim["lengthMm"]))
        else:
            projected=math.hypot(a["x"]-b["x"],a["y"]-b["y"])*mm*v.view_height/(unit*v.height)
            measured=abs(entity.get_measurement())*mm
            residual=max(abs(projected-dim["lengthMm"]),abs(measured-dim["lengthMm"]))
            review=dimension_review(entity,{**dim,"label":display},automatic_suffix=True)
            if review and review["explained"]:
                check.update(captionDelta=delta,delta=residual)
            else:
                check["delta"]=max(delta,residual)
                # Tells a caption that disagrees with sound linework apart from a real scale error.
                if check["delta"]>2:
                    check["geometryDelta"]=residual
        checks.append(check)
        if len(checks)>40000:
            raise ValueError("Too many viewport dimensions. Split the layout.")
    check_equal_chains(checks,drawing,mm,mm*v.view_height/(unit*v.height))
    for check in checks:
        if check["delta"] is not None and check["delta"]<=2:
            check.pop("geometryDelta",None)
    # Each native crossing retains both source handles. Never extrapolate
    # beyond either segment or use a control from a different viewport.
    controls=[]
    if max(map(len,axes))<256 and len(axes[0])*len(axes[1])<=4096:
        for x,y0,y1,h in axes[0]:
            for y,x0,x1,k in axes[1]:
                if x0<=x<=x1 and y0<=y<=y1:
                    point=project(Vec2(x,y))
                    if point:
                        controls.append(dict(vertical=h,horizontal=k,point=point,model=dict(x=x*mm,y=y*mm)))
    return dict(restrictions=restrictions, notes=notes, checks=checks,controls=controls)


def unit_boundaries(drawing, visible, project, scale, labels):
    """Area outlines are not wall faces. Only use explicit area boundary layers."""
    from shapely import LineString, Point, get_parts, polygonize, union_all
    edges = []
    for e in drawing.modelspace().query("LINE LWPOLYLINE"):
        if not re.fullmatch(r"A-(?:AREA|UNIT|APT|APARTMENT)-(?:BNDY|BOUNDARY)", e.dxf.layer, re.I) or not visible(e):
            continue
        for segment in e.virtual_entities() if e.dxftype()=="LWPOLYLINE" else [e]:
            if segment.dxftype()!="LINE":
                continue
            pts = [project(Vec2(p)) for p in (segment.dxf.start,segment.dxf.end)]
            if all(pts):
                edges.append(LineString([(p["x"]*scale,p["y"]*scale) for p in pts]))
                if len(edges)>20000:
                    raise ValueError("Too many area boundaries.")
    if not edges:
        return []
    from shapely import STRtree
    from shapely.ops import nearest_points
    index=STRtree(edges)
    links=[]
    for edge in edges:
        for xy in edge.coords:
            point=Point(xy)
            near=[edges[j] for j in index.query(point,predicate="dwithin",distance=1.999)
                  if edges[j].distance(point)>.001]
            if len(near)==1:
                links.append(LineString(nearest_points(point,near[0])))
    result=[]
    for poly in get_parts(polygonize(get_parts(union_all(edges+links,grid_size=.001)))):
        if not poly.is_valid or poly.area<1e6:
            continue
        inside=[l for l in labels if poly.contains(Point(l["point"]["x"]*scale,l["point"]["y"]*scale))]
        ids=[l for l in inside if l.get("unitBubble") or re.match(r"^(?:NET\s*:|UNIT\b|APT\b|APARTMENT\b)",l["reason"],re.I)]
        if len(ids)!=1 or poly.boundary.distance(Point(ids[0]["point"]["x"]*scale,ids[0]["point"]["y"]*scale))<=2:
            continue
        from shapely import Polygon
        members=[]
        for l in inside:
            if not l.get("region") or l in ids or l.get("annotation"):
                continue
            rings_mm=[[(p["x"]*scale,p["y"]*scale) for p in ring] for ring in l["region"]["rings"]]
            room=Polygon(rings_mm[0],rings_mm[1:])
            if room.is_valid and poly.covers(room) and poly.boundary.distance(Point(l["point"]["x"]*scale,l["point"]["y"]*scale))>2:
                members.append(l["handle"])
        rings=[[dict(x=x/scale,y=y/scale) for x,y in ring.coords[:-1]] for ring in [poly.exterior,*poly.interiors]]
        result.append(dict(handle=ids[0]["handle"],label=ids[0]["reason"],area=poly.area/1e6,
                           rooms=members,rings=rings))
    return result


def shape_modes(a,b):
    """Compare complete outlines, including holes, using a symmetric 2 mm envelope."""
    from shapely.affinity import scale, translate
    if not a.is_valid or not b.is_valid or len(a.interiors)!=len(b.interiors):
        return []
    result=[]
    for x,y,name in [(1,1,"translated"),(-1,1,"mirrored X"),(1,-1,"mirrored Y")]:
        moved=scale(a,xfact=x,yfact=y,origin="center")
        moved=translate(moved,b.centroid.x-moved.centroid.x,b.centroid.y-moved.centroid.y)
        if moved.boundary.buffer(2).covers(b.boundary) and b.boundary.buffer(2).covers(moved.boundary):
            result.append(name)
    return result


def compare_views(drawings,hits):
    from shapely import Polygon
    from shapely.affinity import scale, translate
    def polygon(rings,d):
        pts=[[(p["x"]*d["mmPerPoint"],p["y"]*d["mmPerPoint"]) for p in ring] for ring in rings]
        return Polygon(pts[0],pts[1:])
    def features(view):
        relevant=[l for l in hits if l["layout"]==view["layout"] and l["viewport"]==view["viewport"]]
        units=[]
        for unit in view["units"]:
            regions={l["handle"]:l["region"] for l in relevant if l["handle"] in unit["rooms"] and l["region"]}
            rooms={tuple((p["x"],p["y"]) for p in r["rings"][0]):polygon(r["rings"],view)
                   for r in regions.values() if not r["supplemental"]}
            units.append((unit["handle"],polygon(unit["rings"],view),list(rooms.values())))
        shafts=[]
        for l in relevant:
            tag=l["reason"].upper()
            match=re.search(r"\b(ELEVATOR|ELEV|FSAE|SHAFT|RISER|OPENING)\b",tag)
            if not match or re.search(r"\b(LOBBY|ROOM|CONTROL|MACHINE|EQUIPMENT)\b",tag):
                continue
            kind=match[1] if match[1] not in ("FSAE","ELEV") else "ELEVATOR"
            r=l["region"]
            if r and not r["supplemental"]:
                shafts.append((kind,l["handle"],polygon(r["rings"],view)))
            else:
                view["coordination"].append(l["handle"]+" · "+kind+" needs a closed outline")
        return units,shafts
    for d in drawings:
        d["coordination"]=[]
    records=[features(d) for d in drawings]
    if sum(len(u)+len(s) for u,s in records)>200:
        raise ValueError("Split the layout for unit and shaft review.")
    for i,a in enumerate(drawings):
        units,shafts=records[i]
        resolved={u[0] for u in units}
        for tag in hits:
            if tag["layout"]==a["layout"] and tag["viewport"]==a["viewport"] and tag["handle"] not in resolved and re.match(r"^(?:NET\s*:|UNIT\b|APT\b|APARTMENT\b)",tag["reason"],re.I):
                a["coordination"].append(tag["handle"]+" · "+tag["reason"]+" · missing or ambiguous unit boundary")
        for j,b in enumerate(drawings):
            if a["layout"]!=b["layout"]:
                continue
            targets,other=records[j]
            for handle,p,rooms in units:
                for dest,q,inner in targets:
                    if i==j and handle==dest:
                        continue
                    modes=shape_modes(p,q)
                    if not modes:
                        if round(p.area/92903.04)==round(q.area/92903.04):
                            a["coordination"].append(handle+" ↔ view "+b["viewport"]+" / "+dest+" · similar area, different outlines · hold")
                        continue
                    verified=[]
                    for mode in modes:
                        if len(rooms)<2 or len(rooms)!=len(inner):
                            continue
                        used=set()
                        for room in rooms:
                            moved=scale(room,xfact=-1 if mode=="mirrored X" else 1,yfact=-1 if mode=="mirrored Y" else 1,origin=p.centroid)
                            moved=translate(moved,q.centroid.x-p.centroid.x,q.centroid.y-p.centroid.y)
                            matches=[k for k,t in enumerate(inner) if k not in used and moved.boundary.buffer(2).covers(t.boundary) and t.boundary.buffer(2).covers(moved.boundary)]
                            if len(matches)!=1:
                                break
                            used.add(matches[0])
                        if len(used)==len(inner):
                            verified.append(mode)
                    status="room pattern candidate "+", ".join(verified) if verified else "outline only · room layout unconfirmed"
                    a["coordination"].append(handle+" ↔ view "+b["viewport"]+" / "+dest+" · "+status)
            if i==j:
                continue
            for kind,handle,p in shafts:
                matches=[dest for k,dest,q in other if k==kind and "translated" in shape_modes(p,q)]
                if matches:
                    a["coordination"].append(kind+" "+handle+" ↔ view "+b["viewport"]+" / "+", ".join(matches)+" · shape only · verify XY, openings and elevations")
                elif other or targets or b["marks"]:
                    a["coordination"].append(kind+" "+handle+" · no matching outline in view "+b["viewport"])


def floor_titles(layout, views):
    # Paper titles are hints only. Require a single nearby viewport and level.
    candidates = {}
    for e in layout.query("TEXT MTEXT"):
        if not layer_visible(layout.doc,e,set()):
            continue
        title = " ".join(text(e).upper().split())
        match = re.fullmatch(r"(?:PROPOSED )?(?:PLAN - )?(?:(\d+)(?:ST|ND|RD|TH) FLOOR|FLOOR (\d+))(?: PLAN)?",title)
        if not match:
            continue
        distances = []
        for view in views:
            v = view.dxf
            p = Vec2(e.dxf.insert)-Vec2(v.center)
            distance = math.hypot(max(0,abs(p.x)-v.width/2),max(0,abs(p.y)-v.height/2))
            if distance<=max(v.width,v.height)*.12:
                distances.append((distance,v.handle))
        distances.sort()
        if not distances or (len(distances)>1 and distances[0][0]>=distances[1][0]*.8):
            continue
        candidates.setdefault(distances[0][1],set()).add(match[1] or match[2])
    return {h:"Floor "+next(iter(values)) for h,values in candidates.items() if len(values)==1}


def architecture_scan(drawing,saved=None):
    drawings = []
    # Label insertion points in plotted points, never survey or outlet locations.
    hits = []
    for layout,views,bounds,paper_mm in drawing_frames(drawing,saved):
        unit=paper_mm*72/25.4
        # A redundant 1:1 paper-space viewport can survive in exported DXFs.
        if len(views)>1:
            views=[v for v in views if not (v.dxf.id==1 and v.dxf.status==1 and
                   Vec2(v.dxf.center).isclose(Vec2(v.dxf.view_center_point)) and
                   math.isclose(v.dxf.height,v.dxf.view_height))] or views
        if len(views)>32:
            raise ValueError("Split layouts containing more than 32 top views.")
        views.sort(key=lambda item: item.dxf.width * item.dxf.height, reverse=True)
        titles = floor_titles(layout, views)
        for view in views:
            first = len(hits)
            v = view.dxf
            ratio = v.height / v.view_height
            frozen = {layer.upper() for layer in view.frozen_layers}

            def visible(entity):
                return layer_visible(drawing,entity,frozen)

            project=projection(view,bounds,unit)

            locate = trace = None
            supplemental = None
            def boundary(p):
                nonlocal supplemental, trace
                if trace is None:
                    trace = floor_regions(drawing, visible, project)
                core = trace(p)
                if core is not None:
                    return core
                if supplemental is None:
                    supplemental = floor_regions(drawing, visible, project, True)
                return supplemental(p)

            def record(entity, handle):
                if not re.search(r"(?:^|-)(?:AREA|ROOM|RM|SPACE|UNIT|APTS?)(?:-|$)", entity.dxf.layer, re.I):
                    return
                if not visible(entity):
                    return
                label = " ".join(text(entity).split())
                if not label or len(label) > 68 or not re.search("[a-zA-Z]", label):
                    return
                point = project(Vec2(entity.dxf.insert))
                if point is None:
                    return
                nonlocal locate
                if locate is None:
                    locate = room_finder(drawing, visible, project)
                room = locate(Vec2(entity.dxf.insert)) if re.match("[a-zA-Z]",label) and not label.startswith("REQ") else None
                printed = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)\s*(?:SF|SQ\.?\s*FT\.?)",label,re.I)
                if printed:
                    region = boundary(Vec2(entity.dxf.insert))
                    if region is not None:
                        region["printed"].append(dict(handle=handle,sqft=float(printed.group(1))))
                hits.append(dict(viewport=v.handle,layout=layout.name, handle=handle, kind="label", point=point,
                                 reason=label, check=None, method="CAD text", room=room, region=boundary(Vec2(entity.dxf.insert)) if re.match("[a-zA-Z]",label) and not label.startswith("REQ") else None))
                if len(hits)>10000:
                    raise ValueError("Too many labels. Split the architectural file.")

            for item in drawing.modelspace().query("TEXT MTEXT INSERT"):
                if not visible(item):
                    continue
                if item.dxftype() != "INSERT":
                    record(item, item.dxf.handle)
                    continue
                for attr in item.attribs:
                    if not attr.is_invisible:
                        record(attr, attr.dxf.handle)
                block = item.block()
                if block is not None and any(e.dxftype() in ("TEXT","MTEXT") for e in block):
                    for child in item.virtual_entities():
                        if child.dxftype() in ("TEXT","MTEXT"):
                            record(child, item.dxf.handle)
            mm=MM_PER_UNIT.get(drawing.header.get("$INSUNITS"))
            if mm and ratio>0:
                hits[first:]=room_tags(drawing,hits[first:],visible,project,boundary)
                apartment_tags(drawing,hits[first:],visible,project,boundary)
                door_closures(hits[first:],mm)
                drawings.append(trade_geometry(drawing,layout,visible,project,
                    hits[first:],mm/(ratio*unit)))
                evidence = building_evidence(drawing,view,bounds,unit,mm,visible,project)
                drawings[-1]["building"] = evidence
                drawings[-1]["traces"]=trace.traces(hits[first:]) if hasattr(trace,"traces") else []
                drawings[-1]["units"]=unit_boundaries(drawing,visible,project,mm/(ratio*unit),hits[first:])
                drawings[-1].update(viewport=v.handle,title=titles.get(v.handle,""))
                if trace is None:
                    trace=floor_regions(drawing,visible,project)
                if hasattr(trace,"recover"):
                    added=trace.recover(hits[first:],drawings[-1])
                    room_limit=10000-len(hits)
                    hits.extend(added[:room_limit])
                    drawings[-1]["skippedCells"]+=max(0,len(added)-room_limit)
                if len(drawings)>64:
                    raise ValueError("Split drawings with more than 64 top views.")
    compare_views(drawings,hits)
    return dict(hits=hits, dimensions=[],drawings=drawings)


def plumbing_scan(drawing,saved=None):
    # Recognize the architectural symbol family from its geometry in model inches.
    if drawing.header.get("$INSUNITS") != 1:
        raise ValueError("This symbol profile requires inch-based model geometry.")
    laundry=laundry_labels(drawing,bbox)
    hits = []
    dimensions = {}
    for layout,views,bounds,paper_mm in drawing_frames(drawing,saved):
        unit=paper_mm*72/25.4
        for view in views:
            v=view.dxf
            project=projection(view,bounds,unit)
            for dim in cad_dimensions(drawing,view,bounds,unit*25.4/72,25.4):
                key=(layout.name,dim['id'])
                if key in dimensions:
                    continue
                source=drawing.entitydb[dim['id']]
                item=dimension_review(source,dim)
                if item:
                    dimensions[key]=dict(layout=layout.name,**item)
            for block in drawing.modelspace().query("INSERT"):
                if not block.dxf.layer.upper().startswith("P-SANR-FIXT") or not project(block.dxf.insert):
                    continue
                name = block.dxf.name.upper()
                parts = list(block.virtual_entities())
                def add(kind,p,reason):
                    xy=project(p)
                    if xy:
                        other,method=secondary_anchor(parts,kind,p,name)
                        if method.startswith('Dryer') and block.dxf.handle in laundry and other is not None:
                            method='W/D label '+laundry[block.dxf.handle]+' inside paired appliance edges. Box location unverified.'
                        hits.append(dict(layout=layout.name,handle=block.dxf.handle,kind=kind,point=xy,reason=reason,
                                         check=project(other) if other is not None else None,method=method))
                if 'WASHING MACHINE' in name:
                    ext=bbox.extents(parts)
                    if ext.has_data:
                        add('Washer',ext.center,'Laundry footprint. Verify washer box and dryer clearance.')
                if 'BATH' in name:
                    for e in parts:
                        if e.dxftype()=='ELLIPSE' and abs(e.dxf.major_axis.magnitude-.693)<.002:
                            add('Tub',e.dxf.center,'Tub symbol. Verify drain and overflow.')
                        if e.dxftype()!='ARC':
                            continue
                        r=e.dxf.radius
                        angle=(e.dxf.end_angle-e.dxf.start_angle)%360
                        if abs(r-7.256)<.002 and abs(angle-180)<.1:
                            add('WC',e.dxf.center,'Bowl arc center. Verify flange offset.')
                        if abs(r-1.181)<.002 and 64<angle<65:
                            add('Lav',e.dxf.center,'Basin symbol. Confirm trap and wall stub.')
                        if 'SHOWER' in name and abs(r-1.5)<.002 and abs(angle-180)<.1:
                            add('Shower',e.dxf.center,'Shower drain symbol. Check trap depth.')
                if 'KITCHEN' in name:
                    edges={}
                    for e in parts:
                        if e.dxftype()=='ELLIPSE' and abs(e.dxf.major_axis.magnitude-.591)<.002:
                            add('Sink',e.dxf.center,'Sink fitting group. Check drain offset.')
                        if e.dxftype()=='LINE':
                            a,b=[Vec2(round(p.x,4),round(p.y,4)) for p in (e.dxf.start,e.dxf.end)]
                            edges.setdefault(a,set()).add(b)
                            edges.setdefault(b,set()).add(a)
                    # The DW lettering is exploded into closed line contours.
                    glyphs={14:[],19:[]}
                    while edges:
                        pts=set()
                        todo=[next(iter(edges))]
                        while todo:
                            q=todo.pop()
                            if q not in pts:
                                pts.add(q)
                                todo.extend(edges.pop(q))
                        if len(pts) in glyphs:
                            xs,ys=zip(*pts)
                            dims=sorted([max(xs)-min(xs),max(ys)-min(ys)])
                            expected=(5,6) if len(pts)==14 else (6,8.2)
                            if all(abs(a-b)<.15 for a,b in zip(dims,expected)):
                                glyphs[len(pts)].append(Vec2((max(xs)+min(xs))/2,(max(ys)+min(ys))/2))
                    for a in glyphs[14]:
                        for b in glyphs[19]:
                            if abs(a.distance(b)-7.1)<.2:
                                add('DW',(a+b)*.5,'DW label center. Verify indirect connection to kitchen sink.')
    return dict(hits=hits,dimensions=list(dimensions.values()))


if __name__ == "__main__":
    try:
        drawing = ezdxf.readfile(sys.argv[1])
        saved=json.loads(sys.argv[6])
        if sys.argv[-1]=='--architecture':
            result=architecture_scan(drawing,saved)
        elif sys.argv[-1]=='--fixtures':
            result=plumbing_scan(drawing,saved)
        else:
            result=render(drawing,sys.argv[2],sys.argv[4],float(sys.argv[5]))
        with open(sys.argv[3], "w", encoding="utf-8") as metadata:
            json.dump(result,metadata,allow_nan=False)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
