"""Kuntolo step test example: pending-discharge workflow.

The Kuntolo field sheet does not record the discharge of any step, so
this example shows exactly what the system produces in that state: the
water level and drawdown curves, the stabilised level and available
drawdown, the data verification flags (including the negative drawdown
anomaly on this sheet), and a pumping test report with transmissivity
and yield marked as pending.

Supply the discharges (uncomment below) and the same script completes
the Hantush-Bierschenk analysis and the yield recommendation.

Run from the repository root:

    python examples/run_kuntolo_step_test.py
"""

from __future__ import annotations

from pathlib import Path

from groundwater import Project
from groundwater.hydraulics import analyse_pumping_test
from groundwater.ingestion import read_pumping_workbook
from groundwater.models import SiteMetadata
from groundwater.readiness import assess_readiness
from groundwater.reporting.context import context_map_figures
from groundwater.reporting.pumping import PumpingReportInputs, build_pumping_report
from groundwater.text import phrase_table
from groundwater.verification import Issue, evidence_entry

HERE = Path(__file__).parent
TEST_FILE = HERE / "data" / "kuntolo" / "kuntolo_step_test.xlsx"


def main(out_root: Path | None = None) -> None:
    project = Project.create(
        (out_root or HERE / "projects") / "kuntolo",
        SiteMetadata(client="ACF", community="Kuntoloh", district="Port Loko"),
    )
    project.clear_outputs()

    test = read_pumping_workbook(TEST_FILE)
    print(f"test type: {test.test_type}, steps: {len(test.steps)}, "
          f"SWL: {test.static_water_level_m} m")
    for flag in test.flags:
        print(" ", flag)

    # --- once the field team supplies the step discharges, enter them here ---
    # test.steps[0].discharge_m3_per_h = 1.5
    # test.steps[1].discharge_m3_per_h = 2.2
    # test.steps[2].discharge_m3_per_h = 3.0

    analysis = analyse_pumping_test(test, project.config.pumping)
    yr = analysis.yield_recommendation
    print("\ntransmissivity:", analysis.transmissivity_m2_per_day, "m2/day")
    print("available drawdown:", yr.available_drawdown_m, "m")
    print("safe yield:", yr.safe_yield_m3_per_h, "m3/h")
    print("basis:", yr.basis)

    # the certification gate: with the discharges still pending this report
    # is stamped PROVISIONAL on its cover, which is the point of the example
    readiness = assess_readiness(
        {"site": test.site, "pump_analysis": analysis}, "pumping"
    )
    print("\nreadiness:", readiness.summary)

    report = build_pumping_report(
        PumpingReportInputs(
            analysis=analysis,
            figures_dir=project.figures,
            # no placeholder analyst: the signature block is left for a name
            readiness=readiness,
        ),
        project.report_path("Kuntolo_Pumping_Test_Report.docx"),
        project.config,
        # the manifest lists the sheet by its SHA-256 (PLAN.md step 8.1); a
        # worked example is issued on no day
        issue=Issue(evidence=(evidence_entry(phrase_table("verification.evidence_kinds")["pumping"],
                                             TEST_FILE.name, TEST_FILE.read_bytes()),)),
    )
    print(f"\nreport written to {report}")

    # it does not print the geology and the aquifers around the site
    context_map_figures(test.site, project.figures, project.config.style)


if __name__ == "__main__":
    main()
