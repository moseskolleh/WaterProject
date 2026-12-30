"""``groundwater``: the toolkit from the command line, for batch use.

The apps do one borehole at a time. An office that has to re-run forty saved
projects after a standards-table update, pool them into a programme table,
or hand a field team a fresh set of templates should not have to open each
file in a browser. Everything here is a thin wrapper over the same library
calls the apps make; nothing is computed differently.

    groundwater recompute PROJECT.yaml [--json OUT] [--sample-root DIR]
    groundwater portfolio FILES... [--csv OUT] [--map OUT.png]
    groundwater templates DIR
    groundwater extract FILE.pdf [--out DIR]
    groundwater verify FILE.docx [--project FILE ...]
    groundwater verify BUNDLE.zip [--project FILE ...]
    groundwater verify --code CODE --project FILE ...
    groundwater bundle OUT.zip [--folder DIR] [--raw ROLE FILE ...] [--report FILE ...]
                       [--table FILE ...] [--figure FILE ...] [--project FILE ...]
                       [--title TEXT] [--borehole ID] [--date YYYY-MM-DD]
    groundwater translation [CODE] [--folder DIR]
    groundwater signature FILE [--members FILE]
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path
from collections.abc import Sequence


def _summary_of(updates: dict) -> dict:
    """The headline numbers a batch run wants, from recomputed session updates."""
    out: dict = {}
    analysis = updates.get("pump_analysis")
    if analysis is not None:
        yr = analysis.yield_recommendation
        out["pumping"] = {
            "transmissivity_m2_per_day": analysis.transmissivity_m2_per_day,
            "transmissivity_source": analysis.transmissivity_source,
            "safe_yield_m3_per_h": yr.safe_yield_m3_per_h if yr else None,
            "pending_reason": yr.pending_reason if yr else "",
            "flags": [f.code for f in analysis.flags],
        }
    assessment = updates.get("wq_assessment")
    if assessment is not None:
        out["water_quality"] = {
            "verdict": assessment.verdict_state,
            "missing_essential": list(assessment.missing_essential),
        }
    design = updates.get("borehole_design")
    if design is not None:
        out["design"] = {
            "total_depth_m": design.total_depth_m,
            "screens": [(s.top_m, s.bottom_m) for s in design.screens],
            "flags": [f.code for f in design.flags],
        }
    ves = updates.get("ves_results")
    if ves is not None:
        soundings, results, interps = ves
        out["ves"] = [
            {
                "sounding": s.sounding_id,
                "layers": r.model.n_layers,
                "fit_error_percent": r.fit_error_percent,
                "max_drilling_depth_m": i.max_drilling_depth_m,
            }
            for s, r, i in zip(soundings, results, interps, strict=True)
        ]
    return out


def cmd_recompute(args: argparse.Namespace) -> int:
    """Rebuild a saved project's analyses and report every issue on one line."""
    from .project_io import deserialize_project
    from .recompute import recompute_results

    project = Path(args.project)
    updates = deserialize_project(project.read_bytes())
    sources = updates.get("sources") or {}
    if not sources:
        print(f"{project.name}: no data sources are saved in this file", file=sys.stderr)
        return 1
    discharges = {
        key[len("q_"):]: value
        for key, value in updates.items()
        if key.startswith("q_") and isinstance(value, (int, float)) and value
    }
    results = recompute_results(
        sources,
        discharges=discharges,
        design_swl=updates.get("design_swl"),
        sample_root=args.sample_root,
        tmp_dir=args.tmp_dir,
        # the inversions the file carries, so a saved survey is not inverted
        # again
        inversion_cache=updates.get("inversion_cache"),
    )
    diagnostics = results.get("recompute_diagnostics") or {"ok": [], "issues": []}
    for label in diagnostics.get("ok", []):
        print(f"ok: {label}")
    worst = 0
    for issue in diagnostics.get("issues", []):
        record = issue.as_dict() if hasattr(issue, "as_dict") else dict(issue)
        print(f"{record['level']}: {record['label']}: {record['message']}")
        if record["level"] == "error":
            worst = 1
    summary = _summary_of(results)
    if args.json:
        Path(args.json).write_text(json.dumps(summary, indent=2, default=str), encoding="utf-8")
        print(f"summary written to {args.json}")
    else:
        for section, values in summary.items():
            print(f"{section}: {json.dumps(values, default=str)}")
    return worst


def cmd_portfolio(args: argparse.Namespace) -> int:
    """Pool saved project files into a comparison table and headline figures."""
    from .portfolio import portfolio_rows, portfolio_stats
    from .project_io import deserialize_project

    summaries = []
    skipped = []
    for name in args.files:
        path = Path(name)
        try:
            updates = deserialize_project(path.read_bytes())
        except (OSError, ValueError) as exc:
            skipped.append(f"{path.name}: {exc}")
            continue
        summary = updates.get("summary")
        if isinstance(summary, dict) and summary:
            summaries.append(summary)
        else:
            skipped.append(f"{path.name}: no summary block (save it again from the app)")
    for line in skipped:
        print(f"skipped {line}", file=sys.stderr)
    if not summaries:
        print("no readable project files", file=sys.stderr)
        return 1
    rows = portfolio_rows(summaries)
    stats = portfolio_stats(summaries)
    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
            writer.writeheader()
            writer.writerows(rows)
        print(f"{len(rows)} rows written to {args.csv}")
    else:
        for row in rows:
            print("  ".join(f"{k}={v}" for k, v in row.items() if v not in (None, "")))
    for key in ("n_projects", "n_drilled", "n_successful", "success_rate",
                "mean_safe_yield_m3_per_h", "mean_cost_per_meter_usd",
                "wq_compliant_rate", "n_values_unreadable"):
        print(f"{key}: {stats.get(key)}")
    if args.map:
        from .mapping import plot_portfolio_map
        from .portfolio import portfolio_points

        plot_portfolio_map(portfolio_points(summaries), path=args.map)
        print(f"map written to {args.map}")
    return 0


def cmd_templates(args: argparse.Namespace) -> int:
    """Write every field template into a folder."""
    from .ingestion.templates import write_all_templates

    for path in write_all_templates(args.folder):
        print(path)
    return 0


def cmd_extract(args: argparse.Namespace) -> int:
    """Read a text-layer PDF field sheet into a review workbook."""
    from .extraction import extract_pdf_text, fill_ves_template, write_review_workbook

    source = Path(args.file)
    out_dir = Path(args.out or source.parent)
    out_dir.mkdir(parents=True, exist_ok=True)
    document = extract_pdf_text(source)
    review = write_review_workbook(document, out_dir / f"{source.stem}_review.xlsx")
    print(f"{document.document_kind}: review workbook {review}")
    if document.document_kind == "ves" and document.tables:
        try:
            filled = fill_ves_template(document, out_dir / f"{source.stem}_ves.xlsx")
        except ValueError as exc:
            print(f"no filled VES template: {exc}")
        else:
            print(f"filled VES template {filled}")
    # what the review workbook lists, the sheet as a whole included; the
    # uncertain cells were looked for on the tables, which carry none, so a
    # sheet with cells to check used to print nothing here
    flagged = len(document.review_items)
    if flagged:
        print(f"{flagged} item(s) need checking; they are listed in the review workbook")
    return 0


def _issue_records(projects: Sequence[str]) -> tuple[list | None, list[str]]:
    """The issue records the named project files carry, and a line for each
    file that could not be read; None where no file was named."""
    import yaml

    from .verification import issue_records_of

    if not projects:
        return None, []
    records: list = []
    problems = []
    for name in projects:
        path = Path(name)
        try:
            payload = yaml.safe_load(path.read_bytes().decode("utf-8"))
        except (OSError, UnicodeDecodeError, yaml.YAMLError) as exc:
            problems.append(f"{path.name}: not read ({exc.__class__.__name__})")
            continue
        if not isinstance(payload, dict):
            problems.append(f"{path.name}: not a project file")
            continue
        records += issue_records_of(payload)
    return records, problems


#: What a project folder holds that goes into a bundle, by folder: its own
#: raw/ (source files), processed/ (tables), figures/ and reports/.
_FOLDER_FILES = (("raw", "raw", None), ("processed", "tables", (".csv",)),
                 ("figures", "figures", (".png", ".svg")), ("reports", "reports", (".docx",)))


def cmd_bundle(args: argparse.Namespace) -> int:
    """Put one borehole's evidence into one archive (PLAN.md step 8.3).

    The files are named on the command line, or taken from a project folder
    as the toolkit writes one (--folder). Without a folder, the figures are
    taken out of the documents, as both apps take them. The date is the one
    given (--date), never the clock."""
    from .bundle import build_evidence_bundle, document_figures
    from .text import phrase_table
    from .verification import calibration_facts

    kinds = phrase_table("verification.evidence_kinds")
    records, problems = _issue_records(args.project or [])
    for line in problems:
        print(f"skipped {line}", file=sys.stderr)
    files: list[dict] = []
    title, calibration = args.title, None
    try:
        if args.folder:
            import yaml

            from .config import Config

            root = Path(args.folder)
            if not (root / "project.yaml").is_file():
                print(f"{root}: not a project folder (it has no project.yaml)", file=sys.stderr)
                return 1
            # read as Project.open reads it, without making the folders it
            # lacks: bundling a folder changes nothing in it
            meta = yaml.safe_load((root / "project.yaml").read_text(encoding="utf-8")) or {}
            site = meta.get("site") if isinstance(meta, dict) else None
            community = site.get("community") if isinstance(site, dict) else None
            calibration = Config.load(root / "config.yaml").calibration
            if title is None:
                title = str(community or "") or root.name
            for sub, folder, suffixes in _FOLDER_FILES:
                for path in sorted((root / sub).glob("*")):
                    if path.is_file() and (suffixes is None or path.suffix.lower() in suffixes):
                        files.append({"folder": folder, "name": path.name, "data": path.read_bytes()})
        for role, name in args.raw or []:
            if role not in kinds:
                print(f"--raw {role}: the role is one of {', '.join(sorted(kinds))}", file=sys.stderr)
                return 1
            files.append({"folder": "raw", "name": Path(name).name, "data": Path(name).read_bytes(),
                          "what": kinds[role]})
        for option, folder in (("table", "tables"), ("figure", "figures"), ("report", "reports"),
                               ("signature", "signatures")):
            for name in getattr(args, option) or []:
                files.append({"folder": folder, "name": Path(name).name, "data": Path(name).read_bytes()})
        if not args.folder:
            for report in [f for f in files if f["folder"] == "reports"]:
                files += document_figures(report["name"], report["data"])
    except OSError as exc:
        print(f"{exc.filename}: {exc.strerror or exc}", file=sys.stderr)
        return 1
    try:
        built = build_evidence_bundle(title or "", files, borehole=args.borehole or "",
                                      made_on=args.date or "", calibration=calibration_facts(calibration),
                                      records=records)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    out = Path(args.out)
    try:
        out.write_bytes(built["bytes"])
    except OSError as exc:
        print(f"{out}: {exc.strerror or exc}", file=sys.stderr)
        return 1
    facts = built["facts"]
    print(f"wrote {out}: {len(facts['files'])} files, {len(facts['documents'])} document(s)")
    for document in facts["documents"]:
        print(f"  {document['path']}: document {document['code']}")
    print(f"sha256: {built['sha256']}")
    return 0


def _verify_bundle(data: bytes, records) -> int:
    """Check an evidence bundle and print what can be said of it, file by
    file; the exit status as for a document."""
    from .bundle import verify_evidence_bundle
    from .text import phrase_table

    report = verify_evidence_bundle(data, records)
    for line in report["lines"]:
        print(line)
    states, confirmed = phrase_table("bundle.file_states"), phrase_table("bundle.confirmed_words")
    for entry in report["files"]:
        print(f"  {entry['path']}: {states[entry['state']]}, {confirmed[entry['confirmed']]}")
    if report["sha256"]:
        print(f"sha256: {report['sha256']}")
    return {"verified": 0, "unconfirmed": 2}.get(report["verdict"], 1)


def cmd_verify(args: argparse.Namespace) -> int:
    """Say whether a document, or an evidence bundle (.zip), was issued by
    the toolkit and is unchanged.

    Exit status 0 when it is verified against an issue record, 2 when it is
    unchanged but no record was given to confirm it was issued, and 1 for
    everything else; with --code, 0 when a record holds the code."""
    from .verification import lookup_code, verify_document

    records, problems = _issue_records(args.project or [])
    for line in problems:
        print(f"skipped {line}", file=sys.stderr)
    if args.code is not None:
        found = lookup_code(args.code, records or [])
        for line in found["lines"]:
            print(line)
        return 0 if found["records"] else 1
    if not args.file:
        print("name a document to verify, or a --code to look up", file=sys.stderr)
        return 1
    try:
        data = Path(args.file).read_bytes()
    except OSError as exc:
        print(f"{args.file}: {exc.strerror or exc}", file=sys.stderr)
        return 1
    if Path(args.file).suffix.lower() == ".zip":
        return _verify_bundle(data, records)
    report = verify_document(data, records)
    for line in report["lines"]:
        print(line)
    for name in report["changed"] + report["missing"] + report["added"]:
        print(f"  part: {name}")
    if report["facts"]:
        for entry in report["facts"]["evidence"]:
            print(f"  evidence: {entry['name']} {entry['sha256']}")
    if report["code"]:
        print(f"code: {report['code']}")
        print(f"sha256: {report['sha256']}")
    return {"verified": 0, "unconfirmed": 2}.get(report["verdict"], 1)


def cmd_translation(args: argparse.Namespace) -> int:
    """Say whether a translation can be offered, and what it still lacks
    (PLAN.md step 9.2). With no code, every translation is listed; with one,
    every reason it is refused, or every part of the community handover sheet
    it has no words for yet and every part it words exactly as the English. The translations are the package's own
    (``data/text/<code>``) unless a folder of them is given, which is how one
    is checked before it is put there. Nothing is written."""
    from .community_sheet import sheet_entries
    from .text import (
        read_translations,
        same_as_english,
        translation_problems,
        translations,
        untranslated,
    )

    if args.folder:
        root = Path(args.folder)
        if not root.is_dir():
            print(f"{root}: not a folder", file=sys.stderr)
            return 1
        held = read_translations(root)
    else:
        held = translations()
    wanted = sheet_entries()

    def told(code: str) -> bool:
        problems = translation_problems(code, held)
        if problems:
            print(f"{code}: cannot be offered")
            for line in problems:
                print(f"  - {line}")
            return False
        facts = held[code]["language"]
        left = untranslated(code, wanted, held)
        print(f"{code}: {facts['name'].strip()}, translated by {facts['translated_by'].strip()}, "
              f"checked by {facts['checked_by'].strip()}")
        if left:
            print(f"  The community handover sheet prints {len(left)} of its parts in English "
                  "until they are translated:")
            for ident in left:
                print(f"  - {ident}")
        else:
            print("  The community handover sheet has words for every part.")
        same = same_as_english(code, wanted, held)
        if same:
            # a copy of the English file not yet translated cannot be told
            # from a translation by a rule; a person can
            print(f"  {len(same)} of its parts read exactly as the English does. Where that is "
                  "not meant, take the entry out until it is translated:")
            for ident in same:
                print(f"  - {ident}")
        return True

    if args.code:
        return 0 if told(args.code) else 1
    if not held:
        print("No translation is here. The community handover sheet is in English only.")
        return 0
    # every one is told before the answer is given
    return 0 if all([told(code) for code in sorted(held)]) else 1


def _shown(text: str, stream) -> str:
    """``text`` as it can be put on ``stream`` without leaving its line:
    what does not print (a line separator, a mark that turns the writing
    round) and what the stream's encoding has no letter for are written as
    escapes, never dropped and never an error."""
    seen = "".join(ch if ch.isprintable() else ch.encode("unicode_escape").decode("ascii")
                   for ch in text)
    encoding = getattr(stream, "encoding", None) or "utf-8"
    try:
        return seen.encode(encoding, "backslashreplace").decode(encoding)
    except LookupError:
        return seen.encode("ascii", "backslashreplace").decode("ascii")


def cmd_signature(args: argparse.Namespace) -> int:
    """Check a signed statement (PLAN.md step 8.2): whether its signature
    holds, and, with the organisation's file of its members' keys, whose key
    signed it. Works with no network and no browser.

    Ends with 0 where the signature holds and the key is listed in the
    members' file given; with 1 where it does not hold, the file is not a
    signed statement, or the key was withdrawn; with 3 where it holds and
    the signer is not placed (no members' file, one that could not be read
    as one, a key not in it, or a statement dated outside the key's days);
    and with 2 where the check could not be made at all, because a file
    could not be opened or the command was not written as it is.
    """
    from .signing import check_signed, statement_text

    def text_of(path: str):
        """A file's text, byte for byte: False where it cannot be opened,
        None where it is not text at all. Line endings are left as they
        are, since a file whose endings were changed is not the file the
        toolkit wrote, here as in the browser app."""
        try:
            raw = Path(path).read_bytes()
        except OSError as error:
            print(_shown(f"{path}: cannot be opened ({error.__class__.__name__})", sys.stderr),
                  file=sys.stderr)
            return False
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            return None

    signed = text_of(args.file)
    if signed is False:
        return 2
    members = None
    if args.members:
        members = text_of(args.members)
        if members is False:
            return 2
        if members is None:
            members = ""             # given, and not a members' file
    checked = check_signed(signed, members)
    for line in checked["lines"]:
        print(_shown(line, sys.stdout))
    statement = checked["statement"]
    if checked["verdict"] == "holds" and statement:
        # What was signed, as the text that was signed: every value on its
        # own line between quotation marks, a line break in one written as
        # \n, and all of it set in from the margin. Nothing a signer wrote
        # can be taken for a line of the check above.
        print()
        print("What was signed:")
        # (split at the line feeds the writer put there and at nothing else:
        # splitlines would also break at a separator inside a value)
        for line in statement_text(statement).rstrip("\n").split("\n"):
            print(_shown("    " + line, sys.stdout))
    if checked["verdict"] != "holds" or checked["standing"] == "withdrawn":
        return 1
    return 0 if checked["standing"] == "listed" else 3


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="groundwater",
        description="The Groundwater Investigation Toolkit from the command line.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("recompute", help="rebuild a saved project's analyses")
    p.add_argument("project", help="a project file saved by the app (.yaml)")
    p.add_argument("--json", help="write the headline results to this JSON file")
    p.add_argument("--sample-root", help="folder holding the bundled sample workbooks, "
                   "for a project that references one")
    p.add_argument("--tmp-dir", default=".", help="where saved sources are unpacked")
    p.set_defaults(func=cmd_recompute)

    p = sub.add_parser("portfolio", help="pool saved project files")
    p.add_argument("files", nargs="+", help="project files (.yaml or .gwt.json)")
    p.add_argument("--csv", help="write the comparison table here")
    p.add_argument("--map", help="write a status map (PNG) here")
    p.set_defaults(func=cmd_portfolio)

    p = sub.add_parser("templates", help="write the field templates")
    p.add_argument("folder")
    p.set_defaults(func=cmd_templates)

    p = sub.add_parser("extract", help="read a text-layer PDF field sheet")
    p.add_argument("file")
    p.add_argument("--out", help="folder for the review workbook (default: beside the PDF)")
    p.set_defaults(func=cmd_extract)

    p = sub.add_parser("bundle", help="put one borehole's evidence into one archive (.zip)")
    p.add_argument("out", help="the bundle to write (.zip)")
    p.add_argument("--folder", help="a project folder as the toolkit writes one: its raw/, "
                   "processed/ tables, figures/ and reports/ go in")
    p.add_argument("--raw", action="append", nargs=2, metavar=("ROLE", "FILE"),
                   help="a source file as it was uploaded, and what it is (ves, drilling, pumping, "
                        "quality, ipi2win, photo, project); may be given more than once")
    p.add_argument("--table", action="append", help="a processed table (CSV)")
    p.add_argument("--figure", action="append", help="a figure; without --folder the documents' "
                   "own are taken out of them as well")
    p.add_argument("--report", action="append", help="a document the toolkit issued (.docx)")
    p.add_argument("--signature", action="append", help="a signature file (none are made yet)")
    p.add_argument("--project", action="append",
                   help="a saved project file whose issue records the bundle keeps "
                        "(.yaml or .gwt.json; may be given more than once)")
    p.add_argument("--title", help="what the bundle is about (default: the folder's community)")
    p.add_argument("--borehole", help="the borehole's identifier, where it has one")
    p.add_argument("--date", help="the day the bundle is made, YYYY-MM-DD (default: none)")
    p.set_defaults(func=cmd_bundle)

    p = sub.add_parser("verify", help="check a document (.docx) or an evidence bundle (.zip)")
    p.add_argument("file", nargs="?", help="the document or bundle to check")
    p.add_argument("--project", action="append",
                   help="a saved project file whose issue records to check it against "
                        "(.yaml or .gwt.json; may be given more than once)")
    p.add_argument("--code", help="look a code read off a cover up in the project files instead")
    p.set_defaults(func=cmd_verify)

    p = sub.add_parser("translation", help="check a translation of the community-facing text")
    p.add_argument("code", nargs="?", help="the language's code, as its folder is named "
                   "(default: every translation)")
    p.add_argument("--folder", help="a folder of translations to read, one to a subfolder "
                   "(default: the ones the package bundles)")
    p.set_defaults(func=cmd_translation)

    p = sub.add_parser("signature", help="check a signed statement (a sign-off or an override)")
    p.add_argument("file", help="the signed statement's file")
    p.add_argument("--members", help="the organisation's file of its members' keys, to say "
                   "whose key signed it")
    p.set_defaults(func=cmd_signature)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":  # pragma: no cover - exercised through __main__
    sys.exit(main())
