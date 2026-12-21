"""Run with the project's CAD Python to check native label isolation."""
import runpy
import tempfile
from pathlib import Path
architecture_scan=runpy.run_path(str(Path(__file__).with_name("dwg-render.py")))["architecture_scan"]
import ezdxf
from m11 import architecture_scan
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