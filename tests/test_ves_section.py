"""What a section through several soundings shows of the ground, in both engines.

Each line below is one a survey may walk. ``ves/section.py`` says which
contacts are joined between two soundings, which close and which are left open,
and ``mapping/subsurface.py`` which gaps are too wide for any. The browser's
port has to give the same contacts to the same numbers.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import asdict
from itertools import combinations
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pytest
from matplotlib.colors import to_hex
from matplotlib.patches import PathPatch

from groundwater.design.lithology import LithologySymbol
from groundwater.design.sheet import INK
from groundwater.mapping import (
    apparent_resistivity_pseudosection,
    geoelectric_section_along_traverse,
    ground_profile_state,
    traverse_profile,
)
from groundwater.mapping.subsurface import geoelectric_section_state
from groundwater.models import LayeredModel, SiteMetadata, VESSounding
from groundwater.ves.interpret import interpret_model
from groundwater.ves.section import section_ground

JS = Path(__file__).resolve().parents[1] / "docs" / "js"

SPACINGS = [1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 25, 32, 40, 50, 65, 80, 100, 130, 160, 200]

#: Lines of soundings: metres along the line, level, resistivities,
#: thicknesses and longest AB/2, of which a sounding resolves half.
LINES = {
    "the same layers": [
        (0, 80.0, [320, 60, 4200], [2.5, 16], 100), (100, 81.0, [300, 70, 3900], [2, 14], 100),
        (200, 82.0, [350, 65, 4000], [3, 18], 100)],
    "different numbers of layers": [
        (0, 80.0, [900, 60, 3000], [3, 20], 100), (80, 81.0, [400, 1500, 120, 3000], [1, 6, 18], 100),
        (170, 82.0, [300, 90, 4000], [2, 28], 100)],
    "a short sounding between two long ones": [
        (0, 80.0, [900, 120, 3000], [3, 20], 100), (90, 81.0, [900, 150], [3], 40),
        (190, 82.0, [900, 120, 3000], [3, 22], 100)],
    "a gap too wide": [
        (0, 80.0, [900, 120, 3000], [3, 12], 40), (900, 81.0, [900, 150, 3000], [3, 14], 40),
        (1100, 82.0, [900, 120, 3000], [3, 22], 200)],
    "every gap too wide": [
        (0, 80.0, [900, 120, 3000], [3, 12], 100), (900, 81.0, [900, 150, 3000], [3, 14], 40)],
    "one sounding": [(0, 80.0, [320, 60, 4200], [2.5, 16], 100)],
    "two soundings at one place": [
        (0, 80.0, [320, 60, 4200], [2.5, 16], 100), (0, 80.0, [300, 70, 3900], [2, 14], 100),
        (100, 81.0, [350, 65, 4000], [3, 18], 100)],
    # one symbol, a hundred times apart
    "a dry weathered rock beside a clay": [
        (0, 80.0, [300, 1500, 4000], [2, 18], 100), (90, 81.0, [320, 15, 4200], [2, 16], 100)],
    # bedrock fitted at 30 m under a sounding that sees 20 m
    "a layer fitted below what was seen": [
        (0, 80.0, [320, 60, 4200], [2.5, 16], 100), (90, 81.0, [300, 70, 3900], [2, 28], 40)],
    # two and three layers of weathered rock, a crust and a clay of one alone
    "several layers of one rock": [
        (0, 84.0, [1450, 310, 95, 4200], [0.9, 3.4, 13], 100), (74, 81.5, [1200, 280, 60, 3900], [1.2, 4.1, 21], 100),
        (175, 78.0, [420, 45, 52, 3600], [1.6, 6.5, 24], 100), (278, 79.2, [260, 24, 210, 1100], [1.4, 9, 12], 130),
        (360, 83.4, [350, 75, 5200], [2.4, 9.5], 100)],
    "ground of one side only": [
        (0, 80.0, [300, 1200, 12, 90, 4000], [1, 2, 12, 10], 100),
        (90, 81.0, [320, 1300, 110, 4200], [1, 2.2, 17], 100), (190, 82.0, [310, 14, 3900], [6, 24], 100),
        (280, 82.0, [1500, 4100], [24], 100), (370, 82.0, [300, 1400, 90, 14, 4000], [2, 3, 12, 9], 100)],
}


def _survey(stations) -> tuple[list, list]:
    """The soundings of a line and what each is interpreted as."""
    soundings, interps = [], []
    for k, (along, level, rho, h, longest) in enumerate(stations):
        ab2 = np.array([s for s in SPACINGS if s <= longest], float)
        site = SiteMetadata(community="Kuntolo", district="Bombali", easting=178000.0 + along,
                            northing=1000000.0, elevation_m=level)
        soundings.append(VESSounding(site=site, sounding_id=f"VES {k + 1}", ab2=ab2, mn=np.full(ab2.size, 0.5),
                                     rho_app=100.0 + 10.0 * np.arange(ab2.size)))
        interps.append(interpret_model(soundings[-1], LayeredModel(
            np.array(rho, float), np.array(h, float), sounding_id=f"VES {k + 1}", fit_error_percent=0.5)))
    return soundings, interps


def _state(stations) -> dict:
    return geoelectric_section_state(_survey(stations)[1])


def _drawn(state: dict, gap: int) -> tuple[list, list]:
    """The contacts across one gap: those joined or closed, and those open."""
    lines = [c for c in state["ground"]["contacts"] if c["gap"] == gap]
    return [c["line"] for c in lines if not c["open"]], [c["line"] for c in lines if c["open"]]


def test_the_bedrock_is_joined_to_the_bedrock():
    """Bedrock at 23, 25 and 30 m, and one thin layer more under the second
    peg. The contacts were joined by their number, which took the bedrock of
    the first to the foot of that layer at 7 m."""
    state = _state(LINES["different numbers of layers"])
    joined, left_open = _drawn(state, 0)
    assert joined == [[[0, 3], [1, 7]], [[0, 23], [1, 25]]]
    # the top of the layer only VES 2 has, beside a laterite only VES 1 has
    assert [line[-1] for line in left_open] == [[1, 1]]
    joined, left_open = _drawn(state, 1)
    # that layer closes half way to VES 3, and the bedrock runs on under it
    assert joined == [[[0, 1], [0.5, 1.5]], [[0, 7], [0.5, 1.5], [1, 2]], [[0, 25], [1, 30]]] and not left_open
    assert state["ground"]["key"][-2:] == ["Inferred contact", "Contact not traced further"]


def test_nothing_is_drawn_as_known_below_a_short_sounding():
    """The second sounding has an AB/2 of 40 m and sees 20 m. It was drawn as
    weathered rock to the 50 m of its neighbours."""
    ground = _state(LINES["a short sounding between two long ones"])["ground"]
    assert ground["resolved_m"] == [50.0, 20.0, 50.0]
    assert [(layer["top_m"], layer["bottom_m"]) for layer in ground["columns"][1]] == [(0.0, 3.0), (3.0, 20.0)]
    assert max(foot for fill in ground["fills"] for _share, _top, foot in fill["sides"]) == 20.0
    # the bedrock the long ones found is not carried on under the short one
    assert [c["line"] for c in ground["contacts"] if c["open"]] == [
        [[0, 23], [0.5, 23]], [[0.5, 25], [1, 25]]]
    assert ground["key"][-1] == "Not resolved, below the depth of investigation"
    # nor is bedrock that its own model has below what it saw
    seen, fitted = _state(LINES["a layer fitted below what was seen"])["ground"]["columns"][1][1:]
    assert (seen["bottom_m"], seen["resolved"]) == (20.0, True)
    assert (fitted["top_m"], fitted["resolved"], fitted["symbol"]) == (30.0, False, None)


def test_a_gap_is_judged_by_its_own_two_soundings():
    """Two soundings 900 m apart that see 20 m each. A third with an AB/2 of
    200 m, set out beyond them, had the first two joined."""
    line = LINES["a gap too wide"]
    with pytest.raises(ValueError, match="are 900 m apart, about 45 times the 20 m they resolve"):
        _state(line[:2])
    soundings, interps = _survey(line)
    state = geoelectric_section_state(interps)
    assert state["correlate"] == [False, True]
    assert "VES 1 to VES 2 (900 m, about 45 times the 20 m the soundings reached)" in state["note"]
    assert ground_profile_state(interps)["runs"] == [[0], [1, 2]]
    fig = apparent_resistivity_pseudosection(soundings, traverse_profile(interps))
    said = " ".join(fig.legends[0].get_title().get_text().split())
    plt.close(fig)
    assert "No colour is interpolated across VES 1 to VES 2 (900 m)" in said


@pytest.mark.parametrize("longest", [20, 40, 100, 200])
def test_a_sounding_added_elsewhere_changes_nothing_between_two(longest):
    for name in ("different numbers of layers", "a layer fitted below what was seen", "ground of one side only"):
        two = LINES[name][:2]
        more = _state([*two, (two[-1][0] + 60, 82.0, [310, 14, 90, 3900], [3, 5, 20], longest)])
        alone = _state(two)
        assert more["correlate"][0] == alone["correlate"][0]
        assert _drawn(more, 0) == _drawn(alone, 0), name
        assert [f for f in more["ground"]["fills"] if f["gap"] == 0] == alone["ground"]["fills"], name


@pytest.fixture
def drawn():
    """Draws the section of a line, and closes it when the test is done."""
    figures = []

    def draw(name):
        fig = geoelectric_section_along_traverse(_survey(LINES[name])[1])
        figures.append(fig)
        fig.canvas.draw()
        return fig, fig.axes[0]

    yield draw
    for fig in figures:
        plt.close(fig)


def _dashed(ax, colour: str = INK) -> list:
    """The dashed lines of one colour on a section, as places in metres."""
    lines = [p for p in ax.patches if isinstance(p, PathPatch) and isinstance(p.get_linestyle(), tuple)
             and to_hex(p.get_edgecolor()) == to_hex(colour)]
    return [ax.transData.inverted().transform(p.get_transform().transform(p.get_path().vertices)) for p in lines]


def test_the_figure_draws_each_contact_to_its_depths(drawn):
    """The dashes themselves, from the side of a column to the side of the
    next: 23 to 25 to 30 m for the bedrock, and never 23 to 7."""
    _fig, ax = drawn("different numbers of layers")
    from_peg_to_peg = [line for line in _dashed(ax) if np.ptp(line[:, 0]) > 40]
    assert sorted((round(line[0, 1], 1), round(line[-1, 1], 1)) for line in from_peg_to_peg) == [
        (3.0, 7.0), (7.0, 2.0), (23.0, 25.0), (25.0, 30.0)]
    # the contact nobody can follow ends in a question mark beside its column
    (mark,) = [t for t in ax.texts if t.get_text() == "?"]
    x, z = ax.transData.inverted().transform(mark.get_transform().transform(mark.get_position()))
    assert 40 < x < 80 and z < 3


def test_the_figure_shows_no_ground_below_a_short_sounding(drawn):
    """At 24 to 43 m under the second peg stands the tint of the key, between
    two columns of ground, and a red line at the 20 m where it begins."""
    fig, ax = drawn("a short sounding between two long ones")
    paper = np.asarray(fig.canvas.buffer_rgba())[::-1, :, :3]
    deep, foot = [int(ax.transData.transform((90, z))[1]) for z in (24, 43)]

    def shades(x):
        middle = int(ax.transData.transform((x, 0))[0])
        return {to_hex(shade / 255) for shade in paper[foot:deep, middle - 4:middle + 5].reshape(-1, 3)}

    assert shades(90) == {"#e9e4d8"}
    assert all(len(shades(x)) > 5 for x in (0, 190))
    (reached,) = _dashed(ax, "#B00020")
    assert np.allclose(reached[:, 1], 20.0) and 45 < reached[0, 0] < 90 < reached[1, 0] < 135
    assert "Not resolved, below the depth of investigation" in [t.get_text() for t in fig.legends[0].get_texts()]


def _depth_at(line, share: float) -> float:
    return float(np.interp(share, [at[0] for at in line], [at[1] for at in line]))


@pytest.mark.parametrize("name", [name for name in LINES if name not in (
    "every gap too wide", "one sounding", "two soundings at one place")])
def test_every_contact_is_drawn_once_and_crosses_no_other(name):
    state = _state(LINES[name])
    columns, contacts = state["ground"]["columns"], state["ground"]["contacts"]
    for gap, near in enumerate(state["correlate"]):
        lines = [c for c in contacts if c["gap"] == gap]
        assert near or not lines
        if not near:
            continue
        for side, layers in enumerate(columns[gap:gap + 2]):
            tops = [layer["top_m"] for layer in layers[1:] if layer["resolved"]]
            assert sorted(z for c in lines for share, z in c["line"] if share == side) == tops
        for (start, top), *_tip, (end, foot) in [c["line"] for c in lines]:
            # joined from peg to peg: the same rock under both ends
            if (start, end) == (0, 1):
                one, two = [next(layer["symbol"] for layer in layers if layer["top_m"] == z)
                            for layers, z in zip(columns[gap:gap + 2], (top, foot), strict=True)]
                assert (one.rock, one.weathered) == (two.rock, two.weathered)
        for one, two in combinations([c["line"] for c in lines], 2):
            both = np.linspace(max(one[0][0], two[0][0]), min(one[-1][0], two[-1][0]), 9)
            apart = [_depth_at(one, share) - _depth_at(two, share) for share in both]
            assert max(apart) <= 1e-9 or min(apart) >= -1e-9, (one, two)


# ------------------------------------------------- the browser's engine agrees

DRIVER = r"""
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const sandbox = vm.createContext({ console, structuredClone, TextEncoder, TextDecoder });
for (const f of ['gwt-data.js', 'gwt-geo.js', 'gwt-core.js']) {
  vm.runInContext(readFileSync(process.argv[2] + '/' + f, 'utf8'), sandbox, { filename: f });
}
const C = sandbox.GWT.core;
const { spacings, lines } = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(lines.map((stations) => {
  const soundings = stations.map(([along, level, , , longest], k) => {
    const ab2 = spacings.filter((s) => s <= longest);
    return { sounding_id: 'VES ' + (k + 1), array_type: 'schlumberger', ab2, mn: ab2.map(() => 0.5),
      rho_app: ab2.map((s, n) => 100 + 10 * n), flags: [],
      site: { easting: 178000 + along, northing: 1000000, elevation_m: level, utm_zone: null } };
  });
  const interps = stations.map(([, , rho, h], k) => C.interpretModel(soundings[k],
    C.layeredModel(rho, h, { sounding_id: 'VES ' + (k + 1), fit_error_percent: 0.5 })));
  const section = C.geoelectricSectionGeometry(interps, {}), profile = C.groundProfileData(interps);
  const pseudo = C.pseudosectionGeometry(soundings, C.traverseProfile(interps));
  return { section: section.reason ? { reason: section.reason } : section, profile, pseudo: pseudo.note,
    unread: C.sectionGround(interps.map((interp) => interp.model), 50) };
})));
"""


@pytest.fixture(scope="module")
def browser(tmp_path_factory):
    """What the browser's engine makes of the same lines."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed; run `node --version` to check")
    driver = tmp_path_factory.mktemp("section") / "lines.mjs"
    driver.write_text(DRIVER, encoding="utf-8")
    done = subprocess.run([node, str(driver), str(JS)], input=json.dumps(
        {"spacings": SPACINGS, "lines": list(LINES.values())}), capture_output=True, text=True, encoding="utf-8",
        check=True)
    return dict(zip(LINES, json.loads(done.stdout), strict=True))


def _same(ours, theirs, where: str) -> None:
    """Everything of ours is in theirs, and the numbers are the same numbers."""
    if isinstance(ours, LithologySymbol):
        assert asdict(ours) == theirs, where
    elif isinstance(ours, dict):
        for key, value in ours.items():
            _same(value, theirs[key], f"{where}.{key}")
    elif isinstance(ours, (list, tuple)):
        assert len(ours) == len(theirs), where
        for n, (one, two) in enumerate(zip(ours, theirs, strict=True)):
            _same(one, two, f"{where}[{n}]")
    elif isinstance(ours, float) and theirs is not None:
        assert theirs == pytest.approx(ours, rel=1e-12, abs=1e-12), where
    else:
        assert ours == theirs, where


@pytest.mark.parametrize("name", list(LINES))
def test_both_engines_draw_the_same_section(name, browser):
    _soundings, interps = _survey(LINES[name])
    theirs = browser[name]
    try:
        state = geoelectric_section_state(interps)
    except ValueError as refused:
        assert theirs["section"] == {"reason": str(refused)}
    else:
        _same({key: state[key] for key in state if key not in ("interpretations", "reach_m")}, theirs["section"], name)
    try:
        profile = ground_profile_state(interps)
    except ValueError as refused:
        # the browser says nothing of fewer than two levels
        assert theirs["profile"] is None or theirs["profile"]["reason"] == str(refused)
    else:
        assert (theirs["profile"]["reason"] or "") == profile["reason"]
        if not profile["reason"]:
            _same({key: profile[key] for key in ("runs", "open_gaps", "note")}, theirs["profile"], name)


@pytest.mark.parametrize("name", list(LINES))
def test_both_engines_join_what_nobody_read_a_rock_into(name, browser):
    models = [interp.model for interp in _survey(LINES[name])[1]]
    _same(section_ground(models, 50.0), browser[name]["unread"], name)


def test_the_browser_colours_no_gap_that_is_too_wide(browser):
    assert "No colour is interpolated across VES 1 to VES 2 (900 m)" in browser["a gap too wide"]["pseudo"]
