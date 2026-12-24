"""How a report's tables are laid out: the "report_tables" entry of ``reference.json``.
"""

from __future__ import annotations

from groundwater.reporting.docx_utils import column_widths, keeps_with_next_row

#: A header, rows and a type size: a driller's log, one column whose words
#: outgrow the page, a table with no header and short rows, two layers stacked
#: in a cell, and an empty cell; then widths set by hand that hold their words,
#: that do not (a payment certificate's and a bill's), and that cannot.
_TABLES = [
    {"header": ["Depth (m)", "Interval (m)", "From", "To", "Penetration rate (m/min)",
                "Sample description", "Diameter"],
     "rows": [["0-5", "5", "13:30", "13:35", "1", "Reddish brown lateritic topsoil", "6.5\""],
              ["10-15", "5", "13:55", "14:10", "0.33", "Light yellow clayey laterites, wet from 12 m", "6.5\""]],
     "size": 8.5},
    {"header": ["Item", "Value"],
     "rows": [["Yield confidence", "indicative: " + "the test pumped for 30 minutes, " * 8], ["Status", "Successful"]],
     "size": 9.5},
    {"header": None, "rows": [["A"], ["Longer words", "12.5", None]], "size": 9.5},
    {"header": ["VES", "Layer", "Resistivity (ohm-m)"],
     "rows": [["A (1)", "1\n2\n3", "1,105\n1,637\n47.28"], ["B (2)", "", "1,193\n49.97"]], "size": 9.5},
    {"header": ["Averyveryveryveryverylongheading" for _ in range(6)], "rows": [["1"] * 6], "size": 9.5},
    {"header": ["Term", "Meaning"], "rows": [["SWL", "Static water level"]], "size": 9.0, "wanted": [3.5, 12.0]},
    {"header": ["Code", "Description", "Unit", "Planned", "Measured", "Certified"],
     "rows": [["MOB2", "Mobilisation of the rig and crew", "sample", "1", "1", "1"],
              ["DRL1", "Development by airlift", "m", "70", "68.5", "68.5"]],
     "size": 8.5, "wanted": [1.0, 4.2, 1.2, 1.6, 1.4, 1.6]},
    {"header": ["WWWWWWWW", "MMMMMMMM", "Averyveryveryveryverylongheading"], "rows": [["1", "2", "3"]], "size": 12.0,
     "wanted": [1.0, 1.0, 1.0]},
]


def report_tables_reference() -> dict:
    """The columns' widths and the rows held on one page. A table takes its
    shape from what is in it, so the two engines have to do the same sum."""
    return {
        "widths": [dict(case, widths=column_widths(case["rows"], case["header"], case["size"], case.get("wanted")))
                   for case in _TABLES],
        "kept": [{"count": count, "rows": [keeps_with_next_row(i, count) for i in range(count)]}
                 for count in (1, 2, 13, 14, 20)],
    }
