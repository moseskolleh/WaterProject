"""The decisions signed on the Depth Spine, in the reports that print them."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from docx import Document

from groundwater.signoff import recommendation, REPORT_STAGES, sign_off_lines
from groundwater.text import phrase, phrase_table

FIGURES = {
    "analysis": SimpleNamespace(yield_recommendation=SimpleNamespace(
        safe_yield_m3_per_h=0.39, yield_range_text="0.39 m3/h (range 0.3 to 0.45)")),
    "assessment": SimpleNamespace(verdict_state="aesthetic"),
    "estimate": SimpleNamespace(price_usd=9462.5),
}


def _record(stage, **more):
    now = recommendation(stage, **FIGURES)
    return {"stage": stage, "status": "accepted", "value": now, "recommended": now,
            "signatory": "A. Kamara, hydrogeologist", "at": "2026-01-15 09:30", "clean": True, **more}


def _text(document) -> str:
    cells = [c.text for t in document.tables for row in t.rows for c in row.cells]
    return "\n".join([p.text for p in document.paragraphs] + cells)


def test_what_is_signed_is_what_the_figures_say():
    assert recommendation("design", **FIGURES) == "0.39 m3/h (range 0.3 to 0.45)"
    assert recommendation("quality", **FIGURES) == "Potable — acceptability exceeded"
    # rounded half to even, as the browser rounds it
    assert recommendation("costing", **FIGURES) == "US$ 9,462"
    # a design stands before its pumping test does; a verdict and a price do not
    assert recommendation("design") == phrase("signoff.yield_pending")
    dry = SimpleNamespace(yield_recommendation=SimpleNamespace(safe_yield_m3_per_h=None))
    assert recommendation("design", analysis=dry) == phrase("signoff.yield_pending")
    assert recommendation("quality") is recommendation("costing") is None
    with pytest.raises(ValueError, match="geology"):
        recommendation("geology")


def test_a_decision_is_printed_with_its_name_and_its_day():
    rows, notes = sign_off_lines("handover", {s: _record(s) for s in ("design", "quality", "costing")},
                                 **FIGURES)
    assert rows == [
        ["Design and safe yield", "Accepted", "0.39 m3/h (range 0.3 to 0.45)",
         "A. Kamara, hydrogeologist\n2026-01-15 09:30 UTC"],
        ["Water quality verdict", "Accepted", "Potable — acceptability exceeded",
         "A. Kamara, hydrogeologist\n2026-01-15 09:30 UTC"],
    ]
    assert notes == []
    for nothing in (None, {}, {"costing": _record("costing")}):
        assert sign_off_lines("handover", nothing, **FIGURES) == ([], [])
    assert sign_off_lines("geophysical", {"design": _record("design")}, **FIGURES) == ([], [])


def test_another_value_is_printed_with_what_it_replaced_and_why():
    record = _record("costing", status="overridden", value="US$ 9,000",
                     reason="US$ 462 of access works is the client's.", clean=False)
    rows, notes = sign_off_lines("procurement", {"costing": record}, **FIGURES)
    assert rows[0][:3] == ["Price to client", "Overridden", "US$ 9,000"]
    assert notes == [
        "Price to client: the toolkit recommended US$ 9,462. US$ 462 of access works is the client's.",
        "Price to client: signed while a check on the figures was still flagged.",
    ]


def test_a_signature_on_figures_that_have_moved_says_so():
    """A report built after a new pumping test printed the yield signed
    before it as if it were the report's own."""
    old = _record("design", value="0.5 m3/h", recommended="0.5 m3/h")
    rows, [note] = sign_off_lines("completion", {"design": old}, **FIGURES)
    assert rows[0][2] == "0.5 m3/h"
    assert "0.5 m3/h then" in note and "0.39 m3/h (range 0.3 to 0.45) now" in note
    # a report that has no figure to compare it with says nothing of it
    assert sign_off_lines("procurement", {"costing": _record("costing", recommended="US$ 1")})[1] == []


def test_the_page_names_the_reports_that_print_a_decision():
    """The page says where a decision is printed; the reports go by
    REPORT_STAGES."""
    named = {"completion": "completion", "pumping": "pumping test", "quality": "water quality",
             "handover": "handover", "costing": "cost estimate", "procurement": "payment certificate"}
    assert set(named) == set(REPORT_STAGES)
    for stage, reports in phrase_table("signoff.printed_in").items():
        assert {kind for kind, name in named.items() if name in reports} == {
            kind for kind, stages in REPORT_STAGES.items() if stage in stages}, stage


def test_each_report_prints_the_decisions_behind_its_figures(sample_data, tmp_path: Path):
    from groundwater.costing import estimate_borehole_cost, inputs_from_design
    from groundwater.design import design_borehole
    from groundwater.hydraulics import analyse_pumping_test
    from groundwater.ingestion import read_drilling_workbook, read_pumping_workbook, read_quality_workbook
    from groundwater.procurement import certify, contract_from_estimate, Measurement
    from groundwater.quality import assess_sample
    from groundwater.reporting.completion import build_completion_report, CompletionReportInputs
    from groundwater.reporting.costing import build_cost_report, CostReportInputs
    from groundwater.reporting.handover import build_handover_report, HandoverReportInputs
    from groundwater.reporting.procurement import build_payment_certificate, PaymentCertificateInputs
    from groundwater.reporting.pumping import build_pumping_report, PumpingReportInputs
    from groundwater.reporting.quality import build_quality_report, QualityReportInputs

    folder = sample_data / "dr_timbo"
    log = read_drilling_workbook(folder / "dr_timbo_drilling_log.xlsx")
    analysis = analyse_pumping_test(read_pumping_workbook(folder / "dr_timbo_constant_test.xlsx"))
    quality = assess_sample(read_quality_workbook(folder / "dr_timbo_water_quality.xlsx"))
    design = design_borehole(log=log)
    estimate = estimate_borehole_cost(inputs_from_design(design))
    contract = contract_from_estimate(estimate, "C-1")
    now = {"analysis": analysis, "assessment": quality, "estimate": estimate}
    decisions = {
        stage: {"stage": stage, "status": "accepted", "value": f"the {stage} as signed",
                "recommended": recommendation(stage, **now), "signatory": "A. Kamara",
                "at": "2026-01-15 09:30", "clean": True}
        for stage in ("design", "quality", "costing")
    }
    more = {"figures_dir": tmp_path, "decisions": decisions}
    measured = [Measurement(contract.lines[0].code, 1.0)]
    built = {
        "completion": build_completion_report(
            CompletionReportInputs(log=log, design=design, pumping=analysis, quality=quality, **more),
            tmp_path / "completion.docx"),
        "pumping": build_pumping_report(PumpingReportInputs(analysis=analysis, **more),
                                        tmp_path / "pumping.docx"),
        "quality": build_quality_report(QualityReportInputs(assessment=quality, **more),
                                        tmp_path / "quality.docx"),
        "handover": build_handover_report(
            HandoverReportInputs(site=log.site, log=log, design=design, pumping=analysis, quality=quality,
                                 **more), tmp_path / "handover.docx"),
        "costing": build_cost_report(CostReportInputs(estimate=estimate, site=log.site, **more),
                                     tmp_path / "costing.docx"),
        "procurement": build_payment_certificate(
            PaymentCertificateInputs(
                contract=contract, estimate=estimate, decisions=decisions,
                certificate=certify(contract, measured, number=1, date="2026-02-01")),
            tmp_path / "certificate.docx"),
    }
    assert set(built) == set(REPORT_STAGES)
    for kind, path in built.items():
        document = Document(str(path))
        text = _text(document)
        headings = [p.text for p in document.paragraphs if p.style.name.startswith("Heading")]
        assert sum("Professional Sign-off" in h for h in headings) == 1, (kind, headings)
        for stage in decisions:
            assert (f"the {stage} as signed" in text) == (stage in REPORT_STAGES[kind]), (kind, stage)
        # the figures are the ones they were signed on
        assert "to be signed again" not in text, kind


def test_a_long_dash_is_printed_with_one_space_a_side(tmp_path: Path):
    from groundwater.reporting.docx_utils import ReportBuilder

    rb = ReportBuilder(title="A verdict")
    rb.sign_off("quality", {"quality": _record("quality")}, **FIGURES)
    text = _text(Document(str(rb.save(tmp_path / "verdict.docx"))))
    assert "Potable - acceptability exceeded" in text
