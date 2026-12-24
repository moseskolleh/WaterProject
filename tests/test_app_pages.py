"""The Streamlit app runs only the page on screen (PLAN.md step 1.1).

Every page used to run on every rerun and was then hidden, which kept
three things true for free: a widget kept its value because it was drawn
every time, a result that follows from another (the design from the
pumping test) was re-derived whichever page was on screen, and a file in
an uploader stayed there. These tests hold the app to all three now that
only one page runs, and check the rules in ``app/state.py`` that keep them.
"""

from __future__ import annotations

import ast
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
APP = REPO / "app"
if str(APP) not in sys.path:
    sys.path.insert(0, str(APP))


def _app_sources():
    return sorted(APP.rglob("*.py"))


def _key_prefix(node) -> str | None:
    """A widget key as written: the string, or an f-string's fixed start."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        head = node.values[0] if node.values else None
        if isinstance(head, ast.Constant):
            return head.value
        return ""
    return None


def _calls(tree, names):
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            func = node.func
            name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", None)
            if name in names:
                yield name, node


def _key_of(name, call):
    for kw in call.keywords:
        if kw.arg == "key":
            return _key_prefix(kw.value)
    if name == "kept_upload" and len(call.args) >= 2:
        return _key_prefix(call.args[1])
    return None


def test_no_button_uploader_or_editor_key_is_carried():
    """Streamlit refuses a value set on a button, an uploader or a data
    editor, so a carried key that matched one would take its page down."""
    import state

    refused = {"button", "file_uploader", "kept_upload", "data_editor",
               "download_button", "form_submit_button", "depth_spine"}
    seen = []
    for path in _app_sources():
        for name, call in _calls(ast.parse(path.read_text()), refused):
            key = _key_of(name, call)
            if key is None:
                continue
            seen.append(key)
            # an f-string's fixed start is tested with a sample suffix
            assert not state.carried(key) and not state.carried(key + "x"), (
                f"{path.name}: {name} key {key!r} matches a carried key")
    assert "run_cost" in seen and "upload_" in seen and "ho_committee" in seen


def test_the_terrain_inputs_are_carried_between_pages():
    """Streamlit drops a widget's value at the end of a run that does not
    draw it, so the source declared for an elevation model would go each
    time the Site maps page was off screen, and the next map would credit
    the tiles as their names alone say; the terrain analysis's radius and
    drainage threshold would go back to their defaults the same way. All
    four are carried as the map window is, and still go with the model
    when a project is loaded."""
    import state
    from groundwater.project_io import stale_on_load

    inputs = {"number_input", "text_input", "text_area", "selectbox", "radio",
              "checkbox", "toggle", "slider", "select_slider", "multiselect"}
    terrain = set()
    for path in _app_sources():
        for name, call in _calls(ast.parse(path.read_text()), inputs):
            key = _key_of(name, call)
            if key is not None and key.startswith("terrain_"):
                terrain.add(key)
    inputs = {"terrain_source", "terrain_source_text", "terrain_radius_km", "terrain_area_km2"}
    assert terrain == inputs
    assert all(state.carried(key) for key in terrain), terrain
    session = {"terrain_source": "other", "terrain_source_text": "viewfinderpanoramas",
               "terrain_radius_km": 5.0, "terrain_area_km2": 0.25,
               "dem_upload_kept": {"ids": [], "files": []}, "map_radius": 40,
               "terrain_result": {"figures": []}}
    assert set(state.carry_widget_values(session)) == inputs | {"map_radius"}
    assert inputs | {"terrain_result"} <= set(stale_on_load(session))


def test_a_fragment_holds_no_saved_input():
    """A fragment reruns without the sidebar, so its Save project button
    would carry a stale value of any input the project file saves."""
    from groundwater.project_io import PERSIST_PREFIXES

    widgets = {"number_input", "text_input", "text_area", "selectbox", "radio",
               "checkbox", "toggle", "slider", "select_slider", "multiselect",
               "date_input", "data_editor"}
    fragments = 0
    for path in _app_sources():
        for node in ast.walk(ast.parse(path.read_text())):
            if not isinstance(node, ast.FunctionDef):
                continue
            decorated = any(
                (isinstance(d, ast.Attribute) and d.attr == "fragment")
                or (isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "fragment")
                for d in node.decorator_list)
            if not decorated:
                continue
            fragments += 1
            for name, call in _calls(node, widgets):
                key = _key_of(name, call)
                assert key is not None, f"{path.name}:{node.name} has an unkeyed {name}"
                assert not key.startswith(PERSIST_PREFIXES), (
                    f"{path.name}:{node.name}: {key!r} is saved in the project file")
    assert fragments >= 4


def test_no_button_is_saved_in_the_project_file():
    """A button holds False between clicks, so one keyed with a saved prefix
    went into the project file, and Streamlit refuses a button's value set
    through session state: loading that file took the page down."""
    from groundwater.project_io import PERSIST_PREFIXES

    import shared

    buttons = set()
    for path in _app_sources():
        for name, call in _calls(ast.parse(path.read_text()),
                                 {"button", "download_button", "form_submit_button"}):
            key = _key_of(name, call)
            if key is not None and key.startswith(PERSIST_PREFIXES):
                buttons.add(key)
    assert buttons, "the guided start's buttons are keyed wiz_"
    assert buttons == set(shared.UNSAVED_BUTTONS)


slow = pytest.mark.slow
streamlit = pytest.importorskip("streamlit")

from streamlit.testing.v1 import AppTest  # noqa: E402

from conftest import goto  # noqa: E402

APP_FILE = str(APP / "streamlit_app.py")


@slow
def test_inputs_survive_a_visit_to_another_page(sample_data):
    """Typed on one page, still there after another page has been open, and
    so still in the project file saved from there."""
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    goto(at, "Costing & BoQ")
    at.number_input(key="cost_distance").set_value(240.0)
    at.run()
    goto(at, "Handover")
    at.text_input(key="ho_pump_type").set_value("India Mark II")
    at.run()
    goto(at, "Supervision")
    at.number_input(key="fx_dev").set_value(80.0)
    at.run()
    goto(at, "Pumping test")
    at.selectbox(key="sample_pump").select("kuntolo/kuntolo_step_test.xlsx")
    at.run()
    at.number_input(key="q_2").set_value(3.5)
    at.run()

    goto(at, "Overview")
    at.run()  # and a rerun there, the run after which a widget's value goes
    # in session state, which is what the project file is written from
    for key, value in (("cost_distance", 240.0), ("ho_pump_type", "India Mark II"),
                       ("fx_dev", 80.0), ("q_2", 3.5)):
        assert at.session_state[key] == value, key

    # back on each page, the widget shows what was typed
    goto(at, "Costing & BoQ")
    assert at.number_input(key="cost_distance").value == 240.0
    goto(at, "Pumping test")
    assert at.selectbox(key="sample_pump").value == "kuntolo/kuntolo_step_test.xlsx"
    assert at.number_input(key="q_2").value == 3.5
    steps = at.session_state["pump_analysis"].test.steps
    assert steps[1].discharge_m3_per_h == 3.5


@slow
def test_an_uploaded_file_waits_for_its_page(sample_data):
    """Streamlit forgets an uploader's file when its page is not drawn; the
    upload is kept, so coming back does not mean uploading it again."""
    csv_text = (
        "lat_deg,lon_deg,status_clean,water_source_clean\n"
        "8.8817,-12.0442,Functional,Borehole\n"
        "8.8820,-12.0450,Non-Functional,Borehole\n"
    )
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.session_state["nav"] = "Coverage gap"
    at.run()
    at.file_uploader(key="cov_csv").set_value([("wpdx.csv", csv_text.encode(), "text/csv")])
    at.run()
    assert not at.exception, at.exception

    def ranking():
        return next((t.value for t in at.dataframe if "District" in t.value.columns
                     and "Rank" in t.value.columns), None)

    assert ranking() is not None
    goto(at, "Overview")
    at.run()
    goto(at, "Coverage gap")
    for _ in range(2):  # on coming back, and on every rerun there after
        back = ranking()
        assert back is not None and len(back) == 16
        assert dict(zip(back["District"], back["Functional"], strict=True))["Bombali"] == 1
        assert any("uploaded earlier" in str(c.value) for c in at.caption)
        at.run()
    # Remove does what clearing the uploader did
    at.button(key="cov_csv_forget").click()
    at.run()
    assert ranking() is None
    at.run()
    assert ranking() is None
    # the join is cached on the export's content, not in this session
    assert "_cov_join_memo" not in at.session_state


def _kept_upload_page(app_dir):
    """A page holding one uploader kept on disk, which a test can leave and
    come back to; what the uploader hands the page goes in ``handed``."""
    import sys

    if app_dir not in sys.path:
        sys.path.insert(0, app_dir)
    import streamlit as st
    from shared import kept_upload

    if st.session_state.get("away"):
        return
    files = kept_upload("Elevation models", "dem_upload",
                        accept_multiple_files=True, on_disk=True)
    st.session_state["handed"] = [
        (type(f).__name__, f.name, str(f.path), f.size, f.getvalue()) for f in files or []]


def test_a_kept_upload_on_disk_holds_paths_not_bytes(tmp_path):
    """An elevation tile runs to 50 MB. Kept as bytes in session it was held
    twice while its uploader held it, and once more for the rest of the
    session. On disk, the session holds names and paths, each upload is
    written once, and the page reads a fresh upload and a kept one alike."""
    at = AppTest.from_function(_kept_upload_page, args=(str(APP),), default_timeout=60)
    at.session_state["workdir"] = tmp_path
    at.run()
    tile = b"II*\x00" + bytes(range(256)) * 16
    at.file_uploader(key="dem_upload").set_value([
        ("N08W013.hgt", b"\x00\x01" * 64, "application/octet-stream"),
        ("../../escape.tif", tile, "image/tiff"),
    ])
    at.run()
    assert not at.exception, at.exception

    # the session holds where the files are, not what is in them, and a
    # crafted name stays inside the upload's own folder
    folder = tmp_path / "kept" / "dem_upload"
    kept = at.session_state["dem_upload_kept"]["files"]
    assert kept == [("N08W013.hgt", str(folder / "0_N08W013.hgt")),
                    ("../../escape.tif", str(folder / "1_escape.tif"))]
    assert sorted(p.name for p in tmp_path.rglob("*") if p.is_file()) == [
        "0_N08W013.hgt", "1_escape.tif"]
    # a fresh upload is handed over as the kept one will be
    assert at.session_state["handed"] == [
        ("KeptPath", "N08W013.hgt", str(folder / "0_N08W013.hgt"), 128, b"\x00\x01" * 64),
        ("KeptPath", "../../escape.tif", str(folder / "1_escape.tif"), len(tile), tile),
    ]

    # written once: a rerun with the same files in the uploader reads the
    # file on disk rather than writing it again
    (folder / "1_escape.tif").write_bytes(b"read from disk")
    at.run()
    assert at.session_state["handed"][1][3:] == (14, b"read from disk")

    # away from the page, the uploader forgets its files; back on it, the
    # kept paths stand in for them, read from disk as before
    at.session_state["away"] = True
    at.run()
    at.session_state["away"] = False
    at.run()
    assert not at.exception, at.exception
    assert any("uploaded earlier" in str(c.value) for c in at.caption)
    assert [h[:4] for h in at.session_state["handed"]] == [
        ("KeptPath", "N08W013.hgt", str(folder / "0_N08W013.hgt"), 128),
        ("KeptPath", "../../escape.tif", str(folder / "1_escape.tif"), 14)]
    assert at.session_state["handed"][1][4] == b"read from disk"

    # Remove forgets the files as well as the paths
    at.button(key="dem_upload_forget").click()
    at.run()
    assert "dem_upload_kept" not in at.session_state
    assert not folder.exists()


@slow
def test_the_design_follows_a_pumping_test_loaded_after_it(sample_data):
    """The design page re-derived the design from the pumping test on every
    run, whichever page was on screen. A test loaded after the drilling log
    still reaches the design, and the costing, without a visit to the design
    page."""
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.session_state["nav"] = "Borehole design"
    at.run()
    at.selectbox(key="sample_log").select("dr_timbo/dr_timbo_drilling_log.xlsx")
    at.run()
    assert at.session_state["borehole_design"].pump_intake_m is None

    goto(at, "Pumping test")
    at.selectbox(key="sample_pump").select("dr_timbo/dr_timbo_constant_test.xlsx")
    at.run()
    at.number_input(key="seasonal_range").set_value(8.0)
    at.run()
    goto(at, "Costing & BoQ")

    analysis = at.session_state["pump_analysis"]
    design = at.session_state["borehole_design"]
    level = analysis.test.static_water_level_m
    assert design.static_water_level_m == pytest.approx(level, abs=0.01)
    assert at.session_state["design_swl"] == pytest.approx(level, abs=0.01)
    assert design.pump_intake_m is not None
    assert design.pump_intake_m > analysis.yield_recommendation.pump_installation_depth_m
    assert design.pump_intake_by == "seasonal"

    # and it is the design the design page draws when it is opened
    goto(at, "Borehole design")
    assert at.session_state["borehole_design"].pump_intake_m == pytest.approx(
        design.pump_intake_m)


@slow
def test_a_project_saved_on_the_guided_start_loads_there(sample_data):
    """Files saved before the buttons were left out carry wiz_next: false.
    Loading one with the guided start on screen raised Streamlit's refusal
    of a button value set through session state; it is now left out."""
    import groundwater
    from groundwater.project_io import serialize_project

    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.session_state["nav"] = "Guided start"
    at.run()
    at.text_input(key="meta_community").set_value("Kuntolo")
    at.run()
    # what Save project wrote from this page before: the inputs, and the
    # button's False with them
    assert at.session_state["wiz_next"] is False
    saved = serialize_project({"meta_community": "Kuntolo", "wiz_step": 0,
                               "wiz_next": at.session_state["wiz_next"]},
                              groundwater.__version__)
    assert b"wiz_next: false" in saved

    at.file_uploader(key="project_upload").set_value(
        ("kuntolo_project.yaml", saved, "application/x-yaml"))
    at.run()
    at.button(key="project_load").click()
    at.run()
    assert not at.exception, at.exception
    assert any("Project loaded" in str(s.value) for s in at.success)
    assert at.session_state["meta_community"] == "Kuntolo"


def test_every_field_of_the_sidebar_outlives_a_change_of_page():
    """The sidebar is drawn on every run, but a page is opened with
    st.switch_page, and the run that follows starts with no widget value at
    all. Every field typed in the sidebar has to be carried like a page's
    own inputs, or the page opens as though nothing had been typed."""
    import state

    inputs = {"number_input", "text_input", "text_area", "selectbox", "radio",
              "checkbox", "toggle", "slider", "select_slider", "multiselect"}
    keys = {_key_of(name, call) for name, call in
            _calls(ast.parse((APP / "streamlit_app.py").read_text()), inputs)}
    # the navigation's own radios, one a group, are set from ``nav`` each run
    keys.discard(None)
    assert {"meta_community", "meta_easting", "meta_zone", "org_name", "latlon_paste"} <= keys
    assert not [key for key in keys if not state.carried(key)]


def _opened_at(at, url: str):
    """The app as a browser session has it: its address names the page on
    screen. A test's own session has no address, so the app never switches
    pages in it, and what a switch loses is never lost."""
    from streamlit.navigation import page as navigation

    # calc_md5 until Streamlit renamed it
    calc_hash = getattr(navigation, "calc_hash", None) or navigation.calc_md5
    at._page_hash = calc_hash(url)
    return at


def test_the_site_details_are_there_on_the_next_page():
    """Typed in the sidebar on the Overview, the community and the position
    were gone on every page opened from it: the maps left the site out and
    the reports went out with no community on their cover."""
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    at.text_input(key="meta_community").set_value("Kuntolo")
    at.number_input(key="meta_easting").set_value(701500.0)
    at.number_input(key="meta_northing").set_value(936200.0)
    at.selectbox(key="meta_zone").select("28N")
    at.text_input(key="org_name").set_value("Water Directorate")
    _opened_at(at, "overview").run()
    assert not at.exception, at.exception
    for page, url in (("Handover", "handover"), ("Guided start", "guided-start")):
        goto(at, page)
        assert at.text_input(key="meta_community").value == "Kuntolo", page
        assert at.number_input(key="meta_easting").value == 701500.0, page
        assert at.selectbox(key="meta_zone").value == "28N", page
        assert at.text_input(key="org_name").value == "Water Directorate", page
        assert any("gw-project-name" in str(m.value) and "Kuntolo" in str(m.value)
                   for m in at.markdown), page
        _opened_at(at, url)


def test_a_project_opened_after_another_starts_from_a_clean_slate():
    """A project file leaves out what is empty: a village saved without a
    position took the last village's, with its maps, its district and its
    chiefdom. And a box on screen goes on showing what was typed in it, and
    sends that back with the next thing typed, so forgetting it is not
    enough: the sidebar's boxes are emptied, and the page's go with the page."""
    import groundwater
    import shared
    from groundwater.project_io import serialize_project

    inputs = {"number_input", "text_input", "text_area", "selectbox", "radio"}
    site = {key for name, call in _calls(ast.parse((APP / "streamlit_app.py").read_text()), inputs)
            if (key := _key_of(name, call)) and key.startswith(("meta_", "latlon_"))}
    assert site == {*shared.BLANK_SITE, "meta_zone"}

    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    at.text_input(key="meta_community").set_value("First Village")
    at.text_input(key="meta_client").set_value("First Client")
    at.selectbox(key="meta_zone").select("28N")
    at.number_input(key="meta_easting").set_value(708958.0)
    at.number_input(key="meta_northing").set_value(923456.0)
    at.run()
    assert at.session_state["meta_district"] == "Western Area Rural"
    goto(at, "Costing & BoQ")
    at.number_input(key="cost_distance").set_value(88.0)
    at.number_input(key="cost_overburden").set_value(12.0)
    at.run()

    saved = serialize_project({"meta_community": "Second Village", "meta_district": "Port Loko"},
                              groundwater.__version__)
    at.file_uploader(key="project_upload").set_value(("second.yaml", saved, "application/x-yaml"))
    at.run()
    at.button(key="project_load").click()
    at.run()
    assert not at.exception, at.exception
    assert at.session_state["nav"] == "Overview"
    assert {key: at.session_state[key] for key in shared.BLANK_SITE} == {
        **shared.BLANK_SITE, "meta_community": "Second Village", "meta_district": "Port Loko"}
    goto(at, "Costing & BoQ")
    assert at.number_input(key="cost_distance").value == shared.COSTING_DEFAULTS["cost_distance"]
    assert at.number_input(key="cost_overburden").value == 0.0


def test_a_loaded_project_opens_on_the_pages_that_made_it(sample_data):
    """The Overview listed the design, the test and the sample of a loaded
    project, while the pages that show them stood empty and asked for the
    workbook the project file carries: no report could be built again
    without it."""
    import groundwater
    from groundwater.project_io import serialize_project

    held = {f"src_{role}": {"sample": f"dr_timbo/dr_timbo_{name}.xlsx"} for role, name in
            (("log", "drilling_log"), ("pump", "constant_test"), ("wq", "water_quality"))}
    saved = serialize_project({"meta_community": "Kissy", "q_1": 1.25, **held}, groundwater.__version__)
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    at.file_uploader(key="project_upload").set_value(("kissy.yaml", saved, "application/x-yaml"))
    at.run()
    at.button(key="project_load").click()
    at.run()
    assert not at.exception, at.exception

    for page, button, name in (("Borehole design", "build_completion_report", "dr_timbo_drilling_log.xlsx"),
                               ("Pumping test", "build_pump_report", "dr_timbo_constant_test.xlsx"),
                               ("Water quality", "build_wq_report", "dr_timbo_water_quality.xlsx")):
        goto(at, page)
        assert any(f"Using {name}, from the project loaded" in str(c.value) for c in at.caption), page
        assert button in [b.key for b in at.button], page
    # a discharge typed for this test and saved with it is not taken for one
    # left over from another borehole's sheet
    assert at.session_state["q_1"] == 1.25

    # the file can be let go, and the page asks for another
    at.button(key="project_file_wq_forget").click()
    at.run()
    assert not at.exception, at.exception
    assert "build_wq_report" not in [b.key for b in at.button]
    assert "sample_wq" in [box.key for box in at.selectbox]


def _samples_project() -> bytes:
    """A project file with the Dr Timbo log, test and sample in it."""
    import groundwater
    from groundwater.project_io import serialize_project

    return serialize_project({f"src_{role}": {"sample": f"dr_timbo/dr_timbo_{name}.xlsx"} for role, name in
                              (("log", "drilling_log"), ("pump", "constant_test"), ("wq", "water_quality"))},
                             groundwater.__version__)


def _saves(monkeypatch) -> list[dict]:
    """The data files in what Save project holds, one entry a run."""
    import shared
    import yaml

    build, saved = shared.serialize_project, []

    def keep(*args):
        saved.append(yaml.safe_load(build(*args)).get("sources") or {})
        return build(*args)

    monkeypatch.setattr(shared, "serialize_project", keep)
    return saved


@pytest.mark.parametrize(("page", "role", "file", "result"), [
    ("Borehole design", "log", "dr_timbo_drilling_log", "drilling_log"),
    ("Pumping test", "pump", "dr_timbo_constant_test", "pump_analysis"),
    ("Water quality", "wq", "dr_timbo_water_quality", "wq_assessment"),
])
def test_a_file_that_cannot_be_read_takes_no_others_place(sample_data, monkeypatch, page, role, file, result):
    """Every page went on with the last file's results, and the project was
    saved with the file that gave none: opened again, it had no log, no
    design and no report."""
    saved = _saves(monkeypatch)
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    goto(at, page)
    good = (sample_data / "dr_timbo" / f"{file}.xlsx").read_bytes()
    at.file_uploader(key=f"upload_{role}").set_value(("good.xlsx", good, "application/octet-stream"))
    at.run()
    used = "Using good.xlsx, uploaded earlier in this session"
    for name, wrong in (("notes.xlsx", b"no workbook"), ("empty.xlsx", b""), ("good.xlsx", good[:500])):
        at.file_uploader(key=f"upload_{role}").set_value((name, wrong, "application/octet-stream"))
        at.run()
        assert not at.exception, at.exception
        assert any(str(e.value).startswith(f"Could not read {name}") for e in at.error), name
        # the page names the file it goes on with, and shows what it gives
        assert [c.value for c in at.caption if str(c.value).startswith(used)], name
        assert at.session_state[result] is not None and saved[-1][role]["name"] == "good.xlsx"
        assert at.session_state[f"src_{role}"]["bytes"] == good, name
    # on another page and back, the wrong file is forgotten and the right one is not
    goto(at, "Overview")
    goto(at, page)
    assert not [e for e in at.error if "Could not read" in str(e.value)]
    assert [c.value for c in at.caption if str(c.value).startswith(used)]


def test_a_file_let_go_leaves_the_project(sample_data, monkeypatch):
    """Remove emptied the page it stands on and nothing else: the Overview,
    the Depth Spine, the bill, the handover and the saved project went on
    with the file, and there was no way to take one out of a project."""
    from groundwater.depth_spine.kept import hole_key

    saved = _saves(monkeypatch)
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    at.file_uploader(key="project_upload").set_value(("timbo.yaml", _samples_project(), "application/x-yaml"))
    at.run()
    at.button(key="project_load").click()
    at.run()
    assert not at.exception, at.exception
    assert sorted(saved[-1]) == ["log", "pump", "wq"]
    log = at.session_state["drilling_log"]
    # what is typed and placed for the hole, whose level the test gives
    goto(at, "Costing & BoQ")
    at.number_input(key="cost_overburden").set_value(22.0)
    at.run()
    goto(at, "Depth Spine")
    at.session_state[f"spine_workspace {hole_key(log)}"] = {"id": "1-1", "ledger": {}, "screens": [[27.0, 33.0]]}
    at.run()
    assert at.session_state["borehole_design"].static_water_level_m == 9.44

    def let_go(page: str, role: str) -> None:
        goto(at, page)
        at.button(key=f"project_file_{role}_forget").click()
        at.run()
        assert not at.exception, at.exception
        assert f"src_{role}" not in at.session_state and role not in saved[-1]

    let_go("Water quality", "wq")
    assert "wq_assessment" not in at.session_state
    assert "No water quality analysis" in at.session_state["borehole_design"].rising_main["statement"]
    # the level was the test's, and nobody typed it
    let_go("Pumping test", "pump")
    assert "pump_analysis" not in at.session_state
    assert at.session_state["design_swl"] == 0.0
    assert at.session_state["borehole_design"].static_water_level_m is None
    let_go("Borehole design", "log")
    assert saved[-1] == {}
    assert "drilling_log" not in at.session_state and "borehole_design" not in at.session_state
    assert at.session_state["cost_overburden"] == 0.0
    goto(at, "Depth Spine")
    assert at.button(key="spine_goto_design")

    # uploaded and taken out of its box again, and a sample unpicked
    goto(at, "Borehole design")
    blob = (sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx").read_bytes()
    at.file_uploader(key="upload_log").set_value(("timbo.xlsx", blob, "application/octet-stream"))
    at.run()
    # the hole has back what was typed and placed for it
    assert at.session_state["cost_overburden"] == 22.0
    assert at.session_state["borehole_design"].placed_by == "analyst"
    at.file_uploader(key="upload_log").set_value(None)
    at.run()
    assert not at.exception, at.exception
    assert saved[-1] == {} and "drilling_log" not in at.session_state
    nothing = at.selectbox(key="sample_log").options[0]
    for pick, left in (("dr_timbo/dr_timbo_drilling_log.xlsx", ["log"]), (nothing, [])):
        at.selectbox(key="sample_log").select(pick)
        at.run()
        assert not at.exception, at.exception
        assert sorted(saved[-1]) == left


def test_the_pumping_page_goes_on_when_the_sheet_gives_no_reading(unread_sheets):
    """The page ended in a traceback where the results stood, because the
    figure had no level to set its axis by."""
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    goto(at, "Pumping test")
    for sheet in unread_sheets.values():
        at.file_uploader(key="upload_pump").set_value([(sheet.name, sheet.read_bytes(), "application/octet-stream")])
        at.run()
        assert not at.exception, at.exception
        assert not at.session_state["pump_analysis"].test.steps
        assert {"Results", "Through the year", "Field kit"} <= {str(s.value) for s in at.subheader}


def test_a_data_check_is_said_in_words():
    """The page showed the machine-readable code in front of every check
    ("[WARNING] thin_annulus: ..."), and a sentence with two amounts in it
    lost its dollar signs, which Streamlit reads as mathematics."""
    from groundwater.models import DataFlag
    from shared import flag_text

    assert flag_text(DataFlag("warning", "thin_annulus", "Too thin for gravel.")) == "Too thin for gravel."
    assert flag_text(DataFlag("info", "x", "Check it.", "step 3")) == "Step 3: Check it."
    assert flag_text(DataFlag("info", "x", "$5 of $9.")) == "\\$5 of \\$9."


def test_a_file_that_is_no_project_leaves_the_one_in_hand():
    """A project of the browser app keeps its state in a form of its own. Put
    in the box under a name it takes, it was "Project loaded." and an empty
    project, and the log, the test and all that was typed were gone."""
    import json

    browser = json.dumps({"format": "groundwater-toolkit-project", "schema": 4, "summary": {"community": "Rokel"},
                          "state": {"nav": "overview", "site": {"community": "Rokel"}, "sources": {}}}).encode()
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()

    def load(blob: bytes) -> None:
        at.file_uploader(key="project_upload").set_value(("project.yaml", blob, "application/x-yaml"))
        at.run()
        at.button(key="project_load").click()
        at.run()
        assert not at.exception, at.exception

    load(_samples_project())
    assert "Project loaded." in [e.value for e in at.success]
    for wrong in (browser, b"", b"just text", b"- a\n- b\n", b"state: [1, 2"):
        load(wrong)
        assert not at.success and any("the project in hand is as it was" in e.value for e in at.error), wrong
        assert at.session_state["drilling_log"].borehole_ref == "BH-1", wrong
        assert at.session_state["pump_analysis"].test.borehole_ref == "BH-1", wrong
    # and one with nothing typed in it is a project, and starts clean
    load(b"state: {}\n")
    assert "Project loaded." in [e.value for e in at.success] and "drilling_log" not in at.session_state


def test_the_discharges_typed_stay_with_their_pumping_test(sample_data):
    """With another borehole's sheet loaded the boxes went on showing what was
    typed for the last one. They sent it back with the next discharge typed,
    and the second borehole was analysed at the discharges of the first. And a
    wrong sheet cost everything typed."""
    import io

    import openpyxl

    first = (sample_data / "kuntolo" / "kuntolo_step_test.xlsx").read_bytes()
    book = openpyxl.load_workbook(io.BytesIO(first))
    book.active["B2"], book.active["B5"] = "Rokel", "RKL-02"
    out = io.BytesIO()
    book.save(out)
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    goto(at, "Pumping test")

    def load(blob: bytes) -> list:
        at.file_uploader(key="upload_pump").set_value(("test.xlsx", blob, "application/octet-stream"))
        at.run()
        assert not at.exception, at.exception
        return [at.session_state[f"q_{step}"] for step in (1, 2, 3)]

    def pumped() -> list:
        return [step.discharge_m3_per_h for step in at.session_state["pump_analysis"].test.steps]

    assert load(first) == [0.0, 0.0, 0.0]
    for step, value in ((1, 1.5), (2, 2.5), (3, 3.5)):
        at.number_input(key=f"q_{step}").set_value(value)
    at.run()
    assert pumped() == [1.5, 2.5, 3.5]
    # given 0, and not only forgotten: a box shows what it was last given
    assert load(out.getvalue()) == [0.0, 0.0, 0.0]
    at.number_input(key="q_1").set_value(0.7)
    at.run()
    assert pumped() == [0.7, None, None]
    assert load(first) == [1.5, 2.5, 3.5] and pumped() == [1.5, 2.5, 3.5]


def test_what_somebody_typed_is_shown_as_they_typed_it():
    """A name with stars around it was set in slanted letters without them on
    the Overview, above the maps, in the contract's table and beside the
    signatures, and one with brackets in it became a link."""
    import shared
    from groundwater.depth_spine.kept import hole_key

    typed = "Kënema *New* [x](y) <b>Tik</b> _to_ & $5"
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    for key in ("meta_community", "meta_client", "meta_contractor"):
        at.session_state[key] = typed
    at.session_state["meta_easting"], at.session_state["meta_northing"] = 708958.0, 923456.0
    goto(at, "Borehole design")
    at.selectbox(key="sample_log").select("dr_timbo/dr_timbo_drilling_log.xlsx")
    at.run()
    at.session_state["spine_kept"] = {hole_key(at.session_state["drilling_log"]): {"decisions": {"costing": {
        "stage": "costing", "status": "overridden", "value": "US$ 9,000", "recommended": "US$ 9,500",
        "reason": typed, "signatory": typed, "at": "2026-01-15 09:30", "clean": True}}}}
    goto(at, "Costing & BoQ")
    at.button(key="run_cost").click()
    at.run()
    goto(at, "Procurement")
    at.button(key="proc_award").click()
    at.run()
    for page, times in (("Overview", 1), ("Site maps", 1), ("Water points", 1), ("Procurement", 2),
                        ("Depth Spine", 2)):
        goto(at, page)
        assert not at.exception, at.exception
        said = [str(e.value) for e in (*at.markdown, *at.caption, *at.info, *at.warning, *at.success)
                if not getattr(e, "allow_html", False)]
        said += [str(cell) for table in at.table for cell in table.value.to_numpy().ravel()]
        named = [text for text in said if "nema" in text]
        assert len(named) == times, (page, named)
        assert all(shared.as_typed(typed) in text for text in named), (page, named)
    assert shared.as_typed(typed) == r"Kënema \*New\* \[x\](y) \<b\>Tik\</b\> \_to\_ & \$5"
    assert shared.as_typed("dr_timbo_log.xlsx") == "dr_timbo_log.xlsx"


def test_the_certificate_says_what_is_due():
    """"$0 due on work valued at $0" was shown as mathematics, without its
    dollar signs, and the amount due was the last of fourteen rows in a
    table that showed ten."""
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    goto(at, "Costing & BoQ")
    at.button(key="run_cost").click()
    at.run()
    goto(at, "Procurement")
    at.button(key="proc_award").click()
    at.run()
    assert not at.exception, at.exception
    said = [str(s.value) for s in at.success]
    assert any(s.startswith("Certificate 1: \\$0 due on work valued at \\$0") for s in said), said
    rows = [str(v) for table in at.table for v in table.value.to_numpy().ravel()]
    assert "Contract sum" in rows and any(r.lower().startswith(("due", "amount due", "payable")) for r in rows), rows


class _Typist:
    """Types in a page's tables as the browser does: a table on screen sends
    all that was typed in it since it was drawn, under its own identity, and
    a table drawn anew starts with nothing typed."""

    def __init__(self, at):
        self.at, self.typed = at, {}

    def ids(self) -> list[str]:
        return [table.proto.id for table in self.at.dataframe if table.proto.id]

    def type(self, table: int, row: int, column: str, value) -> None:
        import json

        drawn = self.ids()
        self.typed = {key: held for key, held in self.typed.items() if key in drawn}
        self.typed.setdefault(drawn[table], {}).setdefault(str(row), {})[column] = value
        states = self.at._tree.get_widget_states()
        for key, rows in self.typed.items():
            states.widgets.add(id=key, string_value=json.dumps(
                {"edited_rows": rows, "added_rows": [], "deleted_rows": []}))
        self.at._run(states)
        assert not self.at.exception, self.at.exception


def test_the_contracts_tables_keep_what_is_typed_in_them(sample_data):
    """Every second cell typed for a variation order was lost: the table was
    given its own rows back, which made it another table. And a contract
    awarded again after the design had changed was measured against the
    quantities of the first: a line new in it could not be measured at all."""
    at = AppTest.from_file(APP_FILE, default_timeout=600)
    at.run()
    goto(at, "Borehole design")
    at.selectbox(key="sample_log").select("dr_timbo/dr_timbo_drilling_log.xlsx")
    at.run()

    def award():
        goto(at, "Costing & BoQ")
        at.button(key="run_cost").click()
        at.run()
        goto(at, "Procurement")
        at.button(key="proc_award").click()
        at.run()
        assert not at.exception, at.exception
        lines = {line["code"]: line["quantity"] for line in at.session_state["proc_contract_lines"]}
        rows = at.session_state["proc_measured"]
        assert {row["Code"]: row["Contract"] for row in rows} == lines
        return [row["Code"] for row in rows]

    def measured() -> dict:
        return {row["Code"]: row["Measured to date"] for row in at.session_state["proc_measured"]
                if row["Measured to date"]}

    codes = award()
    typist = _Typist(at)
    screen = codes.index("CAS2")
    for row, value in ((screen, 19.0), (screen + 1, 4.0), (screen, 18.0)):
        typist.type(0, row, "Measured to date", value)
    assert measured() == {"CAS2": 18.0, codes[screen + 1]: 4.0}
    order = {"Ref": "VO-1", "Date": "2026-01-02", "Code": "CAS2", "Quantity change": 3.0,
             "New rate (USD)": 25.0, "Reason": "Water deeper", "Authorised by": "A. Kamara"}
    for column, value in order.items():
        typist.type(1, 0, column, value)
    assert at.session_state["proc_variations"] == [order]
    # and after a visit to another page, where the tables are drawn anew
    goto(at, "Overview")
    goto(at, "Procurement")
    typist.type(1, 0, "Reason", "Deeper water")
    typist.type(1, 0, "Quantity change", 2.0)
    assert at.session_state["proc_variations"] == [{**order, "Reason": "Deeper water", "Quantity change": 2.0}]
    typist.type(0, screen, "Measured to date", 19.0)

    # the water is found to be aggressive: the bill has a line for the rising main
    goto(at, "Pumping test")
    at.selectbox(key="sample_pump").select("dr_timbo/dr_timbo_constant_test.xlsx")
    at.run()
    goto(at, "Water quality")
    at.selectbox(key="sample_wq").select("dr_timbo/dr_timbo_water_quality.xlsx")
    at.run()
    after = award()
    assert set(after) - set(codes) == {"RSM1"}
    # what was measured is on the line it was measured on, and stays
    assert measured() == {"CAS2": 19.0, codes[screen + 1]: 4.0}
    typist.type(0, after.index("RSM1"), "Measured to date", 54.0)
    assert measured() == {"CAS2": 19.0, codes[screen + 1]: 4.0, "RSM1": 54.0}
