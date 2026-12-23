"""The shared figure context."""

from __future__ import annotations

import contextlib
import threading

import matplotlib.pyplot as plt
import pytest

from groundwater.plotting import figure_context, save_figure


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
