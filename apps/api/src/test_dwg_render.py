"""Regression coverage for masked notes in monochrome CAD paper plots."""
import importlib.util
from pathlib import Path
import unittest

import ezdxf
from ezdxf.addons.drawing import RenderContext, config
from ezdxf.addons.drawing.frontend import UniversalFrontend
from ezdxf.addons.drawing.properties import LayoutProperties
from ezdxf.addons.drawing.recorder import Recorder

spec = importlib.util.spec_from_file_location("dwg_render", Path(__file__).with_name("dwg-render.py"))
renderer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)


class PaperMaskTests(unittest.TestCase):
    def test_canvas_mask_stays_white_and_annotation_stays_black(self):
        drawing = ezdxf.new()
        layout = drawing.modelspace()
        note = layout.add_mtext(r"{\C1;MASKED NOTE}", dxfattribs={"char_height": 1, "width": 15})
        note.set_bg_color("canvas")
        line = layout.add_line((0, 0), (5, 0), dxfattribs={"color": 1})
        recorder = Recorder()
        props = LayoutProperties.from_layout(layout)
        props.set_colors("#ffffff")
        settings = config.Configuration(color_policy=config.ColorPolicy.BLACK)
        UniversalFrontend(RenderContext(drawing), renderer.PaperPlotPipeline(recorder), settings).draw_layout(
            layout, layout_properties=props
        )
        colors = {record.handle: [] for record in recorder.records}
        for record in recorder.records:
            colors[record.handle].append(recorder.properties[record.property_hash].color)
        self.assertIn("#ffffff", colors[note.dxf.handle])
        self.assertIn("#000000", colors[note.dxf.handle])
        self.assertEqual(colors[line.dxf.handle], ["#000000"])


if __name__ == "__main__":
    unittest.main()
