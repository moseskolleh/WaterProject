"""Shared matplotlib styling: one accent colour, clean grids, no clutter.

Every figure in the toolkit goes through :func:`figure_context` so
reports look uniform. The style follows the house rules: white
background, a single accent colour with one secondary colour for
overlays, no unnecessary ornamentation.
"""

from __future__ import annotations

import threading
from contextlib import contextmanager
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt

from .config import HouseStyle

_DEFAULT = HouseStyle()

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
        "font.family": "DejaVu Sans",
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


def save_figure(fig, path: str | Path, style: HouseStyle | None = None, svg: bool = False) -> Path:
    """Save with consistent DPI and tight layout; return the path.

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
    with DRAWING:
        fig.savefig(path, dpi=style.figure_dpi, bbox_inches="tight", metadata={"Software": None})
        if svg:
            fig.savefig(path.with_suffix(".svg"), format="svg", dpi=style.figure_dpi, bbox_inches="tight",
                        metadata={"Creator": None, "Date": None})
        plt.close(fig)
    return path


RESISTIVITY_CMAP = "viridis"
