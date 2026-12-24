"""District water-coverage gap: point assignment, ranking, and the map."""

import math

import numpy as np

from groundwater.coverage import (
    ChiefdomPoly,
    chiefdom_coverage_rows,
    chiefdom_of_point,
    chiefdom_population,
    count_points_by_chiefdom,
    count_points_by_district,
    coverage_rows,
    coverage_stats,
    choropleth_values,
    district_of_point,
    expand_district_values,
    load_census_crosswalk,
    load_chiefdom_district,
    load_chiefdom_polys,
    load_district_population,
)
from groundwater.waterpoints import WaterPoint, parse_wpdx_csv


def _square(name, x0):
    ring = np.array([[x0, 0.0], [x0, 1.0], [x0 + 1, 1.0], [x0 + 1, 0.0], [x0, 0.0]])
    return ChiefdomPoly(name=name, rings=[ring],
                        bboxes=[(x0, 0.0, x0 + 1, 1.0)])


def _wp(lat, lon, functional):
    return WaterPoint(row_id="", lat=lat, lon=lon, functional=functional,
                      status="", source="Borehole", technology="", install_year=None,
                      adm2="")


_POLYS = [_square("A", 0.0), _square("B", 1.0)]
_CROSS = {"A": "Dist1", "B": "Dist2"}
_POP = {"Dist1": 1000.0, "Dist2": 2000.0, "Dist3": 500.0}  # Dist3 has no polygon


# --- pure counting / assignment -------------------------------------------

def test_district_of_point_and_unassigned():
    assert district_of_point(0.5, 0.5, _POLYS, _CROSS) == "Dist1"
    assert district_of_point(0.5, 1.5, _POLYS, _CROSS) == "Dist2"
    assert district_of_point(9.0, 9.0, _POLYS, _CROSS) == ""  # outside every poly


def test_count_points_by_district():
    points = [
        _wp(0.5, 0.5, True), _wp(0.2, 0.2, False),   # both in A/Dist1
        _wp(0.5, 1.5, True),                          # in B/Dist2
        _wp(9.0, 9.0, True),                          # outside -> unassigned
    ]
    counts, unassigned = count_points_by_district(points, _POLYS, _CROSS)
    assert counts["Dist1"] == {"total": 2, "functional": 1}
    assert counts["Dist2"] == {"total": 1, "functional": 1}
    assert len(unassigned) == 1  # never silently dropped


# --- ranking / stats -------------------------------------------------------

def test_coverage_rows_rank_worst_first():
    counts = {"Dist1": {"total": 2, "functional": 1},
              "Dist2": {"total": 1, "functional": 1}}  # Dist3 has no points
    rows = coverage_rows(_POP, counts)
    by = {r.district: r for r in rows}
    # Dist3 has no functional source -> undefined need -> ranked worst (1)
    assert by["Dist3"].people_per_point is None
    assert by["Dist3"].rank == 1
    # then by descending people-per-point: Dist2 (2000) worse than Dist1 (1000)
    assert by["Dist2"].people_per_point == 2000.0 and by["Dist2"].rank == 2
    assert by["Dist1"].people_per_point == 1000.0 and by["Dist1"].rank == 3


def test_choropleth_values_uses_inf_for_no_source():
    rows = coverage_rows(_POP, {"Dist1": {"total": 1, "functional": 1}})
    vals = choropleth_values(rows)
    assert vals["Dist1"] == 1000.0
    assert math.isinf(vals["Dist3"])  # no functional source -> sentinel


def test_coverage_stats():
    rows = coverage_rows(_POP, {"Dist1": {"total": 2, "functional": 1},
                                "Dist2": {"total": 1, "functional": 1}})
    stats = coverage_stats(rows)
    assert stats["n_areas"] == 3
    assert stats["worst_area"] == "Dist3"  # no source, ranked first
    assert stats["n_no_source"] == 1
    # the "Highest need" KPI shows the worst *finite* ratio, not the no-source
    assert stats["worst_served_area"] == "Dist2"
    assert stats["worst_served_people_per_point"] == 2000.0
    # national = total population / total functional points = 3500 / 2
    assert stats["national_people_per_point"] == 1750.0


def test_no_source_ties_broken_by_population():
    pop = {"Big": 100000.0, "Small": 1000.0}
    rows = coverage_rows(pop, {})  # neither has functional points
    assert [r.district for r in rows] == ["Big", "Small"]  # bigger unmet need first


# --- CSV upload path (offline) --------------------------------------------

def test_parse_wpdx_csv_matches_json_shape():
    csv_text = (
        "lat_deg,lon_deg,status_clean,water_source_clean,water_tech_clean\n"
        "8.48,-13.23,Functional,Borehole,Hand Pump\n"
        "8.49,-13.24,Non-Functional,Borehole,Hand Pump\n"
    )
    points = parse_wpdx_csv(csv_text)
    assert len(points) == 2
    assert points[0].functional is True and points[1].functional is False


# --- real bundled data -----------------------------------------------------

def test_bundled_population_matches_census_total():
    pop = load_district_population()
    assert len(pop) == 16
    assert round(sum(pop.values())) == 7_092_113  # official 2015 census total


def test_bundled_crosswalk_covers_all_chiefdoms():
    cross = load_chiefdom_district()
    pop = load_district_population()
    assert len(cross) == 209
    # every chiefdom maps to a district that exists in the population table
    assert set(cross.values()) == set(pop)
    # two names are each two chiefdoms in two districts, and are kept apart
    assert cross["Koya (Kenema)"] == "Kenema"
    assert cross["Koya (Port Loko)"] == "Port Loko"
    assert cross["Gbanti (Bombali)"] == "Bombali"
    assert cross["Gbanti (Karene)"] == "Karene"


def test_real_points_assign_to_expected_districts():
    polys = load_chiefdom_polys()
    cross = load_chiefdom_district()
    # Freetown, Makeni, Kenema fall in their current districts
    assert district_of_point(8.4657, -13.2317, polys, cross) == "Western Area Urban"
    assert district_of_point(8.8817, -12.0442, polys, cross) == "Bombali"
    assert district_of_point(7.8767, -11.1875, polys, cross) == "Kenema"


def test_coverage_choropleth_renders_district_and_chiefdom(tmp_path):
    from groundwater.mapping import plot_coverage_choropleth

    cross = load_chiefdom_district()
    district_values = {"Kenema": 5000.0, "Karene": math.inf, "Bo": 3000.0}
    out = plot_coverage_choropleth(
        expand_district_values(district_values, cross),
        path=tmp_path / "district.png", group_labels=cross,
    )
    assert out.exists() and out.stat().st_size > 0
    # chiefdom mode: values keyed by chiefdom, no group labels
    chiefdom_values = {"Nongowa": 6000.0, "Kakua": math.inf}
    out2 = plot_coverage_choropleth(chiefdom_values, path=tmp_path / "chiefdom.png")
    assert out2.exists() and out2.stat().st_size > 0


def test_a_chiefdom_inside_another_shows_its_own_colour():
    """Nongowa surrounds Kenema City and was filled whole, over the city, so
    a reader took the class of the one for the other's."""
    import matplotlib.pyplot as plt
    from matplotlib.path import Path as MplPath

    from groundwater.coverage import load_service_classes, service_class_of
    from groundwater.mapping import plot_coverage_choropleth
    from groundwater.mapping.regional import chiefdom_of

    lat, lon = 7.8767, -11.1875
    assert chiefdom_of(lat, lon)[0] == "Kenema City"
    fig = plot_coverage_choropleth({"Kenema City": math.inf, "Nongowa": 100.0})

    def covers(patch) -> bool:
        # the outline and then its holes: contains_point alone ignores them
        rings = patch.get_path().to_polygons(closed_only=True)
        return (MplPath(rings[0]).contains_point((lon, lat))
                and not any(MplPath(r).contains_point((lon, lat)) for r in rings[1:]))

    fills = [p.get_facecolor() for p in fig.axes[0].patches if p.get_zorder() == 2 and covers(p)]
    plt.close(fig)
    import matplotlib.colors as mcolors

    worst = service_class_of(math.inf, load_service_classes()).colour
    assert fills == [mcolors.to_rgba(worst)]


# --- chiefdom-level coverage ----------------------------------------------

def test_bundled_chiefdom_population_conserves_districts():
    population, members = chiefdom_population()
    pop = load_district_population()
    cross = load_chiefdom_district()
    # every chiefdom the census counts has a population, and the national total
    # is the census total. The two it does not count are the pieces of ground
    # still filed under a chiefdom that was divided in 2017.
    assert len(population) == 207
    assert set(cross) - set(population) == {"Bureh Kasseh Maconteh", "Gbendembu Ngowahun"}
    assert all(v > 0 for v in population.values())
    assert round(sum(population.values())) == 7_092_113
    # aggregating polygon populations by district reproduces each district total
    by_district = {}
    for chiefdom, value in population.items():
        by_district[cross[chiefdom]] = by_district.get(cross[chiefdom], 0) + value
    for district, total in pop.items():
        assert round(by_district[district]) == round(total), district
    # the census counts Port Loko City, which has no polygon: it lies in Maforki
    assert members["Maforki"] == ["Maforki", "Port Loko City"]
    assert all(len(rows) == 1 for name, rows in members.items() if name != "Maforki")


def test_census_crosswalk_keys_by_district_and_chiefdom():
    xwalk = load_census_crosswalk()
    # duplicate names across districts are kept distinct
    assert xwalk[("Kenema", "Koya")] != xwalk[("Port Loko", "Koya")]


def test_hand_edited_crosswalk_tolerates_whitespace(tmp_path):
    # the crosswalk is user-editable; a stray space in a hand edit must not
    # break the (district, chiefdom) join.
    from importlib import resources

    src = (resources.files("groundwater") / "data"
           / "sl_census_crosswalk.csv").read_text(encoding="utf-8")
    edited = src.replace("Kenema,Koya,Koya (Kenema)", "Kenema, Koya , Koya (Kenema)")
    assert edited != src
    path = tmp_path / "edited.csv"
    path.write_text(edited)
    population, _ = chiefdom_population(crosswalk_path=path)
    assert len(population) == 207
    assert round(sum(population.values())) == 7_092_113


def test_chiefdom_point_counts_and_ranking():
    # two chiefdoms, points placed by chiefdom
    polys = [_square("Kakua", 0.0), _square("Nongowa", 1.0)]
    cross = {"Kakua": "Bo", "Nongowa": "Kenema"}
    pop = {"Kakua": 30000.0, "Nongowa": 10000.0}
    points = [_wp(0.5, 0.5, True), _wp(0.5, 1.5, True), _wp(9, 9, True)]
    counts, unassigned = count_points_by_chiefdom(points, polys)
    assert counts["Kakua"] == {"total": 1, "functional": 1}
    assert len(unassigned) == 1
    rows = chiefdom_coverage_rows(pop, counts, cross)
    # Kakua 30000/1 worse than Nongowa 10000/1
    assert rows[0].chiefdom == "Kakua" and rows[0].district == "Bo"
    assert rows[0].rank == 1


#: A point on each of the two pieces of ground the boundary file still names
#: after a chiefdom divided in 2017, with the district it lies in; then one in
#: Makeni Town and one at sea.
_ON_THE_PIECES = [(8.8568, -12.8662, "Port Loko"), (9.0536, -12.1705, "Bombali")]
_PLACED, _AT_SEA = (8.8817, -12.0442, "Bombali"), (8.0, -14.0, "")

_JS_BY_CHIEFDOM = r"""
import { readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
const sandbox = { console };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['support.js', 'gwt-data.js', 'gwt-geo.js', 'gwt-core.js']) {
  vm.runInContext(readFileSync(process.argv[2] + '/' + f, 'utf8'), sandbox, { filename: f });
}
const C = sandbox.GWT.core;
const polys = C.loadPolygons();
const points = JSON.parse(process.argv[3]).map(([lat, lon]) => ({ lat, lon, functional: true }));
const has = C.chiefdomPopulation().population;
const lats = (list) => list.map((wp) => wp.lat);
const counted = C.countPointsByChiefdom(points, polys, has);
const grouped = C.groupPointsByChiefdom(points, polys, has);
const districts = C.countPointsByDistrict(points, polys, C.loadChiefdomDistrict());
writeFileSync(process.argv[4], JSON.stringify({
  names: [Object.keys(counted.counts), Object.keys(grouped.grouped)],
  left: [lats(counted.unassigned), lats(grouped.unassigned), lats(districts.unassigned)],
  districts: Object.fromEntries(Object.entries(districts.counts).map(([k, v]) => [k, v.total])),
}));
"""


def test_a_point_in_no_chiefdom_of_today_is_said_to_be_unplaced(tmp_path):
    """The ranking by chiefdom has a row for each chiefdom the census counts,
    and it counts nobody under the names of the two undivided pieces. A water
    point there was grouped under such a name: it was in no row and not among
    the points the page says it left out. By district it has a row like any
    other. Both engines."""
    import json
    import shutil
    import subprocess
    from pathlib import Path

    import pytest

    from groundwater.coverage import group_points_by_chiefdom

    everywhere = [*_ON_THE_PIECES, _PLACED, _AT_SEA]
    points = [_wp(lat, lon, True) for lat, lon, _ in everywhere]
    polys, population = load_chiefdom_polys(), chiefdom_population()[0]
    left_by_chiefdom = [8.8568, 9.0536, 8.0]

    counts, unassigned = count_points_by_chiefdom(points, polys, population)
    assert list(counts) == ["Makeni Town"]
    assert [wp.lat for wp in unassigned] == left_by_chiefdom
    grouped, unassigned = group_points_by_chiefdom(points, polys, population)
    assert list(grouped) == ["Makeni Town"]
    assert [wp.lat for wp in unassigned] == left_by_chiefdom
    # every point is in a row of the ranking or among those left out of it
    rows = chiefdom_coverage_rows(population, counts, load_chiefdom_district())
    assert sum(row.water_points for row in rows) + len(unassigned) == len(points)

    by_district, unassigned = count_points_by_district(points, polys, load_chiefdom_district())
    assert {name: c["total"] for name, c in by_district.items()} == {"Port Loko": 1, "Bombali": 2}
    assert [wp.lat for wp in unassigned] == [8.0]

    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed; run `node --version` to check")
    driver, out = tmp_path / "driver.mjs", tmp_path / "out.json"
    driver.write_text(_JS_BY_CHIEFDOM, encoding="utf-8")
    result = subprocess.run(
        [node, str(driver), str(Path(__file__).resolve().parents[1] / "docs" / "js"),
         json.dumps(everywhere), str(out)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    js = json.loads(out.read_text(encoding="utf-8"))
    assert js["names"] == [["Makeni Town"], ["Makeni Town"]]
    assert js["left"] == [left_by_chiefdom, left_by_chiefdom, [8.0]]
    assert js["districts"] == {"Port Loko": 1, "Bombali": 2}


def test_the_page_says_what_the_boundary_file_holds():
    """The counts and the areas in the page's sentences are the bundled ones."""
    import re

    from groundwater.text import phrase

    polys, district_of = load_chiefdom_polys(), load_chiefdom_district()
    population, members = chiefdom_population()
    said = phrase("coverage.boundaries")
    assert f"the {len(set(district_of.values()))} districts and {len(polys)} chiefdoms" in said

    said = phrase("coverage.chiefdoms_counted")
    assert f"counts {len(population)} of the {len(polys)}" in said
    assert members["Maforki"] == ["Maforki", "Port Loko City"]
    assert "Port Loko City, which the boundary file does not draw" in said
    assert "in Maforki, the chiefdom it lies in" in said

    def square_km(poly) -> float:
        total = 0.0
        for ring in poly.rings:
            x = ring[:, 0] * 111.320 * np.cos(np.radians(ring[:, 1].mean()))
            y = ring[:, 1] * 110.600
            total += abs(np.sum(x[:-1] * y[1:] - x[1:] * y[:-1])) / 2.0
        return total

    left = {p.name: square_km(p) for p in polys if p.name not in population}
    areas = re.search(r"ground of (\d+) and (\d+) square kilometres that the file still calls "
                      r"(.+?) and (.+?), after", said)
    assert areas and {areas[3]: int(areas[1]), areas[4]: int(areas[2])} == {
        name: round(area) for name, area in left.items()}


def test_chiefdom_of_point_real_data():
    polys = load_chiefdom_polys()
    assert chiefdom_of_point(8.8817, -12.0442, polys) == "Makeni Town"
    assert chiefdom_of_point(8.0, -14.0, polys) == ""  # offshore


def test_the_vectorised_join_agrees_with_the_point_by_point_one():
    """assign_chiefdoms is the same answer as chiefdom_of_point for every
    point, first polygon in file order, enclaves honoured; it exists because
    the per-point walk took ten seconds per rerun on a national pull."""
    import numpy as np

    from groundwater.coverage import (
        assign_chiefdoms,
        chiefdom_of_point,
        counts_from_groups,
        group_points_by_chiefdom,
        load_chiefdom_polys,
    )

    polys = load_chiefdom_polys()
    rng = np.random.default_rng(7)
    lats = rng.uniform(6.9, 10.0, 3000)
    lons = rng.uniform(-13.4, -10.2, 3000)
    points = [_wp(lat, lon, bool(i % 3)) for i, (lat, lon) in enumerate(zip(lats, lons, strict=True))]
    # the Nongowa/Kenema City enclave pair, the case the holes exist for
    points.append(_wp(7.8767, -11.1875, True))
    fast = assign_chiefdoms(points, polys)
    slow = [chiefdom_of_point(wp.lat, wp.lon, polys) for wp in points]
    assert fast == slow
    assert sum(1 for name in fast if name) > 1500
    grouped, unassigned = group_points_by_chiefdom(points, polys)
    counts = counts_from_groups(grouped)
    assert sum(c["total"] for c in counts.values()) + len(unassigned) == len(points)
    assert all(c["functional"] <= c["total"] for c in counts.values())
    assert assign_chiefdoms([], polys) == []


def test_the_service_scale_is_fixed_and_says_what_it_rests_on():
    """Two maps of the same country have to be comparable.

    The choropleth used to be coloured by a ramp stretched to each figure's own
    minimum and maximum, so a chiefdom at 900 people per functional point was
    pale beside a worst case of 40,000 and dark beside a worst case of 1,200 -
    same data, opposite reading. Where the breaks fall is a judgement whichever
    way it is made, so the table carries the basis for each one rather than
    leaving it to be inferred from the colours.
    """
    import math

    from groundwater.coverage import load_service_classes, service_class_of

    classes = load_service_classes()
    bands = [c for c in classes if c.kind == "class"]
    assert len(bands) >= 3
    assert {c.kind for c in classes} >= {"class", "no_source", "no_data"}
    assert all(c.basis for c in classes), "a break with no stated basis"
    assert all(c.colour.startswith("#") for c in classes)

    # the open-ended top band, and nothing above it
    assert bands[-1].max_people_per_point is None
    tops = [c.max_people_per_point for c in bands[:-1]]
    assert tops == sorted(tops), "the bands are out of order"

    # the same figure lands in the same band regardless of anything else
    assert service_class_of(900, classes) is service_class_of(900, classes)
    assert service_class_of(100, classes) is not service_class_of(900, classes)

    # an area with no working source is the worst case, not a missing one
    assert service_class_of(math.inf, classes).kind == "no_source"
    assert service_class_of(None, classes).kind == "no_data"
    assert (service_class_of(math.inf, classes).colour
            != service_class_of(None, classes).colour)


def test_the_choropleth_is_drawn_from_that_scale(tmp_path):
    """The table is only worth having if the figure reads it."""
    from groundwater.mapping import regional

    calls = []
    real = regional.service_class_of

    def spy(value, classes=None):
        calls.append(value)
        return real(value, classes)

    regional.service_class_of = spy
    try:
        regional.plot_coverage_choropleth(
            {"Nongowa": 900.0, "Bargbe": float("inf")},
            path=tmp_path / "cov.png",
        )
    finally:
        regional.service_class_of = real

    assert calls, "the choropleth colours polygons without the shared scale"
    assert 900.0 in calls
