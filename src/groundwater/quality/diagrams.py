"""Hydrochemical facies diagrams: Piper and Stiff.

Both work from the meq/L values produced by the ionic balance module,
so they need the major ions to be present in the sample. Multiple
samples can be plotted on one Piper diagram for comparison.
"""

from __future__ import annotations

import math
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patheffects import withStroke

from ..config import HouseStyle
from ..models import WaterQualitySample
from ..plotting import figure_context, fit_title, key_below, save_figure
from .ionic import ionic_balance

_SQ3 = np.sqrt(3.0)


def _ternary_xy(a: float, b: float, c: float, origin=(0.0, 0.0), size=1.0):
    """Barycentric (a bottom-left, b bottom-right, c top) to xy."""
    total = a + b + c
    if total <= 0:
        return None
    a, b, c = a / total, b / total, c / total
    x = origin[0] + (b + 0.5 * c) * size
    y = origin[1] + (_SQ3 / 2.0) * c * size
    return x, y


#: The ions as a laboratory writes them: on the axes, and in the margins of
#: the Stiff diagram. Carbonate is counted with bicarbonate throughout.
ION_TEXT = {
    "Ca": "Ca²⁺", "Mg": "Mg²⁺", "Na+K": "Na⁺ + K⁺",
    "Cl": "Cl⁻", "HCO3": "HCO₃⁻ + CO₃²⁻", "SO4": "SO₄²⁻",
}


def water_type_text(facies: str) -> str:
    """A water type as it is printed: ``Ca-HCO3`` with its subscript."""
    return facies.replace("HCO3", "HCO₃").replace("SO4", "SO₄")


#: The gap between the two triangles, in lengths of a side. It sets where the
#: diamond sits, and holds the names of the two sides that face it.
_PIPER_GAP = 0.34


def _piper_sides() -> list[tuple]:
    """Every graduated side of the Piper diagram, for a triangle side of 1.

    Each is where it reads 0 and 100 percent, the direction its grid lines
    leave the frame in (which is where a number has to stand for the eye to
    take it down the right line), and its name with the arrow it grows along.
    ``piperSides`` in the browser's charts is the same table.
    """
    half, up = 0.5, _SQ3 / 2.0
    o = 1.0 + _PIPER_GAP
    ca, nak, mg = (0.0, 0.0), (1.0, 0.0), (half, up)
    hco3, cl, so4 = (o, 0.0), (o + 1.0, 0.0), (o + half, up)
    left, top, right = (_piper_diamond(0, 1), _piper_diamond(1, 1), _piper_diamond(1, 0))
    return [
        (nak, ca, (half, -up), "← " + ION_TEXT["Ca"]),
        (ca, mg, (-1.0, 0.0), ION_TEXT["Mg"] + " →"),
        (mg, nak, (half, up), ION_TEXT["Na+K"] + " →"),
        (hco3, cl, (-half, -up), ION_TEXT["Cl"] + " →"),
        (so4, hco3, (-half, up), "← " + ION_TEXT["HCO3"]),
        (cl, so4, (1.0, 0.0), "← " + ION_TEXT["SO4"]),
        (left, top, (-half, up), f"{ION_TEXT['SO4']} + {ION_TEXT['Cl']} →"),
        (right, top, (half, up), f"← {ION_TEXT['Ca']} + {ION_TEXT['Mg']}"),
    ]


def _piper_diamond(so4_cl: float, ca_mg: float) -> tuple[float, float]:
    """Where a water with these shares of the anions and the cations plots.

    The four corners are the four water types: bottom sodium bicarbonate,
    left calcium bicarbonate, right sodium chloride, top calcium chloride
    and sulphate.
    """
    return (1.0 + _PIPER_GAP / 2.0 + 0.5 * (so4_cl - ca_mg),
            _SQ3 / 2.0 * (_PIPER_GAP + so4_cl + ca_mg))


#: The quarters of the diamond and the water type each holds, lightly named.
_PIPER_FIELDS = (
    (0.25, 0.75, "Ca-Mg-HCO₃"), (0.75, 0.25, "Na-Cl"),
    (0.75, 0.75, "Ca-Mg-Cl-SO₄"), (0.25, 0.25, "Na-HCO₃"),
)


#: How the letters of the Piper diagram stand on its lines: these stop short of
#: them, and the three frames, drawn over both, are whole.
_OVER_LINES = {"zorder": 1.8, "path_effects": [withStroke(linewidth=2.4, foreground="white")]}


def _piper_frame(ax, points: list) -> None:
    """The two triangles and the diamond, ruled and numbered every 20 percent.

    A number stands a little farther off where the mark of one of the
    ``points`` on the side would touch it: the water of the sea is at the 20
    of the calcium and magnesium.
    """
    o = 1.0 + _PIPER_GAP
    up = _SQ3 / 2.0
    for x0 in (0.0, o):
        ax.plot([x0, x0 + 1.0, x0 + 0.5, x0], [0, 0, up, 0], color="#333333", lw=1.1, zorder=2)
        for f in (0.2, 0.4, 0.6, 0.8):
            for a, b in (((f, 0), (0.5 + 0.5 * f, up * (1 - f))),
                         ((1 - f, 0), (0.5 - 0.5 * f, up * (1 - f))),
                         ((0.5 * f, up * f), (1 - 0.5 * f, up * f))):
                ax.plot([x0 + a[0], x0 + b[0]], [a[1], b[1]], color="#D2D2D2", lw=0.6, zorder=1)
    corners = [_piper_diamond(*c) for c in ((0, 0), (1, 0), (1, 1), (0, 1), (0, 0))]
    ax.plot(*zip(*corners, strict=True), color="#333333", lw=1.1, zorder=2)
    for f in (0.2, 0.4, 0.5, 0.6, 0.8):
        rule = dict(color="#9A9A9A", lw=0.8, ls=(0, (4, 3))) if f == 0.5 else \
            dict(color="#D2D2D2", lw=0.6)
        for ends in ((_piper_diamond(f, 0), _piper_diamond(f, 1)),
                     (_piper_diamond(0, f), _piper_diamond(1, f))):
            ax.plot(*zip(*ends, strict=True), zorder=1, **rule)
    for zero, full, out, name in _piper_sides():
        dx, dy = full[0] - zero[0], full[1] - zero[1]
        for f in (0.2, 0.4, 0.6, 0.8):
            near, far = ((zero[0] + f * dx + off * out[0], zero[1] + f * dy + off * out[1]) for off in (0.045, 0.075))
            touched = out[1] != 0 and any(_passes_box(p, p, *near, 0.065, 0.05) for p in points)
            ax.text(*(far if touched else near), f"{f * 100:.0f}", fontsize=7.5, color="#555555", va="center",
                    ha="center" if abs(out[0]) < 1 else ("right" if out[0] < 0 else "left"), **_OVER_LINES)
        # the name runs along the side, outside its numbers
        nx, ny = dy, -dx
        if nx * out[0] + ny * out[1] < 0:
            nx, ny = -nx, -ny
        angle = np.degrees(np.arctan2(dy, dx))
        ax.text(zero[0] + 0.5 * dx + 0.15 * nx, zero[1] + 0.5 * dy + 0.15 * ny, name,
                rotation=(angle + 90) % 180 - 90, rotation_mode="anchor",
                ha="center", va="center", fontsize=9, color="#222222", **_OVER_LINES)
    ax.text(0.5, -0.25, "Cations (% of meq/L)", ha="center", va="center", fontsize=8.5,
            fontweight="bold", color="#333333")
    ax.text(o + 0.5, -0.25, "Anions (% of meq/L)", ha="center", va="center", fontsize=8.5,
            fontweight="bold", color="#333333")


def _passes_box(a, b, x: float, y: float, half_width: float, half_height: float) -> bool:
    """Whether the line from ``a`` to ``b`` passes through the box about (x, y)."""
    enter, leave = 0.0, 1.0
    for start, end, middle, half in ((a[0], b[0], x, half_width), (a[1], b[1], y, half_height)):
        along, near, far = end - start, middle - half - start, middle + half - start
        if abs(along) < 1e-9:
            if not near < 0.0 < far:
                return False
            continue
        enter, leave = max(enter, min(near / along, far / along)), min(leave, max(near / along, far / along))
    return enter < leave


def _field_name(name: str, x: float, y: float, points: list, lines: list) -> tuple[float, float, str]:
    """Where the name of a field is written about (``x``, ``y``), the middle of
    its quarter, and whether on one line or two.

    The nearest place to the middle that is clear of every sample, then in the
    inner half of its quarter, so that nobody reads it as the name of the next
    one, then clear of the ``lines`` drawn over the diamond, or of as many as
    can be, a line that touches the margin of the name counting for half. It is
    never on a side of the diamond, where the numbers stand. ``fieldName`` in
    the browser's charts.
    """
    middle = _piper_diamond(0.5, 0.5)
    places = []
    for broken, words in enumerate((name, name.replace("Mg-", "Mg-\n"))):
        rows = words.split("\n")
        half_width, half_height = 0.017 * max(map(len, rows)) + 0.01, 0.035 * len(rows)
        for across, rise in ((a / 50.0, r / 50.0) for a in range(-10, 11) for r in range(-16, 17)):
            at = (x + across, y + rise)
            # the diamond is 1 wide and the root of 3 high, a quarter half that
            out = abs(across) / 0.25 + abs(rise) / (_SQ3 / 4.0)
            if out > 1.0 or (abs(at[0] - middle[0]) + half_width) / 0.5 + (
                    abs(at[1] - middle[1]) + half_height) / (_SQ3 / 2.0) > 1.0:
                continue
            covered = sum(_passes_box(p, p, *at, half_width + 0.04, half_height + 0.04) for p in points)
            struck = sum(_passes_box(a, b, *at, half_width - margin, half_height - margin)
                         for a, b in lines for margin in (0.0, 0.01)) / 2.0
            cost = 10 * covered + 5 * (out > 0.5) + struck + math.hypot(across, rise) + broken / 50.0
            places.append((round(cost, 9), *at, words))
    return min(places, key=lambda place: place[0])[1:]


def plot_piper(
    samples: list[WaterQualitySample],
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Piper diagram",
):
    """Piper trilinear diagram for one or more samples.

    The diamond point is the classical construction: the intersection
    of the +60 degree line through the cation point and the -60 degree
    line through the anion point. Both triangles and the diamond are ruled
    and numbered every 20 percent, each side named with the ions read along
    it, and the key names each sample with its water type. Samples without a
    complete major ion analysis are skipped.
    """
    style = style or HouseStyle()
    an_origin = (1.0 + _PIPER_GAP, 0.0)
    with figure_context(style):
        # as wide as the drawing comes out, so that the key keeps to that width
        fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.83, 5.1), layout="constrained")
        ax.set_aspect("equal")
        ax.axis("off")

        markers = ["o", "s", "^", "D", "v", "P", "X"]
        points, inside, ways = [], [], []
        for i, sample in enumerate(samples):
            ionic = ionic_balance(sample)
            if ionic is None:
                continue
            cat = ionic.cations_meq
            an = ionic.anions_meq
            ca, mg = cat.get("calcium", 0), cat.get("magnesium", 0)
            nak = cat.get("sodium", 0) + cat.get("potassium", 0)
            cl = an.get("chloride", 0)
            so4 = an.get("sulfate", 0)
            hco3 = an.get("bicarbonate", 0) + an.get("carbonate", 0)

            p_cat = _ternary_xy(ca, nak, mg)
            p_an = _ternary_xy(hco3, cl, so4, an_origin)
            if p_cat is None or p_an is None:
                continue
            # intersection of +60 deg line through the cation point and
            # -60 deg line through the anion point
            xc, yc = p_cat
            xa, ya = p_an
            xd = 0.5 * (xc + xa) + (ya - yc) / (2.0 * _SQ3)
            yd = yc + _SQ3 * (xd - xc)
            inside.append((xd, yd))
            points += [p_cat, p_an, (xd, yd)]
            label = sample.sample_id or sample.site.community or f"sample {i + 1}"
            facies = facies_of(sample)
            if facies is not None:
                label += f": {water_type_text(facies['facies'])} type"
            color = style.accent_color if i % 2 == 0 else style.secondary_color
            ways += [((xc, yc), (xd, yd), color), ((xd, yd), (xa, ya), color)]
            ax.plot([xc, xa, xd], [yc, ya, yd], markers[i % len(markers)], ls="none", ms=7,
                    mfc=color, mec="white", mew=0.8, label=label, zorder=4)
        _piper_frame(ax, points)
        # how the point in the diamond comes from the two under it, while there
        # are few enough of them to follow
        if len(inside) > 3:
            ways = []
        for start, end, color in ways:
            ax.plot(*zip(start, end, strict=True), color=color, lw=0.8, ls=(0, (2, 3)), alpha=0.8, zorder=1.5)
        lines = [way[:2] for way in ways] + [(_piper_diamond(0.5, 0), _piper_diamond(0.5, 1)),
                                             (_piper_diamond(0, 0.5), _piper_diamond(1, 0.5))]
        for so4_cl, ca_mg, name in _PIPER_FIELDS:
            x, y, words = _field_name(name, *_piper_diamond(so4_cl, ca_mg), inside, lines)
            ax.text(x, y, words, ha="center", va="center", fontsize=8, color="#8C8C8C", linespacing=1.1,
                    **_OVER_LINES)
        ax.set_title(title)
        key_below(fig, *ax.get_legend_handles_labels(), most=2)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def plot_stiff(
    sample: WaterQualitySample,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str | None = None,
):
    """Stiff diagram: Na+K / Ca / Mg on the left, Cl / HCO3 / SO4 right.

    The ions and their milliequivalents stand in the margins, where neither
    can fall on the outline they describe.
    """
    style = style or HouseStyle()
    ionic = ionic_balance(sample)
    if ionic is None:
        raise ValueError("Stiff diagram needs the major ions (Ca, Mg, Na, Cl, HCO3)")
    cat = ionic.cations_meq
    an = ionic.anions_meq
    rows = [
        (cat.get("sodium", 0) + cat.get("potassium", 0), an.get("chloride", 0), "Na+K", "Cl"),
        (cat.get("calcium", 0), an.get("bicarbonate", 0) + an.get("carbonate", 0), "Ca", "HCO3"),
        (cat.get("magnesium", 0), an.get("sulfate", 0), "Mg", "SO4"),
    ]
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in * 0.8, 2.7), layout="constrained")
        ys = [2, 1, 0]
        xs_left = [-r[0] for r in rows]
        xs_right = [r[1] for r in rows]
        poly_x = xs_left + xs_right[::-1]
        poly_y = ys + ys[::-1]
        ax.fill(poly_x, poly_y, color=style.accent_color, alpha=0.25, lw=0, zorder=2)
        ax.plot(poly_x + [poly_x[0]], poly_y + [poly_y[0]], color=style.accent_color, lw=1.6,
                zorder=3)
        ax.axvline(0, color="#555555", lw=1.0, zorder=3)
        span = max(max(map(abs, xs_left)), max(xs_right), 0.5) * 1.12
        ax.set_xlim(-span, span)
        ax.set_ylim(-0.45, 2.45)
        for y, (c_meq, a_meq, c_label, a_label) in zip(ys, rows, strict=True):
            ax.plot([-c_meq, a_meq], [y, y], "o", ms=4.5, color=style.accent_color, mec="white",
                    mew=0.6, zorder=4)
            for x, side, label, meq in ((-0.02, "right", c_label, c_meq), (1.02, "left", a_label, a_meq)):
                ax.text(x, y, f"{ION_TEXT[label]}\n{meq:.2f}", transform=ax.get_yaxis_transform(),
                        ha=side, va="center", fontsize=9, color="#222222", linespacing=1.35)
        ax.set_yticks(ys, ["", "", ""])
        ax.tick_params(axis="y", length=0)
        # both sides count up from the middle: there is no negative meq/L
        ax.xaxis.set_major_formatter(lambda value, _position: f"{abs(value):g}")
        ax.set_xlabel("← Cations (meq/L)      Anions (meq/L) →")
        fit_title(ax.set_title(title or f"Stiff diagram - {sample.sample_id or sample.site.community}"))
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def facies_of(sample: WaterQualitySample) -> dict | None:
    """The hydrochemical facies of a sample, from its major ions.

    Returns ``None`` without a complete major-ion analysis. Otherwise the
    dominant cation and anion (above half of the meq/L total, else
    "mixed"), the milliequivalent percentages, and a sentence for the
    report: the Piper diagram used to be the whole of a section headed
    "Hydrochemical Facies", with nothing said about what it showed.
    """
    ionic = ionic_balance(sample)
    if ionic is None:
        return None
    cat = ionic.cations_meq
    an = ionic.anions_meq
    ca, mg = cat.get("calcium", 0.0), cat.get("magnesium", 0.0)
    nak = cat.get("sodium", 0.0) + cat.get("potassium", 0.0)
    hco3 = an.get("bicarbonate", 0.0) + an.get("carbonate", 0.0)
    cl, so4 = an.get("chloride", 0.0), an.get("sulfate", 0.0)
    cat_total, an_total = ca + mg + nak, hco3 + cl + so4
    if cat_total <= 0 or an_total <= 0:
        return None
    cations = {"Ca": ca / cat_total, "Mg": mg / cat_total, "Na+K": nak / cat_total}
    anions = {"HCO3": hco3 / an_total, "Cl": cl / an_total, "SO4": so4 / an_total}
    lead_cat = max(cations, key=cations.get)
    lead_an = max(anions, key=anions.get)
    cat_name = lead_cat if cations[lead_cat] >= 0.5 else "mixed-cation"
    an_name = lead_an if anions[lead_an] >= 0.5 else "mixed-anion"
    facies = f"{cat_name}-{an_name}"
    pct = lambda d: ", ".join(f"{k} {v * 100:.0f}%" for k, v in d.items())  # noqa: E731
    if an_name == "HCO3" and cat_name in ("Ca", "Mg"):
        meaning = (
            "a fresh, recently recharged water of the kind weathering of "
            "silicate rock gives; typical of shallow basement groundwater"
        )
    elif an_name == "HCO3" and cat_name == "Na+K":
        meaning = (
            "a bicarbonate water in which sodium and potassium have replaced "
            "calcium, which points to longer contact with the rock or to ion "
            "exchange in a clayey weathered zone"
        )
    elif an_name == "HCO3":
        # No cation holds half the total, so sodium and potassium hold less
        # than half and calcium and magnesium together hold more. Dr Timbo's
        # water (Ca 40%, Mg 26%, Na+K 34%) was said to be one in which sodium
        # had replaced calcium.
        meaning = (
            "a bicarbonate water with no single dominant cation, in which "
            "calcium and magnesium together still outweigh sodium and "
            "potassium; a fresh water of the kind weathering of silicate rock "
            "gives, with the sodium share pointing to feldspar weathering or "
            "some ion exchange along the flow path"
        )
    elif an_name == "Cl" and cat_name == "Na+K":
        meaning = (
            "a sodium chloride water, which in this setting points to "
            "salinity from the coast, an estuary or evaporation rather than "
            "to rock weathering"
        )
    elif an_name == "Cl" and cat_name in ("Ca", "Mg"):
        # It has a dominant ion pair, and was called a water without one.
        meaning = (
            f"a {'calcium' if cat_name == 'Ca' else 'magnesium'} chloride "
            "water, which is unusual in fresh basement groundwater; it can "
            "point to saline water exchanging with the aquifer or to "
            "pollution, and is worth checking against the sample's provenance"
        )
    elif an_name == "Cl":
        meaning = (
            "a chloride water with no single dominant cation, which points to "
            "salinity or pollution mixed into the groundwater rather than to "
            "rock weathering alone"
        )
    elif an_name == "SO4":
        meaning = (
            "a sulfate water, which is unusual in basement ground and worth "
            "checking against the sample's provenance"
        )
    elif cat_name == "mixed-cation":
        meaning = "a mixed water with no single dominant ion pair"
    else:
        meaning = (
            "a water with no single dominant anion, of mixed origin or in "
            "transition between types"
        )
    sentence = (
        f"The water is a {facies} type ({pct(cations)}; {pct(anions)}, in "
        f"milliequivalent percent): {meaning}."
    )
    return {
        "facies": facies, "cations": cations, "anions": anions,
        "sentence": sentence,
    }
