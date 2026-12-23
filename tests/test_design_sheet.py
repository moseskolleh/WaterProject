"""The borehole design sheet and the geological symbols it is drawn with.

The sheet is a list of shapes with roles (groundwater/design/sheet.py), so
what the drawing says can be asked of it: that the cement is outside the
casing, that the slots are in the screens, that no gravel is drawn where the
design has none, that no label meets another or is struck by a line.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from dataclasses import asdict, replace
from pathlib import Path

import pytest

from groundwater.design import design_borehole, drawn_bands, lithology_bands, lithology_symbol
from groundwater.design.patterns import ground_colours, mix, pattern, pattern_keys, pattern_table
from groundwater.design.sheet import REPORT_FACE, design_sheet, pump_kind, stack_blocks, wrap_text
from groundwater.ingestion import read_drilling_workbook
from groundwater.models import DrillingLog, LithologyInterval, SiteMetadata


REPO = Path(__file__).resolve().parents[1]


def _log(rows, strikes=(), **kw) -> DrillingLog:
    return DrillingLog(
        site=SiteMetadata(community="Test"), borehole_ref="BH-T", total_depth_m=float(rows[-1][1]),
        intervals=[LithologyInterval(top_m=a, bottom_m=b, description=text) for a, b, text in rows],
        water_strikes_m=list(strikes), **kw,
    )


SHALLOW = [
    (0, 1.5, "Dark brown topsoil"), (1.5, 4, "Lateritic gravel, hard"),
    (4, 9, "Mottled reddish and white sandy clay"), (9, 14, "Silt, grey, soft"),
    (14, 20, "Weathered gneiss, brown"), (20, 24, "Banded gneiss, fracture zone 21-22 m"),
    (24, 30, "Dolerite, dark, hard"),
]


@pytest.fixture(scope="module")
def cases(sample_data):
    """The designs the sheet has to hold together for."""
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    timbo = design_borehole(log=log, static_water_level_m=9.4, pump_intake_m=44.0)
    shallow_log = _log(SHALLOW, strikes=[12.0, 21.5])
    shallow = design_borehole(log=shallow_log, static_water_level_m=6.25)
    crowded_log = _log(
        [(i, i + 1, f"Light colour granite with quartz veins, slightly weathered, row {i}") for i in range(40)],
        strikes=[11.0, 11.5, 12.0, 30.0])
    return {
        "timbo": (timbo, log, {}),
        "gravel": (
            replace(timbo, borehole_diameter_in=8.5, annular_fill="gravel pack", as_built=True,
                    annular_fill_material="2-4 mm rounded siliceous gravel"),
            log,
            {"pump_type": "Solar submersible", "pumping_level_m": 31.2,
             "title": "As-built borehole record - Dr Timbo's Residence, Makeni (DTR-BH-01)",
             "header_pairs": [("Client", "Dr Timbo's Residence, Makeni"),
                              ("Contractor", "A Very Long Drilling Contractor Company (SL) Limited"),
                              ("Method", "Down-the-hole hammer"), ("Status", "Completed and handed over")]}),
        "capped": (replace(shallow, rising_main=None, annular_fill="formation stabiliser",
                           annular_fill_material="1-2 mm graded sand"), shallow_log, {}),
        "no_log": (design_borehole(log=None, total_depth_m=60, screens_m=[(36, 54)],
                                   static_water_level_m=7.5, pump_intake_m=33), None, {}),
        "crowded": (design_borehole(log=crowded_log, static_water_level_m=11.2), crowded_log, {}),
    }


CASES = ["timbo", "gravel", "capped", "no_log", "crowded"]


def _sheet(case, **kw):
    design, log, options = case
    return design_sheet(design, log, **{**options, **kw})


def _items(sheet, *roles):
    return [item for item in sheet["items"] if item["role"] in roles]


def _xs(items):
    return [x for item in items for x, _ in item["points"]]


# ------------------------------------------------------------- the sheet


@pytest.mark.parametrize("name", CASES)
def test_no_cement_backfill_or_gravel_lies_inside_the_casing(cases, name):
    """The grout used to be hatched across the whole hole, so above the water
    level the casing was drawn full of cement."""
    sheet = _sheet(cases[name])
    walls = _items(sheet, "casing", "screen", "sump")
    centre = (min(_xs(walls)) + max(_xs(walls))) / 2
    outside = max(_xs(walls)) - centre
    fills = _items(sheet, "grout", "backfill", "gravel_pack", "stabiliser", "open_annulus")
    assert fills
    for item in fills:
        nearest = min(abs(x - centre) for x, _ in item["points"])
        assert nearest >= outside - 0.02, f"{item['role']} reaches inside the casing"
        assert all(x < centre for x, _ in item["points"]) or all(x > centre for x, _ in item["points"])


@pytest.mark.parametrize("name", CASES)
def test_the_slots_are_in_the_screens_and_nowhere_else(cases, name):
    design = cases[name][0]
    sheet = _sheet(cases[name])
    screens = [(min(y for _, y in item["points"]), max(y for _, y in item["points"]))
               for item in _items(sheet, "screen")]
    slots = _items(sheet, "slot")
    assert len(screens) == 2 * len(design.screens) and slots
    for item in slots:
        y = item["points"][0][1]
        assert any(top <= y <= base for top, base in screens)
    # and every screen has slots to see
    for top, base in screens:
        assert sum(1 for item in slots if top <= item["points"][0][1] <= base) >= 3


@pytest.mark.parametrize("name, pack", [
    ("timbo", None), ("no_log", None), ("gravel", "gravel_pack"), ("capped", "stabiliser")])
def test_gravel_is_drawn_and_keyed_only_where_the_design_has_it(cases, name, pack):
    sheet = _sheet(cases[name])
    drawn = {item["pattern"] for item in sheet["items"] if item["shape"] == "fill"}
    assert drawn & {"gravel_pack", "stabiliser"} == ({pack} if pack else set())
    words = " ".join(item["text"] for item in _items(sheet, "label", "key"))
    assert ("no gravel pack (formation)" in words) == (pack is None)


def test_the_key_lists_what_is_drawn_and_nothing_else(cases):
    for name in CASES:
        sheet = _sheet(cases[name])
        body = {item["pattern"] for item in sheet["items"]
                if item["shape"] == "fill" and item["role"] not in ("key_swatch", "apron", "plinth")}
        keyed = [item["pattern"] for item in sheet["items"]
                 if item["shape"] == "fill" and item["role"] == "key_swatch"]
        assert set(keyed) == body and len(keyed) == len(set(keyed)), name
        words = [item["text"] for item in _items(sheet, "key")]
        assert len(words) == len(set(words))
        assert ("water strike" in words) == bool(cases[name][0].water_strikes_m)
        assert ("sump and end cap" in words) == any(s.kind == "sump" for s in cases[name][0].segments)


def test_the_headworks_are_the_pump_the_record_names(cases):
    design, log, _ = cases["timbo"]
    assert pump_kind(design) == "handpump"  # its rising main is a handpump line's
    assert pump_kind(design, "Solar submersible") == "submersible"
    assert pump_kind(replace(design, rising_main=None)) == ""
    assert pump_kind(replace(design, rising_main=None), "India Mark II") == "handpump"
    roles = {item["role"] for item in _sheet(cases["timbo"])["items"]}
    assert "handpump" in roles and "well_cap" not in roles and "rod" in roles
    roles = {item["role"] for item in _sheet(cases["gravel"])["items"]}
    assert "handpump" not in roles and "well_cap" in roles and "cable" in roles
    # a pump at no known depth is not drawn at a guessed one
    capped = {item["role"] for item in _sheet(cases["capped"])["items"]}
    assert not capped & {"handpump", "pump", "rising_main", "rod"}


def test_a_pumping_level_is_drawn_only_where_a_test_gives_one(cases):
    assert not _items(_sheet(cases["timbo"]), "pumping")
    sheet = _sheet(cases["gravel"])
    assert _items(sheet, "pumping")
    assert "31.20 m" in [item["text"] for item in _items(sheet, "level")]


def test_the_water_stands_in_the_casing_below_its_level(cases):
    design = cases["timbo"][0]
    sheet = _sheet(cases["timbo"])
    (water,) = _items(sheet, "water")
    (hole,) = _items(sheet, "hole")
    ground = sheet["ground"]
    bottom = max(y for _, y in hole["points"])
    top = min(y for _, y in water["points"])
    assert (top - ground) / (bottom - ground) == pytest.approx(9.4 / design.total_depth_m, abs=1e-3)
    dry = _sheet((replace(design, static_water_level_m=None), cases["timbo"][1], {}))
    assert not _items(dry, "water", "swl")


def _overlaps(a, b, slack=0.0):
    return (a[0] < b[2] - slack and b[0] < a[2] - slack and a[1] < b[3] - slack and b[1] < a[3] - slack)


def _crosses(box, p, q):
    """Whether the segment ``p``-``q`` passes through ``box`` (Liang-Barsky)."""
    t0, t1 = 0.0, 1.0
    for d, lo, hi, start in ((q[0] - p[0], box[0], box[2], p[0]), (q[1] - p[1], box[1], box[3], p[1])):
        if abs(d) < 1e-9:
            if not lo < start < hi:
                return False
            continue
        a, b = sorted(((lo - start) / d, (hi - start) / d))
        t0, t1 = max(t0, a), min(t1, b)
        if t0 >= t1:
            return False
    return True


@pytest.mark.parametrize("name", CASES)
def test_no_label_meets_another_or_is_struck_by_a_line(cases, name):
    """Measured on the drawing itself, in the face the reports are set in."""
    import matplotlib.pyplot as plt

    from groundwater.design.drawing import draw_borehole_design

    design, log, options = cases[name]
    figure = draw_borehole_design(design, log, **options)
    try:
        ax = figure.axes[0]
        renderer = figure.canvas.get_renderer()
        inverse = ax.transData.inverted()
        boxes = []
        for text in ax.texts:
            window = text.get_window_extent(renderer)
            (x0, y0), (x1, y1) = inverse.transform([(window.x0, window.y1), (window.x1, window.y0)])
            boxes.append((text.get_text(), (x0, y0, x1, y1)))
        width, height = ax.get_xlim()[1], ax.get_ylim()[0]
        for words, (x0, y0, x1, y1) in boxes:
            assert x0 > 4 and y0 > 4 and x1 < width - 4 and y1 < height - 4, f"{words!r} leaves the sheet"
        for i, (words, box) in enumerate(boxes):
            for other, other_box in boxes[i + 1:]:
                assert not _overlaps(box, other_box, 0.4), f"{words!r} meets {other!r}"
        sheet = design_sheet(design, log, face=REPORT_FACE, **options)
        lines = _items(sheet, "leader", "strike", "swl", "pumping", "dimension", "joint", "hole", "slot", "frame")
        for item in lines:
            if item["shape"] != "path":
                continue
            for p, q in zip(item["points"], item["points"][1:], strict=False):
                for words, (x0, y0, x1, y1) in boxes:
                    tight = (x0 + 0.3, y0 + 1.4, x1 - 0.3, y1 - 1.4)
                    assert not _crosses(tight, p, q), f"a {item['role']} line strikes {words!r}"
    finally:
        plt.close(figure)


def test_every_row_of_the_log_keeps_the_drillers_words(cases):
    sheet = _sheet(cases["timbo"], face=REPORT_FACE)
    said = " ".join(item["text"] for item in _items(sheet, "log"))
    for interval in cases["timbo"][1].intervals:
        assert interval.description in said


def test_a_long_header_and_a_long_name_stay_on_the_page(cases):
    design, log, options = cases["gravel"]
    pairs = [*options["header_pairs"], ("Supervisor", "Ministry of Water Resources, Makeni district office")]
    sheet = design_sheet(design, log, header_pairs=pairs, title="As-built borehole record - " + "Very Long Name " * 8)
    assert sheet["width"] == design_sheet(design, log)["width"]
    (hole,) = _items(sheet, "hole")
    assert max(y for _, y in hole["points"]) - sheet["ground"] >= 229.0


def test_the_drawing_is_the_same_file_every_time(cases, tmp_path):
    from groundwater.design.drawing import draw_borehole_design

    design, log, options = cases["gravel"]
    one = draw_borehole_design(design, log, path=tmp_path / "one.png", **options)
    two = draw_borehole_design(design, log, path=tmp_path / "two.png", **options)
    assert one.read_bytes() == two.read_bytes()


def test_a_unit_is_never_left_at_the_start_of_a_line():
    text = "Light yellow clayey laterites, wet from 12 m to 14 m"
    for width in range(40, 200, 5):
        lines = wrap_text(text, width, 6.3)
        assert " ".join(lines) == text
        assert not any(line.startswith("m ") or line == "m" for line in lines)


def test_blocks_keep_their_order_and_their_gaps():
    anchors, heights = [10, 11, 12, 60, 99], [8, 16, 8, 8, 16]
    centres = stack_blocks(anchors, heights, 2.0, 0.0, 100.0)
    edges = [(c - h / 2, c + h / 2) for c, h in zip(centres, heights, strict=True)]
    assert edges[0][0] >= 0 and edges[-1][1] <= 100
    assert all(b[0] - a[1] >= 2.0 - 1e-9 for a, b in zip(edges, edges[1:], strict=False))


# ------------------------------------------------------------- the symbols


SYMBOLS = [
    ("Reddish brown lateritic topsoil", "topsoil"),
    ("Light yellow clayey laterites", "laterite"),
    ("Clayey saprolite with weathered granite fragments", "saprolite"),
    ("Weathered light colour granite, fractured", "granite, weathered and fractured"),
    ("Light colour granite, slightly weathered", "granite"),
    ("Banded gneiss", "gneiss"), ("Mica schist, weathered", "schist, weathered"),
    ("Dolerite dyke", "dolerite or gabbro"), ("Sandstone, red", "sandstone"),
    ("Grey mudstone", "shale or mudstone"), ("Limestone, fissured", "limestone or dolomite, fractured"),
    ("Sandy clay", "sandy clay"), ("Reddish clay", "clay"), ("Silt, soft", "silt"),
    ("Coarse sand", "sand"), ("Gravel, rounded", "gravel"), ("Sand and gravel", "sand and gravel"),
    ("Weathered rock", "weathered rock"), ("Fresh basement", "basement rock"),
    ("Hard rock, unfractured", "basement rock"),
    # no rock is named, so none is drawn
    ("Fracture zone", "other material, fractured"), ("Peat", "other material"), ("", "other material"),
]

#: Words that name a rock, a state or neither, for reading in both engines.
WORDS = [words for words, _ in SYMBOLS] + [
    "Slightly weathered gneiss", "Unweathered granite", "Less weathered and fissured schist", "Sand; gravel",
    "Fractured rock", "Gabbro, coarse", "Boulders", "Laterite, clayey", "Regolith, brown", "Highly weathered basalt",
]


@pytest.mark.parametrize("words, label", SYMBOLS)
def test_the_symbol_is_the_rock_the_words_name(words, label):
    assert lithology_symbol(words).label == label


def test_a_rock_is_never_drawn_that_the_words_do_not_name():
    """The finer reading may only pick a rock whose own rule the words meet."""
    table = pattern_table()
    rules = {}
    for rows in ([table["named"]] + list(table["classes"].values())):
        for rock, words in rows:
            rules.setdefault(rock, []).append(words)
    for words in ("Fractured rock", "Hard rock", "Weathered rock", "Bedrock, fresh", "Grey material", "Boulders"):
        rock = lithology_symbol(words).rock
        assert "" in rules[rock], f"{words!r} was drawn as {rock}"
    assert table["classes"]["basement"][-1] == ["basement", ""]
    assert "limestone" not in {rock for rows in table["classes"].values() for rock, _ in rows}


def test_the_drawn_bands_have_the_edges_of_the_lithology_bands(cases):
    for name in ("timbo", "capped", "crowded"):
        intervals = cases[name][1].intervals
        classed, drawn = lithology_bands(intervals), drawn_bands(intervals)
        assert drawn[0].top_m == classed[0][0] and drawn[-1].bottom_m == classed[-1][1]
        edges = {t for t, _, _ in classed} | {b for _, b, _ in classed}
        assert {b.top_m for b in drawn} | {b.bottom_m for b in drawn} <= edges
        for band in drawn:
            for top, bottom, klass in classed:
                if band.top_m <= top and bottom <= band.bottom_m:
                    assert band.symbol.fractured == (klass.key == "fracture")
    zone = next(b for b in drawn_bands(cases["timbo"][1].intervals) if b.top_m == 49)
    assert (zone.bottom_m, zone.symbol.label) == (52, "granite, fractured")


def test_a_rock_logged_over_several_rows_is_one_body(cases):
    bands = drawn_bands(cases["timbo"][1].intervals)
    assert [(b.top_m, b.bottom_m) for b in bands if b.symbol.rock == "laterite"] == [(5, 15)]
    # and the grid of every pattern starts at ground level, so two bodies of
    # one rock drawn apart are in step
    sheet = _sheet(cases["timbo"])
    origins = {tuple(item["origin"]) for item in sheet["items"]
               if item["shape"] == "fill" and item["pattern"] == "granite" and item["role"] == "formation"}
    assert origins == {(0.0, sheet["ground"])}


def test_the_pattern_table_is_well_formed():
    table = pattern_table()
    assert len(pattern_keys()) == len(set(pattern_keys()))
    named = {rock for rock, _ in table["named"]}
    for rows in table["classes"].values():
        named |= {rock for rock, _ in rows}
        assert rows[-1][1] == "", "the last symbol of a class takes whatever is left"
    assert named <= set(pattern_keys())
    for key in pattern_keys():
        spec = pattern(key)
        for colour in (spec.ground, spec.ink, spec.light, spec.fresh, spec.stain):
            assert colour is None or re.fullmatch(r"#[0-9A-Fa-f]{6}", colour)
        w, h = spec.tile
        for mark in spec.marks:
            assert mark[0] in ("line", "dot", "oval", "area")
            assert mark[1] >= 0
            # no mark reaches past the next tile, so one ring of neighbours
            # covers every one that crosses an edge
            xs, ys = ((mark[2],), (mark[3],)) if mark[0] in ("dot", "oval") else (mark[2::2], mark[3::2])
            assert -w < min(xs) <= max(xs) < 2 * w and -h < min(ys) <= max(ys) < 2 * h, (key, mark)
    # brick is for limestone and nothing else: courses right across the tile
    # with upright joints between them
    bricks = []
    for key in pattern_keys():
        lines = [m for m in pattern(key).marks if m[0] == "line" and len(m) == 6]
        courses = {m[3] for m in lines if m[3] == m[5] and abs(m[4] - m[2]) >= pattern(key).tile[0]}
        if any(m[2] == m[4] and m[3] in courses for m in lines):
            bricks.append(key)
    assert bricks == ["limestone"]


def _grey(colour):
    r, g, b = (int(colour[i:i + 2], 16) for i in (1, 3, 5))
    return 0.299 * r + 0.587 * g + 0.114 * b


def test_every_symbol_shows_without_colour():
    for key in pattern_keys():
        spec = pattern(key)
        if spec.marks and spec.ground:
            assert abs(_grey(spec.ground) - _grey(spec.ink)) > 65, key


def test_a_weathered_profile_fades_downwards():
    top, foot = ground_colours("saprolite")
    assert top != foot
    stained, cleaner = ground_colours("granite", weathered=True)
    clean = pattern("granite").ground
    assert stained != cleaner != clean
    assert ground_colours("granite") == (clean, clean)
    assert mix("#000000", "#FFFFFF", 0.5) == "#808080"


# ------------------------------------------------------------- both engines

NODE = shutil.which("node")

DRIVER = r"""
import fs from 'node:fs';
import vm from 'node:vm';

const [root, inFile, outFile] = process.argv.slice(2);
const sandbox = vm.createContext({ console });
for (const name of ['gwt-data', 'gwt-core']) {
  vm.runInContext(fs.readFileSync(`${root}/docs/js/${name}.js`, 'utf8'), sandbox);
}
const C = sandbox.GWT.core;
const input = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const out = {
  sheets: input.sheets.map((c) => C.designSheet(c.design, c.log, c.options)),
  symbols: input.words.map((words) => {
    const symbol = C.lithologySymbol(words);
    return { ...symbol, label: C.symbolLabel(symbol) };
  }),
  bands: input.sheets.map((c) => (c.log ? C.drawnBands(c.log.intervals) : [])),
  spines: input.sheets.map((c) => (c.log
    ? C.buildSpineView({ name: 'a borehole', log: c.log }).section.drawn : [])),
  table: C.patternTable(),
};
fs.writeFileSync(outFile, JSON.stringify(out));
"""


@pytest.fixture(scope="module")
def browser(cases, tmp_path_factory):
    """What the browser's engine makes of the same designs and words."""
    if NODE is None:
        pytest.skip("node is not installed")
    work = tmp_path_factory.mktemp("sheet")
    sheets = []
    for name in CASES:
        design, log, options = cases[name]
        sheets.append({
            "design": asdict(design), "log": asdict(log) if log is not None else None,
            "options": options,
        })
    (work / "driver.mjs").write_text(DRIVER, encoding="utf-8")
    (work / "in.json").write_text(json.dumps({"sheets": sheets, "words": WORDS}, default=str), encoding="utf-8")
    subprocess.run([NODE, str(work / "driver.mjs"), str(REPO), str(work / "in.json"), str(work / "out.json")],
                   check=True, timeout=120)
    return json.loads((work / "out.json").read_text(encoding="utf-8"))


def _same(a, b, where: str) -> None:
    if isinstance(a, bool) or isinstance(b, bool) or a is None or b is None:
        assert a is b or a == b, where
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)):
        assert abs(a - b) <= 0.011, f"{where}: {a} against {b}"
    elif isinstance(a, dict):
        assert set(a) == set(b), where
        for key, value in a.items():
            _same(value, b[key], f"{where}.{key}")
    elif isinstance(a, (list, tuple)):
        assert len(a) == len(b), where
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
            _same(x, y, f"{where}[{i}]")
    else:
        assert a == b, where


def test_the_browser_lays_the_sheet_out_the_same(cases, browser):
    for name, theirs in zip(CASES, browser["sheets"], strict=True):
        ours = _sheet(cases[name])
        assert [i["role"] for i in ours["items"]] == [i["role"] for i in theirs["items"]], name
        _same(ours, theirs, name)


def test_the_browser_reads_the_same_symbols(cases, browser):
    for words, theirs in zip(WORDS, browser["symbols"], strict=True):
        symbol = lithology_symbol(words)
        assert theirs == {"rock": symbol.rock, "weathered": symbol.weathered,
                          "fractured": symbol.fractured, "label": symbol.label}, words
    for name, theirs in zip(CASES, browser["bands"], strict=True):
        log = cases[name][1]
        ours = [asdict(band) for band in drawn_bands(log.intervals)] if log is not None else []
        _same(ours, theirs, name)
    assert browser["table"] == pattern_table()


def test_the_depth_spine_is_sent_the_symbols_the_sheet_draws(cases, browser):
    """The workspace colours the hole by class; what it fills it with is the
    symbol of the rock, and both engines send the same."""
    from groundwater.depth_spine import SpineInputs, build_view

    sent = 0
    for name, theirs in zip(CASES, browser["spines"], strict=True):
        log = cases[name][1]
        if log is None:
            continue
        ours = build_view(SpineInputs(name="a borehole", log=log))["section"]["drawn"]
        assert ours == [
            {"top": b.top_m, "base": b.bottom_m, "rock": b.symbol.rock, "weathered": b.symbol.weathered,
             "fractured": b.symbol.fractured, "label": b.symbol.label}
            for b in drawn_bands(log.intervals)
        ], name
        _same(ours, theirs, name)
        sent += len(ours)
    assert sent
