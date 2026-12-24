"""The decisions signed on the Depth Spine, in the reports that print them."""

from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from docx import Document

from groundwater.config import DesignRules
from groundwater.costing import estimate_borehole_cost, inputs_from_design
from groundwater.depth_spine.projects import load
from groundwater.design import design_borehole
from groundwater.quality import assess_sample
from groundwater.signoff import (
    contract_decision, recommendation, REPORT_STAGES, sign_off_lines, superseded, to_sign,
)
from groundwater.text import phrase, phrase_table

REPO = Path(__file__).resolve().parents[1]

FIGURES = {
    "analysis": SimpleNamespace(yield_recommendation=SimpleNamespace(
        safe_yield_m3_per_h=0.39, yield_range_text="0.39 m3/h (range 0.3 to 0.45)")),
    "assessment": SimpleNamespace(verdict_state="aesthetic"),
    "estimate": SimpleNamespace(price_usd=9462.5, items=[], overheads_percent=15.0, margin_percent=20.0),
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


def test_a_verdict_whose_sample_is_gone_says_so(dr_timbo, tmp_path: Path):
    """The handover report has no water quality analysis to show, and printed
    a signed verdict on the water with nothing beside it."""
    from groundwater.reporting.handover import build_handover_report, HandoverReportInputs

    figures = _figures(dr_timbo)
    decisions = {stage: _signed(stage, figures) for stage in ("design", "quality")}
    report = build_handover_report(
        HandoverReportInputs(site=dr_timbo.log.site, log=dr_timbo.log, design=figures["design"],
                             pumping=dr_timbo.analysis, decisions=decisions, figures_dir=tmp_path),
        tmp_path / "handover.docx")
    text = _text(Document(str(report)))
    gone = phrase("signoff.figures_gone", label="Water quality verdict")
    assert "Water quality results are reported separately." in text
    assert "Not suitable for drinking" in text and gone in text
    assert "to be signed again" not in text
    # the same of a design and a price that are not there to compare
    for report, stage in (("pumping", "design"), ("costing", "costing")):
        [note] = sign_off_lines(report, {stage: _signed(stage, figures)}, analysis=dr_timbo.analysis)[1]
        assert note == phrase("signoff.figures_gone", label=phrase_table("signoff.stages")[stage])


@pytest.fixture(scope="module")
def dr_timbo():
    sample = load("dr_timbo")
    return replace(sample, assessment=assess_sample(sample.quality))


def _figures(sample, **change):
    """The sample's figures, its design made with ``change``."""
    given = {"log": sample.log, "static_water_level_m": 9.44, "pump_intake_m": 54.0,
             "quality": sample.assessment, **change}
    design = design_borehole(**given)
    return {"design": design, "analysis": sample.analysis, "assessment": sample.assessment,
            "estimate": estimate_borehole_cost(inputs_from_design(design))}


def _signed(stage, figures, **more):
    now = to_sign(stage, **figures)
    return {**_record(stage, value=now["recommended"], recommended=now["recommended"]),
            "detail": now["detail"], **more}


@pytest.mark.parametrize("change, before, after", [
    # a larger annual swing, a corrected log, a sample taken out, a casing chosen in the settings
    ({"pump_intake_m": 55.0}, "pump intake 54 m", "pump intake 55 m"),
    ({"screens_m": [(25.0, 45.0), (59.0, 63.0)], "pump_intake_m": 52.0},
     "screens 25-35, 48-53, 59-63 m; pump intake 54 m", "screens 25-45, 59-63 m; pump intake 52 m"),
    ({"quality": None}, "rising main stainless steel", "rising main galvanised iron"),
    ({"rules": DesignRules(casing_diameter_in=4.0)}, "casing 5 in uPVC", "casing 4 in uPVC"),
])
def test_a_signature_is_of_the_design_it_was_put_to(dr_timbo, change, before, after):
    """Only the yield was compared. The screens, the intake, the casing and
    the rising main could all change under a signature, and the reports
    printed the name as if it stood on the new design."""
    signed = _signed("design", _figures(dr_timbo))
    now = _figures(dr_timbo, **change)
    assert signed["recommended"] == recommendation("design", analysis=dr_timbo.analysis)
    for report in ("completion", "pumping", "handover"):
        assert sign_off_lines(report, {"design": signed}, **_figures(dr_timbo))[1] == []
        [note] = sign_off_lines(report, {"design": signed}, **now)[1]
        assert note == phrase("signoff.superseded", label="Design and safe yield", before=before, now=after)
    # a decision from an older file does not say what it was signed on
    older = {key: value for key, value in signed.items() if key != "detail"}
    assert sign_off_lines("completion", {"design": older}, **now)[1] == []


def test_a_signature_is_of_the_bill_behind_the_price(dr_timbo):
    """Five metres more screen and five less casing can cost the same to the
    dollar, and the price then read as accepted on a bill nobody had seen."""
    figures = _figures(dr_timbo)
    signed, estimate = _signed("costing", figures), figures["estimate"]
    lines = {line.code: line for line in estimate.items}
    casing, screen = lines["CAS1"], lines["CAS2"]
    # the money of five metres of casing, in screen
    more = 5.0 * casing.unit_cost_usd / screen.unit_cost_usd
    moved = replace(estimate, items=[
        replace(line, quantity=line.quantity - 5.0) if line is casing
        else replace(line, quantity=line.quantity + more) if line is screen else line for line in estimate.items])
    assert recommendation("costing", estimate=moved) == signed["recommended"]
    assert sign_off_lines("costing", {"costing": signed}, estimate=estimate)[1] == []
    [note] = sign_off_lines("costing", {"costing": signed}, estimate=moved)[1]
    assert "recommended uPVC plain casing supplied and installed, 51.5 m at US$ 12.00; uPVC screen" in note
    assert "and recommends uPVC plain casing supplied and installed, 46.5 m at US$ 12.00; uPVC screen" in note
    # the lines in another order are the same bill, and a line of its own has none to stand beside
    assert superseded(signed, to_sign("costing", estimate=replace(estimate, items=estimate.items[::-1]))) is None
    fewer = replace(estimate, items=[line for line in estimate.items if line is not casing])
    dropped = {**signed, "recommended": recommendation("costing", estimate=fewer)}
    assert superseded(dropped, to_sign("costing", estimate=fewer))[1] == phrase("signoff.no_such_line")


_THE_OTHER_COPIES = r"""
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
const [root, cases] = [process.argv[2], JSON.parse(readFileSync(process.argv[3], 'utf8'))];
const sandbox = vm.createContext({ console });
for (const name of ['gwt-data', 'gwt-core']) {
  vm.runInContext(readFileSync(`${root}/docs/js/${name}.js`, 'utf8'), sandbox);
}
const component = await import(pathToFileURL(`${root}/ui/depth-spine/src/domain/decision.ts`).href);
console.log(JSON.stringify([sandbox.GWT.core.superseded, component.superseded]
  .map((rule) => cases.map(([record, now]) => rule(record, now)))));
"""


def test_the_page_the_component_and_the_reports_hold_a_signature_to_the_same(dr_timbo, tmp_path: Path):
    """The rule is in three places: here, in the browser app's engine and in
    the Depth Spine component. A decision that one of them calls out of date
    is out of date for all."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed; run `node --version` to check")
    # from 22.18 on, node reads the component's TypeScript as it is, by
    # dropping its types
    version = subprocess.run([node, "--version"], check=True, capture_output=True, text=True).stdout.strip()
    if [int(n) for n in version.lstrip("v").split(".")[:2]] < [22, 18]:
        pytest.skip(f"node {version} cannot read TypeScript; run `node --version` to check for 22.18 or newer")
    figures, moved = _figures(dr_timbo), _figures(dr_timbo, pump_intake_m=55.0, quality=None)
    price = {"recommended": "US$ 1", "detail": "a, 1 m at US$ 1.00; b, 1 m at US$ 0.00"}
    cases = [
        [_signed(stage, figures), to_sign(stage, **now)]
        for stage in ("design", "quality", "costing") for now in (figures, moved)
    ] + [
        [_record("design", recommended="0.5 m3/h"), to_sign("design", **figures)],
        [_record("design", detail=None), to_sign("design", **FIGURES, design=figures["design"])],
        [price, {"recommended": "US$ 1", "detail": "b, 1 m at US$ 0.00; a, 1 m at US$ 1.00"}],
        [price, {"recommended": "US$ 1", "detail": "a, 1 m at US$ 1.00"}],
        [_signed("quality", figures), to_sign("quality")],
        [price, {"recommended": "US$ 1", "detail": None}],
    ]
    here = [superseded(record, now) for record, now in cases]
    assert [bool(changed) for changed in here] == [
        False, True, False, False, False, True, True, False, False, True, True, True]
    script, given = tmp_path / "rule.mjs", tmp_path / "cases.json"
    script.write_text(_THE_OTHER_COPIES, encoding="utf-8")
    given.write_text(json.dumps(cases), encoding="utf-8")
    ran = subprocess.run([node, "--no-warnings", str(script), str(REPO), str(given)],
                         check=True, capture_output=True, text=True, timeout=120)
    browser, component = json.loads(ran.stdout)
    assert browser == component == json.loads(json.dumps(here))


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
    from groundwater.hydraulics import analyse_pumping_test
    from groundwater.ingestion import read_drilling_workbook, read_pumping_workbook, read_quality_workbook
    from groundwater.procurement import certify, contract_from_estimate, Measurement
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
    now = {"design": design, "analysis": analysis, "assessment": quality, "estimate": estimate}
    decisions = {
        stage: {"stage": stage, "status": "accepted", "value": f"the {stage} as signed",
                "signatory": "A. Kamara", "at": "2026-01-15 09:30", "clean": True, **to_sign(stage, **now)}
        for stage in ("design", "quality", "costing")
    }
    more = {"figures_dir": tmp_path, "decisions": decisions}
    measured = [Measurement(contract.lines[0].code, 1.0)]
    built = {
        "completion": build_completion_report(
            CompletionReportInputs(log=log, design=design, pumping=analysis, quality=quality, **more),
            tmp_path / "completion.docx"),
        "pumping": build_pumping_report(PumpingReportInputs(analysis=analysis, design=design, **more),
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
                contract=contract, awarded=decisions["costing"],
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


def test_a_certificate_prints_the_price_signed_for_its_contract(dr_timbo, tmp_path: Path):
    """The certificate was held to today's estimate. One rate changed after
    the award, and it said that the price had to be signed again beside a
    contract sum that was the signed one; a screen moved, and the decision
    was not printed at all."""
    from groundwater.procurement import certify, contract_from_estimate, Measurement
    from groundwater.reporting.procurement import build_payment_certificate, PaymentCertificateInputs

    figures = _figures(dr_timbo)
    contract = contract_from_estimate(figures["estimate"], "C-1")
    signed = _signed("costing", figures)
    price, dearer = signed["value"], {**signed, "value": "US$ 9,999", "recommended": "US$ 9,999"}

    def printed(awarded, present) -> tuple[list[str], str]:
        document = Document(str(build_payment_certificate(
            PaymentCertificateInputs(
                contract=contract, awarded=awarded, decisions={"costing": present} if present else None,
                certificate=certify(contract, [Measurement("MOB", 1.0)], number=1, date="2026-02-01")),
            tmp_path / "certificate.docx")))
        text = _text(document)
        assert "to be signed again" not in text
        values = [row.cells[2].text for table in document.tables for row in table.rows
                  if row.cells[0].text == "Price to client"]
        return values, text

    differs = phrase("signoff.contract_differs", label="Price to client", value="US$ 9,999", contract=price)
    for awarded, present in ((signed, dearer), (signed, None), (None, signed), (dearer, signed)):
        values, text = printed(awarded, present)
        assert values == [price] and "the contract was awarded at" not in text
    # a price put to another sum than the contract's says so, and one signed
    # later on another price is not this contract's
    values, text = printed(dearer, None)
    assert values == ["US$ 9,999"] and differs in text
    assert printed(None, dearer)[0] == []


def test_a_certificate_says_where_the_price_was_signed_on_another_bill(dr_timbo):
    """A line more and a line less can come to the same sum. The certificate
    held the price signed to the sum alone, and printed a name beside a bill
    that nobody had signed."""
    from groundwater.procurement import contract_from_estimate

    figures = _figures(dr_timbo)
    contract = contract_from_estimate(figures["estimate"], "C-1")
    signed = _signed("costing", figures)
    assert signed["detail"] == contract.bill == contract.as_dict()["bill"]
    screen = next(line for line in signed["detail"].split("; ") if "screen" in line)
    another = {**signed, "detail": signed["detail"].replace(screen, "uPVC screen, 99 m at US$ 1.00")}
    without = {key: value for key, value in signed.items() if key != "detail"}

    def printed(awarded, present) -> tuple[int, list[str]]:
        rows, notes = sign_off_lines(
            "procurement", {"costing": contract_decision(awarded, present, contract)}, contract=contract)
        return len(rows), notes

    differs = phrase("signoff.contract_bill_differs", label="Price to client",
                     before="uPVC screen, 99 m at US$ 1.00", now=screen)
    assert printed(another, None) == (1, [differs])
    # one signed on the contract's bill since then is taken, and one signed on
    # another bill is not this contract's
    assert printed(another, signed) == printed(signed, another) == printed(None, signed) == (1, [])
    assert printed(None, another) == (0, [])
    # held to the sum alone where either of the two keeps no bill
    assert printed(without, None) == (1, [])
    contract.bill = ""
    assert printed(another, None) == (1, [])


def test_a_contract_at_half_a_dollar_is_at_the_price_it_was_awarded_at():
    """The price is worked out in one step and the contract line by line, so
    their last digits differ, and half a dollar rounds up or down by them."""
    for price, total in ((9487.5, 9487.499999999998), (9462.5, 9462.500000000002)):
        now = recommendation("costing", estimate=SimpleNamespace(price_usd=price))
        record = _record("costing", value=now, recommended=now)
        _, notes = sign_off_lines("procurement", {"costing": record}, contract=SimpleNamespace(sum_usd=total, bill=""))
        assert notes == []


def test_a_long_dash_is_printed_with_one_space_a_side(tmp_path: Path):
    from groundwater.reporting.docx_utils import ReportBuilder

    rb = ReportBuilder(title="A verdict")
    rb.sign_off("quality", {"quality": _record("quality")}, **FIGURES)
    text = _text(Document(str(rb.save(tmp_path / "verdict.docx"))))
    assert "Potable - acceptability exceeded" in text
