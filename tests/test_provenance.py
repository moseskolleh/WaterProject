"""The bundled datasets are what the provenance record says they are.

`data_provenance.yaml` records where each committed dataset came from, under
what terms, and its SHA-256. The checksum is the part a test can enforce: a
dataset quietly replaced with a different vintage, or an edit that never made
it back to the build script, otherwise shows up only as numbers that changed
for no reason anybody can trace.

The licence fields cannot be verified by a test - that is human work - but
the record has to at least be complete and internally consistent, and every
file it claims to cover has to exist.
"""

from __future__ import annotations

import hashlib
import importlib.util
import re
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parents[1]
RECORD = REPO / "data_provenance.yaml"


@pytest.fixture(scope="module")
def provenance() -> dict:
    return yaml.safe_load(RECORD.read_text(encoding="utf-8"))


def test_the_licence_file_exists_and_names_its_own_scope():
    """MIT declared in pyproject with no LICENSE beside it is not a grant.

    And a blanket "this repository is MIT" would be wrong anyway: the BGS
    hydrogeology layer is CC BY-SA 4.0 and ShareAlike propagates into the two
    published web bundles that embed it.
    """
    text = (REPO / "LICENSE").read_text(encoding="utf-8")
    assert "MIT License" in text
    assert "GeomentAqua" in text
    assert "WITHOUT WARRANTY OF ANY KIND" in text
    assert "CC BY-SA 4.0" in text, "the scope note has to name the copyleft data"
    assert "THIRD_PARTY_NOTICES.md" in text


def test_every_recorded_file_exists_with_the_recorded_checksum(provenance):
    checked = 0
    for dataset in provenance["datasets"]:
        for entry in dataset.get("files") or []:
            path = REPO / entry["path"]
            assert path.is_file(), f"{dataset['id']}: {entry['path']} is missing"
            raw = path.read_bytes()
            assert len(raw) == entry["bytes"], entry["path"]
            assert hashlib.sha256(raw).hexdigest() == entry["sha256"], (
                f"{entry['path']} has changed since the provenance record was "
                "written. If the change is intended, regenerate the record; if "
                "it is not, find out who replaced the dataset."
            )
            checked += 1
    assert checked >= 9, "the record should cover every committed dataset"


def test_every_dataset_states_its_licence_and_its_evidence(provenance):
    """"unverified" is a legitimate answer; silence is not."""
    for dataset in provenance["datasets"]:
        for key in ("id", "name", "source", "licence", "licence_evidence",
                    "attribution", "changes_made"):
            assert dataset.get(key), f"{dataset.get('id')} is missing {key}"


def test_the_copyleft_dataset_is_marked_share_alike(provenance):
    """The one obligation that propagates into the published site."""
    bgs = next(d for d in provenance["datasets"] if d["id"] == "bgs_hydrogeology")
    assert bgs["licence"] == "CC-BY-SA-4.0"
    assert bgs["share_alike"] is True
    assert "docs/js/gwt-geo.js" in bgs["embedded_in"]
    assert "docs/wasm/index.html" in bgs["embedded_in"]


def test_the_committed_geojson_still_declares_its_own_licence():
    """The derived file carries the licence in its own payload.

    That declaration is what tells a downstream user of the published bundle
    that ShareAlike applies to it, so it must survive every rebuild.
    """
    import json

    path = REPO / "src" / "groundwater" / "data" / "sl_hydrogeology_bgs.geojson"
    payload = json.loads(path.read_text(encoding="utf-8"))
    text = json.dumps(payload)
    assert "CC BY-SA 4.0" in text
    assert "British Geological Survey" in text or "BGS" in text


def test_the_reference_documents_are_listed_with_an_honest_status(provenance):
    """No redistribution grant has been established for eight of the nine."""
    documents = provenance["documents"]
    assert len(documents) >= 9
    for entry in documents:
        assert (REPO / entry["path"]).is_file(), entry["path"]
        assert entry.get("licence"), entry["path"]
    unverified = [d for d in documents if d["licence"] == "unverified"]
    assert unverified, "the honest status has not been recorded"


def test_the_notices_file_covers_every_recorded_dataset(provenance):
    notices = (REPO / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    for dataset in provenance["datasets"]:
        # the headline name, not the id, is what a reader looks for
        head = dataset["name"].split(" - ")[0].strip()
        assert head in notices, f"{dataset['id']} is not described in the notices"


def test_every_bundled_table_is_in_the_record(provenance):
    """A table nobody can trace is a number nobody should quote.

    Six of the bundled tables were outside this record, two of them with no
    stated source at all, so a reader had no way to tell the costing figures
    (a practice guide's worked example) from the separation distances
    (field practice written down here and never cited).
    """
    recorded = {
        entry["path"]
        for dataset in provenance["datasets"]
        for entry in dataset["files"]
    }
    bundled = {
        f"src/groundwater/data/{path.name}"
        for path in (REPO / "src" / "groundwater" / "data").glob("*.csv")
    }
    assert bundled, "no bundled tables were found; has the data moved?"
    assert not bundled - recorded, sorted(bundled - recorded)


def test_the_copernicus_notices_in_the_catalogue_match_the_provenance_record_and_the_notices_file(
    provenance,
):
    """The Copernicus notices are written once and repeated word for word.

    The licence (Art. 6) prescribes its notices verbatim: a figure made from a
    modified tile must carry the "produced using" notice and anything shown
    or handed on must carry the liability sentence. Both apps print them from
    the text catalogue, the record keeps them as the evidence, and the
    notices file tells a reader what they are. Credits typed into two places
    have drifted apart before (the WPdx credit reads differently in each
    engine), so the three copies are held to one another here.
    """
    import textwrap

    from groundwater.text import phrase

    record = next(d for d in provenance["datasets"] if d["id"] == "copernicus_dem_glo30")
    notices = " ".join((REPO / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8").split())
    modified = phrase("terrain.credit_copernicus_modified")
    liability = phrase("terrain.copernicus_liability")
    assert modified == " ".join(record["attribution_modified"].split())
    assert liability == " ".join(record["liability_notice"].split())
    for sentence in (modified, liability, " ".join(record["attribution"].split())):
        assert sentence in notices, textwrap.shorten(sentence, 60)
    assert record["files"] == [], "no elevation model may be bundled (PLAN.md step 4.1)"


def _words(path: str) -> str:
    """A text on one line, without the marks at the start of a comment's lines."""
    text = (REPO / path).read_text(encoding="utf-8")
    return " ".join(re.sub(r"(?m)^\s*(#:|#|\*|//)\s?", "", text).split())


def test_the_accuracy_of_the_boundaries_is_the_same_wherever_it_is_said(provenance):
    """The record, the notices and the comments in the engines each had a
    figure of their own for how far the borders are drawn from the release
    (97 m at the worst place, 99.9% or 99 of every 100 kilometres within
    50 m), and none was the bundled file's.

    ``python web/build_basemap.py --raw <directory> --check`` measures the
    file and prints both figures. The record says them, the notices repeat
    its sentence, and a comment refers to the record.
    """
    from groundwater.ingestion.checks import DISTRICT_EDGE_TOLERANCE_M

    record = next(d for d in provenance["datasets"] if d["id"] == "ocha_cod_ab")
    said = " ".join(record["changes_made"].split())
    sentence = re.search(r"([\d.]+)% of the length of the borders is within (\d+) m of the release, "
                         r"and the worst place, on .+?, is (\d+) m off\.", said)
    assert sentence, said
    assert float(sentence[1]) >= 99.5 and float(sentence[2]) == DISTRICT_EDGE_TOLERANCE_M
    assert sentence[0] in _words("THIRD_PARTY_NOTICES.md")
    for path in ("src/groundwater/coverage.py", "src/groundwater/ingestion/checks.py",
                 "web/src/gwt-core/280-coverage-waterpoints.js", "web/build_basemap.py"):
        assert not re.search(r"of every 100 kilometres|\d m at the worst place", _words(path)), path


def test_the_record_counts_the_names_the_build_changes(provenance):
    """It said eighteen names were respelt; two of them are the districts of
    the Western Area, written in full."""
    spec = importlib.util.spec_from_file_location("build_basemap", REPO / "web" / "build_basemap.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)

    from groundwater.coverage import load_chiefdom_district

    districts = set(load_chiefdom_district().values())
    told_apart = [name for name in builder.CHIEFDOM_NAMES.values()
                  if name.endswith(")") and name.split(" (")[1][:-1] in districts]
    assert sorted(told_apart) == ["Gbanti (Bombali)", "Gbanti (Karene)", "Koya (Kenema)", "Koya (Port Loko)"]
    respelt = {16: "Sixteen"}[len(builder.CHIEFDOM_NAMES) - len(told_apart)]
    in_full = {2: "two"}[len(builder.DISTRICT_NAMES)]
    sentence = (f"{respelt} chiefdoms respelt, the {in_full} districts of the Western Area written in "
                "full, and the two pairs of chiefdoms that share a name told apart by their district.")
    record = next(d for d in provenance["datasets"] if d["id"] == "ocha_cod_ab")
    assert sentence in " ".join(record["changes_made"].split())
    assert sentence in _words("THIRD_PARTY_NOTICES.md")


def test_the_licence_of_the_boundaries_is_written_one_way(provenance):
    """CC BY 3.0 IGO, as the licence calls itself. The bundled file and its
    copy in gwt-geo.js say it another way until they are next built."""
    from groundwater.text import phrase

    record = next(d for d in provenance["datasets"] if d["id"] == "ocha_cod_ab")
    assert "CC BY 3.0 IGO" in record["attribution"]
    assert "CC BY 3.0 IGO" in phrase("maps.credit_boundaries")
    texts = [REPO / name for name in ("data_provenance.yaml", "web/build_basemap.py", "docs/user_guide.md")]
    texts += [*REPO.glob("*.md"), *(REPO / "changelog").glob("*.md")]
    texts += [path for folder in ("src/groundwater", "app", "web/src")
              for path in (REPO / folder).rglob("*") if path.suffix in (".py", ".js", ".yaml")]
    for path in texts:
        assert "BY-IGO" not in path.read_text(encoding="utf-8"), path


def test_no_text_says_that_the_relief_holds_no_height():
    """The height tint gives each height a colour, so a rough height can be
    worked back out of the bundled picture, and nine texts said that none
    can. What is true is that it is a picture of about 1 km a cell and no
    elevation model, that nothing is calculated from it, and that it is too
    coarse to site a borehole by. Both apps print one sentence for it."""
    from groundwater.text import phrase

    said = phrase("terrain.relief_picture")
    assert "a coloured picture of about 1 km a cell, not an elevation model" in said
    assert "nothing in the toolkit is calculated from it" in said
    assert "too coarse to site a borehole by" in said
    for path in ("app/views/site_maps.py", "web/src/gwt-app/120-site-terrain.js",
                 "web/src/gwt-app/370-page-about.js"):
        assert "terrain.relief_picture" in _words(path), path

    denied = re.compile(r"no heights? (?:can be read|(?:that )?(?:can|could) be read|in (?:it|them)\b)"
                        r"|holds? no heights?\b", re.IGNORECASE)
    for path in ("data_provenance.yaml", "THIRD_PARTY_NOTICES.md", "CONTRIBUTING.md", "docs/user_guide.md",
                 "web/build_basemap.py", "app/views/site_maps.py", "web/src/gwt-app/120-site-terrain.js",
                 "web/src/gwt-app/370-page-about.js", "src/groundwater/data/text/terrain.yaml"):
        assert not denied.search(_words(path)), (path, denied.search(_words(path)))
    assert "calculate anything from it" in _words("CONTRIBUTING.md")
