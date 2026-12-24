"""Borehole design: the construction drawing and the completion report."""

from __future__ import annotations

import streamlit as st

from groundwater.depth_spine.kept import same_place
from groundwater.design import draw_borehole_design
from groundwater.reporting.completion import (
    build_completion_report,
    CompletionReportInputs,
)
from groundwater.text import phrase
from groundwater.utils import fmt_num

from shared import (
    app_config,
    choose_input,
    design_changed,
    figure,
    issue_for,
    offer_document,
    offer_download,
    project_design,
    parse_source,
    plain,
    report_gate,
    show_flags,
    spine_decisions,
    take_log,
    workdir,
    _working,
)

def _show_rising_main(design) -> None:
    """What the design specifies for the rising main, how often it is
    inspected, and why: the water quality sample's corrosivity indices and pH
    (PLAN.md step 7.2, groundwater.design.materials). The browser app's
    design page shows the same card."""
    choice = getattr(design, "rising_main", None)
    if not choice:
        return
    st.subheader("Rising main")
    # free to break: the values are words, and were cut to "galvanise..."
    main, inspection = st.container(key="gw_words_rising_main").columns(2)
    main.metric(
        "Rising main", choice["material"],
        help=("In place of the " + choice["standard"] + " one the handpump line "
              "includes." if choice["upgraded"]
              else "The one the handpump line includes."),
    )
    inspection.metric("Rising main inspection", f"every {choice['inspection_months']:g} months")
    # aggressive water, or water nobody has analysed, is a warning
    box = st.info if choice["chemistry"] == "not_aggressive" else st.warning
    box(choice["statement"])
    if choice["upgraded"]:
        st.caption(
            "The Costing & BoQ page prices it as a line extra over the "
            "handpump, over the pump intake depth (over the whole depth where "
            "no intake is known). Load or change the sample on the Water "
            "quality page and the design follows it."
        )
    else:
        st.caption("Load or change the sample on the Water quality page and "
                   "the design follows it.")


def _offer_report(log, design) -> None:
    """The completion report: the document the client is handed for the
    borehole itself. Until this page offered it, it was the one report the
    desktop app could not produce - it had to be written from a script."""
    st.subheader("Borehole completion report")
    construction = "" if design is None else (
        "the as-built construction, " if design.as_built else "the construction design, ")
    st.caption(
        "Introduction, methodology, the drilling record, the borehole log "
        f"table, {construction}the pumping test, the "
        "installation, the water quality summary and the recommendations."
        + ("" if design is not None else
           " The construction is left out: no design is made of this hole.")
    )
    _completion_gate = report_gate("completion")
    if st.button("Build borehole completion report",
                 key="build_completion_report"):
        with _working("Building the borehole completion report..."):
            report_path = build_completion_report(
                CompletionReportInputs(
                    log=log,
                    design=design,
                    pumping=st.session_state.get("pump_analysis"),
                    quality=st.session_state.get("wq_assessment"),
                    pump_type=st.session_state.get("ho_pump_type") or "",
                    figures_dir=workdir(),
                    readiness=_completion_gate,
                    decisions=spine_decisions(),
                ),
                workdir() / "Borehole_Completion_Report.docx",
                app_config(),
                issue=issue_for("completion"),
            )
        offer_document(report_path,
                       "Download borehole completion report (.docx)")


def render() -> None:
    st.header("Borehole design")
    st.caption(
        "A to-scale construction design from the drilling log, following "
        "the configured design rules."
    )
    # the co-pilot is a browser page; a feature in one app says so in both
    st.caption(phrase("drilling_copilot.browser_only"))
    path = choose_input(
        "Drilling log (standard template)", "log", ["xlsx"],
        ["dr_timbo/dr_timbo_drilling_log.xlsx"],
    )
    # The pumping test, when the Pumping test page has run one, is what the
    # completion report's design is built from; this page used to ask for a
    # static water level with nothing in the box and pass no pump intake at
    # all, so the intake checks never ran on the design this page hands on and
    # the two pages disagreed about the same borehole.
    _design_analysis = st.session_state.get("pump_analysis")
    _test_swl = (
        _design_analysis.test.static_water_level_m if _design_analysis else None
    )
    # read before the box is drawn: another hole's log takes the level typed
    # for the last one out of it
    log = parse_source("log", path)[0] if path is not None else None
    if log is not None:
        take_log(log)
        if not same_place(st.session_state, log):
            # the sidebar is drawn already, with the last hole's site details
            st.rerun()
    # The box shows the level the design uses: the test's, unless the analyst
    # typed another. It was prefilled only when the widget had never run, so
    # opening the app before loading a test left it at 0.0 under a caption
    # saying "Prefilled from the pumping test" while the design used the
    # test's level. shared.refresh_derived fills it in before any page runs,
    # because the test can change while this page is not on screen.
    st.number_input("Static water level (m)", min_value=0.0, step=0.1, key="design_swl",
                    on_change=design_changed)
    if _test_swl is not None:
        st.caption(
            f"Prefilled from the pumping test on this project "
            f"({fmt_num(_test_swl)} m). Type over it to design against another level."
        )
    if log is not None:
        show_flags(log.flags)
        try:
            design = project_design(log, _design_analysis)
        except ValueError as exc:
            st.session_state.pop("borehole_design", None)
            st.error(plain(f"No design can be made from this drilling log. {exc}"))
            # the hole has been drilled all the same, and its record is reported
            _offer_report(log, None)
            return
        st.session_state.borehole_design = design
        # the annulus rule and the pump-intake checks are on the design
        # itself now, so the report and the browser app see them too
        show_flags(design.flags)
        # The drawing across the whole page: it is a sheet of a drilling
        # report, and in half the page its words could not be read
        drawing = figure(
            draw_borehole_design, design, log,
            title=("As-built borehole record" if design.as_built else "Borehole design")
            + f" - {log.site.community or 'site'}",
            pump_type=st.session_state.get("ho_pump_type") or "",
            file_name="design.png",
        )
        st.image(str(drawing))
        offer_download(drawing, "Download design drawing (.png)")
        col_table, col_basis = st.columns([2, 3])
        with col_table:
            st.table(design.summary_rows())
        with col_basis:
            st.caption(plain(design.construction_note))
            st.markdown("**Design basis**")
            st.markdown("\n".join(f"- {plain(line)}" for line in design.design_basis))
        _show_rising_main(design)
        st.info(
            "The Costing & BoQ page can price this design: casing, screen, "
            "gravel and rising main quantities carry over automatically."
        )
        _offer_report(log, design)
