"""Plot authored DWG paper layouts from the isolated decoder's DXF output."""
import json
import math
import re
import sys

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


def paper_bounds(layout):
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
    raise ValueError("This DWG layout has no plotted paper size or supported sheet frame.")


def cad_dimensions(drawing, viewport, bounds, paper_mm, model_mm):
    ratio = viewport.dxf.height / viewport.dxf.view_height
    center = Vec2(viewport.dxf.center)
    model_center = Vec2(viewport.dxf.view_center_point)
    rotation = viewport.dxf.view_twist_angle
    points_per_unit = paper_mm * 72 / 25.4

    def project(point):
        p = center + (point - model_center).rotate(rotation) * ratio
        return {"x": (p.x-bounds[0])*points_per_unit, "y": (bounds[3]-p.y)*points_per_unit}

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
        def visible(point):
            local = (point - model_center).rotate(rotation)
            return abs(local.x) <= viewport.dxf.width / (2 * ratio) and abs(local.y) <= viewport.dxf.view_height / 2
        if not visible(start) or not visible(end):
            continue
        length_mm = start.distance(end)*model_mm
        if not math.isfinite(length_mm) or length_mm <= 0:
            continue
        label = dim.dxf.text.strip()
        if label in ("", "<>"):
            block = dim.get_geometry_block()
            label = next((text(e) for e in block or [] if e.dxftype() in ("MTEXT","TEXT")), "")
        result.append({"id": dim.dxf.handle, "label": label[:100], "lengthMm": round(length_mm, 6),
                       "start": project(start), "end": project(end)})
        if len(result) >= 2000:
            raise ValueError("This DWG layout contains too many linear dimensions.")
    return result


def render(drawing, output_path, source_hash):
    if any(b.block.is_xref or b.block.is_xref_overlay for b in drawing.blocks):
        raise ValueError("Bind the DWG external references before importing.")
    model_mm = MM_PER_UNIT.get(drawing.header.get("$INSUNITS"))
    if model_mm is None:
        raise ValueError("Set explicit model units in the DWG before importing.")
    layouts = [layout for layout in drawing.layouts if layout.name != "Model" and len(layout)]
    if not 1 <= len(layouts) <= 20:
        raise ValueError("The DWG must contain between 1 and 20 plotted paper layouts.")
    result = []
    with PdfPages(output_path, metadata={"CreationDate": None, "Subject": "Source DWG SHA-256 " + source_hash}) as output:
        for layout in layouts:
            bounds = paper_bounds(layout)
            paper_mm = 25.4 if layout.dxf_layout.dxf.plot_paper_units == 0 else 1
            limits = [(bounds[2]-bounds[0])*paper_mm/25.4, (bounds[3]-bounds[1])*paper_mm/25.4]
            if any(not 1 <= v <= 120 for v in limits):
                raise ValueError("This DWG paper size is outside the supported range.")
            overview = layout.dxf_layout.dxf.get("viewport_handle", "0")
            def is_paper_view(viewport):
                v = viewport.dxf
                return v.handle == overview and (v.status == 1 or v.id == 1 or
                    Vec2(v.center).isclose(Vec2(v.view_center_point)))

            viewports = [v for v in layout.viewports() if v.dxf.status > 0 and not is_paper_view(v)]
            if not viewports or any(not v.is_top_view or v.dxf.height <= 0 or v.dxf.view_height <= 0
                                    for v in viewports):
                raise ValueError("Import requires plotted top-view DWG viewports.")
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
            result.append({"layout": layout.name, "scale": ratio, "dimensions": dimensions})
    return result


if __name__ == "__main__":
    try:
        drawing = ezdxf.readfile(sys.argv[1])
        result = render(drawing, sys.argv[2], sys.argv[4])
        with open(sys.argv[3], "w", encoding="utf-8") as metadata:
            json.dump(result,metadata,allow_nan=False)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)

