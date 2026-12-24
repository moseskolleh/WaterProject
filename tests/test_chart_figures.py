"""What the charts promise a reader, whatever is plotted on them.

The key stands under the axes and never on the data; a fitted line ends at
the edge of its plot; a log axis is numbered plainly; no two pieces of text
are written over one another, and no reference label is struck by a line;
and a level no water can stand at is marked as such, in the checks' words.
The browser's figures are held to the same in tests/webapp/figures.mjs.
"""

from __future__ import annotations

import copy
import dataclasses
import json
import math
import random
import re
import shutil
import subprocess
import warnings
from itertools import combinations
from pathlib import Path
from types import SimpleNamespace

import matplotlib.pyplot as plt
import numpy as np
import pytest
from matplotlib.figure import Figure
from matplotlib.path import Path as Path2D
from matplotlib.transforms import Bbox

from groundwater import calibration_plots, survival_plots
from groundwater.config import HouseStyle, PumpingConfig
from groundwater.costing import CostingInputs, estimate_borehole_cost, estimate_programme_cost
from groundwater.costing import plots as costing_plots
from groundwater.hydraulics import analyse_pumping_test
from groundwater.hydraulics import plots as hydraulics_plots
from groundwater.ingestion import read_pumping_workbook, read_quality_workbook, read_ves_workbook
from groundwater.mapping import subsurface
from groundwater.models import LayeredModel, SiteMetadata, VESSounding
from groundwater.plotting import log_ticks, plain_number, save_figure, scale_ticks
from groundwater.quality import diagrams
from groundwater.text import phrase
from groundwater.ves.interpret import interpret_model
from groundwater.ves.plots import plot_model_pseudosection, plot_sounding_curve

REPO = Path(__file__).resolve().parents[1]
PLAIN = re.compile(r"^-?\d[\d,]*(\.\d+)?$")


@pytest.fixture(scope="module")
def kuntolo(sample_data):
    return read_pumping_workbook(sample_data / "kuntolo" / "kuntolo_step_test.xlsx")


@pytest.fixture(scope="module")
def timbo(sample_data):
    return read_pumping_workbook(sample_data / "dr_timbo" / "dr_timbo_constant_test.xlsx")


@pytest.fixture(scope="module")
def water(sample_data):
    return read_quality_workbook(sample_data / "dr_timbo" / "dr_timbo_water_quality.xlsx")


@pytest.fixture(autouse=True)
def _close_figures():
    yield
    plt.close("all")


def _kept(monkeypatch, module, draw):
    """The figure ``draw`` saves, handed over open instead of saved."""
    kept = []
    monkeypatch.setattr(module, "save_figure", lambda fig, path, style=None: kept.append(fig))
    draw()
    (fig,) = kept
    return fig


def _pumping_figures(kuntolo, timbo):
    """Every pumping figure the two sample tests can fill, by name."""
    figures = {"overview, step test": hydraulics_plots.plot_test_overview(kuntolo),
               "overview, constant rate": hydraulics_plots.plot_test_overview(timbo),
               "step curves": hydraulics_plots.plot_step_test(kuntolo, None)}
    pumped = copy.deepcopy(kuntolo)
    for step, rate in zip(pumped.steps, (1.5, 2.2, 3.0), strict=True):
        step.discharge_m3_per_h = rate
    for name, test in (("kuntolo", pumped), ("timbo", timbo)):
        found = analyse_pumping_test(test, PumpingConfig())
        step = test.steps[0]
        drawdown = step.water_level_m - test.static_water_level_m
        if found.step_test:
            figures[f"{name} step test"] = hydraulics_plots.plot_step_test(test, found.step_test)
        if found.cooper_jacob:
            figures[f"{name} Cooper-Jacob"] = hydraulics_plots.plot_cooper_jacob(
                step.time_min, drawdown, found.cooper_jacob)
        if found.theis:
            figures[f"{name} Theis"] = hydraulics_plots.plot_theis(step.time_min, drawdown, found.theis)
        if found.diagnostic:
            figures[f"{name} diagnostic"] = hydraulics_plots.plot_diagnostic(found.diagnostic)
        if found.recovery:
            figures[f"{name} recovery"] = hydraulics_plots.plot_recovery(
                test.recovery_time_min, test.residual_drawdown(), found.recovery.pumping_time_min, found.recovery)
    return figures


def _undrawn(fig) -> set:
    """The numbers of ticks outside their axis, and of axes that are switched
    off, which matplotlib keeps but does not draw."""
    unseen = {text for ax in fig.axes if not ax.axison
              for axis in (ax.xaxis, ax.yaxis) for text in axis.findobj(plt.Text)}
    for ax in fig.axes:
        for axis in (ax.xaxis, ax.yaxis):
            low, high = sorted(axis.get_transform().transform(axis.get_view_interval()))
            spare = 1e-6 * (high - low)
            for tick in (*axis.get_major_ticks(), *axis.get_minor_ticks()):
                at = axis.get_transform().transform(np.array([tick.get_loc()]))[0]
                if not low - spare <= at <= high + spare:
                    unseen |= {tick.label1, tick.label2}
    return unseen


def _shown(fig) -> list:
    """The pieces of text a reader sees on the figure."""
    fig.draw_without_rendering()
    unseen = _undrawn(fig)
    return [text for text in fig.findobj(plt.Text)
            if text not in unseen and text.get_visible() and text.get_text().strip()]


def _lines(text, renderer):
    """A text of several lines, line by line, each with the box of its own."""
    words, box = text.get_text(), text.get_window_extent(renderer)
    lines = words.split("\n")
    for k, line in enumerate(lines):
        text.set_text(line or " ")
        width = text.get_window_extent(renderer).width
        left = {"left": box.x0, "right": box.x1 - width}.get(text.get_ha(), (box.x0 + box.x1 - width) / 2)
        yield line, Bbox.from_bounds(left, box.y1 - (k + 1) * box.height / len(lines), width, box.height / len(lines))
    text.set_text(words)


def _texts(fig, by_line: bool = False) -> list[tuple[str, np.ndarray]]:
    """Every piece of text a reader sees on the figure, with the four corners
    of its box, which is turned as the text is. Of a title of several lines
    the box is as wide as the longest: ``by_line`` gives each line its own."""
    shown, renderer, seen = _shown(fig), fig.canvas.get_renderer(), []
    for text in shown:
        if by_line and "\n" in text.get_text() and not text.get_rotation() % 180:
            seen += [(line, np.array([[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]]))
                     for line, box in _lines(text, renderer)]
            continue
        box = text.get_window_extent(renderer)
        width, height, angle = box.width, box.height, text.get_rotation() % 180
        if angle % 90:
            text.set_rotation(0)
            flat = text.get_window_extent(renderer)
            text.set_rotation(angle)
            width, height = flat.width, flat.height
        else:
            angle = 0.0
        if width <= 0 or height <= 0:
            continue
        turn = np.array([[math.cos(math.radians(angle)), math.sin(math.radians(angle))],
                         [-math.sin(math.radians(angle)), math.cos(math.radians(angle))]])
        half = np.array([[-width, -height], [width, -height], [width, height], [-width, height]]) / 2
        seen.append((text.get_text(), half @ turn + [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2]))
    return seen


def _meet(one: np.ndarray, two: np.ndarray, spare: float = 1.0) -> bool:
    """Whether two boxes, turned or not, share more than ``spare`` pixels:
    they do not if some side of either has the other wholly beyond it."""
    for box in (one, two):
        for k in range(2):
            side = box[k + 1] - box[k]
            across = side / np.linalg.norm(side)
            a, b = one @ across, two @ across
            if min(a.max(), b.max()) - max(a.min(), b.min()) <= spare:
                return False
    return True


def _collisions(fig) -> list[tuple[str, str]]:
    """Pairs of texts written over one another by more than a hair."""
    return [(a, b) for (a, one), (b, two) in combinations(_texts(fig, by_line=True), 2) if _meet(one, two)]


def _numbers_read(fig, name: str) -> int:
    """Every numbered axis, and every scale of colour, has at least two
    numbers that can be read, each written once and rightly, and none of them
    in two parts ("+1.2e1" at the end of the axis). Returns how many axes
    there were."""
    fig.draw_without_rendering()
    unseen, numbered = _undrawn(fig), 0
    for ax in fig.axes:
        for axis in (ax.xaxis, ax.yaxis):
            shown = [(label.get_text(), tick.get_loc()) for tick in axis.get_major_ticks()
                     for label in (tick.label1, tick.label2)
                     if label.get_visible() and label.get_text() and label not in unseen]
            words, places = [text for text, _at in shown], [at for _text, at in shown]
            if not words and axis.get_scale() == "linear":
                continue
            numbered += 1
            assert not axis.get_offset_text().get_text(), (name, axis.get_offset_text().get_text())
            assert len(words) >= 2, (name, words)
            assert len(set(words)) == len(words), (name, words)
            values = [float(text.replace(",", "").replace("\N{MINUS SIGN}", "-").rstrip("%")) for text in words]
            if name == "pseudo-section" and axis.get_label_text() == "AB/2 (m)":
                # the spacings of that figure stand at their logarithm
                values = [math.log10(v) for v in values]
            step = min(abs(b - a) for a, b in zip(places, places[1:], strict=False))
            assert all(abs(v - at) <= step / 100 for v, at in zip(values, places, strict=True)), (name, shown)
    return numbered


def _key_box(fig) -> Bbox:
    (key,) = fig.legends
    return key.get_window_extent(fig.canvas.get_renderer())


def _keys_clear(fig, name: str) -> None:
    """One key, wholly under the axes and their numbers, and none in them. It
    names nothing that is not on the plot: one mark can stand for those of
    several curves, and one line for many, but not for none."""
    fig.draw_without_rendering()
    renderer = fig.canvas.get_renderer()
    box = _key_box(fig)
    for ax in fig.axes:
        assert ax.get_legend() is None, f"{name}: a key inside the axes"
        assert box.y1 <= ax.get_tightbbox(renderer).y0 + 1.0, f"{name}: the key is on the plot"
        drawn = [line for line in ax.get_lines() if np.isfinite(line.get_xydata()).all(axis=1).any()]
        for mark, label in zip(*ax.get_legend_handles_labels(), strict=True):
            if isinstance(mark, plt.Line2D) and mark not in drawn:
                bare = mark.get_linestyle() == "None"
                assert any(line.get_marker() == mark.get_marker() and (bare or line.get_color() == mark.get_color())
                           for line in drawn), f"{name}: no {label!r} on the plot"
    assert box.x0 >= -1.0 and box.x1 <= fig.bbox.x1 + 1.0, f"{name}: the key runs off the figure"


def test_the_pumping_keys_stand_under_the_axes_and_no_text_is_overwritten(kuntolo, timbo):
    figures = _pumping_figures(kuntolo, timbo)
    # all six kinds were there to be checked
    kinds = {name.split()[-1] for name in figures}
    assert {"Cooper-Jacob", "Theis", "diagnostic", "recovery", "curves"} <= kinds, sorted(figures)
    for name, fig in figures.items():
        _keys_clear(fig, name)
        assert not _collisions(fig), name


def test_a_fitted_line_does_not_leave_its_plot_or_stretch_it(kuntolo, timbo):
    """The straight lines have no end of their own: they are cut at the axes,
    and the axes are the readings', not the line's."""
    fits = 0
    for name, fig in _pumping_figures(kuntolo, timbo).items():
        ax = fig.axes[0]
        (x0, x1), (y0, y1) = sorted(ax.get_xlim()), sorted(ax.get_ylim())
        for line in ax.get_lines():
            xs, ys = np.asarray(line.get_xdata(), float), np.asarray(line.get_ydata(), float)
            inside = xs.min() >= x0 and xs.max() <= x1 and ys.min() >= y0 and ys.max() <= y1
            assert inside or line.get_clip_on(), f"{name}: {line.get_label()} leaves the axes"
            fits += "Fitted line" in str(line.get_label())
        marked = [line for line in ax.get_lines() if line.get_marker() not in ("None", "", None)]
        read = np.concatenate([np.asarray(line.get_ydata(), float) for line in marked])
        if ax.get_yscale() == "linear" and len(read) > 2:
            assert np.ptp(read[np.isfinite(read)]) > 0.25 * (y1 - y0), f"{name}: the readings are squeezed"
    assert fits >= 3


@pytest.mark.parametrize("reached, slope", [(20.0, 0.05), (12.0, 0.03)])
def test_a_level_that_nearly_holds_has_the_line_its_key_names(timbo, reached, slope):
    """The line was set down from where it meets zero drawdown, which is 10 to
    the power of -400 minutes for these levels: no point of it was a number."""
    minutes = np.array([1, 2, 3, 5, 7, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 360], float)
    held = copy.deepcopy(timbo)
    held.recovery_time_min = held.recovery_level_m = None
    (step,) = held.steps
    step.time_min, step.discharge_m3_per_h = minutes, 2.0
    step.water_level_m = held.static_water_level_m + reached + slope * np.log10(minutes)
    fit = analyse_pumping_test(held, PumpingConfig()).cooper_jacob
    assert fit.intercept_t0_min == 0.0
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        fig = hydraulics_plots.plot_cooper_jacob(minutes, step.water_level_m - held.static_water_level_m, fit)
    ax = fig.axes[0]
    (line,) = [line for line in ax.get_lines() if str(line.get_label()).startswith("Fitted line")]
    xs, ys = np.asarray(line.get_xdata(), float), np.asarray(line.get_ydata(), float)
    assert ys == pytest.approx(reached + slope * np.log10(xs))
    assert (xs[0], xs[-1]) == pytest.approx(ax.get_xlim())


def test_drawdown_increases_downwards_and_time_is_logged(timbo):
    found = analyse_pumping_test(timbo, PumpingConfig())
    step = timbo.steps[0]
    drawdown = step.water_level_m - timbo.static_water_level_m
    for fig in (hydraulics_plots.plot_cooper_jacob(step.time_min, drawdown, found.cooper_jacob),
                hydraulics_plots.plot_recovery(timbo.recovery_time_min, timbo.residual_drawdown(),
                                               found.recovery.pumping_time_min, found.recovery)):
        ax = fig.axes[0]
        assert ax.get_xscale() == "log"
        low, high = ax.get_ylim()
        assert low > high, "the drawdown axis reads downwards"


def test_a_log_axis_is_numbered_plainly(kuntolo, timbo, rokel_ves_a):
    """0.1, 1, 10 and 1,000: not 10^1, and never 4x10^1."""
    figures = _pumping_figures(kuntolo, timbo)
    figures["sounding"] = plot_sounding_curve(rokel_ves_a)
    logged = 0
    for name, fig in figures.items():
        assert _numbers_read(fig, name) == 2 * len(fig.axes)
        for ax in fig.axes:
            for which, scale in ((ax.xaxis, ax.get_xscale()), (ax.yaxis, ax.get_yscale())):
                if scale != "log":
                    continue
                labels = [t.get_text() for t in which.get_ticklabels(which="both") if t.get_text()]
                assert len(labels) >= 2, name
                assert all(PLAIN.match(label) for label in labels), (name, labels)
                logged += 1
    assert logged >= 5


@pytest.mark.parametrize("low, high, want", [
    (1.0, 100.0, [1, 2, 5, 10, 20, 50, 100]),
    (0.08, 1.2, [0.1, 0.2, 0.5, 1]),
    (0.5, 40_000.0, [1, 10, 100, 1_000, 10_000]),
])
def test_the_log_ticks_are_one_two_five_or_the_decades(low, high, want):
    assert log_ticks(low, high) == pytest.approx(want)
    assert [plain_number(v) for v in (0.1, 2.0, 1000.0, 12500.0)] == ["0.1", "2", "1,000", "12,500"]


_JS_TICKS = """
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const sandbox = { console };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['support.js', 'gwt-data.js', 'gwt-core.js']) {
  vm.runInContext(readFileSync(process.argv[2] + '/' + f, 'utf8'), sandbox, { filename: f });
}
const C = sandbox.GWT.core;
console.log(JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).map(([low, high, most, least]) => (
  C.scaleTicks(low, high, most, least).map((tick) => [tick, C.plainNumber(tick)])))));
"""


def test_the_numbers_of_a_scale_are_the_browsers(tmp_path):
    """For ranges from a twentieth of a percent to six decades: two numbers or
    more, inside the range, each written once and rightly, and the same in
    both engines."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed; run `node --version` to check")
    rng = random.Random(5)
    lows = [10 ** rng.uniform(-3, 5) for _ in range(1500)]
    ratios = [10 ** (10 ** rng.uniform(-3.6, 0.8)) for _ in lows]
    cases = [(low, low * ratio, rng.choice((4, 9, 12)), rng.choice((2, 3)))
             for low, ratio in zip(lows, ratios, strict=True)]
    script = tmp_path / "ticks.mjs"
    script.write_text(_JS_TICKS, encoding="utf-8")
    done = subprocess.run([node, str(script), str(REPO / "docs" / "js")], input=json.dumps(cases),
                          capture_output=True, text=True, check=True, timeout=120)
    rounded = 0
    for case, theirs in zip(cases, json.loads(done.stdout), strict=True):
        ticks = scale_ticks(*case)
        low, high, most, least = case
        words = [plain_number(tick) for tick in ticks]
        assert [text for _tick, text in theirs] == words, case
        assert [tick for tick, _text in theirs] == pytest.approx(ticks), case
        assert len(set(words)) == len(words) >= (2 if most > 4 else 1), (case, words)
        assert low * 0.999 <= ticks[0] and ticks[-1] <= high * 1.001, (case, words)
        step = min((b - a for a, b in zip(ticks, ticks[1:], strict=False)), default=1.0)
        assert all(abs(float(text.replace(",", "")) - tick) <= step / 100
                   for text, tick in zip(words, ticks, strict=True)), (case, words)
        rounded += len(log_ticks(low, high)) < least
    assert 300 < rounded < 1200


@pytest.mark.parametrize("low, high, near, far", [
    (206, 342, 1.5, 100), (110, 181, 1.5, 100), (520, 948, 30, 45), (11, 18, 11, 18), (99.9, 100.2, 1.5, 100),
    (5400, 9100, 60, 95), (12000, 12100, 1.5, 100), (0.31, 0.47, 1.5, 100)])
def test_readings_close_to_one_another_still_have_a_scale(low, high, near, far):
    """1, 2 and 5 are not on an axis from 206 to 342 ohm-m, or on the scale of
    its colours: the figure had one number to read them by, or none."""
    ab2 = np.geomspace(near, far, 9)
    soundings = [VESSounding(SiteMetadata(), name, ab2=ab2, mn=np.full(9, 0.5), rho_app=np.geomspace(low, high, 9))
                 for name in ("VES 1", "VES 2")]
    assert _numbers_read(plot_sounding_curve(soundings[0]), "sounding") == 2
    assert _numbers_read(subsurface.apparent_resistivity_pseudosection(soundings), "pseudo-section") == 3


def test_a_well_that_hardly_moves_and_one_drawn_down_far_have_a_scale(timbo):
    """A drawdown of three millimetres was numbered 0, 0.001, 0.001, 0.002."""
    def drawn(times: float, minutes: tuple[float, float] | None = None):
        test = copy.deepcopy(timbo)
        still = test.static_water_level_m
        for step in test.steps:
            kept = slice(None) if minutes is None else (step.time_min >= minutes[0]) & (step.time_min <= minutes[1])
            step.water_level_m = (still + (step.water_level_m - still) * times)[kept]
            step.time_min = step.time_min[kept]
        test.recovery_level_m = still + (test.recovery_level_m - still) * times
        return test

    for times, minutes in ((0.01, None), (0.001, None), (3.0, None), (1.0, (20.0, 45.0))):
        test = drawn(times, minutes)
        found, step = analyse_pumping_test(test, PumpingConfig()), test.steps[0]
        drawdown = step.water_level_m - test.static_water_level_m
        for fig in (hydraulics_plots.plot_test_overview(test), hydraulics_plots.plot_step_test(test, None),
                    hydraulics_plots.plot_cooper_jacob(step.time_min, drawdown, found.cooper_jacob),
                    hydraulics_plots.plot_recovery(test.recovery_time_min, test.residual_drawdown(),
                                                   found.recovery.pumping_time_min, found.recovery)):
            assert _numbers_read(fig, f"{times:g} times {minutes}") == 2


def test_levels_no_water_can_stand_at_are_marked_in_the_checks_own_words(kuntolo, timbo):
    """Kuntolo's sheet has levels below the bottom of its 70 m hole and above
    its static level. They are drawn as recorded, over bands that say so."""
    said = [re.split(r"(?<=\.)\s+(?=[A-Z])", flag.message, maxsplit=1)[0]
            for code in hydraulics_plots.LEVEL_FLAGS for flag in kuntolo.flags if flag.code == code]
    assert any("borehole depth 70 m" in note for note in said)
    assert any("above the stated static water level" in note for note in said)
    for fig in (hydraulics_plots.plot_test_overview(kuntolo), hydraulics_plots.plot_step_test(kuntolo, None)):
        (key,) = fig.legends
        named = [text.get_text() for text in key.get_texts()]
        assert hydraulics_plots.BELOW_BOTTOM[1] in named and hydraulics_plots.ABOVE_STATIC[1] in named
        assert " ".join(key.get_title().get_text().split()) == " ".join(said)
        # the readings themselves are all still there
        lines = fig.axes[0].get_lines()[:3]
        assert [len(line.get_xdata()) for line in lines] == [len(step.time_min) for step in kuntolo.steps]
        assert any(patch.get_hatch() for patch in fig.axes[0].patches)
    # a test whose levels can all be right carries neither band nor note
    fig = hydraulics_plots.plot_test_overview(timbo)
    (key,) = fig.legends
    assert not key.get_title().get_text()
    assert not {hydraulics_plots.BELOW_BOTTOM[1], hydraulics_plots.ABOVE_STATIC[1]} & {
        text.get_text() for text in key.get_texts()}
    assert not fig.axes[0].patches


def test_a_sheet_with_no_reading_draws_the_lines_it_gives_and_says_so(unread_sheets, timbo):
    """A blank template, or one with the time of day in its minutes, stopped
    the page and both reports: the axis had no level to take its ends from."""
    named = {"blank": [], "clock": ["Static water level 9.44 m", "Test pump intake 67 m", "Borehole bottom 70 m"]}
    for name, sheet in unread_sheets.items():
        test = read_pumping_workbook(sheet)
        assert not test.steps
        for fig, lines in ((hydraulics_plots.plot_test_overview(test), named[name]),
                           (hydraulics_plots.plot_step_test(test, None), named[name][1:])):
            (key,) = fig.legends
            assert " ".join(key.get_title().get_text().split()) == phrase("pumping.no_readings_drawn")
            assert [text.get_text() for text in key.get_texts()] == lines, "the key names what is drawn"
            assert len(fig.axes[0].get_lines()) == len(lines)
            _keys_clear(fig, name)
            assert not _collisions(fig), name
    # the recovery is still drawn, on the only clock there is for it
    alone = dataclasses.replace(timbo, steps=[], pumping_duration_min=None)
    ax = hydraulics_plots.plot_test_overview(alone).axes[0]
    assert ax.get_xlabel() == "Time since pumping stopped (min)"
    assert list(ax.get_lines()[0].get_xdata()) == list(timbo.recovery_time_min)


def test_the_sounding_curve_s_key_is_clear_of_both_panels(sample_data):
    """Rokel B (2)'s legend lay on the rising limb of its own curve."""
    soundings = read_ves_workbook(sample_data / "rokel" / "rokel_ves.xlsx")
    model = LayeredModel(resistivities=[420.0, 95.0, 1800.0], thicknesses=[2.5, 18.0], fit_error_percent=4.2)
    assert len(soundings) >= 2
    for sounding in soundings:
        for fitted in (None, model):
            fig = plot_sounding_curve(sounding, fitted)
            if fitted is None:
                fig.draw_without_rendering()
                assert all(ax.get_legend() is None for ax in fig.axes)
            _keys_clear(fig, sounding.sounding_id)
        # the other models that fit, and a range that was asked to keep none
        for curves in ([1.1 * sounding.rho_app], []):
            others = SimpleNamespace(ab2=sounding.ab2, fan=[], fan_curves=curves, drilling_depth_quantiles_m=[])
            _keys_clear(plot_sounding_curve(sounding, model, model_range=others), sounding.sounding_id)


SCHOOL = "Kuntolo Roman Catholic Primary School handpump borehole, wet season 2026"


@pytest.mark.parametrize("name", [SCHOOL, SCHOOL.replace(" ", "_")], ids=["in words", "in one word"])
def test_a_long_name_goes_on_to_another_line(kuntolo, water, rokel_ves_a, tmp_path, name):
    """The picture was widened to hold its title, and shrunk with all its
    lettering to its place in the report. Over the first of two panels the
    title ran into that of the other."""
    def figures(name: str) -> dict:
        test, sample, sounding = (copy.deepcopy(thing) for thing in (kuntolo, water, rokel_ves_a))
        test.site.community = sample.sample_id = sounding.sounding_id = name
        for step, rate in zip(test.steps, (1.5, 2.2, 3.0), strict=True):
            step.discharge_m3_per_h = rate
        found = analyse_pumping_test(test, PumpingConfig()).step_test
        model = LayeredModel([420.0, 95.0, 1800.0], [2.5, 18.0], fit_error_percent=4.2, sounding_id=name)
        return {
            "overview": lambda path=None: hydraulics_plots.plot_test_overview(test, path),
            "step curves": lambda path=None: hydraulics_plots.plot_step_test(test, None, path),
            "step test": lambda path=None: hydraulics_plots.plot_step_test(test, found, path),
            "Stiff": lambda path=None: diagrams.plot_stiff(sample, path),
            "Piper": lambda path=None: diagrams.plot_piper([sample, _varied(water, "Saline", chloride=30)], path),
            "sounding": lambda path=None: plot_sounding_curve(sounding, path=path),
            "sounding, model and ground": lambda path=None: plot_sounding_curve(
                sounding, model, path=path, interpretation=interpret_model(sounding, model)),
            "layer section": lambda path=None: plot_model_pseudosection(model, path, investigation_depth_m=40.0),
        }

    usual = figures("BH 1")
    for what, draw in figures(name).items():
        wide, wanted = (plt.imread(fn(tmp_path / f"{k}.png")).shape[1] for k, fn in enumerate((draw, usual[what])))
        assert wide <= wanted * 1.02, f"{what}: {wide} dots wide, and {wanted} with a short name"
        fig = draw()
        assert not _collisions(fig), what
        assert any(name[:20] in text for text, _box in _texts(fig)), what


# --------------------------------------------------------- Piper and Stiff


def _varied(sample, name: str, **times: float):
    """The sample with the results of some ions multiplied."""
    other = copy.deepcopy(sample)
    other.sample_id = name
    for result in other.results:
        for ion, factor in times.items():
            if ion in result.parameter.lower():
                result.value *= factor
    return other


def test_the_piper_diagram_is_ruled_and_numbered_on_all_three_plots(monkeypatch, water, tmp_path):
    samples = [water, _varied(water, "Saline", sodium=9, chloride=30), _varied(water, "Hard", calcium=6)]
    fig = _kept(monkeypatch, diagrams, lambda: diagrams.plot_piper(samples, tmp_path / "piper.png"))
    assert not _collisions(fig)
    ax = fig.axes[0]
    written = [text.get_text() for text in ax.texts]
    # eight graduated sides (three a triangle, two that the diamond reads by)
    for tick in ("20", "40", "60", "80"):
        assert written.count(tick) == 8, tick
    sides = " ".join(written)
    for ion in ("Ca²⁺", "Mg²⁺", "Na⁺ + K⁺", "Cl⁻", "SO₄²⁻", "HCO₃⁻ + CO₃²⁻"):
        assert ion in sides, ion
    assert sides.count("→") + sides.count("←") == 8, "each side says which way it grows"
    (key,) = [k for k in (*fig.legends, ax.get_legend()) if k is not None]
    named = [text.get_text() for text in key.get_texts()]
    assert [name.split(":")[0] for name in named] == [water.sample_id, "Saline", "Hard"]
    # the numbers and the names stand off the three frames, not on the points
    assert not re.search(r"HCO3|SO4", sides + " ".join(named)), "the formulas are set as formulas"


def test_the_letters_of_the_piper_diagram_are_clear_of_its_frames_samples_and_lines(water):
    """The name of a water type stood under the sample of that type, and the
    dashes from the triangles ran through it."""
    saline, hard = _varied(water, "Saline", sodium=9, chloride=30), _varied(water, "Hard", calcium=6)
    # its mark is on the side of the diamond, at one of the numbers
    sea = _varied(water, "Sea", calcium=29, magnesium=234, sodium=800, potassium=800, chloride=1054, sulfate=399)
    for samples in ([water], [sea], [water, saline], [water, saline, hard]):
        fig = diagrams.plot_piper(samples)
        written, ax = _texts(fig, by_line=True), fig.axes[0]
        drawn = [(line, line.get_transform().transform_path(line.get_path())) for line in ax.get_lines()]
        frames = [path for line, path in drawn if line.get_color() == "#333333"]
        dashed = [(line, path) for line, path in drawn if line.is_dashed()]
        marks = [Path2D.circle(point, line.get_markersize() / 2 * fig.dpi / 72) for line in ax.get_lines()
                 if line.get_marker() != "None" for point in ax.transData.transform(line.get_xydata())]
        assert (len(frames), len(marks)) == (3, 3 * len(samples)) and len(dashed) > 2
        types = {row for _x, _y, name in diagrams._PIPER_FIELDS
                 for row in (name, *name.replace("Mg-", "Mg-\n").split("\n"))}
        assert len({text for text, _box in written} & types) >= 4
        for text, corners in written:
            # the box of a text is a line high, which its letters do not fill
            middle, share = corners.mean(axis=0), (0.9, 0.7) if text.isdigit() or text in types else 1.0
            box = Path2D([*(middle + (corners - middle) * share), middle], closed=True)
            assert not any(box.intersects_path(mark, filled=True) for mark in marks), text
            assert not any(frame.intersects_path(box, filled=False) for frame in frames), text
            if text in types and len(samples) < 3:
                assert not any(path.intersects_path(box, filled=True) for _line, path in dashed), text
        assert max(line.get_zorder() for line, _path in dashed) < min(text.get_zorder() for text in ax.texts)


def test_a_water_plots_in_the_corner_of_the_diamond_its_type_names():
    """The bottom is sodium bicarbonate, the left calcium bicarbonate, the
    right sodium chloride and the top calcium chloride and sulphate."""
    bottom, left, right, top = (diagrams._piper_diamond(*share) for share in ((0, 0), (0, 1), (1, 0), (1, 1)))
    assert (bottom[0], left[1]) == pytest.approx((top[0], right[1]))
    assert left[0] < bottom[0] < right[0] and bottom[1] < left[1] < top[1]
    fields = {name: diagrams._piper_diamond(x, y) for x, y, name in diagrams._PIPER_FIELDS}
    assert min(fields, key=lambda n: fields[n][0]) == "Ca-Mg-HCO₃"
    assert max(fields, key=lambda n: fields[n][0]) == "Na-Cl"
    assert max(fields, key=lambda n: fields[n][1]) == "Ca-Mg-Cl-SO₄"
    assert min(fields, key=lambda n: fields[n][1]) == "Na-HCO₃"


def test_the_stiff_diagram_keeps_its_values_off_the_outline(monkeypatch, water, tmp_path):
    for sample in (water, _varied(water, "Saline", sodium=9, chloride=30)):
        fig = _kept(monkeypatch, diagrams, lambda s=sample: diagrams.plot_stiff(s, tmp_path / "stiff.png"))
        assert not _collisions(fig)
        ax = fig.axes[0]
        shown = [(text, box) for text, box in _texts(fig) if re.search(r"[⁺⁻]", text)]
        assert len(shown) == 6, [text for text, _box in shown]
        for text, box in shown:
            assert re.search(r"\d", text), "each ion with its milliequivalents"
            assert box[:, 0].max() <= ax.bbox.x0 + 1 or box[:, 0].min() >= ax.bbox.x1 - 1, f"{text!r} is on the plot"
        ticks = [t.get_text() for t in ax.get_xticklabels() if t.get_text()]
        assert ticks and all(PLAIN.match(t) and not t.startswith("-") for t in ticks), ticks
        plt.close(fig)


# ------------------------------------------------------------------ costing

CURVE = [9000.0 + 8.0 * k + 0.12 * k * k + (400.0 if k == 100 else 0.0) for k in range(101)]


@pytest.mark.parametrize("marks", [
    [("Bill of quantities", CURVE[3]), ("Planning budget", CURVE[84])],
    [("Bill of quantities", CURVE[0] - 300.0), ("Planning budget", CURVE[0] + 60.0)],
    [("Bill of quantities", CURVE[97]), ("Planning budget", CURVE[100] + 40.0)],
    [("Bill of quantities", CURVE[60]), ("Planning budget", CURVE[60] + 3.0)],
    [("Planning budget", CURVE[79]), ("Bill of quantities", CURVE[50])],
    [("Bill of quantities", CURVE[50])],
    [],
], ids=["apart", "left edge", "right edge", "together", "reversed", "one", "none"])
def test_no_cost_label_is_overwritten_or_struck(monkeypatch, tmp_path, marks):
    """P80 and the planning budget were written over each other, and the
    budget's line ran through both."""
    fig = _kept(monkeypatch, costing_plots, lambda: costing_plots.plot_cost_distribution(
        CURVE, marks, tmp_path / "c.png", title="Cost of a completed borehole"))
    _keys_clear(fig, "cost")
    assert not _collisions(fig)
    ax = fig.axes[0]
    boxes = dict(_texts(fig))
    lines = [ax.transData.transform((x, 0.0))[0] for _label, x in marks]
    for label, value in marks:
        name = f"{label} {value:,.0f}"
        assert boxes[name][:, 1].min() >= ax.bbox.y1 - 1, f"{name} is on the plot"
    for q in (50, 80):
        name = f"P{q} {CURVE[q]:,.0f}"
        low, high = boxes[name][:, 0].min(), boxes[name][:, 0].max()
        assert not any(low < x < high for x in lines), f"{name} is struck by a mark"


@pytest.mark.parametrize("spots, leftwards, rows", [
    ([200.0, 400.0], [True, False], [0, 0]),
    ([400.0, 200.0], [False, True], [0, 0]),
    ([10.0, 60.0], [False, False], [1, 0]),
    ([430.0, 490.0], [True, True], [0, 1]),
    ([60.0, 440.0], [False, True], [0, 0]),
    ([250.0], [False], [0]),
    ([], [], []),
])
def test_the_labels_over_upright_lines_are_stacked_only_where_they_meet(spots, leftwards, rows):
    got = costing_plots.label_rows(spots, [100.0] * len(spots), 0.0, 500.0, 6.0)
    assert got == (leftwards, rows)
    # no label's own line runs up through the label of another
    for i, j in combinations(range(len(spots)), 2):
        for a, b in ((i, j), (j, i)):
            low = spots[b] - 100.0 if leftwards[b] else spots[b]
            assert not (rows[a] > rows[b] and low < spots[a] < low + 100.0)


def test_the_cost_breakdown_and_the_programme_print_at_their_own_size(monkeypatch, tmp_path):
    """The two panels side by side were 8.5 inches wide and printed at 5.5 pt."""
    est = estimate_borehole_cost(CostingInputs(total_depth_m=65, mobilisation_distance_km=120))
    fig = _kept(monkeypatch, costing_plots, lambda: costing_plots.plot_cost_breakdown(est, tmp_path / "b.png"))
    assert fig.get_figwidth() == pytest.approx(6.3)
    assert not _collisions(fig)
    shares = [int(m.group(1)) for text in fig.findobj(plt.Text)
              if (m := re.search(r"\((\d+)%\)$", text.get_text()))]
    stages, categories = est.by_stage(), est.by_category()
    assert len(shares) == len(stages) + len(categories)
    assert abs(sum(shares[:len(stages)]) - 100) <= len(stages) / 2
    for attempts in (1, 5, 40, 200):
        programme = estimate_programme_cost(CostingInputs(total_depth_m=65), attempts)
        fig = _kept(monkeypatch, costing_plots,
                    lambda p=programme: costing_plots.plot_programme_gantt(p, tmp_path / "g.png"))
        assert not _collisions(fig), attempts
        assert len(fig.axes[0].get_xticks()) <= 17
        plt.close(fig)


# --------------------------------------------- calibration and survival


def _judged(labels: list[str], censored: int = 1) -> list[dict]:
    """Groups of water points with a curve of survival each, a little apart."""
    return [{"judged": True, "label": label, "n": 6, "last_days": 1200.0, "steps": [
        {"days": 300.0 * k - 9 * g if k else 0.0, "survival": 1 - (0.15 + 0.005 * g) * k,
         "lower": 0.9 - 0.2 * k if k else None, "upper": 1.0 - 0.1 * k if k else None,
         "censored": censored if k == 2 else 0} for k in range(5)]} for g, label in enumerate(labels)]


def _kept_records() -> dict:
    """The figures over the records of many boreholes: how to draw each."""
    band = (18.0, 25.0, 33.0)
    points = [{"band": band, "predicted": 24.0, "found": f, "total_depth_m": 40.0, "check": c}
              for f, c in ((22.0, "inside"), (12.0, "shallower"), (None, "unreached_allowed"))]
    points.append({"band": band, "predicted": None, "found": 27.0, "total_depth_m": 40.0, "check": "inside"})
    odds = {"bins": [{"n": n, "low": k / 5, "mean_p": k / 5 + 0.1, "observed": o}
                     for k, (n, o) in enumerate(((3, 0.0), (2, 0.3), (0, None), (4, 0.8), (2, 1.0)))]}
    pumps = ["India Mark II", "Afridev"]
    return {
        "depth to basement": (calibration_plots, lambda path: calibration_plots.plot_depth_calibration(
            {"points": points}, path)),
        "reliability": (calibration_plots, lambda path: calibration_plots.plot_reliability(odds, path)),
        "survival": (survival_plots, lambda path: survival_plots.plot_survival(
            _judged(pumps), path, by="pump_type")),
        "survival, none censored": (survival_plots, lambda path: survival_plots.plot_survival(
            _judged(pumps, censored=0), path, by="pump_type")),
    }


def test_the_calibration_and_survival_keys_stand_under_the_axes(monkeypatch, tmp_path):
    for name, (module, draw) in _kept_records().items():
        fig = _kept(monkeypatch, module, lambda draw=draw: draw(tmp_path / "x.png"))
        _keys_clear(fig, name)
        assert not _collisions(fig), name


def _stepped(test, pumped: list[tuple[float, float]]):
    """``test`` as a step test, of the rate of each step in m³/h and the
    drawdown it reached."""
    steps = [dataclasses.replace(
        test.steps[0], label=f"Step {k + 1}", step_number=k + 1, discharge_m3_per_h=rate, time_min=[1, 5, 10, 30, 60],
        water_level_m=test.static_water_level_m + reached * np.array([0.8, 0.9, 0.95, 0.99, 1.0]))
        for k, (rate, reached) in enumerate(pumped)]
    return dataclasses.replace(test, test_type="step", steps=steps, recovery_time_min=None, recovery_level_m=None)


def _losing(steps: int, loss: float) -> list[tuple[float, float]]:
    return [(q, 0.9 * q + loss * q * q) for q in (1 + 0.8 * k for k in range(steps))]


STEP_TESTS = {
    "four and little loss": _losing(4, 0.02), "eight and little loss": _losing(8, 0.02), "eight": _losing(8, 0.3),
    "three off the line": [(1.0, 0.8), (2.0, 2.2), (3.0, 3.0)],
    "four off the line": [(1.0, 0.95), (1.8, 1.62), (2.6, 2.75), (3.4, 3.3)],
    "three close together": [(1.0, 0.95), (1.2, 1.16), (1.4, 1.38), (5.0, 6.0)],
}


@pytest.mark.parametrize("pumped", STEP_TESTS.values(), ids=STEP_TESTS)
def test_the_name_of_a_step_is_by_its_own_mark_and_clear_of_the_line(timbo, pumped):
    """The line ran through the name of a step that is off it, and the names
    of steps on a level line ran into one another."""
    test = _stepped(timbo, pumped)
    fig = hydraulics_plots.plot_step_test(test, analyse_pumping_test(test, PumpingConfig()).step_test)
    assert not _collisions(fig)
    ax = fig.axes[1]
    frame, (line, *marks) = ax.get_window_extent(), ax.get_lines()
    path, spots = line.get_transform().transform_path(line.get_path()), [
        ax.transData.transform(mark.get_xydata()[0]) for mark in marks]
    names = [text for text in ax.texts if re.fullmatch(r"(step )?\d+", text.get_text())]
    assert [int(name.get_text().split()[-1]) for name in names] == list(range(1, len(pumped) + 1))
    for k, name in enumerate(names):
        box = name.get_window_extent()
        box = box.padded(0.0, -0.15 * box.height)  # the letters, which do not fill their line
        assert frame.x0 < box.x0 and box.x1 < frame.x1 and frame.y0 < box.y0 and box.y1 < frame.y1
        assert not path.intersects_bbox(box, filled=False), name.get_text()
        apart = [math.hypot(max(box.x0 - x, x - box.x1, 0), max(box.y0 - y, y - box.y1, 0)) for x, y in spots]
        assert min(apart) == apart[k] > marks[k].get_markersize() / 2 * fig.dpi / 72, name.get_text()


def test_more_curves_than_there_are_colours_can_be_told_apart(monkeypatch, timbo, tmp_path):
    """The seventh contractor was drawn as the first one, and the sixth step
    as the first step."""
    many = _stepped(timbo, [(1.0 + 0.5 * k, 1.0 + 0.6 * k) for k in range(12)])
    groups = _judged([f"Contractor {k + 1}" for k in range(14)])
    fitted = hydraulics_plots.plot_step_test(many, analyse_pumping_test(many, PumpingConfig()).step_test)
    figures = {
        "survival": _kept(monkeypatch, survival_plots, lambda: survival_plots.plot_survival(
            groups, tmp_path / "x.png", by="contractor")),
        "overview": hydraulics_plots.plot_test_overview(many),
        "step curves": hydraulics_plots.plot_step_test(many, None), "step test": fitted}

    def look(line) -> tuple:
        return line.get_color(), line.get_marker(), str(line._dash_pattern)

    for name, fig in figures.items():
        _keys_clear(fig, name)
        (key,) = fig.legends
        keyed = {text.get_text(): look(mark) for text, mark in zip(key.get_texts(), key.legend_handles, strict=True)}
        drawn = {line.get_label(): look(line) for line in fig.axes[0].get_lines()
                 if re.match("Contractor|Step", line.get_label())}
        assert len(drawn) == len(set(drawn.values())) == (14 if name == "survival" else 12), name
        assert all(keyed[label] == how for label, how in drawn.items()), name
    # a step's point on the fit is drawn as its curve is
    points = [look(line)[:2] for line in fitted.axes[1].get_lines() if len(line.get_xdata()) == 1]
    assert points == [look(line)[:2] for line in fitted.axes[0].get_lines() if line.get_label().startswith("Step")]


# ----------------------------------------------------------------- on paper


@pytest.fixture(scope="module")
def survey_line():
    """Four soundings walked in a line, and what each was read as."""
    spacing, soundings, read = np.array([1.5, 3.0, 6.0, 10.0, 20.0, 40.0, 65.0, 100.0]), [], []
    for k in range(4):
        site = SiteMetadata(community="Line", utm_zone=28, easting=790000.0 + 110.0 * k,
                            northing=940000.0 + 40.0 * k, elevation_m=70.0 + 3.0 * k)
        soundings.append(VESSounding(
            site, f"VES {k + 1}", spacing, np.full(8, 0.5),
            np.array([310.0, 210.0, 120.0, 95.0, 90.0, 180.0, 330.0, 520.0]) * (1.0 + 0.1 * k)))
        model = LayeredModel([320.0, 60.0 + 9.0 * k, 4200.0], [2.5, 14.0 + 5.0 * k], sounding_id=f"VES {k + 1}")
        read.append(interpret_model(soundings[-1], model))
        read[-1].site_easting, read[-1].site_northing = site.easting, site.northing
        read[-1].site_elevation_m = site.elevation_m
    return soundings, read


def test_the_smallest_letters_of_a_figure_print_at_seven_point(
        kuntolo, timbo, water, rokel_ves_a, survey_line, monkeypatch, tmp_path):
    """A report places a figure narrower than it is saved, letters and all."""
    letters, save = [], Figure.savefig

    def savefig(fig, path, **how):
        letters[:] = [(text.get_fontsize(), text.get_text()) for text in _shown(fig)]
        save(fig, path, **how)

    monkeypatch.setattr(Figure, "savefig", savefig)
    model = LayeredModel([420.0, 95.0, 1800.0], [2.5, 18.0], fit_error_percent=4.2, sounding_id="A (1)")
    ground = dataclasses.replace(interpret_model(rokel_ves_a, model), investigation_depth_m=30.0)
    cost = estimate_borehole_cost(CostingInputs(total_depth_m=65, mobilisation_distance_km=120))
    works = estimate_programme_cost(CostingInputs(total_depth_m=65), 5)
    marks = [("Bill of quantities", CURVE[3]), ("Planning budget", CURVE[84])]
    soundings, read = survey_line
    figures = {
        "sounding": lambda path: plot_sounding_curve(
            rokel_ves_a, model, path=path, interpretation=ground, depth_max=60.0),
        "layer section": lambda path: plot_model_pseudosection(model, path, investigation_depth_m=30.0),
        "geoelectric section": lambda path: subsurface.geoelectric_section_along_traverse(read, path),
        "pseudo-section": lambda path: subsurface.apparent_resistivity_pseudosection(soundings, None, path),
        "ground profile": lambda path: subsurface.ground_profile_along_traverse(read, path),
        "cost": lambda path: costing_plots.plot_cost_breakdown(cost, path),
        "cost range": lambda path: costing_plots.plot_cost_distribution(CURVE, marks, path),
        "programme": lambda path: costing_plots.plot_programme_gantt(works, path),
        "Stiff": lambda path: diagrams.plot_stiff(water, path),
        "Piper": lambda path: diagrams.plot_piper([water], path),
        **{name: draw for name, (_module, draw) in _kept_records().items()},
        **_pumping_figures(kuntolo, timbo),
    }
    # as reporting/quality.py places these two; every other one as the
    # figure method of the report builder does by itself
    placed_cm = {"Stiff": 11.0, "Piper": 13.0}
    for name, draw in figures.items():
        path = tmp_path / "figure.png"
        save_figure(draw, path) if isinstance(draw, Figure) else draw(path)
        saved_cm = plt.imread(path).shape[1] / HouseStyle().figure_dpi * 2.54
        size, words = min(letters)
        printed = size * placed_cm.get(name, 15.0) / saved_cm
        assert printed >= 7.0, f"{name}: {words!r} prints at {printed:.2f} point"


def test_a_figure_is_the_same_file_every_time(kuntolo, tmp_path: Path):
    first = hydraulics_plots.plot_test_overview(kuntolo, tmp_path / "a.png")
    second = hydraulics_plots.plot_test_overview(kuntolo, tmp_path / "b.png")
    assert first.read_bytes() == second.read_bytes()
    assert math.isclose(plt.imread(first).shape[1] / 200 * 2.54, 16.0, abs_tol=0.6), "about 16 cm wide"
