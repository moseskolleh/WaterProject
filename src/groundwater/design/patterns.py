"""The geological symbols every log, section and borehole drawing is filled with.

The borehole drawing hatched granite with matplotlib's "++", the browser
drew flat colours, the Depth Spine drew others, and a layer section had no
rock in it at all. The symbols are now one table,
``data/lithology_patterns.json``, which this module reads, the browser
reads from ``GWT.data.patterns`` and the Depth Spine imports. A pattern is
one tile of vector marks that repeats without a seam, so a rock runs on
across the joints of the log and prints as clearly in black and white as in
colour. The table says how the marks are written.

Which symbol a description gets is decided by
:func:`groundwater.design.lithology.lithology_symbol`.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import numpy as np

_TABLE = Path(__file__).resolve().parents[1] / "data" / "lithology_patterns.json"

#: The kappa of the usual four-arc circle, for turning an oval into curves.
_KAPPA = 0.5522847498


@cache
def pattern_table() -> dict:
    """The shared table, as the browser is given it."""
    return json.loads(_TABLE.read_text(encoding="utf-8"))


@dataclass(frozen=True)
class Pattern:
    """One symbol: its colours, its tile and the marks in the tile."""

    key: str
    label: str
    #: The colour under the marks, or None for a state laid over a rock.
    ground: str | None
    ink: str
    #: What an open mark (a pebble, a stone in the concrete) is filled with.
    light: str | None
    #: The ground a weathered profile fades to at its foot, or None.
    fresh: str | None
    #: The colour a state of the rock turns its ground at the top, or None.
    stain: str | None
    tile: tuple[float, float]
    marks: tuple[tuple, ...]


@cache
def pattern(key: str) -> Pattern:
    """The pattern of that name."""
    row = pattern_table()["patterns"][key]
    return Pattern(
        key=key, label=row["label"], ground=row["ground"], ink=row["ink"],
        light=row.get("light"), fresh=row.get("fresh"), stain=row.get("stain"),
        tile=(float(row["tile"][0]), float(row["tile"][1])),
        marks=tuple(tuple(mark) for mark in row["marks"]),
    )


def pattern_keys() -> list[str]:
    return list(pattern_table()["patterns"])


# ---------------------------------------------------------------- matplotlib


def mix(a: str, b: str, share: float) -> str:
    """The colour ``share`` of the way from ``a`` to ``b``."""
    one, two = ([int(c[i:i + 2], 16) for i in (1, 3, 5)] for c in (a, b))
    return "#" + "".join(f"{int(x + (y - x) * share + 0.5):02X}" for x, y in zip(one, two, strict=True))


def ground_colours(rock: str, weathered: bool = False) -> tuple[str, str]:
    """The colours of a body of rock at its top and at its foot.

    A weathering profile is most altered at the top, so saprolite fades
    towards the colour of rock with depth, and weathered rock is stained at
    its top and nearly clean at its foot. Every other rock is one colour.
    """
    spec = pattern(rock)
    ground = spec.ground or "#FFFFFF"
    if spec.fresh:
        return ground, spec.fresh
    stain = pattern("weathered").stain
    if weathered and stain:
        return mix(ground, stain, 0.7), mix(ground, stain, 0.15)
    return ground, ground


def _oval_path(cx: float, cy: float, rx: float, ry: float, degrees: float) -> np.ndarray:
    """An oval as thirteen control points: one move and four curves."""
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    unit = (
        (1, 0), (1, _KAPPA), (_KAPPA, 1), (0, 1), (-_KAPPA, 1), (-1, _KAPPA), (-1, 0),
        (-1, -_KAPPA), (-_KAPPA, -1), (0, -1), (_KAPPA, -1), (1, -_KAPPA), (1, 0),
    )
    return np.array([
        (cx + c * rx * ux - s * ry * uy, cy + s * rx * ux + c * ry * uy) for ux, uy in unit
    ])


def _mark_shapes(mark: tuple) -> tuple[str, float, np.ndarray, list]:
    """A mark as ``(how it is painted, line width, vertices, path codes)``."""
    from matplotlib.path import Path as MplPath

    kind = mark[0]
    if kind == "line":
        points = np.array(mark[2:], dtype=float).reshape(-1, 2)
        return "stroke", float(mark[1]), points, [MplPath.MOVETO] + [MplPath.LINETO] * (len(points) - 1)
    if kind == "area":
        points = np.array(mark[2:], dtype=float).reshape(-1, 2)
        points = np.vstack([points, points[:1]])
        codes = [MplPath.MOVETO] + [MplPath.LINETO] * (len(points) - 2) + [MplPath.CLOSEPOLY]
        return "open", float(mark[1]), points, codes
    oval = [MplPath.MOVETO] + [MplPath.CURVE4] * 12
    if kind == "dot":
        return "solid", 0.0, _oval_path(mark[2], mark[3], mark[1], mark[1], 0.0), oval
    if kind == "oval":
        width = float(mark[1])
        points = _oval_path(*(float(v) for v in mark[2:7]))
        return ("open" if width > 0 else "solid"), width, points, oval
    raise ValueError(f"unknown pattern mark: {kind!r}")


@cache
def _tile_paths(key: str) -> list[tuple[str, float, np.ndarray, np.ndarray]]:
    """The marks of a tile, gathered by how they are painted and how wide."""
    groups: dict[tuple[str, float], tuple[list, list]] = {}
    for mark in pattern(key).marks:
        how, width, vertices, codes = _mark_shapes(mark)
        points, all_codes = groups.setdefault((how, width), ([], []))
        points.append(vertices)
        all_codes.extend(codes)
    # stones first and strokes last, so a line is never hidden by a pebble
    order = {"open": 0, "solid": 1, "stroke": 2}
    return [
        (how, width, np.vstack(points), np.array(codes))
        for (how, width), (points, codes) in sorted(
            groups.items(), key=lambda item: (order[item[0][0]], item[0][1]))
    ]


def _tiled(vertices: np.ndarray, codes: np.ndarray, tile: tuple[float, float], scale: float,
           origin: tuple[float, float], box: tuple[float, float, float, float]):
    """One compound path of a tile's marks repeated over ``box``.

    The tiles stand on one grid through ``origin``, so two regions of the
    same rock drawn separately join without a break, and one more tile is
    laid on every side for the marks that cross a tile's edge.
    """
    from matplotlib.path import Path as MplPath

    w, h = tile[0] * scale, tile[1] * scale
    x0, y0, x1, y1 = box
    columns = np.arange(math.floor((x0 - origin[0]) / w) - 1, math.ceil((x1 - origin[0]) / w) + 1)
    rows = np.arange(math.floor((y0 - origin[1]) / h) - 1, math.ceil((y1 - origin[1]) / h) + 1)
    shifts = np.array([(origin[0] + c * w, origin[1] + r * h) for r in rows for c in columns])
    points = (vertices[None, :, :] * scale + shifts[:, None, :]).reshape(-1, 2)
    return MplPath(points, np.tile(codes, len(shifts)))


def draw_pattern(
    ax, key: str, region: Sequence[tuple[float, float]] | np.ndarray, *, scale: float = 1.0,
    origin: tuple[float, float] = (0.0, 0.0), transform=None, line_scale: float = 1.0,
    ground: bool | str = True, zorder: float = 1.0, alpha: float | None = None,
) -> list:
    """Fill ``region`` with a symbol; returns the artists.

    ``region`` is a polygon in the units of ``transform`` (the axes' data by
    default), each of which is ``line_scale`` points on the page. ``ground``
    is False to lay only the marks, or a colour to use in place of the
    pattern's own.
    """
    from matplotlib.patches import PathPatch, Polygon

    spec = pattern(key)
    transform = transform or ax.transData
    outline = np.asarray(region, dtype=float)
    artists: list = []
    colour = ground if isinstance(ground, str) else spec.ground
    if ground and colour:
        artists.append(ax.add_patch(Polygon(
            outline, closed=True, facecolor=colour, edgecolor="none", linewidth=0,
            transform=transform, zorder=zorder, alpha=alpha,
        )))
    box = (outline[:, 0].min(), outline[:, 1].min(), outline[:, 0].max(), outline[:, 1].max())
    clip = Polygon(outline, closed=True, transform=transform)
    for how, width, vertices, codes in _tile_paths(key):
        path = _tiled(vertices, codes, spec.tile, scale, origin, box)
        patch = PathPatch(
            path, transform=transform, zorder=zorder, alpha=alpha,
            facecolor={"stroke": "none", "solid": spec.ink}.get(how, spec.light or "none"),
            edgecolor="none" if how == "solid" else spec.ink,
            linewidth=0 if how == "solid" else width * scale * line_scale,
            capstyle="round", joinstyle="round",
        )
        # The marks stay inside the region, so neither the axes' limits nor
        # the tight box a figure is saved in has to ask them for their size:
        # matplotlib would solve for the extremes of every curve of every grain.
        patch.set_in_layout(False)
        ax.add_artist(patch)
        patch.set_clip_path(clip)
        artists.append(patch)
    return artists


def draw_pattern_on_axes(ax, key: str, region: Sequence[tuple[float, float]], *, scale: float = 1.0,
                         ground: bool | str = True, zorder: float = 1.0,
                         alpha: float | None = None) -> list:
    """:func:`draw_pattern` over a region given in the axes' data.

    A section's axes run in metres each way, so a tile laid in data units
    would be stretched. The marks are laid in points from the axes' top left
    corner instead and only the outline follows the data. Call it once the
    axes have their place on the page and their limits.
    """
    from matplotlib.transforms import Affine2D

    figure = ax.figure
    box = ax.get_position()
    width = box.width * figure.get_figwidth() * 72.0
    height = box.height * figure.get_figheight() * 72.0
    to_axes = ax.transData + ax.transAxes.inverted()
    corners = to_axes.transform(np.asarray(region, dtype=float))
    points = np.column_stack([corners[:, 0] * width, (1.0 - corners[:, 1]) * height])
    transform = Affine2D().scale(1.0 / width, -1.0 / height).translate(0.0, 1.0) + ax.transAxes
    return draw_pattern(ax, key, points, scale=scale, transform=transform, ground=ground,
                        zorder=zorder, alpha=alpha)
