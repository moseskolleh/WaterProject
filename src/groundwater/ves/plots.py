"""VES figures: sounding curves with models, layer pseudo-sections and
multi-sounding geoelectric cross-sections."""

from __future__ import annotations

import textwrap
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib import colors as mcolors
from matplotlib import cm
from matplotlib.backends.backend_agg import RendererAgg
from matplotlib.font_manager import FontProperties
from matplotlib.patches import PathPatch
from matplotlib.path import Path as MplPath

from ..config import HouseStyle
from ..design.sheet import stack_blocks
from ..models import LayeredModel, VESSounding
from ..plotting import figure_context, key_below, log_ticks, rule_log_axis, save_figure
from ..utils import fmt_num
from .forward import forward_schlumberger, forward_wenner
from .splice import splice_segments

__all__ = [
    "model_depth_m",
    "plot_sounding_curve",
    "plot_model_pseudosection",
    "plot_geoelectric_section",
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


def _mark_investigation_depth(ax, investigation_depth_m: float | None,
                              depth_max: float, x: float | None = 0.98) -> bool:
    """A dashed line at the depth of investigation, where the figure runs past it.

    Its words end at ``x`` across the axes; None leaves them to the caller.
    Returns whether there is a line.
    """
    if investigation_depth_m is None or not investigation_depth_m < depth_max:
        return False
    ax.axhline(investigation_depth_m, color="#B00020", lw=1.0, ls="--", zorder=4)
    if x is not None:
        ax.text(x, investigation_depth_m, "depth of investigation",
                transform=ax.get_yaxis_transform(), ha="right", va="bottom",
                fontsize=7, color="#B00020", zorder=5)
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
    box = axm.get_window_extent()
    points = 72.0 / fig.dpi
    room = (box.width * points, box.height * points)
    low, high = (float(np.log10(v)) for v in axm.get_xlim())
    if high - low < 0.7:
        # layers of nearly one resistivity: an axis from 299 to 311 ohm-m drew
        # them far apart, and had no round number to be labelled at
        low, high = (low + high) / 2 - 0.35, (low + high) / 2 + 0.35
    # a rule of its own to measure with: the figure's may be gone by now, as
    # figure_context says
    rule = RendererAgg(1, 1, fig.dpi)

    def width(text: str, size: float) -> float:
        wide, _high, _under = rule.get_text_width_height_descent(text, FontProperties(size=size), False)
        return wide * points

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
    size, said = 7.5, "depth of investigation"
    notes = []
    if investigation_depth_m is not None and investigation_depth_m < depth_max:
        level = investigation_depth_m / depth_max * room[1]
        notes.append((width(said, 7.0), [level - 5.5, level + 5.5]))
    left, right, places = _panel_places(steps, [width(t, size) for t in texts], size * 1.2, room, notes)
    inner = (room[0] - left - right) / (high - low)
    axm.set_xlim(10 ** (low - left / inner), 10 ** (high + right / inner))
    # the decades alone, unless that leaves the axis with one number
    rule_log_axis(axm, "x", most=4 if len(log_ticks(*axm.get_xlim(), most=4)) > 1 else 7)

    def put(text: str, x: float, y: float, fontsize: float, colour: str) -> None:
        axm.annotate(text, xy=(x / room[0], 1.0 - y / room[1]), xycoords="axes fraction", va="center",
                     fontsize=fontsize, color=colour, zorder=6,
                     bbox=dict(boxstyle="round,pad=0.1", fc="white", ec="none", alpha=0.85))

    for k, (x, y, tie) in enumerate(places):
        if tie:
            axm.add_artist(PathPatch(
                MplPath([(a / room[0], 1.0 - b / room[1]) for a, b in tie]), facecolor="none",
                edgecolor="#777777", linewidth=0.5, transform=axm.transAxes, zorder=5))
        if k < len(texts):
            put(texts[k], x, y, size, "#333333")
        else:
            put(said, x, y, 7.0, "#B00020")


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
):
    """Log-log sounding curve with optional fitted model panel.

    Left: apparent resistivity against AB/2 with the field segments,
    the spliced curve and the model response. Right: the layered model
    as a resistivity-depth step plot. One key under the two panels names
    everything drawn on either, with the fit error.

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
    with figure_context(style):
        if model is not None:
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
        if model_range is not None:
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
        ax.set_title(f"{sounding.label} sounding curve")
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
            rule_log_axis(axm, "x", most=4)
        # one key for the two panels: the fitted model and the reference are
        # drawn alike on both
        key_below(fig, *ax.get_legend_handles_labels(), most=3)
        if axm is not None and model is not None:
            _write_layer_figures(fig, axm, model, depth_max, doi)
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
    scale with a logarithmic resistivity colour bar.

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
        for i, rho in enumerate(model.resistivities):
            top = tops[i]
            if top >= depth_max:
                # a layer below the frame has no band to label
                continue
            bottom = tops[i + 1] if i + 1 < len(tops) else depth_max
            ax.axhspan(top, bottom, color=cmap(norm(max(rho, norm.vmin))))
            z_text = (top + min(bottom, depth_max)) / 2
            ax.text(
                0.5, z_text, f"{fmt_num(rho, 4)} ohm-m",
                ha="center", va="center", fontsize=9,
                color="white", transform=ax.get_yaxis_transform(),
                path_effects=None,
                bbox=dict(boxstyle="round,pad=0.25", fc="#00000055", ec="none"),
            )
        for z in tops[1:]:
            ax.axhline(z, color="white", lw=1.0)
        _mark_investigation_depth(ax, investigation_depth_m, depth_max)
        ax.set_ylim(depth_max, 0)
        ax.set_xlim(0, 1)
        ax.set_xticks([])
        ax.set_ylabel("Depth (m)")
        ax.set_title(title or f"{model.sounding_id or 'VES'} layer section")
        sm = cm.ScalarMappable(norm=norm, cmap=cmap)
        cbar = fig.colorbar(sm, ax=ax, pad=0.04)
        cbar.set_label("Resistivity (ohm-m)")
        ax.grid(False)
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
):
    """Cross-section through several soundings along a profile.

    Each sounding is drawn as a column at its chainage; layer
    boundaries are connected between adjacent soundings where
    ``correlate`` (one flag per adjacent pair, all True by default) allows
    it - a caller that knows two stations are too far apart to share a
    horizon passes False for that gap and the columns stand alone.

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
        depth_max = max(
            (m.depths_top[-1] if m.n_layers > 1 else 10) * 1.35 + 5 for m in models
        )
    span = max(positions) - min(positions) or 100.0
    if half_width_m is not None:
        # never wider than the ground to the next peg, or the columns
        # overlap and the section reads as one continuous exposure
        ordered_x = sorted(positions)
        gaps = [b - a for a, b in zip(ordered_x, ordered_x[1:], strict=False)]
        limit = min(gaps) / 2.2 if gaps else span
        half_w = max(min(float(half_width_m), limit), span * 0.004)
    else:
        half_w = span / (len(models) * 2.6)
    cmap = plt.get_cmap("viridis")
    norm = _rho_norm(models)
    if correlate is None:
        correlate = [True] * max(len(models) - 1, 0)
    if len(correlate) != max(len(models) - 1, 0):
        raise ValueError(
            f"{len(models)} soundings have {max(len(models) - 1, 0)} gaps between "
            f"them; got {len(correlate)} correlation flags"
        )

    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 3.6))
        for x, model in zip(positions, models, strict=True):
            tops = model.depths_top
            for i, rho in enumerate(model.resistivities):
                top = tops[i]
                bottom = tops[i + 1] if i + 1 < len(tops) else depth_max
                ax.fill_between(
                    [x - half_w, x + half_w], top, bottom,
                    color=cmap(norm(max(rho, norm.vmin))), lw=0,
                )
            for z in tops[1:]:
                ax.plot([x - half_w, x + half_w], [z, z], color="white", lw=1.0)
        # connect boundaries between neighbouring soundings
        for a in range(len(models) - 1):
            if not correlate[a]:
                continue
            m1, m2 = models[a], models[a + 1]
            n_shared = min(m1.n_layers, m2.n_layers) - 1
            for k in range(1, n_shared + 1):
                z1 = m1.depths_top[k] if k < m1.n_layers else None
                z2 = m2.depths_top[k] if k < m2.n_layers else None
                if z1 is None or z2 is None:
                    continue
                ax.plot(
                    [positions[a] + half_w, positions[a + 1] - half_w],
                    [z1, z2],
                    color="#777777", lw=1.0, ls="--",
                )
        for x, label in zip(positions, labels, strict=True):
            ax.text(
                x, depth_max * 0.035, label, ha="center", va="top", fontsize=9,
                fontweight="bold", color=style.accent_color,
                bbox=dict(boxstyle="round,pad=0.25", fc="white", ec="none", alpha=0.85),
            )
        ax.set_ylim(depth_max, 0)
        ax.set_xlabel("Distance along profile (m)")
        ax.set_ylabel("Depth (m)")
        if note:
            ax.text(0.5, -0.30, textwrap.fill(note, 104),
                    transform=ax.transAxes, ha="center", va="top",
                    fontsize=7, color="#B00020")
        ax.set_title(title)
        sm = cm.ScalarMappable(norm=norm, cmap=cmap)
        cbar = fig.colorbar(sm, ax=ax, pad=0.03)
        cbar.set_label("Resistivity (ohm-m)")
        ax.grid(False)
        fig.tight_layout()
        if path is not None:
            return save_figure(fig, path, style)
        return fig
