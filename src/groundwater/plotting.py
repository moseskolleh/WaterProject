"""Shared matplotlib styling: one accent colour, clean grids, no clutter.

Every figure in the toolkit goes through :func:`figure_context` so
reports look uniform. The style follows the house rules: white
background, a single accent colour with one secondary colour for
overlays, no unnecessary ornamentation.
"""

from __future__ import annotations

import math
import textwrap
import threading
from collections.abc import Callable, Sequence
from contextlib import contextmanager
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
from matplotlib.ticker import FixedLocator, FuncFormatter, NullFormatter

from .config import HouseStyle

_DEFAULT = HouseStyle()

#: The smallest letters of a figure as wide as the text, in points. It is
#: saved 16.5 cm wide and a report places it at 15 cm, where these are 7.1
#: point on the paper.
SMALLEST = 7.8

#: Letters keep their own widths, at any size and on any machine. As matplotlib
#: comes, it fits them to the pixels of the picture: small ones were up to a
#: tenth wider where a label was measured than in the picture saved. No figure
#: has a formula, so a name is set as typed: one with two dollar signs in it
#: was read as mathematics, and stopped the figure where it made no sense.
LETTERS = {"font.family": "DejaVu Sans", "text.hinting": "none", "text.parse_math": False}

#: Held while a figure is drawn. matplotlib's settings, its registry of open
#: figures and its reader of mathematical text are one set for the whole
#: process, and the web app runs each visitor's page in a thread of its own:
#: two people opening a page with a chart at the same moment broke each
#: other's, with an error from inside matplotlib where the chart should be.
#: It can be taken again by the thread that has it, so a figure drawn inside
#: another's block does not wait for itself.
DRAWING = threading.RLock()


@contextmanager
def figure_context(style: HouseStyle | None = None):
    """rcParams context applying the house style.

    A figure still open when the block raises is closed on the way out.
    pyplot holds every figure it creates in a global registry until
    something closes it, so a plot function that failed part way through -
    a sounding with one usable reading, a column the field sheet never
    filled in - leaked one. :func:`save_figure` closes the figure on the
    normal path; this is the other one. The web app is a long-lived
    process, so a leaked figure stays held for as long as the server runs,
    and pyplot starts warning once twenty are open.

    One figure is drawn at a time: a second thread waits here for the first
    to finish (see ``DRAWING``).

    A figure can still be closed under the code that draws it. Streamlit
    closes every figure in the process when any visitor's page has run, and
    a closed figure has no Agg canvas: its ``canvas.draw()`` does nothing and
    it has no ``canvas.get_renderer()``. Lay a figure out with
    ``draw_without_rendering()`` and leave the renderer out of
    ``get_window_extent()``; both work either way, as saving does.
    """
    style = style or _DEFAULT
    rc = {
        "figure.facecolor": style.background,
        "axes.facecolor": style.background,
        "savefig.facecolor": style.background,
        "axes.edgecolor": "#666666",
        "axes.labelcolor": "#222222",
        "axes.titlesize": 11,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "axes.grid": True,
        "grid.color": "#D9D9D9",
        "grid.linewidth": 0.6,
        "grid.linestyle": "-",
        "xtick.labelsize": 9,
        "ytick.labelsize": 9,
        "xtick.color": "#444444",
        "ytick.color": "#444444",
        "legend.fontsize": 9,
        "legend.framealpha": 0.95,
        "legend.edgecolor": "#CCCCCC",
        **LETTERS,
        "font.size": 10,
        "lines.linewidth": 1.6,
        "figure.dpi": 110,
    }
    with DRAWING, plt.rc_context(rc):
        open_before = set(plt.get_fignums())
        try:
            yield
        except BaseException:
            for num in set(plt.get_fignums()) - open_before:
                plt.close(num)
            raise


#: Warnings written on a figure, and the bands they are about.
WARNING_COLOUR = "#B00020"


def plain_number(value: float, _position: int | None = None) -> str:
    """An axis number written out: 0.1, 1, 10 and 1,000.

    matplotlib writes a log axis in powers of ten and labels the odd tick
    between them "4x10^1", which nobody reading a drawdown in metres wants
    to work out.
    """
    if abs(value) >= 1 and abs(value - round(value)) < 1e-9 * abs(value):
        return f"{value:,.0f}"
    return f"{value:,g}"


def log_ticks(low: float, high: float, most: int = 12) -> list[float]:
    """The numbers a log axis is labelled at: 1, 2 and 5 in each decade, or
    the decades alone where that would be more than ``most``. ``logTicks``
    in the browser's core, so both engines label an axis alike."""
    first, last = math.floor(math.log10(low)), math.ceil(math.log10(high))
    ticks = [m * 10.0**e for e in range(first, last + 1) for m in (1, 2, 5)
             if low * 0.999 <= m * 10.0**e <= high * 1.001]
    if len(ticks) > most:
        ticks = [t for t in ticks if abs(math.log10(t) - round(math.log10(t))) < 1e-9]
    return ticks


def round_ticks(low: float, high: float) -> list[float]:
    """Round numbers from ``low`` to ``high``, one even step apart.

    The step is the smallest of 1, 2, 2.5 and 5 in any decade that crosses the
    range in five steps or fewer, or the next below it until three numbers
    fall inside. ``roundTicks`` in the browser's core, so both engines number
    an axis alike.
    """
    if not high > low:
        return [low]
    rough = (high - low) / 5 * (1 - 1e-9)
    power = math.floor(math.log10(rough))
    steps = [m * 10.0**e for e in (power - 1, power, power + 1) for m in (1.0, 2.0, 2.5, 5.0)]
    ticks: list[float] = []
    for step in reversed(steps[:sum(step < rough for step in steps) + 1]):
        ticks = [k * step for k in range(math.ceil(low / step - 1e-9), math.floor(high / step + 1e-9) + 1)]
        if len(ticks) >= 3:
            break
    return ticks


def scale_ticks(low: float, high: float, most: int = 12, least: int = 3) -> list[float]:
    """The numbers of a log axis or a log colour scale: :func:`log_ticks`, or
    :func:`round_ticks` where fewer than ``least`` of those fall inside.

    Readings within a factor of two or three of one another can lie between
    two of 1, 2 and 5, and an axis with one number or none has no scale to
    read. ``scaleTicks`` in the browser's core.
    """
    if len(log_ticks(low, high)) < least:
        return round_ticks(low, high)
    return log_ticks(low, high, most)


def rule_log_axis(ax, which: str, most: int = 12, least: int = 3) -> None:
    """Rule the ``"x"`` or ``"y"`` axis as log paper is ruled.

    Plain numbers at :func:`scale_ticks`, a line at each, and a lighter line
    at every other whole step of the decade. Call it once the limits are set.
    """
    axis = ax.xaxis if which == "x" else ax.yaxis
    low, high = sorted(ax.get_xlim() if which == "x" else ax.get_ylim())
    first, last = math.floor(math.log10(low)), math.ceil(math.log10(high))
    axis.set_major_locator(FixedLocator(scale_ticks(low, high, most, least)))
    axis.set_major_formatter(FuncFormatter(plain_number))
    axis.set_minor_locator(FixedLocator([
        m * 10.0**e for e in range(first, last + 1) for m in range(1, 10)
        if low <= m * 10.0**e <= high]))
    axis.set_minor_formatter(NullFormatter())
    ax.grid(True, which="major", axis=which, color="#CFCFCF", linewidth=0.6)
    ax.grid(True, which="minor", axis=which, color="#ECECEC", linewidth=0.45)


def _break_lines(words: str, room: float, width_of: Callable[[str], float]) -> str:
    """``words`` on lines no wider than ``room``, a word longer than a line
    broken with a hyphen. ``wrapText`` in the browser's charts."""
    lines: list[str] = []
    line = ""
    for word in words.split():
        longer = f"{line} {word}".strip()
        if width_of(longer) <= room:
            line = longer
            continue
        if line:
            lines.append(line)
        while width_of(word) > room and len(word) > 1:
            cut = len(word)
            while cut > 1 and width_of(word[:cut] + "-") > room:
                cut -= 1
            lines.append(word[:cut] + "-")
            word = word[cut:]
        line = word
    return "\n".join([*lines, line] if line else lines)


def _break_text(text, room: float) -> None:
    """Break a text on its figure into lines, if it is wider than ``room`` pixels."""
    def width_of(words: str) -> float:
        text.set_text(words)
        return text.get_window_extent().width

    words = text.get_text()
    text.set_text(words if width_of(words) <= room else _break_lines(words, room, width_of))


def fit_title(title) -> bool:
    """Put a title that is wider than its place on as many lines as it needs.

    ``title`` is what ``set_title`` or ``suptitle`` returned. A name out of
    the survey can be any length, and :func:`save_figure` widens the picture
    to hold a title that runs past it: placed at its usual width in a report,
    all its lettering was then too small to read. Over one of two panels a
    long title ran into that of the other. The figure is made taller by the
    lines added, so the plot keeps its size. Call it last, once the axes have
    what decides their place. Returns whether the title was broken.
    """
    fig = title.get_figure()
    beside = [] if title.axes is None else [ax for ax in fig.axes if ax is not title.axes and ax.get_title()]
    before, inch = title.get_window_extent(), fig.dpi
    # the numbers and the label of an axis push the middle of the axes, and the
    # title over it, off the middle of the figure, though never this far
    if not beside and before.width <= fig.bbox.width - 1.4 * inch:
        return False
    fig.draw_without_rendering()
    box, others = title.get_window_extent(), [ax.get_tightbbox() for ax in beside]
    middle = (box.x0 + box.x1) / 2
    left = max([0.0, *(other.x1 for other in others if other.x1 < middle)])
    right = min([fig.bbox.width, *(other.x0 for other in others if other.x0 > middle)])
    _break_text(title, 2 * min(middle - left, right - middle) - 0.1 * inch)
    more = title.get_window_extent().height - before.height
    if more > 0:
        fig.set_figheight(fig.get_figheight() + more / inch)
    return more > 0


def key_below(fig, handles: Sequence, labels: Sequence[str], notes: Sequence[str] = (),
              fontsize: float = 8.0, most: int = 4):
    """The key under the axes, where it cannot sit on the data.

    In as many columns as the figure's width takes, up to ``most``, with any
    ``notes`` (what the reader has to be warned of) above it in red. A name
    wider than the figure goes on to a second line. The figure is made taller
    by what the key needs, so the plot keeps its size. The figure has to use
    constrained layout, which is what finds the key its place under the axis
    labels.
    """
    if not handles and not notes:
        return None
    fig.get_layout_engine().set(h_pad=0.02)  # the key close under the axis label
    per_line = int(fig.get_figwidth() * 72 / (fontsize * 0.52))
    title = "\n".join(textwrap.fill(note, per_line) for note in notes)
    width = fig.get_figwidth() * fig.dpi
    legend = None
    for columns in range(max(min(most, len(handles)), 1), 0, -1):
        legend = fig.legend(
            handles, labels, loc="outside lower center", ncols=columns, fontsize=fontsize,
            frameon=False, columnspacing=1.8, handlelength=2.2, borderpad=0.1, borderaxespad=0.1,
            title_fontsize=fontsize, alignment="left")
        if columns == 1 or legend.get_window_extent().width <= width:
            break
        legend.remove()
    # what a name leaves for its mark, the gap after it and the border
    beside = (2.2 + plt.rcParams["legend.handletextpad"] + 0.3) * fontsize * fig.dpi / 72.0
    for text in legend.get_texts():
        _break_text(text, width - beside)
    if notes:
        # not before the columns are settled: a line of a note is as long as
        # the figure is wide, or a little longer, and would leave the key one
        legend.set_title(title)
        legend.get_title().set_color(WARNING_COLOUR)
    fig.set_figheight(fig.get_figheight() + legend.get_window_extent().height / fig.dpi)
    return legend


def save_figure(fig, path: str | Path, style: HouseStyle | None = None, svg: bool = False,
                trim: bool = True) -> Path:
    """Save with consistent DPI and tight layout; return the path.

    Without ``trim`` the picture is the figure as it was sized, for one that
    fills its own page and has its own frame.

    With ``svg`` the figure is also written as ``path.with_suffix(".svg")``,
    before it is closed, for a figure a reader will want to scale or edit:
    the lines and the text stay vectors, and a raster layer in it is
    embedded as an image resampled to ``figure_dpi``, as in the PNG. The
    SVG carries no date and no matplotlib version, as the PNG carries none,
    so the same figure writes the same metadata whenever it is drawn.
    """
    style = style or _DEFAULT
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # saving draws the whole figure, so it waits its turn as well
    with DRAWING, plt.rc_context(LETTERS):
        bounds = "tight" if trim else None
        fig.savefig(path, dpi=style.figure_dpi, bbox_inches=bounds, metadata={"Software": None})
        if svg:
            fig.savefig(path.with_suffix(".svg"), format="svg", dpi=style.figure_dpi, bbox_inches=bounds,
                        metadata={"Creator": None, "Date": None})
        plt.close(fig)
    return path


RESISTIVITY_CMAP = "viridis"
