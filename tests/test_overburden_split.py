"""Where the bill of quantities splits the drilling, read from the log.

The drag bit cuts the overburden and the hammer breaks the rock, at two rates
(DRL1 and DRL2 of the rate table). The browser app looked for the first row of
the drilling log that says "fresh", so the Dr Timbo hole, in granite from
25 m, was priced as 65 m of overburden and 5 m of rock; the Streamlit app read
no log and used the rule of thumb. Both now ask one function of the engine:
``overburden_thickness_m`` reads the log and ``overburden_basis`` says what
the split rests on. The browser half runs in Node, as in
test_terrain_engine_js.py.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from groundwater.costing import overburden_basis
from groundwater.costing.model import default_overburden_m
from groundwater.design import overburden_thickness_m
from groundwater.ingestion import read_drilling_workbook
from groundwater.models import LithologyInterval

JS = Path(__file__).resolve().parents[1] / "docs" / "js"


def _log(*rows: str | tuple[float, float, str], step: float = 5.0) -> list[LithologyInterval]:
    """Rows of one thickness by their words, or each with its own depths."""
    return [LithologyInterval(i * step, (i + 1) * step, row) if isinstance(row, str) else LithologyInterval(*row)
            for i, row in enumerate(rows)]


# name, the rows of the log, and what it says: (depth, whether rock is reached)
CASES = [
    ("weathered rock is overburden, as in a sounding", ["Laterite", "Clayey sand", "Weathered granite, fractured",
                                                        "Fresh granite"], (15.0, True)),
    ("rock that is only touched by the weather", ["Laterite", "Moderately weathered granite, clayey",
                                                  "Fresh granite"], (5.0, True)),
    ("clay and sand in the words of a rock", ["Topsoil", "Fresh granite with clay filled joints",
                                              "Hard granite with sand size cuttings"], (5.0, True)),
    ("highly weathered rock is still cut", ["Topsoil", "Highly weathered granite",
                                            "Slightly weathered granite"], (10.0, True)),
    ("decomposed rock is still cut", ["Decomposed granite", "Fresh gneiss"], (5.0, True)),
    ("a boulder in the soil is passed over", ["Laterite", "Granite boulder", "Sandy clay",
                                              "Fresh granite"], (15.0, True)),
    ("rock under one row of clay in the rock", ["Laterite", "Granite", "Granite", "Clay",
                                                "Granite"], (5.0, True)),
    ("a boulder logged metre by metre", [
        (0, 5, "Laterite"), (5, 6, "Granite"), (6, 7, "Granite, hard"), (7, 8, "Granite"), (8, 15, "Sandy clay"),
        (15, 40, "Fresh granite")], (15.0, True)),
    ("rock too thick for a boulder", [(0, 5, "Laterite"), (5, 11, "Granite"), (11, 14, "Clay"),
                                      (14, 40, "Granite")], (5.0, True)),
    ("a soft zone in the rock", [
        (0, 2, "Topsoil"), (2, 12, "Laterite"), (12, 30, "Fresh granite"),
        (30, 34, "Highly weathered fractured granite, water strike"), (34, 60, "Fresh granite")], (12.0, True)),
    ("a soft fracture under a little rock", [
        (0, 12, "Laterite"), (12, 15, "Hard granite"), (15, 17, "Clay filled fracture zone"),
        (17, 60, "Hard granite")], (12.0, True)),
    ("a fracture zone is rock", ["Clay", "Fracture zone"], (5.0, True)),
    ("rock from the surface", ["Fresh granite", "Fresh granite"], (0.0, True)),
    ("no rock reached", ["Laterite", "Clay", "Coarse sand"], (15.0, False)),
    ("words that say neither", ["Laterite", "Sample lost"], None),
    ("no rows", [], None),
]


@pytest.mark.parametrize(("rows", "said"), [c[1:] for c in CASES], ids=[c[0] for c in CASES])
def test_the_log_says_where_the_rock_starts(rows, said):
    assert overburden_thickness_m(_log(*rows)) == said


@pytest.mark.parametrize("rock", [
    "Gabbro", "Dolerite", "Norite", "Basalt", "Quartzite", "Gneiss", "Schist", "Phyllite", "Amphibolite",
    "Pegmatite", "Migmatite", "Sandstone", "Siltstone", "Mudstone", "Shale", "Limestone", "Fresh hard sandstone"])
def test_every_rock_of_the_country_is_rock(rock):
    """The Freetown peninsula is gabbro and the Rokel River Group sandstone
    and shale: sandstone was priced as sand and the others were not known."""
    assert overburden_thickness_m(_log("Topsoil", "Laterite", rock)) == (10.0, True)


def test_the_order_of_the_rows_does_not_matter():
    rows = _log("Laterite", "Clay", "Fresh granite")
    assert overburden_thickness_m(rows[::-1]) == overburden_thickness_m(rows) == (10.0, True)


def test_the_dr_timbo_hole_is_in_hard_granite_from_30_m(sample_data):
    """Weathered granite from 25 m, which the bit went through as fast as the
    saprolite over it, and slightly weathered granite from 30 m."""
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    assert overburden_thickness_m(log.intervals) == (30.0, True)
    depth, text = overburden_basis(log)
    assert depth == 30.0
    assert "30 m of overburden" in text and "reaches rock at 30 m" in text


#: The hole that is priced, and what its bill says: a hole deeper than its
#: log, one that stops above the rock of its log or of its sounding.
HOLES = [
    (["Clay", "Fresh granite"], None, 40.0, 5.0, "reaches rock at 5 m"),
    (["Clay", "Sand", "Fresh granite"], None, 8.0, 8.0,
     "the hole is 8 m deep and the drilling log reaches rock at 10 m"),
    (["Topsoil", "Sandy clay"], None, 60.0, 10.0, "and the rest as hard rock: the drilling log ends in loose ground"),
    (["Topsoil", "Sandy clay"], None, 10.0, 10.0, "10 m of overburden: the drilling log reaches no rock"),
    (["Topsoil", "Sandy clay"], None, 9.0, 9.0, "9 m of overburden: the drilling log reaches no rock"),
    ([], 80.0, 45.0, 45.0, "the hole is 45 m deep and the sounding ranked first puts the basement at 80 m"),
    ([], 18.0, 45.0, 18.0, "18 m of overburden and the rest as hard rock: the sounding"),
]


@pytest.mark.parametrize(("rows", "basement", "hole", "over", "said"), HOLES)
def test_no_more_of_a_hole_is_overburden_than_it_has(rows, basement, hole, over, said):
    """A 45 m hole was "priced as 80 m of overburden and the rest as hard
    rock", beside a bill for 45 m."""
    depth, text = overburden_basis(SimpleNamespace(intervals=_log(*rows)),
                                   SimpleNamespace(depth_to_basement_m=basement), hole)
    assert depth == over and said in text and f"priced as {over:g} m of overburden" in text


def test_the_log_is_read_before_the_sounding():
    sounding = SimpleNamespace(depth_to_basement_m=18.0)
    silent = SimpleNamespace(intervals=_log("Sample lost"))
    speaking = SimpleNamespace(intervals=_log("Clay", "Fresh granite"))
    loose = SimpleNamespace(intervals=_log("Clay", "Sand"))
    assert overburden_basis(speaking, sounding)[0] == 5.0
    assert "reaches no rock" in overburden_basis(loose, sounding)[1]
    # a log whose words do not say leaves the sounding to answer
    for log in (silent, None):
        depth, text = overburden_basis(log, sounding)
        assert depth == 18.0 and "sounding ranked first" in text
    # and with neither, the rule of thumb is applied where it is recorded as one
    assert overburden_basis(silent, SimpleNamespace(depth_to_basement_m=None)) is None
    assert overburden_basis() is None
    assert default_overburden_m(70.0) == 30.0


_DRIVER = r"""
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
const sandbox = vm.createContext({ console, structuredClone });
for (const f of ['gwt-data.js', 'gwt-core.js']) {
  vm.runInContext(readFileSync(process.argv[2] + '/' + f, 'utf8'), sandbox, { filename: f });
}
const C = sandbox.GWT.core;
const cases = JSON.parse(readFileSync(process.argv[3], 'utf8'));
writeFileSync(process.argv[4], JSON.stringify(cases.map(({ rows, basement, hole }) => {
  const read = C.overburdenThicknessM(rows);
  const basis = C.overburdenBasis({ intervals: rows },
    basement === null ? null : { depth_to_basement_m: basement }, hole);
  return [read ? [read.depth, read.reachesRock] : null, basis ? [basis.depth, basis.text] : null];
})));
"""


def test_both_engines_split_the_drilling_at_the_same_depth(sample_data, tmp_path):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed; run `node --version` to check")
    logs = [_log(*rows) for _, rows, _ in CASES]
    logs.append(read_drilling_workbook(
        sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx").intervals)
    cases = [(rows, basement, None) for rows in logs for basement in (None, 18.5)]
    cases += [(_log(*rows), basement, hole) for rows, basement, hole, _, _ in HOLES]
    (tmp_path / "split.mjs").write_text(_DRIVER, encoding="utf-8")
    (tmp_path / "cases.json").write_text(json.dumps([
        {"rows": [{"top_m": iv.top_m, "bottom_m": iv.bottom_m, "description": iv.description}
                  for iv in rows], "basement": basement, "hole": hole}
        for rows, basement, hole in cases]), encoding="utf-8")
    subprocess.run([node, str(tmp_path / "split.mjs"), str(JS), str(tmp_path / "cases.json"),
                    str(tmp_path / "answers.json")], check=True, timeout=120)
    browser = json.loads((tmp_path / "answers.json").read_text(encoding="utf-8"))
    for (rows, basement, hole), (read, basis) in zip(cases, browser, strict=True):
        ours = overburden_thickness_m(rows)
        assert read == (None if ours is None else list(ours)), [iv.description for iv in rows]
        ours = overburden_basis(SimpleNamespace(intervals=rows),
                                SimpleNamespace(depth_to_basement_m=basement), hole)
        assert basis == (None if ours is None else list(ours)), [iv.description for iv in rows]
