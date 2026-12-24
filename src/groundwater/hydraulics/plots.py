"""Pumping test diagnostic plots.

All plots work from the parsed test (true drawdown recomputed from
static water level) and accept the analysis results for fitted line
overlays. Missing discharge does not block the water level and
drawdown curves.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import Patch

from ..config import HouseStyle
from ..models import PumpingTest, step_offsets_min
from ..plotting import WARNING_COLOUR, figure_context, fit_title, key_below, rule_log_axis, save_figure
from ..text import phrase
from ..utils import fmt_num
from .analysis import (
    LEVEL_FLAGS,
    CooperJacobResult,
    RecoveryResult,
    StepTestResult,
    TheisResult,
)
from .spread import Diagnostic

__all__ = [
    "plot_test_overview",
    "plot_cooper_jacob",
    "plot_theis",
    "plot_recovery",
    "plot_step_test",
    "plot_diagnostic",
]


#: One colour per step, so three steps are three lines and not one.
STEP_COLOURS = ("#1F5C8B", "#2A8C6B", "#7B4EA3", "#B0783C", "#4F6D7A")

#: The mark of a step's readings, one for each turn of the colours: the sixth
#: step looked like the first. A square is the recovery's.
_STEP_MARKS = ("o", "^", "D")


def _step_look(k: int) -> dict:
    """The colour and the mark of the ``k``-th step, counted from 0, as
    keywords for ``plot``. ``stepColour`` and ``stepMark`` in the browser."""
    turn, colour = divmod(k, len(STEP_COLOURS))
    return {"color": STEP_COLOURS[colour], "marker": _STEP_MARKS[turn % len(_STEP_MARKS)]}


def _figure_title(what: str, test: PumpingTest) -> str:
    """``"Step drawdown test - BH 3, Kuntolo"``: the borehole is on the figure."""
    where = ", ".join(x for x in (test.borehole_ref, test.site.community) if x)
    return f"{what} - {where}" if where else what


def _fitted_line_label(result: CooperJacobResult | RecoveryResult) -> str:
    """The words a fitted straight line is named with in the key."""
    return (f"Fitted line: {result.slope_m_per_log_cycle:.2f} m per log cycle, "
            f"T = {fmt_num(result.transmissivity_m2_per_day)} m²/day, r² = {result.r_squared:.3f}")


def _log_limits(values, pad: float = 0.05) -> tuple[float, float]:
    """The ends of a log axis over ``values``, with ``pad`` of its length spare each side."""
    low, high = float(np.min(values)), float(np.max(values))
    spare = (np.log(high / low) or np.log(10.0)) * pad
    return low * float(np.exp(-spare)), high * float(np.exp(spare))


def _depth_references(ax, test: PumpingTest, swl: float | None, as_drawdown: bool) -> list[float]:
    """The intake and the hole bottom, so a level past either is seen to be.

    Drawn as depths, or as drawdown below static when the axis is drawdown.
    They are named in the key under the axes: 3 m apart on a 70 m axis, the
    two labels had no room beside their own lines. Returns where they are.
    """
    offset = swl if (as_drawdown and swl is not None) else 0.0
    at = []
    if test.pump_setting_m:
        at.append(test.pump_setting_m - offset)
        ax.axhline(at[-1], color="#777777", lw=1.0, ls=":",
                   label=f"Test pump intake {test.pump_setting_m:.0f} m")
    if test.borehole_depth_m:
        at.append(test.borehole_depth_m - offset)
        ax.axhline(at[-1], color="#7A5C3A", lw=1.2, ls=(0, (6, 2, 1, 2)),
                   label=f"Borehole bottom {test.borehole_depth_m:.0f} m")
    return at


#: The two bands no water level can stand in: how each is hatched and named.
BELOW_BOTTOM = ("////", "Below the bottom of the hole")
ABOVE_STATIC = ("\\\\\\\\", "Above the static water level (negative drawdown)")


def _shaded(ax, top: float, base: float, hatch: str, label: str) -> tuple:
    """Hatch the depths from ``top`` to ``base``; the band's entry for the key."""
    ax.axhspan(top, base, facecolor=WARNING_COLOUR, alpha=0.06, lw=0, zorder=0)
    ax.axhspan(top, base, facecolor="none", edgecolor=WARNING_COLOUR, alpha=0.22, lw=0,
               hatch=hatch, zorder=0)
    return Patch(facecolor="#FBEFF1", edgecolor="#E3B4BC", hatch=hatch, lw=0.6), label


def _level_axis(ax, test: PumpingTest, levels, others, offset: float) -> list:
    """Set a depth axis, downwards, and shade where no water level can be.

    A pumped level cannot stand below the bottom of the hole, and one above
    the static level has a negative drawdown. Kuntolo's sheet has both, and
    the figures drew them as any other reading: they are still drawn as they
    were recorded, over a hatched band the key names. The bands are drawn
    only where a reading is in one. A sheet nobody could read a level from (a
    blank one, or clock times where the minutes belong) keeps its axis, with
    the lines it was drawn for and no reading, as ``testOverview`` draws it
    in the browser. Returns the bands' entries for the key.
    """
    swl, bottom = test.static_water_level_m, test.borehole_depth_m
    read = np.asarray(levels, dtype=float)
    read = read[np.isfinite(read)]
    values = [*(read if len(read) else (0.0, 1.0)), *(v for v in others if np.isfinite(v))]
    low, high = float(min(values)), float(max(values))
    pad = 0.06 * ((high - low) or 1.0)
    ax.set_ylim(high + pad, low - pad)
    bands = []
    if bottom and len(read) and read.max() > bottom - offset:
        bands.append(_shaded(ax, bottom - offset, high + pad, *BELOW_BOTTOM))
    if swl is not None and len(read) and read.min() < swl - offset - 0.01:
        bands.append(_shaded(ax, low - pad, swl - offset, *ABOVE_STATIC))
    return bands


def _level_notes(test: PumpingTest) -> list[str]:
    """What is said under a figure of the water level: that the sheet gave no
    reading to draw, and what its own checks say of levels that cannot be
    right, the first sentence of each, as the report and the page print it."""
    said = [flag.message for code in LEVEL_FLAGS for flag in test.flags if flag.code == code]
    return ([] if test.steps else [phrase("pumping.no_readings_drawn")]) + [
        re.split(r"(?<=\.)\s+(?=[A-Z])", message, maxsplit=1)[0] for message in said]


def _key(fig, ax, extra=(), notes=(), most: int = 3):
    """Every labelled thing on ``ax``, then ``extra``, in the key under it."""
    handles, labels = ax.get_legend_handles_labels()
    return key_below(fig, handles + [e[0] for e in extra], labels + [e[1] for e in extra],
                     notes=notes, most=most)


def plot_test_overview(
    test: PumpingTest,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
):
    """Water level against time for the whole test including recovery.

    Every step is labelled and has a look of its own, the pump intake is
    named as the test's, the hole bottom is drawn, and the key sits under
    the axes. Levels the sheet's own checks say cannot be right are drawn
    over a hatched band, with what the checks say above the key.
    """
    style = style or HouseStyle()
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 3.3), layout="constrained")
        t_end = 0.0
        offsets = step_offsets_min(test.steps)
        levels: list[float] = []
        for k, (step, offset) in enumerate(zip(test.steps, offsets, strict=True)):
            label = step.label or f"Step {step.step_number}"
            if len(test.steps) == 1:
                label = "Pumping phase"
            label += (f" ({step.discharge_m3_per_h:g} m³/h)" if step.discharge_m3_per_h
                      else " (Q pending)")
            look = _step_look(k) if len(test.steps) > 1 else {"color": style.accent_color, "marker": "o"}
            ax.plot(step.time_min + offset, step.water_level_m, "-", ms=3, lw=1.2, label=label, **look)
            t_end = max(t_end, float(np.nanmax(step.time_min)) + offset)
            levels += [float(v) for v in step.water_level_m]
        if test.recovery_time_min is not None:
            ax.plot(test.recovery_time_min + t_end, test.recovery_level_m, "-s",
                    ms=3, color=style.secondary_color, lw=1.2, label="Recovery")
            levels += [float(v) for v in test.recovery_level_m]
        others = []
        if test.static_water_level_m is not None:
            others.append(test.static_water_level_m)
            ax.axhline(test.static_water_level_m, color="#555555", lw=1.0, ls="--",
                       label=f"Static water level {test.static_water_level_m:.2f} m")
        others += _depth_references(ax, test, test.static_water_level_m, as_drawdown=False)
        bands = _level_axis(ax, test, levels, others, 0.0)
        # a recovery whose pumping could not be read counts from the stop
        alone = test.recovery_time_min is not None and not test.steps
        ax.set_xlabel(f"Time since pumping {'stopped' if alone else 'started'} (min)")
        ax.set_ylabel("Water level (m below datum)")
        title = ax.set_title(_figure_title("Pumping test overview", test))
        _key(fig, ax, bands, _level_notes(test))
        fit_title(title)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def plot_cooper_jacob(
    time_min: np.ndarray,
    drawdown_m: np.ndarray,
    result: CooperJacobResult | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Cooper-Jacob straight line analysis",
):
    """Semi-log drawdown against time with the fitted straight line.

    The line is drawn from where it meets zero drawdown, which is the t0 the
    storativity is read from, to the edge of the plot, and stops there. It is
    set down through the middle of the readings it was fitted to, where a
    least squares line passes, and not from t0: 20 m of drawdown that grows by
    5 cm a log cycle puts t0 at 10^-400 minutes, which no computer can hold,
    and the line of such a test was missing from under its own key.
    """
    style = style or HouseStyle()
    t = np.asarray(time_min, dtype=float)
    s = np.asarray(drawdown_m, dtype=float)
    keep = t > 0
    t, s = t[keep], s[keep]
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.9, 3.2), layout="constrained")
        fitted = np.zeros(len(t), dtype=bool)
        start = t.min()
        if result is not None:
            fitted = (t >= result.fit_window_min[0]) & (t <= result.fit_window_min[1])
            # an intercept decades before the first reading would squeeze the
            # readings into a corner of their own plot
            start = min(start, max(result.intercept_t0_min, start / 5.0))
        low, high = _log_limits([start, t.max()])
        ax.set_xscale("log")
        ax.set_xlim(low, high)
        base = max(float(np.nanmax(s)), 0.0) or 1.0
        ax.set_ylim(base * 1.08, min(float(np.nanmin(s)), 0.0) - 0.04 * base)
        if fitted.any():
            ax.plot(t[fitted], s[fitted], "o", ms=4.5, color=style.accent_color, mec="white",
                    mew=0.6, zorder=3, label="Drawdown, in the fitted window")
        if not fitted.all():
            ax.plot(t[~fitted], s[~fitted], "o", ms=4, mfc="white", mec=style.accent_color,
                    mew=1.2, zorder=3, label="Drawdown, not fitted" if fitted.any() else "Drawdown")
        if result is not None:
            ax.axvspan(*result.fit_window_min, color=style.accent_color, alpha=0.08, lw=0)
            t_line = np.geomspace(max(result.intercept_t0_min, low), high, 50)
            on = fitted & np.isfinite(s)
            s_line = s[on].mean() + result.slope_m_per_log_cycle * (np.log10(t_line) - np.log10(t[on]).mean())
            ax.plot(t_line, s_line, "-", color=style.secondary_color, lw=1.8, zorder=2,
                    label=_fitted_line_label(result))
        rule_log_axis(ax, "x")
        ax.set_xlabel("Time since pumping started (min, log scale)")
        ax.set_ylabel("Drawdown (m)")
        ax.set_title(title)
        _key(fig, ax, most=2)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def plot_theis(
    time_min: np.ndarray,
    drawdown_m: np.ndarray,
    result: TheisResult | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Theis curve fit",
):
    """Log-log drawdown against time with the fitted Theis curve."""
    from scipy.special import exp1

    style = style or HouseStyle()
    t = np.asarray(time_min, dtype=float)
    s = np.asarray(drawdown_m, dtype=float)
    keep = (t > 0) & (s > 0)
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.9, 3.2), layout="constrained")
        ax.loglog(t[keep], s[keep], "o", ms=4, mfc="white",
                  mec=style.accent_color, mew=1.2, label="Drawdown")
        ax.set_xlim(*_log_limits(t[keep]))
        ax.set_ylim(*_log_limits(s[keep], 0.08))
        if result is not None:
            t_line = np.geomspace(t[keep].min(), t[keep].max(), 80)
            t_day = t_line / 1440.0
            q_day = result.discharge_m3_per_h * 24.0
            u = result.radius_m**2 * result.storativity / (
                4.0 * result.transmissivity_m2_per_day * t_day
            )
            s_line = q_day / (4.0 * np.pi * result.transmissivity_m2_per_day) * exp1(u)
            label = (
                f"Theis fit: T = {fmt_num(result.transmissivity_m2_per_day)} m²/day, "
                f"S = {result.storativity:.1e}"
            )
            if not result.storativity_reliable:
                label += " (S indicative)"
            ax.plot(t_line, s_line, "-", color=style.secondary_color, lw=1.8, label=label)
        rule_log_axis(ax, "x")
        rule_log_axis(ax, "y")
        ax.set_xlabel("Time since pumping started (min, log scale)")
        ax.set_ylabel("Drawdown (m, log scale)")
        ax.set_title(title)
        _key(fig, ax)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def plot_recovery(
    recovery_time_min: np.ndarray,
    residual_drawdown_m: np.ndarray,
    pumping_duration_min: float,
    result: RecoveryResult | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Theis recovery analysis",
):
    """Residual drawdown, downwards, against t/t' on a semi-log axis.

    t/t' falls to 1 as the recovery completes, so the last readings are on
    the left and the line is drawn from t/t' = 1, never short of it.
    """
    style = style or HouseStyle()
    tp = np.asarray(recovery_time_min, dtype=float)
    sp = np.asarray(residual_drawdown_m, dtype=float)
    keep = tp > 0
    ratio = (pumping_duration_min + tp[keep]) / tp[keep]
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.9, 3.2), layout="constrained")
        low, high = _log_limits(np.append(ratio, 1.0))
        ax.set_xscale("log")
        ax.set_xlim(low, high)
        levels = [0.0, *(float(v) for v in sp[keep] if np.isfinite(v))]
        if result is not None:
            levels.append(result.intercept_m)
        pad = 0.07 * ((max(levels) - min(levels)) or 1.0)
        ax.set_ylim(max(levels) + pad, min(levels) - pad)
        ax.plot(ratio, sp[keep], "o", ms=4, mfc="white",
                mec=style.accent_color, mew=1.2, zorder=3, label="Residual drawdown")
        bands = []
        if min(levels) < -0.01:
            bands.append(_shaded(ax, min(levels) - pad, 0.0, *ABOVE_STATIC))
        if result is not None:
            r_line = np.geomspace(1.0, high, 50)
            # the line that was actually fitted, intercept included: forcing
            # it through the origin drew a line beside the data it claims to fit
            s_line = (
                result.slope_m_per_log_cycle * np.log10(r_line)
                + result.intercept_m
            )
            ax.plot(r_line, s_line, "-", color=style.secondary_color, lw=1.8, zorder=2,
                    label=_fitted_line_label(result))
            # where theory says the line meets t/t' = 1, and where this one does
            ax.axvline(1.0, color="#999999", lw=0.8, ls=":")
            ax.plot([1.0], [result.intercept_m], "D", color=style.secondary_color, mec="white",
                    mew=0.8, ms=6,
                    label=f"Line at t/t' = 1: {result.intercept_m:.1f} m (theory: 0)")
        rule_log_axis(ax, "x")
        ax.set_xlabel("t / t' (log scale)" + (
            f"; t = equivalent pumping time {pumping_duration_min:.0f} min"
            if result is not None and result.equivalent_time else ""))
        ax.set_ylabel("Residual drawdown (m)")
        ax.set_title(title)
        _key(fig, ax, bands, most=2)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def _name_steps(ax, names: list, fit: StepTestResult, note) -> None:
    """Move the names of the steps to where they can be read.

    ``names`` are the annotations of the steps' marks and ``note`` is what
    else is written on the axes. The fitted line ran through the name of a
    step that is off it, and the names of six steps on a level line ran into
    one another. A name goes to the first place that is inside the frame,
    clear of the line, of the note and of the names before it, and nearer to
    its own mark than to any other: at a corner of the mark, or slid along
    over or under it. Where some step has no such place the names are the
    numbers alone, and a step that has none even so goes unnamed: its number
    would read as that of another mark. Call it last, once the axes have
    their place. ``stepNames`` in the browser's charts.
    """
    ax.figure.draw_without_rendering()
    point, size = ax.figure.dpi / 72.0, names[0].get_fontsize()
    marks = [ax.transData.transform(name.xy) / point for name in names]
    frame, noted = (part.get_window_extent().extents / point for part in (ax, note))
    (xa, ya), (xb, yb) = ax.transData.transform(
        [(q, fit.aquifer_loss_B + fit.well_loss_C * q) for q in ax.get_xlim()]) / point
    # how far a name is slid to the left, in eighths, and over its mark or
    # under it. The line rises to the right, so to the left above is clear
    spots = [(8, 1), (0, -1), (0, 1), (8, -1), *((k, side) for k in (4, 3, 5, 2, 6, 1, 7) for side in (1, -1))]

    def apart(box, mark) -> float:
        return math.hypot(max(box[0] - mark[0], mark[0] - box[2], 0.0), max(box[1] - mark[1], mark[1] - box[3], 0.0))

    def clear(box, k: int, taken: list) -> bool:
        x0, y0, x1, y1 = box
        ends = [ya + (x - xa) * (yb - ya) / (xb - xa) for x in (x0, x1)]
        near = 1.1 * apart(box, marks[k])
        return (x0 >= frame[0] + 2 and y0 >= frame[1] + 1 and x1 <= frame[2] - 2 and y1 <= frame[3] - 1
                and (min(ends) > y1 + 1 or max(ends) < y0 - 1)
                and all(j == k or apart(box, mark) > near for j, mark in enumerate(marks))
                and not any(a < x1 + 5 and c > x0 - 5 and b < y1 + 1 and d > y0 - 1 for a, b, c, d in taken))

    def place(k: int, taken: list) -> tuple[float, float] | None:
        wide = names[k].get_window_extent().width / point
        for slid, side in spots:
            x, away = 6.0 - slid / 8 * (wide + 12.0), 5.0 if slid in (0, 8) else 7.0
            y = away if side > 0 else -away - 0.76 * size
            left, foot = marks[k] + (x, y)
            box = (left, foot - 0.21 * size, left + wide, foot + 0.76 * size)
            if clear(box, k, taken):
                taken.append(box)
                return x, y
        return None

    places = []
    for alone in (False, True):
        if alone:
            for name in names:
                name.set_text(name.get_text().split()[-1])
        taken = [noted]
        places = [place(k, taken) for k in range(len(names))]
        if None not in places:
            break
    for name, at in zip(names, places, strict=True):
        name.set_visible(at is not None)
        name.set_ha("left")
        name.xyann = at or (0.0, 0.0)


def plot_step_test(
    test: PumpingTest,
    result: StepTestResult | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
):
    """Step test figure: drawdown per step, plus the Hantush-Bierschenk
    sw/Q against Q fit when discharges are available.

    Each step's point on the fit has the colour and the mark of its drawdown
    curve. Drawdown the sheet's own checks say cannot be right is drawn over
    a hatched band, as :func:`plot_test_overview` draws it.
    """
    style = style or HouseStyle()
    swl = test.static_water_level_m
    offset_m = swl if swl is not None else 0.0
    with figure_context(style):
        if result is not None:
            fig, (ax, ax2) = plt.subplots(1, 2, figsize=(style.figure_width_in, 3.3),
                                          width_ratios=[1.25, 1], layout="constrained")
        else:
            fig, ax = plt.subplots(figsize=(style.figure_width_in, 3.4), layout="constrained")
            ax2 = None
        offsets = step_offsets_min(test.steps)
        levels: list[float] = []
        for k, (step, offset) in enumerate(zip(test.steps, offsets, strict=True)):
            s = step.water_level_m - offset_m
            q_note = (
                f", Q = {step.discharge_m3_per_h:.1f} m³/h"
                if step.discharge_m3_per_h is not None
                else ", Q pending"
            )
            ax.plot(step.time_min + offset, s, "-", ms=3, lw=1.2,
                    label=f"{step.label}{q_note}", **_step_look(k))
            levels += [float(v) for v in s]
        # the intake and the hole bottom, as drawdown: a step that runs past
        # either is a datum error, and the figure used to give no way to see it
        others = _depth_references(ax, test, swl, as_drawdown=swl is not None)
        if swl is not None:
            others.append(0.0)
        bands = _level_axis(ax, test, levels, others, offset_m)
        ax.set_xlabel("Time since test start (min)")
        ax.set_ylabel("Drawdown below static (m)" if swl is not None else "Water level (m)")
        if ax2 is None:
            title = ax.set_title(_figure_title("Step drawdown test", test))
        else:
            title = fig.suptitle(_figure_title("Step drawdown test", test), fontsize=11, fontweight="bold")
            ax.set_title("Drawdown of each step", fontsize=9)

        if ax2 is not None and result is not None:
            q = np.array([s["discharge_m3_per_h"] for s in result.steps]) * 24.0
            sq = np.array([s["sw_over_q_day_per_m2"] for s in result.steps])
            q_line = np.linspace(0, q.max() * 1.15, 40)
            ax2.plot(q_line, result.aquifer_loss_B + result.well_loss_C * q_line, "-",
                     color=style.secondary_color, lw=1.8, zorder=2)
            names = []
            for row, x, y in zip(result.steps, q, sq, strict=True):
                ax2.plot([x], [y], ls="none", ms=6, mec="white", mew=0.8, zorder=3,
                         **_step_look(int(row["step"]) - 1))
                names.append(ax2.annotate(f"step {row['step']}", (x, y), xytext=(-6, 5),
                                          textcoords="offset points", ha="right", fontsize=8, color="#444444"))
            top = max(float(sq.max()), result.aquifer_loss_B + result.well_loss_C * float(q_line[-1]))
            ax2.set_xlim(0, float(q_line[-1]))
            ax2.set_ylim(0, top * 1.12)
            ax2.set_xlabel("Discharge Q (m³/day)")
            ax2.set_ylabel("Specific drawdown s/Q (day/m²)")
            ax2.set_title("Hantush-Bierschenk" + (" (two points)" if result.two_point else ""),
                          fontsize=9)
            # under a line that rises to the right the lower corner is empty
            losses = ax2.text(0.97, 0.04, f"B = {result.aquifer_loss_B:.2e} day/m²\n"
                              f"C = {result.well_loss_C:.2e} day²/m⁵", transform=ax2.transAxes,
                              ha="right", va="bottom", fontsize=8, color="#333333")
        _key(fig, ax, bands, _level_notes(test))
        fit_title(title)
        if ax2 is not None and result is not None:
            _name_steps(ax2, names, result, losses)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


#: Short names for the regimes on the diagnostic plot; the report's text
#: gives them in full (pumping.regimes in the text catalogue).
REGIME_LABELS = {
    "wellbore_storage": "casing storage",
    "storage_ending": "end of storage",
    "radial_flow": "radial flow",
    "linear_flow": "linear flow",
    "recharge_boundary": "recharge boundary",
    "no_flow_boundary": "no-flow boundary",
    "closed_boundary": "closed boundary",
}


def _regime_rows(regimes, low: float, high: float, width_pt: float, size: float) -> list[int]:
    """Which row each regime's name is written on, so that no two meet."""
    per_decade = width_pt / np.log10(high / low)
    ends: list[float] = []
    rows = []
    for regime in regimes:
        middle = np.log10((regime.start_min * regime.end_min) ** 0.5 / low) * per_decade
        half = 0.3 * size * len(REGIME_LABELS.get(regime.key, regime.key)) + 3
        row = next((i for i, end in enumerate(ends) if middle - half > end), len(ends))
        if row == len(ends):
            ends.append(0.0)
        ends[row] = middle + half
        rows.append(row)
    return rows


def plot_diagnostic(
    diagnostic: Diagnostic,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Diagnostic plot (Bourdet derivative)",
):
    """Drawdown and its Bourdet derivative on log-log axes, regimes marked.

    The derivative is ds/d ln t, so a plateau at height d is radial flow with
    T = Q / (4 pi d); guides of slope 1 and 1/2 are drawn from the first
    derivative point so a unit or a half slope can be read by eye. The names
    of the regimes have a strip of their own above the readings.
    """
    style = style or HouseStyle()
    t = np.asarray(diagnostic.time_min, dtype=float)
    s = np.asarray(diagnostic.drawdown_m, dtype=float)
    dt = np.asarray(diagnostic.derivative_time_min, dtype=float)
    dd = np.asarray(diagnostic.derivative_m, dtype=float)
    positive = dd > 0
    size = 7.5
    with figure_context(style):
        width = style.figure_width_in * 0.9
        fig, ax = plt.subplots(figsize=(width, 3.4), layout="constrained")
        shown = np.concatenate([s[s > 0], dd[positive]])
        x_low, x_high = _log_limits(t[t > 0])
        y_low, y_high = _log_limits(shown, 0.06)
        rows = _regime_rows(diagnostic.regimes, x_low, x_high, width * 72 * 0.84, size)
        strip = 0.075 * (max(rows, default=-1) + 1)
        y_high = y_low * (y_high / y_low) ** (1.0 / (1.0 - strip))
        ax.set_xscale("log")
        ax.set_yscale("log")
        ax.set_xlim(x_low, x_high)
        ax.set_ylim(y_low, y_high)
        for k, (regime, row) in enumerate(zip(diagnostic.regimes, rows, strict=True)):
            ax.axvspan(regime.start_min, regime.end_min, color=style.accent_color,
                       alpha=0.06 + 0.05 * (k % 2), lw=0)
            ax.text((regime.start_min * regime.end_min) ** 0.5, 0.98 - 0.075 * row,
                    REGIME_LABELS.get(regime.key, regime.key),
                    transform=ax.get_xaxis_transform(), ha="center", va="top",
                    fontsize=size, color="#444444")
        ax.plot(t, s, "o", ms=4, mfc="white", mec=style.accent_color, mew=1.2, zorder=3,
                label="Drawdown s")
        if positive.any():
            ax.plot(dt[positive], dd[positive], "^", ms=4.5, color=style.secondary_color, zorder=3,
                    label=f"Derivative ds/d ln t (L = {diagnostic.l_log10:g} log cycle)")
            # slope guides through the first derivative point
            x0, y0 = dt[positive][0], dd[positive][0]
            guide = np.array([x0, max(min(x0 * 10.0, t.max()), x0 * 1.5)])
            for slope in (1.0, 0.5):
                ax.plot(guide, y0 * (guide / x0) ** slope, ":", color="#888888", lw=1.0,
                        label="Slopes 1 and 1/2" if slope == 1.0 else None)
        rule_log_axis(ax, "x")
        rule_log_axis(ax, "y")
        ax.set_xlabel("Time since pumping started (min, log scale)")
        ax.set_ylabel("Drawdown and derivative (m, log scale)")
        ax.set_title(title)
        _key(fig, ax)
        if path is not None:
            return save_figure(fig, path, style)
        return fig
