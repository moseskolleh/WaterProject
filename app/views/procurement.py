"""Procurement: the contract, what was measured and the payment certificate."""

from __future__ import annotations

import math
import zlib

import streamlit as st

from groundwater.procurement import (
    certify,
    Contract,
    contract_from_estimate,
    contract_summary,
    ContractLine,
    Measurement,
    Variation,
)
from groundwater.registry import iso_date
from groundwater.reporting.procurement import (
    build_payment_certificate,
    PaymentCertificateInputs,
)
from groundwater.text import phrase

from shared import (
    app_config,
    as_typed,
    cost_differs,
    issue_for,
    offer_document,
    plain,
    price_signed_for,
    procurement_variations,
    report_gate,
    spine_decisions,
    table_height,
    workdir,
    _goto,
    _working,
)

#: The columns of the variation orders, as they stand in the table, and an
#: empty row of it.
_NO_VARIATION = {"Ref": "", "Date": "", "Code": "", "Quantity change": 0.0,
                 "New rate (USD)": None, "Reason": "", "Authorised by": ""}


def _records(table) -> list[dict]:
    return table.to_dict("records") if hasattr(table, "to_dict") else list(table)


def _measured_table(lines, rows) -> list[dict]:
    """The contract's lines, with what was measured on each in ``rows``, the
    table as it was last. The rows used to be the first contract's for good:
    awarded again after the design had changed, a contract was measured
    against the quantities before, and a line new in it could not be measured
    at all. Work measured on a line the contract does not have stays, for the
    certificate to say so."""
    last = {str(row.get("Code") or ""): row for row in rows or []}
    out = [{"Code": line.code, "Item": line.item, "Unit": line.unit, "Contract": float(line.quantity),
            "Measured to date": _quantity(last.pop(line.code, {}))} for line in lines]
    return out + [{"Code": code, "Item": row.get("Item") or "", "Unit": row.get("Unit") or "",
                   "Contract": 0.0, "Measured to date": _quantity(row)}
                  for code, row in last.items() if code and _quantity(row)]


def _quantity(row) -> float:
    """What was measured on a row of the table; an emptied cell is none."""
    value = row.get("Measured to date")
    return float(value) if isinstance(value, (int, float)) and math.isfinite(value) else 0.0


def _variation_table() -> list[dict]:
    """The variation orders, typed in their table. Its editor keeps what is
    typed as changes to the rows it was given, and starts anew when it is
    given others: handed its own rows back, it lost every second cell typed.
    It keeps the rows it started from, until the page has been left or the
    orders are another project's."""
    session = st.session_state
    key = "proc_variation_editor"
    start, last = session.get("proc_variation_rows") or (None, None)
    held = session.get("proc_variations")
    if start is None or key not in session or held is not last:
        start = [{column: row.get(column, empty) for column, empty in _NO_VARIATION.items()}
                 for row in held or [_NO_VARIATION]]
    rows = _records(st.data_editor(start, key=key, hide_index=True, width="stretch", num_rows="dynamic"))
    session["proc_variation_rows"] = (start, rows)
    return rows


def render() -> None:
    st.header("Procurement: planned against actual")
    st.caption(
        "A bill of quantities is an estimate until somebody signs it, and a "
        "contract afterwards. This page tracks what was measured against what "
        "was authorised, records the variation orders that move the line, and "
        "produces the interim payment certificate. Work that was done but "
        "nobody authorised is shown and withheld - not because it was "
        "unnecessary, but because paying for it is a decision somebody signs."
    )

    _estimate = st.session_state.get("cost_estimate")
    _contract_lines = st.session_state.get("proc_contract_lines")
    if _contract_lines is None and _estimate is not None:
        st.info(
            "The cost estimate from the Costing page is not a contract until "
            "it is awarded. Freeze it here and the certificate is measured "
            "against the frozen copy, so a later change to the design cannot "
            "move what was signed."
        )
    a1, a2, a3 = st.columns([2, 1, 1])
    _ref = a1.text_input("Contract reference", key="proc_ref",
                         placeholder="WSD/2024/017")
    _retention = a2.number_input("Retention (%)", min_value=0.0, max_value=25.0,
                                 value=10.0, step=0.5, key="proc_retention")
    _advance = a3.number_input("Advance (%)", min_value=0.0, max_value=50.0,
                               value=0.0, step=5.0, key="proc_advance")
    # the contract's completion date as any extension of time leaves it,
    # which the Portfolio page's contractor scorecards set the drilling
    # log's completion date against (PLAN.md step 6.3)
    _due = st.text_input(phrase("scorecards.page_due"), key="proc_due", placeholder="2024-06-30",
                         help=phrase("scorecards.page_due_help"))
    if _due.strip() and iso_date(_due) is None:
        st.warning(phrase("scorecards.page_due_unread"))
    # an estimate of an earlier design is not what the contract is for
    _outdated = _estimate is not None and bool(cost_differs(_estimate))
    if _outdated:
        st.warning(
            "The cost estimate is not of the design and the inputs the Costing & BoQ page "
            "has now. Estimate the cost again there before it is awarded as a contract."
        )
        st.button("Go to Costing & BoQ", key="goto_costing",
                  on_click=_goto, args=("Costing & BoQ",))
    if _estimate is not None and st.button("Award this estimate as the contract",
                                           key="proc_award", disabled=_outdated):
        _frozen = contract_from_estimate(
            _estimate, ref=_ref or "(unreferenced)",
            contractor=st.session_state.get("meta_contractor", ""),
            client=st.session_state.get("meta_client", ""),
            retention_percent=_retention, advance_percent=_advance)
        st.session_state["proc_contract_lines"] = [
            line.as_dict() for line in _frozen.lines]
        st.session_state["proc_contract_bill"] = _frozen.bill
        # the price signed for it, which the certificates print
        st.session_state["proc_contract_decision"] = (spine_decisions() or {}).get("costing")
        st.success(
            f"Contract frozen at ${_frozen.sum_usd:,.0f} across "
            f"{len(_frozen.lines)} lines, at the contract price (the estimate's "
            "cost rates plus overheads and margin)."
            + (" What was measured and ordered under the contract before it is kept "
               "below: check it against the new lines." if _contract_lines else ""))
        _contract_lines = st.session_state["proc_contract_lines"]

    if not _contract_lines:
        st.info(
            "No contract yet. Build a cost estimate on the Costing & BoQ page, "
            "then award it here."
        )
    else:
        _contract = Contract(
            ref=_ref or "(unreferenced)",
            contractor=st.session_state.get("meta_contractor", ""),
            client=st.session_state.get("meta_client", ""),
            lines=[ContractLine(
                code=row["code"], item=row["item"], unit=row["unit"],
                quantity=float(row["quantity"]),
                rate_usd=float(row["rate_usd"]),
                stage=row.get("stage", ""), category=row.get("category", ""))
                for row in _contract_lines],
            retention_percent=_retention, advance_percent=_advance,
            bill=st.session_state.get("proc_contract_bill", ""))
        st.metric("Contract sum", f"${_contract.sum_usd:,.0f}")

        st.subheader("Measured to date")
        st.caption(
            "Cumulative quantities, not increments: this is everything done "
            "so far on each line. The certificate works out what is new."
        )
        _rows = _measured_table(_contract.lines, st.session_state.get("proc_measured"))
        # another contract's lines are another table, which takes over
        # nothing that was typed at the same place in the last one
        _lines = zlib.crc32(repr([(row["Code"], row["Contract"]) for row in _rows]).encode())
        st.session_state["proc_measured"] = _records(st.data_editor(
            _rows, key=f"proc_measure_editor_{_lines}", hide_index=True, width="stretch",
            height=table_height(_rows),
            disabled=["Code", "Item", "Unit", "Contract"],
        ))

        st.subheader("Variation orders")
        st.caption(
            "A variation is what makes extra work payable. It needs a reason "
            "and a name: an unsigned variation is a request, not an "
            "instruction."
        )
        st.session_state["proc_variations"] = _variation_table()

        st.subheader("Certificate")
        c1, c2, c3 = st.columns(3)
        _number = c1.number_input("Certificate number", min_value=1, step=1,
                                  value=1, key="proc_number")
        _cert_date = c2.text_input("Date", key="proc_date",
                                   placeholder="2024-04-01")
        _previous = c3.number_input(
            "Previously certified (USD)", min_value=0.0, step=100.0, value=0.0,
            key="proc_previous",
            help="Everything net-certified on earlier certificates. Leave it "
                 "at zero on a later certificate and the contractor is paid "
                 "for that work twice.")

        _measurements = [Measurement(code=row["Code"], quantity=_quantity(row))
                         for row in st.session_state["proc_measured"]]
        # read from the table as the works record reads it for the
        # contractor scorecards, so the two value the same orders
        _variations = [Variation(**v) for v in procurement_variations(st.session_state["proc_variations"])]
        _certificate = certify(
            _contract, _measurements, number=int(_number),
            date=_cert_date or "(undated)", variations=_variations,
            previously_certified_usd=float(_previous))

        for _problem in _certificate.problems:
            st.warning(as_typed(_problem))
        st.success(plain(_certificate.summary))
        st.table([{"Item": label, "Value": as_typed(value)}
                  for label, value in contract_summary(_contract, _certificate)])
        if _certificate.overmeasure_usd:
            st.error(
                f"${_certificate.overmeasure_usd:,.0f} of work has been "
                "measured but not authorised, so it is not certified here. "
                "Record a variation order against those lines and it becomes "
                "payable on the next certificate."
            )
        st.dataframe(
            [{"Code": line.code, "Item": line.item, "Unit": line.unit,
              "Contract": line.contract_quantity,
              "Varied": line.variation_quantity,
              "Authorised": line.authorised_quantity,
              "Measured": line.measured_quantity,
              "Payable": line.payable_quantity,
              "Rate": round(line.rate_usd, 2),
              "Amount (USD)": round(line.payable_amount_usd),
              "% done": round(line.percent_complete)
              if line.percent_complete is not None else None}
             for line in _certificate.lines],
            hide_index=True, width="stretch", height=table_height(_certificate.lines),
            # narrow enough for the amount payable to be on screen
            column_config={"Item": st.column_config.TextColumn(width=210)},
        )
        if st.button("Build interim payment certificate (.docx)",
                     key="proc_build"):
            with _working("Building the certificate..."):
                _path = build_payment_certificate(
                    PaymentCertificateInputs(
                        contract=_contract, certificate=_certificate,
                        prepared_by=st.session_state.get("meta_supervisor", ""),
                        readiness=report_gate("procurement"),
                        awarded=price_signed_for(_contract),
                        decisions=spine_decisions()),
                    workdir() / f"IPC_{int(_number)}.docx", app_config(),
                    issue=issue_for("procurement"))
            offer_document(_path,
                           f"Interim payment certificate {int(_number)}")
