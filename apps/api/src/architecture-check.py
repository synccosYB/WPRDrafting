"""Run with the project's CAD Python to check native label isolation."""
import runpy
import tempfile
from pathlib import Path
architecture_scan=runpy.run_path(str(Path(__file__).with_name("dwg-render.py")))["architecture_scan"]
import ezdxf
doc=ezdxf.new('R2010',setup=True)
layout=doc.layout()
layout.page_setup(size=(420,297))
vp=layout.add_viewport(center=(205,140),size=(200,150),view_center_point=(0,0),view_height=150,status=2)
layout.dxf_layout.dxf.viewport_handle=vp.dxf.handle
m=doc.modelspace()
doc.layers.add("A-AREA-IDEN")
m.add_text("PARKING AS REQUIRED",dxfattribs={"layer":"0"})
m.add_text("PARKING",dxfattribs={"layer":"A-AREA-IDEN","insert":(10,5)})
m.add_mtext("REFUSE ROOM",dxfattribs={"layer":"A-AREA-IDEN","insert":(24,16)})
m.add_text("OUTSIDE",dxfattribs={"layer":"A-AREA-IDEN","insert":(500,500)})
doc.layers.add("A-ROOM-Hidden").off()
m.add_text("ELECTRICAL",dxfattribs={"layer":"A-ROOM-Hidden"})
block=doc.blocks.new("RoomTag")
block.add_text("LOBBY",dxfattribs={"layer":"A-AREA-IDEN"})
m.add_blockref("RoomTag",(0,12))
with tempfile.TemporaryDirectory() as folder:
    path=Path(folder)/"check.dxf"
    doc.saveas(path)
    data=architecture_scan(ezdxf.readfile(path))
assert sorted(h['reason'] for h in data['hits'])==['LOBBY','PARKING','REFUSE ROOM']
finder=architecture_scan.__globals__["room_finder"]
from ezdxf.math import Vec2
def room(gap):
    d=ezdxf.new("R2010")
    d.header["$INSUNITS"]=4
    d.layers.add("A-WALL")
    for start,end in [((0,0),(4000,0)),((4000,0),(4000,3000)),((4000,3000),(gap,3000)),((0,3000),(0,0))]:
        d.modelspace().add_line(start,end,dxfattribs={"layer":"A-WALL"})
    return finder(d,lambda e:True,lambda p:dict(x=p.x,y=p.y))(Vec2(2000,1500))
assert room(0)["width"]==4000 and room(0)["depth"]==3000
assert room(900)["gap"]==900
assert room(1800) is None
assert room(900)["edgeGaps"]==[0,0,900,0]

trace=architecture_scan.__globals__["floor_regions"]
def region(kind):
    d=ezdxf.new("R2010")
    d.header["$INSUNITS"]=4
    m=d.modelspace()
    wall={"layer":"A-WALL"}
    if kind=="arc":
        m.add_arc((0,0),1000,0,180,dxfattribs=wall)
        m.add_line((-1000,0),(1000,0),dxfattribs=wall)
    elif kind=="irregular":
        m.add_lwpolyline([(0,0),(3000,0),(3000,1000),(1000,1000),(1000,3000),(0,3000)],close=True,dxfattribs=wall)
    else:
        m.add_lwpolyline([(1000,0),(0,0),(0,3000),(3000,3000),(3000,0),(1900,0)],dxfattribs=wall)
        if kind=="door":
            block=d.blocks.new("Door")
            block.add_line((0,0),(900,0))
            m.add_blockref("Door",(1000,0),dxfattribs={"layer":"A-DOOR"})
    return trace(d,lambda e:True,lambda p:dict(x=p.x,y=p.y))(Vec2(500,500))
assert region("open") is None
assert region("door")["doors"][0]["width"]==900
assert region("irregular")["area"]==5
arc=region("arc")
assert arc["curved"] and abs(arc["area"]-1.570796)<.001

def boundary_gap(gap,layer="A-WALL",exterior=False):
    d=ezdxf.new("R2010")
    d.header["$INSUNITS"]=4
    m=d.modelspace()
    m.add_lwpolyline([(0,gap),(0,3000),(3000,3000),(3000,0)],dxfattribs={"layer":"A-WALL"})
    m.add_line((3000,0),(0,0),dxfattribs={"layer":layer})
    return trace(d,lambda e:True,lambda p:dict(x=p.x,y=p.y),exterior)(Vec2(500,500))
assert boundary_gap(1)["area"]==9
assert boundary_gap(2.01) is None
assert boundary_gap(0,"A-AREA")["area"]==9
assert boundary_gap(0,"A-FLOR") is None
assert boundary_gap(0,"A-FLOR",True)["supplemental"]

parse_inches=architecture_scan.__globals__["printed_inches"]
assert parse_inches("""2' - 8\"""") == 32
assert parse_inches("""2'-8 1/2\"""") == 32.5
assert parse_inches('3" S.G.') is None
assert parse_inches('<>') is None

# A second viewport must not inherit the primary view's tag list.
second=layout.add_viewport(center=(320,150),size=(90,90),view_center_point=(500,500),view_height=90,status=3)
pair=architecture_scan(doc)
assert [h['reason'] for h in pair['hits'] if h["viewport"]==second.dxf.handle]==["OUTSIDE"]
assert all(h['reason']!="OUTSIDE" for h in pair['hits'] if h["viewport"]==vp.dxf.handle)
from shapely import Polygon
from shapely.affinity import translate,scale
modes=architecture_scan.__globals__["shape_modes"]
outline=Polygon([(0,0),(1000,0),(1000,700),(400,700),(400,1600),(0,1600)])
assert modes(outline,translate(outline,9000,2000))==["translated"]
assert modes(outline,scale(outline,xfact=-1,origin="center"))==["mirrored X"]
assert not modes(outline,scale(outline,xfact=1.1))
assert not modes(outline,Polygon(outline.exterior,[[(40,40),(120,40),(120,90),(40,90)]]))
