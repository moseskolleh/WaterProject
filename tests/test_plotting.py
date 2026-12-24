"""The shared figure context."""

from __future__ import annotations

import contextlib
import threading

import matplotlib.pyplot as plt
import numpy as np
import pytest

from groundwater.config import HouseStyle
from groundwater.plotting import figure_context, key_below, save_figure


def test_a_plot_that_fails_part_way_does_not_leave_its_figure_open():
    """pyplot keeps every figure until something closes it, and the web app
    runs for days: a plot function that raised after creating its figure
    used to leave it held. Figures the caller already had stay open."""
    kept = plt.figure()
    before = set(plt.get_fignums())
    try:
        with pytest.raises(ValueError, match="never filled in"), figure_context():
            plt.subplots()
            plt.figure()
            raise ValueError("a column the field sheet never filled in")
        assert set(plt.get_fignums()) == before
    finally:
        plt.close(kept)


def test_a_plot_that_succeeds_hands_its_figure_back_open():
    """Closing is for the failure path only: the caller saves or shows it."""
    with figure_context():
        fig, _ = plt.subplots()
    try:
        assert fig.number in plt.get_fignums()
    finally:
        plt.close(fig)


def _in_a_thread(work) -> threading.Thread:
    thread = threading.Thread(target=work, daemon=True)
    thread.start()
    return thread


def test_two_visitors_do_not_draw_at_the_same_moment(tmp_path):
    """The web app runs each visitor's page in its own thread, and matplotlib
    keeps one set of settings and one reader of mathematical text for all of
    them. Two pages with a chart opened together failed with an error from
    inside matplotlib: now the second waits for the first, both to draw and
    to save."""
    with figure_context():
        fig, _ = plt.subplots()
        drew, saved = threading.Event(), threading.Event()

        def second_visitor():
            with figure_context():
                drew.set()

        def saves():
            save_figure(fig, tmp_path / "saved.png")
            saved.set()

        waiting = [_in_a_thread(second_visitor), _in_a_thread(saves)]
        assert not drew.wait(0.2) and not saved.is_set()
        # the thread that is drawing may open a figure inside its own block
        with figure_context():
            pass
    for thread in waiting:
        thread.join(30)
    assert drew.is_set() and saved.is_set()
    assert (tmp_path / "saved.png").stat().st_size > 0


def test_the_community_sheet_picture_waits_its_turn_too(tmp_path):
    """It is drawn outside the house style, so it takes the lock itself."""
    from groundwater.reporting import community_sheet

    rings = [{"label": "10 m", "keep": ["latrine"]}]
    done = threading.Event()

    def picture():
        # what it makes of these few words is not the point, only when it starts
        with contextlib.suppress(Exception):
            community_sheet.sheet_picture({"keep_away": {"rings": rings}, "report": {"payload": ""}},
                                          tmp_path / "picture.png")
        done.set()

    with figure_context():
        thread = _in_a_thread(picture)
        assert not done.wait(0.2)
    thread.join(30)
    assert done.is_set()


def _a_sounding(path):
    from groundwater.models import LayeredModel, SiteMetadata, VESSounding
    from groundwater.ves.plots import plot_sounding_curve

    ab2 = np.geomspace(1.0, 80.0, 12)
    sounding = VESSounding(site=SiteMetadata(community="Rokel"), sounding_id="A (1)", ab2=ab2,
                           mn=np.full(12, 0.4), rho_app=np.geomspace(1100.0, 48.0, 12))
    model = LayeredModel(resistivities=np.array([1105.0, 1637.0, 47.28]),
                         thicknesses=np.array([1.02, 7.08]), sounding_id="A (1)")
    plot_sounding_curve(sounding, model, sounding.rho_app, ab2, path=path)


def _a_survey(path):
    from groundwater.mapping.maps import MapPoint, site_location_map

    site_location_map([MapPoint("A (1)", 708958, 926355), MapPoint("A (2)", 709020, 926340),
                       MapPoint("B (2)", 709158, 926305)], zone=28, path=path)


def _a_district(path):
    from groundwater.mapping import plot_admin_map
    from groundwater.models import SiteMetadata

    plot_admin_map(SiteMetadata(community="Rokel", easting=708958, northing=926355, utm_zone=28), path=path)


@pytest.mark.parametrize("draws", [_a_sounding, _a_survey, _a_district])
def test_a_figure_closed_while_it_is_drawn_comes_out_the_same(draws, tmp_path, monkeypatch):
    """Streamlit closes every figure in the process when a visitor's page has
    run, one that another visitor's page is still drawing among them. The
    sounding page failed with "object has no attribute 'get_renderer'"."""
    draws(tmp_path / "alone.png")
    made = []

    def closed_at_once(make):
        def closing(*args, **kwargs):
            result = make(*args, **kwargs)
            plt.close("all")
            made.append(make)
            return result
        return closing

    monkeypatch.setattr(plt, "subplots", closed_at_once(plt.subplots))
    monkeypatch.setattr(plt, "figure", closed_at_once(plt.figure))
    draws(tmp_path / "disturbed.png")
    assert made
    assert (tmp_path / "disturbed.png").read_bytes() == (tmp_path / "alone.png").read_bytes()


@pytest.mark.parametrize("hinting", ["default", "force_autohint", "none"])
def test_a_label_is_as_wide_in_the_picture_as_where_it_was_measured(tmp_path, monkeypatch, hinting):
    """A figure is laid out at one resolution and saved at another. As
    matplotlib comes it fits letters to the pixels of each, and a line of a
    drilling log measured 77 points and was saved 70 wide."""
    saved_with = []
    with plt.rc_context({"text.hinting": hinting}):
        with figure_context():
            widths = []
            for dpi in (plt.rcParams["figure.dpi"], HouseStyle().figure_dpi):
                fig = plt.figure(dpi=dpi)
                label = fig.text(0.1, 0.1, "Light colour granite with", fontsize=5.78)
                widths.append(label.get_window_extent().width / dpi)
                plt.close(fig)
        assert widths[0] == pytest.approx(widths[1], rel=0.01)
        # also a figure that is saved after its context has ended
        fig = plt.figure()
        monkeypatch.setattr(fig, "savefig", lambda *a, **k: saved_with.append(plt.rcParams["text.hinting"]))
        save_figure(fig, tmp_path / "figure.png")
    assert saved_with == ["none"]


def test_a_long_note_over_a_key_leaves_it_its_columns():
    """The lines of a note run as wide as the figure. One that came out a
    little wider stood for the width of the entries under it, and the key of a
    section was eight lines of one entry each."""
    columns = []
    for notes in ([], ["NOTHING WAS MEASURED BETWEEN THEM. " * 6]):
        with figure_context():
            fig, ax = plt.subplots(layout="constrained")
            key = key_below(fig, ax.plot(np.zeros((2, 6))), [f"Layer {k}" for k in range(6)], notes=notes)
            fig.draw_without_rendering()
        assert bool(key.get_title().get_text()) == bool(notes)
        columns.append(len({round(t.get_window_extent().x0) for t in key.get_texts()}))
        plt.close(fig)
    assert columns == [4, 4]


@pytest.mark.parametrize("name", ["Kpanga $A$ side", r"Loan $\frac$ village"])
def test_a_name_with_dollar_signs_is_set_as_typed(tmp_path, name):
    """matplotlib reads what stands between two dollar signs as a formula: a
    name lost them, and one that made no formula stopped the figure."""
    with figure_context():
        fig, ax = plt.subplots()
        title = ax.set_title(name)
        width = title.get_window_extent().width
        title.set_text(name.replace("$", "S"))
        assert abs(width - title.get_window_extent().width) < 0.01 * width
        title.set_text(name)
        save_figure(fig, tmp_path / "name.png")
