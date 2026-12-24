"""Depth Spine: the whole borehole on one depth axis."""

from __future__ import annotations

import streamlit as st

from groundwater.depth_spine.kept import (
    STAGES,
    TAKEN,
    hole_key,
    signed_decisions,
    take_act,
)
from groundwater.signoff import out_of_date
from shared import (
    as_typed,
    build_spine_view,
    component_available,
    CONFIG,
    current_cost_estimate,
    depth_spine,
    _goto,
    _next_step,
    refresh_derived,
    render_static,
    SPINE_ERROR,
    _spine_screen_editor,
    spine_costing,
    SpineInputs,
    static_build_available,
)

def render() -> None:
    st.header("Depth Spine")
    st.caption(
        "The whole borehole on one depth axis: the cuttings log, the casing "
        "string and the water levels registered against the same ruler, with "
        "the screened intervals editable. Everything shown is computed here, "
        "by the same functions that write the reports."
    )

    spine_log = st.session_state.get("drilling_log")

    if build_spine_view is None:
        st.info(
            "The Depth Spine workspace is not available in this deployment. "
            "Every figure it would show is on the Borehole design, Pumping "
            "test, Water quality and Costing pages."
        )
        if SPINE_ERROR:
            st.caption(f"Workspace unavailable: {SPINE_ERROR}")
    elif spine_log is None:
        st.info(
            "Load a drilling log on the Borehole design page first — the spine "
            "is drawn from the logged hole."
        )
        st.button(
            "Go to Borehole design", key="spine_goto_design",
            on_click=_goto, args=("Borehole design",),
        )
    elif st.session_state.get("borehole_design") is None:
        st.info(
            "The drilling log in this project makes no design, so there is no "
            "section to draw. The Borehole design page says why."
        )
        st.button(
            "Go to Borehole design", key="spine_goto_design",
            on_click=_goto, args=("Borehole design",),
        )
    else:
        # One instance of the workspace per hole, so what was done on one hole
        # is never read as another's. Its value is what the analyst last did,
        # and it is here from the start of the run they did it in: it is taken
        # before anything is drawn from it.
        hole = hole_key(spine_log)
        workspace = f"spine_workspace {hole}"
        if take_act(st.session_state, hole, st.session_state.get(workspace)):
            refresh_derived("Depth Spine")
        # the project's design, the one every page and report draws
        design = st.session_state.borehole_design
        placed = design.placed_by == "analyst"

        analysis = st.session_state.get("pump_analysis")
        assessment = st.session_state.get("wq_assessment")
        # priced as the Costing page prices it: the price is signed here
        money, distance = spine_costing()
        spine_view = build_spine_view(
            SpineInputs(
                name=spine_log.site.community or "Borehole",
                log=spine_log,
                analysis=analysis,
                assessment=assessment,
                design=design,
                config=CONFIG,
                mobilisation_distance_km=distance,
                costing=money,
            ),
        )

        missing = []
        if analysis is None:
            missing.append("a pumping test")
        if assessment is None:
            missing.append("a water quality analysis")
        if missing:
            st.caption(
                "Showing the section and the bill of quantities. Load "
                + " and ".join(missing)
                + " to fill in the remaining stages."
            )

        if component_available():
            depth_spine(
                spine_view,
                ledger=signed_decisions(st.session_state, hole),
                applied=st.session_state.get(TAKEN),
                signatory=st.session_state.get("meta_supervisor") or spine_log.site.supervisor,
                key=workspace,
            )
        elif static_build_available():
            # No server to serve a component from - the browser demo. The same
            # workspace goes into an iframe with the payload baked in, and the
            # screens are edited below instead of by dragging. Every figure is
            # still computed by the toolkit; only the gesture changes.
            # The page makes its frame as tall as the stage it shows, and
            # "content" lets what stands below move with it: given a height
            # in pixels, the taller page covered the boxes under it.
            st.iframe(render_static(spine_view), height="content")
            _spine_screen_editor(spine_view, hole, placed)
        else:
            st.warning(
                "The workspace needs either the component build or the static "
                "build. Both ship inside the package, so reinstall with "
                "`pip install --force-reinstall groundwater-toolkit`; in a "
                "source checkout run `npm install && npm run build:all` in "
                "ui/depth-spine/."
            )

        # An analyst-placed design is the project's design: the drawing, the
        # bill of quantities and the completion report all follow from the same
        # object, so a screen moved here is a screen moved everywhere.
        if placed:
            st.success(
                "Screens placed on the section. The Borehole design page, the "
                "Costing & BoQ page and the completion report use this design."
                + (" The cost was estimated before: estimate it again on the Costing & BoQ page."
                   if st.session_state.get("cost_estimate") and not current_cost_estimate() else "")
            )

        _show_decisions(signed_decisions(st.session_state, hole), spine_view["signOff"])

    _next_step("Price this design →", "Costing & BoQ",
               "Next: price the design on the section.",
               key="next_spine_costing")


def _show_decisions(decisions: dict[str, dict], now: dict[str, dict]) -> None:
    """The stages signed for this hole, together and in words. ``now`` is what
    the section has to sign at each stage: a decision on other figures says
    so here as it does in the reports."""
    if not decisions:
        return
    st.subheader("Decisions signed for this borehole")
    st.caption("Saved with the project, and printed in the reports that carry the figure.")
    for stage, record in decisions.items():
        overridden = record["status"] == "overridden"
        changed = out_of_date(stage, record, now[stage])
        with st.container(border=True):
            head, meta = st.columns([3, 2])
            head.markdown(
                f"**{STAGES[stage]}**: {as_typed(record['value'])}  ·  "
                + (":orange[signed in place of the recommendation]" if overridden
                   else ":orange[accepted, now out of date]" if changed else ":green[accepted]")
            )
            meta.caption(f"{as_typed(record['signatory'])} · {record['at']} UTC")
            if overridden:
                st.caption(
                    f"The toolkit recommended {as_typed(record['recommended'])}. "
                    f"Reason given: {as_typed(record['reason'])}"
                )
            if not record["clean"]:
                st.caption(":orange[Signed with a check still flagged.]")
            if changed:
                st.caption(f":orange[{as_typed(changed)}]")
