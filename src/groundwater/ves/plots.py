"""VES figures: sounding curves with models, layer pseudo-sections and
multi-sounding geoelectric cross-sections.

A section is drawn as ground: each sounding is a column filled with the
symbols of the borehole drawing (:mod:`groundwater.design.patterns`), read
from the words its layers are interpreted as, with the resistivity they were
read from written on it. What a section shows is worked out by
:func:`groundwater.ves.section.section_ground`, apart from the drawing, and
``sectionGround`` in the browser works out the same.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib import colors as mcolors
from matplotlib import cm
from matplotlib.backends.backend_agg import RendererAgg
from matplotlib.font_manager import FontProperties
from matplotlib.legend import Legend
from matplotlib.lines import Line2D
from matplotlib.patches import PathPatch, Polygon
from matplotlib.path import Path as MplPath
from matplotlib.text import Text
from matplotlib.transforms import Affine2D

from ..config import HouseStyle
from ..design.lithology import LithologySymbol
from ..design.patterns import draw_pattern, ground_colours, mix
from ..design.sheet import COLOURS, INK, stack_blocks
from ..models import LayeredModel, VESSounding
from ..plotting import (
    SMALLEST,
    figure_context,
    fit_title,
    key_below,
    log_ticks,
    plain_number,
    rule_log_axis,
    save_figure,
    scale_ticks,
)
from ..text import phrase
from ..utils import fmt_num
from .forward import forward_schlumberger, forward_wenner
from .section import layer_symbols, section_ground
from .splice import splice_segments

__all__ = [
    "column_half_width",
    "layer_symbols",
    "model_depth_m",
    "plot_sounding_curve",
    "plot_model_pseudosection",
    "plot_geoelectric_section",
    "section_depth_m",
    "section_ground",
]

#: The house colour scale for layer resistivity when nothing better is
#: known. A figure fits its own scale to the models it draws (see
#: :func:`_rho_norm`): a fixed 10-5,000 ohm-m ramp coloured 3 ohm-m saline
#: clay the same as 10 ohm-m fresh-water clay and 20,000 ohm-m basement
#: the same as 5,000, with nothing on the bar to say it had clipped.
_RHO_NORM = mcolors.LogNorm(vmin=10, vmax=5000)


def _rho_norm(models: list[LayeredModel]) -> mcolors.LogNorm:
    """A log colour scale spanning the decades the drawn models occupy."""
    rho = np.concatenate([np.asarray(m.resistivities, float) for m in models]) \
        if models else np.array([])
    rho = rho[np.isfinite(rho) & (rho > 0)]
    if not rho.size:
        return _RHO_NORM
    lo = 10 ** np.floor(np.log10(rho.min()))
    hi = 10 ** np.ceil(np.log10(rho.max()))
    if hi <= lo:
        hi = lo * 10
    return mcolors.LogNorm(vmin=float(lo), vmax=float(hi))


def model_depth_m(model: LayeredModel, investigation_depth_m: float) -> float:
    """The depth a figure of one sounding's model is drawn to.

    The depth of investigation, or deeper where a fitted interface lies
    below it: the model shown has to be the model fitted. The curve's
    model panel already ran on past the depth of investigation for that
    reason while the layer column beside it stopped there, so a basement
    at 61 m under a 50 m depth of investigation was on one figure and not
    the other, both captioned as drawn to 50 m. One rule now serves both
    figures and the browser's, and the captions give the depth drawn.
    """
    deepest = float(model.depths_top[-1]) if model.n_layers > 1 else 0.0
    return max(float(investigation_depth_m), deepest * 1.2 + 2.0)


def section_depth_m(models: Sequence[LayeredModel]) -> float:
    """How deep a section is drawn where nobody says: past the deepest fitted
    boundary of its soundings."""
    return max(float(m.depths_top[-1] if m.n_layers > 1 else 10) * 1.35 + 5 for m in models)


def column_half_width(positions: Sequence[float], half_width_m: float | None = None) -> float:
    """How much ground either side of its peg a column of the section covers.

    ``half_width_m`` is the sounding's own lateral reach. A column is never
    wider than half the ground to the nearest other peg, so that the ground
    between two soundings, which nobody measured, shows as wide as they do:
    at nearly the whole of that gap the columns read as one continuous
    exposure. Without a reach the profile is shared out between the soundings.
    """
    span = max(positions) - min(positions) or 100.0
    if half_width_m is None:
        return span / (len(positions) * 2.6)
    ordered = sorted(positions)
    gaps = [b - a for a, b in zip(ordered, ordered[1:], strict=False)]
    limit = min(gaps) / 4.0 if gaps else span
    return max(min(float(half_width_m), limit), span * 0.004)


def _mark_investigation_depth(ax, investigation_depth_m: float | None,
                              depth_max: float, x: float | None = 0.98) -> bool:
    """A dashed line at the depth of investigation, where the figure runs past it.

    Its words end at ``x`` across the axes; None leaves them to the caller.
    Returns whether there is a line.
    """
    if investigation_depth_m is None or not investigation_depth_m < depth_max:
        return False
    ax.axhline(investigation_depth_m, color=_REACH, lw=_REACH_WIDTH, ls="--", zorder=4)
    if x is not None:
        ax.text(x, investigation_depth_m, "depth of investigation",
                transform=ax.get_yaxis_transform(), ha="right", va="bottom",
                fontsize=7, color=_REACH, zorder=5,
                bbox=dict(boxstyle="round,pad=0.1", fc="white", ec="none", alpha=0.85))
    return True


def _write_layer_figures(fig, axm, model: LayeredModel, depth_max: float,
                         investigation_depth_m: float | None) -> None:
    """The resistivity of each layer, written beside the model's line.

    The figure of a resistive layer used to run across the right edge of the
    panel, and one of a thin layer across the line. Every figure, and the
    words on the depth of investigation where that is marked, is given a place
    that is clear (:func:`_panel_places`), and where there is none the
    resistivity axis is run on until there is. The panel has to have its size
    before anything can be measured against it, so this comes last.
    """
    fig.draw_without_rendering()
    paper = Paper(axm)
    room = (paper.width, paper.height)
    low, high = (float(np.log10(v)) for v in axm.get_xlim())
    if high - low < 0.7:
        # layers of nearly one resistivity: an axis from 299 to 311 ohm-m drew
        # them far apart, and had no round number to be labelled at
        low, high = (low + high) / 2 - 0.35, (low + high) / 2 + 0.35
    tops = [min(float(z), depth_max) for z in model.depths_top]
    feet = [*tops[1:], depth_max]
    # a layer below the frame has no step on the panel to write beside
    shown = [k for k in range(model.n_layers) if k == 0 or tops[k] < depth_max]
    steps = [((float(np.log10(model.resistivities[k])) - low) / (high - low) * room[0],
              tops[k] / depth_max * room[1], feet[k] / depth_max * room[1]) for k in shown]
    # the last layer has no foot: it is said to be the half-space, rather than
    # a layer that ends at the axis
    texts = [fmt_num(model.resistivities[k], 4) + (" (half-space)" if k == model.n_layers - 1 else "")
             for k in shown]
    size, said = SMALLEST, "depth of investigation"
    notes = []
    if investigation_depth_m is not None and investigation_depth_m < depth_max:
        level = investigation_depth_m / depth_max * room[1]
        notes.append((paper.text_width(said, size), [level - 6.0, level + 6.0]))
    left, right, places = _panel_places(
        steps, [paper.text_width(t, size) for t in texts], size * 1.2, room, notes)
    inner = (room[0] - left - right) / (high - low)
    axm.set_xlim(10 ** (low - left / inner), 10 ** (high + right / inner))
    # the decades alone, unless that leaves the axis with one number
    rule_log_axis(axm, "x", most=4 if len(log_ticks(*axm.get_xlim(), most=4)) > 1 else 7, least=2)

    def put(text: str, x: float, y: float, colour: str) -> None:
        axm.annotate(text, xy=(x / room[0], 1.0 - y / room[1]), xycoords="axes fraction", va="center",
                     fontsize=size, color=colour, zorder=6,
                     bbox=dict(boxstyle="round,pad=0.1", fc="white", ec="none", alpha=0.85))

    for k, (x, y, tie) in enumerate(places):
        if tie:
            axm.add_artist(PathPatch(
                MplPath([(a / room[0], 1.0 - b / room[1]) for a, b in tie]), facecolor="none",
                edgecolor="#777777", linewidth=0.5, transform=axm.transAxes, zorder=5))
        if k < len(texts):
            put(texts[k], x, y, "#333333")
        else:
            put(said, x, y, _REACH)


def _model_step(model: LayeredModel, depth_max: float) -> tuple[np.ndarray, np.ndarray]:
    """Stepwise rho(z) profile for plotting."""
    tops = model.depths_top
    rho = model.resistivities
    z = [0.0]
    r = [rho[0]]
    for i in range(1, len(rho)):
        z.extend([tops[i], tops[i]])
        r.extend([rho[i - 1], rho[i]])
    z.append(depth_max)
    r.append(rho[-1])
    return np.array(z), np.array(r)


# ------------------------------------------------------------ ground on paper

#: How strongly the ground between two soundings is drawn, against the columns
#: under them: it is a reading of both, and a measurement of neither.
_BETWEEN = 0.32

#: The share of a section's depth over which its lowest layer fades into the
#: paper. The sounding ends there and the ground does not.
_FADE = 0.1

#: The size of the symbols on a section: a little smaller than on the borehole
#: drawing, whose formation has a column of its own on the sheet.
_ROCK_SCALE, _STATE_SCALE = 0.85, 0.75

#: The painted peg a sounding is marked with, in points from where it meets
#: the ground, y downwards. ``stationPeg`` in the browser draws the same one.
_PEG = ((-2.2, -10.5), (2.2, -10.5), (2.2, 0.6), (0.0, 4.4), (-2.2, 0.6))
_PEG_HEAD = ((-2.2, -10.5), (2.2, -10.5), (2.2, -6.9), (-2.2, -6.9))
_PEG_WOOD, _PEG_PAINT = "#D8B374", "#C23B2A"

#: The earth under a ground line, where nothing says what the ground is.
_EARTH = "#CDB694"

#: What a sounding does not resolve: a pale tint with a thin edge and no rock.
_UNRESOLVED, _UNRESOLVED_EDGE = COLOURS["unlogged"], "#A9A493"

#: The line of a contact nobody has seen: its width and its dashes, in points.
_INFERRED, _INFERRED_DASH = 0.95, (4.0, 2.6)

#: A contact that is left open is drawn this far out from its column, two
#: dashes, and ends in a question mark of this size. The numbers beside that
#: column stand further out by the room the two take, and clear of both.
_OPEN, _MARK_SIZE, _OPEN_ROOM = 2 * _INFERRED_DASH[0] + _INFERRED_DASH[1], 8.0, 12.0

#: The dashed line at the depth of investigation, on every figure of a sounding.
_REACH, _REACH_WIDTH, _REACH_DASH = "#B00020", 1.0, (3.7, 1.6)

#: The sizes of the names of the soundings and of the numbers on a section,
#: and the room a number takes that runs up beside its column.
NAME_SIZE = 8.5
_NUMBER_SIZE = SMALLEST
_TURNED_ROOM = _NUMBER_SIZE * 1.3 + 5.0


class Paper:
    """An axes measured in points from its top left corner, y downwards.

    A symbol, a peg and a number keep their size on the page whatever ground
    the axes cover, so they are laid in points, once the axes have their place
    and their limits.
    """

    def __init__(self, ax) -> None:
        figure, box = ax.figure, ax.get_position()
        self.ax = ax
        self.width = box.width * figure.get_figwidth() * 72.0
        self.height = box.height * figure.get_figheight() * 72.0
        self.transform = (
            Affine2D().scale(1.0 / self.width, -1.0 / self.height).translate(0.0, 1.0) + ax.transAxes)
        self._to_axes = ax.transData + ax.transAxes.inverted()
        # a rule of its own to measure text with: the figure's may be gone by
        # now, as figure_context says
        self._rule = RendererAgg(1, 1, figure.dpi)

    def at(self, x: float, y: float) -> tuple[float, float]:
        """A place in the data, in points."""
        across, up = self._to_axes.transform((x, y))
        return float(across) * self.width, (1.0 - float(up)) * self.height

    def shape(self, points, fill: str = "none", stroke: str = "none", width: float = 0.0,
              zorder: float = 4.0, clip: bool = True) -> None:
        self._lay(Polygon(points, closed=True, facecolor=fill, edgecolor=stroke, linewidth=width,
                          joinstyle="round", transform=self.transform, zorder=zorder), clip)

    def strokes(self, lines, colour: str, width: float, zorder: float = 4.0, clip: bool = True,
                dash: Sequence[float] | None = None) -> None:
        """Lines of one colour and width, laid as one path."""
        points = [point for line in lines for point in line]
        codes = [code for line in lines for code in [MplPath.MOVETO] + [MplPath.LINETO] * (len(line) - 1)]
        if points:
            self._lay(PathPatch(
                MplPath(points, codes), facecolor="none", edgecolor=colour, linewidth=width,
                linestyle=(0, [d / width for d in dash]) if dash else "-", capstyle="butt" if dash else "round",
                transform=self.transform, zorder=zorder), clip)

    def write(self, x: float, y: float, text: str, size: float, *, colour: str = INK, ha: str = "center",
              bold: bool = False, rotation: float = 0.0, zorder: float = 6.0) -> None:
        """Words on a small plate of paper, so that no symbol runs through them."""
        self.ax.text(x, y, text, fontsize=size, color=colour, ha=ha, va="center", rotation=rotation,
                     fontweight="bold" if bold else "normal", transform=self.transform, zorder=zorder,
                     bbox=dict(boxstyle="round,pad=0.12", fc="white", ec="none", alpha=0.88))

    def text_width(self, text: str, size: float, bold: bool = False) -> float:
        face = FontProperties(size=size, weight="bold" if bold else "normal")
        wide, _high, _under = self._rule.get_text_width_height_descent(text, face, False)
        return wide * 72.0 / self.ax.figure.dpi

    def _lay(self, artist, clip: bool) -> None:
        # what is laid here has its place already, and must not move the axes
        artist.set_in_layout(False)
        self.ax.add_artist(artist)
        artist.set_clip_on(clip)


def _outline(sides, share: float = 0.0) -> list[tuple[float, float]]:
    """The edge of a body of ground, less the topmost ``share`` of it."""
    over = [(x, top + (foot - top) * share) for x, top, foot in sides]
    return over + [(x, foot) for x, _top, foot in reversed(sides)]


def _paint_body(target, symbol: LithologySymbol, sides, transform, zorder: float, strength: float = 1.0) -> None:
    """The colours of a body of ground, which may dip from one side to the other.

    ``sides`` are ``(x, top, foot)`` in points, from left to right. The shades
    reach one under the next, so no paper shows at a joint.
    """
    top, foot = ground_colours(symbol.rock, symbol.weathered)
    shades = 1 if top == foot else max(2, min(14, int(max(low - high for _x, high, low in sides) / 3)))
    for n in range(shades):
        target.add_patch(Polygon(
            _outline(sides, n / shades), closed=True, linewidth=0, edgecolor="none", transform=transform,
            zorder=zorder, facecolor=mix("#FFFFFF", mix(top, foot, n / max(shades - 1, 1)), strength)))


def _paint_column(target, bands, x0: float, x1: float, transform, zorder: float = 2.0) -> None:
    """A column of ground, as the borehole drawing draws its formation.

    ``bands`` are ``(top, foot, symbol)`` in points. Layers of one ground are
    one body of it, whatever their resistivities, and what has happened to the
    rock runs on across a change of rock.
    """
    bodies: list[list] = []
    for top, foot, symbol in bands:
        if bodies and bodies[-1][2] == symbol:
            bodies[-1][1] = foot
        else:
            bodies.append([top, foot, symbol])
    for top, foot, symbol in bodies:
        _paint_body(target, symbol, [(x0, top, foot + 0.4), (x1, top, foot + 0.4)], transform, zorder)

    def lay(key: str, top: float, foot: float, over: float, **how) -> None:
        draw_pattern(target, key, [(x0, top), (x1, top), (x1, foot), (x0, foot)], transform=transform,
                     ground=False, zorder=zorder + over, **how)

    for top, foot, symbol in bodies:
        lay(symbol.rock, top, foot, 0.1, scale=_ROCK_SCALE)
    for state in ("weathered", "fractured"):
        runs: list[list[float]] = []
        for top, foot, symbol in bodies:
            if not getattr(symbol, state):
                continue
            if runs and runs[-1][1] == top:
                runs[-1][1] = foot
            else:
                runs.append([top, foot])
        for top, foot in runs:
            lay(state, top, foot, 0.2, scale=_STATE_SCALE, origin=(x0 - 2.0, top))


def _paint_between(target, symbol: LithologySymbol, sides, transform, origin) -> None:
    """The ground between two neighbours, faintly."""
    region = _outline(sides)
    _paint_body(target, symbol, sides, transform, 1.0, _BETWEEN)
    draw_pattern(target, symbol.rock, region, scale=_ROCK_SCALE, transform=transform, ground=False,
                 zorder=1.1, alpha=_BETWEEN)
    for state in ("weathered", "fractured"):
        if getattr(symbol, state):
            draw_pattern(target, state, region, scale=_STATE_SCALE, origin=origin, transform=transform,
                         ground=False, zorder=1.2, alpha=_BETWEEN)


class _GroundKey:
    """A symbol's entry in a key: a swatch of the ground, with what has
    happened to it laid over."""

    def __init__(self, symbol: LithologySymbol) -> None:
        self.symbol = symbol

    def lay(self, target, width: float, height: float, transform):
        _paint_column(target, [(0.0, height, self.symbol)], 0.0, width, transform)
        return target.add_artist(Polygon(
            [(0.0, 0.0), (width, 0.0), (width, height), (0.0, height)], closed=True, facecolor="none",
            edgecolor=INK, linewidth=0.5, transform=transform, zorder=3.0))


class PegKey:
    """The peg's entry in a key."""

    def lay(self, target, width: float, height: float, transform):
        # a little smaller than on the ground, to stand within its line of the key
        upright = Affine2D().scale(0.72).translate(width / 2, height * 0.72) + transform
        for points, fill in ((_PEG, _PEG_WOOD), (_PEG_HEAD, _PEG_PAINT)):
            peg = target.add_artist(Polygon(
                points, closed=True, facecolor=fill, edgecolor=INK, linewidth=0.5, joinstyle="round",
                transform=upright, zorder=3.0))
        return peg


class _OpenContactKey:
    """The entry of a contact that ends in a question mark."""

    def lay(self, target, width: float, height: float, transform):
        level, start = height * 0.5, (width - _OPEN - _MARK_SIZE * 0.8) / 2
        target.add_artist(PathPatch(
            MplPath([(start, level), (start + _OPEN, level)]), facecolor="none", edgecolor=INK,
            linewidth=_INFERRED, linestyle=(0, [d / _INFERRED for d in _INFERRED_DASH]), transform=transform,
            zorder=3.0))
        return target.add_artist(Text(
            start + _OPEN + _MARK_SIZE * 0.45, level, "?", fontsize=_MARK_SIZE, fontweight="bold", color=INK,
            ha="center", va="center", transform=transform, zorder=3.1))


class _UnresolvedKey:
    """The entry of what lies below the depth a sounding resolves."""

    def lay(self, target, width: float, height: float, transform):
        level = height * 0.3
        target.add_artist(Polygon(
            [(1.5, level), (width - 1.5, level), (width - 1.5, height), (1.5, height)], closed=True,
            facecolor=_UNRESOLVED, edgecolor=_UNRESOLVED_EDGE, linewidth=0.5, transform=transform, zorder=3.0))
        return target.add_artist(PathPatch(
            MplPath([(0.0, level), (width, level)]), facecolor="none", edgecolor=_REACH, linewidth=_REACH_WIDTH,
            linestyle="--", transform=transform, zorder=3.1))


class _KeySwatch:
    """Lays the entries above in a key, in points from its box's top left."""

    def legend_artist(self, _legend, handle, fontsize, box):
        width, height = box.width, fontsize * 1.2
        top = (box.height - box.ydescent + height) / 2
        transform = Affine2D().scale(1.0, -1.0).translate(-box.xdescent, top) + box.get_transform()

        class Target:
            """The key's box, where the symbols are otherwise laid on axes."""

            @staticmethod
            def add_artist(artist):
                box.add_artist(artist)
                return artist

            add_patch = add_artist

        return handle.lay(Target, width, height, transform)


Legend.update_default_handler_map(dict.fromkeys((_GroundKey, PegKey, _OpenContactKey, _UnresolvedKey), _KeySwatch()))


def _key_handles(key: Sequence[str], symbols: Sequence[LithologySymbol]) -> list:
    """What stands before each entry of the key: its ground, the dashed line of
    a contact, one left open, or the end of what a sounding resolves."""
    named: dict = {symbol.label: _GroundKey(symbol) for symbol in symbols}
    named[phrase("ves.open_contact")] = _OpenContactKey()
    named[phrase("ves.not_resolved")] = _UnresolvedKey()
    return [named[label] if label in named else Line2D(
        [], [], color=INK, lw=_INFERRED, linestyle=(0, [d / _INFERRED for d in _INFERRED_DASH]))
        for label in key]


def place_names(stations: Sequence[tuple[float, float]], widths: Sequence[float], left: float, right: float,
                size: float = NAME_SIZE, over: float = 13.0) -> list[tuple[float, float]]:
    """Where the names of the soundings are written, so that none meets another.

    Each stands ``over`` its station, by default clear of the peg, is kept
    between ``left`` and ``right``, and moves up a line at a time until it is
    clear of the names already placed. The places are the middles of the
    names, in the points of ``stations``. ``placeNames`` in the browser.
    """
    line = size * 1.32
    placed: list[tuple[float, float, float]] = []
    for (x, y), width in zip(stations, widths, strict=True):
        x = min(max(x, left + width / 2), right - width / 2)
        y -= over + size * 0.5
        while any(abs(x - x2) < (width + width2) / 2 + size * 0.6 and abs(y - y2) < line * 0.99
                  for x2, y2, width2 in placed):
            y -= line
        placed.append((x, y, width))
    return [(x, y) for x, y, _width in placed]


def mark_stations(paper: Paper, stations, names, places, colour: str, size: float = NAME_SIZE) -> None:
    """The peg of each sounding, with its name over it."""
    for (x, y), name, (at, up) in zip(stations, names, places, strict=True):
        if y - up > 13.0 + size * 1.2:
            # a name lifted over its neighbour keeps a line to its own peg
            paper.strokes([[(x, y - 10.5), (x, up + size * 0.5)]], COLOURS["leader"], 0.5, 4.4, clip=False)
        paper.shape([(x + dx, y + dy) for dx, dy in _PEG], _PEG_WOOD, INK, 0.5, 4.5, clip=False)
        paper.shape([(x + dx, y + dy) for dx, dy in _PEG_HEAD], _PEG_PAINT, INK, 0.5, 4.6, clip=False)
        paper.write(at, up, name, size, colour=colour, bold=True)


def draw_grass(paper: Paper, surface: Sequence[tuple[float, float]],
               taken: Sequence[tuple[float, float]]) -> None:
    """Grass along the ground, in points, with none from ``a`` to ``b`` of each
    ``taken``: where a peg stands or something is written."""
    xs, ys = [x for x, _y in surface], [y for _x, y in surface]
    blades = []
    for k in range(int(max(xs[-1] - xs[0] - 4.0, 0.0) / 7.0) + 1):
        x = xs[0] + 3.0 + k * 7.0 + (k * 5 % 3) * 0.7
        if x > xs[-1] - 1.0 or any(a < x < b for a, b in taken):
            continue
        y, tall = float(np.interp(x, xs, ys)), 2.8 + (k * 7 % 4) * 0.5
        blades += [[(x, y - 0.5), (x + dx * 0.45, y - tall * 0.6), (x + dx, y - tall)] for dx in (-1.5, 0.0, 1.4)]
    paper.strokes(blades, COLOURS["grass"], 0.6, 4.2, clip=False)


def draw_earth(paper: Paper, surface: Sequence[tuple[float, float]], deep: float = 24.0) -> None:
    """Earth under a ground line, hatched as a survey drawing marks ground.

    It fades to paper within ``deep`` points: what follows below is not known
    from the surface, so no rock is named and no foot is drawn.
    """
    foot = [(surface[-1][0], paper.height), (surface[0][0], paper.height)]
    paper.shape([*surface, *foot], "#FFFFFF", zorder=1.0)
    shades = 12
    for n in range(shades):
        # each reaches a little under the next, so no paper shows at a joint
        paper.shape([(x, y + deep * n / shades) for x, y in surface]
                    + [(x, y + deep * (n + 1) / shades + 0.6) for x, y in reversed(surface)],
                    mix(_EARTH, "#FFFFFF", n / (shades - 1)), zorder=1.1)
    xs, ys = [x for x, _y in surface], [y for _x, y in surface]
    hachures = []
    for k in range(int((xs[-1] - xs[0]) / 5.0) + 1):
        x = xs[0] + 2.0 + k * 5.0
        if k % 4 < 3 and x - 3.6 >= xs[0] and x <= xs[-1]:
            y = float(np.interp(x, xs, ys))
            hachures.append([(x, y + 1.6), (x - 3.6, y + 7.0)])
    paper.strokes(hachures, COLOURS["soil"], 0.7, 1.2)


def title_over(paper: Paper, title: str, places: Sequence[tuple[float, float]], size: float = NAME_SIZE) -> None:
    """The title over the names of the stations, on as many lines as it needs."""
    ax, figure, box = paper.ax, paper.ax.figure, paper.ax.get_position()
    middle = box.x0 + box.width / 2
    room = 2.0 * min(middle, 1.0 - middle) * figure.get_figwidth() * 72.0 - 6.0
    lines = [""]
    for word in title.split():
        longer = f"{lines[-1]} {word}".strip()
        if lines[-1] and paper.text_width(longer, plt.rcParams["axes.titlesize"], bold=True) > room:
            lines.append(word)
        else:
            lines[-1] = longer
    ax.set_title("\n".join(lines), pad=_name_room(min(up for _x, up in places), size))


def _name_room(up: float, size: float = NAME_SIZE) -> float:
    """How far over the frame the title clears a name written at ``up``."""
    return max(size * 1.2 - up, 6.0)


def settle(paper: Paper, title: str, places: Sequence[tuple[float, float]]) -> Paper:
    """Give the axes their place, with the title over the names of the stations.

    Names lifted over each other take more height than one line of them. The
    figure is made taller by that, and what is drawn under them keeps its
    size: on a ground profile that lost it the pegs came closer together, and
    lifted the names onto the title.
    """
    figure, ups = paper.ax.figure, [up for _x, up in places]
    title_over(paper, title, places)
    figure.set_figheight(figure.get_figheight() + (_name_room(min(ups)) - _name_room(max(ups))) / 72.0)
    figure.draw_without_rendering()
    figure.set_layout_engine("none")
    return Paper(paper.ax)


def plain_colour_bar(bar) -> None:
    """Round numbers on a colour bar, written out: 10, 200 and 1,000."""
    ticks = scale_ticks(*bar.mappable.get_clim(), most=9)
    bar.set_ticks(ticks, labels=[plain_number(tick) for tick in ticks])
    bar.minorticks_off()


# ---------------------------------------------------------------- the section


def _column_edges(paper: Paper, positions: Sequence[float], half_width_m: float) -> list[tuple[float, float]]:
    return [(paper.at(x - half_width_m, 0.0)[0], paper.at(x + half_width_m, 0.0)[0]) for x in positions]


def _strip(x0: float, x1: float) -> float:
    """How wide the resistivity strip on the edge of a column is."""
    return min(4.2, (x1 - x0) * 0.3)


def _open_contacts(ground: dict) -> dict[tuple[int, int], list[dict]]:
    """The contacts left open beside each column, from the top down, by the
    column and its side: 1 is right of it and -1 left of it."""
    beside: dict[tuple[int, int], list[dict]] = {}
    for contact in ground["contacts"]:
        if contact["open"]:
            right = contact["line"][0][0] == 0
            beside.setdefault((contact["gap"], 1) if right else (contact["gap"] + 1, -1), []).append(contact)
    return beside


def _number_sides(width: float, edges: Sequence[tuple[float, float]], needs: Sequence[float],
                  marked: Collection[tuple[int, int]]) -> list[tuple[int, float]]:
    """The side of each column its numbers may stand on, and the room there.

    1 is right of it, before the next column. -1 is left of it: for the first
    column where the open end of the section has more room, and for one with
    another peg close on its right, where the ground before it has room for
    its numbers and those of the column over there, or at least for numbers
    that run up it where the right has not even that. ``needs`` is the room
    the numbers of each column take, and ``marked`` the sides where open
    contacts take some of it. ``numberSides`` in the browser.
    """
    def taken(k: int, side: int) -> float:
        return _OPEN_ROOM if (k, side) in marked else 0.0

    order = sorted(range(len(edges)), key=lambda k: edges[k])
    sides: dict[int, tuple[int, float]] = {}
    for n, k in enumerate(order):
        before, after = order[n - 1] if n else None, order[n + 1] if n + 1 < len(order) else None
        right = (width if after is None else edges[after][0] - taken(after, -1)) - edges[k][1] - taken(k, 1)
        left = edges[k][0] - taken(k, -1)
        if before is not None:
            left -= edges[before][1] + taken(before, 1) + (needs[before] if sides[before][0] > 0 else 0.0)
        turn = left > right if before is None else after is not None and (
            right < needs[k] <= left or right < _TURNED_ROOM <= left)
        sides[k] = (-1, left) if turn else (1, right)
    return [sides[k] for k in range(len(edges))]


def _number_spots(paper: Paper, ground: dict, edges: Sequence[tuple[float, float]],
                  unit: str) -> list[dict | None]:
    """Where the resistivity of each layer of each column is written.

    On its layer, where that has the room; else beside the column, with a line
    to the layer (:func:`_number_sides`). The topmost layer is often thin:
    where the pegs leave the room, the numbers of the thin ones stand over the
    ground, all of them alike, and not on the contacts under it. Of the rest,
    a number runs up its layer, or up beside it, and one with no room at all
    is left out (None): the strip on the column's edge still gives that
    resistivity. ``numberSpots`` in the browser.
    """
    line = _NUMBER_SIZE * 1.3
    columns, marked = ground["columns"], _open_contacts(ground)
    pegs = [(x0 + x1) / 2 for x0, x1 in edges]
    sides = _number_sides(paper.width, edges, [
        max(paper.text_width(layer["text"] + unit, _NUMBER_SIZE) for layer in layers) + 13.0
        for layers in columns], marked)
    rows = []
    for k, (layers, (x0, x1), peg, (side, gap)) in enumerate(zip(columns, edges, pegs, sides, strict=True)):
        sky = min([x for x in pegs if x > peg], default=paper.width + 24.0) - peg
        out = _OPEN_ROOM if (k, side) in marked else 0.0
        row = []
        for layer in layers:
            inner = x0 + (_strip(x0, x1) if layer["symbol"] is not None else 0.0)
            text = layer["text"] + unit
            wide = paper.text_width(text, _NUMBER_SIZE)
            top, foot = paper.at(0.0, layer["top_m"])[1], paper.at(0.0, layer["bottom_m"])[1]
            row.append({
                "text": text, "x": (inner + x1) / 2, "y": (top + foot) / 2, "ha": "center", "up": 0.0, "tie": [],
                "wide": wide, "on": wide + 3.0 <= x1 - inner and foot - top >= line,
                "beside": wide + 13.0 <= gap, "over": wide + 9.0 <= sky,
                "upright": wide + 3.0 <= foot - top and x1 - inner >= line, "upright_beside": gap >= _TURNED_ROOM,
                "edge": x1 if side > 0 else x0, "side": side, "out": out,
                "ink": INK if layer["resolved"] else COLOURS["leader"],
            })
        rows.append(row)
    over = all(row[0]["over"] for row in rows if not row[0]["on"])
    spots: list[dict | None] = []
    for row, peg in zip(rows, pegs, strict=True):
        beside = []
        for k, spot in enumerate(row):
            if spot["on"]:
                pass
            elif over and k == 0:
                spot.update(x=peg + 5.0, y=-7.0, ha="left", tie=[(peg + 8.0, -3.0), (peg + 8.0, spot["y"])])
            elif spot["beside"]:
                beside.append(spot | {"tall": line, "reach": spot["out"] + 7.0})
                spot = beside[-1]
                spot.update(x=spot["edge"] + (spot["out"] + 8.0) * spot["side"],
                            ha="left" if spot["side"] > 0 else "right")
            elif spot["upright"]:
                spot.update(up=90.0)
            elif spot["upright_beside"]:
                beside.append(spot | {"tall": spot["wide"] + 2.0, "reach": spot["out"] + 3.4})
                spot = beside[-1]
                spot.update(x=spot["edge"] + (spot["out"] + 4.0 + line / 2) * spot["side"], up=90.0)
            else:
                spots.append(None)
                continue
            spots.append(spot)
        middles = [spot["y"] for spot in beside]
        for spot, middle, y in zip(beside, middles, stack_blocks(
                middles, [spot["tall"] for spot in beside], 0.0, 0.6, paper.height - 1.0), strict=True):
            # one that runs up is met level with its layer, as far as it reaches
            tall = spot["wide"] / 2 if spot["up"] else 0.0
            spot.update(y=y, tie=[(spot["edge"], middle), (
                spot["edge"] + spot["reach"] * spot["side"], min(max(middle, y - tall), y + tall))])
    return spots


def _fit_section(ax, ground: dict, positions, half_width_m: float) -> str:
    """Set the ground a section covers, and say how its numbers are written.

    The ground runs on a little past the end columns, and further where the
    numbers beside them need it, but never by more than two fifths of the
    figure, which is there to show the ground. The unit is written with the
    numbers where that leaves them all room to be read level; the colour bar
    has it too.
    """
    first, last = min(positions) - half_width_m, max(positions) + half_width_m
    paper = Paper(ax)
    longest = max(paper.text_width(layer["text"], _NUMBER_SIZE) for layers in ground["columns"] for layer in layers)
    unit_width = paper.text_width(" ohm-m", _NUMBER_SIZE)

    def cover(left: float, right: float) -> Paper:
        metres = (last - first) / (paper.width - left - right)
        ax.set_xlim(first - left * metres, last + right * metres)
        return Paper(ax)

    tried = []
    for unit, room in ((" ohm-m", longest + unit_width + 15.0), ("", longest + 15.0)):
        for left, right in ((9.0, 9.0), (9.0, room), (room, 9.0), (room, room)):
            if tried and left + right > 0.4 * paper.width:
                continue
            covered = cover(left, right)
            spots = _number_spots(covered, ground, _column_edges(covered, positions, half_width_m), unit)
            tried.append((sum(spot is None for spot in spots), sum(bool(spot and spot["up"]) for spot in spots),
                          len(tried), unit, left, right))
    _missing, _turned, _order, unit, left, right = min(tried)
    cover(left, right)
    return unit


def _draw_ground(paper: Paper, ground: dict, edges: Sequence[tuple[float, float]], cmap, norm) -> None:
    """The columns of a section, each to the depth its sounding resolves, with
    the contacts and the ground inferred between them."""
    def depth(z: float) -> float:
        return paper.at(0.0, z)[1]

    def across(gap: int, share: float) -> float:
        return edges[gap][1] + (edges[gap + 1][0] - edges[gap][1]) * share

    for fill in ground["fills"]:
        a = fill["gap"]
        _paint_between(paper.ax, fill["symbol"], [(across(a, share), depth(top), depth(foot))
                                                  for share, top, foot in fill["sides"]],
                       paper.transform, (edges[a][0] - 2.0, 0.0))
    for contact in ground["contacts"]:
        if not contact["open"]:
            paper.strokes([[(across(contact["gap"], share), depth(z)) for share, z in contact["line"]]],
                          INK, _INFERRED, 3.0, dash=_INFERRED_DASH)
    for (k, side), left_open in _open_contacts(ground).items():
        x, half = edges[k][side > 0], (across(k if side > 0 else k - 1, 0.5) - edges[k][side > 0]) * side
        # as far as the mark clears one that may stand opposite
        out = max(0.0, min(_OPEN, half - _MARK_SIZE * 0.8))
        ends = []
        for contact in left_open:
            here, there = (depth(z) for _share, z in contact["line"][::side])
            ends.append(here + (there - here) * (out / half if out else 0.0))
            paper.strokes([[(x, here), (x + out * side, ends[-1])]], INK, _INFERRED, 3.0, dash=_INFERRED_DASH)
        for level in stack_blocks(ends, [_MARK_SIZE * 0.9] * len(ends), 0.0, 1.2, paper.height):
            paper.write(x + (out + _MARK_SIZE * 0.45) * side, level, "?", _MARK_SIZE, bold=True, zorder=3.1)
    for layers, resolved, (x0, x1) in zip(ground["columns"], ground["resolved_m"], edges, strict=True):
        read, floor = layers[0]["symbol"] is not None, depth(resolved)
        bands = [(depth(layer["top_m"]), depth(layer["bottom_m"])) for layer in layers]
        seen = [(band, layer) for band, layer in zip(bands, layers, strict=True) if layer["resolved"]]
        if read:
            _paint_column(paper.ax, [(*band, layer["symbol"]) for band, layer in seen], x0, x1, paper.transform)
        # the resistivity itself: a strip down the edge of the ground, or the
        # whole column where nobody has read any ground into it
        edge = x0 + _strip(x0, x1) if read else x1
        for (top, foot), layer in seen:
            paper.shape([(x0, top), (edge, top), (edge, foot), (x0, foot)],
                        mcolors.to_hex(cmap(norm(max(layer["rho_ohm_m"], norm.vmin)))), zorder=2.4)
        paper.strokes([[(x0, top), (x1, top)] for (top, _foot), _layer in seen[1:]], INK if read else "#FFFFFF",
                      0.7, 2.6)
        paper.strokes([[(x, 0.0), (x, floor)] for x in ((x0, edge, x1) if read else (x0, x1))], INK, 0.6, 2.7)
        if floor < paper.height - 0.05:
            # what the sounding was too short to see: no rock, only where the
            # model that was fitted has its boundaries
            paper.shape([(x0, floor), (x1, floor), (x1, paper.height), (x0, paper.height)], _UNRESOLVED, zorder=2.0)
            paper.strokes([[(x, floor), (x, paper.height)] for x in (x0, x1)], _UNRESOLVED_EDGE, 0.5, 2.5)
            paper.strokes([[(x0, top), (x1, top)] for top, _foot in bands[len(seen):]], _UNRESOLVED_EDGE, 0.6, 2.5)
            # over the fade at the foot of the figure, which would hide it
            paper.strokes([[(x0 - 3.0, floor), (x1 + 3.0, floor)]], _REACH, _REACH_WIDTH, 3.6, dash=_REACH_DASH)


def _fade_out(ax, top: float, foot: float, colour: str, beyond: float = 0.0) -> None:
    """The ground going on below the figure: it fades to paper, with no edge.

    ``beyond`` is how far the fade reaches past the sides of the axes, as a
    share of their width, where lines are drawn along those sides.
    """
    veil = np.empty((48, 1, 4))
    veil[..., :3] = mcolors.to_rgb(colour)
    veil[..., 3] = np.linspace(0.0, 1.0, 48)[:, None]
    x0, x1 = ax.get_xlim()
    past = (x1 - x0) * beyond
    ax.imshow(veil, extent=(x0 - past, x1 + past, foot, top), aspect="auto", interpolation="bilinear",
              zorder=3.5).set_clip_on(not beyond)


def _figure_places(
    steps: list[tuple[float, float, float]],
    widths: list[float],
    size: float,
    room: tuple[float, float],
    notes: list[tuple[float, list[float]]],
) -> list[tuple[float, float, list[tuple[float, float]]]] | None:
    """Where each layer's resistivity is written beside the model's line.

    ``steps`` are the layers as ``(x, top, foot)``, in points from the top
    left corner of a panel of ``room`` (its width and height); ``widths`` is
    how wide each figure is and ``size`` how high. A figure stands beside its
    own layer, to the right of the line or to the left, as near the layer's
    middle as it can be clear of the line, of the frame and of whatever is
    written already. The half-space has no middle, and is written just under
    its top. ``notes`` are the words written on a level of the panel, as
    ``(width, middles)``: they are placed first, at either end of the first of
    those levels where they are clear.

    Returns the left edge and the middle of each figure, then of each note,
    and the line that ties it to its layer where it had to be moved off it.
    None where something has no clear place. ``figurePlaces`` in the browser.
    """
    width, height = room
    line = [(x, top, x, foot) for x, top, foot in steps]
    line += [(min(a[0], b[0]), a[2], max(a[0], b[0]), a[2]) for a, b in zip(steps, steps[1:], strict=False)]
    taken: list[tuple[float, float, float, float]] = []

    def clear(x: float, y: float, wide: float) -> bool:
        x0, y0, x1, y1 = x, y - size / 2, x + wide, y + size / 2
        if x0 < 2.5 or y0 < 0.5 or x1 > width - 2.5 or y1 > height - 1.0:
            return False
        return not any(a < x1 + 1.5 and c > x0 - 1.5 and b < y1 + 0.8 and d > y0 - 0.8 for a, b, c, d in line + taken)

    def take(x: float, y: float, wide: float) -> None:
        taken.append((x, y - size / 2, x + wide, y + size / 2))

    said: list[tuple[float, float, list]] = []
    for wide, middles in notes:
        spots = [(x, y) for y in middles for x in (width - 4.0 - wide, 4.0) if clear(x, y, wide)]
        if not spots:
            return None
        take(*spots[0], wide)
        said.append((*spots[0], []))

    def options(k: int) -> list[tuple[float, float, float, bool]]:
        x, top, foot = steps[k]
        half_space = k == len(steps) - 1
        want = top + 0.08 * height if half_space else (top + foot) / 2
        found = []
        for n in range(int((foot - top) / 2 + 3 * size) + 1):
            for y in {want - n, want + n}:
                # a figure that has left its layer is tied to it by a line
                off = y + size / 2 < top + min(2.0, foot - top) or y - size / 2 > foot - min(2.0, foot - top)
                for left in (False, True):
                    at = x - 4.0 - widths[k] if left else x + 4.0
                    if clear(at, y, widths[k]):
                        found.append((abs(y - want) / size + 0.5 * left + 3.0 * off, at, y, off))
        return sorted(found)

    # the layer with the fewest places to go is given one first
    places: dict[int, tuple[float, float, list]] = {}
    for k in sorted(range(len(steps)), key=lambda k: (len(options(k)), k)):
        found = options(k)
        if not found:
            return None
        _cost, x, y, off = found[0]
        take(x, y, widths[k])
        step, top, foot = steps[k]
        places[k] = (x, y, [(step, (top + foot) / 2), (x if x > step else x + widths[k], y)] if off else [])
    return [places[k] for k in range(len(steps))] + said


def _panel_places(
    steps: list[tuple[float, float, float]],
    widths: list[float],
    size: float,
    room: tuple[float, float],
    notes: list[tuple[float, list[float]]],
) -> tuple[float, float, list[tuple[float, float, list[tuple[float, float]]]]]:
    """:func:`_figure_places`, on a panel widened until everything has one.

    Returns how much paper to add beyond the model at the left and at the
    right, in points of the panel, which keeps its size: the line is drawn
    that much narrower. A model of many thin layers can leave no clear place
    beside any of them; its figures then stand in a column beyond the line,
    each tied to its layer. ``panelPlaces`` in the browser.
    """
    width = room[0]
    for extra in range(0, int(width * 0.6), 5):
        for left, right in ((0.0, float(extra)), (float(extra), 0.0), (extra / 2, extra / 2)):
            share = (width - left - right) / width
            places = _figure_places(
                [(left + x * share, top, foot) for x, top, foot in steps], widths, size, room, notes)
            if places is not None:
                return left, right, places
    right = max(widths) + 14.0
    share = (width - right) / width
    beyond = max(x for x, _top, _foot in steps) * share + 4.0
    middles = [top + 0.08 * room[1] if k == len(steps) - 1 else (top + foot) / 2
               for k, (_x, top, foot) in enumerate(steps)]
    column = stack_blocks(middles, [size] * len(steps), 0.5, 1.0, room[1] - 1.0)
    return 0.0, right, [
        (beyond + 6.0, y, [(x * share, middle), (beyond, middle), (beyond + 5.0, y)])
        for (x, _top, _foot), middle, y in zip(steps, middles, column, strict=True)
    ] + [(4.0, heights[0], []) for _wide, heights in notes]


def _draw_layer_column(axg, model: LayeredModel, symbols: Sequence[LithologySymbol], depth_max: float,
                       background: str) -> None:
    """The ground the layers beside it are read as, fading where it goes on.

    The axes must have their place on the figure by now.
    """
    paper = Paper(axg)
    tops = [float(z) for z in model.depths_top]
    bands = [
        (top / depth_max * paper.height, min(foot, depth_max) / depth_max * paper.height, symbol)
        for top, foot, symbol in zip(tops, [*tops[1:], depth_max], symbols, strict=True) if top < depth_max]
    _paint_column(axg, bands, 0.0, paper.width, paper.transform)
    paper.strokes([[(0.0, top), (paper.width, top)] for top, _foot, _symbol in bands[1:]], INK, 0.7, 2.6)
    paper.strokes([[(x, 0.0), (x, paper.height - 0.5)] for x in (0.0, paper.width)], INK, 0.6, 2.7, clip=False)
    _fade_out(axg, depth_max * (1.0 - _FADE), depth_max, background, beyond=1.0 / paper.width)
    paper.strokes([[(-1.5, 0.0), (paper.width + 1.5, 0.0)]], COLOURS["soil"], 1.7, 4.1, clip=False)


def plot_sounding_curve(
    sounding: VESSounding,
    model: LayeredModel | None = None,
    rho_calc: np.ndarray | None = None,
    ab2_calc: np.ndarray | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    show_splice: bool = True,
    depth_max: float | None = None,
    reference_model: LayeredModel | None = None,
    reference_label: str = "reference model",
    model_range=None,
    interpretation=None,
):
    """Log-log sounding curve with optional fitted model panel.

    Left: apparent resistivity against AB/2 with the field segments,
    the spliced curve and the model response. Right: the layered model
    as a resistivity-depth step plot. One key under the two panels names
    everything drawn on either, with the fit error.

    Given the ``interpretation`` of the model, a column beside the panel shows
    the ground each layer is read as, in the symbols of the borehole drawing,
    and the key names them. Without one there is no column: the resistivities
    alone name no rock.

    ``depth_max`` is the depth of investigation; left unset it is the
    toolkit's default fraction of the largest AB/2, the same rule the
    interpretation uses. The panel is drawn to :func:`model_depth_m` of it,
    the depth the layer column is drawn to as well, with the depth of
    investigation dashed where the panel runs past it.
    ``reference_model`` (an imported IPI2Win model, say) is drawn dashed
    on both panels so the two interpretations can be read together.
    ``model_range`` (:func:`groundwater.ves.model_range.sample_model_range`)
    draws its fan of sampled models in grey under the best fit, on both
    panels.
    """
    style = style or HouseStyle()
    symbols = layer_symbols(model, interpretation) if model is not None else None
    axg = None
    with figure_context(style):
        if model is not None and symbols is not None:
            fig, (ax, axm, axg) = plt.subplots(
                1, 3, figsize=(style.figure_width_in, 3.5), width_ratios=[1.6, 1, 0.15],
                layout="constrained",
            )
        elif model is not None:
            fig, (ax, axm) = plt.subplots(
                1, 2, figsize=(style.figure_width_in, 3.5), width_ratios=[1.6, 1],
                layout="constrained",
            )
        else:
            fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.75, 3.4),
                                   layout="constrained")
            axm = None
        ax.set_xscale("log")
        ax.set_yscale("log")

        # field segments
        markers = ["o", "s", "^", "D", "v", "P"]
        for k, idx in enumerate(sounding.segments()):
            mn = sounding.mn[idx][0] if len(idx) else float("nan")
            label = f"Readings, MN = {fmt_num(mn)} m" if np.isfinite(mn) else "Field readings"
            ax.plot(
                sounding.ab2[idx],
                sounding.rho_app[idx],
                markers[k % len(markers)],
                ms=4.5,
                mfc="white",
                mec=style.accent_color,
                mew=1.2,
                ls="none",
                label=label,
                zorder=3,
            )
        if show_splice and len(sounding.segments()) > 1:
            ab2_s, rho_s, _ = splice_segments(sounding)
            ax.plot(
                ab2_s, rho_s, "-", color=style.accent_color, lw=1.0, alpha=0.8,
                label="Spliced curve", zorder=2,
            )
        if model_range is not None and model_range.fan_curves:
            for curve in model_range.fan_curves:
                ax.plot(model_range.ab2, curve, "-", color="#999999", lw=0.6, alpha=0.4, zorder=1)
            ax.plot([], [], "-", color="#999999", lw=1.0, label="Models that fit")
        if model is not None:
            if rho_calc is None or ab2_calc is None:
                ab2_calc = np.geomspace(sounding.ab2.min(), sounding.ab2.max(), 60)
                # the array decides the kernel: drawing a Schlumberger
                # response over Wenner readings shows a model that misses
                # its own data by tens of percent
                rho_calc = (
                    forward_wenner(model, ab2_calc)
                    if sounding.array_type.startswith("wenner")
                    else forward_schlumberger(model, ab2_calc)
                )
            err = model.fit_error_percent
            ax.plot(
                ab2_calc, rho_calc, "-", color=style.secondary_color, lw=1.8, zorder=2,
                label=f"Fitted model, {model.n_layers} layers"
                + (f" (fit error {err:.1f}%)" if err is not None else ""),
            )
        if reference_model is not None:
            ab2_ref = np.geomspace(sounding.ab2.min(), sounding.ab2.max(), 60)
            rho_ref = (
                forward_wenner(reference_model, ab2_ref)
                if sounding.array_type.startswith("wenner")
                else forward_schlumberger(reference_model, ab2_ref)
            )
            ax.plot(ab2_ref, rho_ref, "--", color="#777777", lw=1.2, zorder=2,
                    label=reference_label)
        # a Wenner sounding's x axis is the spacing a, not half AB
        ax.set_xlabel(
            ("a" if sounding.array_type.startswith("wenner") else "AB/2") + " (m, log scale)"
        )
        ax.set_ylabel("Apparent resistivity (Ω·m, log scale)")
        title = ax.set_title(f"{sounding.label} sounding curve")
        # the room vesCurve leaves around the curve in the browser, so that a
        # number at the edge of the axis is on both figures or on neither
        ax.margins(x=0.05, y=0.06)
        rule_log_axis(ax, "x")
        rule_log_axis(ax, "y")

        if axm is not None and model is not None:
            from .interpret import depth_of_investigation

            doi = (float(depth_max) if depth_max is not None
                   else depth_of_investigation(float(np.max(sounding.ab2))))
            # the deepest interface must stay on the panel, or the model
            # shown is not the model fitted
            depth_max = model_depth_m(model, doi)
            _mark_investigation_depth(axm, doi, depth_max, x=None)
            if model_range is not None:
                from .model_range import drilling_depth_band

                # the drilling depth's band (PLAN.md step 3.6), shaded across
                # the panel; where every model is cut back to the depth of
                # investigation it has no height, and is drawn as a line. The
                # caption names it: a label would sit under the legend the
                # reference model puts in the lower corner.
                band = drilling_depth_band(model_range)
                if band is not None:
                    top, base = (min(v, depth_max) for v in band)
                    if base - top > 0.005 * depth_max:
                        axm.axhspan(top, base, color=style.accent_color, alpha=0.14, lw=0)
                    else:
                        axm.axhline(top, color=style.accent_color, alpha=0.5, lw=2.0)
                for rho_k, h_k in model_range.fan:
                    z_k, r_k = _model_step(LayeredModel(rho_k, h_k), depth_max)
                    axm.plot(r_k, z_k, color="#999999", lw=0.6, alpha=0.4)
            z, r = _model_step(model, depth_max)
            axm.plot(r, z, color=style.secondary_color, lw=2.0, label="fitted model")
            if reference_model is not None:
                z_ref, r_ref = _model_step(reference_model, depth_max)
                axm.plot(r_ref, z_ref, "--", color="#777777", lw=1.2,
                         label=reference_label)
            axm.set_xscale("log")
            axm.set_ylim(depth_max, 0)
            axm.set_xlabel("Layer resistivity (ohm-m)")
            axm.set_ylabel("Depth (m)")
            axm.set_title("Layered model")
            axm.grid(True, which="both")
            rule_log_axis(axm, "x", most=4, least=2)
        # one key for the two panels: the fitted model and the reference are
        # drawn alike on both
        handles, labels = ax.get_legend_handles_labels()
        if axg is not None and symbols is not None and model is not None:
            axg.set_ylim(depth_max, 0)
            axg.set_xlim(0, 1)
            axg.set_autoscale_on(False)
            axg.axis("off")
            axg.set_title(phrase("ves.column_heading"), fontsize=8, fontweight="normal")
            shown = [symbol for symbol, top in zip(symbols, model.depths_top, strict=True) if top < depth_max]
            ground = list(dict.fromkeys(symbol.label for symbol in shown))
            handles, labels = handles + _key_handles(ground, shown), labels + ground
        key_below(fig, handles, labels, most=3)
        fit_title(title)
        if axm is not None and model is not None:
            _write_layer_figures(fig, axm, model, depth_max, doi)
        if axg is not None and symbols is not None and model is not None:
            fig.draw_without_rendering()
            fig.set_layout_engine("none")
            _draw_layer_column(axg, model, symbols, depth_max, style.background)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def plot_model_pseudosection(
    model: LayeredModel,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    depth_max: float | None = None,
    title: str | None = None,
    investigation_depth_m: float | None = None,
):
    """Single sounding layer column coloured by resistivity.

    The 'pseudo-section showing apparent resistivity and layer
    thicknesses' figure of the survey reports: horizontal bands to
    scale with a logarithmic resistivity colour bar. The figure of a
    layer too thin to hold it stands beside the column, with a line to it.

    Given ``investigation_depth_m``, the column is drawn to
    :func:`model_depth_m` of it - the depth the curve's model panel is
    drawn to - with the depth of investigation dashed where the column
    runs past it. Drawn to the depth of investigation alone, a basement
    below it was left off the column and its label printed under the
    frame.
    """
    style = style or HouseStyle()
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.72, 3.6))
        tops = model.depths_top
        if depth_max is None and investigation_depth_m:
            depth_max = model_depth_m(model, investigation_depth_m)
        if depth_max is None:
            depth_max = (tops[-1] if len(tops) > 1 else 10) * 1.35 + 3
        cmap = plt.get_cmap("viridis")
        norm = _rho_norm([model])
        # a layer below the frame has no band to label
        shown = [i for i in range(model.n_layers) if i == 0 or tops[i] < depth_max]
        feet = [min(tops[i + 1] if i + 1 < len(tops) else depth_max, depth_max) for i in shown]
        # the plot is about 3 in tall and a label with its plate 0.24 in: one
        # on a thinner band covered the bands either side, and at the top the
        # title. The column gives up some of its width to the ones outside.
        label_m = 0.085 * depth_max
        thin = [i for i, foot in zip(shown, feet, strict=True) if foot - tops[i] < label_m]
        column = 0.6 if thin else 1.0
        for i, bottom in zip(shown, feet, strict=True):
            rho = model.resistivities[i]
            ax.axhspan(tops[i], bottom, xmax=column, color=cmap(norm(max(rho, norm.vmin))))
            if i not in thin:
                ax.text(
                    column / 2, (tops[i] + bottom) / 2, f"{fmt_num(rho, 4)} ohm-m",
                    ha="center", va="center", fontsize=9,
                    color="white", transform=ax.get_yaxis_transform(),
                    bbox=dict(boxstyle="round,pad=0.25", fc="#00000055", ec="none"),
                )
        middles = [(tops[i] + feet[shown.index(i)]) / 2 for i in thin]
        for i, middle, z_text in zip(thin, middles, stack_blocks(
                middles, [0.06 * depth_max] * len(thin), 0.0, 0.0, depth_max), strict=True):
            ax.plot([column, column + 0.035, column + 0.05], [middle, z_text, z_text], color="#777777", lw=0.7,
                    transform=ax.get_yaxis_transform())
            ax.text(column + 0.06, z_text, f"{fmt_num(model.resistivities[i], 4)} ohm-m", ha="left", va="center",
                    fontsize=9, color="#333333", transform=ax.get_yaxis_transform())
        for i in shown[1:]:
            ax.axhline(tops[i], xmax=column, color="white", lw=1.0)
        if thin:
            # the frame is the column's, not that of the figures beside it
            ax.spines[["top", "right", "bottom"]].set_visible(False)
            ax.plot([0, column, column, 0], [0, 0, 1, 1], color=ax.spines["left"].get_edgecolor(),
                    lw=ax.spines["left"].get_linewidth(), transform=ax.transAxes, clip_on=False)
        _mark_investigation_depth(ax, investigation_depth_m, depth_max)
        ax.set_ylim(depth_max, 0)
        ax.set_xlim(0, 1)
        ax.set_xticks([])
        ax.set_ylabel("Depth (m)")
        heading = ax.set_title(title or f"{model.sounding_id or 'VES'} layer section")
        sm = cm.ScalarMappable(norm=norm, cmap=cmap)
        cbar = fig.colorbar(sm, ax=ax, pad=0.04)
        cbar.set_label("Resistivity (ohm-m)")
        plain_colour_bar(cbar)
        ax.grid(False)
        fig.tight_layout()
        if fit_title(heading):
            fig.tight_layout()
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def plot_geoelectric_section(
    models: list[LayeredModel],
    positions: list[float] | None = None,
    labels: list[str] | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    depth_max: float | None = None,
    title: str = "Interpreted geoelectric cross-section",
    half_width_m: float | None = None,
    note: str = "",
    correlate: list[bool] | None = None,
    interpretations: Sequence | None = None,
):
    """Cross-section through several soundings along a profile.

    Each sounding is drawn as a column of ground at its chainage. Given
    ``interpretations`` (one for each model, None for a sounding without),
    each layer carries the symbol of the words it is interpreted as, with its
    resistivity written on it and as a coloured strip down the column's edge.
    A sounding without one is coloured by its resistivity: the figure names
    no rock that nobody read into it. A column is ground down to the depth its
    own sounding resolves, which its interpretation gives. A red dashed line
    marks that depth and what lies below it is a pale tint, not a rock.

    Between two neighbours the contacts are inferred where ``correlate`` (one
    flag per adjacent pair, all True by default) allows it - a caller that
    knows two stations are too far apart to share a horizon passes False for
    that gap and the columns stand alone. A contact is joined to the top of
    the same layer under the next sounding. Ground found under one of the two
    only pinches out, or its contacts are left open and end in a question
    mark; :mod:`groundwater.ves.section` holds the rule. The ground between
    two columns is drawn faintly, where both read the same.

    ``half_width_m`` is how much ground either side of the peg a column
    stands for. The default divides the profile between the soundings,
    which is fine for the evenly spaced default positions and wrong for
    real ones: two soundings 20 km apart came out as two columns 8 km
    wide, which says the sounding measured 8 km of ground. Pass the
    sounding's own lateral reach - its largest electrode half-spacing is
    the defensible number - and the column stands for what it sampled.

    ``note`` is printed under the axes. Use it to say what the figure
    cannot: chiefly that a correlation drawn across a gap much larger
    than the depth of investigation is a line between two points, not a
    horizon anybody traced.
    """
    style = style or HouseStyle()
    if not models:
        raise ValueError("a geoelectric section needs at least one sounding model")
    if positions is None:
        positions = list(np.arange(len(models), dtype=float) * 100.0)
    if labels is None:
        labels = [m.sounding_id or f"VES {i + 1}" for i, m in enumerate(models)]
    # The three lists are read as one column per sounding, so they have to
    # agree. A caller that derives them separately can desynchronise them: the
    # workbook reader skips a sheet whose resistivity column was never
    # labelled, which leaves the models one short of a chainage list typed by
    # hand. Zipped, that draws the section with a sounding silently dropped or
    # the labels off by one - neither of which is visible in the finished
    # figure, and both of which reach a signed survey report.
    if len(positions) != len(models) or len(labels) != len(models):
        raise ValueError(
            f"{len(models)} soundings need {len(models)} positions and "
            f"{len(models)} labels; got {len(positions)} and {len(labels)}"
        )
    # Two columns at one chainage are one drawn over the other, and the
    # column width is capped at the narrowest gap, so a single repeated
    # position also shrank every other column on the section to a sliver.
    ordered_x = sorted(float(x) for x in positions)
    repeated = sorted({a for a, b in zip(ordered_x, ordered_x[1:], strict=False) if b == a})
    if repeated:
        raise ValueError(
            "more than one sounding is placed at "
            + ", ".join(f"{x:g} m" for x in repeated)
            + " along the profile; a section draws one column at each station, "
            "and one would hide the other"
        )
    if depth_max is None:
        depth_max = section_depth_m(models)
    half_w = column_half_width(positions, half_width_m)
    if correlate is None:
        correlate = [True] * max(len(models) - 1, 0)
    if len(correlate) != max(len(models) - 1, 0):
        raise ValueError(
            f"{len(models)} soundings have {max(len(models) - 1, 0)} gaps between "
            f"them; got {len(correlate)} correlation flags"
        )
    if interpretations is not None and len(interpretations) != len(models):
        raise ValueError(
            f"{len(models)} soundings need {len(models)} interpretations; got {len(interpretations)}"
        )
    ground = section_ground(models, depth_max, interpretations, correlate)
    columns = ground["columns"]
    symbols = [layer["symbol"] for layers in columns for layer in layers if layer["symbol"] is not None]
    cmap = plt.get_cmap("viridis")
    norm = _rho_norm(models)

    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 3.5), layout="constrained")
        ax.set_autoscale_on(False)
        ax.set_ylim(depth_max, 0)
        ax.set_xlabel("Distance along profile (m)")
        ax.set_ylabel("Depth (m)")
        ax.set_title(title)
        ax.grid(False)
        ax.spines[["top", "right"]].set_visible(False)
        bar = fig.colorbar(cm.ScalarMappable(norm=norm, cmap=cmap), ax=ax, pad=0.02, aspect=26)
        bar.set_label("Layer resistivity (ohm-m)")
        plain_colour_bar(bar)
        key_below(fig, _key_handles(ground["key"], symbols), ground["key"], notes=[note] if note else [])
        fig.draw_without_rendering()

        # The axes have their size now, and that settles what fits on them:
        # how the numbers are written, how many lines the title takes and the
        # room the names take over the ground, which the title is lifted by.
        unit = _fit_section(ax, ground, positions, half_w)
        paper = Paper(ax)
        wide = [paper.text_width(label, NAME_SIZE, bold=True) for label in labels]

        def names(paper: Paper) -> tuple[list, list]:
            stations = [paper.at(x, 0.0) for x in positions]
            return stations, place_names(stations, wide, -30.0, paper.width + 20.0)

        paper = settle(paper, title, names(paper)[1])
        edges = _column_edges(paper, positions, half_w)
        _draw_ground(paper, ground, edges, cmap, norm)
        _fade_out(ax, depth_max * (1.0 - _FADE), depth_max, style.background)
        stations, places = names(paper)
        title_over(paper, title, places)
        surface = [(0.0, 0.0), (paper.width, 0.0)]
        paper.strokes([surface], COLOURS["soil"], 1.7, 4.1, clip=False)
        spots = [spot for spot in _number_spots(paper, ground, edges, unit) if spot is not None]
        draw_grass(paper, surface, [(x - 4.5, x + 4.5) for x, _y in stations] + [
            (spot["x"] - 2.0, spot["x"] + spot["wide"] + 2.0) for spot in spots if spot["y"] < 0])
        mark_stations(paper, stations, labels, places, style.accent_color)
        for spot in spots:
            paper.strokes([spot["tie"]] if spot["tie"] else [], spot["ink"], 0.5, 5.0, clip=False)
            paper.write(spot["x"], spot["y"], spot["text"], _NUMBER_SIZE, colour=spot["ink"], ha=spot["ha"],
                        rotation=spot["up"])
        if path is not None:
            return save_figure(fig, path, style)
        return fig
