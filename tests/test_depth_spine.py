"""The Depth Spine view payload and the analyst screen override.

The workspace is a view: the browser draws what these functions decide. What
matters here is that the payload carries the toolkit's own numbers, and that
moving a screen re-derives everything downstream of it rather than only the
drawing.
"""

from __future__ import annotations

import copy
import json
from dataclasses import replace
from pathlib import Path

import pytest

from groundwater.config import Config
from groundwater.depth_spine import build_view, load
from groundwater.depth_spine.kept import (
    KEPT,
    clean_kept,
    hole_key,
    place_screens,
    placed_screens,
    signed_decisions,
    take_act,
    take_hole,
)
from groundwater.depth_spine.projects import available
from groundwater.design import design_borehole
from groundwater.ingestion import read_drilling_workbook
from groundwater.models import WaterQualityResult
from groundwater.quality.diagrams import facies_of
from groundwater.text import phrase


@pytest.fixture(scope="module")
def dr_timbo(sample_data):
    return load("dr_timbo")


def test_sample_projects_need_a_drilling_log():
    """Only projects with a logged hole can offer a section to place screens on."""
    keys = [p.key for p in available()]
    assert "dr_timbo" in keys
    assert "rokel" not in keys  # VES survey, never drilled


def test_view_is_json_serialisable(dr_timbo):
    payload = build_view(dr_timbo)
    assert json.loads(json.dumps(payload)) == payload


def test_view_carries_the_toolkits_own_numbers(dr_timbo):
    payload = build_view(dr_timbo)

    section = payload["section"]
    assert section["totalDepth"] == 70.0
    assert section["waterStrikes"] == [12.0, 30.0]
    assert section["domain"] > section["totalDepth"]  # room for the TD line

    # The design is generated, not typed: the fractured intervals, the 30 m
    # strike and the two fracture zones the log names with their depths. The
    # 12 m seepage in clayey laterite, inside the 20 m grout, is not screened.
    screens = payload["design"]["screens"]
    assert [(s["top"], s["base"]) for s in screens] == [
        (25.0, 35.0),
        (48.0, 53.0),
        (59.0, 63.0),
    ]
    assert section["sanitarySeal"] == [0.0, 20.0]
    assert section["annularFill"] == "none"

    # A safe yield is never a bare number when it rests on assumptions.
    block = payload["design"]["yield"]
    assert block["lowM3PerH"] < block["safeYieldM3PerH"] < block["highM3PerH"]
    assert "to" in block["rangeText"]


def test_the_document_gives_the_samples_own_numbers(dr_timbo):
    """docs/depth-spine.md still gave four screens and 0.97 m3/h after the
    design and the yield rules had changed."""
    design = build_view(dr_timbo)["design"]
    block, screens = design["yield"], [f"{s['top']:g}-{s['base']:g}" for s in design["screens"]]
    document = Path(__file__).resolve().parents[1] / "docs" / "depth-spine.md"
    said = " ".join(document.read_text(encoding="utf-8").split())
    assert len(screens) == 3
    assert f"three generated screens ({', '.join(screens[:-1])} and {screens[-1]} m)" in said
    assert f"safe yield {block['safeYieldM3PerH']:g} m³/h ({block['lowM3PerH']:g} to {block['highM3PerH']:g})" in said


def test_pumping_level_is_labelled_as_unstabilised(dr_timbo):
    """The Dr. Timbo test never settled, so the line is the deepest level."""
    levels = build_view(dr_timbo)["section"]["levels"]
    assert levels["stabilised"] is False
    assert levels["pumpingLevel"] == pytest.approx(
        levels["restLevel"] + levels["maxDrawdown"], abs=0.01
    )


def test_quality_keeps_the_three_kinds_of_exceedance(dr_timbo):
    quality = build_view(dr_timbo)["quality"]
    # total coliforms fail the national limit, not a WHO health guideline
    assert quality["healthExceedances"] == ["Manganese"]
    assert "Total coliforms" in quality["nationalExceedances"]
    assert set(quality["aestheticExceedances"]) == {"pH", "Iron"}
    assert "does not meet the health based guideline" in quality["verdict"]

    # Every judged row carries its ratio to the binding limit, computed here so
    # the browser never parses a limit string.
    iron = next(r for r in quality["rows"] if r["parameter"] == "Iron")
    assert iron["ratio"] == pytest.approx(0.85 / 0.3, rel=1e-3)
    assert iron["limitName"] == "WHO acceptability"

    # Corrosivity comes from the toolkit's own indices, not a reimplementation.
    assert quality["corrosivity"]["classification"] == "Strongly corrosive"
    assert quality["piper"]["percent"]["hco3"] > 0.5


def test_the_diagrams_count_carbonate_with_bicarbonate(dr_timbo):
    """The ions sent for the Piper and Stiff diagrams left out the carbonate a
    laboratory reports, so the water stood elsewhere here than on the figures
    of the same sample in the report."""
    water = copy.deepcopy(dr_timbo.quality)
    water.results.append(WaterQualityResult("Carbonate", 45.0, "mg/L"))
    meq = build_view(replace(dr_timbo, quality=water))["quality"]["piper"]["meq"]
    share = meq["hco3"] / (meq["hco3"] + meq["cl"] + meq["so4"])
    assert share == pytest.approx(facies_of(water)["anions"]["HCO3"], abs=1e-3)


def test_a_value_outside_a_range_is_past_the_limit_on_either_side(dr_timbo):
    """The ratio was the value over the top of every limit, ranges included,
    so the sample's pH of 5.9, below the 6.5 to 8.5 range, was drawn at 0.69
    times its limit - on the compliant side of the one line the chart says
    separates compliant from not."""
    from groundwater.depth_spine.view import _limit_ratio
    from groundwater.quality.standards import Limit

    ph = next(r for r in build_view(dr_timbo)["quality"]["rows"] if r["parameter"] == "pH")
    assert ph["value"] == 5.9 and ph["status"] == "exceeds_aesthetic"
    assert ph["limitKind"] == "range"
    assert ph["ratio"] == pytest.approx(6.5 / 5.9, abs=1e-4) and ph["ratio"] > 1

    ph_range = Limit(minimum=6.5, maximum=8.5)
    assert _limit_ratio(5.4, ph_range) == pytest.approx(6.5 / 5.4)
    assert _limit_ratio(9.5, ph_range) == pytest.approx(9.5 / 8.5)
    assert _limit_ratio(7.0, ph_range) == pytest.approx(6.5 / 7.0)
    assert _limit_ratio(7.0, ph_range) < 1
    assert _limit_ratio(6.5, ph_range) == _limit_ratio(8.5, ph_range) == 1.0
    # no multiple of the bottom of the range, so no position on the chart
    assert _limit_ratio(0.0, ph_range) is None
    # a maximum is unchanged
    assert _limit_ratio(0.85, Limit(maximum=0.3)) == pytest.approx(0.85 / 0.3)


def test_the_spine_prices_with_the_costing_pages_settings(dr_timbo):
    """The Streamlit spine could not be given the Costing page's rates and
    percentages, so it priced at the catalogue's and the defaults, and a
    named person signed a price the Costing page did not show for the same
    design."""
    import dataclasses

    from groundwater.costing.model import (
        estimate_borehole_cost,
        inputs_from_design,
        load_rates,
    )
    from groundwater.depth_spine.view import SpineCosting
    from groundwater.design.designer import pump_intake_floor

    rates = load_rates()
    edited = [r.with_likely(r.unit_cost_usd * 2) if k == 0 else r
              for k, r in enumerate(rates)]
    money = SpineCosting(
        rates=edited, overheads_percent=25.0, margin_percent=10.0,
        contingency_percent=5.0, vat_percent=15.0, exchange_rate_sle_per_usd=25.0,
        overburden_m=12.0, wq_samples=2, handpumps=0, development_hours=8.0,
        test_pumping_hours=36.0,
    )
    view = build_view(dataclasses.replace(
        dr_timbo, mobilisation_distance_km=120.0, costing=money))

    analysis, config = dr_timbo.analysis, Config()
    design = design_borehole(
        log=dr_timbo.log, static_water_level_m=analysis.test.static_water_level_m,
        pump_intake_m=analysis.yield_recommendation.pump_installation_depth_m,
        pump_intake_floor_m=pump_intake_floor(
            analysis.yield_recommendation, config.pumping.pump_submergence_min_m),
        rules=config.design,
    )
    inputs = inputs_from_design(design, mobilisation_distance_km=120.0, overburden_m=12.0)
    inputs.wq_samples, inputs.handpumps = 2, 0
    inputs.development_hours, inputs.test_pumping_hours = 8.0, 36.0
    page = estimate_borehole_cost(
        inputs, edited, overheads_percent=25.0, margin_percent=10.0,
        contingency_percent=5.0, vat_percent=15.0, exchange_rate_sle_per_usd=25.0)

    costing = view["costing"]
    assert costing["price"] == round(page.price_usd, 2)
    assert costing["vat"] == round(page.vat_usd, 2) > 0
    assert costing["directCost"] == round(page.direct_cost_usd, 2)
    assert costing["quantityBasis"]["overburdenM"] == 12.0
    assert costing["exchangeRate"] == 25.0
    # and the defaults are not that price
    assert build_view(dr_timbo)["costing"]["price"] != costing["price"]


def test_moving_a_screen_re_derives_the_design_and_the_boq(dr_timbo):
    before = build_view(dr_timbo)
    after = build_view(dr_timbo, screens_m=[(26.0, 40.0)])

    assert before["edited"] is False
    assert after["edited"] is True
    assert [(s["top"], s["base"]) for s in after["design"]["screens"]] == [(26.0, 40.0)]

    # The casing string follows the screens ...
    kinds = [(s["kind"], s["top"], s["base"]) for s in after["section"]["segments"]]
    assert kinds == [
        ("plain", 0.0, 26.0),
        ("screen", 26.0, 40.0),
        ("plain", 40.0, 68.0),
        ("sump", 68.0, 70.0),
    ]
    # ... the gravel pack follows the top screen, by the configured margin ...
    assert after["section"]["gravelPack"][0] == 24.0
    # ... and so does the bill of quantities.
    assert after["costing"]["quantityBasis"]["screenM"] == 14.0
    assert (
        after["costing"]["quantityBasis"]["screenM"]
        != before["costing"]["quantityBasis"]["screenM"]
    )
    assert after["costing"]["price"] != before["costing"]["price"]

    # The analyst's placement is recorded in the design basis, so a reviewer can
    # see the screens were not generated.
    assert "set by the analyst" in after["design"]["basis"][0]


def test_analyst_screens_are_clipped_loudly_not_silently(sample_data):
    log = read_drilling_workbook(
        sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx"
    )
    design = design_borehole(
        log=log,
        static_water_level_m=9.44,
        rules=Config().design,
        screens_m=[(60.0, 90.0), (5.0, 5.2)],
    )
    codes = {f.code for f in design.flags}
    assert "screen_clipped" in codes  # 90 m is below the hole
    assert "screen_dropped" in codes  # 0.2 m is not a screen
    assert [(s.top_m, s.bottom_m) for s in design.screens] == [(60.0, 68.0)]


def test_generated_design_is_unchanged_when_no_override_is_given(sample_data):
    """The override path must not alter the automatic one."""
    log = read_drilling_workbook(
        sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx"
    )
    rules = Config().design
    generated = design_borehole(log=log, static_water_level_m=9.44, rules=rules)
    assert [(s.top_m, s.bottom_m) for s in generated.screens] == [
        (25.0, 35.0),
        (48.0, 53.0),
        (59.0, 63.0),
    ]


def test_static_render_bakes_the_payload_in():
    """The demo path: one page, payload inside, nothing to fetch."""
    from groundwater.depth_spine.inline import render_static

    html = render_static(
        {"project": "x"},
        template="<html><script id='spine-data'>__SPINE_VIEW__</script></html>",
    )
    assert "__SPINE_VIEW__" not in html
    assert '"project": "x"' in html
    # Static by default: the handles have nowhere to send an interval.
    assert '"interactive": false' in html


def test_static_render_cannot_be_broken_by_a_closing_script_tag():
    """A determinand remark containing </script> must not end the block."""
    from groundwater.depth_spine.inline import render_static

    html = render_static(
        {"note": "see </script><script>alert(1)</script>"},
        template="<html><script id='spine-data'>__SPINE_VIEW__</script></html>",
    )
    assert "</script><script>alert(1)" not in html
    assert "<\\/script>" in html


def test_static_workspace_ships_with_the_package():
    """The demo mounts the package alone, so the build has to travel with it."""
    from groundwater.depth_spine import STATIC_BUILD, static_build_available

    assert static_build_available(), (
        f"{STATIC_BUILD} is missing; run `npm run build:inline` in ui/depth-spine/"
    )
    assert STATIC_BUILD.parent.parent.name == "depth_spine"
    markup = STATIC_BUILD.read_text(encoding="utf-8")
    assert "__SPINE_VIEW__" in markup
    # Self-contained: no separate script or stylesheet to fetch.
    assert 'src="./assets' not in markup and 'href="./assets' not in markup


def test_neither_build_asks_another_machine_for_anything():
    """The workspace used to load its fonts from Google, so offline it drew in
    the fallback faces and every render told a third party a borehole was being
    looked at. Both builds now carry the faces themselves; offline.mjs proves it
    in a browser with the network blocked, and this catches a regression
    without one."""
    import re

    from groundwater.depth_spine import STATIC_BUILD, frontend_dir

    pages = {"static": STATIC_BUILD.read_text(encoding="utf-8")}
    build = frontend_dir()
    assert build is not None
    pages["component"] = (build / "index.html").read_text(encoding="utf-8")
    for css in sorted((build / "assets").glob("*.css")):
        pages[css.name] = css.read_text(encoding="utf-8")
    remote = re.compile(
        r"""(?:href|src)=["']?(?:https?:)?//|url\(\s*["']?(?:https?:)?//|@import""",
        re.IGNORECASE,
    )
    for name, text in pages.items():
        assert not remote.search(text), f"{name} fetches from another host"
    # and the faces are really there: inlined in one, files beside the other
    assert pages["static"].count("url(data:font/woff2;base64,") == 8
    assert len(list((build / "assets").glob("*.woff2"))) == 8


def test_real_view_survives_the_static_render(dr_timbo):
    """The full payload has to serialise cleanly into the page."""
    from groundwater.depth_spine import render_static

    html = render_static(build_view(dr_timbo))
    assert "Dr. Timbo" in html
    assert "__SPINE_VIEW__" not in html


def test_the_section_carries_the_bands_the_drawing_draws(dr_timbo):
    """The class sent with each interval was taken from its whole description,
    so Dr Timbo's 45-50 m and 55-60 m rows were "Fracture zone" and 60-65 m
    "Basement rock" in the workspace, while the drawing drew granite with the
    named zones at 49-52 m and 60-62 m."""
    from groundwater.design import lithology_bands

    section = build_view(dr_timbo)["section"]
    by_row = {(u["top"], u["base"]): u["class"] for u in section["lithology"]}
    assert by_row[(45.0, 50.0)] == "Basement rock"
    assert by_row[(55.0, 60.0)] == "Basement rock"
    bands = [(b["top"], b["base"], b["class"], b["colour"]) for b in section["bands"]]
    assert bands == [(t, b, c.label, c.colour)
                     for t, b, c in lithology_bands(dr_timbo.log.intervals)]
    assert (49.0, 50.0, "Fracture zone") in [b[:3] for b in bands]
    assert (60.0, 62.0, "Fracture zone") in [b[:3] for b in bands]
    assert (62.0, 65.0, "Basement rock") in [b[:3] for b in bands]


def test_the_view_draws_the_design_it_is_given(dr_timbo):
    """The app hands over the project's design. Designed again here, the
    section stood the water at the test's level whatever level was typed on
    the design page, and named the test day's intake where the pumping
    report had set it deeper for the dry season."""
    rested = dr_timbo.analysis.test.static_water_level_m
    design = design_borehole(log=dr_timbo.log, static_water_level_m=15.0, pump_intake_m=57.0,
                             screens_m=[(28.0, 36.0)])
    view = build_view(replace(dr_timbo, design=design))
    levels = view["section"]["levels"]
    assert (levels["restLevel"], levels["pumpIntake"]) == (15.0, 57.0)
    # the drawdown is still from the level the test began at
    assert levels["pumpingLevel"] == pytest.approx(rested + dr_timbo.analysis.max_drawdown_m, abs=0.01)
    assert view["design"]["screens"] == [{"top": 28.0, "base": 36.0}]
    assert view["edited"] and view["costing"]["quantityBasis"]["screenM"] == 8.0
    # and that design, with its bill, is what is signed there
    signed = view["signOff"]
    assert "screens 28-36 m;" in signed["design"]["detail"] and "level 15.00 m; pump intake 57 m;" in (
        signed["design"]["detail"])
    assert any(line.startswith("uPVC screen") and ", 8 m at US$ " in line
               for line in signed["costing"]["detail"].split("; "))
    assert signed["quality"]["detail"] is None
    # and screens that are not in the hole are nobody's: the design is made
    # without them, and is not the analyst's
    assert build_view(dr_timbo, screens_m=[(69.0, 75.0)])["edited"] is False


def _signed(value="0.39 m3/h", **more):
    return {"status": "accepted", "value": value, "recommended": "0.39 m3/h", "signatory": "A. Kamara",
            "at": "2026-01-15 09:30", "clean": True, **more}


def test_what_is_done_in_the_workspace_is_taken_once():
    """Streamlit hands the component's last value back on every run. Read
    afresh each time, a screen moved in the workspace came straight back
    after the analyst had returned to the generated design."""
    session, hole = {}, "Rokel, BH-1, 60 m"
    act = {"id": "1-1", "ledger": {}, "screens": [[20, 30.5], [40, 45]]}
    assert take_act(session, hole, act)
    assert placed_screens(session, hole) == [(20.0, 30.5), (40.0, 45.0)]
    assert not take_act(session, hole, act)

    place_screens(session, hole, None)
    assert not take_act(session, hole, act)
    assert placed_screens(session, hole) is None

    # signing says nothing of the screens, and None is the generated design
    assert take_act(session, hole, {"id": "1-2", "ledger": {}, "screens": [[20, 30]]})
    assert take_act(session, hole, {"id": "1-3", "ledger": {"design": _signed()}})
    assert placed_screens(session, hole) == [(20.0, 30.0)]
    assert signed_decisions(session, hole)["design"]["signatory"] == "A. Kamara"
    assert take_act(session, hole, {"id": "1-4", "ledger": {}, "screens": None})
    assert placed_screens(session, hole) is None

    # what is not an act changes nothing
    before = dict(session)
    for other in (None, "1-5", {}, {"ledger": {}, "screens": [[1, 2]]}):
        assert not take_act(session, hole, other)
    assert session == before


def test_moving_a_screen_takes_the_signatures_made_on_it():
    """A name stays on the figures it was put to: the design and the price
    are worked out again from the new screens, the water is the same."""
    session, hole = {}, "Rokel, BH-1, 60 m"
    take_act(session, hole, {"id": "1", "ledger": {
        "design": _signed(), "quality": _signed("Complies"), "costing": _signed("US$ 9,463")}})
    place_screens(session, hole, [(20.0, 30.0)])
    assert set(signed_decisions(session, hole)) == {"quality"}


def test_one_holes_screens_are_not_anothers(dr_timbo):
    """Every village's first borehole is "BH-1"."""
    log = dr_timbo.log
    other = replace(log, site=replace(log.site, community="Rokel"))
    deeper = replace(log, total_depth_m=log.total_depth_m + 10)
    keys = {hole_key(one) for one in (log, other, deeper)}
    assert len(keys) == 3 and hole_key(replace(log)) in keys
    session: dict = {}
    place_screens(session, hole_key(log), [(25.0, 35.0)])
    assert placed_screens(session, hole_key(other)) is None
    # nor is a village's second hole the first where neither has a reference
    # and both are as deep: its position, or the day its drilling began,
    # tells it from the other
    first = replace(log, site=replace(log.site, community="Masiaka", easting=None, northing=None),
                    borehole_ref="", start_date="")
    beside = replace(first, site=replace(first.site, easting=750123.4, northing=921876.6))
    later = replace(first, start_date="2018-05-14")
    assert len({hole_key(one) for one in (first, beside, later)}) == 3
    # the browser app's key of the same hole is this text (smoke.mjs)
    assert hole_key(replace(beside, borehole_ref="BH-2", total_depth_m=62.5, start_date="2018-05-14")) == (
        "Masiaka; BH-2; 62.5 m; 750123 E, 921877 N; 2018-05-14")
    # a log that names nothing still has somewhere to keep them
    bare = replace(first, site=replace(first.site, community=""), total_depth_m=None)
    assert hole_key(bare) == "borehole"


def test_what_is_typed_for_one_hole_is_not_used_for_the_next(dr_timbo):
    """The static level and the overburden have one box each, whichever hole
    is in hand: a level typed for one borehole designed the next one, over
    the level of its own pumping test."""
    log = dr_timbo.log
    other = replace(log, site=replace(log.site, community="Masiaka"))
    session: dict = {}
    take_hole(session, None)
    # typed before there is a log: the level is for the log to come, the
    # overburden is the plan's
    session.update(design_swl=27.0, cost_overburden=12.0)
    take_hole(session, log)
    assert (session["design_swl"], session["cost_overburden"]) == (27.0, 0.0)
    session["cost_overburden"] = 18.0
    place_screens(session, hole_key(log), [(27.0, 33.0)])
    # another hole's log, which may be the wrong file: nothing is lost by it
    take_hole(session, other)
    assert (session["design_swl"], session["cost_overburden"]) == (0.0, 0.0)
    assert placed_screens(session, hole_key(other)) is None
    take_hole(session, log)
    assert (session["design_swl"], session["cost_overburden"]) == (27.0, 18.0)
    assert placed_screens(session, hole_key(log)) == [(27.0, 33.0)]
    # the level the pumping test put in the box was typed by nobody
    session.update(design_swl=9.44, design_swl_prefilled=9.44)
    take_hole(session, other)
    take_hole(session, log)
    assert (session["design_swl"], session["cost_overburden"]) == (0.0, 18.0)
    # what is put away for a hole goes into the project file with its screens
    take_hole(session, other)
    assert clean_kept(session[KEPT]) == {
        hole_key(log): {"screens": [(27.0, 33.0)], "typed": {"cost_overburden": 18.0}}}
    # nor is anything lost by its own log taken out of the project, and what
    # is typed without one is again for the log to come
    take_hole(session, log)
    session["design_swl"] = 14.0
    take_hole(session, None)
    assert (session["design_swl"], session["cost_overburden"]) == (0.0, 0.0)
    session.update(design_swl=11.0, cost_overburden=6.0)
    take_hole(session, other)
    assert (session["design_swl"], session["cost_overburden"]) == (11.0, 0.0)
    take_hole(session, None)
    take_hole(session, log)
    assert (session["design_swl"], session["cost_overburden"]) == (14.0, 18.0)
    assert placed_screens(session, hole_key(log)) == [(27.0, 33.0)]


def test_an_older_project_file_opens_with_what_it_kept(dr_timbo):
    """A file saved before the position and the start date were part of the
    key has the screens under the shorter one, and its typed values are of
    the log it brings."""
    log = dr_timbo.log
    older = f"{log.site.community}, {log.borehole_ref}, {log.total_depth_m:g} m"
    session = {KEPT: {older: {"screens": [(27.0, 33.0)], "decisions": {"design": _signed()}}},
               "design_swl": 15.0, "cost_overburden": 12.0}
    take_hole(session, log)
    assert set(session[KEPT]) == {hole_key(log)}
    assert placed_screens(session, hole_key(log)) == [(27.0, 33.0)]
    assert signed_decisions(session, hole_key(log))["design"]["signatory"] == "A. Kamara"
    assert (session["design_swl"], session["cost_overburden"]) == (15.0, 12.0)


def test_only_what_can_be_kept_is_kept():
    whole = {"screens": [[20, 30]], "decisions": {"design": _signed()}}
    kept = clean_kept({
        "whole": whole,
        "part": {"screens": [[20, "deep"], [float("nan"), 3], 7, [4], [40, 45]],
                 "decisions": {"geology": _signed(), "design": _signed(status="maybe"),
                               "quality": _signed(signatory=" "),
                               "costing": _signed(status="overridden")}},
        "nothing": {"screens": "20-30", "decisions": ["design"]},
        "bad": 4,
    })
    assert set(kept) == {"whole", "part"}
    assert kept["whole"] == {"screens": [(20.0, 30.0)],
                             "decisions": {"design": {"stage": "design", **_signed()}}}
    # another value is signed with a reason, and no name is no signature
    assert kept["part"] == {"screens": [(40.0, 45.0)]}
    signed = _signed(status="overridden", reason="A lower dry-season level.")
    assert clean_kept({"h": {"decisions": {"costing": signed}}})["h"]["decisions"]["costing"]["reason"]
    # the first browser app signed a decision without a name as "unsigned", and
    # had other words for a design whose yield is not there yet
    assert clean_kept({"h": {"decisions": {"design": _signed(signatory="unsigned")}}}) == {}
    old = _signed("a pending yield", recommended="a pending yield")
    pending = phrase("signoff.yield_pending")
    assert clean_kept({"h": {"decisions": {"design": old}}})["h"]["decisions"]["design"] == {
        "stage": "design", **_signed(pending, recommended=pending)}
    # what the figure stood for is kept with it, where the record says
    for given, kept_as in (("screens 25-35 m", {"detail": "screens 25-35 m"}), (" ", {}), (7, {})):
        record = clean_kept({"h": {"decisions": {"design": _signed(detail=given)}}})["h"]["decisions"]["design"]
        assert record == {"stage": "design", **_signed(), **kept_as}
    for junk in (None, [], "x", {"h": None}):
        assert clean_kept(junk) == {}
    # of what was typed, the two boxes' numbers
    typed = {"design_swl": 12, "cost_overburden": True, "cost_margin": 20.0}
    assert clean_kept({"h": {"typed": typed}}) == {"h": {"typed": {"design_swl": 12.0}}}
    assert clean_kept({"h": {"typed": {"design_swl": float("nan"), "cost_overburden": 0.0}}}) == {}
