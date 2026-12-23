"""Cost breakdown and programme figures in the house style."""

from __future__ import annotations

import math
from collections.abc import Sequence
from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter

from ..config import HouseStyle
from ..plotting import figure_context, key_below, plain_number, save_figure
from .model import CostEstimate


def plot_cost_breakdown(
    estimate: CostEstimate,
    path: str | Path,
    style: HouseStyle | None = None,
) -> Path:
    """Two-panel breakdown: cost by stage and by resource category.

    The same two roll-ups the RWSN costing model reports, drawn as
    horizontal bars so long stage names stay readable, one above the other
    on the same scale, each bar with its cost and its share of the total.
    """
    style = style or HouseStyle()
    panels = ((estimate.by_stage(), "By construction stage"),
              (estimate.by_category(), "By resource category"))
    largest = max((value for pairs, _title in panels for _label, value in pairs), default=1.0)
    heights = [max(len(pairs), 1) for pairs, _title in panels]
    with figure_context(style):
        fig, axes = plt.subplots(2, 1, figsize=(style.figure_width_in, 1.35 + 0.27 * sum(heights)),
                                 layout="constrained", sharex=True, height_ratios=heights)
        for ax, (pairs, title) in zip(axes, panels, strict=True):
            total = sum(value for _label, value in pairs)
            bars = ax.barh([label.capitalize() for label, _value in pairs], [value for _label, value in pairs],
                           color=style.accent_color, height=0.66)
            ax.bar_label(bars, labels=[f"{value:,.0f} ({100 * value / total:.0f}%)" for _label, value in pairs],
                         padding=3, fontsize=8, color=style.neutral_color)
            ax.invert_yaxis()  # the first stage of the works at the top
            ax.set_title(title, fontsize=9.5)
            ax.tick_params(labelsize=8.5)
            ax.grid(axis="y", visible=False)
            ax.set_axisbelow(True)
        axes[0].set_xlim(0, largest * 1.2)
        axes[1].xaxis.set_major_formatter(FuncFormatter(plain_number))
        axes[1].set_xlabel("USD")
        fig.suptitle(f"Direct works cost {estimate.direct_cost_usd:,.0f} USD", fontweight="bold", fontsize=11)
    return save_figure(fig, path, style)


def _programme_rows(programme) -> list[tuple[str, int, int]]:
    """The activities of a borehole package on one rig: each with the week it
    starts, from 1, and the weeks it takes. ``programmeRows`` in the
    browser's charts."""
    days_per_well = programme.well_estimate.inputs.crew_days or 6.0
    drilling_weeks = max(1, math.ceil(programme.n_attempted * days_per_well / 6.0))
    siting_weeks = max(1, math.ceil(programme.n_attempted / 10.0))
    drill_start = 1 + siting_weeks
    return [
        ("Mobilisation", 1, 1),
        ("Borehole siting", 2, siting_weeks),
        ("Drilling, lining and development", drill_start, drilling_weeks),
        ("Pumping tests and water quality", drill_start + 1, drilling_weeks),
        ("Platform casting", drill_start + 2, drilling_weeks),
        ("Pump installation", drill_start + drilling_weeks, 2),
        ("Demobilisation", drill_start + drilling_weeks + 1, 1),
    ]


def _week_ticks(total: int) -> list[int]:
    """The weeks a programme is numbered at: every one where they fit, else
    the first and then every second, fourth, fifth and so on."""
    step = next((n for n in (1, 2, 4, 5, 10, 13, 26) if total / n <= 16), 52)
    return [1] + [week for week in range(step, total + 1, step) if week > 1]


def plot_programme_gantt(
    programme,
    path: str | Path,
    style: HouseStyle | None = None,
) -> Path:
    """Indicative programme of works for a borehole package.

    Single rig schedule in the layout of the RWSN supervision guide's
    example programme: mobilisation, siting, a drilling front moving
    through the communities, then testing, platforms, pump
    installation and demobilisation.
    """
    style = style or HouseStyle()
    rows = _programme_rows(programme)
    total_weeks = max(start + dur - 1 for _, start, dur in rows)
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 2.9), layout="constrained")
        for i, (label, start, dur) in enumerate(rows):
            ax.barh(i, dur, left=start - 0.5, height=0.6,
                    color=style.secondary_color if "Drilling" in label else style.accent_color,
                    edgecolor="white")
        ax.set_yticks(range(len(rows)), [row[0] for row in rows], fontsize=8.5)
        ax.invert_yaxis()
        ax.set_xticks(_week_ticks(total_weeks))
        ax.set_xlim(0.5, total_weeks + 0.5)
        ax.set_xlabel("Week")
        ax.grid(axis="y", visible=False)
        ax.set_axisbelow(True)
        n, wells = programme.n_attempted, programme.n_successful
        fig.suptitle("Indicative programme of works", fontweight="bold", fontsize=11)
        ax.set_title(
            f"{n} {'attempt' if n == 1 else 'attempts'} for {wells} successful "
            f"{'borehole' if wells == 1 else 'boreholes'}, one rig, about {total_weeks} weeks",
            fontsize=9, fontweight="normal", color=style.neutral_color)
    return save_figure(fig, path, style)


def label_rows(spots: Sequence[float], widths: Sequence[float], left: float, right: float,
               gap: float) -> tuple[list[bool], list[int]]:
    """Where the labels over a set of upright lines go: for each, whether it
    reads leftwards from its line, and how many rows up it stands.

    Every label reads leftwards but the last, which reads rightwards, so two
    of them meet only where one has no room at an edge of the plot and turns
    inwards. Those are stacked, in the order that keeps each label clear of
    the others' lines. ``labelRows`` in the browser's charts.
    """
    order = sorted(range(len(spots)), key=lambda i: spots[i])
    if not order:
        return [], []
    first, last = order[0], order[-1]
    back = spots[first] - widths[first] >= left
    ahead = spots[last] + widths[last] <= right
    leftwards = [back] * len(spots)
    leftwards[last] = not ahead
    rows = [0] * len(spots)
    placed: list[tuple[float, float, int]] = []
    for i in reversed(order) if ahead and not back else order:
        low = spots[i] - widths[i] if leftwards[i] else spots[i]
        high = low + widths[i]
        rows[i] = max((row + 1 for a, b, row in placed if low < b + gap and a < high + gap), default=0)
        placed.append((low, high, rows[i]))
    return leftwards, rows


def plot_cost_distribution(
    curve: list[float],
    marks: list[tuple[str, float]],
    path: str | Path,
    style: HouseStyle | None = None,
    *,
    title: str = "",
) -> Path:
    """The share of the sampled costs at or under each cost, from the
    distribution's curve (the cost at every percent), with P50 and P80 and
    the deterministic figures in ``marks`` drawn on it as labelled lines.

    A cumulative curve rather than a histogram: P50 and P80 are read
    straight off it, and so is how much of the spread a budget covers. The
    marks are named above the plot and P50 and P80 on their reading lines,
    where no line runs through either.
    """
    style = style or HouseStyle()
    steps = len(curve) - 1
    shares = [100.0 * k / steps for k in range(steps + 1)]
    xs = list(curve) + [x for _label, x in marks]
    pad = 0.04 * (max(xs) - min(xs) or abs(max(xs)) or 1.0)
    low, high = min(xs) - pad, max(xs) + pad
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 3.1), layout="constrained")
        # the P10 to P90 of the sample shaded behind the curve: the band the
        # cost's decision number quotes (PLAN.md step 3.6)
        tenth = steps // 10
        band = ax.axvspan(curve[tenth], curve[steps - tenth], color=style.accent_color, alpha=0.12, lw=0)
        (sampled,) = ax.plot(curve, shares, color=style.accent_color, linewidth=1.8, zorder=3)
        ax.set_xlim(low, high)
        ax.set_ylim(0, 100)
        ax.xaxis.set_major_formatter(FuncFormatter(plain_number))
        ax.set_xlabel("USD (contract price with any VAT)")
        ax.set_ylabel("Sampled at or under (%)")
        key_below(fig, [sampled, band], ["Sampled costs", "P10 to P90 of the sample"])

        # the names are placed by where the axes and the lines come to stand
        fig.draw_without_rendering()

        def across(x: float) -> float:
            return ax.transData.transform((x, 0.0))[0]

        point = fig.dpi / 72.0
        names = [ax.annotate(f"{label} {x:,.0f}", (x, 1.0), xycoords=ax.get_xaxis_transform(), xytext=(0, 0),
                             textcoords="offset points", fontsize=8, color=style.secondary_color,
                             annotation_clip=False) for label, x in marks]
        leftwards, rows = label_rows([across(x) for _label, x in marks],
                                     [name.get_window_extent().width + 4 * point for name in names],
                                     ax.bbox.x0, ax.bbox.x1, 6 * point)
        for i, (name, (_label, x)) in enumerate(zip(names, marks, strict=True)):
            dash = "--" if i else "-"
            ax.axvline(x, color=style.secondary_color, linewidth=1.0, linestyle=dash)
            ax.annotate("", (x, 1.0), xycoords=ax.get_xaxis_transform(), xytext=(0, 12 * rows[i] + 9),
                        textcoords="offset points", annotation_clip=False,
                        arrowprops={"arrowstyle": "-", "color": style.secondary_color, "linewidth": 1.0,
                                    "linestyle": dash, "shrinkA": 0, "shrinkB": 0})
            name.set_horizontalalignment("right" if leftwards[i] else "left")
            name.set_position((-4 if leftwards[i] else 4, 12 * rows[i] + 2.5))
        if title:
            ax.set_title(title, pad=8 + 12 * (max(rows) + 1 if rows else 0))

        for q in (50, 80):
            x = curve[round(q * steps / 100)]
            ax.plot([low, x, x], [q, q, 0], color=style.neutral_color, linewidth=0.8, linestyle=":")
            ax.plot([x], [q], marker="o", markersize=4.5, color=style.accent_color, markeredgecolor="white",
                    markeredgewidth=0.8, linestyle="none", zorder=4)
            text = ax.annotate(f"P{q} {x:,.0f}", (low, q), xytext=(4, 2.5), textcoords="offset points",
                               fontsize=8, color=style.neutral_color)
            # in the first stretch of the reading line that no mark cuts short
            width = text.get_window_extent().width + 8 * point
            stops = sorted(v for v in [low, x] + [v for _label, v in marks] if low <= v <= x)
            free = [a for a, b in zip(stops, stops[1:], strict=False) if across(b) - across(a) >= width]
            text.xy = (free[0] if free else low, q)
            if not free:
                text.set_bbox({"facecolor": "white", "edgecolor": "none", "pad": 0.6})
    return save_figure(fig, path, style)
