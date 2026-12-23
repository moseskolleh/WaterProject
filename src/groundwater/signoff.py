"""The decisions signed on the Depth Spine, as the reports print them.

The toolkit recommends a design, a verdict on the water and a price. A named
person accepts each, or signs another value and says why. A report that
carries the figure prints the decision behind it: what was signed, by whom
and when, what the toolkit recommended where the two differ, and whether the
figures have changed since. A report with only the signed number would hide
the judgement that made it.

A decision is a record as the workspace sends it and
:mod:`groundwater.depth_spine.kept` keeps it: ``status`` (accepted or
overridden), ``value``, ``recommended``, ``reason``, ``signatory``, ``at``
and ``clean``. The name on it is typed; a statement signed with a key is
:mod:`groundwater.signing`.

The words are in ``data/text/signoff.yaml``. The browser's
``435-signoff.js`` holds the same rules, and the parity suite compares the
two.
"""

from __future__ import annotations

from .text import phrase, phrase_table

__all__ = ["REPORT_STAGES", "recommendation", "sign_off_lines"]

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


def sign_off_lines(report: str, decisions: dict | None, **figures) -> tuple[list[list[str]], list[str]]:
    """The rows of a report's sign-off table, and the sentences under it.

    ``figures`` are the ones the report prints, as :func:`recommendation`
    takes them. A decision signed on other figures is printed with a sentence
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
        now = recommendation(stage, **figures)
        if now is not None and now != record["recommended"]:
            notes.append(phrase("signoff.superseded", label=label, before=record["recommended"], now=now))
    return rows, notes
