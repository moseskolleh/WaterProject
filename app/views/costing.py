"""Costing & BoQ: the cost estimate, the bill of quantities and a programme."""

from __future__ import annotations

import streamlit as st

from groundwater.costing import (
    estimate_programme_cost,
    plot_cost_breakdown,
    plot_cost_distribution,
    plot_programme_gantt,
    sample_programme_cost,
    write_boq_workbook,
)
from groundwater.costing.distribution import (
    cost_range_header,
    cost_range_rows,
    cost_range_text,
    programme_range_rows,
    programme_range_text,
)
from groundwater.design import MAX_TOTAL_DEPTH_M
from groundwater.reporting.costing import build_cost_report, CostReportInputs
from groundwater.siting.odds import programme_offer, programme_rate
from groundwater.text import phrase, phrase_table
from groundwater.utils import and_join, fmt_usd

from shared import (
    COSTING_DEFAULTS,
    app_config,
    cached_rates,
    compute_cost_estimate,
    cost_differs,
    cost_spread_for,
    cost_spread_inputs,
    costing_basis,
    first_point_survey,
    issue_for,
    manual_costing_inputs,
    _next_step,
    offer_document,
    offer_download,
    plain,
    project_overburden_basis,
    report_gate,
    show_flags,
    show_measurements,
    site_from_state,
    spine_decisions,
    survey_measurements,
    table_height,
    workdir,
    working_rates,
)

def _first_point_odds():
    """The chance of a working borehole at the survey's first-ranked point,
    or None before a survey is inverted."""
    return first_point_survey()[0]


def _show_spread(text: list[str], rows: list[list[str]], chart, caption: str) -> None:
    """The planning figure: which figure is which, then the sentences, the
    table and the curve (PLAN.md step 3.4)."""
    st.subheader(phrase("cost_range.heading"))
    st.info(plain(text[0]))
    for line in text[1:]:
        st.markdown(plain(line))
    header = cost_range_header()
    st.table([dict(zip(header, row, strict=True)) for row in rows])
    st.image(str(chart), caption=caption)


#: The least depth a borehole is priced for with no design.
MIN_DEPTH_M = 1.0

#: The programme's own inputs and the value each starts at.
_PROGRAMME = {"cost_prog_n": 10, "cost_prog_km": 15.0, "cost_prog_success": 80.0}


def _programme_basis() -> tuple:
    """What "Estimate programme" prices as the page stands: the borehole as
    typed, how many of them, and the rates and percentages. Kept with the
    programme estimated from them, which is out of date once they differ."""
    n_wells, inter_km, success = (st.session_state.get(k, v) for k, v in _PROGRAMME.items())
    _inputs, rates, percentages = costing_basis()
    return manual_costing_inputs(), int(n_wells), dict(
        rates=rates, inter_site_distance_km=inter_km, success_rate_percent=success, **percentages)


def _programme_out_of_date() -> bool:
    kept = st.session_state.get("programme_estimate")
    return kept is not None and kept[4][:3] != _programme_basis()


def _sample_programme_spread(per_well, n_wells: int, kwargs: dict, depth):
    """The programme's planning figure and its curve, drawn at ``depth``."""
    spread = sample_programme_cost(
        per_well, n_wells, depth=depth, config=app_config(),
        **{k: v for k, v in kwargs.items() if k != "exchange_rate_sle_per_usd"})
    marks = phrase_table("cost_range.marks")
    path = workdir() / "programme_distribution.png"
    plot_cost_distribution(
        spread.curve, [(marks["estimate"], spread.estimate_usd),
                       (marks["budget"], spread.budget_usd)],
        path, app_config().style, title=marks["programme_title"])
    return spread, path


def _programme_spread():
    """The programme's planning figure and its curve, or (None, None) before
    a programme is estimated. A range sampled, or a survey inverted, since
    the programme was estimated changes the depth it is drawn at, so it is
    sampled again at the depth the borehole's figure now uses rather than
    shown stale beside it."""
    kept = st.session_state.get("programme_estimate")
    if kept is None:
        return None, None
    programme, gantt_path, spread, path, (per_well, n_wells, kwargs, depth) = kept
    now = cost_spread_inputs()["depth"]
    if now != depth:
        spread, path = _sample_programme_spread(per_well, n_wells, kwargs, now)
        st.session_state.programme_estimate = (programme, gantt_path, spread, path,
                                               (per_well, n_wells, kwargs, now))
    return spread, path


def _use_rate(rate: float) -> None:
    st.session_state["cost_prog_success"] = rate


def _offer_files(estimate, boq_path, kept_spread, measurements) -> None:
    """The bill's workbook and the cost report, of an estimate that is of the
    design and the inputs on the page."""
    st.caption(
        "The report cover uses the site details from the sidebar."
    )
    # the gate reads the cost's band from the distribution the report
    # prints it from (PLAN.md step 3.6)
    _cost_gate = report_gate("costing", scope="estimate",
                             decided={"cost_distribution": (kept_spread or (None,))[0]})
    # the package roll-up, when one has been estimated from the inputs on
    # the page: it is the number a programme is budgeted against
    programme = st.session_state.get("programme_estimate")
    if _programme_out_of_date():
        programme = None
        st.caption("The programme below was estimated from other inputs than the page has now, "
                   "so the report leaves it out until it is estimated again.")
    dl1, dl2 = st.columns(2)
    with dl1:
        offer_download(boq_path, "Download bill of quantities (.xlsx)")
    with dl2:
        if st.button("Build cost estimate report", key="build_cost_report"):
            report_path = build_cost_report(
                CostReportInputs(
                    estimate=estimate,
                    site=site_from_state(),
                    figures_dir=workdir(),
                    readiness=_cost_gate,
                    programme=programme[0] if programme else None,
                    distribution=(kept_spread or (None,))[0],
                    programme_distribution=_programme_spread()[0] if programme else None,
                    measurements=measurements,
                    decisions=spine_decisions(),
                ),
                workdir() / "Cost_Estimate_Report.docx",
                app_config(),
                issue=issue_for("costing"),
            )
            offer_document(report_path, "Download cost estimate report (.docx)")


def render() -> None:
    st.header("Borehole costing")
    st.caption(
        "Cost estimate and bill of quantities following the RWSN "
        "Cost-Effective Boreholes methodology: cost first, price "
        "separately, both stage and resource breakdowns."
    )

    design = st.session_state.get("borehole_design")
    use_design = False
    if design is not None:
        use_design = st.toggle(
            f"Use the design from the Borehole design page "
            f"({design.total_depth_m:g} m, {design.casing_diameter_in:g} inch casing)",
            value=True,
            key="cost_use_design",
        )

    # a keyed widget ignores a changed value= once it has state, so the
    # depth is reset when the design source changes or is toggled. The
    # design can change while this page is not on screen, so that is done by
    # shared.refresh_derived, before any page runs (cost_design_sig).

    # a project file can hold a depth the box does not take, and Streamlit
    # puts the box back to its start without a word
    held = st.session_state.get("cost_depth")
    if held is not None and not MIN_DEPTH_M <= held <= MAX_TOTAL_DEPTH_M:
        st.warning(plain(phrase("costing.depth_outside", depth=held, low=MIN_DEPTH_M, high=MAX_TOTAL_DEPTH_M)))

    col1, col2, col3 = st.columns(3)
    with col1:
        st.number_input(
            "Total depth (m)", min_value=MIN_DEPTH_M, max_value=MAX_TOTAL_DEPTH_M,
            value=float(design.total_depth_m) if use_design else COSTING_DEFAULTS["cost_depth"],
            step=1.0, key="cost_depth", disabled=use_design,
        )
    with col2:
        overburden = st.number_input(
            "Overburden thickness (m)", min_value=0.0,
            value=COSTING_DEFAULTS["cost_overburden"], step=1.0,
            key="cost_overburden",
            help="Weathered zone drilled by rotary. 0 takes it from the drilling "
            "log, else from the sounding ranked first, else half the depth "
            "(at most 30 m).",
        )
    with col3:
        st.number_input(
            "Mobilisation distance, one way (km)", min_value=0.0,
            value=COSTING_DEFAULTS["cost_distance"], step=10.0, key="cost_distance",
        )

    with st.expander("Adjust assumptions and percentages"):
        # each starts at COSTING_DEFAULTS, which the Depth Spine prices with
        # too until the page has been opened
        start = COSTING_DEFAULTS
        c1, c2, c3, c4 = st.columns(4)
        c1.number_input("Overheads (%)", 0.0, 100.0, start["cost_overheads"], 1.0,
                        key="cost_overheads",
                        help="RWSN: usually 10 to 20 percent of contract value.")
        c2.number_input("Margin (%)", 0.0, 100.0, start["cost_margin"], 1.0, key="cost_margin")
        c3.number_input("Contingency (%)", 0.0, 100.0, start["cost_contingency"], 1.0,
                        key="cost_contingency")
        c4.number_input("Exchange rate (SLE per USD)", 1.0, 1000.0, start["cost_fx"], 0.5,
                        key="cost_fx")
        c5, c6, c7, c8 = st.columns(4)
        c5.number_input("Handpumps", 0, 5, start["cost_handpumps"], key="cost_handpumps")
        c6.number_input("Water quality samples", 0, 10, start["cost_samples"], key="cost_samples")
        c7.number_input("Development (h)", 0.0, 200.0, start["cost_dev_hours"], 1.0,
                        key="cost_dev_hours")
        c8.number_input("Test pumping (h)", 0.0, 200.0, start["cost_test_hours"], 1.0,
                        key="cost_test_hours")
        c9, c10 = st.columns(2)
        c9.number_input(
            "VAT/GST (%) - optional", 0.0, 50.0, start["cost_vat"], 1.0, key="cost_vat",
            help="Optional; leave at 0 to keep tax out of the price. "
            "Sierra Leone GST is 15 percent where it applies.",
        )
        c10.number_input(
            "Expected success rate (%)", 1.0, 100.0, 100.0, 5.0,
            key="cost_success",
            help="Under a no water no pay contract each successful well "
            "carries the dry attempts expected before it: the price plus a "
            "dry attempt (siting, set-up and drilling) for each of the "
            "(100 - rate) / rate failures.",
        )

    with st.expander("Unit rate catalogue (edit to match local prices)"):
        st.caption(
            "Bundled rates are indicative; confirm against local quotations. "
            "Rates are in USD."
        )
        base_rates = cached_rates()
        overrides = st.session_state.get("rates_overrides", {})
        # the minimum and maximum the distribution draws from, kept in
        # proportion to the rate as it is edited (read-only here)
        working = working_rates()
        rate_rows = [
            {
                "Code": r.code,
                "Stage": r.stage,
                "Item": r.item,
                "Unit": r.unit,
                "Rate (USD)": r.unit_cost_usd,
                "Min (USD)": round(r.triangle()[0], 2),
                "Max (USD)": round(r.triangle()[2], 2),
            }
            for r in working
        ]
        try:
            edited = st.data_editor(
                rate_rows,
                key="rates_editor",
                hide_index=True,
                disabled=["Code", "Stage", "Item", "Unit", "Min (USD)", "Max (USD)"],
                width="stretch",
                # the item no wider than its words, so the maximum is on screen
                column_config={"Item": st.column_config.TextColumn(width=340)},
            )
        except Exception:  # noqa: BLE001 - read-only fallback, said out loud
            # very old or limited runtimes: show read-only rates instead
            st.caption(
                "This Streamlit build cannot render the editable rate "
                "table, so the rates below are read-only."
            )
            st.dataframe(rate_rows, width="stretch")
            edited = rate_rows
        edited_by_code = {row["Code"]: row for row in edited}
        rates = [
            # an edited rate keeps its relative spread, so the distribution is
            # drawn around the rate typed here
            r.with_likely(float(
                edited_by_code.get(r.code, {}).get(
                    "Rate (USD)", overrides.get(r.code, r.unit_cost_usd)
                )
            ))
            for r in base_rates
        ]
        # remember the working rates so the project file carries them
        st.session_state.rates_overrides = {
            r.code: r.unit_cost_usd for r in rates
        }

    if st.button("Estimate cost", key="run_cost", type="primary"):
        inputs, rates, percentages = costing_basis()
        compute_cost_estimate(inputs, rates, **percentages)

    estimate = st.session_state.get("cost_estimate")
    if estimate is not None:
        differs = cost_differs(estimate)
        if differs:
            st.warning(
                "The estimate below is not of the design and the inputs above: it was made "
                f"with other figures for the {and_join(differs)}. Press Estimate cost to make "
                "it again. Until then the bill of quantities workbook and the cost report are "
                "held back, and the estimate cannot be awarded as a contract."
            )
        show_flags(estimate.flags)
        cols = st.columns(4)
        cols[0].metric("Direct works cost", f"${estimate.direct_cost_usd:,.0f}")
        cols[1].metric(
            "Total cost",
            f"${estimate.total_cost_usd:,.0f}",
            help="Direct works plus overheads - what the job costs the contractor.",
        )
        cols[2].metric("Cost per metre", f"${estimate.cost_per_meter_usd:,.0f}/m")
        cols[3].metric(
            "Contract price",
            f"${estimate.price_usd:,.0f}",
            help="Total cost plus margin; the contingency for budgeting sits on top.",
        )
        st.caption(
            f"Planning budget with contingency: "
            f"**${estimate.budget_usd:,.0f}** "
            f"(SLE {estimate.in_local(estimate.budget_usd):,.0f} at "
            f"{estimate.exchange_rate_sle_per_usd:g} SLE/USD)."
        )
        if st.session_state.get("cost_success", 100.0) < 100.0:
            rate = st.session_state["cost_success"]
            st.warning(plain(
                f"No water no pay at {rate:g}% success: each successful "
                f"well must be priced at "
                f"${fmt_usd(estimate.price_per_successful_well_usd(rate))} "
                "to carry the expected failures, each a dry attempt that "
                "pays for siting, set-up and drilling "
                f"(${fmt_usd(estimate.dry_attempt_price_usd)}) but not the "
                "journey, casing, development, test pumping, water sample or "
                "wellhead. A contract that judges success only after the hole "
                "is cased and tested costs each failure more."
            ))

        if "cost_artifacts" not in st.session_state:
            chart_path = workdir() / "cost_breakdown.png"
            plot_cost_breakdown(estimate, chart_path, app_config().style)
            boq_path = workdir() / "Bill_of_Quantities.xlsx"
            write_boq_workbook(estimate, boq_path)
            st.session_state.cost_artifacts = (chart_path, boq_path)
        chart_path, boq_path = st.session_state.cost_artifacts
        st.image(str(chart_path))

        # one under the other: beside the summary there was room for the
        # bill's codes and items, and its quantities, rates and amounts were
        # out of sight
        st.subheader("Bill of quantities")
        basis = project_overburden_basis(design.total_depth_m if design is not None else None)
        # said only while it is what the bill was priced on
        if basis and use_design and not overburden:
            st.caption(basis[1])
        boq_rows = estimate.boq_rows()
        st.dataframe(boq_rows, hide_index=True, width="stretch", height=table_height(boq_rows),
                     column_config={"Item": st.column_config.TextColumn(width=460)})
        st.subheader("Summary")
        st.table(
            [
                {"Item": label, "USD": usd, "SLE": sle}
                for label, usd, sle in estimate.summary_rows()
            ]
        )
        if estimate.assumptions:
            with st.expander("Assumptions applied"):
                for assumption in estimate.assumptions:
                    st.markdown(f"- {assumption}")

        # sampled with the estimate, so there is one whenever there is an
        # estimate made on this page or in the guided start
        kept_spread = cost_spread_for(estimate)
        measurements = None
        if kept_spread is not None:
            spread, spread_chart = kept_spread
            _show_spread(cost_range_text(spread), cost_range_rows(spread), spread_chart,
                         phrase("cost_range.figure_caption"))
            # what one more measurement is worth, beside the odds and the
            # costs it is worked out from (PLAN.md step 3.5)
            measurements = survey_measurements(spread)
            show_measurements(measurements)

        if differs:
            st.info("The bill of quantities workbook and the cost report are offered here "
                    "once the cost is estimated again.")
        else:
            _offer_files(estimate, boq_path, kept_spread, measurements)

    st.divider()
    with st.expander("📦 Programme: a package of boreholes"):
        st.caption(
            "Costs a multi-borehole contract with one mobilisation, moves "
            "between nearby sites, and dry attempts carried by the "
            "successful wells, following the procurement guide's contract "
            "packaging rules. Uses the single borehole inputs and rates "
            "above."
        )
        # The survey's odds are offered beside the typed rate, never put in
        # its place without a click: a programme estimate that moved because
        # a sounding was inverted on another page would change silently.
        offered = _first_point_odds()
        if offered is not None:
            rate = programme_rate(offered)
            st.info(programme_offer(offered))
            st.button(phrase("odds.programme_use", p=rate), key="use_survey_odds",
                      on_click=_use_rate, args=(rate,))
        p1, p2, p3 = st.columns(3)
        p1.number_input("Successful boreholes required", 1, 500, _PROGRAMME["cost_prog_n"],
                        key="cost_prog_n")
        p2.number_input("Average distance between sites (km)", 0.0, 200.0,
                        _PROGRAMME["cost_prog_km"], 1.0, key="cost_prog_km")
        p3.number_input("Siting success rate (%)", 1.0, 100.0,
                        _PROGRAMME["cost_prog_success"], 5.0, key="cost_prog_success")
        if st.button("Estimate programme", key="run_programme"):
            per_well, n_wells, kwargs = _programme_basis()
            programme = estimate_programme_cost(per_well, n_wells, **kwargs)
            gantt_path = workdir() / "programme_gantt.png"
            plot_programme_gantt(programme, gantt_path, app_config().style)
            # the planning figure for the package, drawn at the same depth
            # as the single borehole's and at the rate typed for it
            depth_now = cost_spread_inputs()["depth"]
            programme_spread, spread_path = _sample_programme_spread(
                per_well, n_wells, kwargs, depth_now)
            st.session_state.programme_estimate = (
                programme, gantt_path, programme_spread, spread_path,
                (per_well, n_wells, kwargs, depth_now))
        if _programme_out_of_date():
            st.warning("The programme below was estimated from other inputs than the page has "
                       "now. Press Estimate programme to make it again. Until then the cost "
                       "report leaves it out.")
        if "programme_estimate" in st.session_state:
            programme, gantt_path = st.session_state.programme_estimate[:2]
            programme_spread, spread_path = _programme_spread()
            g1, g2, g3 = st.columns(3)
            g1.metric("Attempts planned", programme.n_attempted)
            g2.metric("Contract price",
                      f"${programme.price_with_vat_usd:,.0f}")
            g3.metric("Per successful borehole",
                      f"${programme.price_per_successful_well_usd:,.0f}")
            st.table(
                [
                    {"Item": label, "USD": usd, "SLE": sle}
                    for label, usd, sle in programme.summary_rows()
                ]
            )
            st.image(str(gantt_path))
            with st.expander("Programme assumptions"):
                for assumption in programme.assumptions:
                    st.markdown(f"- {assumption}")
            _show_spread([phrase("cost_range.which_is_which")]
                         + programme_range_text(programme_spread),
                         programme_range_rows(programme_spread), spread_path,
                         phrase("cost_range.programme_figure_caption"))

    _next_step("Start supervision →", "Supervision",
               "Next, the supervision checklists, worked as the rig arrives.")
