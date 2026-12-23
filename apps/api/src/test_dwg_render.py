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


class TradePlanTests(unittest.TestCase):
    def test_named_provisions_are_not_physical_terminals(self):
        doc=ezdxf.new()
        model=doc.modelspace()
        for i,(name,layer) in enumerate([('SMS_WIN_PTAC1','A-GLAZ'),('FUR_KIT_Cooktop','Q-SPCQ'),
                           ('FUR_KIT_Refrigerator','Q-SPCQ'),('Washbasin','P-SANR-FIXT'),
                           ('Water closet','P-FIXT'),('Sprinkler head','FP-EQPM')]):
            doc.blocks.new(name)
            model.add_blockref(name,(100*i,3),dxfattribs={'layer':layer})
        model.add_line((0,1),(10,1),dxfattribs={'layer':'M-EQPM'})
        result=renderer.trade_geometry(doc,model,lambda e:True,lambda p:dict(x=p.x,y=p.y),[],1)
        self.assertEqual([m['code'] for m in result['marks'] if m['mode']=='block'],['SK','WC','SP'])
        self.assertEqual([m['code'] for m in result['marks'] if m['mode']=='concept'],['PTAC','COOK','REFR'])
        self.assertTrue(result['fireReferences'])
        self.assertEqual(len(result['strokes']),1)


    def test_elevator_jamb_seams_separate_adjacent_rooms_without_extending_walls(self):
        doc=ezdxf.new()
        doc.header["$INSUNITS"]=4
        model=doc.modelspace()
        for a,b in [((0,0),(6000,0)),((6000,0),(6000,4000)),((6000,4000),(0,4000)),
                    ((0,4000),(0,0)),((3000,0),(3000,1800)),((3000,1850),(3000,4000))]:
            model.add_line(a,b,dxfattribs={"layer":"A-WALL"})
        door=doc.blocks.new("ELEVATOR_DOORS1")
        door.add_line((0,0),(100,1000))
        model.add_blockref(door.name,(2950,1400),dxfattribs={"layer":"A-DOOR"})
        project=lambda p:dict(x=p.x,y=p.y)
        locate=renderer.floor_regions(doc,lambda e:True,project)
        a=locate(renderer.Vec2(1000,1000))
        b=locate(renderer.Vec2(5000,1000))
        self.assertIsNot(a,b)
        self.assertAlmostEqual(a['area'],12)
        self.assertEqual(len(model.query("LINE")),6)

    def test_native_elevator_return_accounts_for_seam(self):
        doc=ezdxf.new()
        doc.header["$INSUNITS"]=4
        model=doc.modelspace()
        for a,b in [((0,0),(6000,0)),((6000,0),(6000,4000)),((6000,4000),(0,4000)),
                    ((0,4000),(0,0)),((3000,0),(3000,1800)),((3000,1850),(3000,4000))]:
            model.add_line(a,b,dxfattribs={"layer":"A-WALL"})
        door=doc.blocks.new("ELEVATOR_DOORS1")
        for a,b in [((0,0),(100,0)),((100,0),(100,50)),((100,50),(0,50))]:
            door.add_line(a,b,dxfattribs={"layer":"A-DOOR"})
        model.add_blockref(door.name,(3000,1800),dxfattribs={"layer":"A-DOOR"})
        locate=renderer.floor_regions(doc,lambda e:True,lambda p:dict(x=p.x,y=p.y))
        left=locate(renderer.Vec2(1000,1000))
        self.assertAlmostEqual(left["area"],12.005)
        self.assertFalse(left["doors"])

    def test_visible_blocks_only_and_no_accessory_substitution(self):
        doc=ezdxf.new()
        model=doc.modelspace()
        for name,layer in [('Tub screen','P-FIXT'),('Cabinets - Sink','P-FIXT'),
                           ('Sink','P-FIXT'),('Dryer Box','M-EQPM'),
                           ('Panel','E-EQPM'),('Sprinkler head','FP-EQPM'),
                           ('Toilet','P-HIDDEN'),('DCW SUPPLY INLET','P-WATR'),
                           ('DCW SUPPLY INLET TAG','P-WATR'),('Fire Water Service Entry','P-WATR'),
                           ('Domestic water service inlet','P-HIDDEN')]:
            doc.blocks.new(name)
            model.add_blockref(name,(2,3),dxfattribs={'layer':layer})
        result=renderer.trade_geometry(doc,model,lambda e:e.dxf.layer!='P-HIDDEN',
            lambda p:dict(x=p.x,y=p.y),[],1)
        self.assertEqual([m['code'] for m in result['marks']],['SK','DB','PN','SP','WS'])
        self.assertTrue(all(m['mode']=='block' for m in result['marks']))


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


class OwnershipTests(unittest.TestCase):
    def test_perimeters_only_join_enclosed_same_unit_wall_cells(self):
        from shapely import box
        regions={0:{'id':0},1:{'id':1}}
        polys=[box(0,0,2000,2000),box(2100,0,4100,2000)]
        tags=[dict(region=r,apartment="A",handle=str(k)) for k,r in regions.items()]
        def run():
            return renderer.apartment_traces(tags,polys,regions,lambda v:dict(x=v.x,y=v.y),1)
        self.assertEqual(len(run()[0]["parts"]),2)
        polys.append(box(2000,0,2100,2000))
        self.assertEqual(len(run()[0]["parts"]),1)
        tags[1]["apartment"]="B"
        self.assertEqual([t["cells"] for t in run()],[0,0])

    def test_native_wall_band_blocks_owner_despite_room_containment(self):
        def p(x,y):
            return dict(x=x,y=y)
        r=dict(rings=[[p(0,0),p(100,0),p(100,100),p(0,100)]])
        label=dict(anchor=p(90,50),region=r,textPoint=p(90,101),handle="A",apartment="1A")
        for y,expected in [(50,None),(52,None),(52.01,"A")]:
            m=dict(point=p(10,50),mode="block",code="SK")
            renderer.direct_room_paths([label],[m],[(p(45,y),p(45,95))],1)
            self.assertEqual(m.get("directTag"),expected)

    def test_wall_witnesses_reject_grazing_and_blocked_owners(self):
        def p(x,y):
            return dict(x=x,y=y)
        tags=[dict(compartment=True,apartment="3A",number="3A0"+k,handle=k,anchor=p(x,50))
              for k,x in (("1",10),("2",90))]
        for faces,expected in [([45,55],True),([45],False),([45,46],False),([45,55,21],False)]:
            mark=dict(point=p(20,50),zoneOwner="1",pathOwner="1")
            walls=[(p(x,0),p(x,100)) for x in faces]
            renderer.partition_witnesses(tags,[mark],walls,["a","b","c"],1)
            self.assertEqual("partitions" in mark,expected)

    def test_apartment_needs_closed_outline_and_whole_room_containment(self):
        def p(x,y):
            return dict(x=x,y=y)
        for gap in (0,1.9,2.001):
            model=ezdxf.new()
            model.modelspace().add_lwpolyline([(0,0),(2000,0),(2000,2000),(0,2000),(0,gap)],
                                              dxfattribs={"layer":"A-UNIT-BOUNDARY"})
            tags=[dict(unitBubble=True,reason="3A",point=p(500,500),handle="unit")]
            for x in (900,2100):
                tags.append(dict(reason="BATH",point=p(800,800),handle=str(x),
                                 region=dict(rings=[[p(700,700),p(x,700),p(x,900),p(700,900)]])))
            units=renderer.unit_boundaries(model,lambda e:True,lambda v:p(v.x,v.y),1,tags)
            self.assertEqual([u["rooms"] for u in units],[["900"]] if gap<2 else [])

    def test_threshold_needs_both_jambs_and_no_ambiguity(self):
        for shift,count,result in [(0,1,["D"]),(2.001,1,None),(900,1,None),(0,2,None)]:
            door=dict(handle="D",error=0,_span=[(shift,0),(900+shift,0)])
            room=dict(_breaks=[[(0,0),(900,0)]])
            renderer.door_closures([dict(room=room,region=dict(supplemental=False,doors=[door]*count))],1)
            self.assertEqual(room.get("thresholds"),result)

    def test_channel_separation_is_stable_and_does_not_move_walls(self):
        from shapely import box, union_all, Point
        for width in (80,100,200):
            poly=union_all([box(0,0,500,500),box(500,0,700,width),box(700,0,1200,500)])
            original=poly.wkb
            group=[dict(handle=str(x),anchor=dict(x=x,y=250)) for x in (200,900)]
            owner=renderer.compartment_owners(poly,group,1)
            if width==80:
                self.assertEqual(owner(Point(230,200)),"200")
                self.assertIsNone(owner(Point(580,45)))
            else:
                self.assertIsNone(owner)
            self.assertEqual(original,poly.wkb)

    def test_split_labels_must_share_one_numbered_tag_and_polygon(self):
        doc=ezdxf.new()
        doc.blocks.new("TAG_ROOM - Room Number")
        model=doc.modelspace()
        block=model.add_blockref("TAG_ROOM - Room Number",(0,0))
        entities=[model.add_mtext(name,dxfattribs={"insert":(0,3-i),"char_height":1})
                  for i,name in enumerate(["PRIMARY","BEDROOM","15A12"])]
        # ezdxf inserts a SEQEND. Reproduce consecutive export handles.
        for i,e in enumerate(entities,1):
            doc.entitydb.reset_handle(e,format(int(block.dxf.handle,16)+100+i,"X"))
        doc.entitydb.reset_handle(block,format(int(block.dxf.handle,16)+100,"X"))
        region={"rings":[]}
        labels=[dict(handle=e.dxf.handle,reason=e.text,region=region,point=dict(x=0,y=i))
                for i,e in enumerate(entities)]
        def scan():
            return renderer.room_tags(doc,labels,lambda e:True,lambda p:dict(x=0,y=0),lambda p:region)
        labels[1]["region"]={}
        self.assertEqual(len(scan()),3)
        labels[1]["region"]=region
        joined=scan()
        self.assertEqual(len(joined),2)
        self.assertEqual(joined[0]["reason"],"PRIMARY BEDROOM")
        self.assertEqual(joined[0]["handle"],entities[1].dxf.handle)
        self.assertEqual(joined[0]["parts"],[e.dxf.handle for e in entities[:2]])

    def test_paths_require_one_clear_owner_and_respect_voids(self):
        def pt(x,y):
            return dict(x=x,y=y)
        region=dict(rings=[[pt(0,0),pt(100,0),pt(100,100),pt(0,100)],
                           [pt(45,10),pt(55,10),pt(55,90),pt(45,90)]])
        labels=[dict(region=region,anchor=pt(x,50),handle=str(x)) for x in (20,80)]
        marks=[dict(mode="block",point=pt(x,30)) for x in (15,44,85)]
        renderer.ownership_paths(labels,marks,1)
        self.assertEqual([m.get("pathOwner") for m in marks],["20",None,"80"])
        region["rings"].pop()
        ambiguous=dict(mode="block",point=pt(15,30))
        renderer.ownership_paths(labels,[ambiguous],1)
        self.assertNotIn("pathOwner",ambiguous)

    def test_two_wall_returns_and_one_visible_tag_required(self):
        def pt(x,y):
            return dict(x=x,y=y)
        walls=[(pt(0,0),pt(100,0))]
        tags=[dict(handle="A",reason="UTILITY ROOM",point=pt(50,60))]
        for depth,count,expected in [(2,1,None),(3,1,"A"),(3,2,None)]:
            m=dict(point=pt(50,-10),code="PN",_lines=[(pt(x,0),pt(x,depth)) for x in (35,65)])
            renderer.recessed_paths(tags*count,[m],walls,1)
            self.assertEqual(m.get("openFaceOwner"),expected)


if __name__ == "__main__":
    unittest.main()
