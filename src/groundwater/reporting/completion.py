"""Borehole completion report generator.

Follows the structure of the contractor completion report example:
introduction, methodology, drilling works, borehole log data with the
drilling record table, borehole construction and design drawing,
development record, pumping test summary, borehole characteristics and
installation block, recommendations and conclusions, and the preparer
signature block.
"""

from __future__ import annotations

from typing import Any

from dataclasses import dataclass, field
from pathlib import Path

from ..config import Config
from ..verification import Issue
from ..decisions import pump_decision, yield_decision
from ..design.designer import BoreholeDesign
from ..design.drawing import draw_borehole_design, sheet_heading
from ..hydraulics.analysis import PumpingTestAnalysis
from ..hydraulics.analysis import METHOD_LABELS, test_type_text
from ..hydraulics.plots import plot_diagnostic, plot_test_overview
from ..hydraulics.spread import diagnostic_text, spread_paragraphs, sustainable_sentence
from ..models import DrillingLog
from ..quality.assess import (
    SUITABILITY_PHRASE,
    WaterQualityAssessment,
    suitability_sentence,
    unquantified_text,
)
from ..text import phrase
from ..utils import and_join, fmt_num, safe_slug
from .citations import GLOSSARY, references_for
from .docx_utils import ReportBuilder
from ..quality.standards import PROVISIONAL_NATIONAL_NOTE
from .context import add_area_section


@dataclass
class CompletionReportInputs:
    log: DrillingLog
    design: BoreholeDesign | None = None
    pumping: PumpingTestAnalysis | None = None
    quality: WaterQualityAssessment | None = None
    figures_dir: Path = Path(".")
    development_record: list[tuple[str, str, str, str]] = field(default_factory=list)
    # rows of (from time, to time, estimated yield, observation)
    development_note: str = ""
    pump_type: str = ""
    preparer_name: str = ""
    preparer_role: str = "Technical Manager"
    preparer_phone: str = ""
    #: The certification gate for this report, from
    #: :func:`groundwater.readiness.assess_readiness`. When it is not
    #: certifiable the cover says so; when it is absent nothing is
    #: stamped, so an existing caller is unaffected.
    readiness: Any = None
    #: The decisions signed on the Depth Spine, by stage
    #: (:mod:`groundwater.signoff`), printed where the report carries the
    #: figure they were signed on.
    decisions: dict | None = None


def _breached_limit(r) -> str:
    """The limit the parameter actually breached, matching its status.

    Avoids the fixed who_health-first precedence that could display a limit the
    parameter did not exceed (e.g. a WHO health value that was not breached)
    while the remark names the national or aesthetic limit that was.
    """
    if r.status == "exceeds_national":
        return r.sl_standard or r.who_health or r.who_aesthetic
    if r.status == "exceeds_aesthetic":
        return r.who_aesthetic or r.sl_standard or r.who_health
    # exceeds_health (or anything else): prefer the health value, then fall
    # back so microbiological rows whose limit sits in another column still show
    return r.who_health or r.sl_standard or r.who_aesthetic


def _pump_intake(inputs: CompletionReportInputs):
    """The one intake depth this report prints.

    The design may have moved the yield recommendation's intake out of a
    screen into plain casing; where a design exists its depth is the
    depth, so the drawing, the tables and the summary agree.
    """
    design = inputs.design
    if design is not None and design.pump_intake_m is not None:
        return design.pump_intake_m
    yr = inputs.pumping.yield_recommendation if inputs.pumping else None
    return yr.pump_installation_depth_m if yr else None


def _intake_by(inputs: CompletionReportInputs) -> str:
    """What set that depth where the yield recommendation did not."""
    return inputs.design.pump_intake_by if inputs.design is not None else ""


def _decisions(inputs: CompletionReportInputs, config: Config) -> list:
    """The safe yield and the pump intake this report prints, each with its
    band (PLAN.md step 3.6); the intake is the design's where it has one."""
    analysis = inputs.pumping
    if analysis is None:
        return []
    return [d for d in (yield_decision(analysis, config.pumping),
                        pump_decision(analysis, _pump_intake(inputs), _intake_by(inputs) or "given")) if d]


def _executive_summary(inputs: CompletionReportInputs) -> tuple[list[str], list[str]]:
    """Compose the completion executive summary from the drilling and test data."""
    log = inputs.log
    community = log.site.community or "the site"
    analysis = inputs.pumping
    yr = analysis.yield_recommendation if analysis else None
    quality = inputs.quality
    status = (log.status or "").strip()

    covered = and_join(["drilling", *(["construction"] if inputs.design else []),
                        *(["testing"] if analysis else [])])
    bits = [f"This report documents the {covered} of the borehole at {community}."]
    if log.total_depth_m:
        s = f"The borehole was drilled to {fmt_num(log.total_depth_m)} m"
        if log.drilling_method:
            s += f" by {log.drilling_method}"
        if status:
            s += f" and is recorded as {status.lower()}"
        bits.append(s + ".")
    if yr is not None and yr.safe_yield_m3_per_h:
        bits.append(
            f"The recommended safe yield is {fmt_num(yr.safe_yield_m3_per_h)} m3/h"
            + (", " + phrase("design.intake_summary", rec=yr.pump_installation_depth_m,
                             intake=_pump_intake(inputs))
               if _intake_by(inputs) == "analyst" else
               f" with the pump intake at {fmt_num(_pump_intake(inputs))} m "
               "below the top of the casing.")
        )
        # The pumping report carried the "treat as indicative" basis and its
        # warnings; this one printed the same yield without them, and the
        # handover certificate followed it.
        if yr.is_indicative:
            bits.append(yr.confidence_text)
    elif analysis is not None and not analysis.test.steps:
        bits.append(phrase("pumping.no_readings_results"))
    elif analysis is not None and not analysis.test.has_discharge:
        bits.append(
            "The pumping test discharge is pending, so the yield figures are not "
            "yet final."
        )
    if quality is not None:
        # Chosen on the full verdict state, not the health exceedances alone:
        # a national breach or an unevaluable panel used to read as suitable.
        bits.append(suitability_sentence(quality))

    key: list[str] = []
    if log.total_depth_m:
        key.append(
            f"Borehole depth: {fmt_num(log.total_depth_m)} m"
            + (f", {status}." if status else ".")
        )
    # the safe yield and the pump intake are the decision numbers under these
    # findings, each with its band (PLAN.md step 3.6)
    if quality is not None:
        key.append("Water safety: " + SUITABILITY_PHRASE[quality.verdict_state])
    return [" ".join(bits)], key


def _record_span(record) -> str:
    """``"The record covers 60 minutes (17:00 to 18:00)."`` from the times."""
    import re

    def minutes(text):
        # "17:00", and "17.00" or "17h00" as crews also write it; the colon
        # alone used to count, so a record kept with points said nothing
        m = re.match(r"\s*(\d{1,2})[:.h](\d{2})\b", str(text or ""))
        return int(m.group(1)) * 60 + int(m.group(2)) if m else None

    starts = [minutes(r[0]) for r in record if len(r) > 1]
    ends = [minutes(r[1]) for r in record if len(r) > 1]
    starts = [s for s in starts if s is not None]
    ends = [e for e in ends if e is not None]
    if not starts or not ends:
        return ""
    total = max(ends) - min(starts)
    if total <= 0:
        return ""
    # The span's own ends, from the times that were read: taking the cell of
    # the row with the earliest start printed "( to 18:00)" when the first
    # row's start was blank.
    first, last = min(starts), max(ends)
    hours, mins = divmod(total, 60)
    length = (f"{hours} h {mins:02d} min" if hours else f"{mins} minutes")
    return (f"The record covers {length} ({first // 60:02d}:{first % 60:02d} "
            f"to {last // 60:02d}:{last % 60:02d}).")


def _depth_text(log) -> str:
    return fmt_num(log.total_depth_m) + " m" if log.total_depth_m else "not recorded"


def _construction_works(design) -> list[str]:
    """The casing and annulus bullets, worded from what the design places.

    "Gravel packing of the annulus." was listed as work done beside a design
    that places no pack in a 19 mm annulus, and a string the rules generated
    was listed as installed although the log records no casing. The fill
    comes from the design, and the casing is "as designed" unless the screens
    are the ones the log records as installed; where it records others, it is
    said which.
    """
    done = "" if design.as_built else ", as designed"
    works = [
        "Supply and installation of casings (plain and screen)"
        + (", with the screens recorded as installed on the drilling log."
           if design.as_built
           else f" as designed in section 5; {design.log_record}.")
    ]
    if design.annular_fill == "gravel pack":
        works.append(f"Gravel packing of the annulus{done}.")
    elif design.annular_fill == "formation stabiliser":
        works.append(f"Placing a formation stabiliser in the annulus{done}.")
    else:
        works.append(f"No gravel pack: the {design.annulus_mm:.0f} mm annulus is too "
                     "thin to place one.")
    return works


def _design_notes(rb, design) -> None:
    """The design's own warnings, in the client document.

    A 19 mm annulus and a pump intake inside a screen were flagged on the
    design object and reached no report; the drawing went out clean.
    """
    notes = [str(f) for f in design.flags if f.level in ("warning", "error")]
    if notes:
        rb.paragraph("Design notes:", bold=True)
        rb.bullets(notes)


def build_completion_report(
    inputs: CompletionReportInputs,
    out_path: str | Path,
    config: Config | None = None,
    issue: Issue | None = None,
) -> Path:
    config = config or Config()
    log = inputs.log
    site = log.site
    figures = Path(inputs.figures_dir)
    figures.mkdir(parents=True, exist_ok=True)
    # Qualify figure filenames with the borehole so several reports written
    # into one figures directory cannot silently reuse each other's PNGs (the
    # generation is guarded by an existence check).
    slug = safe_slug(log.borehole_ref or site.community, "bh")

    rb = ReportBuilder(
        config.style, title=f"Borehole Completion Report - {site.community}",
        kind="completion", issue=issue, config=config,
    )
    rb.cover(
        title_lines=["BOREHOLE DRILLING AND", "PUMP TEST REPORT"],
        subtitle_lines=[f"for {site.community}"],
        details=[
            ("Submitted to", site.client),
            ("Contractor", site.contractor or ""),
            ("Borehole Ref. No.", log.borehole_ref or ""),
            ("Completion date", log.completion_date or ""),
            # the driller's word for the hole, not this report's verdict on
            # it: "Status: Successful" on a cover stamped PROVISIONAL read
            # as a contradiction
            ("Status as recorded by the driller", log.status or ""),
        ],
    )
    rb.provisional_stamp(inputs.readiness)
    rb.table_of_contents()

    # ---- executive summary ---------------------------------------------------
    exec_paras, exec_key = _executive_summary(inputs)
    rb.executive_summary(exec_paras, exec_key, _decisions(inputs, config))

    # ---- introduction --------------------------------------------------------
    rb.heading("1. Introduction", 1)
    rb.paragraph(
        "Groundwater can be abstracted from the ground in different ways, and "
        "the choice of abstraction method depends on the resources available "
        "and the local conditions. Borehole drilling was the recommended "
        f"abstraction method for this project at {site.community}, and the "
        "work was executed as per the specifications. Details of the "
        "activities are presented in this report.",
        align="justify",
    )

    add_area_section(rb, site, figures, config.style,
                     heading="1.1 Location and setting")

    # ---- methodology -----------------------------------------------------------
    rb.heading("2. Methodology", 1)
    rb.paragraph(
        "The methodology adopted included reconnaissance, observation of the "
        "geological and hydrogeological conditions, assessment of existing "
        "boreholes and hand dug wells, drilling, construction, development "
        "and test pumping of the borehole.",
        align="justify",
    )

    # ---- drilling ---------------------------------------------------------------
    rb.heading("3. Drilling", 1)
    rb.paragraph("The drilling work included the following:")
    # only the activities the supplied data evidences: a log-only report
    # used to assert casing, gravel pack and development it had no record of
    drilling_works = [
        "Mobilisation of the drill rig and all necessary equipment.",
        "Drilling through all formations for completion of the borehole"
        + (f" using the {log.drilling_method} method." if log.drilling_method else "."),
    ]
    if inputs.design is not None:
        drilling_works += _construction_works(inputs.design)
    if inputs.development_record or inputs.development_note:
        drilling_works.append(
            "Development of the borehole by surging with compressed air and airlifting."
        )
    drilling_works.append("Demobilisation.")
    rb.bullets(drilling_works)
    rb.header_block_table(
        [
            ("Contractor", site.contractor or ""), ("Client", site.client),
            ("Location", site.community), ("Depth of borehole", _depth_text(log)),
            ("Start date", log.start_date), ("Completion date", log.completion_date),
            ("Drilling method", log.drilling_method), ("BH status", log.status),
        ]
    )

    # ---- borehole log -------------------------------------------------------------
    rb.heading("4. Borehole Log Data", 1)
    rows = []
    for iv in log.intervals:
        rows.append(
            [
                f"{iv.top_m:g}-{iv.bottom_m:g}",
                fmt_num(iv.thickness_m),
                iv.from_time,
                iv.to_time,
                fmt_num(iv.penetration_rate_m_per_min) if iv.penetration_rate_m_per_min else "",
                iv.description,
                f'{iv.bit_diameter_in:g}"' if iv.bit_diameter_in else "",
            ]
        )
    rb.table(
        rows,
        header=["Depth (m)", "Interval (m)", "From", "To",
                "Penetration rate (m/min)", "Sample description", "Diameter"],
        caption="Drilling record and formation log.",
        font_size_pt=8.5,
    )
    strikes = log.water_strikes_m
    if strikes:
        for i, strike in enumerate(strikes, start=1):
            label = ["First", "Second", "Third", "Fourth"][i - 1] if i <= 4 else f"{i}th"
            rb.paragraph(f"{label} water strike: {strike:g} m", bold=True)
    if log.grouting_depth_m:
        rb.paragraph(f"Grouting: {log.grouting_depth_m:g} m", bold=True)

    # ---- construction / design ---------------------------------------------------
    if inputs.design is not None:
        design = inputs.design
        rb.heading("5. Borehole Construction" + ("" if design.as_built else " Design"), 1)
        design_fig = figures / f"borehole_design_{slug}.png"
        draw_borehole_design(
            inputs.design, log, path=design_fig, style=config.style, pump_type=inputs.pump_type,
            **sheet_heading(design, log, site),
        )
        # The drilling template records the grout depth and, when the crew
        # fills it in, the screens installed; without those the drawing is a
        # design, of the rules or of the analyst who placed its screens, and
        # it used to be captioned "as-built" all the same.
        rb.paragraph(design.construction_note, align="justify", italic=True)
        rb.table(
            [[k, v] for k, v in design.summary_rows()],
            header=["Item", "Detail"],
            caption=("As-built construction summary." if design.as_built
                     else "Construction design summary."),
        )
        rb.figure(
            design_fig,
            ("As-built borehole record with lithology and construction columns."
             if design.as_built
             else "Borehole construction design"
             + (", " + phrase("design.by_analyst") if design.placed_by == "analyst"
                else " generated from the drilling log")
             + ", with lithology and construction columns."),
            # the width it is laid out at, which is what its lettering is
            # sized for: at 13.5 cm the driller's words printed at 5 point
            width_cm=16.0,
        )
        if design.design_basis:
            rb.paragraph("Design basis:", bold=True)
            rb.bullets(design.design_basis)
        _design_notes(rb, design)

    # ---- development ---------------------------------------------------------------
    section = 6 if inputs.design is not None else 5
    if inputs.development_record or inputs.development_note:
        rb.heading(f"{section}. Borehole Development Record", 1)
        if inputs.development_note:
            rb.paragraph(inputs.development_note)
        if inputs.development_record:
            rb.table(
                [list(r) for r in inputs.development_record],
                header=["From", "To", "Estimated yield (m3/h)", "Observation"],
                caption="Borehole development by air lifting.",
            )
            # the recorded duration, from the record itself; a note saying
            # "two hours" over a record running 17:00 to 18:00 went out
            # unreconciled
            span = _record_span(inputs.development_record)
            if span:
                rb.paragraph(span)
        section += 1

    # ---- pumping test ---------------------------------------------------------------
    if inputs.pumping is not None:
        analysis = inputs.pumping
        test = analysis.test
        rb.heading(f"{section}. Pumping Test", 1)
        overview = figures / f"test_overview_{slug}.png"
        plot_test_overview(test, path=overview, style=config.style)
        rb.figure(overview, "Constant discharge test and recovery record.")
        # the flow regime, beside the record it is read from (PLAN.md step 3.2)
        if analysis.diagnostic is not None:
            diagnostic = figures / f"diagnostic_{slug}.png"
            plot_diagnostic(analysis.diagnostic, path=diagnostic, style=config.style)
            rb.figure(diagnostic, "Drawdown and its Bourdet derivative, with the flow "
                      "regimes the derivative's slope names.")
        rb.paragraph(diagnostic_text(analysis.diagnostic), align="justify")
        # the maximum drawdown below is measured at the end of the last step,
        # so the rate quoted beside it has to be that step's, not step 1's
        q = test.steps[-1].discharge_m3_per_h if test.steps else None
        q_label = "Discharge (final step)" if len(test.steps) > 1 else "Discharge"
        rows = [
            ["Test type", test_type_text(test.test_type)],
            ["Duration", fmt_num(test.pumping_duration_min) + " min" if test.pumping_duration_min else ""],
            [q_label, fmt_num(q) + " m3/h" if q else "pending"],
            ["Static water level", fmt_num(test.static_water_level_m) + " m"],
            ["Pump setting during the test",
             fmt_num(test.pump_setting_m) + " m" if test.pump_setting_m else "not recorded"],
            ["Maximum drawdown", fmt_num(analysis.max_drawdown_m) + " m" if analysis.max_drawdown_m else ""],
        ]
        if analysis.transmissivity_m2_per_day:
            rows.append([
                "Transmissivity",
                fmt_num(analysis.transmissivity_m2_per_day) + " m2/day"
                + (f" ({METHOD_LABELS[analysis.transmissivity_source]})"
                   if analysis.transmissivity_source else ""),
            ])
        yr = analysis.yield_recommendation
        if yr and yr.specific_capacity_m3hr_per_m:
            rows.append([
                "Specific capacity",
                (f"{yr.specific_capacity_m3hr_per_m:.2g} m3/h per m "
                 f"({yr.specific_capacity_basis})"),
            ])
        if yr and yr.safe_yield_m3_per_h:
            rows.append(["Safe yield", yr.yield_range_text])
            rows.append([
                "Yield confidence",
                ("indicative: " + "; ".join(yr.confidence_reasons))
                if yr.is_indicative else "established",
            ])
        rb.table(rows, header=["Item", "Value"], caption="Pumping test summary.")
        for line in spread_paragraphs(analysis, config.pumping):
            rb.paragraph(line, align="justify")
        section += 1

    # ---- characteristics and installation ------------------------------------------
    rb.heading(f"{section}. Borehole Characteristics and Installation", 1)
    swl = inputs.pumping.test.static_water_level_m if inputs.pumping else None
    dwl = None
    if inputs.pumping and inputs.pumping.test.steps and swl is not None:
        dwl = float(inputs.pumping.test.steps[-1].water_level_m[-1])
    q = None
    if inputs.pumping and inputs.pumping.test.steps:
        # the same step the dynamic level above came from. Taking the rate
        # from the first step and the level from the last paired step 1's
        # 2.5 m3/h with step 3's 59 m of drawdown - read by the client as the
        # borehole's yield against its drawdown.
        q = inputs.pumping.test.steps[-1].discharge_m3_per_h
    yr = inputs.pumping.yield_recommendation if inputs.pumping else None
    pairs = [
        ("Borehole depth", _depth_text(log)),
        ("Borehole diameter", f'{inputs.design.borehole_diameter_in:g}"' if inputs.design else ""),
        ("Static water level", fmt_num(swl) + " m" if swl is not None else ""),
        ("Dynamic water level at the end of the test",
         fmt_num(dwl) + " m" if dwl is not None else ""),
        ("Drawdown", fmt_num(dwl - swl) + " m" if (dwl is not None and swl is not None) else ""),
        # the same unit as every other rate on the page; 2,930 L/h beside
        # 0.97 m3/h read as two different boreholes
        ("Test discharge", fmt_num(q) + " m3/h" if q else "pending"),
        ("Pump type", inputs.pump_type),
        ("Pump setting during the test",
         fmt_num(inputs.pumping.test.pump_setting_m) + " m"
         if inputs.pumping and inputs.pumping.test.pump_setting_m else "not recorded"),
        (inputs.design.pump_intake_label if inputs.design is not None else "Recommended pump intake",
         fmt_num(_pump_intake(inputs)) + " m below the top of the casing"
         if _pump_intake(inputs) else "pending"),
    ]
    rb.header_block_table(pairs)
    section += 1

    # ---- water quality (optional) ---------------------------------------------------
    if inputs.quality is not None:
        rb.heading(f"{section}. Water Quality Summary", 1)
        rb.paragraph(inputs.quality.verdict, align="justify")
        # every exceedance, national ones included: a national breach is a
        # compliance failure and must appear in the table, not be dropped
        exceed = inputs.quality.all_exceedances
        if exceed:
            rb.table(
                [[r.parameter, unquantified_text(r) or fmt_num(r.value), r.unit,
                  _breached_limit(r), r.remark]
                 for r in exceed],
                header=["Parameter", "Value", "Unit", "Limit", "Remark"],
                caption="Parameters above guideline or standard limits.",
            )
            # said of the rows printed, judged by the table the assessment used
            if any(r.sl_provisional for r in exceed):
                rb.paragraph(PROVISIONAL_NATIONAL_NOTE, align="justify", italic=True)
        section += 1

    # ---- recommendations ----------------------------------------------------------
    rb.heading(f"{section}. Recommendations and Conclusions", 1)
    bullets = []
    yr = inputs.pumping.yield_recommendation if inputs.pumping else None
    successful = (log.status or "").lower().startswith("success")
    # "Successful and sustainable" is two claims. The log supports the
    # first; only an established yield supports the second, and a
    # 30-minute test inside its casing storage used to be certified as both.
    # Since step 3.2 an established yield is called sustainable only where
    # its band holds at the dry-season level.
    if yr and yr.safe_yield_m3_per_h and not yr.is_indicative:
        bullets.append(sustainable_sentence(
            yr, getattr(inputs.pumping, "spread", None)) or "")
    elif yr and yr.safe_yield_m3_per_h:
        bullets.append(
            ("The borehole is recorded as successful. " if successful else "")
            + "Whether it is sustainable at the recommended rate is indicative, "
            "not established: " + "; ".join(yr.confidence_reasons)
            + ". Confirm it by a longer test or by monitoring the pumping level "
            "in service."
        )
    elif successful:
        bullets.append(
            "The borehole is recorded as successful; no sustainable yield has "
            "been established from the pumping test."
        )
    if yr and yr.safe_yield_m3_per_h:
        bullets.append(
            f"The recommended abstraction rate is {fmt_num(yr.safe_yield_m3_per_h)} m3/h "
            f"(safety factor {yr.safety_factor:g} applied to the long term yield"
            + (", indicative" if yr.is_indicative else "") + ")."
        )
        if _pump_intake(inputs):
            bullets.append(
                f"The pump intake is set at {fmt_num(_pump_intake(inputs))} m "
                "below the top of the casing"
                # not where the design had to leave it inside a screen,
                # which its notes then say
                + (", in plain casing clear of the screens"
                   if inputs.design and not any(
                       s.top_m <= _pump_intake(inputs) <= s.bottom_m
                       for s in inputs.design.screens)
                   else "")
                + "."
            )
        bullets.append(
            "The pump should rest for at least one hour in every pumping "
            "cycle and the pumping water level should be checked routinely."
        )
    elif inputs.pumping is not None and not inputs.pumping.test.steps:
        bullets.append(phrase("pumping.no_readings_advice"))
    elif inputs.pumping is not None and not inputs.pumping.test.has_discharge:
        bullets.append(
            "The pumping test discharge must be supplied so the yield "
            "recommendation can be completed; abstraction figures remain pending."
        )
    state = inputs.quality.verdict_state if inputs.quality is not None else None
    if state in ("health_fail", "national_fail"):
        bullets.append(
            "Water treatment is required before drinking; see the water "
            "quality assessment."
        )
    elif state == "indeterminate":
        bullets.append(
            "The water quality results do not yet establish that the supply is "
            "safe to drink: "
            + "; ".join(inputs.quality.uncertainties)
            + ". Resolve these before the borehole is handed over."
        )
    else:
        bullets.append(
            "Physico-chemical and bacteriological testing should be repeated "
            "at least once a year."
        )
    rb.bullets(bullets)

    rb.sign_off("completion", inputs.decisions, design=inputs.design, analysis=inputs.pumping)

    # ---- references and glossary -----------------------------------------------
    rb.references(references_for("completion"))
    rb.glossary(GLOSSARY)

    rb.signature_block(
        name=inputs.preparer_name or site.supervisor,
        role=inputs.preparer_role,
        phone=inputs.preparer_phone,
        organisation=site.contractor or config.style.organisation,
    )
    return rb.save(out_path)
