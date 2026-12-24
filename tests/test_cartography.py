"""The regional maps say where things are, at the scale they are drawn.

The scale caveat quoted an 80 km window on maps drawn at 52 km and
135 km; the same USGS polygon was named for the site's district rather
than its own; Guinea and Liberia were painted the same blue as the
Atlantic; graticule ticks past the frame grew every map, and stood up to
90 m from the line their label named; the study area was hard-wired to
80 km across. Under all of it was a coast of straight lines, and no
river, road or town. What they stand on now is held here too.
"""

from __future__ import annotations

from itertools import combinations

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pytest  # noqa: E402

from groundwater.coverage import load_service_classes  # noqa: E402
from groundwater.geo import geographic_to_utm, utm_to_geographic  # noqa: E402
from groundwater.mapping import cartography as carto  # noqa: E402
from groundwater.mapping.regional import (  # noqa: E402
    _home_district,
    _unit_district,
    area_window,
    load_admin,
    load_geology,
    plot_admin_map,
    plot_coverage_choropleth,
    plot_geological_map,
    plot_hydrogeology_map,
    plot_portfolio_map,
    plot_study_area_map,
)
from groundwater.models import SiteMetadata  # noqa: E402
from groundwater.reporting.context import study_area_radius_km  # noqa: E402
from groundwater.text import phrase  # noqa: E402


ROKEL = SiteMetadata(community="Rokel", easting=708958, northing=926355, utm_zone=28)
LONG = ("Saint Augustine Agricultural Secondary School and Community Health Post, "
        "Upper Makonkonde Section")


def _texts(fig) -> str:
    return " ".join(t.get_text() for t in fig.findobj(match=matplotlib.text.Text))


def _written(fig) -> set[str]:
    """Each piece of type on a map, its lines joined, and the figure closed."""
    plt.close(fig)
    return {" ".join(t.get_text().split()) for t in fig.findobj(match=matplotlib.text.Text)}


def _site(lat: float, lon: float, name: str, district: str = "") -> SiteMetadata:
    utm = geographic_to_utm(lat, lon)
    return SiteMetadata(community=name, easting=utm.easting, northing=utm.northing, utm_zone=utm.zone,
                        district=district)


def _soundings(pegs, recommended: str = "") -> list[dict]:
    """Overlays of the study area map, from pegs in metres in zone 28."""
    rows = []
    for name, easting, northing in pegs:
        lat, lon = utm_to_geographic(easting, northing, 28)
        rows.append({"lat": lat, "lon": lon, "label": name,
                     "kind": "recommended point" if name == recommended else "VES point"})
    return rows


def _water_points(lat: float, lon: float, count: int, km: float, seed: int) -> list[dict]:
    """Water points spread evenly within so many kilometres of a spot."""
    rng = np.random.default_rng(seed)
    away, turn = km * np.sqrt(rng.random(count)), rng.random(count) * 2 * np.pi
    return [{"lat": lat + y / 111.32, "lon": lon + x / (111.32 * np.cos(np.radians(lat))),
             "kind": "water point"} for x, y in zip(away * np.cos(turn), away * np.sin(turn), strict=True)]


def _names_on(fig, points):
    """Of these points, by label: the box of each name that is written, where
    each marker stands, and the names a leader line ties to their markers. In
    points from the lower left of the page."""
    fig.draw_without_rendering()
    ax, unit = fig.axes[0], 72.0 / fig.dpi
    spots = {p["label"]: ax.transData.transform((p["lon"], p["lat"])) * unit for p in points}
    boxes = {name: text.get_window_extent().extents * unit for text in ax.texts
             if (name := " ".join(text.get_text().split())) in spots}
    lines = [line.get_transform().transform(line.get_xydata()) * unit for line in ax.lines
             if len(line.get_xydata()) == 2]
    tied = {name for name, box in boxes.items()
            if any(np.hypot(*(start - spots[name])) < 9.0 and _off(box, end) < 2.0
                   for start, end in lines)}
    return boxes, spots, tied


def _off(box, spot) -> float:
    """How far a spot is from a box."""
    return float(np.hypot(max(box[0] - spot[0], spot[0] - box[2], 0.0),
                          max(box[1] - spot[1], spot[1] - box[3], 0.0)))


def _over(a, b) -> bool:
    """Whether two boxes share more than the spare room round their letters."""
    return bool(min(a[2], b[2]) - max(a[0], b[0]) > 1.0 and min(a[3], b[3]) - max(a[1], b[1]) > 1.5)


def test_the_caveat_describes_the_window_that_was_drawn():
    """A chiefdom window is the chiefdom's size, whatever radius was asked.

    This used the Port Loko district window, which at 67.8 km is past the
    60 km beyond which no caveat is drawn at all, so the assertion passed on
    its "no caveat" branch without ever reading one. Maforki's window is
    small enough to earn the caveat, and the caveat has to name that window,
    to the kilometre.
    """
    site = SiteMetadata(community="Port Loko", chiefdom="Maforki", district="Port Loko")
    window = area_window(site, 40.0)
    assert window is not None and not window.exact
    assert window.radius_km != 40.0 and window.radius_km <= 60.0
    fig = plot_geological_map(site=site, radius_km=40.0)
    text = " ".join(_texts(fig).split())      # the footnote is wrapped
    plt.close(fig)
    assert f"of this {2 * window.radius_km:.0f} km window" in text
    assert "80 km window" not in text


def test_the_caveat_names_a_window_to_the_kilometre():
    """"this 43.4293 km window" claimed a precision the caveat disowns."""
    from groundwater.mapping.regional import _scale_caveat

    note = _scale_caveat(21.71465, 5_000_000)
    assert "which is 6% of this 43 km window" in note
    assert "43.4" not in note


def test_a_polygon_is_named_for_where_it_is_not_for_the_site():
    """The Freetown Complex is the Freetown Complex on a Kuntolo map too."""
    freetown = next(u for u in load_geology() if u.glg == "Pi")
    assert _unit_district(freetown).startswith("Western Area")
    fig = plot_geological_map(
        site=SiteMetadata(community="Kuntoloh", district="Port Loko",
                          easting=727012, northing=916125, utm_zone=28),
        radius_km=60.0,
    )
    text = " ".join(_texts(fig).split())      # the notes are wrapped
    plt.close(fig)
    assert "Freetown Layered Complex" in text
    assert "Paleozoic Igneous (Pi)" not in text      # the age the crosswalk calls wrong
    # and the Precambrian polygon over the coastal plain says what it spans
    assert "Rokel River Group belt" in text


def test_the_land_across_the_border_is_land():
    """Guinea is ground and the Atlantic is water, and a map can tell which."""
    from groundwater.mapping.basemap import dry_ground

    # fine enough that a river does not fill its whole cell
    lons, lats = np.linspace(-14.0, -9.6, 441), np.linspace(6.4, 10.5, 411)
    land = dry_ground(lons, lats)

    def at(lat: float, lon: float) -> bool:
        return bool(land[abs(lats - lat).argmin(), abs(lons - lon).argmin()])

    assert at(8.0, -11.5) and at(9.5, -11.0)                 # Sierra Leone
    assert at(10.3, -12.5) and at(8.5, -10.0)                # Guinea
    assert at(7.0, -10.5)                                    # Liberia
    assert not at(7.0, -13.0) and not at(8.0, -13.6)         # the Atlantic


def test_an_estuary_is_not_dry_ground():
    """An elevation model gives the Sierra Leone River a metre or two of
    height, and the topographic map drew it as a plain with contours."""
    from groundwater.mapping.basemap import dry_ground

    lons, lats = np.linspace(-13.30, -13.05, 126), np.linspace(8.42, 8.62, 101)
    land = dry_ground(lons, lats)

    def at(lat: float, lon: float) -> bool:
        return bool(land[abs(lats - lat).argmin(), abs(lons - lon).argmin()])

    assert not at(8.52, -13.17)      # the river between Freetown and Lungi
    assert at(8.45, -13.23)          # the hills above Freetown
    assert at(8.60, -13.20)          # Lungi


def test_an_island_in_an_estuary_is_dry_ground():
    """The island was painted over with the water it stands in, so its map
    had no contours and its heights were left out of the colour scale."""
    from groundwater.mapping.basemap import dry_ground

    lons, lats = np.linspace(-13.036, -12.956, 161), np.linspace(8.570, 8.650, 161)
    land = dry_ground(lons, lats)

    def at(lat: float, lon: float) -> bool:
        return bool(land[abs(lats - lat).argmin(), abs(lons - lon).argmin()])

    assert at(8.610, -12.996)        # 14 km2 of ground between two arms of a river
    assert 1.0 - land.mean() > 0.05  # and the arms are water still


def test_a_wide_window_stops_where_the_ground_does():
    """150 km round Falaba showed Guinea as sea, with the edge of the data
    for its coast. The browser's window stops there too."""
    from groundwater.mapping.basemap import ground_covers, window_box

    falaba, kailahun = window_box(-11.3203, 9.8528, 150.0), window_box(-10.573, 8.279, 150.0)
    assert falaba[3] == 10.60 and falaba[1] == 9.8528 - 150.0 / 111.32
    assert kailahun[2] == -9.55 and kailahun[3] == 8.279 + 150.0 / 111.32
    assert ground_covers(falaba) and ground_covers(kailahun)
    # a window off the ground is left as it is asked for, so that nobody takes
    # its edge for a place
    assert not ground_covers(window_box(-7.1, 8.4, 40.0))


def test_the_thumbnail_stops_where_the_ground_does():
    """Over a map that reaches into Guinea it was drawn up to 11 north, with a
    sea and a coast along the edge of the ground at 10.60."""
    from groundwater.config import HouseStyle
    from groundwater.mapping.basemap import MapSheet, window_box

    sheet = MapSheet(window_box(-11.3203, 9.8528, 150.0), HouseStyle())
    sheet.inset()
    assert sheet.ax.child_axes[-1].get_ylim()[1] == 10.60
    plt.close(sheet.fig)


def test_a_site_typed_in_the_wrong_zone_has_no_map_of_made_up_ground(tmp_path):
    """Rokel written with zone 29 is in Ivory Coast, where nothing is bundled.

    Its study area, geology and aquifer maps were sheets of sea named the
    Atlantic Ocean, and its location map had a star in the key and none on
    the ground. The position is said to be outside the country instead.
    """
    from groundwater.reporting.context import area_map_note, context_map_figures

    rokel = SiteMetadata(community="Rokel", district="Western Area Rural",
                         easting=709000, northing=926300, utm_zone=29)
    said = ("Coordinates convert to 8.3754 N, 7.1020 W which is outside Sierra Leone; "
            "check easting/northing and the UTM zone.")
    for draw in (plot_study_area_map, plot_geological_map, plot_hydrogeology_map):
        with pytest.raises(ValueError) as refused:
            draw(rokel, radius_km=40.0)
        assert str(refused.value) == said
    assert set(context_map_figures(rokel, tmp_path)) == {"admin"}
    assert area_map_note(rokel) == "The site is at Rokel, Western Area Rural district, 8.37537 N, 7.10199 W. " + said

    away = _written(plot_admin_map(rokel))
    assert said in away and "Site" not in away and "Western Area Rural District" in away
    home = _written(plot_admin_map(SiteMetadata(community="Rokel", easting=709000, northing=926300, utm_zone=28)))
    assert "Site" in home and not any("outside Sierra Leone" in text for text in home)


def test_a_point_off_the_map_is_not_in_its_key():
    """The status of a borehole typed in the wrong zone was keyed with no
    marker for it, and so was a water point beyond the edge of the map."""
    away = _written(plot_portfolio_map([
        {"label": "Bo", "lat": 7.96, "lon": -11.74, "status": "successful"},
        {"label": "Rokel", "lat": 8.3754, "lon": -7.1020, "status": "dry"}]))
    assert "Successful" in away and "Dry / failed" not in away
    assert ("Not on this map, because the coordinates are outside Sierra Leone: Rokel. "
            "Check easting/northing and the UTM zone.") in away

    near = _written(plot_study_area_map(
        SiteMetadata(community="Bo", easting=197800, northing=881200, utm_zone=29), radius_km=5.0,
        points=[{"lat": 7.97, "lon": -11.74, "kind": "borehole"}, {"lat": 8.5, "lon": -11.74, "kind": "water point"}]))
    assert "Borehole" in near and "Water point" not in near


def test_a_line_is_on_a_map_where_a_part_of_it_crosses_the_window():
    """Only the points of a line were asked for, and a straight road or a
    river crosses a small window with none of its points in it."""
    from groundwater.mapping.basemap import Line, drawn_in

    box = (0.0, 0.0, 1.0, 1.0)
    for ends, on in ((((-1, 0.5), (2, 0.5)), True), (((0.5, 0.5), (0.6, 0.6)), True), (((-1, 1), (2, 1)), False),
                     (((-0.5, 0.2), (0.2, -0.5)), False), (((-0.5, 0.8), (0.4, 1.6)), False)):
        assert drawn_in([Line.of(np.array(ends, dtype=float))], box) is on, ends


def test_no_shore_is_drawn_across_the_mouth_of_a_river():
    """The area of a wide river ends at the sea, and the outline of the land
    runs there from bank to bank. Drawn as a shore it was a dam 4.6 km long
    across the Sierra Leone River, on the map of the example survey too."""
    from groundwater.mapping.basemap import _filled, _shore, _wide_water, detail_for, load_basemap

    detail = detail_for(15.0)
    water, land = _wide_water(detail), load_basemap().land
    steps = np.concatenate([np.hstack([line.points[:-1], line.points[1:]]) for line in _shore(detail)])
    a, step = steps[:, :2], steps[:, 2:] - steps[:, :2]
    # the land lies to the left of its outline: 55 m inland of each stretch
    inland = np.column_stack([-step[:, 1], step[:, 0]]) / np.hypot(*step.T)[:, None] * 0.0005
    over = np.ones(len(step), dtype=bool)
    for along in (0.25, 0.5, 0.75):
        lon, lat = (a + step * along + inland).T
        over &= _filled(water, lon, lat) & _filled(land, lon, lat)
    assert not over.any()
    # and no more of the shore is left out than the mouths
    whole = sum(len(line.points) - 1 for line in land)
    assert whole - len(steps) == sum(last - first for _, first, last, _ in load_basemap().mouths)


def test_no_piece_of_a_wide_road_stands_by_itself():
    """A mine's own road of 2.5 km, entered in the source as a motorway 38 km
    from the next trunk road, was a red mark by itself on the map of the
    country. Both engines draw the roads of this file."""
    from groundwater.mapping.basemap import KM_PER_DEGREE, _length_km, load_basemap

    reach, wide = 5.0 / KM_PER_DEGREE, []
    for kind in ("trunk", "primary", "secondary"):
        wide += [(line.box, _length_km(line.points)) for line in load_basemap().roads[kind]]
        for line in load_basemap().roads[kind]:
            west, south, east, north = line.box
            near = sum(km for box, km in wide if box[0] <= east + reach and box[2] >= west - reach
                       and box[1] <= north + reach and box[3] >= south - reach)
            assert near > 4.9, (kind, line.points[0].round(4).tolist())


def test_a_key_has_every_line_on_the_map_and_no_other():
    """A river was keyed by its name, so the unnamed streams of a close map
    had no entry, and a wide one keyed a river too short to be on it. The
    ground's maps drew the roads, the rivers and the borders with no entry
    at all."""
    near = _written(plot_study_area_map(_site(8.0509, -12.8034, "Mendetown"), radius_km=5.0))
    assert {"River", "Chiefdom border"} <= near and not {"District border", "Trunk road"} & near
    wide = _written(plot_study_area_map(_site(7.6047, -12.9065, "Tombay"), radius_km=40.0))
    assert "Secondary road" in wide and "River" not in wide

    ground = {"Trunk road", "Primary road", "Secondary road", "River", "National border", "District border"}
    aquifers = _written(plot_hydrogeology_map(_site(8.857, -13.0922, "Balie", "Port Loko"), radius_km=40.0))
    assert ground | {"Unconsolidated intergranular aquifer - moderate to high productivity"} <= aquifers
    # off the shore of this window, and in the country only beyond it
    assert not any(text.startswith("Igneous intrusive aquifer") for text in aquifers)
    # a rock that no more than the line of the frame would cover
    edge = _written(plot_geological_map(_site(8.8517, -13.073, "Bake - Laimbray", "Port Loko"), radius_km=40.0))
    assert "Bullom Group (Q, Tb; USGS Qe)" in edge
    assert not any(text.startswith("Freetown Layered Complex") for text in edge)
    # strips up to half a kilometre wide that the layer leaves between two rocks
    strips = _written(plot_geological_map(_site(9.2735, -12.5882, "Kathantineh", "Karene"), radius_km=40.0))
    assert phrase("maps.key_not_mapped") in strips
    whole = _written(plot_geological_map(_site(9.8528, -11.3203, "Falaba", "Falaba"), radius_km=40.0))
    assert phrase("maps.key_not_mapped") not in whole


def test_a_key_has_every_area_of_the_ground_on_the_map_and_no_other():
    """The sea, the wide rivers and the ground across the border are tints of
    their own, and no key said what they stood for. A river as wide as it is
    drawn, from one side of a map to the other, hides its own line, and the
    key had the line."""
    from groundwater.mapping.basemap import key_for_ground, window_box
    from groundwater.mapping.regional import plot_coverage_choropleth

    abroad, sea, water = (phrase(f"maps.key_{name}") for name in ("abroad", "sea", "water"))

    def keyed(lat: float, lon: float, radius_km: float, **asked) -> set[str]:
        return {entry.label for entry in key_for_ground(window_box(lon, lat, radius_km), ("district",), **asked)}

    # Mendetown: a wide river and a stream; Benduma: the wide Sewa alone
    assert {water, "River"} <= keyed(8.0509, -12.8034, 5.0) and sea not in keyed(8.0509, -12.8034, 5.0)
    assert water in keyed(8.0007, -12.1413, 5.0) and "River" not in keyed(8.0007, -12.1413, 5.0)
    # Falaba has neither, and a window out at sea has no more than the sea
    assert not {abroad, sea, water, "River"} & keyed(9.8528, -11.3203, 10.0, thematic=True)
    assert keyed(8.2, -13.6, 5.0, thematic=True) == {sea}
    # the ground across the border is painted out on a map of data alone
    assert {abroad, sea, water} <= keyed(8.857, -13.0922, 40.0, thematic=True)
    assert abroad not in keyed(8.857, -13.0922, 40.0)
    # over a surface of its own a figure draws the roads and the borders alone
    assert not {abroad, sea, water, "River"} & keyed(8.857, -13.0922, 40.0, plain=True)

    assert {abroad, sea, water} <= _written(plot_coverage_choropleth({"Kakua": 400.0}))
    balie = _site(8.857, -13.0922, "Balie", "Port Loko")
    assert {abroad, sea, water} <= _written(plot_geological_map(balie, radius_km=40.0))
    assert {abroad, sea, water} <= _written(plot_study_area_map(balie, radius_km=40.0, show_geology=True))
    assert abroad not in _written(plot_study_area_map(balie, radius_km=40.0))


def test_water_of_the_ground_layers_is_not_a_rock_on_the_maps():
    """Mattru Jong stands on a wide valley that both layers draw as water:
    its map had a lake there, over the river Jong and dry land alike."""
    site = _site(7.6071, -12.18, "Mattru Jong", "Bonthe")
    for draw in (plot_geological_map, plot_hydrogeology_map):
        text = _written(draw(site, radius_km=20.0))
        assert not any("water (" in t.lower() or t == "Surface water" for t in text), draw
        assert {phrase("maps.key_not_mapped"), "River"} <= text, draw


def test_a_credit_names_the_data_in_the_picture_and_no_other():
    """The national border on a survey map, the borders on the terrain
    figures and the colours of the relief had no source named under them."""
    from groundwater.mapping.basemap import (
        ADMIN_CREDIT,
        BASEMAP_CREDIT,
        RELIEF_CREDIT,
        ROADS_CREDIT,
        credits_for_ground,
        window_box,
    )
    from groundwater.mapping.maps import MapPoint, site_location_map

    border, inland = window_box(-13.2388, 9.0662, 1.2), window_box(-12.8034, 8.0509, 1.0)
    assert credits_for_ground(border, ()) == [ADMIN_CREDIT, BASEMAP_CREDIT, RELIEF_CREDIT]
    assert credits_for_ground(inland, ()) == [BASEMAP_CREDIT, RELIEF_CREDIT]
    # over a surface of its own a figure has the roads and the places alone
    assert credits_for_ground(window_box(-11.95, 8.78, 4.0), ("district",), plain=True) == [ADMIN_CREDIT, ROADS_CREDIT]
    assert credits_for_ground(window_box(-12.81, 8.025, 0.8), ("district",), plain=True) == []

    points = [geographic_to_utm(lat, lon) for lat, lon in ((9.0662, -13.2464), (9.0755, -13.2380), (9.0602, -13.2325))]
    survey = _written(site_location_map(
        [MapPoint(f"VES {i}", p.easting, p.northing) for i, p in enumerate(points, 1)], zone=28))
    assert any(ADMIN_CREDIT in t and RELIEF_CREDIT in t for t in survey) and "National border" in survey

    # the caption a report has under its location and study area maps, which
    # all have the three
    assert all(source in phrase("maps.caption_sources") for source in ("OCHA COD-AB", "OpenStreetMap", "SRTM"))


def _filled(lat: float, lon: float, reach_km: float, count: int) -> list[dict]:
    """Water points in rows and columns, as far as `reach_km` each way."""
    steps = np.linspace(-reach_km, reach_km, count)
    return [{"lat": lat + y / 111.32, "lon": lon + x / (111.32 * np.cos(np.radians(lat))), "kind": "water point"}
            for x in steps for y in steps]


def test_the_boundaries_are_credited_only_where_they_are_on_the_map():
    """The study area map named their source for the thumbnail and the names of
    the chiefdoms, whether or not either had found room on it."""
    from groundwater.mapping.basemap import ADMIN_CREDIT, BASEMAP_CREDIT

    bumpe, points = _site(7.8914, -11.9045, "Bumpe"), _filled(7.8914, -11.9045, 4.8, 17)
    for overlay, credited in ((points, False), ([], True)):
        drawn = {}
        fig = plot_study_area_map(bumpe, radius_km=5.0, points=overlay, drawn=drawn)
        said = _written(fig)
        plt.close(fig)
        assert drawn["inset"] is credited
        assert not any("border" in text for text in said), "a border is on it, and is the boundaries' own"
        assert any(ADMIN_CREDIT in text for text in said) is credited
        assert any(BASEMAP_CREDIT in text for text in said)


def test_a_map_of_most_of_the_country_has_no_thumbnail_of_it():
    """A window 400 km across had one all the same, washed over from edge to
    edge, on the ground it was meant to place."""
    for radius_km, inset in ((40.0, True), (150.0, False), (400.0, False)):
        drawn = {}
        plt.close(plot_study_area_map(_site(8.45, -11.8, "Middle"), radius_km=radius_km, drawn=drawn))
        assert drawn["inset"] is inset, radius_km


def test_the_tinted_study_area_explains_its_tints_and_says_where_their_names_come_from():
    """The names are the 1:600,000 map's and only the 1:5,000,000 one was
    credited, and the land it maps nothing for was white, with no entry."""
    from groundwater.mapping.regional import GEOLOGY_CREDIT, LITHOLOGY_CREDIT

    text = _written(plot_study_area_map(_site(8.365, -13.010, "Rokel", "Western Area Rural"), radius_km=10.0,
                                        show_geology=True))
    assert "Bullom Group (Q, Tb; USGS Qe)" in text and phrase("maps.key_not_mapped") in text
    whole = " ".join(text)
    assert GEOLOGY_CREDIT in whole and LITHOLOGY_CREDIT in whole and phrase("maps.note_not_mapped") in whole


def test_a_map_of_water_points_names_their_source():
    """Saved from the page, the map left the page's credit line behind."""
    from groundwater.coverage import POPULATION_CREDIT
    from groundwater.mapping.regional import plot_coverage_choropleth
    from groundwater.waterpoints import WPDX_CREDIT

    site = _site(7.96, -11.74, "Bo")
    marked = " ".join(_written(plot_study_area_map(
        site, radius_km=5.0, points=[{"lat": 7.97, "lon": -11.74, "kind": "water point"}])))
    assert WPDX_CREDIT in marked
    assert WPDX_CREDIT not in " ".join(_written(plot_study_area_map(site, radius_km=5.0)))
    coverage = " ".join(_written(plot_coverage_choropleth({"Kakua": 400.0})))
    assert WPDX_CREDIT in coverage and POPULATION_CREDIT in coverage


def test_graticule_ticks_stay_inside_the_frame():
    fig, ax = plt.subplots()
    ax.set_xlim(-13.37, -12.13)
    ax.set_ylim(8.11, 9.29)
    carto.graticule(ax)
    assert ax.get_xlim() == (-13.37, -12.13)
    assert ax.get_ylim() == (8.11, 9.29)
    assert all(-13.37 <= x <= -12.13 for x in ax.get_xticks())
    assert 3 <= len(ax.get_xticks()) <= 7          # not thirteen at 0.1 degree
    plt.close(fig)


def test_a_graticule_line_stands_where_its_label_says():
    """The steps used to be round in degrees, 0.0025 at 1 km, and the labels
    are in tenths of a minute: a line at 13°05.55'W said 13°05.6'W, 90 m from
    where it was drawn. Every step is a round number of minutes now."""
    for span in (0.004, 0.011, 0.02, 0.05, 0.13, 0.4, 1.2, 4.0):
        step = carto._nice_interval(span)
        assert abs(step * 600.0 - round(step * 600.0)) < 1e-9, "a whole number of tenths of a minute"
        assert 2 <= span / step < 12, span


def test_the_tints_survive_a_photocopy():
    """The ground abroad was hardly told from ground that is not mapped, or on
    the coverage map from ground without a figure and from the best class."""
    tones = dict(carto.GEOLOGY_COLOURS, sea=carto.SEA, paper=carto.LAND,
                 unmapped=carto.NOT_MAPPED, abroad=carto.FOREIGN_LAND)
    abroad = carto.relative_luminance(carto.FOREIGN_LAND)
    for band in load_service_classes():
        assert abs(carto.relative_luminance(band.colour) - abroad) >= 0.05, band.label
    keys = list(tones)
    for i, a in enumerate(keys):
        for b in keys[i + 1:]:
            gap = abs(carto.relative_luminance(tones[a]) - carto.relative_luminance(tones[b]))
            assert gap >= 0.05, (a, b, gap)


def test_names_keep_off_each_other_and_inside_the_frame():
    """The board every name of a map is placed on."""
    from groundwater.mapping.basemap import NameBoard

    board = NameBoard(lambda points: np.asarray(points, dtype=float), 200.0, 100.0)
    board.take(95.0, 45.0, 105.0, 55.0)                       # a star in the middle
    assert not board.fits((90.0, 40.0, 110.0, 60.0))
    assert not board.fits((190.0, 50.0, 215.0, 58.0)), "it would run off the frame"
    first = board.beside(100.0, 50.0, 30.0, 8.0, 8.0)
    second = board.beside(100.0, 50.0, 30.0, 8.0, 8.0)
    assert first is not None and second is not None
    boxes = [(x, y, x + 30.0, y + 8.0) for x, y in (first, second)]
    (a, b, c, d), (e, f, g, h) = boxes
    assert not (a < g and c > e and b < h and d > f), "two names on one another"
    # a crowded corner gets no name, not one on top of another
    full = NameBoard(lambda points: np.asarray(points, dtype=float), 40.0, 20.0)
    assert full.beside(20.0, 10.0, 60.0, 8.0, 4.0) is None


def test_the_scale_bar_keeps_clear_of_the_site_and_its_name():
    """The bar goes to a corner with no marker in it and none close by."""
    from groundwater.config import HouseStyle
    from groundwater.mapping.basemap import MapSheet, window_box

    box = window_box(-11.8, 8.4, 20.0)
    west, south, east, north = box
    near_foot = (west + 0.1 * (east - west), south + 0.12 * (north - south))
    sheet = MapSheet(box, HouseStyle(), title="A map", credits=())
    assert sheet.corner(0.3, 0.06, [near_foot], ("lower left", "lower right")) == "lower right"
    plt.close(sheet.fig)


def test_a_district_is_not_named_beside_the_star_of_a_site():
    """The name of the lit district stood right beside the star, in the same
    red, and was read as the name of the site."""
    lat, lon = 8.64, -10.97
    fig = plot_admin_map(_site(lat, lon, "Koidu", "Kono"))
    fig.draw_without_rendering()
    ax = fig.axes[0]
    x, y = ax.transData.transform((lon, lat))
    box = next(t for t in ax.texts if t.get_text() == "Kono").get_window_extent()
    off = np.hypot(max(box.x0 - x, x - box.x1, 0.0), max(box.y0 - y, y - box.y1, 0.0)) * 72.0 / fig.dpi
    plt.close(fig)
    assert off > 20.0

    # an area with no other room is named beside the marker all the same
    from groundwater.mapping.basemap import NameBoard

    for side, near in ((200.0, False), (44.0, True)):
        board = NameBoard(lambda points: np.asarray(points, dtype=float), 300.0, 300.0)
        square = np.array([[50, 50], [50 + side, 50], [50 + side, 50 + side], [50, 50 + side], [50, 50]], dtype=float)
        board.mark(50 + side / 2, 50 + side / 2, 7.0)
        x, y = board.inside([square], 30.0, 9.0)
        gap = max(abs(x - 50 - side / 2) - 15.0, abs(y - 50 - side / 2) - 4.5) - 7.0
        assert gap >= 1.0 and (gap < 20.0) is near


def test_neither_neighbour_is_named_on_the_others_ground(monkeypatch):
    """Guinea and Liberia are one outline in the bundled ground, and either
    name went wherever it had room: LIBERIA stood in Guinea north of Kambia,
    Karene and Falaba, and GUINEA in Liberia beside Pujehun."""
    from groundwater.config import HouseStyle
    from groundwater.mapping import basemap

    written = []

    def noted(sheet, x, y, text, *args, **kwargs):
        wide, high = sheet.frame_points
        lon0, lat0, lon1, lat1 = sheet.box
        written.append((text.replace(" ", ""), lon0 + x / wide * (lon1 - lon0), lat0 + y / high * (lat1 - lat0)))

    monkeypatch.setattr(basemap.MapSheet, "write", noted)
    found = {}
    for name in ("Kambia", "Karene", "Falaba", "Kailahun", "Pujehun"):
        window = area_window(SiteMetadata(district=name), 40.0)
        assert window is not None
        written.clear()
        box = basemap.window_box(window.lon, window.lat, window.radius_km)
        basemap.MapSheet(box, HouseStyle()).country_names()
        found[name] = {text: lat for text, _, lat in written if text in ("GUINEA", "LIBERIA")}
        plt.close("all")
    # 8.51 N, Nongoa, is in Guinea and 8.36 N, Foya, in Liberia
    assert all(lat > 8.6 for names in found.values() for text, lat in names.items() if text == "GUINEA"), found
    assert all(lat < 8.3 for names in found.values() for text, lat in names.items() if text == "LIBERIA"), found
    assert all("GUINEA" in found[name] and "LIBERIA" not in found[name] for name in ("Kambia", "Karene", "Falaba"))
    assert "LIBERIA" in found["Pujehun"] and "GUINEA" not in found["Pujehun"], found


def test_a_markers_name_has_its_choice_of_sides_and_keeps_its_ground():
    """The ground a marker keeps clear is wider than the gap its own name was
    set at, so the recommended point's name was always pushed to the right,
    and what stood there could be written over."""
    from groundwater.config import HouseStyle
    from groundwater.mapping.basemap import MapSheet, NameBoard

    board = NameBoard(lambda points: points, 400.0, 300.0)
    board.take(192.5, 142.5, 207.5, 157.5)                  # a star of 15 points at 200, 150
    assert board.beside(200.0, 150.0, 40.0, 8.0, 9.0) == (209.0, 150.0 - 8.0 * 0.42)
    # with that side full of names, another one
    board.take(205.0, 130.0, 300.0, 175.0)
    px, py = board.beside(200.0, 150.0, 40.0, 8.0, 9.0)
    assert px + 40.0 < 200.0

    # a name that has no room and must be there keeps later ones off it
    sheet = MapSheet((-12.0, 8.0, -11.0, 9.0), HouseStyle())
    wide, high = sheet.frame_points
    sheet.names_board.take(0.0, 0.0, wide, high)
    assert not sheet.marker_name(-11.75, 8.5, "Peg", 7.0, "#222222")
    before = len(sheet.names_board.taken)
    assert sheet.marker_name(-11.75, 8.5, "Peg", 7.0, "#222222", must=True)
    x0, y0, x1, y1 = sheet.names_board.taken[before]
    assert wide / 4 < x0 < x1 < wide / 2 and x1 - x0 > 10.0 and y0 < high / 2 < y1
    plt.close("all")


def test_a_plan_too_small_for_the_roads_carries_none_of_them():
    """The roads and rivers are placed to about 40 m. On a plan of a few
    hundred metres that is a road drawn through the wrong peg, under a credit
    for ground that is not there."""
    from groundwater.mapping.basemap import ground_shown, window_box

    assert not ground_shown(window_box(-11.8, 8.4, 0.70))   # 1.4 km across
    assert ground_shown(window_box(-11.8, 8.4, 0.80))
    assert not ground_shown(window_box(-1.5, 12.3, 20.0))   # off the bundled ground


def test_low_ground_is_not_blue_and_high_ground_is_not_snow():
    from groundwater.mapping.basemap import height_ramp

    colours = height_ramp()(np.linspace(0.0, 1.0, 21))[:, :3]
    assert (colours[:, 2] < colours[:, 1]).all()            # never bluer than it is green
    assert (colours.max(axis=1) < 0.95).all()


def test_no_river_carries_the_name_of_the_border():
    """Two stretches along the Guinea border are entered with the border's
    name, and the maps wrote it along the water."""
    from groundwater.mapping.basemap import load_basemap

    names = [river.name for river in load_basemap().rivers if river.name]
    assert {"Rokel", "Moa River", "Little Scarcies", "Great Scarcies"} <= set(names)
    for name in names:
        assert "Sierra Leone" not in name and len(name) > 2 and name == " ".join(name.split()), name
        assert name[0].isupper() and not name.startswith("R."), name


def test_a_survey_map_has_one_scale_both_ways_and_stands_on_the_ground():
    """A kilometre east and a kilometre north are the same length on it. A
    survey wide enough for the roads has them, and says whose they are; one
    of a few hundred metres has neither."""
    from groundwater.mapping.basemap import BASEMAP_CREDIT
    from groundwater.mapping.maps import MapPoint, site_location_map

    def drawn(points):
        fig = site_location_map([MapPoint(n, e, m) for n, e, m in points], zone=28)
        fig.canvas.draw()
        ax = fig.axes[0]
        frame = ax.get_window_extent()
        east = frame.width / np.ptp(ax.get_xlim())
        north = frame.height / np.ptp(ax.get_ylim())
        text = " ".join(_texts(fig).split())
        plt.close(fig)
        return east / north, text

    credit = BASEMAP_CREDIT.split(",")[0]
    ratio, text = drawn([("A (1)", 708958, 926355), ("B (2)", 727012, 916125)])
    assert abs(ratio - 1.0) < 1e-3 and credit in text and phrase("maps.note_generalised")[:40] in text
    ratio, text = drawn([("A", 708958, 926355), ("B", 709158, 926305)])
    assert abs(ratio - 1.0) < 1e-3 and "OpenStreetMap" not in text


def test_the_scale_bar_of_a_survey_map_is_as_long_as_it_says(monkeypatch):
    """It was measured on the frame's box in degrees, which is wider than the
    frame wherever the grid is turned from north: 2 per cent short on a tall
    survey at 12 W, on the edge of a zone."""
    from groundwater.mapping.maps import MapPoint, site_location_map

    bars, plate = [], carto.scale_plate
    monkeypatch.setattr(carto, "scale_plate", lambda *args: (bars.append(args[-2:]), plate(*args)))
    at = geographic_to_utm(9.4, -12.02, 28)
    pegs = [(at.easting + east, at.northing + north) for east, north in ((0, 0), (300, 900), (0, 2000))]
    fig = site_location_map([MapPoint(f"VES {k}", *peg) for k, peg in enumerate(pegs, 1)], zone=28)
    (share, km), = bars
    drawn = share * np.ptp(fig.axes[0].get_xlim()) / 1000.0
    plt.close(fig)
    assert abs(drawn / km - 1.0) < 1e-3


def test_the_location_map_highlights_the_district_the_position_resolves_to():
    name, names = _home_district(
        SiteMetadata(community="Rokel", district="Western Area",
                     easting=708958, northing=926355, utm_zone=28))
    assert name == "Western Area Rural" and names == {"western area rural"}
    _, names = _home_district(SiteMetadata(district="Western Area"))
    assert names == {"western area urban", "western area rural"}
    assert _home_district(SiteMetadata(district="Karene")) == ("Karene", {"karene"})
    fig = plot_admin_map(SiteMetadata(community="Kamakwie", district="Karene"))
    text = " ".join(_texts(fig).split()).lower()
    plt.close(fig)
    assert "karene district" in text
    # and with no star on it, the map says why
    assert phrase("maps.key_no_position") in text


def test_every_district_and_the_main_towns_are_named_on_a_map_of_the_country():
    """Bonthe and Pujehun had no name on it, and Bonthe's was "Republic of
    Sierra Leone". "Kono" was then written over Koidu, so the main town of the
    district was on no map, and on the peninsula the names of its two
    districts took the ground of its two towns, or found no room themselves."""
    _, districts = load_admin()
    wanted = [d.name for d in districts] + ["Freetown", "Waterloo", "Koidu", "Kabala", "Bo"]
    for draw in (lambda: plot_admin_map(ROKEL), lambda: plot_admin_map(_site(8.61, -11.04, "Yengema")),
                 lambda: plot_coverage_choropleth({})):
        fig = draw()
        text = " ".join(_texts(fig).split())
        plt.close(fig)
        assert [name for name in wanted if name not in text] == [], text[:60]


def test_a_small_districts_name_stands_near_it():
    """With all the places round the middle of the district tried before those
    round another spot of it, the name of a district of the peninsula stood by
    the border with Guinea, on the end of a line a quarter of the map long."""
    for lat, lon, name in ((8.286, -13.179, "York"), (8.174, -13.16, "Kent")):
        fig = plot_admin_map(_site(lat, lon, name))
        ax, said = fig.axes[0], _texts(fig)
        ends = [line.get_transform().transform(line.get_xydata()) for line in ax.lines
                if len(line.get_xydata()) == 2]
        shares = [float(np.hypot(*(b - a))) / ax.get_window_extent().width for a, b in ends]
        plt.close(fig)
        assert "Western" in said
        # the lines of the graticule cross the whole of it
        assert [share for share in shares if 0.16 < share < 0.9] == [], name


def test_close_soundings_are_never_read_by_one_anothers_names():
    """On a map 20 km across two soundings 100 m apart stand two points apart.
    Every name was written, whatever stood there already: one on top of
    another, and the only one that could be read beside the star was not
    always the star's."""
    surveys = ([("A (1)", 708958, 926355), ("B (2)", 709052, 926389), ("C (3)", 709146, 926423)],
               [("VES 1", 710000, 926000), ("VES 2", 710094, 926034)],
               [(f"VES {k + 1}", 710000 + 98.5 * k, 926000 + 17.4 * k) for k in range(12)])
    for pegs in surveys:
        points = _soundings(pegs, recommended=pegs[0][0])
        fig = plot_study_area_map(ROKEL, radius_km=10.0, points=points, mark_site=False)
        boxes, spots, tied = _names_on(fig, points)
        plt.close(fig)
        assert pegs[0][0] in boxes, "the recommended point is always named"
        for name, box in boxes.items():
            assert name in tied or min(spots, key=lambda peg: _off(box, spots[peg])) == name, name
        assert not [pair for pair in combinations(boxes, 2) if _over(*(boxes[name] for name in pair))]


def test_the_sites_star_stands_over_the_points_round_it():
    """The points were drawn after the star and at its height, so forty water
    points round a site left a sliver of it. Where a sounding stands on the
    site itself the sounding is what is there, and the key has no star."""
    bo = _site(7.9647, -11.7383, "Bo")
    fig = plot_study_area_map(bo, radius_km=10.0, points=_water_points(7.9647, -11.7383, 40, 1.2, 3))
    marks = [line for line in fig.axes[0].lines if line.get_marker() in ("*", "s")]
    plt.close(fig)
    assert len(marks) >= 41
    assert max(marks, key=lambda mark: (mark.get_zorder(), marks.index(mark))).get_marker() == "*"

    fig = plot_study_area_map(ROKEL, radius_km=10.0, points=_soundings([("A (1)", 708958, 926355)]))
    marks = [line.get_marker() for line in fig.axes[0].lines]
    text = " ".join(_texts(fig).split())
    plt.close(fig)
    assert "*" not in marks and "VES point" in text and "Site" not in text


def test_a_name_wider_than_its_map_is_broken_and_keeps_off_its_own_marker():
    """A name of 96 characters began outside the frame, over the latitudes,
    and covered the star of the site it names; its title was wider than the page."""
    site = _site(8.90, -12.03, LONG)
    lat, lon = site.latlon
    for draw in (plot_study_area_map, plot_admin_map):
        fig = draw(site)
        boxes, spots, _ = _names_on(fig, [{"label": LONG, "lat": lat, "lon": lon}])
        unit = 72.0 / fig.dpi
        frame, page = (box.extents * unit for box in (fig.axes[0].get_window_extent(), fig.bbox))
        titles = [(text.get_window_extent().extents * unit, text.get_fontsize())
                  for text in fig.findobj(match=matplotlib.text.Text)
                  if text not in fig.axes[0].texts and LONG in " ".join(text.get_text().split())]
        plt.close(fig)
        box = boxes[LONG]
        assert (box[:2] >= frame[:2]).all() and (box[2:] <= frame[2:]).all()
        assert _off(box, spots[LONG]) > 6.0, "the star is 14 points across"
        assert titles
        for title, size in titles:
            assert title[0] >= 0.0 and title[2] <= page[2] and size >= 9.0


def test_the_key_of_the_study_area_names_only_the_points_on_it():
    """A sounding 20 km off the map was in its key, and nowhere on it."""
    far = _soundings([("B (2)", 727012, 916125)])
    for radius_km, keyed in ((5.0, False), (30.0, True)):
        fig = plot_study_area_map(ROKEL, radius_km=radius_km, points=far)
        assert ("VES point" in _texts(fig)) is keyed, radius_km
        plt.close(fig)


def test_the_notes_under_a_map_stand_one_space_apart():
    """The geology map of the example survey had a gap after its first note."""
    fig = plot_geological_map(ROKEL)
    notes = next(t.get_text() for t in fig.findobj(match=matplotlib.text.Text)
                 if "Freetown Layered Complex, Jurassic" in t.get_text())
    plt.close(fig)
    assert ". The not-mapped tint" in notes.replace("\n", " ") and "  " not in notes


def test_a_sounding_beyond_the_edge_of_the_map_is_named_under_it():
    """The map reaches 40 km from its site at most, and a sounding farther off
    was left out of it without a word: a digit too many in a northing took the
    recommended point off the map, and the caption went on to show its star."""
    points = _soundings([("VES 1", 714052, 931389), ("VES 2", 709146, 1026423)], "VES 2")
    points.append({"lat": 9.6, "lon": -12.9, "kind": "water point", "label": "WP 7"})
    drawn = {}
    words = _written(plot_study_area_map(ROKEL, radius_km=25.0, points=points, drawn=drawn))
    said = next(text for text in words if text.startswith("Not on this map"))
    # not the neighbours' water point, which nobody looks for here
    assert said.startswith(phrase("maps.note_beyond_the_map", names="VES 2"))
    assert drawn["beyond"] == ["VES 2"]
    assert "VES 1" in words and "VES 2" not in words
    # nor is there an entry in the key for a star that is not on the map
    assert "recommended point" not in words and "VES point" in words
    near = {}
    words = _written(plot_study_area_map(ROKEL, radius_km=25.0, points=points[:1], drawn=near))
    assert near["beyond"] == [] and not any("Not on this map" in text for text in words)


def test_no_point_lies_under_the_inset_the_scale_bar_or_the_arrow(monkeypatch):
    """Where every corner held a point the inset was drawn over one all the
    same, and nothing on the map said that a point was missing."""
    from groundwater.mapping.basemap import MapSheet

    plates, reserve = [], MapSheet.reserve

    def noted(sheet, corner, wide, high):
        x, y = reserve(sheet, corner, wide, high)
        plates.append((x, y, x + wide, y + high))
        return x, y

    monkeypatch.setattr(MapSheet, "reserve", noted)
    bo, insets = _site(7.9647, -11.7383, "Bo"), []
    # points all over, and one in each corner, where the bar and the arrow
    # have the middle of an edge left to stand on
    corners = [{"lat": 7.9647 + y * 0.042, "lon": -11.7383 + x * 0.042, "kind": "water point"}
               for x in (-1, 1) for y in (-1, 1)]
    for seed in range(5):
        points, drawn = _water_points(7.9647, -11.7383, 40, 5.0, seed) if seed < 4 else corners, {}
        plates.clear()
        fig = plot_study_area_map(bo, radius_km=5.0, points=points, drawn=drawn)
        ax = fig.axes[0]
        spots = ax.transLimits.transform([(p["lon"], p["lat"]) for p in points])
        plt.close(fig)
        insets.append(drawn["inset"])
        assert len(plates) == 2 + drawn["inset"]
        for x0, y0, x1, y1 in plates:
            under = (spots > (x0, y0)).all(axis=1) & (spots < (x1, y1)).all(axis=1)
            assert not under.any(), seed
    assert False in insets, "no layout of these fills the corners, so nothing was tried"
    fig = plot_study_area_map(bo, radius_km=5.0, drawn=drawn)
    plt.close(fig)
    assert drawn["inset"]


def test_the_boundaries_are_credited_only_where_one_is_in_the_picture():
    """No border crosses the sea round the Plantain Islands, no chiefdom has
    room for its name on them, and a sounding in every corner leaves out the
    thumbnail of the country. The boundaries were credited all the same."""
    from groundwater.reporting.context import study_area_sources

    lat, lon = 7.93, -13.03
    corners = [{"lat": lat + y * 0.025, "lon": lon + x * 0.025, "kind": "VES point", "label": f"VES {n}"}
               for n, (x, y) in enumerate([(-1, -1), (-1, 1), (1, -1), (1, 1)], start=1)]
    for points, shown in ((corners, False), (corners[:1], True)):
        drawn = {}
        words = " ".join(_written(plot_study_area_map(
            _site(lat, lon, "Plantain Islands"), radius_km=3.0, points=points, drawn=drawn)))
        assert (drawn["inset"], drawn["boundaries"]) == (shown, shown)
        assert (phrase("maps.credit_boundaries") in words) is shown
        assert phrase("maps.credit_basemap") in words
        assert ("OCHA COD-AB" in study_area_sources(drawn)) is shown
        assert "OpenStreetMap" in study_area_sources(drawn) and "SRTM" in study_area_sources(drawn)


def test_every_borehole_of_the_portfolio_map_is_named():
    """The map was four dots, and nothing said which borehole each was."""
    points = [{"label": name, "lat": lat, "lon": lon, "status": status} for name, lat, lon, status in (
        ("Kandeh Town", 8.36, -13.05, "successful"), ("Tawopaneh", 9.0, -12.4, "dry"),
        ("Mabang", 8.5, -12.2, "successful"), ("Komende", 8.0, -11.3, "successful"))]
    fig = plot_portfolio_map(points)
    boxes, spots, tied = _names_on(fig, points)
    plt.close(fig)
    assert set(boxes) == set(spots)
    for name, box in boxes.items():
        assert name in tied or min(spots, key=lambda other: _off(box, spots[other])) == name


def test_a_district_is_read_the_way_the_consistency_check_reads_it():
    """"Port Loko District" and "Western Area" are places, and get a map.

    The area window and the locator compared the name as typed with the
    boundary layer's own names, so a sheet saying "Western Area" - the
    region, what peninsula sheets almost always say - or "Port Loko
    District" got no map at all, and the report said that no administrative
    area was recorded right after naming it, as "Port Loko District
    district".
    """
    from groundwater.reporting.context import area_map_note

    _, districts = load_admin()
    plain = area_window(SiteMetadata(district="Port Loko"))
    written = area_window(SiteMetadata(district="Port Loko District"))
    assert written is not None and written == plain
    assert written.label == "Port Loko district"
    assert _home_district(SiteMetadata(district="Port Loko District")) == ("Port Loko", {"port loko"})

    region = area_window(SiteMetadata(district="Western Area"))
    assert region is not None and not region.exact
    assert region.label == "Western Area"
    # framed on the two districts together: both halves are in the window
    for half in ("Western Area Urban", "Western Area Rural"):
        lon, lat = next(d for d in districts if d.name == half).label_point
        assert abs(lon - region.lon) * 111.32 * 0.99 < region.radius_km
        assert abs(lat - region.lat) * 111.32 < region.radius_km

    note = area_map_note(SiteMetadata(community="Testville", district="Port Loko District"))
    assert note.startswith("The site is recorded as Testville, Port Loko district. No GPS")
    note = area_map_note(SiteMetadata(community="Testville", district="Western Area"))
    assert note.startswith("The site is recorded as Testville, Western Area. No GPS")
    assert "Western Area district" not in note
    # a name that could be two districts is still no place, as the check says
    assert area_window(SiteMetadata(district="Ko")) is None


def test_the_study_area_tint_leaves_a_dyke_open():
    """The Precambrian was painted over every dyke it encloses.

    With the geology tint on, the study-area map drew each unit from its
    outer ring alone, so at the centre of a dyke hole two tints lay one over
    the other: the dyke's and the Precambrian's.
    """
    from groundwater.geo import geographic_to_utm
    from groundwater.mapping import plot_study_area_map

    lat, lon = 9.3826, -12.2616                # a Mi dyke the Precambrian encloses, in Karene
    utm = geographic_to_utm(lat, lon)
    fig = plot_study_area_map(SiteMetadata(community="Dyke", easting=utm.easting,
                                           northing=utm.northing, utm_zone=utm.zone),
                              radius_km=10.0, show_geology=True)
    from matplotlib.path import Path as MplPath

    def covers(patch) -> bool:
        # the outer ring and then the holes, as the patch will be filled;
        # Path.contains_point alone ignores the holes of a compound path
        rings = patch.get_path().to_polygons(closed_only=True)
        return (MplPath(rings[0]).contains_point((lon, lat))
                and not any(MplPath(r).contains_point((lon, lat)) for r in rings[1:]))

    # the geology lies over the ground the map stands on and under its lines
    tints = [p for p in fig.axes[0].patches if p.get_zorder() == 2 and covers(p)]
    plt.close(fig)
    assert len(tints) == 1, f"{len(tints)} tints cover the dyke"


def test_a_country_inside_a_units_hole_does_not_meet_the_unit():
    """The key's country test reads the holes, as the browser's does.

    A border vertex in a hole is on ground some other unit covers; counted
    as inside the unit, it put a unit in the key that the window shows none
    of, where the browser's meetsOutline left it out.
    """
    from groundwater.mapping.regional import _ring_meets_country

    outer = np.array([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], dtype=float)
    hole = np.array([[3, 3], [7, 3], [7, 7], [3, 7], [3, 3]], dtype=float)
    in_hole = np.array([[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]], dtype=float)
    across = np.array([[8, 8], [12, 8], [12, 12], [8, 12], [8, 8]], dtype=float)
    assert _ring_meets_country(outer, [in_hole]) is True       # the outer ring alone
    assert _ring_meets_country(outer, [in_hole], (hole,)) is False
    assert _ring_meets_country(outer, [across], (hole,)) is True


def test_the_study_area_is_drawn_at_the_scale_its_points_need():
    site = SiteMetadata(easting=708958, northing=926355, utm_zone=28)
    assert study_area_radius_km(site, []) == 10.0
    far = [{"lat": 8.2826, "lon": -12.9390}, {"lat": 8.3759, "lon": -13.1024}]
    radius = study_area_radius_km(site, far)
    # B (2) is 20.7 km from the site the map is centred on: it has to fit
    assert 26.0 < radius < 30.0
    assert study_area_radius_km(site, far, ceiling_km=12.0) == 12.0


def test_a_hole_is_cut_out_of_its_unit_not_painted_over_it(tmp_path):
    """Every ring became a filled polygon carrying the parent's code.

    34 of the 92 geology features and 10 of the 40 hydrogeology ones were
    interior rings, and thirteen of them were drawn on top of the unit they
    should have cut, so the dolerite dykes in Kono, Koinadugu and Falaba and
    the igneous aquifer around Kamakwie vanished from the maps behind the
    ground that was supposed to expose them.
    """
    import json

    from groundwater.mapping.regional import geology_unit_at, load_geology

    # a square unit with a square window cut out of its middle
    outer = [[-13.0, 8.0], [-12.0, 8.0], [-12.0, 9.0], [-13.0, 9.0], [-13.0, 8.0]]
    hole = [[-12.7, 8.3], [-12.3, 8.3], [-12.3, 8.7], [-12.7, 8.7], [-12.7, 8.3]]
    path = tmp_path / "sl_geology_usgs.geojson"
    path.write_text(json.dumps({
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"glg": "pCm", "unit": "Precambrian",
                           "era": "Precambrian", "color": "#CCCCCC"},
            "geometry": {"type": "Polygon", "coordinates": [outer, hole]},
        }],
    }), encoding="utf-8")

    units = load_geology(path)
    assert len(units) == 1, "the hole is not a unit of its own"
    assert len(units[0].holes) == 1

    # a point in the body of the unit is on it; a point in the window is not
    assert geology_unit_at(8.1, -12.9, path) is not None
    assert geology_unit_at(8.5, -12.5, path) is None
