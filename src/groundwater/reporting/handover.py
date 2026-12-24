"""Project handover report generator.

The closing deliverable for the client, NGO or government partner: a
project summary, the works completed, the borehole data sheet with all
key results, the as-built design drawing, the water quality verdict,
operation and maintenance guidance, the community/WASH committee
details, recommendations and the handover signature blocks.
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
from ..design.sheet import is_motor_pump
from ..hydraulics.analysis import PumpingTestAnalysis
from ..models import DrillingLog, SiteMetadata
from ..quality.assess import (
    SUITABILITY_PHRASE,
    WaterQualityAssessment,
    suitability_sentence,
    unquantified_text,
)
from ..text import phrase, phrase_table
from ..utils import fmt_num, safe_slug
from .citations import GLOSSARY, references_for
from ..quality.standards import PROVISIONAL_NATIONAL_NOTE
from ..utils import utm_text
from .context import add_area_section
from .docx_utils import ReportBuilder

_OM_GUIDANCE = [
    (
        "Daily",
        [
            ("Keep the apron and surroundings clean; no washing or animal "
            "watering on the apron."),
            "Check for leaks, unusual pump noise and discoloured water.",
            "Keep the drainage channel and soakaway free flowing.",
        ],
    ),
    (
        "Weekly",
        [
            "Tighten loose bolts on the pump head and inspect the apron for cracks.",
            "Record the approximate hours of use or strokes per day.",
        ],
    ),
    (
        "Monthly",
        [
            "Measure and record the water level where a dip access exists.",
            "Collect the agreed user fees and update the cash book.",
            ("Inspect the fence and the sanitary protection zone (no pit "
            "latrine, refuse pit or animal pen within 30 m)."),
        ],
    ),
    (
        "Yearly",
        [
            ("Service the pump according to the manufacturer schedule and "
            "replace fast wearing parts."),
            "Repeat the physico-chemical and bacteriological water tests.",
            "Review the tariff against the cost of spare parts.",
        ],
    ),
]

#: The same care for a submersible or solar pump, which has no pump rods
#: and no strokes to count. The handpump list used to go out with a
#: recorded submersible pump.
_OM_GUIDANCE_MOTORISED = [
    (
        "Daily",
        [
            ("Keep the pump house, apron and surroundings clean; no washing or "
            "animal watering at the tap stand."),
            ("Check for leaks, unusual pump or motor noise, discoloured water "
            "and a falling flow."),
            "Keep the drainage channel and soakaway free flowing.",
        ],
    ),
    (
        "Weekly",
        [
            "Record the hours of pumping and the meter reading, if fitted.",
            ("Check the control box, cables, starter and (for a solar pump) "
            "the array for damage, loose connections and shading."),
        ],
    ),
    (
        "Monthly",
        [
            "Measure and record the water level where a dip access exists.",
            "Collect the agreed user fees and update the cash book.",
            ("Inspect the fence and the sanitary protection zone (no pit "
            "latrine, refuse pit or animal pen within 30 m)."),
            "Check the running current against the commissioning value.",
        ],
    ),
    (
        "Yearly",
        [
            ("Service the pump and motor according to the manufacturer "
            "schedule; check the rising main and cable for corrosion and wear."),
            "Repeat the physico-chemical and bacteriological water tests.",
            "Review the tariff against the cost of spare parts and power.",
        ],
    ),
]


def om_guidance(pump_type: str) -> list:
    """The care list for the pump that was actually installed."""
    # read by the rule the drawing of the borehole reads it by, so the care
    # list and the pump drawn are of one pump
    return _OM_GUIDANCE_MOTORISED if is_motor_pump(pump_type) else _OM_GUIDANCE


@dataclass
class CommitteeMember:
    role: str
    name: str
    phone: str = ""


@dataclass
class HandoverReportInputs:
    site: SiteMetadata
    log: DrillingLog | None = None
    design: BoreholeDesign | None = None
    pumping: PumpingTestAnalysis | None = None
    quality: WaterQualityAssessment | None = None
    figures_dir: Path = Path(".")
    works_completed: list[str] = field(default_factory=list)
    # True when a geophysical survey sited the borehole; the default works
    # list only claims the siting survey when the caller says it happened
    sited: bool = False
    committee: list[CommitteeMember] = field(default_factory=list)
    committee_notes: str = ""
    tariff_note: str = ""
    pump_type: str = ""
    extra_recommendations: list[str] = field(default_factory=list)
    contractor_rep: str = ""
    client_rep: str = ""
    community_rep: str = ""
    #: The certification gate for this report, from
    #: :func:`groundwater.readiness.assess_readiness`. When it is not
    #: certifiable the cover says so; when it is absent nothing is
    #: stamped, so an existing caller is unaffected.
    readiness: Any = None
    #: The decisions signed on the Depth Spine, by stage
    #: (:mod:`groundwater.signoff`), printed where the report carries the
    #: figure they were signed on.
    decisions: dict | None = None


def build_handover_report(
    inputs: HandoverReportInputs,
    out_path: str | Path,
    config: Config | None = None,
    issue: Issue | None = None,
) -> Path:
    config = config or Config()
    site = inputs.site
    figures = Path(inputs.figures_dir)
    figures.mkdir(parents=True, exist_ok=True)
    # Qualify figure filenames with the site: several reports share one
    # figures directory in an app session and generation is guarded by an
    # existence check, so fixed names made the second report silently reuse
    # the first site's figures.
    slug = safe_slug(site.community, "site")

    rb = ReportBuilder(config.style, title=f"Handover Report - {site.community}",
                       kind="handover", issue=issue, config=config)
    rb.cover(
        title_lines=["PROJECT HANDOVER REPORT"],
        subtitle_lines=[
            "Borehole Water Supply",
            f"at {site.community}" + (f", {site.district} District" if site.district else ""),
        ],
        details=[
            ("Client", site.client),
            ("Project", site.project),
            ("Contractor", site.contractor),
            ("Date", site.date),
        ],
    )
    rb.provisional_stamp(inputs.readiness)
    rb.table_of_contents()

    # ---- executive summary ----------------------------------------------------
    exec_paras, exec_key = _executive_summary(inputs)
    rb.executive_summary(exec_paras, exec_key, _decisions(inputs, config))

    # ---- 1 project summary ----------------------------------------------------
    rb.heading("1. Project Summary", 1)
    lat_lon = site.latlon
    rb.header_block_table(
        [
            ("Community", site.community), ("Chiefdom", site.chiefdom),
            ("District", site.district), ("Client", site.client),
            ("Contractor", site.contractor), ("Project reference", site.project_ref),
            ("GPS East", utm_text(site, "easting")),
            ("GPS North", utm_text(site, "northing")),
            ("Latitude / Longitude",
             f"{lat_lon[0]:.5f} N, {abs(lat_lon[1]):.5f} W" if lat_lon else ""),
            ("Elevation",
             fmt_num(site.elevation_m) + " m" if site.elevation_m is not None else ""),
        ]
    )
    # the same maps and the same note as every other report: a site
    # without a GPS fix gets the area map and the sentence saying the
    # position is not recorded, not a marker-less map captioned as the
    # water point's location
    add_area_section(rb, site, figures, config.style, heading=None)

    # ---- 2 works completed ---------------------------------------------------------
    rb.heading("2. Works Completed", 1)
    works = inputs.works_completed or default_works(inputs)
    rb.bullets(works)

    # ---- 3 borehole data sheet ---------------------------------------------------
    rb.heading("3. Borehole Data Sheet", 1)
    rows: list[list[str]] = []
    log = inputs.log
    if log is not None:
        rows += [
            ["Borehole reference", log.borehole_ref],
            ["Total depth", fmt_num(log.total_depth_m) + " m"],
            ["Drilling method", log.drilling_method],
            ["Water strikes", ", ".join(f"{w:g} m" for w in log.water_strikes_m) or "n/a"],
            ["Completion date", log.completion_date],
            ["Status", log.status],
        ]
    if inputs.design is not None:
        rows += [[k, v] for k, v in inputs.design.summary_rows()]
    analysis = inputs.pumping
    if analysis is not None:
        if analysis.transmissivity_m2_per_day:
            rows.append(["Transmissivity", fmt_num(analysis.transmissivity_m2_per_day) + " m2/day"])
        yr = analysis.yield_recommendation
        if yr is not None:
            if yr.safe_yield_m3_per_h:
                rows.append([
                    f"Safe yield (safety factor {yr.safety_factor:g})",
                    yr.yield_range_text
                    + (" (indicative)" if yr.is_indicative else ""),
                ])
                rows.append([
                    "Yield confidence",
                    ("indicative: " + "; ".join(yr.confidence_reasons))
                    if yr.is_indicative else "established",
                ])
            # the design's intake where there is one: it may have moved the
            # yield's depth out of a screen into plain casing
            intake = (inputs.design.pump_intake_m
                      if inputs.design is not None and inputs.design.pump_intake_m
                      else yr.pump_installation_depth_m)
            if intake:
                rows.append(["Pump intake depth",
                             fmt_num(intake) + " m below the top of the casing"])
    if inputs.pump_type:
        rows.append(["Pump type", inputs.pump_type])
    # one row per item: the log and the design both carry a total depth
    # and a static level, and the sheet printed each twice
    seen: set[str] = set()
    rows = [row for row in rows if not (row[0] in seen or seen.add(row[0]))]
    rb.table(rows, header=["Item", "Value"], caption="Key borehole data.")

    if inputs.design is not None:
        design_fig = figures / f"borehole_design_{slug}.png"
        draw_borehole_design(
            inputs.design, log, path=design_fig, style=config.style, pump_type=inputs.pump_type,
            **sheet_heading(inputs.design, log, site),
        )
        rb.figure(
            design_fig,
            ("As-built borehole diagram." if inputs.design.as_built
             else "Borehole construction design. " + inputs.design.construction_note),
            width_cm=16.0,
        )
        notes = [str(f) for f in inputs.design.flags if f.level in ("warning", "error")]
        if notes:
            rb.paragraph("Design notes:", bold=True)
            rb.bullets(notes)

    # ---- 4 water quality ------------------------------------------------------------
    rb.heading("4. Water Quality", 1)
    if inputs.quality is not None:
        rb.paragraph(inputs.quality.verdict, align="justify")
        # every exceedance, national ones included: a national breach is a
        # compliance failure and must appear in the table, not be dropped
        exceed = inputs.quality.all_exceedances
        if exceed:
            rb.table(
                [[r.parameter, unquantified_text(r) or fmt_num(r.value), r.unit,
                  r.remark] for r in exceed],
                header=["Parameter", "Value", "Unit", "Remark"],
                caption="Parameters above guideline or standard limits.",
            )
            # a national limit the quality report calls provisional is
            # provisional here too, judged by the table the assessment used
            if any(r.sl_provisional for r in exceed):
                rb.paragraph(PROVISIONAL_NATIONAL_NOTE, align="justify", italic=True)
    else:
        rb.paragraph("Water quality results are reported separately.")

    # ---- 5 O&M -------------------------------------------------------------------------
    rb.heading("5. Operation and Maintenance Guidance", 1)
    rb.paragraph(
        "The lifetime of the borehole depends on routine care. The tasks "
        "below follow standard rural water supply practice; the community "
        "should keep a logbook of all maintenance, breakdowns and payments.",
        align="justify",
    )
    for period, tasks in om_guidance(inputs.pump_type):
        rb.paragraph(period, bold=True)
        rb.bullets(tasks)
    yr = analysis.yield_recommendation if analysis else None
    if yr is not None and yr.safe_yield_m3_per_h:
        rb.paragraph(
            f"Operate the pump at no more than {fmt_num(yr.safe_yield_m3_per_h)} "
            "m3/h and allow the recommended rest periods. If the water level "
            "reaches the pump intake, stop pumping and let the borehole recover.",
            bold=True,
        )
    if inputs.tariff_note:
        rb.paragraph(f"Tariff arrangement: {inputs.tariff_note}")

    # ---- 6 committee -----------------------------------------------------------------
    rb.heading("6. Community / WASH Committee", 1)
    if inputs.committee:
        rb.table(
            [[m.role, m.name, m.phone] for m in inputs.committee],
            header=["Role", "Name", "Phone"],
            caption="WASH committee members responsible for the water point.",
        )
    else:
        rb.paragraph(
            "The WASH committee membership should be recorded here (chair, "
            "secretary, treasurer, caretakers) with contact numbers."
        )
    if inputs.committee_notes:
        rb.paragraph(inputs.committee_notes, align="justify")

    # ---- 7 recommendations -----------------------------------------------------------
    rb.heading("7. Recommendations", 1)
    recs = [
        ("Protect the wellhead: keep the 30 m sanitary zone free of latrines, "
        "refuse pits and animal pens."),
        ("Keep this report and the borehole data sheet with the committee "
        "records; any future contractor will need them."),
        ("Report persistent taste, odour or discolouration to the district "
        "water office and arrange a water quality test."),
    ]
    state = inputs.quality.verdict_state if inputs.quality is not None else None
    if state in ("health_fail", "national_fail"):
        recs.insert(
            0,
            "Implement the treatment measures in the water quality report "
            "before the water is used for drinking.",
        )
    elif state == "indeterminate":
        recs.insert(
            0,
            "Do not describe this supply as safe to drink until the water "
            "quality results are complete: "
            + "; ".join(inputs.quality.uncertainties)
            + ".",
        )
    if (
        inputs.quality is not None
        and inputs.quality.corrosivity is not None
        and inputs.quality.corrosivity.is_aggressive
    ):
        recs.insert(0, inputs.quality.corrosivity.materials_note)
    recs.extend(inputs.extra_recommendations)
    rb.bullets(recs)

    # ---- signatures ----------------------------------------------------------------------
    rb.heading("8. Handover Signatures", 1)
    signed = [rb.paragraph(
        "The works described above are handed over to the client and the "
        "community in working condition."
    )]
    for role, name in (
        ("For the contractor", inputs.contractor_rep or site.contractor),
        ("For the client", inputs.client_rep or site.client),
        ("For the community / WASH committee", inputs.community_rep),
    ):
        signed += [
            rb.paragraph(""),
            rb.paragraph("." * 30),
            rb.paragraph(f"{role}: {name}", bold=True),
            rb.paragraph("Date: ........................"),
        ]
    # one page to sign, with what is signed for at the head of it
    rb.keep_together(signed)
    rb.sign_off("handover", inputs.decisions, design=inputs.design, analysis=inputs.pumping,
                assessment=inputs.quality)

    # ---- references and glossary -----------------------------------------------
    rb.references(references_for("handover"))
    rb.glossary(GLOSSARY)

    return rb.save(out_path)


def _decisions(inputs: HandoverReportInputs, config: Config) -> list:
    """The safe yield and the pump intake this report prints, each with its
    band (PLAN.md step 3.6); the intake is the design's where it has one,
    as the summary table's is."""
    analysis = inputs.pumping
    if analysis is None:
        return []
    design = inputs.design
    intake = design.pump_intake_m if design is not None and design.pump_intake_m else None
    return [d for d in (yield_decision(analysis, config.pumping), pump_decision(
        analysis, intake, design.pump_intake_by or "given" if design is not None else None)) if d]


def _executive_summary(inputs: HandoverReportInputs) -> tuple[list[str], list[str]]:
    """Compose the handover executive summary from the assembled results."""
    site = inputs.site
    community = site.community or "the water point"
    log = inputs.log
    analysis = inputs.pumping
    yr = analysis.yield_recommendation if analysis else None
    quality = inputs.quality

    bits = [
        f"This report hands over the completed borehole water supply at "
        f"{community}" + (f", {site.district} District" if site.district else "") + "."
    ]
    if log is not None and log.total_depth_m:
        s = f"The borehole was drilled to {fmt_num(log.total_depth_m)} m"
        if log.status:
            s += f" and is recorded as {log.status.lower()}"
        bits.append(s + ".")
    if yr is not None and yr.safe_yield_m3_per_h:
        bits.append(
            f"The recommended safe yield is {fmt_num(yr.safe_yield_m3_per_h)} m3/h."
        )
        if yr.is_indicative:
            bits.append(yr.confidence_text)
    if quality is not None:
        # Chosen on the full verdict state, not the health exceedances alone:
        # a national breach or an unevaluable panel used to read as suitable.
        sentence = suitability_sentence(quality)
        if quality.verdict_state in ("health_fail", "national_fail"):
            sentence = sentence.rstrip(".") + "; see the water quality section."
        bits.append(sentence)

    key: list[str] = []
    if log is not None and log.total_depth_m:
        key.append(
            f"Borehole depth: {fmt_num(log.total_depth_m)} m"
            + (f", {log.status}." if log.status else ".")
        )
    # the safe yield and the pump intake are the decision numbers under these
    # findings, each with its band (PLAN.md step 3.6)
    if quality is not None:
        key.append("Water safety: " + SUITABILITY_PHRASE[quality.verdict_state])
    key.append(
        "Keep this report with the WASH committee records and maintain the "
        "sanitary protection zone around the wellhead."
    )
    return [" ".join(bits)], key


def default_works(inputs: HandoverReportInputs) -> list[str]:
    """The works list, built only from what the project actually holds.

    This document is signed by the contractor, the client and the
    community, so it must not assert a pumping test or a laboratory
    analysis that nobody supplied. Each bullet is conditioned on the object
    that evidences it; ``works_completed`` remains the explicit override.

    It is also why a bullet names its method and carries its quantity: an
    interim payment is argued from this list, and what a quantity surveyor
    checks is the drilled depth, the screen run and the seal. "Cased and
    screened" is not a figure anybody can measure against.

    The words are in ``data/text/handover.yaml``, which the browser's
    ``handoverWorks`` in ``docs/js/gwt-docx.js`` reads too, and
    ``tests/webapp/parity.mjs`` holds the two lists to each other, so a
    reworded bullet is reworded in both. They used to differ in
    four of seven bullets, which handed one borehole two different
    certificates: a surveyor got the casing size or the screen run, never
    both, and never the seal.
    """
    works = []
    if inputs.sited:
        works.append(phrase("handover.works_siting"))
    log = inputs.log
    # The depth is the first quantity anyone measures the claim against, so
    # the bullet waits for one rather than certifying a borehole drilled to
    # "n/a" off a sheet where nobody wrote the depth down.
    if log is not None and log.total_depth_m is not None:
        if log.drilling_method:
            works.append(phrase("handover.works_drilling_by", depth=log.total_depth_m,
                                method=str(log.drilling_method)))
        else:
            works.append(phrase("handover.works_drilling", depth=log.total_depth_m))
    design = inputs.design
    if design is not None:
        # The fill is the design's own, and the bullet says "designed" unless
        # the log records the screens as installed: it certified "gravel
        # pack" over a 19 mm annulus the design had left empty, and 19 m of
        # screen as completed work above a drawing captioned "not an
        # as-built record".
        fill = phrase_table("handover.annular_fill").get(design.annular_fill)
        if fill is None:
            fill = phrase("handover.fill_none", annulus_mm=design.annulus_mm)
        built = dict(
            casing_in=design.casing_diameter_in, material=design.casing_material,
            screen_m=design.total_screen_length_m, fill=fill,
            seal_m=design.sanitary_seal[1],
        )
        works.append(phrase("handover.works_construction", **built) if design.as_built
                     else phrase("handover.works_construction_designed", record=design.log_record, **built))
        works.append(phrase("handover.works_development"))
    if inputs.pumping is not None:
        works.append(phrase("handover.works_pumping_test"))
    if inputs.quality is not None:
        works.append(phrase("handover.works_quality"))
    # No wellhead bullet. This used to be appended unconditionally, which made
    # the docstring above false in its own function: the toolkit holds no
    # headworks record of any kind, so there was nothing for it to be
    # conditioned on and the list certified an apron and a drainage channel on
    # every borehole - including one whose only input was a drilling log. A
    # supervisor who built them says so through ``works_completed``, which is
    # what that field is for.
    return works
