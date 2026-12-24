"""What the reports say is what the inputs support.

The geology paragraph used to be chosen by the substring "western" in the
district name and said "Freetown Basic Complex" of a site the report's own
maps placed on the Bullom Group; the field-work section asserted a
reconnaissance, a geomorphological survey and pegs for every survey; the
table of contents told the reader to right-click; total coliforms were a
WHO health failure and "faecal contamination" with E. coli at zero.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from docx import Document

from groundwater.models import SiteMetadata, WaterQualityResult, WaterQualitySample
from groundwater.quality import PROVISIONAL_NATIONAL_NOTE, assess_sample
from groundwater.quality.diagrams import facies_of
from groundwater.reporting.docx_utils import ReportBuilder, column_widths, keeps_with_next_row
from groundwater.reporting.geophysical import (
    _conclusions,
    _formation_line,
    _geology_for,
    _on_sediment,
    _prospects_for,
)
from groundwater.utils import plural, plural_noun, utm_text


def _text(path) -> str:
    d = Document(str(path))
    parts = [p.text for p in d.paragraphs]
    for table in d.tables:
        for row in table.rows:
            parts.extend(cell.text for cell in row.cells)
    return "\n".join(parts)


def test_the_geology_paragraph_comes_from_the_map_under_the_site():
    # Rokel A (1): Western Area by district, Bullom Group by the map
    rokel = SiteMetadata(community="Rokel", district="Western Area",
                         easting=708958, northing=926355, utm_zone=28)
    text = _geology_for(rokel, "")
    assert "Bullom Group" in text
    assert "Freetown" not in text
    assert "BGS Africa Groundwater Atlas classes the aquifer" in text
    # without a fix the district's region decides, and the peninsula is
    # the Freetown Complex whatever the district is called
    assert "Freetown Basic Complex" in _geology_for(SiteMetadata(district="Western Area Rural"), "")
    assert "Freetown" not in _geology_for(SiteMetadata(district="Port Loko"), "")
    assert _geology_for(rokel, "my own words") == "my own words"


def test_the_geology_paragraph_names_a_polygon_as_the_map_key_does():
    """A sheet that gets the district wrong does not rename the rock.

    The key on the geology map is scoped by where each polygon is; the
    paragraph was scoped by the sheet's district. A site on the Freetown
    Complex written down as Port Loko got "Paleozoic Igneous (Pi)" and
    nothing else in the paragraph, the age the crosswalk itself calls
    wrong, beside a key naming the Freetown Layered Complex.
    """
    from groundwater.geo import geographic_to_utm
    from groundwater.mapping import geology_unit_at
    from groundwater.mapping.lithology import lithology_for
    from groundwater.mapping.regional import _unit_district

    utm = geographic_to_utm(8.40, -13.18)
    site = SiteMetadata(community="X", district="Port Loko", easting=utm.easting,
                        northing=utm.northing, utm_zone=utm.zone)
    unit = geology_unit_at(*site.latlon)
    assert unit is not None and unit.glg == "Pi"
    key = lithology_for(unit.glg, _unit_district(unit) or site.district)
    text = _geology_for(site, "")
    assert key is not None and key.formation_name == "Freetown Layered Complex"
    assert "Freetown Layered Complex (Jf)" in text


def _at(lat: float, lon: float, district: str) -> SiteMetadata:
    from groundwater.geo import geographic_to_utm

    utm = geographic_to_utm(lat, lon)
    return SiteMetadata(community="X", district=district, easting=utm.easting,
                        northing=utm.northing, utm_zone=utm.zone)


@pytest.mark.parametrize(("lat", "lon", "district", "km"), [
    (8.640, -13.227, "Port Loko", ("1.4", "1.2")),   # Lungi: the maps stop short of the shore
    (7.6071, -12.18, "Bonthe", ("0.7", "0.9")),      # Mattru Jong: both call the town's ground water
])
def test_a_site_the_maps_do_not_cover_gets_the_nearest_ground(lat, lon, district, km):
    """Not the crystalline basement, and not "Surface water": both stand on the
    coastal sand, and the soundings were read for the wrong kind of aquifer."""
    site = _at(lat, lon, district)
    text = _geology_for(site, "")
    assert "crystalline basement" not in text and "Surface water" not in text and "H2O" not in text
    assert f"has no rock mapped under the site. The nearest unit it has, {km[0]} km away, is Holocene (Qe). " in text
    assert "Bullom Group" in text
    assert f"The nearest it has, {km[1]} km away, is Unconsolidated intergranular aquifer" in text
    assert "to be confirmed in the field" in text and "sands and gravels" in text
    assert _on_sediment(site) and "sands and gravels" in _prospects_for(site)
    assert _formation_line(site, "") == (
        f"The geological map has no rock mapped under the site; the nearest unit, {km[0]} km away, is Bullom Group.")


def test_a_site_near_no_ground_of_the_maps_is_told_so():
    """An islet, and a zone typed wrongly: neither rock nor sand is claimed."""
    for lat, lon in ((8.0, -13.25), (8.36, -7.1)):
        site = _at(lat, lon, "Western Area Rural")
        text = _geology_for(site, "")
        assert "no rock mapped within 6 km" in text and "no aquifer mapped within 6 km" in text
        assert "Freetown" not in text and "basement" not in text
        assert _on_sediment(site) is None
        assert _prospects_for(site).startswith("The maps do not say whether the ground here is rock or sand")
        line = "The geological map has no rock mapped within 6 km of the site."
        assert _formation_line(site, "") == line
        point = SimpleNamespace(sounding_id="A", rank=1, score=1.0, water_zones=[], basement_not_resolved=False)
        said = _conclusions([point], line, _on_sediment(site))  # type: ignore[list-item]
        assert said[0] == line
        assert said[1] == ("Groundwater potential (quality and quantity) could be favourable, but the maps do not "
                           "say whether the ground is rock or sand and gravel.")


@pytest.mark.slow
def test_the_field_work_section_reports_only_what_was_recorded(sample_data, tmp_path):
    from groundwater.ingestion import read_ves_workbook
    from groundwater.reporting import build_geophysical_report
    from groundwater.reporting.geophysical import GeophysicalReportInputs
    from groundwater.ves import interpret_model, invert_sounding

    soundings = read_ves_workbook(sample_data / "rokel" / "rokel_ves.xlsx")[:1]
    inversions = [invert_sounding(s) for s in soundings]
    interps = [interpret_model(s, r.model) for s, r in zip(soundings, inversions, strict=True)]
    bare = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path),
        tmp_path / "bare.docx",
    )
    text = _text(bare)
    assert "No reconnaissance record" in text
    assert "marked with pegs" not in text
    assert "Geomorphological survey of the area" not in text
    assert "point(s)" not in text and "zone(s)" not in text
    assert "half-space" in text and "0/0" not in text
    assert "708958 m E (UTM zone 28N)" in text and "708,958" not in text
    noted = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path,
                                reconnaissance_date="7 December 2015",
                                reconnaissance_notes="Valley floor, stream 200 m east."),
        tmp_path / "noted.docx",
    )
    text = _text(noted)
    assert "conducted on 7 December 2015" in text
    assert "Valley floor, stream 200 m east." in text
    assert "No reconnaissance record" not in text


def test_the_table_of_contents_reads_without_word(tmp_path):
    rb = ReportBuilder(title="t")
    rb.table_of_contents()
    rb.heading("1. Introduction", 1)
    rb.heading("1.1 Setting", 2)
    rb.heading("Table of Contents", 1, numbered=False)
    path = rb.save(tmp_path / "toc.docx")
    doc = Document(str(path))
    body = "\n".join(p.text for p in doc.paragraphs)
    assert "Right-click" not in body
    assert "1. Introduction" in body and "    1.1 Setting" in body
    settings = doc.settings.element
    assert any(el.tag.endswith("updateFields") for el in settings)
    # w:settings is an ordered sequence: appended after w:listSeparator the
    # element failed schema validation, so it has to sit before every child
    # the schema places after it
    from groundwater.reporting.docx_utils import _SETTINGS_AFTER_UPDATE_FIELDS

    after = {name.split(":")[1] for name in _SETTINGS_AFTER_UPDATE_FIELDS}
    tags = [el.tag.split("}")[1] for el in settings]
    at = tags.index("updateFields")
    assert not after & set(tags[:at])
    assert "compat" in tags[at:] and "listSeparator" in tags[at:]


def test_captions_use_the_caption_style_and_empty_cells_are_empty(tmp_path):
    rb = ReportBuilder(title="t")
    rb.table([["a", None]], header=["x", "y"], caption="One row.")
    rb.table([], caption="Nothing.")           # used to crash on max() of nothing
    path = rb.save(tmp_path / "t.docx")
    doc = Document(str(path))
    captions = [p for p in doc.paragraphs if p.text.startswith("Table ")]
    assert captions and all(p.style.name == "Caption" for p in captions)
    cells = [c.text for t in doc.tables for r in t.rows for c in r.cells]
    assert "None" not in cells and "(no entries)" in cells


def test_plurals_and_grid_coordinates():
    assert plural(1, "point") == "1 point" and plural(2, "point") == "2 points"
    assert plural_noun(1, "exceedance") == "exceedance"
    assert plural_noun(3, "exceedance") == "exceedances"
    site = SiteMetadata(easting=778000.0, northing=946000.0, utm_zone=28)
    assert utm_text(site, "easting") == "778000 m E (UTM zone 28N)"
    assert utm_text(site, "northing") == "946000 m N"
    assert utm_text(SiteMetadata(), "easting") == ""


def _sample(*results):
    return WaterQualitySample(site=SiteMetadata(community="X"), sample_id="s",
                              results=list(results))


def test_the_corrosivity_verdict_says_what_the_ph_is():
    low = assess_sample(_sample(
        WaterQualityResult("pH", 5.9), WaterQualityResult("Calcium", 4.0),
        WaterQualityResult("Alkalinity", 10.0), WaterQualityResult("TDS", 60.0),
    )).corrosivity
    assert low.is_aggressive
    assert "The pH of 5.9 is below the 6.5 to 8.5 acceptability range" in low.verdict
    assert "within the acceptability range" not in low.verdict
    mid = assess_sample(_sample(
        WaterQualityResult("pH", 7.0), WaterQualityResult("Calcium", 4.0),
        WaterQualityResult("Alkalinity", 10.0), WaterQualityResult("TDS", 60.0),
    )).corrosivity
    assert "The pH of 7.0 is within the 6.5 to 8.5 acceptability range" in mid.verdict


def test_the_facies_section_says_what_the_water_is(sample_data):
    from groundwater.ingestion import read_quality_workbook

    sample = read_quality_workbook(sample_data / "dr_timbo" / "dr_timbo_water_quality.xlsx")
    facies = facies_of(sample)
    assert facies["facies"] == "mixed-cation-HCO3"
    assert facies["sentence"].startswith("The water is a mixed-cation-HCO3 type")
    # calcium and magnesium are two thirds of it: sodium has not replaced
    # calcium, which is what a sodium bicarbonate water is said to show
    assert "sodium and potassium have replaced calcium" not in facies["sentence"]
    assert "calcium and magnesium together still outweigh" in facies["sentence"]

    def facies_for(ca, mg, na, hco3, cl, so4):
        return facies_of(_sample(
            WaterQualityResult("Calcium", ca * 20.04), WaterQualityResult("Magnesium", mg * 12.15),
            WaterQualityResult("Sodium", na * 22.99), WaterQualityResult("Potassium", 0.0),
            WaterQualityResult("Bicarbonate", hco3 * 61.02), WaterQualityResult("Chloride", cl * 35.45),
            WaterQualityResult("Sulfate", so4 * 48.03)))

    sodium = facies_for(0.5, 0.3, 3.0, 3.0, 0.6, 0.4)
    assert sodium["facies"] == "Na+K-HCO3"
    assert "sodium and potassium have replaced calcium" in sodium["sentence"]
    # a calcium chloride water has a dominant ion pair, and was said not to
    calcium = facies_for(3.0, 0.5, 0.8, 1.0, 3.0, 0.4)
    assert calcium["facies"] == "Ca-Cl"
    assert "a calcium chloride water" in calcium["sentence"]
    assert "no single dominant ion pair" not in calcium["sentence"]
    assert "milliequivalent percent" in facies["sentence"]
    assert facies_of(_sample(WaterQualityResult("pH", 7.0))) is None
    assessment = assess_sample(sample)
    # manganese fails the WHO guideline, total coliforms the national limit,
    # and the summary names both without calling the second faecal
    assert assessment.verdict_state == "health_fail"
    assert "Total coliforms" in {r.parameter for r in assessment.national_exceedances}
    remark = next(r.remark for r in assessment.all_exceedances if r.parameter == "Total coliforms")
    assert "not of faecal contamination in itself" in remark
    assert "WHO sets no health based guideline" in remark


@pytest.mark.slow
def test_a_provisional_report_qualifies_its_own_summary(sample_data, tmp_path):
    """The stamp on the cover was contradicted by an unqualified summary."""
    from groundwater.ingestion import read_pumping_workbook
    from groundwater.hydraulics import analyse_pumping_test
    from groundwater.readiness import assess_readiness
    from groundwater.reporting.pumping import PumpingReportInputs, build_pumping_report

    analysis = analyse_pumping_test(
        read_pumping_workbook(sample_data / "dr_timbo" / "dr_timbo_constant_test.xlsx"))
    readiness = assess_readiness({"pump_analysis": analysis}, "pumping")
    assert not readiness.is_certifiable
    path = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path, readiness=readiness),
        tmp_path / "p.docx",
    )
    text = _text(path)
    summary = text[text.index("Executive Summary"):text.index("1. Test Details")]
    assert "This report is provisional and not a certification" in summary
    assert "Yield established" in summary and "Site position" in summary
    # a certifiable report gets no such sentence
    clean = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "c.docx",
    )
    assert "This report is provisional" not in _text(clean)


@pytest.mark.slow
def test_the_handover_and_completion_reports_say_what_they_hold(sample_data, tmp_path):
    """No marker-less map captioned as the water point, no blank cover
    lines, no duplicated rows, handpump care for a submersible pump, and
    the national limits called provisional where they are printed."""
    from groundwater.design import design_borehole
    from groundwater.hydraulics import analyse_pumping_test
    from groundwater.ingestion import (
        read_drilling_workbook,
        read_pumping_workbook,
        read_quality_workbook,
    )
    from groundwater.reporting.completion import CompletionReportInputs, build_completion_report
    from groundwater.reporting.handover import HandoverReportInputs, build_handover_report, om_guidance

    d = sample_data / "dr_timbo"
    log = read_drilling_workbook(d / "dr_timbo_drilling_log.xlsx")
    analysis = analyse_pumping_test(read_pumping_workbook(d / "dr_timbo_constant_test.xlsx"))
    quality = assess_sample(read_quality_workbook(d / "dr_timbo_water_quality.xlsx"))
    design = design_borehole(log=log, static_water_level_m=9.44)
    handover = build_handover_report(
        HandoverReportInputs(site=log.site, log=log, design=design, pumping=analysis,
                             quality=quality, figures_dir=tmp_path,
                             pump_type="Submersible pump"),
        tmp_path / "h.docx",
    )
    text = _text(handover)
    assert "Location of the water point" not in text
    assert "No GPS position is recorded" in text
    assert "Project: " not in text.split("Executive Summary")[0]
    assert text.count("Total depth") == 1
    assert "strokes per day" not in text and "pump rods" not in text
    assert "meter reading" in text
    # the note itself: the word alone was met by the Standards Bureau citation
    assert PROVISIONAL_NATIONAL_NOTE in text
    assert om_guidance("India Mark II")[1][1][1].startswith("Record the approximate hours")
    # section 8 follows section 7, and the three who sign do so on one page:
    # the community's line to sign stood alone on the last one, after the glossary
    body = Document(str(handover)).paragraphs
    start, end = (next(i for i, p in enumerate(body) if p.style.name == "Heading 1" and p.text == name)
                  for name in ("8. Handover Signatures", "References"))
    signed = [p for p in body[start + 1:end]]
    assert [p.text.split(":")[0] for p in signed if p.text.startswith("For the ")] == [
        "For the contractor", "For the client", "For the community / WASH committee"]
    assert all(p.paragraph_format.keep_with_next for p in signed[:-1]) and signed[-1].text.startswith("Date:")
    completion = build_completion_report(
        CompletionReportInputs(
            log=log, design=design, pumping=analysis, quality=quality, figures_dir=tmp_path,
            development_record=[("17:00", "17:17", "", "Muddy"), ("17:17", "18:00", "2.5", "Clear")],
        ),
        tmp_path / "c.docx",
    )
    text = _text(completion)
    assert "Status as recorded by the driller" in text
    assert "The record covers 1 h 00 min (17:00 to 18:00)." in text
    assert PROVISIONAL_NATIONAL_NOTE in text


@pytest.mark.parametrize("sheet, reason", [
    ("clock", "no pumping readings were read from the sheet"),
    ("blank", "static water level is missing and no pumping readings were read from the sheet"),
])
def test_the_reports_of_a_sheet_with_no_reading_say_there_is_no_curve(unread_sheets, sample_data, tmp_path,
                                                                      sheet, reason):
    """They spoke of curves "plotted from the readings as recorded", printed
    "Discharge rates: ." and asked for a discharge the sheet records."""
    from groundwater.hydraulics import analyse_pumping_test
    from groundwater.ingestion import read_drilling_workbook, read_pumping_workbook
    from groundwater.readiness import assess_readiness
    from groundwater.reporting.completion import CompletionReportInputs, build_completion_report
    from groundwater.reporting.pumping import PumpingReportInputs, build_pumping_report
    from groundwater.text import phrase

    analysis = analyse_pumping_test(read_pumping_workbook(unread_sheets[sheet]))
    pumping = _text(build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path), tmp_path / "p.docx"))
    assert phrase("pumping.no_readings_summary", reason=reason) in pumping
    assert phrase("pumping.no_readings_drawn") in pumping
    assert f"Transmissivity: pending ({reason})." in pumping
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    completion = _text(build_completion_report(
        CompletionReportInputs(log=log, pumping=analysis, figures_dir=tmp_path), tmp_path / "c.docx"))
    assert phrase("pumping.no_readings_results") in completion
    assert phrase("pumping.no_readings_advice") in completion
    for text in (pumping, completion):
        for wrong in ("plotted from the readings", "Discharge rates", "discharge rate was not recorded",
                      "discharge not recorded", "discharge is pending", "discharge must be supplied"):
            assert wrong not in text
    measured = next(r for r in assess_readiness({"pump_analysis": analysis}, "pumping").unmet
                    if r.key == "pumping_measured")
    assert "discharge" not in measured.detail.lower()


def _tables(path) -> list[list[list[str]]]:
    return [[[c.text for c in row.cells] for row in t.rows] for t in Document(str(path)).tables]


def test_a_tie_is_carried_through_the_whole_report(tmp_path):
    """Two points 2.8 weighted points apart: the suitability section called
    them indistinguishable while the summary recommended one, the conclusions
    selected it "according to the results", and the preference table opened
    on the 2nd under "in order of preference"."""
    import numpy as np

    from groundwater.models import LayeredModel, VESSounding
    from groundwater.reporting import build_geophysical_report
    from groundwater.reporting.geophysical import GeophysicalReportInputs
    from groundwater.ves import interpret_model, invert_sounding
    from groundwater.ves.forward import forward_schlumberger

    ab2 = np.array([1, 1.5, 2, 3, 4, 5, 7, 10, 15, 20, 30, 40, 50, 60, 70, 80.0])
    soundings, inversions, interps = [], [], []
    for sid, thickness in (("VES 1", 18.0), ("VES 2", 20.0)):
        truth = LayeredModel([800, 60, 4000], [4, thickness])
        s = VESSounding(SiteMetadata(community="Testville", district="Bo"), sid, ab2,
                        np.full(len(ab2), 1.0), forward_schlumberger(truth, ab2))
        r = invert_sounding(s)
        soundings.append(s)
        inversions.append(r)
        interps.append(interpret_model(s, r.model))
    path = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path),
        tmp_path / "tie.docx",
    )
    text = _text(path)
    assert "VES 2 is ahead by 2.8 points, within the 3-point margin" in text
    assert "by name only" not in text
    assert "is recommended as the preferred drilling location" not in text
    assert "Points VES 2 and VES 1 cannot be told apart on geophysical grounds" in text
    assert "Drilling points the survey cannot separate: VES 2 and VES 1." in text
    # either may be drilled, so the depth at each is a decision number (PLAN.md
    # step 3.6), the first-ranked first, and not a bare key finding as well
    start = text.index("Executive Summary")
    summary = text[start:text.index("1. Introduction", start)]
    assert 0 < summary.index("Drilling depth at VES 2: ") < summary.index(
        "Drilling depth at VES 1: ")
    assert "Recommended drilling depth:" not in summary
    assert "is selected as the preferred point" not in text
    assert "Points VES 2 and VES 1 cannot be separated by the results" in text
    assert "Drilling should be carried out at point VES 2 or point VES 1" in text
    preference = next(t for t in _tables(path) if t[0][-1] == "Ranking")
    assert [(row[1], row[-1]) for row in preference[1:]] == [("VES 2", "=1st"),
                                                             ("VES 1", "=1st")]
    assert "The two points marked =1st cannot be told apart" in text


@pytest.mark.slow
def test_the_rokel_report_labels_its_half_space_and_carries_the_sheet_warnings(
        sample_data, tmp_path):
    """Every model table labelled layer 1, the surface, as the half-space; the
    two overlap warnings the Rokel sheets raise never reached Annex A; and
    the narrative called a boundary known to x/ 3.7 resolved."""
    from groundwater.ingestion import read_ves_workbook
    from groundwater.reporting import build_geophysical_report
    from groundwater.reporting.geophysical import GeophysicalReportInputs
    from groundwater.ves import interpret_model, invert_sounding

    soundings = read_ves_workbook(sample_data / "rokel" / "rokel_ves.xlsx")
    inversions = [invert_sounding(s) for s in soundings]
    interps = [interpret_model(s, r.model) for s, r in zip(soundings, inversions, strict=True)]
    path = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path,
                                include_qa_annex=True),
        tmp_path / "rokel.docx",
    )
    text = _text(path)
    models = [t for t in _tables(path) if t[0] == ["N", "rho (ohm-m)", "h (m)", "z (m)"]]
    assert len(models) == 2
    for table in models:
        assert table[1][3] == "0"                       # the surface
        assert table[-1][2] == "half-space"             # the half-space
        assert sum("half-space" in cell for row in table for cell in row) == 1
    assert "[WARNING] segment_overlap_discrepancy (A (1)): " in text
    assert "AB/2 40 m: 156.1 and 78.7 ohm-m (ratio 1.98)" in text
    assert "[WARNING] segment_overlap_discrepancy (B (2)): " in text
    assert "The boundary at 1.02 m (x/ 3.7) is poorly resolved" in text
    assert "The data at A (1) are fitted with a 3 layer model" in text
    # the site is on the Bullom sands: the soundings were not made to find bedrock
    assert ("electrode configuration, to determine the formation resistivities, and at what depth and "
            "how thick the saturated sands and gravels are. No resistivity profiling") in text
    assert "depth to bedrock, and whether water bearing fractures" not in text
    assert "The data at A (1) resolves" not in text


def test_models_tried_says_why_a_simpler_model_that_reached_the_target_lost():
    """"The 3-layer model is the simplest that reaches the 10 percent target"
    of a 2-layer model at 4.2 percent: the 2-layer model reached it too, and
    was passed over because the 3-layer one more than halved its misfit."""
    from types import SimpleNamespace

    from groundwater.models import LayeredModel
    from groundwater.reporting.geophysical import models_tried_text

    def trials(tried, err):
        return SimpleNamespace(trials=tried, fit_error_percent=err,
                               model=LayeredModel([300, 100, 150], [3, 30]))

    assert models_tried_text(trials([(2, 4.2), (3, 0.01)], 0.01)) == (
        "Models tried: 2 layers, 4.2%; 3 layers, 0.0%. Of these the 2-layer model "
        "also reaches the 10 percent target, but the 3-layer model more than halves "
        "its misfit and is preferred.")
    assert ("the 4-layer model more than halves its misfit, and the 3-layer model is "
            "the simplest it does not better that far") in models_tried_text(
               trials([(2, 8.0), (3, 3.5), (4, 2.0)], 3.5))
    assert models_tried_text(trials([(2, 15.4), (3, 8.0)], 8.0)).endswith(
        "Of these the 3-layer model is the simplest that reaches the 10 percent target.")


def test_the_limitations_describe_a_wenner_survey_in_its_own_terms():
    """"A Schlumberger sounding ... with AB/2 expanded to 60 m" of a Wenner
    survey whose spacing a was 60 m, so AB/2 was 90 m."""
    import numpy as np

    from groundwater.models import LayeredModel, VESSounding
    from groundwater.reporting.geophysical import _limitations
    from groundwater.ves import interpret_model

    a = np.array([1, 2, 5, 10, 20, 40, 60.0])
    wenner = VESSounding(SiteMetadata(), "W 1", a, np.full(len(a), np.nan),
                         np.full(len(a), 100.0), array_type="wenner")
    interp = interpret_model(wenner, LayeredModel([600, 40, 3000], [3, 25]))
    text = " ".join(_limitations([], [interp], soundings=[wenner]))
    assert ("A Wenner sounding resolves the ground to roughly half its largest "
            "electrode spacing a") in text
    assert ("with a expanded to 60 m (AB/2 of 90 m) the depth of investigation here "
            "is about 30 m") in text
    assert "Schlumberger" not in text


def test_a_depth_cut_back_to_the_depth_of_investigation_reads_as_a_minimum():
    """A zone resolved to 38 m in a sounding that sees 40 m: the margin below
    it was cut to 40 m and the recommendation said "about 40 m"."""
    import numpy as np

    from groundwater.models import LayeredModel, VESSounding
    from groundwater.reporting.geophysical import _recommendations
    from groundwater.ves import interpret_model

    ab2 = np.array([1, 2, 5, 10, 20, 40, 80.0])
    sounding = VESSounding(SiteMetadata(), "S1", ab2, np.full(len(ab2), np.nan),
                           np.full(len(ab2), 100.0))
    interp = interpret_model(sounding, LayeredModel([1000, 100, 5000], [5, 33]))
    interp.rank = 1
    depth = next(item for item in _recommendations([interp])
                 if item.startswith("The drilling depth"))
    assert depth.startswith("The drilling depth should be at least 40 m at point S1")
    assert ("Where the depth is a minimum, the margin drilled below the deepest water "
            "zone runs past what the survey resolves") in depth
    assert depth.endswith("and stop in fresh rock.")
    # under a coastal sand there is no fresh rock to stop in, and salt water to look out for
    sands = next(item for item in _recommendations([interp], on_sediment=True)
                 if item.startswith("The drilling depth"))
    assert "rock beneath" not in sands and "fresh rock" not in sands
    assert sands.endswith("stop where the samples turn to clay or rock or the water turns saline.")

# ---------------------------------------------------------------------------
# Captions say what the survey's own figures show
# ---------------------------------------------------------------------------

def _stations(stations, array_type="schlumberger"):
    """Soundings, inversions and interpretations for (id, easting, northing,
    elevation, resistivities, thicknesses) stations."""
    import numpy as np

    from groundwater.models import LayeredModel, VESSounding
    from groundwater.ves import interpret_model
    from groundwater.ves.forward import forward_schlumberger, forward_wenner
    from groundwater.ves.inversion import InversionResult

    ab2 = np.array([1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 25, 32, 40, 50, 65, 80, 100.0])
    forward = forward_wenner if array_type == "wenner" else forward_schlumberger
    soundings, inversions, interps = [], [], []
    for sid, e, n, z, rho, h in stations:
        site = SiteMetadata(community="Kuntolo", district="Bombali",
                            easting=e, northing=n, elevation_m=z)
        model = LayeredModel(resistivities=np.array(rho, float),
                             thicknesses=np.array(h, float), sounding_id=sid,
                             fit_error_percent=0.5)
        calc = forward(model, ab2)
        sounding = VESSounding(site=site, sounding_id=sid, ab2=ab2,
                               mn=np.full(ab2.size, 0.5), rho_app=calc,
                               array_type=array_type)
        soundings.append(sounding)
        inversions.append(InversionResult(model=model, ab2=ab2, rho_obs=calc,
                                          rho_calc=calc, fit_error_percent=0.5,
                                          n_iterations=1, converged=True))
        interps.append(interpret_model(sounding, model))
    return soundings, inversions, interps


def test_the_study_area_caption_says_what_the_map_carries():
    from groundwater.reporting.geophysical import _study_area_caption

    none = _study_area_caption("Kuntolo", [], "VES 3", ["VES 3", "VES 1"], False)
    assert "with the survey points" not in none and "star" not in none
    assert "No sounding carries a recorded GPS position" in none
    unplaced = _study_area_caption("Kuntolo", ["VES 1", "VES 2"], "VES 3",
                                   ["VES 3", "VES 1"], False)
    assert "The star is" not in unplaced
    assert "The recommended drilling point, VES 3, has no recorded position" in unplaced
    tie = _study_area_caption("Kuntolo", ["VES 1", "VES 2"], "VES 1",
                              ["VES 1", "VES 2"], True)
    assert "neither is starred" in tie and "The star is" not in tie
    starred = _study_area_caption("Kuntolo", ["VES 1", "VES 2"], "VES 1",
                                  ["VES 1", "VES 2"], False)
    assert "The star is the recommended drilling point, VES 1." in starred
    assert starred.startswith("Study area at Kuntolo, with the survey points and its location in "
                              "Sierra Leone inset. ")
    # soundings in every corner leave no room for the thumbnail of the country
    bare = _study_area_caption("Kuntolo", ["VES 1", "VES 2"], "VES 1", ["VES 1", "VES 2"], False, False)
    assert bare == starred.replace(" and its location in Sierra Leone inset", "")


def test_the_study_area_caption_shows_no_star_that_is_beyond_the_map():
    """A sounding farther off than the map reaches has a position, and is not
    on the map all the same. The caption said that it was, and starred."""
    from groundwater.reporting.geophysical import _study_area_caption

    one = _study_area_caption("Kuntolo", ["VES 1"], "VES 3", ["VES 3", "VES 1"], False, True, ["VES 3"])
    assert one == ("Study area at Kuntolo, with the survey points and its location in Sierra Leone "
                   "inset. The recommended drilling point, VES 3, is beyond the edge of the map.")
    tie = _study_area_caption("Kuntolo", ["VES 1"], "VES 3", ["VES 3", "VES 1"], True, True, ["VES 3"])
    assert tie.endswith("so neither is starred. VES 3 is beyond the edge of the map.")
    both = _study_area_caption("Kuntolo", [], "VES 3", ["VES 3", "VES 1"], True, False, ["VES 1", "VES 3"])
    assert both.startswith("Study area at Kuntolo. VES 3 and VES 1 cannot be told apart")
    assert both.endswith("VES 3 and VES 1 are beyond the edge of the map.")
    assert "recorded" not in one + tie + both


def test_the_survey_report_tells_of_a_sounding_beyond_its_map(tmp_path, monkeypatch):
    from docx import Document

    from groundwater.reporting import build_geophysical_report, geophysical
    from groundwater.reporting.geophysical import GeophysicalReportInputs

    told, caption_of = [], geophysical._study_area_caption
    monkeypatch.setattr(geophysical, "_study_area_caption",
                        lambda *given: told.append(given) or caption_of(*given))
    # the best point's northing has a digit wrong, and stands 90 km to the south
    soundings, inversions, interps = _stations([
        ("VES 1", 178000, 1000000, 60, [400, 2500, 5000], [2, 6]),
        ("VES 2", 178100, 910000, 60, [400, 60, 3000], [2, 40])])
    path = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions, interpretations=interps,
                                figures_dir=tmp_path / "figures"), tmp_path / "survey.docx")
    (_, marked, *_, beyond), = told
    assert (marked, beyond) == (["VES 1"], ["VES 2"])
    text = "\n".join(p.text for p in Document(path).paragraphs)
    assert "The recommended drilling point, VES 2, is beyond the edge of the map." in text
    assert "The star is the recommended drilling point" not in text
    assert "2 soundings of 2 carry a recorded GPS position, marked on the study area map except VES 2" in text


def test_subsurface_captions_are_written_from_the_figure():
    from groundwater.mapping import MapPoint
    from groundwater.reporting.geophysical import _subsurface_caption

    line = [MapPoint("VES 1", 0.0, 0.0, 10.0), MapPoint("VES 2", 100.0, 0.0, 12.0),
            MapPoint("VES 3", 200.0, 0.0, 14.0)]
    caption, surface = _subsurface_caption("Depth to bedrock.", line)
    assert not surface
    assert "blanked" not in caption and "no surface is drawn" in caption
    area = [MapPoint("VES 1", 0.0, 0.0, 10.0), MapPoint("VES 2", 100.0, 0.0, 12.0),
            MapPoint("VES 3", 40.0, 120.0, 14.0, minimum=True)]
    caption, surface = _subsurface_caption("Aquifer thickness.", area)
    assert surface and "blanked outside the ground they enclose" in caption
    assert "The value at VES 3 is a minimum" in caption


def test_the_model_captions_give_the_depth_drawn():
    from groundwater.reporting.geophysical import _drawn_depth_text

    _s, _i, (shallow, deep) = _stations([
        ("VES 1", 178000.0, 1e6, 70.0, [320, 60, 4200], [2.5, 16]),
        ("VES 2", 178100.0, 1e6, 70.0, [320, 60, 4200], [2.5, 58.5]),
    ])
    assert _drawn_depth_text(shallow.model, shallow) == (
        "to the depth of investigation (50 m)")
    text = _drawn_depth_text(deep.model, deep)
    assert text.startswith("to 75.2 m so that the deepest fitted interface stays on it")
    assert "depth of investigation (50 m)" in text


def test_a_report_whose_best_point_has_no_position_stars_nothing(tmp_path):
    """VES 3 ranks first and carries no GPS: neither caption may name a star
    that is not drawn, nor pass it to the runner-up."""
    from groundwater.reporting.geophysical import (
        GeophysicalReportInputs,
        build_geophysical_report,
    )

    soundings, inversions, interps = _stations([
        ("VES 1", 178000.0, 1000000.0, 70.0, [320, 150, 4200], [2.5, 6]),
        ("VES 2", 178080.0, 1000040.0, 72.0, [320, 160, 4200], [2.5, 5]),
        ("VES 3", None, None, None, [320, 60, 4200], [2.5, 20]),
    ])
    path = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path),
        tmp_path / "nopos.docx",
    )
    text = _text(path)
    assert "The star is" not in text
    assert "The recommended drilling point, VES 3, has no recorded position" in text
    assert "The recommended target, VES 3, has no recorded position" in text
    # no survey point map was supplied, so the sentence does not point at one
    assert "plotted on the survey point map" not in text
    assert "2 soundings of 3 carry a recorded GPS position" in text


def test_a_wenner_survey_far_apart_is_captioned_and_refused_honestly(tmp_path):
    """Two Wenner pegs 20.7 km apart, neither reaching basement: the curve is
    a Wenner curve, the ground profile is refused like the section, and the
    depth-to-bedrock refusal names the basement rather than the GPS."""
    from groundwater.reporting.geophysical import (
        GeophysicalReportInputs,
        build_geophysical_report,
    )

    soundings, inversions, interps = _stations([
        ("A (1)", 708958.0, 926355.0, 71.0, [320, 60], [2.5]),
        ("B (2)", 727012.0, 916125.0, 68.0, [320, 70], [3.0]),
    ], array_type="wenner")
    path = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path),
        tmp_path / "wenner.docx",
    )
    text = _text(path)
    assert "Wenner array VES curve and model at point A (1)" in text
    assert "Schlumberger array VES curve" not in text
    assert "The Wenner spacing a is that spacing, not a depth." in text
    assert "Ground surface along the survey traverse" not in text
    assert "Ground profile: the levelled stations are 20,751 m apart" in text
    assert "so they have no depth to bedrock" in text


def test_the_development_record_span_reads_the_times_it_has():
    """A blank first start printed "( to 18:00)", and a record kept with
    points ("17.00") said nothing at all."""
    from groundwater.reporting.completion import _record_span

    assert _record_span([("", "17:17", "", "Muddy"), ("17:17", "18:00", "2.5", "Clear")]) == (
        "The record covers 43 minutes (17:17 to 18:00).")
    assert _record_span([("17.00", "17.17", "", "Muddy"), ("17.17", "18.00", "", "Clear")]) == (
        "The record covers 1 h 00 min (17:00 to 18:00).")
    assert _record_span([("17h00", "18h30", "", "")]) == (
        "The record covers 1 h 30 min (17:00 to 18:30).")
    assert _record_span([("", "", "", "")]) == ""


def test_a_result_that_was_not_quantified_reaches_the_documents(sample_data, tmp_path):
    """TNTC and ">50" were printed as "n/a" in the quality, completion and
    handover tables: the one thing the laboratory said about them was lost."""
    from groundwater.ingestion import read_drilling_workbook
    from groundwater.reporting.completion import CompletionReportInputs, build_completion_report
    from groundwater.reporting.handover import HandoverReportInputs, build_handover_report
    from groundwater.reporting.quality import QualityReportInputs, build_quality_report

    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    quality = assess_sample(_sample(
        WaterQualityResult("E. coli", 0.0, "CFU/100 mL"),
        WaterQualityResult("Arsenic", 0.001, "mg/L"),
        WaterQualityResult("Fluoride", 0.3, "mg/L"),
        WaterQualityResult("Nitrate (as NO3)", None, "mg/L", greater_than=50.0),
        WaterQualityResult("Total coliforms", None, "CFU/100 mL", greater_than=0.0),
    ))
    documents = [
        build_quality_report(QualityReportInputs(
            assessment=quality, figures_dir=tmp_path, include_diagrams=False),
            tmp_path / "q.docx"),
        build_completion_report(CompletionReportInputs(
            log=log, figures_dir=tmp_path, quality=quality), tmp_path / "c.docx"),
        build_handover_report(HandoverReportInputs(
            site=log.site, log=log, quality=quality, figures_dir=tmp_path),
            tmp_path / "h.docx"),
    ]
    for path in documents:
        rows = {row.cells[0].text: row.cells[1].text
                for table in Document(str(path)).tables for row in table.rows}
        assert rows["Nitrate (as NO3)"] == ">50", path.name
        assert rows["Total coliforms"] == "detected", path.name


def test_the_conclusions_name_the_rock_the_geology_section_names():
    """Rokel stands on the Bullom Group by the report's own maps and text, and
    the conclusions said the Freetown Complex, because they went by the
    district; and they looked for water in fractured bedrock under sand."""
    rokel = SiteMetadata(community="Rokel", district="Western Area",
                         easting=708958, northing=926355, utm_zone=28)
    assert _formation_line(rokel, "") == "The geological map puts the site on this unit: Bullom Group."
    assert _on_sediment(rokel)
    assert "how thick the saturated sands and gravels are" in _geology_for(rokel, "")
    assert "weathered zone" not in _geology_for(rokel, "")
    # rock: the peninsula's hills, by their position and by their district
    hills = SiteMetadata(community="X", district="Western Area Rural",
                         easting=700400, northing=929000, utm_zone=28)
    assert "Freetown Layered Complex" in _formation_line(hills, "")
    assert not _on_sediment(hills)
    assert "thickness of the weathered zone" in _geology_for(hills, "")
    assert "Freetown Basic Complex" in _formation_line(SiteMetadata(district="Western Area Rural"), "")
    # nothing to go by, and a section the analyst wrote
    assert _formation_line(SiteMetadata(district="Bo"), "") == ""
    assert _formation_line(rokel, "my own words") == ""


def test_a_column_is_as_wide_as_its_contents_ask():
    """Seven equal columns gave the driller's words for the ground the same
    room as the hole's diameter, and ran them to five lines a row."""
    log = [["0-5", "5", "13:30", "13:35", "1", "Light colour granite, slightly weathered, fractured", '6.5"']]
    header = ["Depth (m)", "Interval (m)", "From", "To", "Rate (m/min)", "Sample description", "Diameter"]
    widths = column_widths(log, header, 8.5)
    assert sum(widths) == pytest.approx(16.0, abs=0.05)
    assert max(widths) == widths[5] > 3 * widths[2]
    # words that outgrow the page still leave every column a share of it
    crowded = column_widths([["1"] * 6], ["Averyveryveryveryverylongheading"] * 6, 9.5)
    assert sum(crowded) == pytest.approx(16.0, abs=0.05) and min(crowded) > 2.5
    assert column_widths([["", None]], None, 9.5) == [8.0, 8.0]


def test_no_word_of_a_table_is_broken_by_its_column(tmp_path):
    """The bill's codes came out as "MOB" over "2", and the payment certificate
    had "Measure" over "d" in a column of 1.4 cm set by hand."""
    def holds(text, width, size):
        # the widths of the bold letters of the reports' typeface
        em = sum({"M": 0.874, "O": 0.676, "B": 0.561, "2": 0.507, "e": 0.503, "a": 0.494, "s": 0.399, "u": 0.537,
                  "r": 0.355, "d": 0.537}[letter] for letter in text)
        return em * size * 2.54 / 72 + 0.38 <= width

    bill = [["MOB2", "Mobilisation of the drilling rig, the crew and the compressor to the site and back", "trip", "1"]]
    assert holds("MOB2", column_widths(bill, ["Code", "Description", "Unit", "Quantity"], 8.5)[0], 8.5)
    header = ["Code", "Description", "Unit", "Planned", "Measured"]
    row = [["DRL1", "Drilling in overburden", "m", "70", "68.5"]]
    widths = column_widths(row, header, 8.5, [1.6, 10.2, 1.2, 1.6, 1.4])
    assert holds("Measured", widths[4], 8.5) and sum(widths) == pytest.approx(16.0, abs=0.05)
    # widths that hold their words are the ones that were asked for
    assert column_widths([["SWL", "Static water level"]], ["Term", "Meaning"], 9.0, [3.5, 12.0]) == [3.5, 12.0]


def test_a_report_page_does_not_break_a_table_a_figure_or_a_signature(tmp_path):
    """What a client saw: a row cut across two pages, a table going on with
    no header over it, a caption without its figure, and a line to sign with
    the name on the next page."""
    from PIL import Image

    picture = tmp_path / "p.png"
    Image.new("RGB", (20, 10), "white").save(picture)
    rb = ReportBuilder(title="t")
    rb.table([[str(i), "word"] for i in range(30)], header=["No.", "What"], caption="Long.")
    rb.table([["a", "b"], ["c", "d"]], header=["No.", "What"])
    rb.header_block_table([("Client", "X"), ("Date", "Y"), ("Place", "Z")])
    rb.figure(picture, "A figure.")
    rb.signature_block(name="N", role="Geologist", organisation="O")
    d = Document(str(rb.save(tmp_path / "t.docx")))

    def held(row):
        return [p.paragraph_format.keep_with_next is True for c in row.cells for p in c.paragraphs]

    def marked(row, tag):
        return bool(row._tr.xpath(f"./w:trPr/w:{tag}"))

    long, short, block = d.tables
    for table in d.tables:
        assert all(marked(row, "cantSplit") for row in table.rows)
        for k, row in enumerate(table.rows):
            assert set(held(row)) == {keeps_with_next_row(k, len(table.rows))}, k
    assert [marked(row, "tblHeader") for row in long.rows[:2]] == [True, False]
    assert marked(short.rows[0], "tblHeader") and not marked(block.rows[0], "tblHeader")
    # short tables stand whole; the long one breaks between rows, never at its ends
    assert [keeps_with_next_row(k, 3) for k in range(3)] == [True, True, False]
    assert [k for k in range(31) if keeps_with_next_row(k, 31)] == [0, 1, 29]

    body = [p for p in d.paragraphs]
    figure = next(p for p in body if p._p.xpath(".//w:drawing"))
    assert figure.paragraph_format.keep_with_next
    assert next(p for p in body if p.text.startswith("Table 1.")).paragraph_format.keep_with_next
    start = next(i for i, p in enumerate(body) if p.text == "REPORT SUBMITTED BY:")
    signed = body[start:]
    assert [p.text for p in signed][-2:] == ["Geologist", "O"]
    assert all(p.paragraph_format.keep_with_next for p in signed[:-1])
    assert not signed[-1].paragraph_format.keep_with_next


def test_a_page_break_takes_no_line_of_its_own(tmp_path):
    """After a table that ends at the foot of its page, the empty line under
    the table and the break made a page with nothing on it. What opens a page
    stands at the top of it."""
    rb = ReportBuilder(title="t")
    rb.table([["a", "b"]], header=["No.", "What"])
    rb.page_break()
    rb.heading("After a table")
    rb.paragraph("words")
    rb.page_break()
    rb.paragraph("After words", bold=True)
    rb.page_break()
    rb.table([["c", "d"]])
    d = Document(str(rb.save(tmp_path / "t.docx")))
    assert [(p.text, bool(p.paragraph_format.page_break_before)) for p in d.paragraphs] == [
        ("After a table", True), ("words", False), ("After words", True), ("", False), ("", False)]
    opening = d.paragraphs[0]
    assert opening.paragraph_format.space_before == 0
    assert opening._p.getprevious() is d.tables[0]._tbl
    # a table cannot carry the mark, so before one the break keeps its line
    assert d.tables[1]._tbl.getprevious() is d.paragraphs[3]._p
