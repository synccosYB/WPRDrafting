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


class SourceEvidence(unittest.TestCase):
    def test_automatic_rounding_only(self):
        from types import SimpleNamespace
        style = dict(dimlunit=4, dimdec=0)
        src = SimpleNamespace(dxf=SimpleNamespace(text='<>'), override=lambda: style,
                              get_measurement=lambda: 56.5)
        dim = dict(id='A', label="4'-9\"", lengthMm=1435.1)
        self.assertTrue(renderer.dimension_review(src, dim)['explained'])
        src.dxf.text = dim['label']
        self.assertFalse(renderer.dimension_review(src, dim)['explained'])
        src.dxf.text = ''
        style['dimdec'] = 2
        self.assertFalse(renderer.dimension_review(src, dim)['explained'])
        dim['lengthMm'] = 1445.8
        self.assertIsNone(renderer.dimension_review(src, dim))
        dim['lengthMm'] -= .001
        self.assertFalse(renderer.dimension_review(src, dim)['explained'])

    def test_unique_laundry_annotation(self):
        from ezdxf import bbox
        doc = ezdxf.new()
        block = doc.blocks.new('Washing Machine - DRYER')
        block.add_line((-13, -13), (13, 13))
        m = doc.modelspace()
        first = m.add_blockref(block.name, (0, 0))
        self.assertEqual(renderer.laundry_labels(doc, bbox), {})
        label = m.add_mtext('W/D', dxfattribs={'layer':'A-AREA-IDEN'})
        self.assertEqual(renderer.laundry_labels(doc, bbox), {first.dxf.handle: label.dxf.handle})
        m.add_blockref(block.name, (2, 0))
        self.assertEqual(renderer.laundry_labels(doc, bbox), {})

    def test_no_sink_approval_from_one_curve(self):
        m = ezdxf.new().modelspace()
        m.add_ellipse((0, 0), (.591, 0), ratio=.993599, end_param=3.14159265359)
        self.assertIsNone(renderer.secondary_anchor(list(m), 'Sink', (0, 0), 'Kitchen')[0])


if __name__ == "__main__":
    unittest.main()
