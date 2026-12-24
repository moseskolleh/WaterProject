"""Borehole cost estimate report generator.

A short client-ready document: the basis of the estimate, the bill of
quantities, the cost and price roll-up and the assumptions, following
the RWSN Cost-Effective Boreholes methodology (cost first, price
separately, both breakdowns shown).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..config import Config
from ..verification import Issue
from ..decisions import cost_decision
from ..costing.distribution import (
    CostDistribution,
    ProgrammeDistribution,
    cost_range_header,
    cost_range_rows,
    cost_range_text,
    programme_range_rows,
    programme_range_text,
)
from ..costing.model import CostEstimate
from ..costing.plots import plot_cost_breakdown, plot_cost_distribution
from ..costing.plots import plot_programme_gantt
from ..costing.programme import ProgrammeEstimate
from ..models import SiteMetadata
from ..siting.measurement import (
    MeasurementValue,
    measurement_basis,
    measurement_decision_caption,
    measurement_decision_header,
    measurement_decision_rows,
    measurement_reading_header,
    measurement_reading_rows,
    measurement_readings_caption,
    measurement_text,
)
from ..text import phrase, phrase_table
from ..utils import fmt_num
from .citations import GLOSSARY, references_for
from .context import _figures_dir, add_area_section
from .docx_utils import ReportBuilder


@dataclass
class CostReportInputs:
    estimate: CostEstimate
    site: SiteMetadata | None = None
    #: Left unset, the figures go beside the document rather than into
    #: whatever directory the process happens to be running in.
    figures_dir: Path | None = None
    prepared_by: str = ""
    #: The package roll-up from
    #: :func:`groundwater.costing.estimate_programme_cost`. A programme is
    #: budgeted per successful borehole, and the number that has to be
    #: budgeted for carries the dry attempts - a figure that existed in the
    #: toolkit and appeared in no document it wrote.
    programme: ProgrammeEstimate | None = None
    #: :class:`~groundwater.readiness.Readiness` for this report, from
    #: :func:`groundwater.readiness.assess_readiness`. When it is not
    #: certifiable the cover carries a PROVISIONAL stamp listing why.
    readiness: Any = None
    #: The planning figure beside the bill of quantities (PLAN.md step 3.4):
    #: :func:`groundwater.costing.sample_cost` on the same inputs, and
    #: :func:`groundwater.costing.sample_programme_cost` on the programme's.
    #: Each is printed where it is given.
    distribution: CostDistribution | None = None
    programme_distribution: ProgrammeDistribution | None = None
    #: What one more measurement at the survey's first-ranked point is worth
    #: (PLAN.md step 3.5), priced with ``distribution``:
    #: :func:`groundwater.siting.measurement.measurement_values`. Printed
    #: after the planning figure where both are given; an empty list says
    #: there is no survey to price one for.
    measurements: list[MeasurementValue] | None = None
    #: The decisions signed on the Depth Spine, by stage
    #: (:mod:`groundwater.signoff`), printed where the report carries the
    #: figure they were signed on.
    decisions: dict | None = None


def measurement_block(rb: ReportBuilder, values: list[MeasurementValue]) -> None:
    """What one more measurement is worth, under a heading the caller gives:
    the lead, each measurement's sentences and its decision table, what a
    measurement could read, and the basis once. The geophysical report and
    the browser's reports (gwt-docx.js) print the same."""
    rb.paragraph(phrase("measurement.lead"), align="justify")
    if not values:
        rb.paragraph(phrase("measurement.no_survey"), align="justify")
        return
    for v in values:
        rb.paragraph(" ".join(measurement_text(v)), align="justify")
        rb.table(measurement_decision_rows(v), header=measurement_decision_header(v),
                 caption=measurement_decision_caption(),
                 col_widths_cm=[4.6, 2.0, 2.4, 4.0, 3.0], font_size_pt=8.5)
    # every measurement reads its bands at the same chances, and a sounding
    # reads every band a profiling line does, so its table covers both
    rb.table(measurement_reading_rows(values[0]), header=measurement_reading_header(),
             caption=measurement_readings_caption(values[0]),
             col_widths_cm=[3.0, 5.4, 1.8, 2.2, 2.0, 2.0], font_size_pt=8.5)
    rb.paragraph(measurement_basis(values[0]), align="justify")


def build_cost_report(
    inputs: CostReportInputs,
    out_path: str | Path,
    config: Config | None = None,
    issue: Issue | None = None,
) -> Path:
    config = config or Config()
    estimate = inputs.estimate
    site = inputs.site or SiteMetadata()
    figures = _figures_dir(inputs.figures_dir, out_path)

    rb = ReportBuilder(
        config.style,
        title=f"Cost Estimate - {site.community or 'Borehole'}",
        kind="costing", issue=issue, config=config,
    )
    rb.cover(
        title_lines=["BOREHOLE COST ESTIMATE"],
        subtitle_lines=[
            f"at {site.community}" + (f", {site.district} District" if site.district else "")
            if site.community
            else "Drilled Water Well Construction",
        ],
        details=[
            ("Client", site.client),
            ("Project", site.project),
            ("Prepared by", inputs.prepared_by or site.contractor),
            ("Date", site.date),
        ],
    )
    rb.provisional_stamp(inputs.readiness)
    rb.table_of_contents()

    # ---- 1 method ------------------------------------------------------
    rb.heading("1. Method", 1)
    rb.paragraph(
        "The estimate follows the Rural Water Supply Network (RWSN) "
        "Cost-Effective Boreholes methodology. Every line item carries a "
        "construction stage and a resource category, so the total can be "
        "broken down both ways. The estimate first establishes the cost "
        "of the works; the contract price is then derived by adding "
        "overheads and a margin, and a separate contingency allowance is "
        "shown for budget planning. Keeping cost and price apart follows "
        "the RWSN guidance for sustainable drilling enterprises.",
        align="justify",
    )
    rb.paragraph(
        "The unit rates are indicative values held in an editable "
        "catalogue and must be confirmed against current local prices "
        "before the estimate is used for contracting.",
        align="justify",
    )

    add_area_section(rb, site, figures, config.style,
                     heading="1.1 Location and setting")

    # ---- 2 basis -------------------------------------------------------
    rb.heading("2. Basis of the Estimate", 1)
    quantities = inputs.estimate.inputs
    rb.table(
        [
            ["Total depth", fmt_num(quantities.total_depth_m) + " m"],
            ["Overburden / hard rock",
             f"{fmt_num(quantities.overburden_m)} m / {fmt_num(quantities.bedrock_m)} m"],
            ["Plain casing / screen",
             (f"{fmt_num(quantities.casing_m)} m / {fmt_num(quantities.screen_m)} m "
             f"({quantities.casing_diameter_in:g} inch)")],
            ["Drilled diameter", f"{quantities.borehole_diameter_in:g} inch"],
            ["Gravel packed interval", fmt_num(quantities.gravel_interval_m) + " m"],
            ["Mobilisation distance (one way)",
             fmt_num(quantities.mobilisation_distance_km) + " km"],
            ["Crew time on site", fmt_num(quantities.crew_days) + " days"],
            ["Development / test pumping",
             (f"{fmt_num(quantities.development_hours)} h / "
             f"{fmt_num(quantities.test_pumping_hours)} h")],
            ["Water quality samples", fmt_num(quantities.wq_samples)],
            ["Handpumps included", fmt_num(quantities.handpumps)],
        ],
        header=["Quantity driver", "Value"],
        caption="Quantities driving the bill of quantities.",
    )
    if estimate.assumptions:
        rb.paragraph("Assumptions applied where inputs were not supplied:")
        rb.bullets(estimate.assumptions)

    # ---- 3 bill of quantities -------------------------------------------
    rb.heading("3. Bill of Quantities", 1)
    rows = [
        [
            r["Code"],
            r["Item"],
            r["Unit"],
            fmt_num(r["Quantity"]),
            f"{r['Rate (USD)']:,.2f}",
            f"{r['Amount (USD)']:,.2f}",
        ]
        for r in estimate.boq_rows()
    ]
    rb.table(
        rows,
        header=["Code", "Item", "Unit", "Qty", "Rate (USD)", "Amount (USD)"],
        caption="Bill of quantities at the catalogue unit rates.",
    )

    # ---- 4 summary -------------------------------------------------------
    rb.heading("4. Cost Summary", 1)
    # the cost as a decision number, with its band where the distribution
    # was sampled and the reason where it was not (PLAN.md step 3.6); this
    # report has no executive summary, so it heads the summary instead
    rb.decision_numbers([cost_decision(inputs.distribution, estimate)])
    rb.table(
        [list(row) for row in estimate.summary_rows()],
        header=["Item", "USD", "SLE"],
        caption=(
            "Cost and price roll-up. Local amounts use an exchange rate "
            f"of {estimate.exchange_rate_sle_per_usd:g} SLE per USD."
        ),
    )
    fig_path = figures / "cost_breakdown.png"
    plot_cost_breakdown(estimate, fig_path, config.style)
    rb.figure(fig_path, "Direct works cost by stage and by resource category.")

    marks = phrase_table("cost_range.marks")
    spread = inputs.distribution
    if spread is not None:
        rb.heading("4.1 " + phrase("cost_range.heading"), 2)
        for text in cost_range_text(spread):
            rb.paragraph(text, align="justify")
        rb.table(cost_range_rows(spread), header=cost_range_header(),
                 caption=phrase("cost_range.table_caption"))
        curve_path = figures / "cost_distribution.png"
        plot_cost_distribution(
            spread.curve, [(marks["boq"], spread.boq_usd), (marks["budget"], spread.budget_usd)],
            curve_path, config.style, title=marks["title"])
        rb.figure(curve_path, phrase("cost_range.figure_caption"))
        if inputs.measurements is not None:
            rb.heading("4.2 " + phrase("measurement.heading"), 2)
            measurement_block(rb, inputs.measurements)

    # ---- 5 programme ------------------------------------------------------
    section = 5
    if inputs.programme is not None:
        programme = inputs.programme
        rb.heading(f"{section}. Programme of Works", 1)
        rb.paragraph(
            f"{programme.n_successful} successful "
            + ("borehole" if programme.n_successful == 1 else "boreholes")
            + f" at a siting success rate of {programme.success_rate_percent:g}% "
            f"means budgeting for {programme.n_attempted} "
            + ("attempt" if programme.n_attempted == 1 else "attempts")
            + ". A programme budget that counts only the holes that find "
            "water runs out before the last village has any.",
            align="justify",
        )
        rb.table(
            [list(row) for row in programme.summary_rows()],
            header=["Item", "USD", "SLE"],
            caption="Programme roll-up, carrying the expected dry attempts.",
        )
        gantt = figures / "programme_gantt.png"
        plot_programme_gantt(programme, gantt, config.style)
        rb.figure(gantt, "Indicative programme of works.")
        if programme.assumptions:
            rb.paragraph("Assumptions:", bold=True)
            rb.bullets([str(a) for a in programme.assumptions])
        spread = inputs.programme_distribution
        if spread is not None:
            rb.heading(f"{section}.1 " + phrase("cost_range.heading"), 2)
            for text in [phrase("cost_range.which_is_which")] + programme_range_text(spread):
                rb.paragraph(text, align="justify")
            rb.table(programme_range_rows(spread), header=cost_range_header(),
                     caption=phrase("cost_range.programme_table_caption"))
            curve_path = figures / "programme_distribution.png"
            plot_cost_distribution(
                spread.curve,
                [(marks["estimate"], spread.estimate_usd), (marks["budget"], spread.budget_usd)],
                curve_path, config.style, title=marks["programme_title"])
            rb.figure(curve_path, phrase("cost_range.programme_figure_caption"))
        section += 1

    # ---- notes ------------------------------------------------------------
    rb.heading(f"{section}. Notes and Exclusions", 1)
    notes = [
        ("Unit rates are indicative and must be confirmed against local "
        "supplier and contractor quotations before award."),
        ("The estimate covers one production borehole; failed or abandoned "
        "holes, standby time and exceptional ground conditions are not "
        "included and should be covered by the contract conditions."
        + (" The planning figure in section 4.1 allows for dry holes at the "
           "survey's odds." if inputs.distribution is not None
           and inputs.distribution.odds_source is not None else "")),
        ("Land access, community mobilisation and post-construction "
        "monitoring are excluded."),
    ]
    for flag in estimate.flags:
        notes.append(str(flag.message))
    rb.bullets(notes)

    rb.sign_off("costing", inputs.decisions, estimate=estimate)
    rb.references(references_for("cost"))
    rb.glossary(GLOSSARY)

    return rb.save(out_path)
