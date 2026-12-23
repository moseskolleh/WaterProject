"""Asset registry: the borehole's identifier and what has happened to it since."""

from __future__ import annotations

import json
import re
from datetime import date

import streamlit as st

from groundwater.fault_reports import (
    confirm_report,
    import_summary,
    merge_reports,
    read_reports_file,
    read_sms_lines,
    report_header,
    report_rows,
    reports_file,
    sms_format,
)
from groundwater.geo import degrees_in_utm_boxes
from groundwater.project_io import deserialize_project
from groundwater.registry import (
    asset_from_dict,
    asset_from_project,
    asset_state,
    asset_with_rising_main,
    AssetEvent,
    check_report_url,
    EVENT_KINDS,
    is_legacy_asset_id,
    merge_events,
    parse_asset_id,
    registry_rows,
    registry_stats,
    Schedule,
    trim_field,
    validate_asset_id,
)
from groundwater.reporting.registry import (
    AssetReportInputs,
    build_asset_placard,
    build_asset_record,
)
from groundwater.reporting.rounds import build_round_sheet
from groundwater.rounds import (
    parse_area_mechanics,
    round_header,
    round_rows,
    round_text,
    rounds_text,
    service_rounds,
)
from groundwater.sanitary import (
    form_questions,
    form_rows,
    inspection_event,
    sanitary_risk,
)
from groundwater.survival import (
    at_risk_header,
    at_risk_rows,
    survival_analysis,
    survival_header,
    survival_rows,
    survival_text,
)
from groundwater.text import phrase, phrase_table

from shared import (
    app_config,
    figure,
    issue_for,
    kept_upload,
    offer_document,
    _project_state,
    project_file_evidence,
    report_gate,
    workdir,
)

def render() -> None:
    st.header("Borehole asset registry")
    st.caption(
        "A drilling project ends; the borehole does not. This page holds the "
        "other half: a stable identifier that outlives the project file, the "
        "maintenance history recorded against it, and what that history says "
        "is true today. Nothing here is assumed - a borehole nobody has "
        "reported on is not working, it is unknown."
    )

    _asset = st.session_state.get("asset_record")
    _draft = asset_from_project(_project_state())
    if not _asset and _draft is not None:
        _asset = _draft.as_dict()
    _live = asset_from_dict(_asset) if _asset else None
    if _live is not None:
        # the rising main of the design as it now stands, whose interval the
        # routine inspection is due by (PLAN.md step 7.3)
        _live = asset_with_rising_main(_live, getattr(
            st.session_state.get("borehole_design"), "rising_main", None))

    st.subheader("This borehole")
    if _live is None:
        _site = _project_state()["site"]
        _degrees = degrees_in_utm_boxes(_site.easting, _site.northing)
        if _degrees:
            # the boxes hold degrees: say so, rather than that there is no
            # position, and say it in the words the gate uses
            st.warning(_degrees + " The sidebar's \"Convert these degrees to UTM\" "
                       "button does it.")
        else:
            st.info(
                "This project has no recorded position yet, so it cannot be "
                "given an identifier - there would be nothing to find the "
                "borehole by. Enter the GPS position in the site details in "
                "the sidebar."
            )
    else:
        _state = asset_state(_live, schedule=Schedule.from_config(app_config()))
        _c1, _c2, _c3 = st.columns([2, 1, 1])
        _c1.metric("Identifier", _live.asset_id)
        _c2.metric("Status", _state.label)
        if _state.days_out_of_service is not None:
            _c3.metric("Out of service", f"{_state.days_out_of_service} days")
        st.caption(
            "The identifier is derived from the position, so two teams at the "
            "same wellhead with no connection between them arrive at the same "
            "one. The last character is an ISO 7064 MOD 37,36 check "
            "character: it catches every single mistyped character and almost "
            "every transposition of two adjacent ones."
        )
        if is_legacy_asset_id(_live.asset_id):
            st.warning(validate_asset_id(_live.asset_id)[1])
        st.write(_state.detail)
        _outstanding = [i for i in _state.due if i.state in ("overdue", "unknown")]
        if _outstanding:
            for _item in _outstanding:
                st.warning(_item.detail)
        else:
            for _item in _state.due:
                st.caption(_item.detail)
        # the routine inspection's interval is the one that differs from
        # borehole to borehole: it follows the design's rising main
        for _item in _state.due:
            if _item.key == "routine_inspection":
                st.caption(phrase("rounds.interval_line", title=_item.title,
                                  basis=_item.basis))
        _mechanic_field(_live)
        _pump_field(_live)

        with st.form("asset_event_form", clear_on_submit=True):
            st.markdown("**Record what happened**")
            _f1, _f2, _f3 = st.columns([1, 1, 2])
            _when = _f1.date_input("Date", key="asset_event_when")
            _kind = _f2.selectbox(
                "What happened", list(EVENT_KINDS),
                format_func=lambda k: EVENT_KINDS[k][0], key="asset_event_kind")
            _by = _f3.text_input("Recorded by", key="asset_event_by",
                                 placeholder="Name")
            _note = st.text_input("Note", key="asset_event_note",
                                  placeholder="What was found or done")
            if st.form_submit_button("Add to the history"):
                _events = merge_events(
                    _live.asset_id, _live.events,
                    [AssetEvent(when=_when.isoformat(), kind=_kind,
                                note=_note, by=_by)])
                _live.events = _events
                st.session_state["asset_record"] = _live.as_dict()
                st.success("Recorded. The history is append-only: a mistake is "
                           "corrected by recording the correction.")
        st.caption(
            "The history travels inside the saved project file, so a record "
            "kept only in this browser is one bad laptop away from gone."
        )

        _sanitary_inspection(_live)

        if _live.events:
            st.subheader("History")
            st.dataframe(
                [{"Date": e.when or "(no date)", "Event": e.label,
                  "Note": e.note, "Recorded by": e.by} for e in _live.events],
                hide_index=True, width="stretch",
            )
        # the documents issued about the borehole, which its record keeps
        # (PLAN.md step 8.1)
        if _live.documents:
            st.subheader("Documents issued")
            st.caption(phrase("verification.registry_documents"))
            _words = phrase_table("verification.readiness_words")
            st.dataframe([{"Code": r["code"], "Document": r["title"], "Issued on": r["issued_on"],
                           "Readiness": _words[r["readiness"]]} for r in _live.documents],
                         hide_index=True, width="stretch")

        # the report address a plate's symbol links to (PLAN.md step 7.1),
        # saved with the project by its org_ prefix
        _address = st.text_input(
            "Report address", key="org_report_url", placeholder="https://",
            help=phrase("fault_reports.address_help"))
        _refused = check_report_url(_address)
        if _refused:
            st.error(_refused)
        _r1, _r2 = st.columns(2)
        if _r1.button("Build identification plate (.docx)", key="asset_placard",
                      disabled=bool(_refused)):
            _inputs = AssetReportInputs(asset=_live, figures_dir=workdir(),
                                        readiness=report_gate("placard"))
            offer_document(
                build_asset_placard(_inputs,
                                    workdir() / f"placard_{_live.asset_id}.docx",
                                    app_config(), issue=issue_for("placard")),
                "Borehole identification plate")
        if _r2.button("Build asset record (.docx)", key="asset_record_report"):
            _inputs = AssetReportInputs(asset=_live, figures_dir=workdir(),
                                        readiness=report_gate("asset"),
                                        schedule=Schedule.from_config(app_config()),
                                        quality=st.session_state.get("wq_assessment"))
            offer_document(
                build_asset_record(_inputs,
                                   workdir() / f"asset_{_live.asset_id}.docx",
                                   app_config(), issue=issue_for("asset")),
                "Borehole asset record")

    st.divider()
    _look_up_an_identifier()

    st.divider()
    _reports = _reports_import(_live)

    st.divider()
    st.subheader("Many boreholes")
    st.caption(
        "Drop in saved project files to see the whole register: what is "
        "working, what is not, and what is overdue a visit."
    )
    _files = kept_upload(
        "Saved project files (.yaml)", "registry_upload", type=["yaml", "yml"],
        accept_multiple_files=True)
    _assets, _dropped = [], 0
    # the files, by their hashes, a round sheet drawn from the register is
    # issued from (PLAN.md step 8.1)
    _evidence = []
    for _uploaded in _files or []:
        try:
            _updates = deserialize_project(_uploaded.getvalue())
        except Exception:  # noqa: BLE001 - a bad file is dropped and counted
            _dropped += 1
            continue
        _record = asset_from_dict(_updates.get("asset") or {})
        if _record is None:
            _dropped += 1
            continue
        _assets.append(_record)
        _evidence.append(project_file_evidence(_uploaded.name, _uploaded.getvalue()))
    # the reports imported above, shown in the histories of the boreholes
    # they name; the project files themselves are not changed
    _shown = merge_reports(_assets, _reports)
    _assets = _shown["assets"]
    if _dropped:
        st.warning(
            f"{_dropped} file(s) carried no readable asset record and were "
            "skipped. A project file only carries one once the borehole has "
            "been given an identifier on this page."
        )
    if not _assets:
        st.info("Upload saved project files that carry an asset record.")
    else:
        _stats = registry_stats(_assets, schedule=Schedule.from_config(app_config()))
        _s1, _s2, _s3, _s4 = st.columns(4)
        _s1.metric("Boreholes", _stats["n_assets"])
        _s2.metric("Working", _stats["n_functional"])
        _s3.metric("Not working", _stats["n_non_functional"])
        _s4.metric("Condition unknown", _stats["n_unknown"])
        if _stats["functionality_rate"] is not None:
            st.metric("Functionality rate", f"{_stats['functionality_rate']:.0f}%",
                      help="Over the boreholes whose condition is actually "
                           "known. A rate computed over silence is the number "
                           "that makes these registers untrustworthy.")
        if _stats["n_unknown"]:
            st.warning(
                f"{_stats['n_unknown']} borehole(s) have nothing recorded "
                "against them at all. That is not the same as nothing having "
                "happened to them."
            )
        _chase = (_stats["n_overdue_inspection"] + _stats["n_overdue_routine"]
                  + _stats["n_overdue_sample"])
        if _chase:
            st.info(
                f"{_stats['n_overdue_inspection']} overdue a sanitary "
                f"inspection, {_stats['n_overdue_routine']} overdue a routine "
                f"inspection, {_stats['n_overdue_sample']} overdue a water "
                "quality sample."
            )
        st.dataframe(registry_rows(_assets, schedule=Schedule.from_config(app_config())),
                     hide_index=True, width="stretch")
        if _shown["added"]:
            st.caption(
                f"{_shown['added']} imported report(s) are shown in these histories. "
                "The project files are not changed: a report reaches a borehole's "
                "own record when its project is open here and it is added above.")
    _elsewhere = [r for r in _shown["unmatched"]
                  if _live is None or r["asset_id"] != _live.asset_id]
    if _elsewhere:
        st.info(
            f"{len(_elsewhere)} imported report(s) name boreholes that are neither "
            "this project's nor in the register. Take them to whoever holds those "
            "boreholes' projects as a file of reports, which either app imports.")
        st.download_button(
            "Reports for other boreholes (.json)",
            json.dumps(reports_file(_elsewhere), indent=1).encode("utf-8"),
            file_name="borehole-reports.json", key="reports_elsewhere")

    st.divider()
    _service_rounds(_live, _assets, _evidence)

    st.divider()
    _survival(_live, _assets)


def _mechanic_field(asset) -> None:
    """The area mechanic named on this borehole's record, whose service round
    it is on (PLAN.md step 7.3). Named here, it travels in the project file;
    a borehole with none named goes to the mechanic named for its chiefdom."""
    # no key: the field starts from the record shown, so another project's
    # borehole does not inherit the name typed for this one
    with st.form("asset_mechanic_form"):
        _name = st.text_input(
            "Area mechanic", value=asset.area_mechanic, placeholder="Area mechanic",
            help="Named on this borehole's record. With none named, the "
                 "service rounds look the chiefdom up.")
        if st.form_submit_button("Name the area mechanic"):
            asset.area_mechanic = trim_field(_name)
            st.session_state["asset_record"] = asset.as_dict()
            st.success("Area mechanic named." if asset.area_mechanic
                       else "Area mechanic cleared.")


def _pump_field(asset) -> None:
    """The pump type and the contractor named on this borehole's record, by
    which the time to the first failure is grouped (PLAN.md step 7.4).
    Named here, they travel in the project file."""
    # no keys: the fields start from the record shown, so another project's
    # borehole does not inherit what was typed for this one
    with st.form("asset_pump_form"):
        _c1, _c2 = st.columns(2)
        _pump = _c1.text_input(
            "Pump type", value=asset.pump_type or "", placeholder="India Mark II",
            help="The pump installed, as the handover names it. The curves of "
                 "how long boreholes keep working are grouped by it.")
        _contractor = _c2.text_input(
            "Installed by", value=asset.installed_by or "", placeholder="Contractor",
            help="The contractor who drilled and installed it: the site "
                 "details' contractor when the record was drafted, and what is "
                 "saved here after that.")
        if st.form_submit_button("Save the pump and contractor"):
            asset.pump_type = trim_field(_pump)
            asset.installed_by = trim_field(_contractor)
            st.session_state["asset_record"] = asset.as_dict()
            st.success("Saved on the borehole's record.")


def _plain(text: str) -> str:
    """``text`` with the characters markdown would read escaped."""
    return re.sub(r"([\\`*_\[\]<>#|~$])", r"\\\1", text)


def _survival(asset, register) -> None:
    """How long the boreholes keep working (PLAN.md step 7.4): the time from
    commissioning to the first failure across this borehole and the
    register, over them all and by pump type, contractor and water
    chemistry, each as a curve with its band and a table. The day is the
    page's input, today unless another is chosen; the engine never reads
    the clock."""
    from groundwater.survival_plots import plot_survival

    st.subheader(phrase("survival.heading"))
    st.caption(phrase("survival.intro") + " The browser app has the same curves "
               "on its Asset registry page.")
    _when = st.date_input("Analysed as of", value=date.today(), key="survival_date")
    config = app_config()
    # this borehole first, so its record, kept in step with the design, is
    # the one read where the register holds the same borehole
    _assets = ([asset] if asset is not None else []) + list(register)
    result = survival_analysis(_assets, _when, config)
    words = survival_text(result)
    for _line in words["summary"]:
        st.write(_line)
    if not result["n_boreholes"]:
        return
    header = survival_header()
    sections = [(None, words["overall"], [result["overall"]], None)] + [
        (g["by"], told, g["groups"], told["comparison"])
        for g, told in zip(result["groupings"], words["groupings"], strict=True)]
    for by, told, groups, comparison in sections:
        st.markdown(f"**{told['heading']}**")
        if by is not None:
            st.caption(told["intro"])
        if any(g["judged"] for g in groups):
            st.image(str(figure(plot_survival, groups, by=by, style=config.style,
                                file_name=f"survival_{by or 'all'}.png")))
        # a group's label is typed by a person: its markdown is escaped
        for _line in told["lines"]:
            st.markdown(_plain(_line))
        st.dataframe([dict(zip(header, row, strict=True)) for row in survival_rows(groups)],
                     hide_index=True, width="stretch")
        risk = at_risk_rows(groups)
        if risk:
            st.dataframe([dict(zip(at_risk_header(result), row, strict=True)) for row in risk],
                         hide_index=True, width="stretch")
        for _line in comparison or []:
            st.caption(_plain(_line))
    st.caption(phrase("survival.figure_caption"))
    st.caption(phrase("survival.at_risk_caption"))
    for _line in words["method"]:
        st.caption(_line)
    with st.expander("References"):
        for _ref in words["references"]:
            st.markdown(f"- {_ref}")


def _service_rounds(asset, register, evidence=()) -> None:
    """What is due on a day at this borehole and at every borehole in the
    register, by area mechanic and in order, with the round sheets to print
    (PLAN.md step 7.3). The day is the page's input, today unless another is
    chosen; the engine never reads the clock. ``evidence`` is the register's
    project files, which the sheets are issued from."""
    st.subheader("Service rounds")
    st.caption(
        "What is due on the day below, at this borehole and at every borehole "
        "in the register above: the sanitary inspection, the routine "
        "inspection of the pump and rising main, and the water quality "
        "sample. Each borehole goes to the area mechanic named on its record, "
        "else to the one named for its chiefdom here. The browser app has the "
        "same rounds on its Asset registry page."
    )
    _when = st.date_input("Round drawn up on", value=date.today(), key="rounds_date")
    # org_ so it is saved with the project, as the browser keeps it in its store
    _text = st.text_area(
        "Area mechanics by chiefdom", key="org_area_mechanics", height=90,
        placeholder="One chiefdom a line: the chiefdom, a colon and the mechanic's name")
    _parsed = parse_area_mechanics(_text)
    for _line in _parsed["skipped"]:
        st.warning(_line)
    # this borehole first, so its record, kept in step with the design, is
    # the one read where the register holds the same borehole
    _assets = ([asset] if asset is not None else []) + list(register)
    # the round sheet says what a scan of each plate begins with, which
    # follows the report address: one the registry refuses is said here and
    # no sheet is printed until it is put right (PLAN.md step 7.1)
    _address = app_config().service.report_url
    _refused = check_report_url(_address)
    if _refused:
        st.error(_refused)
    _result = service_rounds(_assets, _when, Schedule.from_config(app_config()),
                             _parsed["entries"], "" if _refused else _address)
    _words = rounds_text(_result)
    for _line in _words["summary"]:
        st.write(_line)
    for _one in _result["rounds"]:
        _lines = round_text(_one)
        # a mechanic's name is typed by a person: its markdown is escaped
        st.markdown("**" + _plain(_lines[0]) + "**")
        for _line in _lines[1:]:
            st.caption(_line)
        # a table and not a data frame, which cuts what is due to one line
        st.table([{name: _plain(str(cell)) for name, cell in zip(round_header(), row, strict=True)}
                  for row in round_rows(_one)])
    if _result["rounds"]:
        st.caption(_words["method"])
        st.caption(_words["intervals"])
    if st.button("Build round sheets (.docx)", key="rounds_sheet",
                 disabled=not _result["n_boreholes"] or bool(_refused)):
        offer_document(
            build_round_sheet(_result, workdir() / f"rounds_{_result['as_of']}.docx",
                              app_config(), issue=issue_for("rounds", files=evidence)),
            "Round sheets")


def _sanitary_inspection(asset) -> None:
    """The WHO form for a borehole with a handpump, and the risk statement.

    The inspection is recorded against the borehole like any other visit,
    so it travels in the project file and merges by content (PLAN.md step
    7.5). The statement is drawn after the form, so an inspection just
    recorded is the one it reads.
    """
    st.subheader(phrase("sanitary.heading"))
    st.caption(
        "Answer each question as found at the wellhead: yes where the risk "
        "is present. A question left unanswered is not counted as a no, so "
        "an incomplete form gives a range of scores. The statement reads the "
        "latest inspection with the E. coli count of the water quality "
        "sample on the Water quality page. The browser app has the same "
        "form on its Asset registry page."
    )
    words = phrase_table("sanitary.answer")
    with st.form("sanitary_form", clear_on_submit=True):
        st.markdown("**Record a sanitary inspection**")
        _c1, _c2 = st.columns([1, 2])
        _when = _c1.date_input("Date of the inspection", key="sanitary_when")
        _by = _c2.text_input("Inspected by", key="sanitary_by", placeholder="Name")
        _answers = [
            st.radio(f"{number}. {question}", ["-", "Y", "N"],
                     format_func=lambda k: words[k], horizontal=True,
                     key=f"sanitary_q{number}")
            for number, question in enumerate(form_questions(), start=1)
        ]
        _note = st.text_input("Note", key="sanitary_note",
                              placeholder="Anything else seen")
        if st.form_submit_button("Record the inspection"):
            asset.events = merge_events(
                asset.asset_id, asset.events,
                [inspection_event(_when.isoformat(), "".join(_answers),
                                  by=_by.strip(), note=_note)])
            st.session_state["asset_record"] = asset.as_dict()
            st.success("Recorded in the history. A form filled in again on "
                       "another phone merges with this one if it says the same.")

    risk = sanitary_risk(asset, date.today(), st.session_state.get("wq_assessment"))
    if risk["action"] is not None:
        st.metric("Action priority",
                  phrase_table("sanitary.priority_short")[risk["action"]])
    show = {"urgent": st.error, "higher": st.warning}.get(risk["action"] or "", st.info)
    show(risk["statement"])
    inspection = risk["inspection"]
    if inspection is not None:
        st.caption(phrase("sanitary.form_caption", when=inspection["label"]))
        st.dataframe(
            [{phrase("sanitary.col_number"): row[0],
              phrase("sanitary.col_question"): row[1],
              phrase("sanitary.col_answer"): row[2]}
             for row in form_rows(inspection["answers"], inspection["form"])],
            hide_index=True, width="stretch")
    st.caption(phrase("sanitary.basis"))


def _reports_import(asset) -> list[dict]:
    """Reports by SMS and from a phone's file of reports (PLAN.md step 7.1):
    each read, the lot shown with the reason for each refused, the held ones
    released only by a person ticking them, and those for this borehole
    added to its history at the press of a button. Returns every report
    read, a held one ticked as confirmed, for the register below, which
    shows the accepted ones in the histories of the boreholes they name."""
    st.subheader(phrase("fault_reports.heading"))
    st.caption(phrase("fault_reports.browser_only"))
    st.caption(sms_format() + " Its reader is groundwater.fault_reports.receive_messages.")
    _files = kept_upload(
        "SMS messages (.txt) or a file of reports (.json)", "reports_upload",
        type=["txt", "csv", "json"], accept_multiple_files=True)
    _received_on = st.text_input(
        "Day received", key="reports_received_on", placeholder="YYYY-MM-DD",
        help=phrase("fault_reports.received_on_help"))
    records: list[dict] = []
    for _uploaded in _files or []:
        _text = _uploaded.getvalue().decode("utf-8", errors="replace")
        if _uploaded.name.lower().endswith(".json"):
            try:
                records += read_reports_file(json.loads(_text))
            except ValueError:
                st.error(f"{_plain(_uploaded.name)}: " + phrase("fault_reports.file_refused"))
        else:
            records += read_sms_lines(_text, _received_on)
    if not records:
        return []
    st.write(import_summary(records))
    st.dataframe([dict(zip(report_header(), row, strict=True)) for row in report_rows(records)],
                 hide_index=True, width="stretch")
    held = [(i, r) for i, r in enumerate(records) if r["status"] == "held"]
    if held:
        st.markdown("**" + phrase_table("fault_reports.outcome")["held"] + "**")
    for _i, _r in held:
        st.warning(_r["reason"])
        if st.checkbox(phrase("fault_reports.confirm") + f": line {_r['line']}, {_r['asset_id']}",
                       key=f"report_confirm_{_i}_{_r['line']}_{_r['asset_id']}"):
            records[_i] = confirm_report(_r)
    # what the last press added, said after the rerun that redraws the
    # history above with them in it
    _added = st.session_state.pop("reports_added", None)
    if asset is not None:
        _merged = merge_reports([asset], records)
        if _merged["added"]:
            if st.button(f"Add {_merged['added']} report(s) to this borehole's history",
                         key="reports_add"):
                st.session_state["asset_record"] = _merged["assets"][0].as_dict()
                st.session_state["reports_added"] = _merged["added"]
                st.rerun()
        elif _merged["already"]:
            st.caption("This borehole's history holds the reports that name it.")
    if _added:
        st.success(f"{_added} report(s) added to this borehole's history. The same "
                   "report imported again adds nothing.")
    return records


@st.fragment
def _look_up_an_identifier() -> None:
    """Check an identifier read off a plate; typing one reruns this alone."""
    st.subheader("Look up an identifier")
    _typed = st.text_input(
        "Identifier from a headworks plate", key="asset_lookup",
        placeholder="SL-WAR-8FEEVKQ-E")
    if _typed:
        _ok, _reason = validate_asset_id(_typed)
        if _ok:
            st.success(f"That is a valid identifier: {parse_asset_id(_typed)}")
            if _reason:
                # read with the legacy check character, and said
                st.warning(_reason)
        else:
            st.error(_reason)
