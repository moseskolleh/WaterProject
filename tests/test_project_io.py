"""Project save/load round-trip, including the WASH committee."""

import ast
from pathlib import Path

import pytest

from groundwater.project_io import (
    PERSIST_PREFIXES,
    RESET_ON_LOAD_KEYS,
    RESET_ON_LOAD_PREFIXES,
    committee_records,
    deserialize_project,
    serialize_project,
    stale_on_load,
)

APP = Path(__file__).resolve().parents[1] / "app"


def test_scalar_inputs_round_trip():
    session = {
        "meta_community": "Rokel",
        "meta_easting": 694667.0,
        "cost_depth": 50,
        "chk_1": True,
        "not_saved": "ignored",  # no persist prefix
        "ho_committee": object(),  # data_editor delta: not serialisable, skipped
    }
    updates = deserialize_project(serialize_project(session, "0.2.0"))
    assert updates["meta_community"] == "Rokel"
    assert updates["meta_easting"] == 694667.0
    assert updates["cost_depth"] == 50
    assert updates["chk_1"] is True
    assert "not_saved" not in updates
    assert "ho_committee" not in updates  # the delta object was dropped safely


def test_committee_survives_save_and_load():
    committee = [
        {"Role": "Chair", "Name": "Aminata Kamara", "Phone": "076111222"},
        {"Role": "Treasurer", "Name": "Mohamed Sesay", "Phone": "088333444"},
    ]
    session = {"meta_community": "Rokel", "ho_committee_data": committee}
    updates = deserialize_project(serialize_project(session, "0.2.0"))
    assert updates["committee"] == committee  # names no longer vanish on reload


def test_rates_overrides_round_trip():
    session = {"meta_community": "X"}
    session["rates_overrides"] = {"DRILL": 130.5}
    updates = deserialize_project(serialize_project(session, "0.2.0"))
    assert updates["rates_overrides"] == {"DRILL": 130.5}


@pytest.mark.parametrize(
    "bad", ["null", "[1, 2]", "abc", "'.nan'", ".inf"]
)
def test_unusable_rate_overrides_are_skipped_not_raised(bad):
    """A hand-edited rate must not cost the user the whole project file.

    ``float(None)`` raises TypeError, which the app's load handler does not
    catch - the user got a red traceback instead of the analyses.
    """
    raw = (
        b"groundwater_toolkit_project: '0.2.0'\n"
        b"state: {meta_community: Rokel}\n"
        b"rates_overrides:\n  DRILL: 130.5\n  BAD: " + bad.encode() + b"\n"
    )
    updates = deserialize_project(raw)
    assert updates["rates_overrides"] == {"DRILL": 130.5}
    assert updates["meta_community"] == "Rokel"


def test_committee_records_normalises_and_strips():
    rows = [{"Role": " Chair ", "Name": "A", "Phone": None}, {"Role": "", "Name": ""}]
    recs = committee_records(rows)
    assert recs[0] == {"Role": "Chair", "Name": "A", "Phone": ""}
    assert recs[1] == {"Role": "", "Name": "", "Phone": ""}


def test_sources_round_trip():
    session = {
        "meta_community": "Rokel",
        "src_ves": {"sample": "rokel/rokel_ves.xlsx"},
        "src_pump": {"name": "test.xlsx", "bytes": b"\x00\x01binary\xff"},
        "q_1": 2.5,          # a pumping discharge, now persisted
        "design_swl": 9.44,  # borehole design static water level
    }
    updates = deserialize_project(serialize_project(session, "0.2.0"))
    assert updates["sources"]["ves"] == {"sample": "rokel/rokel_ves.xlsx"}
    assert updates["sources"]["pump"]["bytes"] == b"\x00\x01binary\xff"
    assert updates["sources"]["pump"]["name"] == "test.xlsx"
    # the extra inputs the recompute needs survive as scalars
    assert updates["q_1"] == 2.5
    assert updates["design_swl"] == 9.44


def test_summary_round_trip():
    session = {
        "meta_community": "Rokel",
        "project_summary": {
            "community": "Rokel", "district": "Port Loko",
            "status": "Successful", "safe_yield_m3_per_h": 2.4,
        },
    }
    updates = deserialize_project(serialize_project(session, "0.2.0"))
    assert updates["summary"]["community"] == "Rokel"
    assert updates["summary"]["safe_yield_m3_per_h"] == 2.4


def test_screens_and_signatures_are_saved_with_the_project():
    """Moved screens and signed decisions went with the browser tab: the
    project file held neither, so the reopened project was the generated
    design again, unsigned."""
    signed = {"stage": "design", "status": "overridden", "value": "0.8 m³/h",
              "recommended": "0.39 m³/h", "reason": "A lower dry-season level.",
              "signatory": "A. Kamara", "at": "2026-01-15 09:30", "clean": False}
    kept = {"Rokel, BH-1, 60 m": {"screens": [(20.0, 30.5)], "decisions": {"design": signed}}}
    saved = serialize_project({"spine_kept": kept, "_spine_taken": "1-1"}, "0.3.0")
    assert deserialize_project(saved)["spine_kept"] == kept
    assert "_spine_taken" not in saved.decode()

    # nothing done, nothing written; and an edited file brings no nonsense
    assert "depth_spine" not in serialize_project({"spine_kept": {}}, "0.3.0").decode()
    broken = saved.decode().replace("30.5", "deep").replace("A. Kamara", "")
    assert "spine_kept" not in deserialize_project(broken.encode())

    # they are the outgoing project's, and so are the boxes that edit them;
    # the mark of the workspace's last act stays, for the workspace still
    # holds that act after the load
    stale = stale_on_load({"spine_kept": kept, "spine_workspace Rokel": {}, "_spine_taken": "1-1"})
    assert set(stale) == {"spine_kept", "spine_workspace Rokel"}


def test_the_price_signed_for_a_contract_is_saved_with_it():
    """The certificates of a contract print it, whatever is signed on the
    Depth Spine by then."""
    line = {"code": "MOB", "item": "Mobilisation", "unit": "lump sum", "quantity": 1.0, "rate_usd": 552.0}
    signed = {"stage": "costing", "status": "accepted", "value": "US$ 552", "recommended": "US$ 552",
              "detail": "Mobilisation, 1 lump sum at US$ 400.00; overheads 15%; margin 20%",
              "signatory": "A. Kamara", "at": "2026-01-15 09:30", "clean": True}

    def back(decision):
        session = {"proc_contract_lines": [line], "proc_contract_decision": decision}
        return deserialize_project(serialize_project(session, "0.3.0"))["procurement"]

    assert back(signed) == {"lines": [line], "measured": [], "variations": [], "decision": signed}
    # a price nobody signed is no decision
    for nothing in (None, "US$ 552", {**signed, "signatory": " "}):
        assert "decision" not in back(nothing)


def test_loading_clears_the_outgoing_project_including_the_uploaders():
    """A file left in a file_uploader outlives the src_ entry it produced.

    choose_input reads the uploader on the very next render and rewrites
    src_*, so the previous borehole's workbook silently replaced the loaded
    project's data - and then went into its reports and its next save.
    """
    session = {
        # the outgoing project
        "src_pump": {"sample": "dr_timbo/dr_timbo_constant_test.xlsx"},
        "upload_pump": object(),   # the widget behind it
        "sample_ves": "rokel/rokel_ves.xlsx",
        "q_1": 2.5,
        "design_swl": 9.44,
        "chk_procurement-01": "Yes",
        "chkw_procurement-01": "Yes",
        "rmk_procurement-01": "late",
        "rmkw_procurement-01": "late",
        "meta_community": "Rokel",
        # settings that belong to the user, not the project
        "org_name": "GeomentAqua",
        "nav": "Supervision",
    }
    stale = set(stale_on_load(session))
    assert "upload_pump" in stale and "sample_ves" in stale
    assert {"src_pump", "q_1", "design_swl"} <= stale
    assert {"chk_procurement-01", "chkw_procurement-01"} <= stale
    assert {"rmk_procurement-01", "rmkw_procurement-01", "meta_community"} <= stale
    # the branding and nav are not the project's to clear
    assert not ({"org_name", "nav"} & stale)


def test_the_month_of_the_test_and_the_swing_of_the_water_table_are_saved():
    """They can hang the pump deeper, and a project opened again had lost them."""
    import yaml

    saved = serialize_project({"seasonal_month": 4, "seasonal_range": 8.0}, "1")
    read = deserialize_project(saved)
    assert (read["seasonal_month"], read["seasonal_range"]) == (4, 8.0)
    # what the page's boxes do not take is left out of a file edited by hand
    payload = yaml.safe_load(saved)
    for month, swing in ((14, -2), ("April", "much"), (-1, 900), (4.5, float("nan"))):
        payload["state"].update(seasonal_month=month, seasonal_range=swing)
        read = deserialize_project(yaml.safe_dump(payload).encode())
        assert not {"seasonal_month", "seasonal_range"} & set(read), (month, swing)


def test_nothing_typed_for_the_last_project_outlives_a_load():
    """A project file leaves out what is empty. A village saved without a
    position opened at the last village's, with its maps, its district and
    its chiefdom, and nothing said so."""
    # every input a project file saves but the user's own branding...
    assert set(PERSIST_PREFIXES) - set(RESET_ON_LOAD_PREFIXES) == {"org_"}
    # ...and what a file does not save, or saves under a name of its own
    session = {
        "latlon_lat": 8.35, "latlon_paste": "8.35, -13.10", "latlon_assumed": "read as west",
        "seasonal_month": 3, "seasonal_range": 4.0,
        "design_swl_prefilled": 9.44, "hole_in_hand": "Rokel; BH-1; 60 m",
        "rates_overrides": {"DRL": 40.0}, "programme_estimate": (), "ho_committee_data": [{}],
        # an override is somebody's name in place of the missing evidence
        "_override_completion": {"pumping": {"by": "A. Bangura", "reason": "interim"}},
        "ovr_by_completion": "A. Bangura",
    }
    assert set(stale_on_load(session)) == set(session)


def test_an_elevation_model_and_its_terrain_do_not_outlive_a_project_load():
    """An elevation model is not saved in a project, and its uploader kept
    its tiles through a load: the incoming site's topographic map was then
    drawn from, and credited to, the outgoing site's tiles, and the
    outgoing site's maps stayed on its Site maps page."""
    session = {
        # the outgoing site's elevation model, as kept_upload holds it
        "dem_upload": object(),
        "dem_upload_kept": {"ids": ["f1"], "files": [("N08W013.hgt", "/tmp/kept/0_N08W013.hgt")]},
        "dem_upload_forget": False,
        # what was declared about it, and the terrain settings
        "terrain_source": "other",
        "terrain_source_text": "viewfinderpanoramas",
        "terrain_radius_km": 10.0,
        "terrain_area_km2": 0.5,
        # the maps drawn for that site, and the terrain worked out from it
        "topo_path": "/tmp/topographic_map.png",
        "terrain_result": {"figures": [("relief", "/tmp/terrain_relief.png", "/tmp/terrain_relief.svg")]},
        "topo_source": "SRTM-format tile N08W013.hgt, source not stated",
        "topo_report": {"notes": [], "notice": None},
        "profile_path": "/tmp/ground_profile.png",
        "map_paths": ["/tmp/study_area_map.png"],
        # settings that belong to the user and the session, not the project
        "map_radius": 40,
        "org_name": "GeomentAqua",
        "nav": "Site maps",
    }
    stale = set(stale_on_load(session))
    assert {"dem_upload", "dem_upload_kept", "dem_upload_forget"} <= stale
    assert {"terrain_source", "terrain_source_text", "terrain_radius_km", "terrain_area_km2"} <= stale
    assert {"topo_path", "topo_source", "topo_report", "terrain_result", "profile_path", "map_paths"} <= stale
    assert not ({"map_radius", "org_name", "nav"} & stale)


def _session_keys_written(source: str) -> set[str]:
    """The session keys a page's source assigns, as ``st.session_state["key"]``
    or ``st.session_state.key``."""
    keys = set()
    for node in ast.walk(ast.parse(source)):
        for target in node.targets if isinstance(node, ast.Assign) else []:
            if isinstance(target, ast.Subscript) and ast.unparse(target.value) == "st.session_state":
                if isinstance(target.slice, ast.Constant):
                    keys.add(target.slice.value)
            elif isinstance(target, ast.Attribute) and ast.unparse(target.value) == "st.session_state":
                keys.add(target.attr)
    return keys


def test_the_outgoing_sites_subsurface_maps_and_geolibre_file_do_not_outlive_a_project_load():
    """The Site maps page shows its subsurface maps, sections and traverse,
    and offers them and its GeoLibre file for download, from session state
    alone, and a project load left them there: the incoming site's page
    offered the outgoing site's depth-to-bedrock map and GeoLibre file as
    its own. Every result the page keeps is now dropped by a load, in both
    the lists that drop them, so a map added to the page later cannot be
    left out of one; the Portfolio page's GeoLibre file, which is of the
    pooled sites rather than of one, is kept."""
    session = {
        "subsurface_paths": ["/tmp/depth_to_bedrock_map.png"],
        "section_path": "/tmp/geoelectric_section.png",
        "pseudosection_path": "/tmp/pseudosection.png",
        "traverse": {"length_m": 300.0, "bearing_deg": 40.0},
        "geolibre_path": "/tmp/kuntolo.geolibre.json",
        "geolibre_area": "",
        "geolibre_layers": [("Survey points", 5)],
        "topo_inputs": (["f1"], ("detect", "")),
        "geolibre_portfolio": "/tmp/portfolio.geolibre.json",
    }
    stale = set(stale_on_load(session))
    assert set(session) - {"geolibre_portfolio"} <= stale
    assert "geolibre_portfolio" not in stale

    # every result the Site maps page keeps, against both lists: the one
    # stale_on_load reads and the one _load_project clears by name
    written = _session_keys_written((APP / "views" / "site_maps.py").read_text(encoding="utf-8"))
    assert {"map_paths", "subsurface_paths", "geolibre_path", "topo_inputs"} <= written
    assert written <= set(RESET_ON_LOAD_KEYS), written - set(RESET_ON_LOAD_KEYS)
    shared = ast.parse((APP / "shared.py").read_text(encoding="utf-8"))
    load = next(node for node in ast.walk(shared)
                if isinstance(node, ast.FunctionDef) and node.name == "_load_project")
    cleared = {
        item.value for node in ast.walk(load)
        if isinstance(node, ast.For) and ast.unparse(node.target) == "result_key"
        and isinstance(node.iter, ast.Tuple)
        for item in node.iter.elts if isinstance(item, ast.Constant)
    }
    assert written <= cleared, written - cleared


def test_bad_file_raises():
    with pytest.raises(ValueError):
        deserialize_project(b"not: [valid, project")
    with pytest.raises(ValueError):
        deserialize_project(b"just_a_string")


def test_the_asset_record_survives_the_round_trip():
    """The maintenance history is what a project file is worth after handover."""
    from groundwater.registry import Asset, AssetEvent, mint_asset_id
    from groundwater.models import SiteMetadata

    site = SiteMetadata(district="Bo", easting=790500.0, northing=875300.0,
                        utm_zone=28)
    asset = Asset(asset_id=mint_asset_id(site), community="Njala",
                  district="Bo", easting=790500.0, northing=875300.0,
                  utm_zone=28,
                  events=[AssetEvent("2020-01-10", "commissioned", by="M. K."),
                          AssetEvent("2023-04-02", "failure", "pump seized")])
    raw = serialize_project({"meta_community": "Njala",
                             "asset_record": asset.as_dict()}, "test")
    updates = deserialize_project(raw)
    assert updates["asset"]["asset_id"] == asset.asset_id
    assert len(updates["asset"]["events"]) == 2
    assert updates["asset"]["events"][1]["note"] == "pump seized"


def test_a_project_file_with_a_damaged_identifier_drops_the_asset():
    """A history under the wrong identifier is worse than no history."""
    raw = serialize_project(
        {"meta_community": "Njala",
         "asset_record": {"asset_id": "SL-WAR-XXXXXXX-9",
                          "events": [{"when": "2020-01-10",
                                      "kind": "commissioned"}]}},
        "test")
    assert "asset" not in deserialize_project(raw)


def test_loading_a_project_does_not_inherit_the_previous_borehole():
    """Its identifier and maintenance history belong to the outgoing project."""
    assert "asset_record" in stale_on_load({"asset_record": {"asset_id": "x"},
                                            "meta_community": "keep me"})


def test_a_hand_edited_project_file_fails_as_a_message_not_a_traceback():
    """An integer key has no startswith(); it used to escape as an
    AttributeError the app did not catch, so the operator saw a traceback
    instead of 'not a project file'."""
    import numpy as np

    from groundwater.project_io import (
        PROJECT_SCHEMA,
        deserialize_project,
        serialize_project,
    )

    assert "1" not in deserialize_project(b"state: {1: 2}\n")
    assert "meta_community" not in deserialize_project(b"state: {meta_community: [a, b]}\n")
    with pytest.raises(ValueError):
        deserialize_project(b"state: [1, 2]\n")

    future = deserialize_project(
        f"schema: {PROJECT_SCHEMA + 1}\nstate: {{meta_community: X}}\n".encode()
    )
    assert future["meta_community"] == "X"
    assert any("format" in w for w in future["warnings"])

    saved = serialize_project(
        {"meta_easting": np.float64(778000.0), "fx_rate": np.int64(23),
         "meta_community": "Rokel"}, "0.2.0",
    )
    back = deserialize_project(saved)
    assert back["meta_easting"] == 778000.0 and back["fx_rate"] == 23
    assert "warnings" not in back
    assert f"schema: {PROJECT_SCHEMA}".encode() in saved
    assert b"format: groundwater-toolkit-project" in saved


def test_the_sheets_that_went_with_their_hole_are_saved():
    """A pumping test and a water sample go with the hole they name when
    another hole's log is loaded, and are promised back with its log: a
    project saved then has them, and the discharges typed for the test."""
    session = {
        "meta_community": "Masiaka",
        "sheets_away": {("rokel", "bh-9"): {"pump": {"name": "test.xlsx", "bytes": b"PK 1"},
                                            "wq": {"sample": "dr_timbo/dr_timbo_water_quality.xlsx"}}},
        "pump_discharges": {"Rokel; BH-9; step": {"q_1": 1.5, "q_2": 0.0}},
    }
    saved = serialize_project(session, "0.3.0")
    updates = deserialize_project(saved)
    assert updates["sheets_away"] == session["sheets_away"]
    assert updates["pump_discharges"] == {"Rokel; BH-9; step": {"q_1": 1.5}}
    assert {"sheets_away", "pump_discharges"} <= set(stale_on_load(session))
    # none is a project without either key, and a damaged one is left out
    assert not {"sheets_away", "pump_discharges"} & set(deserialize_project(serialize_project({}, "0.3.0")))
    odd = saved.replace(b"UEsgMQ==", b"[]").replace(b"q_1: 1.5", b"q_1: many")
    assert odd != saved
    back = deserialize_project(odd)
    assert back["sheets_away"][("rokel", "bh-9")].keys() <= {"pump", "wq"} and "pump_discharges" not in back


def test_a_browser_app_project_file_yields_its_summary():
    """The browser app saves .gwt.json; JSON is YAML, and its summary block
    has the same schema, so the Streamlit portfolio page can pool it."""
    import json

    from groundwater.project_io import deserialize_project

    payload = {
        "format": "groundwater-toolkit-project", "version": 1,
        "saved": "2026-01-01T00:00:00Z",
        "summary": {"community": "Dr. Timbo's Residence", "district": "Bombali",
                    "status": "Successful", "total_depth_m": 62.0,
                    "verdict_schema": 2, "water_verdict": "pass"},
        "state": {"meta_community": "Dr. Timbo's Residence"},
    }
    updates = deserialize_project(json.dumps(payload).encode())
    assert updates["summary"]["community"] == "Dr. Timbo's Residence"
    assert updates["meta_community"] == "Dr. Timbo's Residence"


def test_positional_checklist_answers_are_carried_onto_stable_ids():
    """A project saved before the checklists carried ids keys its answers by
    position; loading it must land each answer on the question it answered."""
    from groundwater.supervision.checklists import legacy_item_ids, load_checklists

    items = load_checklists()
    legacy = legacy_item_ids(items)
    first_drilling = legacy["drilling-01"]
    session = {
        "chk_drilling-01": "yes",
        "rmk_drilling-01": "seen on site",
        "chk_" + items[0].item_id: "no",
        "meta_community": "Rokel",
    }
    updates = deserialize_project(serialize_project(session, "0.2.0"))
    assert updates["chk_" + first_drilling] == "yes"
    assert updates["rmk_" + first_drilling] == "seen on site"
    assert updates["chk_" + items[0].item_id] == "no"
    assert "chk_drilling-01" not in updates
    assert updates["meta_community"] == "Rokel"
