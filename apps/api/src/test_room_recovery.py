"""Synthetic wall topology. No project files or database required."""
import runpy
import unittest
from pathlib import Path

import ezdxf
from ezdxf.math import Vec2

renderer = runpy.run_path(str(Path(__file__).with_name("dwg-render.py")))
trace = renderer["floor_regions"]


class NativeRooms(unittest.TestCase):
    def setUp(self):
        self.dwg = ezdxf.new()
        self.dwg.header["$INSUNITS"] = 4
        self.view = dict(mmPerPoint=1, viewport="V", layout="M")

    def walls(self, points):
        for a, b in zip(points, points[1:]):
            self.dwg.modelspace().add_line(a, b, dxfattribs={"layer": "A-WALL"})

    def network(self):
        return trace(self.dwg, lambda e: True, lambda p: dict(x=p.x, y=p.y))

    def test_mixed_rooms_and_stable_identity(self):
        self.walls([(0,0),(8000,0),(8000,4000),(0,4000),(0,0)])
        self.walls([(4000,0),(4000,4000)])
        def remaining():
            net = self.network()
            existing = dict(region=net(Vec2(100,100)))
            return net.recover([existing],self.view)
        cells = remaining()
        self.assertEqual(len(cells),1)
        self.assertEqual(cells[0]["region"]["area"],16)
        self.walls([(4000,4000),(4000,0)])
        self.assertEqual(remaining()[0]["handle"],cells[0]["handle"])

    def test_open_seam_and_closed_concave_space(self):
        self.walls([(0,0),(5000,0),(5000,2000),(3000,2000),(3000,4000),(0,4000),(0,2.01)])
        self.assertEqual(self.network().recover([],self.view),[])
        self.walls([(0,2.01),(0,0)])
        rooms = self.network().recover([],self.view)
        self.assertEqual(len(rooms),1)
        self.assertEqual(rooms[0]["region"]["area"],16)

    def test_model_space_scan_without_room_text(self):
        self.walls([(0,0),(8000,0),(8000,4000),(0,4000),(0,0)])
        self.dwg.modelspace().add_line((4000,0),(4000,4000),dxfattribs={"layer":"I_WALL_NEW"})
        model = dict(left=-100,bottom=-100,right=8100,top=4100,mmPerUnit=1,scale=50)
        scan=renderer["architecture_scan"](self.dwg,model)
        self.assertEqual(len(scan["hits"]),2)
        self.assertEqual(len(scan["drawings"][0]["walls"]),5)
        self.assertEqual(scan["drawings"][0]["skippedCells"],0)
        self.assertTrue(all(h["region"]["area"]==16 for h in scan["hits"]))

    def test_inner_void_is_not_an_extra_room(self):
        self.walls([(0,0),(8000,0),(8000,4000),(0,4000),(0,0)])
        self.walls([(1000,1000),(2500,1000),(2500,2500),(1000,2500),(1000,1000)])
        net=self.network()
        self.assertEqual(net.recover([dict(region=net(Vec2(100,100)))],self.view),[])

    def test_tag_inside_enclosure_is_reused(self):
        self.walls([(0,0),(4000,0),(4000,4000),(0,4000),(0,0)])
        label = dict(point=dict(x=2000,y=2000))
        self.assertEqual(self.network().recover([label],self.view),[])
        self.assertEqual(label["region"]["area"],16)

if __name__ == "__main__":
    unittest.main()
