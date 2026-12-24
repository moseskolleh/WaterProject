from pathlib import Path
import hashlib
import re

import docx
import pytest

from groundwater.design import design_borehole
from groundwater.hydraulics import analyse_pumping_test
from groundwater.ingestion import (
    check_all,
    read_drilling_workbook,
    read_pumping_workbook,
    read_quality_workbook,
    read_ves_workbook,
)
from groundwater.quality import assess_sample
from groundwater.reporting import build_geophysical_report
from groundwater.reporting.completion import CompletionReportInputs, build_completion_report
from groundwater.reporting.docx_utils import lint_text
from groundwater.reporting.geophysical import GeophysicalReportInputs
from groundwater.reporting.handover import HandoverReportInputs, build_handover_report
from groundwater.reporting.pumping import PumpingReportInputs, build_pumping_report
from groundwater.reporting.quality import QualityReportInputs, build_quality_report
from groundwater.ves import interpret_model, invert_sounding


def _document_text(path) -> str:
    d = docx.Document(str(path))
    parts = [p.text for p in d.paragraphs]
    for table in d.tables:
        for row in table.rows:
            parts.extend(cell.text for cell in row.cells)
    return "\n".join(parts)


@pytest.fixture(scope="module")
def geophysical_report(sample_data, tmp_path_factory):
    tmp = tmp_path_factory.mktemp("geo")
    soundings = read_ves_workbook(sample_data / "rokel" / "rokel_ves.xlsx")
    inversions = [invert_sounding(s) for s in soundings]
    interps = [interpret_model(s, r.model)
               for s, r in zip(soundings, inversions, strict=True)]
    inputs = GeophysicalReportInputs(
        soundings=soundings,
        inversions=inversions,
        interpretations=interps,
        figures_dir=tmp,
        geologist_name="Test Geologist",
        flags=check_all([(s.sounding_id, s.site) for s in soundings]),
        include_qa_annex=True,
    )
    path = build_geophysical_report(inputs, tmp / "geo.docx")
    return path, inputs, tmp


def test_geophysical_report_structure(geophysical_report):
    path, _, _ = geophysical_report
    text = _document_text(path)
    for expected in (
        "Table of Contents",
        "1. Introduction",
        "2. Background and Geology of the Project Area",
        "3.1 Reconnaissance Survey",
        "Sounding positions",
        "3.2.1 Vertical Electrical Sounding (VES)",
        "4. Data Analysis and Interpretation",
        "order of preference for drilling",
        "5. Conclusions and Recommendations",
        "REPORT SUBMITTED BY:",
    ):
        assert expected in text, f"missing section: {expected}"
    # every figure caption is numbered and referenced in the body
    figures = re.findall(r"Figure (\d+)\.", text)
    assert figures and figures == sorted(figures, key=int)
    assert "Figure 1" in text


def test_each_sounding_opens_a_page_and_what_follows_the_last_runs_on(geophysical_report):
    """A page break after every sounding, the last one too, left a page with
    one paragraph on it before the points in order of preference."""
    path, _, _ = geophysical_report
    opens = {p.text: bool(p.paragraph_format.page_break_before) for p in docx.Document(str(path)).paragraphs}
    soundings = [mark for text, mark in opens.items() if "VES data recorded at point" in text]
    [preference] = [mark for text, mark in opens.items() if "in order of preference for drilling" in text]
    assert (soundings, preference) == ([False, True], False)


def test_geophysical_report_reproducible(geophysical_report):
    path, inputs, tmp = geophysical_report
    first = hashlib.sha256(path.read_bytes()).hexdigest()
    again = build_geophysical_report(inputs, tmp / "geo2.docx")
    assert hashlib.sha256(again.read_bytes()).hexdigest() == first


def test_house_style_no_dashes_or_contractions(geophysical_report):
    path, _, _ = geophysical_report
    text = _document_text(path)
    assert "—" not in text  # em dash
    assert "–" not in text  # en dash
    assert not lint_text(text), lint_text(text)


@pytest.mark.slow
def test_all_other_reports_build(sample_data, tmp_path):
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    test = read_pumping_workbook(sample_data / "dr_timbo" / "dr_timbo_constant_test.xlsx")
    sample = read_quality_workbook(sample_data / "dr_timbo" / "dr_timbo_water_quality.xlsx")
    analysis = analyse_pumping_test(test)
    assessment = assess_sample(sample)
    design = design_borehole(log=log, static_water_level_m=test.static_water_level_m)

    pumping = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "pumping.docx",
    )
    completion = build_completion_report(
        CompletionReportInputs(
            log=log, design=design, pumping=analysis, quality=assessment,
            figures_dir=tmp_path,
        ),
        tmp_path / "completion.docx",
    )
    handover = build_handover_report(
        HandoverReportInputs(
            site=log.site, log=log, design=design, pumping=analysis,
            quality=assessment, figures_dir=tmp_path,
        ),
        tmp_path / "handover.docx",
    )
    quality = build_quality_report(
        QualityReportInputs(assessment=assessment, figures_dir=tmp_path),
        tmp_path / "quality.docx",
    )
    for path, must_contain in (
        (pumping, ["Cooper-Jacob", "Limitations and Uncertainty",
                   "References", "Glossary and Abbreviations"]),
        (completion, ["Borehole Log Data", "References", "Glossary and Abbreviations"]),
        (handover, ["Operation and Maintenance", "References",
                    "Glossary and Abbreviations"]),
        (quality, ["Ionic Balance", "Limitations and Uncertainty",
                   "References", "Glossary and Abbreviations"]),
    ):
        text = _document_text(path)
        for token in must_contain:
            assert token in text, f"{token} missing from {path.name}"
        assert "—" not in text
        assert not lint_text(text)
    # a real citation appears, not just a named method
    assert "Cooper, H.H. and Jacob" in _document_text(pumping)
    # traceability: the safety factor is stated explicitly
    assert "safety factor" in _document_text(pumping).lower()


def test_geophysical_report_has_limitations_references_glossary(geophysical_report):
    text = _document_text(geophysical_report[0])
    for token in ("6. Limitations and Uncertainty", "equivalence and suppression",
                  "References", "Glossary and Abbreviations", "Common Operational Dataset",
                  "OpenStreetMap contributors"):
        assert token in text, f"{token} missing"


def test_pending_pumping_report(sample_data, tmp_path):
    test = read_pumping_workbook(sample_data / "kuntolo" / "kuntolo_step_test.xlsx")
    analysis = analyse_pumping_test(test)
    path = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "kuntolo.docx",
    )
    text = _document_text(path)
    assert "pending" in text.lower()
    assert "discharge" in text.lower()


def test_extraction_review_workbook(tmp_path):
    from groundwater.extraction import (
        ExtractedDocument,
        ExtractedField,
        ExtractedTable,
        UncertainCell,
        fill_ves_template,
        write_review_workbook,
    )
    from openpyxl import load_workbook

    document = ExtractedDocument(
        source="scan.jpg",
        document_kind="ves",
        header=[
            ExtractedField("Community", "Rokel", 0.97),
            ExtractedField("GPS Coordinate East", "0708958", 0.6),
        ],
        tables=[
            ExtractedTable(
                title="Schlumberger Array VES Field Data",
                columns=["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"],
                rows=[["1", "1", "0.4", "1165"], ["2", "2", "0.4", "1193"]],
            )
        ],
        uncertain_cells=[UncertainCell(0, 1, 3, "smudged digits")],
        extractor="claude",
    )
    review = write_review_workbook(document, tmp_path / "review.xlsx")
    wb = load_workbook(review)
    assert set(wb.sheetnames) == {"Header", "Table 1", "Review"}
    review_texts = [row[0].value for row in wb["Review"].iter_rows() if row[0].value]
    assert any("GPS Coordinate East" in t for t in review_texts)

    template = fill_ves_template(document, tmp_path / "ves.xlsx")
    filled = load_workbook(template)
    ws = filled.active
    assert ws["D2"].value == "Rokel"
    assert ws["D4"].value == "0708958"
    assert ws.cell(row=12, column=4).value == "1193"
    # then the standard parser reads the filled template
    from groundwater.ingestion import read_ves_workbook

    soundings = read_ves_workbook(template)
    assert len(soundings) == 1 and soundings[0].n_readings == 2


def test_fill_ves_template_accepts_already_canonical_field_names(tmp_path):
    """The text-layer extractor resolves labels before it stores them.

    Its header fields are therefore named by the canonical key, and a
    canonical key does not match its own label pattern ("sounding_id" is not
    "sounding number"). Feeding those names back through match_label alone
    dropped every one of them on the floor, silently.
    """
    from openpyxl import load_workbook

    from groundwater.extraction import (
        ExtractedDocument,
        ExtractedField,
        ExtractedTable,
        fill_ves_template,
    )

    document = ExtractedDocument(
        source="sheet.pdf",
        document_kind="ves",
        header=[
            ExtractedField("community", "Rokel", 0.95),
            ExtractedField("sounding_id", "VES A-1", 0.95),
            ExtractedField("client", "Living Water International", 0.95),
        ],
        tables=[
            ExtractedTable(
                title="Table 1",
                columns=["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"],
                rows=[["1", "1.5", "0.5", "210.4"], ["2", "2", "0.5", "233.1"]],
            )
        ],
        extractor="pdf-text",
    )
    template = fill_ves_template(document, tmp_path / "ves.xlsx")
    ws = load_workbook(template).active
    assert ws["D2"].value == "Rokel"
    assert ws["D3"].value == "VES A-1"
    assert ws["B2"].value == "Living Water International"

    from groundwater.ingestion import read_ves_workbook

    sounding = read_ves_workbook(template)[0]
    assert sounding.sounding_id == "VES A-1"
    assert sounding.site.community == "Rokel"


def test_pdf_kind_guess():
    from groundwater.extraction.pdf_text import _guess_kind

    assert _guess_kind("Schlumberger array VES data, apparent resistivity") == "ves"
    assert _guess_kind("constant discharge pumping test, drawdown") == "pumping_test"
    assert _guess_kind("nothing recognisable") == "unknown"


def _typed_field_sheet(path):
    """A VES field sheet as a real PDF: Helvetica text placed with Tm/Tj.

    Written here rather than committed as a binary so the fixture says out
    loud what it is - and, crucially, what it is *not*: there is not one
    ruling line on the page. The columns are held by whitespace, exactly as
    they are on a sheet typed in a word processor, which is the case
    ``extract_tables()`` cannot see.
    """
    import zlib

    rows = [[1, 1.5, 0.5, 210.4], [2, 2, 0.5, 233.1], [3, 3, 0.5, 268.0],
            [4, 4, 0.5, 291.7], [5, 6, 0.5, 302.5], [6, 8, 0.5, 288.2],
            [7, 10, 0.5, 264.9], [8, 15, 0.5, 198.3]]
    placed = [
        (60, 760, "SCHLUMBERGER ARRAY VES FIELD DATA"),
        (60, 735, "Community: Rokel"),
        (300, 735, "Client: Living Water International"),
        (60, 715, "District: Port Loko"),
        (300, 715, "Sounding Number: VES A-1"),
        (60, 695, "Date: 2023-05-14"),
        (300, 695, "Field Supervisor: M. Kolleh"),
        (60, 650, "No."), (110, 650, "AB/2 (m)"), (200, 650, "MN (m)"),
        (280, 650, "Apparent Resistivity (ohm-m)"),
    ]
    for i, row in enumerate(rows):
        y = 630 - i * 18
        for x, value in zip((60, 110, 200, 280), row, strict=True):
            placed.append((x, y, str(value)))

    ops = ["BT", "/F1 10 Tf"]
    for x, y, text in placed:
        escaped = str(text).replace("\\", "\\\\").replace("(", r"\(").replace(")", r"\)")
        ops.append(f"1 0 0 1 {x} {y} Tm ({escaped}) Tj")
    ops.append("ET")
    content = zlib.compress("\n".join(ops).encode("latin-1"))

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"),
        b"<< /Length 6 0 R /Filter /FlateDecode >>\nstream\n" + content + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        str(len(content)).encode(),
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref}\n%%EOF\n").encode()
    path.write_bytes(bytes(out))
    return path


def test_pdf_extraction_reads_an_unruled_field_sheet(tmp_path):
    """The common case: a typed sheet with no ruling lines around its table.

    ``extract_text()`` collapses the gap between the two header columns, so a
    reader working from it gets "Rokel Client: Living Water International" as
    the community; ``extract_tables()`` needs ruling lines, so it returns
    nothing at all. Both are read from word positions instead.
    """
    pytest.importorskip("pdfplumber")
    from groundwater.extraction.pdf_text import extract_pdf_text

    document = extract_pdf_text(_typed_field_sheet(tmp_path / "ves_sheet.pdf"))

    assert document.document_kind == "ves"
    fields = {f.name: f.value for f in document.header}
    # each side of the page is its own field, not one glued to the next
    assert fields["community"] == "Rokel"
    assert fields["client"] == "Living Water International"
    assert fields["district"] == "Port Loko"
    assert fields["sounding_id"] == "VES A-1"
    assert fields["supervisor"] == "M. Kolleh"

    assert len(document.tables) == 1
    table = document.tables[0]
    assert table.columns == ["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"]
    assert len(table.rows) == 8
    assert table.rows[0] == ["1", "1.5", "0.5", "210.4"]
    assert table.rows[-1] == ["8", "15", "0.5", "198.3"]
    # every cell parsed, so nothing is held back for review
    assert document.uncertain_cells == []
    # and the header block above it was not swept into the reading table
    assert not any("Community" in cell for row in table.rows for cell in row)


def test_pdf_extraction_feeds_the_ves_template(tmp_path):
    """End to end: an unruled PDF becomes a workbook the normal reader takes."""
    pytest.importorskip("pdfplumber")
    from groundwater.extraction import fill_ves_template
    from groundwater.extraction.pdf_text import extract_pdf_text
    from groundwater.ingestion import read_ves_workbook

    document = extract_pdf_text(_typed_field_sheet(tmp_path / "ves_sheet.pdf"))
    template = fill_ves_template(document, tmp_path / "ves.xlsx")
    sounding = read_ves_workbook(template)[0]

    assert sounding.sounding_id == "VES A-1"
    assert sounding.site.community == "Rokel"
    assert len(sounding.ab2) == 8
    assert sounding.ab2[0] == pytest.approx(1.5)
    assert sounding.rho_app[0] == pytest.approx(210.4)
    assert sounding.ab2[-1] == pytest.approx(15.0)
    assert sounding.rho_app[-1] == pytest.approx(198.3)


@pytest.mark.slow
def test_the_works_lists_only_claim_what_the_data_evidences(sample_data, tmp_path: Path):
    """The handover is signed by three parties and the completion report is
    what the contractor is paid against; neither may assert a pumping test,
    a laboratory analysis, a gravel pack or a development that nobody
    supplied."""
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    bare_handover = build_handover_report(
        HandoverReportInputs(site=log.site, log=log, figures_dir=tmp_path),
        tmp_path / "bare_handover.docx",
    )
    text = _doc_text(bare_handover)
    for claim in ("Pumping test and yield assessment", "Water quality sampling",
                  "Geophysical siting survey", "Development of the borehole"):
        assert claim not in text, claim
    assert "Drilling of the borehole" in text
    bare_completion = build_completion_report(
        CompletionReportInputs(log=log, figures_dir=tmp_path),
        tmp_path / "bare_completion.docx",
    )
    text = _doc_text(bare_completion)
    for claim in ("Gravel packing", "airlifting", "Supply and installation of casings"):
        assert claim not in text, claim
    assert "Mobilisation of the drill rig" in text and "Demobilisation" in text

    design = design_borehole(log=log, static_water_level_m=9.4)
    full = build_completion_report(
        CompletionReportInputs(log=log, design=design, figures_dir=tmp_path,
                               development_note="airlifted for 4 hours until clear"),
        tmp_path / "full_completion.docx",
    )
    text = _doc_text(full)
    assert "airlifting" in text
    # the Dr Timbo design places no pack in its 19 mm annulus, and the log
    # records no casing string, so neither is listed as work done
    assert "Gravel packing" not in text
    assert "No gravel pack: the 19 mm annulus is too thin to place one." in text
    assert "Supply and installation of casings (plain and screen) as designed" in text
    sited = build_handover_report(
        HandoverReportInputs(site=log.site, log=log, design=design, sited=True,
                             figures_dir=tmp_path),
        tmp_path / "sited_handover.docx",
    )
    text = _doc_text(sited)
    assert "Geophysical siting survey" in text and "Development of the borehole" in text


def test_the_bgs_atlas_is_cited_as_its_licence_prescribes(sample_data, tmp_path: Path):
    from groundwater.reporting.citations import references_for

    refs = " ".join(references_for("geophysical"))
    assert "British Geological Survey. 2019/2021. Africa Groundwater Atlas Country Hydrogeology Maps" in refs
    assert "OR/21/063" in refs and "MacDonald" not in refs


def test_the_design_drawing_header_never_widens_the_canvas(sample_data, tmp_path: Path):
    """A long header line used to push bbox_inches='tight' a third wider, so
    the completion report's as-built drawing came out a third smaller than
    the handover's for the same borehole."""
    from PIL import Image

    from groundwater.design.drawing import draw_borehole_design

    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    design = design_borehole(log=log, static_water_level_m=9.4)
    plain = draw_borehole_design(design, log=log, path=tmp_path / "plain.png")
    headed = draw_borehole_design(
        design, log=log, path=tmp_path / "headed.png",
        header_pairs=[
            ("Client", "Dr Timbo's Residence, Makeni"),
            ("Contractor", "A Very Long Drilling Contractor Company (SL) Limited"),
            ("Method", "Down-the-hole hammer"),
            ("Status", "Completed and handed over"),
        ],
    )
    with Image.open(plain) as a, Image.open(headed) as b:
        ratio_plain = a.size[0] / a.size[1]
        ratio_headed = b.size[0] / b.size[1]
    assert abs(ratio_headed - ratio_plain) / ratio_plain < 0.05


def _doc_text(path: Path) -> str:
    from docx import Document

    doc = Document(str(path))
    parts = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            parts.extend(cell.text for cell in row.cells)
    return "\n".join(parts)


def test_the_works_list_waits_for_a_depth_before_certifying_one():
    """A sheet with no depth gets no drilling bullet, not "n/a m".

    The works list is what an interim payment is argued from, and the first
    quantity a surveyor measures the claim against is the drilled depth.
    ``fmt_num(None)`` returns "n/a", so gating on the log object rather than
    on the figure put "Drilling of the borehole to n/a m." into a signed
    document - a certified claim about a depth nobody recorded.
    """
    from groundwater.models import DrillingLog, SiteMetadata
    from groundwater.reporting.handover import (
        HandoverReportInputs, default_works,
    )

    site = SiteMetadata(community="Kambia", district="Kambia")
    no_depth = default_works(HandoverReportInputs(
        site=site, log=DrillingLog(site=site, drilling_method="Air rotary")))
    assert not any("Drilling of the borehole" in line for line in no_depth)
    assert not any("n/a" in line for line in no_depth)

    logged = default_works(HandoverReportInputs(
        site=site,
        log=DrillingLog(site=site, total_depth_m=70.0,
                        drilling_method="Air rotary")))
    assert "Drilling of the borehole to 70 m by Air rotary." in logged


def test_the_works_list_certifies_nothing_the_project_holds_no_record_of():
    """A bare project gets no bullets at all.

    The works list is signed by the contractor, the client and the community,
    and an interim payment is argued from it. It used to end with an
    unconditional "Wellhead completion with apron and drainage." - so a
    project holding nothing but a site certified an apron and a drainage
    channel that nobody had recorded, in the same function whose docstring
    says every bullet is conditioned on the object that evidences it.
    """
    from groundwater.models import SiteMetadata
    from groundwater.reporting.handover import (
        HandoverReportInputs, default_works,
    )

    site = SiteMetadata(community="Kambia", district="Kambia")
    assert default_works(HandoverReportInputs(site=site)) == []

    # ...and the supervisor's own escape hatch still works.
    built = HandoverReportInputs(
        site=site, works_completed=["Wellhead completion with apron."])
    assert built.works_completed == ["Wellhead completion with apron."]


@pytest.mark.slow
def test_the_reports_say_what_a_thirty_minute_test_is_worth(sample_data, tmp_path):
    """Dr Timbo's completion and handover reports printed the yield and
    "successful and sustainable" without the analysis's own warnings."""
    d = sample_data / "dr_timbo"
    log = read_drilling_workbook(d / "dr_timbo_drilling_log.xlsx")
    analysis = analyse_pumping_test(read_pumping_workbook(d / "dr_timbo_constant_test.xlsx"))
    assert analysis.yield_recommendation.is_indicative
    completion = build_completion_report(
        CompletionReportInputs(log=log, pumping=analysis, figures_dir=tmp_path),
        tmp_path / "completion.docx",
    )
    text = _document_text(completion)
    assert "indicative, not established" in text
    assert "casing-storage" in text
    assert "successful and sustainable" not in text
    assert "Pump setting during the test" in text and "67 m" in text
    assert "Recommended pump intake" in text and "52 m below the top of the casing" in text
    assert "constant discharge test with recovery" in text
    assert "constant+recovery" not in text
    assert "L/h" not in text and "Test discharge" in text
    handover = build_handover_report(
        HandoverReportInputs(site=log.site, log=log, pumping=analysis, figures_dir=tmp_path),
        tmp_path / "handover.docx",
    )
    text = _document_text(handover)
    assert "Yield confidence" in text and "indicative" in text
    assert "below the top of the casing" in text
    pumping = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "pumping.docx",
    )
    text = _document_text(pumping)
    assert "below ground level" not in text
    assert "Casing storage" in text and "117 minutes" in text
    # the casing paragraph and the casing flag are worded from the adoption:
    # they said no line was read inside the period, and that every fit in it
    # was not adopted, a page above the Cooper-Jacob line adopted from it
    assert "no straight line is read from it" not in text
    assert ("No fit outside it can be adopted, so the Cooper-Jacob value read "
            "inside it is used only as the best available.") in text
    assert "their transmissivity is reported but not adopted" not in text
    assert "the Cooper-Jacob value is adopted only as the best available" in text
    assert "Not adopted for the yield" in text
    assert "Adopted as the best available" in text
    assert "distance criterion" in text
    assert "meets t/t' = 1 at 21.7 m" in text
    assert "(2.93 m3/h over 32.8 m of drawdown after 30 minutes)" in text
    assert "Confidence | indicative" in text or "indicative" in text


def test_a_sheet_whose_levels_run_below_the_pump_is_not_called_valid(sample_data, tmp_path):
    test = read_pumping_workbook(sample_data / "kuntolo" / "kuntolo_step_test.xlsx")
    analysis = analyse_pumping_test(test)
    path = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "kuntolo.docx",
    )
    text = _document_text(path)
    assert "curves are valid" not in text
    assert "inconsistent with the stated static level, pump setting or borehole depth" in text
    assert "level_below_pump" in text
    assert "step drawdown test with recovery" in text


def test_a_two_step_fit_says_it_is_exact_by_construction(sample_data, tmp_path):
    test = read_pumping_workbook(sample_data / "kuntolo" / "kuntolo_step_test.xlsx")
    for step, q in zip(test.steps, (1.5, 2.2, 3.0), strict=True):
        step.discharge_m3_per_h = q
    analysis = analyse_pumping_test(test)
    path = build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "kuntolo_q.docx",
    )
    text = _document_text(path)
    assert "exact by construction" in text
    assert "R squared 1.000" not in text
    assert "equivalent pumping time of 112 minutes" in text
    assert "(indicative)" in text
    # step 1 ends above static and is left out of the fit; the table used to
    # renumber the rest, printing "1 | 2.2" under "Step 1: 1.5 m3/h"
    table = next(t for t in docx.Document(str(path)).tables
                 if t.rows[0].cells[0].text == "Step")
    assert [(r.cells[0].text, r.cells[1].text) for r in table.rows[1:]] == [
        ("2", "2.2"), ("3", "3")]


@pytest.mark.slow
def test_the_drawing_is_captioned_as_what_it_is(sample_data, tmp_path):
    """Dr Timbo's log records no casing string; the drawing was "as-built"."""
    d = sample_data / "dr_timbo"
    log = read_drilling_workbook(d / "dr_timbo_drilling_log.xlsx")
    design = design_borehole(log=log, static_water_level_m=9.44, pump_intake_m=52.0)
    completion = build_completion_report(
        CompletionReportInputs(log=log, design=design, figures_dir=tmp_path),
        tmp_path / "completion.docx",
    )
    text = _document_text(completion)
    assert "5. Borehole Construction Design" in text
    assert "this is a design, not an as-built record" in text
    assert "As-built" not in text
    assert "Design notes:" in text and "thin_annulus" in text
    assert "rather than the 52 m the yield recommendation asked for" in text
    # the intake the design moved out of the screen is the one every table prints
    assert "Recommended pump intake | 54 m" in text or "54 m" in text
    assert "52 m below the top of the casing" not in text
    assert "Annular fill" in text and "no gravel pack" in text
    assert "0-20 m cement grout" in text
    handover = build_handover_report(
        HandoverReportInputs(site=log.site, log=log, design=design, figures_dir=tmp_path),
        tmp_path / "handover.docx",
    )
    text = _document_text(handover)
    assert "not an as-built record" in text
    assert "Design notes:" in text
    # with the screens recorded as installed the same reports say as built
    log.installed_screens_m = [(25.0, 35.0), (48.0, 53.0), (59.0, 63.0)]
    built = design_borehole(log=log, static_water_level_m=9.44)
    assert built.as_built
    completion = build_completion_report(
        CompletionReportInputs(log=log, design=built, figures_dir=tmp_path),
        tmp_path / "completion_built.docx",
    )
    text = _document_text(completion)
    assert "5. Borehole Construction" in text and "Construction Design" not in text
    assert "As-built construction summary" in text
    assert "screens as installed, recorded on the drilling log" in text


def test_the_works_lists_word_the_fill_the_design_places(sample_data, tmp_path):
    """The handover certified "gravel pack" and the completion report listed
    "Gravel packing of the annulus" beside a design that places none in its
    19 mm annulus, and both listed a generated string as completed work above
    a drawing captioned "not an as-built record"."""
    from groundwater.config import DesignRules
    from groundwater.reporting.completion import _construction_works
    from groundwater.reporting.handover import default_works

    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    design = design_borehole(log=log, static_water_level_m=9.44)
    works = default_works(HandoverReportInputs(site=log.site, log=log, design=design))
    assert ("Construction designed with 5 inch uPVC casing, 19 m of screen, no gravel "
            "pack (the 19 mm annulus is too thin to place one) and sanitary seal to "
            "20 m; the drilling log records no casing string as installed.") in works
    assert _construction_works(design) == [
        ("Supply and installation of casings (plain and screen) as designed in "
         "section 5; the drilling log records no casing string as installed."),
        "No gravel pack: the 19 mm annulus is too thin to place one.",
    ]

    for rules, fill, bullet in (
        (DesignRules(borehole_diameter_in=10.0, casing_diameter_in=4.0), "gravel pack",
         "Gravel packing of the annulus."),
        (DesignRules(borehole_diameter_in=8.0, casing_diameter_in=4.0),
         "formation stabiliser", "Placing a formation stabiliser in the annulus."),
    ):
        log.installed_screens_m = [(25.0, 35.0), (48.0, 53.0)]
        for interval in log.intervals:
            interval.bit_diameter_in = None
        built = design_borehole(log=log, static_water_level_m=9.44, rules=rules)
        assert built.as_built and built.annular_fill == fill
        works = default_works(HandoverReportInputs(site=log.site, log=log, design=built))
        assert (f"Construction with 4 inch uPVC casing, 15 m of screen as installed, "
                f"{fill} and sanitary seal to 20 m.") in works
        assert _construction_works(built)[1] == bullet


@pytest.mark.slow
def test_both_reports_say_that_the_analyst_placed_the_screens(sample_data, tmp_path):
    """With the crew's screens on the log and one of them moved on the Depth
    Spine, both reports said that the drawing was generated from the log and
    that the log records no casing string."""
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    log.installed_screens_m = [(26.0, 34.0), (49.0, 53.0)]
    design = design_borehole(log=log, static_water_level_m=9.44, screens_m=[(27.0, 35.0), (49.0, 53.0)])
    said = ("The screens are where the analyst placed them; the rest of the construction follows the design "
            "rules. The log records other screens as installed, at 26-34 m and 49-53 m, so this is a design, "
            "not an as-built record.")
    recorded = "; the drilling log records other screens as installed, at 26-34 m and 49-53 m."
    completion = _document_text(build_completion_report(
        CompletionReportInputs(log=log, design=design, figures_dir=tmp_path), tmp_path / "completion.docx"))
    assert ("Borehole construction design, the screens placed by the analyst, with lithology and "
            "construction columns.") in completion
    handover = _document_text(build_handover_report(
        HandoverReportInputs(site=log.site, log=log, design=design, figures_dir=tmp_path),
        tmp_path / "handover.docx"))
    for text in (completion, handover):
        assert said in text and recorded in text
        assert "generated from the drilling log" not in text and "no casing string" not in text
        assert "As-built" not in text and "as installed)" not in text


@pytest.mark.slow
def test_a_hole_with_no_design_has_its_completion_report(sample_data, tmp_path):
    """An abandoned hole of 7 m, or a log that gives no depth, has no design,
    and it had no record to hand over either."""
    log = read_drilling_workbook(sample_data / "dr_timbo" / "dr_timbo_drilling_log.xlsx")
    log.total_depth_m = None
    text = _document_text(build_completion_report(
        CompletionReportInputs(log=log, design=None, figures_dir=tmp_path), tmp_path / "completion.docx"))
    assert "This report documents the drilling of the borehole at Dr. Timbo's Residence." in text
    assert "Borehole Log Data" in text and "Borehole Construction" not in text
    assert "Depth of borehole\nnot recorded" in text and "n/a m" not in text


@pytest.mark.slow
def test_the_intake_sentences_say_what_the_design_does(sample_data, tmp_path):
    """The pumping report promised that the design "sets it just below that
    screen" while the design lifted an intake above the level the test had
    reached; the completion report said "in plain casing clear of the
    screens" of an intake the design had to leave inside one."""
    d = sample_data / "dr_timbo"
    log = read_drilling_workbook(d / "dr_timbo_drilling_log.xlsx")
    analysis = analyse_pumping_test(read_pumping_workbook(d / "dr_timbo_constant_test.xlsx"))
    text = _document_text(build_pumping_report(
        PumpingReportInputs(analysis=analysis, figures_dir=tmp_path),
        tmp_path / "pumping.docx",
    ))
    assert "sets it just below that screen" not in text
    assert ("or above it where that is no shallower than the deepest level the test "
            "reached plus the submergence margin; otherwise it keeps this depth and "
            "says so in its design notes.") in text

    intake = analysis.yield_recommendation.pump_installation_depth_m
    boxed = design_borehole(log=log, static_water_level_m=9.44, pump_intake_m=intake,
                            pump_intake_floor_m=analysis.yield_recommendation
                            .deepest_pumping_level_m + 3.0,
                            screens_m=[(40.0, 68.0)])
    assert boxed.pump_intake_m == intake
    text = _document_text(build_completion_report(
        CompletionReportInputs(log=log, design=boxed, pumping=analysis, figures_dir=tmp_path),
        tmp_path / "completion.docx",
    ))
    assert "in plain casing clear of the screens" not in text
    assert "pump_intake_in_screen" in text


def test_the_completion_and_handover_reports_give_the_pump_intake_its_own_reason(sample_data, tmp_path):
    """Both said the design had moved the intake into plain casing, where the
    pumping report said that the drought year asked for the same depth."""
    d = sample_data / "dr_timbo"
    log = read_drilling_workbook(d / "dr_timbo_drilling_log.xlsx")
    analysis = analyse_pumping_test(read_pumping_workbook(d / "dr_timbo_constant_test.xlsx"))

    def reports(intake, by):
        design = design_borehole(log=log, static_water_level_m=9.44, pump_intake_m=intake, pump_intake_by=by)
        completion = CompletionReportInputs(log=log, design=design, pumping=analysis, figures_dir=tmp_path)
        handover = HandoverReportInputs(site=log.site, log=log, design=design, pumping=analysis,
                                        figures_dir=tmp_path)
        return [_document_text(build_completion_report(completion, tmp_path / "completion.docx")),
                _document_text(build_handover_report(handover, tmp_path / "handover.docx"))]

    for intake, by, why in (
            (52.0, "", "in plain casing clear of the screens by the design"),
            (55.0, "seasonal", "deeper, for the drought-year low the seasonal projection gives"),
            (45.0, "analyst", "by the analyst"),
            (45.0, "", "at the depth the design was given")):
        for text in reports(intake, by):
            assert f"52 m, which the transmissivity band does not move, set instead {why}" in text
            assert ("Pump intake set by the analyst" in text) == (by == "analyst")
            assert ("Recommended pump intake" in text) == (by != "analyst")
    assert ("The recommended safe yield is 0.391 m3/h, worked out with the pump intake at 52 m below the top "
            "of the casing. The analyst has set the intake at 45 m.") in reports(45.0, "analyst")[0]
