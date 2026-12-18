"""WPR architecture-only review sheets. No reference or training inputs."""
import csv
import json
import math
import re
import sys
import zipfile
from fractions import Fraction
from ezdxf.math import Vec2 as qpoint

import ezdxf
from ezdxf import bbox, disassemble, units, zoom
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.collections import LineCollection
from matplotlib.figure import Figure

LIMIT = 2
TRADES = {
    'P': ('Plumbing', 'Water group links', 'Waste group links', 'Resolve individual outlets, stack positions, vents, slopes and supply.'),
    'M': ('Mechanical', 'Supply groups', 'Bath exhaust links', 'Confirm loads, returns, outside air, exhaust terminations and ceiling space.'),
    'S': ('Sprinkler', 'Trial head branches', 'Common feed study', 'No coverage calculation. Review obstructions, hazard, supply and hydraulics.'),
    'E': ('Electrical', 'Lighting groups', 'Wet-area loads', 'Confirm panel sites, protection, circuiting, controls and emergency loads.'),
}
ROOM = re.compile(r'^(BEDROOM|LIVING|BATH|KITCHEN|CORRIDOR)\b', re.I)


def views(doc):
    for layout in doc.layouts:
        if layout.name == 'Model':
            continue
        for vp in layout.viewports():
            v = vp.dxf
            if v.status <= 0 or v.handle == layout.dxf_layout.dxf.viewport_handle:
                continue
            if not vp.is_top_view or v.view_twist_angle or v.view_height <= 0 or v.height <= 0:
                raise ValueError('Unsupported viewport')
            top = v.center.y + v.height/2
            labels = [e for e in layout.query('MTEXT TEXT')
                      if abs(e.dxf.insert.y-top) < v.height/5
                      and abs(e.dxf.insert.x-v.center.x) < v.width*.55
                      and re.search(r'\b\d+(?:TH|ST|ND|RD) FL', e.plain_text(), re.I)]
            if len(labels) != 1:
                raise ValueError('Ambiguous floor title')
            name = re.search(r'\b(\d+)(?:TH|ST|ND|RD) FL', labels[0].plain_text(), re.I)[1]
            yield name, v.view_center_point, v.view_height*v.width/v.height, v.view_height


def discrepancy(e):
    label = next((a.plain_text() for a in e.virtual_entities() if a.dxftype() == 'MTEXT'), '')
    match = re.fullmatch(r"""(?:(\d+)'[- ]*)?(\d+)(?: (\d+/\d+))?"(?: S.G.)?""", label)
    if not match:
        return None
    feet, inches, fraction = match.groups()
    return abs(e.get_measurement()-12*int(feet or 0)-int(inches)-float(Fraction(fraction or '0')))*25.4


def extract(model, view):
    name, center, width, height = view

    def inside(p):
        return abs(p.x-center.x) < width/2 and abs(p.y-center.y) < height/2

    rooms, groups, base, checks = [], [], [], []
    for e in model:
        kind, layer = e.dxftype(), e.dxf.layer
        if kind == 'DIMENSION' and e.dxf.dimtype % 8 == 0 and inside(e.dxf.defpoint2):
            delta = discrepancy(e)
            if delta is not None:
                checks.append((name, e.dxf.handle, delta, 'OVER' if delta > LIMIT else 'OK'))
        if kind in ('MTEXT', 'TEXT') and inside(e.dxf.insert):
            match = ROOM.match(e.plain_text().strip().upper())
            if match:
                rooms.append((match[1], tuple(e.dxf.insert)[:2]))
        if not layer.startswith(('A-WALL', 'I-WALL', 'A-GLAZ', 'A-DOOR', 'A-COLS',
                                 'S-STRS', 'P-SANR-FIXT', 'Q-CASE', 'A-FLOR')):
            continue
        if kind in ('HATCH', 'DIMENSION') or re.search('IDEN|PATT|ANNO', layer):
            continue
        if kind == 'INSERT' and layer.startswith('P-SANR-FIXT') and inside(e.dxf.insert):
            bounds = bbox.extents([e])
            if bounds.has_data:
                groups.append(tuple(bounds.center)[:2])
        for q in disassemble.recursive_decompose([e]):
            if q.dxftype() in ('LINE', 'LWPOLYLINE', 'ARC', 'CIRCLE', 'ELLIPSE', 'SPLINE'):
                points = [tuple(p)[:2] for p in disassemble.make_primitive(q, max_flattening_distance=.01).vertices()]
                if len(points) > 1 and all(inside(p) for p in (qpoint(points[0]), qpoint(points[-1]))):
                    base.append(points)
    if not base or not groups or not any(t == 'LIVING' for t, _ in rooms):
        raise ValueError('Insufficient room or fixture evidence')
    return rooms, groups, base, checks


def study(trade, rooms, groups):
    # Room tags and block bounds are proxies, never surveyed device positions.
    zones = sorted(p for t, p in rooms if t == 'LIVING')
    lines = [[], []]
    nodes = []
    for n, z in enumerate(zones, 1):
        def local(p):
            return min(zones, key=lambda a: math.dist(p, a)) == z

        wet = [p for p in groups if local(p)]
        spaces = [(t, p) for t, p in rooms if local(p)]
        if not wet:
            raise ValueError('Unresolved wet group')
        hub = tuple(sum(values)/len(wet) for values in zip(*wet))
        if trade != 'P':
            hub = tuple((x+y)/2 for x, y in zip(hub, z))
        nodes.append((hub, {'P':'R','M':'U','S':'B','E':'DB'}[trade]+str(n)))
        if trade == 'P':
            targets = [wet, wet]
        elif trade == 'E':
            targets = [[p for _, p in spaces], wet]
        elif trade == 'M':
            targets = [[p for t, p in spaces if t in ('BEDROOM','LIVING','KITCHEN')],
                       [p for t, p in spaces if t == 'BATH']]
        else:
            targets = [[p for _, p in spaces], []]
            if n > 1:
                prev = next(p for p, tag in nodes if tag == 'B'+str(n-1))
                lines[1].append([prev, (hub[0],prev[1]), hub])
        for i, points in enumerate(targets):
            start = hub
            if i and trade == 'M' and points:
                start = (hub[0], points[0][1]+22)
                nodes.append((start, 'X'+str(n)))
            for p in points:
                bend = (p[0], start[1]) if not i else (start[0], p[1])
                if p != start:
                    lines[i].append(list(dict.fromkeys([start, bend, p])))
                if not (trade == 'P' and i):
                    nodes.append((p, ''))
    if not lines[0]:
        raise ValueError('No distinct endpoints for this discipline')
    return lines, nodes


def generate(source, output, sha):
    doc = ezdxf.readfile(source)
    if doc.units != units.IN or any(b.block.is_xref for b in doc.blocks):
        raise ValueError('Requires bound inch model')
    floors = list(views(doc))
    if not 1 <= len(floors) <= 12 or len({v[0] for v in floors}) != len(floors):
        raise ValueError('Unresolved floors')
    report = dict(sha256=sha, status='MANDATORY REVIEW - NO SIGN-OFF', toleranceMm=LIMIT, sheets=[])
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as bundle, PdfPages('Review.pdf') as pdf, open('Dimensions.csv','w',newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['Floor','Handle','Difference mm','Result'])
        for view in sorted(floors,key=lambda v:int(v[0])):
            floor = view[0]
            rooms, wet, base, checks = extract(doc.modelspace(), view)
            writer.writerows(checks)
            over = sum(row[-1]=='OVER' for row in checks)
            for trade, (title, a, b, note) in TRADES.items():
                code = trade+'-'+floor+'1'
                paths, nodes = study(trade, rooms, wet)
                drawing = ezdxf.new('R2010', units=units.IN)
                model = drawing.modelspace()
                fig = Figure(figsize=(36,24))
                ax = fig.add_axes([.04,.22,.92,.62])
                ax.set_aspect('equal')
                ax.axis('off')
                for layer, curves, color, index, weight in [
                    ('A-BASE',base,'#99a6b0',8,.55),
                    (trade+'-PRIMARY',paths[0],'#00766f',4,2.5),
                    (trade+'-SECONDARY',paths[1],'#c44e29',1,2.5)]:
                    drawing.layers.add(layer,color=index)
                    ax.add_collection(LineCollection(curves,colors=color,linewidths=weight))
                    for curve in curves:
                        model.add_lwpolyline(curve,dxfattribs={'layer':layer})
                drawing.layers.add(trade+'-POINTS',color=5)
                for (x,y), tag in nodes:
                    props = {'layer':trade+'-POINTS'}
                    model.add_circle((x,y),7,dxfattribs=props)
                    ax.plot(x,y,'o',ms=14,mfc='white',mec='#153b6a',mew=2)
                    if tag:
                        ax.text(x+9,y+5,tag,fontsize=16,color='#153b6a',weight='bold')
                        model.add_text(tag,height=10,dxfattribs=props).set_placement((x+9,y+5))
                ax.autoscale_view()
                heading = f'{code}    /    {title}    /    Floor {floor}'
                model.add_text(heading+'    REVIEW ONLY - NOT FOR CONSTRUCTION',height=14).set_placement(
                    (min(p[0] for line in base for p in line),max(p[1] for line in base for p in line)+30))
                zoom.extents(model)
                filename = code+'.dxf'
                drawing.saveas(filename)
                reopened = ezdxf.readfile(filename)
                if reopened.audit().errors:
                    raise ValueError('DXF validation failed')
                actual = [tuple(e.dxf.center)[:2] for e in reopened.modelspace().query('CIRCLE')]
                drift = max(math.dist(p,q)*25.4 for (p,_),q in zip(nodes,actual,strict=True))
                if drift > LIMIT:
                    raise ValueError('Export drift')
                bundle.write(filename)
                report['sheets'].append(dict(sheet=code,roomTags=len(rooms),wetGroups=len(wet),
                    symbols=len(nodes),exportDriftMm=drift,numericDimensions=len(checks),overLimit=over))
                for x,y,label,size,color in [
                    (.05,.93,'WPR DRAFTING    /    ARCHITECTURE ONLY     +     CONCEPT STUDY     /     NTS',24,'#00766f'),
                    (.05,.865,heading,44,'#153b6a'),(.05,.25,a,25,'#00766f'),(.32,.25,b,25,'#c44e29'),
                    (.60,.25,{'P':'R = trial riser','M':'U = unit   X = exhaust end','S':'B = branch point','E':'DB = panel'}[trade],25,'#153b6a'),
                    (.05,.19,'Circles use room labels, block centers or assumed hubs. Links are schematic. '+note,20,'#153b6a'),
                    (.05,.125,f'HOLD   /   {over} of {len(checks)} numeric dimensions exceed 2 mm. Independent placement checks pending. NOT FOR CONSTRUCTION',24,'#ac3620'),
                    (.05,.06,'Original DWG SHA-256    '+sha,16,'#536a7a')]:
                    fig.text(x,y,label,fontsize=size,color=color,weight='bold')
                pdf.savefig(fig)
                fig.clear()
    with zipfile.ZipFile(output,'a',zipfile.ZIP_DEFLATED) as bundle:
        bundle.write('Review.pdf')
        bundle.write('Dimensions.csv')
        bundle.writestr('Review.json',json.dumps(report,indent=2))


if __name__ == '__main__':
    generate(*sys.argv[1:])
