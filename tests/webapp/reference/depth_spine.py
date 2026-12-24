"""The Depth Spine's payload, and the decisions signed on it: the "spine",
"spine_costed" and "sign_off" entries of ``reference.json``.
"""

from __future__ import annotations

from types import SimpleNamespace

from groundwater.costing import load_rates
from groundwater.depth_spine.kept import clean_record
from groundwater.depth_spine.view import build_view, SpineCosting, SpineInputs
from groundwater.design import design_borehole
from groundwater.signoff import contract_decision, recommendation, REPORT_STAGES, sign_off_lines, to_sign

from .common import clean


def fill_spine(out: dict, log, analysis, assessed) -> None:
    """Fill "spine", "spine_costed" and "sign_off": the Depth Spine's payload
    for Dr Timbo, from the log, the pumping analysis and the assessed sample
    build() has already read and written out under their own keys.

    It fills ``out`` in place, where build() calls it: build.py says why."""
    # The Depth Spine payload: the workspace decides nothing on its own, so
    # every figure it draws has to come back identical in the browser.
    spine = build_view(SpineInputs(
        name="Dr Timbo", log=log, analysis=analysis, assessment=assessed,
    ))
    spine_edited = build_view(
        SpineInputs(name="Dr Timbo", log=log, analysis=analysis,
                    assessment=assessed),
        screens_m=[(18.0, 30.0)],
    )
    out["spine"] = {
        "total_depth": clean(spine["section"]["totalDepth"]),
        "domain": clean(spine["section"]["domain"]),
        # the rock each row is logged as, and the bands the drawing draws
        "lithology": [[clean(u["top"]), clean(u["base"]), u["aquifer"], u["class"]]
                      for u in spine["section"]["lithology"]],
        "bands": [[clean(b["top"]), clean(b["base"]), b["class"], b["colour"]]
                  for b in spine["section"]["bands"]],
        "strikes": clean(spine["section"]["waterStrikes"]),
        "segments": [[s["kind"], clean(s["top"]), clean(s["base"])]
                     for s in spine["section"]["segments"]],
        "levels": {k: clean(v) for k, v in spine["section"]["levels"].items()},
        "screen_limits": {k: clean(v)
                          for k, v in spine["section"]["screenLimits"].items()},
        "screens": [[clean(s["top"]), clean(s["base"])]
                    for s in spine["design"]["screens"]],
        "total_screen_m": clean(spine["design"]["totalScreenM"]),
        "screen_share": clean(spine["design"]["screenShare"]),
        "yield_safe": clean(spine["design"]["yield"].get("safeYieldM3PerH")),
        "yield_range": spine["design"]["yield"].get("rangeText"),
        "yield_pump_depth": clean(spine["design"]["yield"].get("pumpDepthM")),
        "methods": [[m["label"], clean(m["transmissivity"])]
                    for m in spine["design"]["yield"].get("methods", [])],
        "design_flags": [[f["level"], f["code"]] for f in spine["design"]["flags"]],
        "cost_direct": clean(spine["costing"]["directCost"]),
        "cost_total": clean(spine["costing"]["totalCost"]),
        "cost_price": clean(spine["costing"]["price"]),
        "cost_per_metre": clean(spine["costing"]["costPerMetre"]),
        "by_stage": [[r["label"], clean(r["amount"]), clean(r["share"])]
                     for r in spine["costing"]["byStage"]],
        "quantity_basis": {k: clean(v)
                           for k, v in spine["costing"]["quantityBasis"].items()},
        "quality_verdict": spine["quality"]["verdict"],
        "quality_health": spine["quality"]["healthExceedances"],
        "quality_aesthetic": spine["quality"]["aestheticExceedances"],
        "quality_ratios": [[r["parameter"], clean(r["ratio"]), r["limitName"],
                            r["limitKind"]] for r in spine["quality"]["rows"]],
        "piper_percent": {k: clean(v)
                          for k, v in spine["quality"]["piper"]["percent"].items()},
        "edited_screens": [[clean(s["top"]), clean(s["base"])]
                           for s in spine_edited["design"]["screens"]],
        "edited_cost_direct": clean(spine_edited["costing"]["directCost"]),
        "edited": spine_edited["edited"],
        "sign_off": spine["signOff"],
        "verdict_choices": spine["quality"]["verdictChoices"],
    }

    # The spine priced with the Costing page's settings rather than its
    # defaults. The Streamlit spine could not be given them, so the price
    # signed there was the catalogue's; the settings travel with the answer
    # so the browser prices with the very same ones.
    _rates = load_rates()
    _edited_rate = (_rates[0].code, round(_rates[0].unit_cost_usd * 1.5, 2))
    spine_settings = {
        "mobilisation_km": 120.0, "rate": list(_edited_rate),
        "overheads": 25.0, "margin": 10.0, "contingency": 5.0, "vat": 15.0,
        "exchange": 25.0, "overburden": 12.0, "wq_samples": 2, "handpumps": 0,
        "development_hours": 8.0, "test_pumping_hours": 36.0,
    }
    spine_costed = build_view(SpineInputs(
        name="Dr Timbo", log=log, analysis=analysis, assessment=assessed,
        mobilisation_distance_km=spine_settings["mobilisation_km"],
        costing=SpineCosting(
            rates=[r.with_likely(_edited_rate[1]) if r.code == _edited_rate[0] else r
                   for r in _rates],
            overheads_percent=spine_settings["overheads"],
            margin_percent=spine_settings["margin"],
            contingency_percent=spine_settings["contingency"],
            vat_percent=spine_settings["vat"],
            exchange_rate_sle_per_usd=spine_settings["exchange"],
            overburden_m=spine_settings["overburden"],
            wq_samples=spine_settings["wq_samples"],
            handpumps=spine_settings["handpumps"],
            development_hours=spine_settings["development_hours"],
            test_pumping_hours=spine_settings["test_pumping_hours"],
        ),
    ))
    out["spine_costed"] = {
        "settings": spine_settings,
        "money": {key: clean(spine_costed["costing"][key])
                  for key in ("directCost", "overheads", "totalCost", "margin",
                              "price", "vat", "costPerMetre", "overheadsPercent",
                              "marginPercent", "contingencyPercent", "vatPercent",
                              "exchangeRate")},
        "quantity_basis": {k: clean(v) for k, v
                           in spine_costed["costing"]["quantityBasis"].items()},
        "items": [[i["code"], clean(i["quantity"]), clean(i["unitCost"]),
                   clean(i["amount"])] for i in spine_costed["costing"]["items"]],
    }

    # What is signed there, and what each report prints of it. The records
    # travel with the answer: one that stands, one signed over another value
    # with a check flagged, and one whose figure has moved since. A design and
    # a price can be of other parts than the ones signed while the yield and
    # the rounded price are the same.
    decisions = {
        "design": {"stage": "design", "status": "overridden", "value": "0.3 m3/h",
                   "recommended": recommendation("design", analysis=analysis),
                   "reason": "The dry season is still to come.",
                   "signatory": "A. Kamara, hydrogeologist", "at": "2026-01-15 09:30", "clean": False},
        "quality": {"stage": "quality", "status": "accepted",
                    "value": recommendation("quality", assessment=assessed),
                    "recommended": recommendation("quality", assessment=assessed),
                    "signatory": "A. Kamara", "at": "2026-01-15 09:32", "clean": True},
        "costing": {"stage": "costing", "status": "accepted", "value": "US$ 9,463",
                    "recommended": "US$ 9,463", "signatory": "A. Kamara",
                    "at": "2026-01-15 09:35", "clean": True},
    }
    # a price on the half dollar: both engines round it to the even one
    estimate = {"price_usd": 9462.5, "overheads_percent": 15.0, "margin_percent": 20.0,
                "items": [{"item": "uPVC screen", "quantity": 19.0, "unit": "m", "unit_cost_usd": 20.0},
                          {"item": "uPVC plain casing", "quantity": 51.5, "unit": "m", "unit_cost_usd": 12.0}]}
    figures = {"analysis": analysis, "assessment": assessed, "design": design_borehole(log=log),
               "estimate": SimpleNamespace(**{**estimate, "items": [
                   SimpleNamespace(**line) for line in estimate["items"]]})}
    signed = {stage: to_sign(stage, **figures) for stage in ("design", "costing")}
    of_other_parts = {
        "quality": decisions["quality"],
        "design": {**decisions["design"], "detail": signed["design"]["detail"].replace(
            "pump intake not known", "pump intake 54 m")},
        "costing": {**decisions["costing"], "value": "US$ 9,462", "recommended": "US$ 9,462",
                    "detail": signed["costing"]["detail"].replace(", 19 m at", ", 24 m at")},
    }
    assert all(of_other_parts[stage]["detail"] != signed[stage]["detail"] for stage in signed)
    # A payment certificate prints the price signed for its contract, whatever
    # is signed on the page since. The sum is the price above, with the last
    # digits that adding up the lines gives it.
    price = {**decisions["costing"], "value": "US$ 9,462", "recommended": "US$ 9,462"}
    lower = {**price, "status": "overridden", "value": "US$ 9,000", "reason": "Agreed with the client."}
    contract = SimpleNamespace(sum_usd=9462.500000000002, bill=signed["costing"]["detail"])
    on_its_bill = {**price, "detail": contract.bill}
    kept_and_present = [
        [price, None], [price, decisions["costing"]], [None, price], [None, decisions["costing"]],
        [decisions["costing"], None], [decisions["costing"], price], [lower, None],
        [on_its_bill, None], [of_other_parts["costing"], None], [of_other_parts["costing"], on_its_bill],
        [None, of_other_parts["costing"]],
    ]
    # what a file can hold where a decision is kept
    held = [
        ["design", {**decisions["design"], "detail": "screens 25-35 m", "note": "x"}],
        ["design", {**decisions["quality"], "value": "a pending yield", "recommended": "a pending yield"}],
        ["design", {**decisions["design"], "recommended": "a pending yield"}],
        ["quality", {**decisions["quality"], "value": "a pending yield"}],
        ["quality", {**decisions["quality"], "signatory": "unsigned"}],
        ["quality", {**decisions["quality"], "signatory": " "}],
        ["costing", {**decisions["costing"], "reason": "None needed.", "clean": 1, "detail": 7}],
        ["costing", {**decisions["costing"], "status": "overridden"}],
        ["costing", {**decisions["costing"], "status": "signed"}],
        ["costing", {**decisions["costing"], "value": 9463}],
        ["costing", {**decisions["costing"], "at": None}],
        ["costing", None], ["costing", "US$ 9,463"], ["costing", ["US$ 9,463"]],
    ]
    out["sign_off"] = {
        "decisions": decisions,
        "estimate": estimate,
        "lines": {report: list(sign_off_lines(report, decisions, **figures))
                  for report in (*REPORT_STAGES, "geophysical")},
        "nothing_signed": list(sign_off_lines("handover", None, **figures)),
        # the sample taken out, and a design and a bill that are not there
        "gone": {report: list(sign_off_lines(report, of_other_parts, analysis=analysis))
                 for report in REPORT_STAGES},
        "to_sign": signed,
        "of_other_parts": of_other_parts,
        "other_parts": {report: list(sign_off_lines(report, of_other_parts, **figures))
                        for report in REPORT_STAGES},
        "verdicts": {state: recommendation("quality", assessment=SimpleNamespace(verdict_state=state))
                     for state in ("pass", "aesthetic", "indeterminate", "national_fail", "health_fail")},
        "no_figures": [recommendation(stage) for stage in ("design", "quality", "costing")],
        "held": held,
        "kept": [clean_record(stage, record) for stage, record in held],
        "contract": {"sum_usd": contract.sum_usd, "bill": contract.bill, "kept_and_present": kept_and_present},
        "certificate": [list(sign_off_lines(
            "procurement", {"costing": contract_decision(kept, present, contract)}, contract=contract))
            for kept, present in kept_and_present],
    }
