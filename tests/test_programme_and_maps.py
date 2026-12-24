"""Programme costing, regional maps, daily log template and the
metres reconciliation check."""

from __future__ import annotations

import numpy as np
import pytest
from openpyxl import load_workbook

from groundwater.costing import (
    CostingInputs,
    estimate_borehole_cost,
    estimate_programme_cost,
    plot_programme_gantt,
)
from groundwater.ingestion.templates import (
    write_all_templates,
    write_daily_log_template,
)
from groundwater.mapping import (
    load_admin,
    load_geology,
    load_hydrogeology,
    plot_admin_map,
    plot_geological_map,
    plot_hydrogeology_map,
)
from groundwater.models import SiteMetadata
from groundwater.reporting.context import context_map_figures
from groundwater.supervision import metres_reconciliation_check


# ---------------------------------------------------------------------------
# Programme costing
# ---------------------------------------------------------------------------

def _per_well() -> CostingInputs:
    return CostingInputs(total_depth_m=60, mobilisation_distance_km=150)


def test_programme_attempts_and_rollup():
    programme = estimate_programme_cost(
        _per_well(), 10, inter_site_distance_km=20, success_rate_percent=80
    )
    assert programme.n_attempted == 13  # ceil(10 / 0.8)
    well = programme.well_estimate
    # dry attempts cost less than complete wells
    assert 0 < programme.dry_attempt_cost_usd < well.direct_cost_usd
    expected_direct = (
        10 * well.direct_cost_usd
        + 3 * programme.dry_attempt_cost_usd
        + programme.transport_cost_usd
    )
    assert programme.direct_cost_usd == pytest.approx(expected_direct)
    assert programme.price_per_successful_well_usd == pytest.approx(
        programme.price_with_vat_usd / 10
    )


@pytest.mark.parametrize(
    "required,success,attempts",
    [
        (21, 35.0, 60),   # 60.000000000000007 in binary floating point
        (7, 5.6, 125),
        (14, 2.8, 500),
        (20, 35.0, 58),   # a genuine fraction still rounds up
        (10, 70.0, 15),
        (10, 100.0, 10),
    ],
)
def test_exact_attempt_counts_do_not_gain_a_phantom_dry_hole(
    required, success, attempts
):
    """21 wells at a 35 percent siting success rate is exactly 60 attempts.

    The division lands just above 60 in binary floating point, and ceil()
    then budgeted a 61st attempt - a whole dry borehole's drilling cost
    added to the programme.
    """
    programme = estimate_programme_cost(
        _per_well(), required, success_rate_percent=success
    )
    assert programme.n_attempted == attempts


def test_programme_transport_charged_once():
    """The package shares one mobilisation instead of one per well."""
    single = estimate_borehole_cost(_per_well())
    programme = estimate_programme_cost(
        _per_well(), 5, inter_site_distance_km=10, success_rate_percent=100
    )
    per_well_price = programme.price_with_vat_usd / 5
    assert per_well_price < single.price_usd
    # transport: 2 x 150 km base plus 4 moves of 10 km at the km rate
    km_rate = programme.transport_cost_usd / (2 * 150 + 4 * 10)
    assert km_rate > 0
    # the per-well estimate inside the programme carries no base transport
    assert programme.well_estimate.inputs.mobilisation_distance_km == 0


def test_programme_input_validation():
    with pytest.raises(ValueError):
        estimate_programme_cost(_per_well(), 0)
    with pytest.raises(ValueError):
        estimate_programme_cost(_per_well(), 5, success_rate_percent=0)


def test_programme_gantt(tmp_path):
    programme = estimate_programme_cost(_per_well(), 5)
    out = plot_programme_gantt(programme, tmp_path / "gantt.png")
    assert out.stat().st_size > 10_000


# ---------------------------------------------------------------------------
# Regional maps
# ---------------------------------------------------------------------------

def test_geology_layer_is_real_usgs_data():
    units = load_geology()
    assert len(units) >= 50
    codes = {u.glg for u in units}
    # the USGS units present in the Sierra Leone window
    assert {"pCm", "Qe", "Mi"} <= codes
    for unit in units:
        assert unit.color.startswith("#")
        ring = unit.ring
        assert ring.shape[1] == 2
        assert np.allclose(ring[0], ring[-1])  # closed
        assert (ring[:, 0] > -13.6).all() and (ring[:, 0] < -10.0).all()
        assert (ring[:, 1] > 6.6).all() and (ring[:, 1] < 10.2).all()


def test_hydrogeology_layer_is_bgs_data():
    units = load_hydrogeology()
    codes = {u.glg for u in units}
    assert {"B-L", "U-M/H", "CSF-L/M", "I-L"} <= codes
    labels = {u.unit for u in units}
    assert any("productivity" in label for label in labels)


def test_admin_layer_is_the_sixteen_districts_of_today():
    outline, districts = load_admin()
    assert outline.level == "ADM0" and outline.rings
    names = {d.name for d in districts}
    assert {"Bombali", "Bo", "Kambia", "Kenema", "Karene", "Falaba"} <= names
    assert len(districts) == 16
    # district label points fall inside the country's bounding box
    for district in districts:
        lon, lat = district.label_point
        assert -13.6 < lon < -10.0 and 6.6 < lat < 10.1


def test_district_detection_from_coordinates():
    from groundwater.mapping import district_of

    assert district_of(9.03, -11.93) == "Bombali"
    assert district_of(8.47, -13.23) == "Western Area Urban"
    assert district_of(7.9, -11.2) == "Kenema"
    assert district_of(7.2, -13.4) == ""  # offshore


def test_maps_render(tmp_path):
    site = SiteMetadata(
        community="Kuntolo", district="Bombali",
        easting=178000, northing=1000000, utm_zone=29,
    )
    for name, fig_path in (
        ("national", plot_geological_map(site, path=tmp_path / "geo.png")),
        ("local", plot_geological_map(site, path=tmp_path / "geo_local.png",
                                      radius_km=40)),
        ("hydro", plot_hydrogeology_map(site, path=tmp_path / "hydro.png")),
        ("admin", plot_admin_map(site, path=tmp_path / "admin.png")),
    ):
        assert fig_path.stat().st_size > 30_000, name


def test_maps_render_without_site(tmp_path):
    plot_geological_map(None, path=tmp_path / "geo.png")
    plot_hydrogeology_map(None, path=tmp_path / "hydro.png")
    plot_admin_map(None, path=tmp_path / "admin.png")
    for name in ("geo.png", "hydro.png", "admin.png"):
        assert (tmp_path / name).exists()


def test_context_maps_for_reports(tmp_path):
    nowhere = SiteMetadata(community="X")
    assert context_map_figures(nowhere, tmp_path) == {}
    site = SiteMetadata(community="Kuntolo", district="Bombali",
                        easting=178000, northing=1000000, utm_zone=29)
    maps = context_map_figures(site, tmp_path)
    assert set(maps) == {"study_area", "admin", "geology", "hydrogeology"}
    assert all(p.exists() for p in maps.values())


def test_context_maps_fall_back_to_the_recorded_area(tmp_path):
    """A site with no GPS fix still gets a map: of its district."""
    from groundwater.mapping import area_window

    site = SiteMetadata(community="Kuntoloh", district="Port Loko")
    window = area_window(site)
    assert window is not None
    assert window.exact is False
    assert window.label == "Port Loko district"

    maps = context_map_figures(site, tmp_path)
    assert set(maps) == {"study_area", "admin", "geology", "hydrogeology"}
    assert all(p.exists() for p in maps.values())


def test_area_maps_reach_every_report_kind(tmp_path):
    """Every builder puts a map of the area in front of its numbers."""
    from docx import Document

    from groundwater.reporting.context import add_area_section
    from groundwater.reporting.docx_utils import ReportBuilder

    site = SiteMetadata(community="Kuntoloh", district="Port Loko")
    rb = ReportBuilder(None, title="T")
    maps = add_area_section(rb, site, tmp_path)
    assert set(maps) == {"study_area", "admin"}
    out = tmp_path / "area.docx"
    rb.save(out)
    doc = Document(out)
    # the study area at a readable scale, then the national locator. The
    # aquifer and geological settings only come with detail=True.
    assert len(doc.inline_shapes) == 2
    text = "\n".join(p.text for p in doc.paragraphs)
    assert "Port Loko district" in text
    assert "No GPS position" in text

    detailed = ReportBuilder(None, title="T")
    maps = add_area_section(detailed, site, tmp_path, detail=True)
    assert set(maps) == {"study_area", "admin", "geology", "hydrogeology"}
    detailed_out = tmp_path / "area_detail.docx"
    detailed.save(detailed_out)
    assert len(Document(detailed_out).inline_shapes) == 4


def test_the_study_area_caption_names_the_inset_only_where_there_is_one(tmp_path, monkeypatch):
    """The inset is left out where points lie in every corner of the map, and
    the caption went on saying that the country was shown in it."""
    from docx import Document
    from PIL import Image

    from groundwater.reporting import context
    from groundwater.reporting.docx_utils import ReportBuilder

    picture, captions = tmp_path / "map.png", []
    Image.new("RGB", (40, 30), "white").save(picture)
    for inset in (True, False):
        def maps(*_args, drawn, inset=inset, **_kwargs):
            drawn["inset"] = inset
            return {"study_area": picture, "admin": picture}

        monkeypatch.setattr(context, "context_map_figures", maps)
        rb = ReportBuilder(None, title="T")
        context.add_area_section(rb, SiteMetadata(community="Kuntoloh", district="Port Loko"), tmp_path)
        rb.save(tmp_path / "area.docx")
        captions.append(next(p.text for p in Document(tmp_path / "area.docx").paragraphs
                             if "Study area at" in p.text))
    assert "Port Loko district, with its location in Sierra Leone inset. " in captions[0]
    assert "inset" not in captions[1] and "Study area at Port Loko district. " in captions[1]


def test_handover_report_embeds_location_map(tmp_path):
    from groundwater.reporting.handover import (
        HandoverReportInputs,
        build_handover_report,
    )

    site = SiteMetadata(community="Kuntolo", district="Bombali",
                        easting=178000, northing=1000000, utm_zone=29)
    report = build_handover_report(
        HandoverReportInputs(site=site, figures_dir=tmp_path),
        tmp_path / "handover.docx",
    )
    assert list(tmp_path.glob("admin_map_*.png")), "location map not generated"
    assert report.stat().st_size > 100_000  # maps embedded


def test_context_maps_not_reused_across_sites(tmp_path):
    """Changing the coordinates must produce fresh maps, not reuse the
    previous site's figures."""
    site_a = SiteMetadata(community="A", easting=178000, northing=1000000,
                          utm_zone=29)
    site_b = SiteMetadata(community="B", easting=230000, northing=900000,
                          utm_zone=28)
    maps_a = context_map_figures(site_a, tmp_path)
    maps_b = context_map_figures(site_b, tmp_path)
    assert maps_a["admin"] != maps_b["admin"]
    assert maps_a["admin"].exists() and maps_b["admin"].exists()


def test_the_reports_of_a_project_share_its_maps(tmp_path, monkeypatch):
    """Every report drew the same maps again, at a second or more each. They
    are drawn once, and again when anything that they are drawn from changes."""
    from dataclasses import replace

    from groundwater.config import HouseStyle
    from groundwater.reporting import context

    drawn_now = []

    def counted(kind):
        def plot(site, *, path, drawn=None, **how):
            drawn_now.append(kind)
            path.write_text(f"{kind} {site.district} {how}")
            if drawn is not None:
                drawn["inset"] = bool(how["points"])
        return plot

    for kind in ("study_area", "admin", "geological", "hydrogeology"):
        monkeypatch.setattr(context, f"plot_{kind}_map", counted(kind))
    site = SiteMetadata(community="Kuntoloh", district="Port Loko")
    first = {"site": site, "style": HouseStyle(), "points": [{"lat": 8.7, "lon": -12.8, "kind": "VES point"}]}

    def draw(folder, detail=False, **changed):
        """What had to be drawn, and what is in the files."""
        drawn_now.clear()
        told: dict[str, bool] = {}
        maps = context_map_figures(**{**first, **changed}, figures_dir=tmp_path / folder,
                                   drawn=told, detail=detail)
        assert told == {"inset": bool({**first, **changed}["points"])}
        return list(drawn_now), {kind: path.read_text() for kind, path in maps.items()}

    # by a caller that does not ask what is on them, for one that does
    context_map_figures(**first, figures_dir=tmp_path / "one", detail=False)
    assert drawn_now == ["study_area", "admin"]
    drew, maps = draw("one")
    assert drew == []
    # a report with the geology as well has two more, and the first two as they were
    drew, more = draw("two", detail=True)
    assert drew == ["geological", "hydrogeology"] and maps.items() < more.items()
    assert draw("two") == ([], maps)
    # a file that is there already is not what is used
    for path in (tmp_path / "one").iterdir():
        path.write_text("an earlier run's")
    assert draw("one") == ([], maps)
    # another point, site or style is another map
    assert draw("one", points=[])[0] == ["study_area"]
    assert draw("one", site=replace(site, district="Kambia"))[0] == ["study_area", "admin"]
    assert draw("one", style=HouseStyle(figure_dpi=99))[0] == ["study_area", "admin"]
    # and no more are kept than a project or two has
    assert len(context._DRAWN) <= context._MAPS_KEPT


# ---------------------------------------------------------------------------
# Daily log template and reconciliation
# ---------------------------------------------------------------------------

def test_daily_log_template(tmp_path):
    path = write_daily_log_template(tmp_path / "daily.xlsx")
    ws = load_workbook(path).active
    assert ws["A1"].value == "DRILLER'S DAILY REPORT"
    text = " ".join(str(c.value) for row in ws.iter_rows() for c in row if c.value)
    for needed in ("Record taker", "Metres drilled today",
                   "Rig operator signature", "Supervisor signature"):
        assert needed in text


def test_all_templates_include_daily_log(tmp_path):
    paths = write_all_templates(tmp_path)
    names = {p.name for p in paths}
    assert "template_daily_drilling_report.xlsx" in names
    assert len(paths) == 5


def test_metres_reconciliation_boundaries():
    assert metres_reconciliation_check(60, 63).passed is True  # within 3 m
    over = metres_reconciliation_check(60, 64)
    assert over.passed is False and "withhold" in over.message
    under = metres_reconciliation_check(60, 50)
    assert under.passed is True and "covers all completed work" in under.message


def test_a_report_never_writes_figures_outside_the_directory_it_was_given(tmp_path,
                                                                         monkeypatch):
    """No builder may drop a PNG into the process working directory.

    The figures directory used to default to ``Path(".")``, so a report built
    without one scattered maps and charts wherever the process happened to be
    running - which is how three location maps ended up committed at the root
    of this repository.
    """
    from groundwater.costing import CostingInputs, estimate_borehole_cost
    from groundwater.reporting.costing import CostReportInputs, build_cost_report
    from groundwater.reporting.supervision import (
        SupervisionReportInputs,
        build_supervision_report,
    )
    from groundwater.supervision.checklists import (
        evaluate_checklist,
        load_checklists,
    )

    cwd = tmp_path / "cwd"
    cwd.mkdir()
    monkeypatch.chdir(cwd)
    out = tmp_path / "out"
    out.mkdir()

    site = SiteMetadata(community="Kuntolo", district="Bombali")
    items = load_checklists()
    build_supervision_report(
        SupervisionReportInputs(site=site, items=items, responses={},
                                assessment=evaluate_checklist(items, {})),
        out / "supervision.docx",
    )
    build_cost_report(
        CostReportInputs(
            estimate=estimate_borehole_cost(CostingInputs(total_depth_m=60)),
            site=site,
        ),
        out / "cost.docx",
    )

    assert list(cwd.iterdir()) == [], (
        "a report wrote into the working directory: "
        + ", ".join(p.name for p in cwd.iterdir())
    )
    assert (out / "supervision.docx").exists()
    assert any(p.suffix == ".png" for p in out.iterdir())


def test_every_district_the_app_offers_can_be_placed():
    """A district in the sidebar that resolves to nothing is a dead end.

    Karene and Falaba were created in 2017 and the boundaries the toolkit
    used to carry were older, so a site in either once resolved to no area at
    all - no context map on the report, and an export that told the user to
    enter a district they had already entered.
    """
    import csv
    import io
    from importlib import resources

    from groundwater.mapping import area_window

    text = (resources.files("groundwater") / "data" / "sl_districts.csv").read_text(
        encoding="utf-8"
    )
    districts = [row["district"] for row in csv.DictReader(io.StringIO(text))]
    assert len(districts) == 16, "Sierra Leone has sixteen districts"

    unplaceable = []
    for district in districts:
        window = area_window(SiteMetadata(community="X", district=district))
        if window is None:
            unplaceable.append(district)
        else:
            assert window.label == f"{district} district"
            assert window.exact is False
            # inside the country, roughly: 13.4W-10.2W, 6.8N-10.1N
            assert -13.5 < window.lon < -10.1, (district, window.lon)
            assert 6.7 < window.lat < 10.2, (district, window.lat)
            assert 10.0 < window.radius_km < 200.0, (district, window.radius_km)
    assert not unplaceable, f"districts with nowhere to put them: {unplaceable}"


def test_a_district_nobody_recognises_is_still_nothing():
    """The lookup must not invent an area for a typo."""
    from groundwater.mapping import area_window

    assert area_window(SiteMetadata(community="X", district="Atlantis")) is None
