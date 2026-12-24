"""Dr. Timbo completion example: the full Phase 2 chain.

Drilling log + constant discharge test + water quality results are
parsed from the transcribed template files, the borehole design is
generated and drawn to scale, and three reports are produced: the
borehole completion report, the water quality report and the project
handover report.

Run from the repository root:

    python examples/run_dr_timbo_completion.py
"""

from __future__ import annotations

from pathlib import Path

from groundwater import Project
from groundwater.design import design_borehole, pump_intake_floor
from groundwater.hydraulics import analyse_pumping_test
from groundwater.ingestion import (
    check_all,
    read_drilling_workbook,
    read_pumping_workbook,
    read_quality_workbook,
)
from groundwater.quality import assess_sample
from groundwater.readiness import assess_readiness
from groundwater.reporting.completion import (
    CompletionReportInputs,
    build_completion_report,
)
from groundwater.reporting.context import context_map_figures
from groundwater.reporting.handover import (
    CommitteeMember,
    HandoverReportInputs,
    build_handover_report,
)
from groundwater.reporting.quality import QualityReportInputs, build_quality_report
from groundwater.text import phrase_table
from groundwater.verification import Issue, evidence_entry

HERE = Path(__file__).parent
DATA = HERE / "data" / "dr_timbo"


def main(out_root: Path | None = None) -> None:
    project = Project.open((out_root or HERE / "projects") / "dr_timbo")
    project.clear_outputs()

    # ---- parse everything -----------------------------------------------------
    log = read_drilling_workbook(DATA / "dr_timbo_drilling_log.xlsx")
    test = read_pumping_workbook(DATA / "dr_timbo_constant_test.xlsx")
    sample = read_quality_workbook(DATA / "dr_timbo_water_quality.xlsx")
    project.site = log.site
    project.save_metadata()

    print("consistency checks:")
    for flag in check_all(
        [("drilling log", log.site), ("pumping test", test.site), ("quality", sample.site)]
    ):
        print(" ", flag)

    # ---- analysis ----------------------------------------------------------------
    analysis = analyse_pumping_test(test, project.config.pumping)
    safe_yield = analysis.yield_recommendation.safe_yield_m3_per_h
    print(
        f"\nT = {analysis.transmissivity_m2_per_day and round(analysis.transmissivity_m2_per_day, 2)} m2/day, "
        f"safe yield = {safe_yield and round(safe_yield, 2)} m3/h"
    )
    assessment = assess_sample(sample)
    print("water quality:", assessment.verdict.split(".")[0] + ".")

    design = design_borehole(
        log=log,
        static_water_level_m=test.static_water_level_m,
        pump_intake_m=analysis.yield_recommendation.pump_installation_depth_m,
        pump_intake_floor_m=pump_intake_floor(
            analysis.yield_recommendation, project.config.pumping.pump_submergence_min_m),
        rules=project.config.design,
    )

    # ---- the certification gate ---------------------------------------------------
    # The transcribed sheets carry no GPS fix, and a borehole nobody can find
    # again cannot be certified. This example used to supply an illustrative
    # position here so the covers came out clean, which is the one thing
    # CONTRIBUTING.md tells contributors never to do: the reports it wrote
    # asserted a GPS fix that nobody had taken, and said nothing in the
    # document about where it came from. The sheets are left as they were
    # found, so the three reports carry the provisional stamp and list the
    # position as outstanding - which is what this data honestly supports,
    # and a better demonstration of the gate than a clean cover is.
    #
    # The files are named to the gate for the same reason. The drilling log
    # and the constant discharge test are transcribed from the WiNGiN
    # completion report, but the water quality workbook is synthetic - no
    # sample was ever taken, and its determinand values exist to exercise the
    # assessment. A quality report that quoted them without saying so would be
    # stating arsenic and coliform results for a sample that does not exist.
    state = {
        "site": log.site, "drilling_log": log, "pump_analysis": analysis,
        "wq_assessment": assessment, "borehole_design": design,
        "sources": {
            "log": {"name": "dr_timbo_drilling_log.xlsx"},
            "pump": {"name": "dr_timbo_constant_test.xlsx"},
            "wq": {"name": "dr_timbo_water_quality.xlsx"},
        },
    }
    gates = {kind: assess_readiness(state, kind) for kind in ("completion", "quality", "handover")}
    for kind, gate in gates.items():
        print(f"readiness ({kind}):", gate.summary)

    # ---- reports --------------------------------------------------------------------
    # Each report's manifest lists the workbooks it was issued from by their
    # SHA-256 (PLAN.md step 8.1). No issue date is given: a worked example is
    # not issued on a day, and the date is an input, never the clock.
    kinds = phrase_table("verification.evidence_kinds")
    issue = Issue(evidence=tuple(
        evidence_entry(kinds[role], name, (DATA / name).read_bytes())
        for role, name in (("drilling", "dr_timbo_drilling_log.xlsx"),
                           ("pumping", "dr_timbo_constant_test.xlsx"),
                           ("quality", "dr_timbo_water_quality.xlsx"))))
    completion = build_completion_report(
        CompletionReportInputs(
            log=log,
            design=design,
            pumping=analysis,
            quality=assessment,
            readiness=gates["completion"],
            figures_dir=project.figures,
            development_record=[
                ("17:00", "17:17", "", "Muddy water flushed out"),
                ("17:17", "17:47", "2.5", "Cloudy water flushed out"),
                ("17:48", "18:00", "", "Clean water flushed out"),
            ],
            development_note=(
                "The borehole was developed by surging with compressed air and "
                "air lifting."
            ),
            pump_type="Submersible pump",
            # no placeholder signatory: the sheet's supervisor signs
        ),
        project.report_path("Dr_Timbo_Borehole_Completion_Report.docx"),
        project.config,
        issue=issue,
    )
    print("\ncompletion report:", completion.name)

    quality_report = build_quality_report(
        QualityReportInputs(
            assessment=assessment,
            figures_dir=project.figures,
            # no placeholder analyst: the signature block is left for a name
            readiness=gates["quality"],
        ),
        project.report_path("Dr_Timbo_Water_Quality_Report.docx"),
        project.config,
        issue=issue,
    )
    print("water quality report:", quality_report.name)

    handover = build_handover_report(
        HandoverReportInputs(
            site=log.site,
            log=log,
            design=design,
            pumping=analysis,
            quality=assessment,
            figures_dir=project.figures,
            committee=[
                CommitteeMember("Chairperson", "To be completed"),
                CommitteeMember("Secretary", "To be completed"),
                CommitteeMember("Treasurer", "To be completed"),
                CommitteeMember("Caretaker", "To be completed"),
            ],
            pump_type="Submersible pump",
            contractor_rep="WiNGiN Heavy Duty Machines Co. Ltd",
            client_rep="Dr. Timbo",
            readiness=gates["handover"],
        ),
        project.report_path("Dr_Timbo_Handover_Report.docx"),
        project.config,
        issue=issue,
    )
    print("handover report:", handover.name)

    # none of these prints the geology and the aquifers around the site
    context_map_figures(log.site, project.figures, project.config.style)


if __name__ == "__main__":
    main()
