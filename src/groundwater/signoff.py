"""The decisions signed on the Depth Spine, as the reports print them.

The toolkit recommends a design, a verdict on the water and a price. A named
person accepts each, or signs another value and says why. A report that
carries the figure prints the decision behind it: what was signed, by whom
and when, what the toolkit recommended where the two differ, and whether the
figures have changed since. A report with only the signed number would hide
the judgement that made it.

A decision is a record as the workspace sends it and
:mod:`groundwater.depth_spine.kept` keeps it: ``status`` (accepted or
overridden), ``value``, ``recommended``, ``detail``, ``reason``,
``signatory``, ``at`` and ``clean``. ``detail`` is the design, or the bill of
quantities, that the recommended figure stood for; a record from an older
file has none. The name on it is typed; a statement signed with a key is
:mod:`groundwater.signing`.

The words are in ``data/text/signoff.yaml``. The browser's
``435-signoff.js`` holds the same rules, and the parity suite compares the
two; the Depth Spine component has the comparison once more in
``ui/depth-spine/src/domain/decision.ts``.
"""

from __future__ import annotations

from .text import phrase, phrase_table

__all__ = ["REPORT_STAGES", "recommendation", "sign_off_lines", "superseded", "to_sign"]

#: The stages whose decisions each report prints: the ones it has figures of.
REPORT_STAGES = {
    "completion": ("design",),
    "pumping": ("design",),
    "quality": ("quality",),
    "handover": ("design", "quality"),
    "costing": ("costing",),
    "procurement": ("costing",),
}


def recommendation(stage: str, *, analysis=None, assessment=None, estimate=None) -> str | None:
    """What the toolkit recommends at a stage, in the words that are signed.

    None where the figures of the stage are not there. A design always has a
    recommendation: it stands without a yield until the pumping test gives
    one.
    """
    if stage == "design":
        rec = analysis.yield_recommendation if analysis is not None else None
        if rec is None or rec.safe_yield_m3_per_h is None:
            return phrase("signoff.yield_pending")
        return rec.yield_range_text
    if stage == "quality":
        return phrase_table("signoff.verdicts")[assessment.verdict_state] if assessment is not None else None
    if stage == "costing":
        return f"US$ {estimate.price_usd:,.0f}" if estimate is not None else None
    raise ValueError(f"no such stage: {stage!r}")


def _design_text(design) -> str:
    none = phrase("signoff.not_known")
    fill, grout = design.gravel_pack, design.sanitary_seal
    sections = design.drilled_sections
    return phrase(
        "signoff.signed_design",
        depth=design.total_depth_m,
        hole=(", ".join(f"{size:g} in to {bottom:g} m" for _, bottom, size in sections)
              if len(sections) > 1 else f"{design.borehole_diameter_in:g} in"),
        casing=design.casing_diameter_in, material=design.casing_material,
        screens=", ".join(f"{s.top_m:g}-{s.bottom_m:g}" for s in design.screens) + " m",
        slot=design.screen_slot_mm,
        fill=("none" if design.annular_fill == "none" else
              f"{design.annular_fill} ({design.annular_fill_material}) {fill[0]:g}-{fill[1]:g} m"),
        grout=f"{grout[0]:g}-{grout[1]:g} m",
        level=none if design.static_water_level_m is None else f"{design.static_water_level_m:.2f} m",
        intake=none if design.pump_intake_m is None else f"{design.pump_intake_m:g} m",
        rising_main=design.rising_main["material"] if design.rising_main else none,
    )


def _bill_text(estimate) -> str:
    lines = [phrase("signoff.signed_line", item=line.item, quantity=line.quantity, unit=line.unit,
                    rate=line.unit_cost_usd) for line in estimate.items]
    return "; ".join([*lines, phrase("signoff.signed_rates", overheads=estimate.overheads_percent,
                                     margin=estimate.margin_percent)])


def to_sign(stage: str, *, design=None, estimate=None, **figures) -> dict[str, str | None]:
    """What a person signs at a stage: the toolkit's recommendation, and the
    ``detail`` it stands for. A verdict on the water has none: its words say
    all that is signed."""
    detail = None
    if stage == "design" and design is not None:
        detail = _design_text(design)
    elif stage == "costing" and estimate is not None:
        detail = _bill_text(estimate)
    return {"recommended": recommendation(stage, estimate=estimate, **figures), "detail": detail}


def superseded(record: dict, now: dict) -> tuple[str, str] | None:
    """What was recommended when a decision was signed and what is now, or
    None while the decision stands. ``now`` is :func:`to_sign` of its stage.

    A name put to one design is not a name put to the next, although both
    give the same yield. So where the figure is the same, the design or the
    bill behind it is compared, and the two texts are the parts that differ.
    A decision without a ``detail`` is held to its figure alone.
    """
    if now["recommended"] != record["recommended"]:
        return record["recommended"], now["recommended"]
    before, after = (text.split("; ") if text else [] for text in (record.get("detail"), now["detail"]))
    if not before or not after:
        return None
    old = [part for part in before if part not in after]
    new = [part for part in after if part not in before]
    if not old and not new:
        return None
    nothing = phrase("signoff.no_such_line")
    return "; ".join(old) or nothing, "; ".join(new) or nothing


def sign_off_lines(report: str, decisions: dict | None, **figures) -> tuple[list[list[str]], list[str]]:
    """The rows of a report's sign-off table, and the sentences under it.

    ``figures`` are the ones the report prints, as :func:`to_sign` takes
    them. A decision signed on other figures is printed with a sentence
    saying so.
    """
    rows, notes = [], []
    for stage in REPORT_STAGES.get(report, ()):
        record = (decisions or {}).get(stage)
        if not record:
            continue
        label = phrase_table("signoff.stages")[stage]
        overridden = record["status"] == "overridden"
        rows.append([label, "Overridden" if overridden else "Accepted", record["value"],
                     f"{record['signatory']}\n{record['at']} UTC"])
        if overridden:
            notes.append(phrase("signoff.overridden", label=label, recommended=record["recommended"],
                                reason=record["reason"]))
        if not record["clean"]:
            notes.append(phrase("signoff.flagged", label=label))
        now = to_sign(stage, **figures)
        if now["recommended"] is not None and (changed := superseded(record, now)):
            notes.append(phrase("signoff.superseded", label=label, before=changed[0], now=changed[1]))
    return rows, notes
