"""The borehole design sheet, painted for a report.

The sheet is laid out by :mod:`groundwater.design.sheet`, which the browser
follows step for step; this module only puts its shapes on a matplotlib
page. The formation the driller logged stands on the left in the usual
geological symbols, the hole is cut through it at the same depths with the
casing string, the annulus and the pump in it, and the headworks stand on
the ground above. The key lists what is drawn and nothing else.
"""

from __future__ import annotations

from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.patches import Circle, PathPatch
from matplotlib.path import Path as MplPath

from ..config import HouseStyle
from ..models import DrillingLog
from ..plotting import figure_context, save_figure
from .designer import BoreholeDesign
from .patterns import draw_pattern
from .sheet import REPORT_FACE, design_sheet

_ANCHORS = {"start": "left", "middle": "center", "end": "right"}


def paint_sheet(ax, sheet: dict, scale: float = 1.0) -> None:
    """Put the shapes of a sheet on axes that run in its points, y down.

    ``scale`` is how large a point of the sheet is on the page, for the
    lines and the type, which matplotlib keeps in points of its own.
    """
    for order, item in enumerate(sheet["items"]):
        # one step up for every shape, so the list's order is the drawing's
        z = 1.0 + order * 1e-3
        shape = item["shape"]
        if shape == "fill":
            draw_pattern(ax, item["pattern"], item["points"], scale=item["scale"],
                         origin=tuple(item["origin"]), ground=item["ground"], zorder=z,
                         line_scale=scale)
        elif shape == "path":
            points = [tuple(p) for p in item["points"]]
            codes = [MplPath.MOVETO] + [MplPath.LINETO] * (len(points) - 1)
            if item["closed"]:
                points.append(points[0])
                codes.append(MplPath.CLOSEPOLY)
            dash = item["dash"]
            patch = PathPatch(
                MplPath(points, codes), facecolor=item["fill"] or "none",
                edgecolor=item["stroke"] or "none", linewidth=item["width"] * scale if item["stroke"] else 0,
                linestyle=(0, [d / item["width"] for d in dash]) if dash else "-",
                capstyle="butt", joinstyle="round", zorder=z,
            )
            ax.add_artist(patch)
        elif shape == "circle":
            ax.add_artist(Circle(
                (item["x"], item["y"]), item["r"], facecolor=item["fill"] or "none",
                edgecolor=item["stroke"] or "none",
                linewidth=item["width"] * scale if item["stroke"] else 0, zorder=z,
            ))
        else:
            ax.text(item["x"], item["y"], item["text"], fontsize=item["size"] * scale,
                    color=item["colour"], ha=_ANCHORS[item["anchor"]], va="baseline",
                    fontweight="bold" if item["bold"] else "normal", zorder=z)


def draw_borehole_design(
    design: BoreholeDesign,
    log: DrillingLog | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str | None = None,
    header_pairs: list[tuple[str, str]] | None = None,
    pump_type: str = "",
    pumping_level_m: float | None = None,
):
    """Draw the design; returns the saved path (or the figure).

    ``pump_type`` is the pump recorded for the borehole, where one is; the
    headworks and the pump are drawn to match. ``pumping_level_m`` is the
    level a pumping test drew the water down to.
    """
    style = style or HouseStyle()
    sheet = design_sheet(
        design, log, title=title, header_pairs=header_pairs, pump_type=pump_type,
        pumping_level_m=pumping_level_m, accent=style.accent_color, face=REPORT_FACE,
    )
    scale = style.figure_width_in * 72.0 / sheet["width"]
    with figure_context(style):
        fig = plt.figure(figsize=(style.figure_width_in, sheet["height"] * scale / 72.0))
        ax = fig.add_axes((0.0, 0.0, 1.0, 1.0))
        ax.set_xlim(0.0, sheet["width"])
        ax.set_ylim(sheet["height"], 0.0)
        ax.set_axis_off()
        paint_sheet(ax, sheet, scale)
        if path is not None:
            return save_figure(fig, path, style)
        return fig
