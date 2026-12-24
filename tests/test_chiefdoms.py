"""Chiefdom (ADM3) boundary layer and reverse lookup."""

from groundwater.mapping import chiefdom_of, load_chiefdoms

_DISTRICTS = {
    "Bo", "Bombali", "Bonthe", "Falaba", "Kailahun", "Kambia", "Karene",
    "Kenema", "Koinadugu", "Kono", "Moyamba", "Port Loko", "Pujehun",
    "Tonkolili", "Western Area Rural", "Western Area Urban",
}


def test_an_enclave_chiefdom_keeps_its_own_points():
    """Nongowa (Kenema district) has Kenema City cut out of it as an interior
    ring. Keeping only exterior rings credited every water point in a city of
    200,000 to the rural chiefdom around it, and left the city itself looking
    unserved - which is exactly what the coverage-gap ranking is read for."""
    from groundwater.coverage import chiefdom_of_point, load_chiefdom_polys

    polys = load_chiefdom_polys()
    in_city = (7.8726, -11.1905)   # inside the enclave
    in_nongowa = (7.95, -11.05)    # the chiefdom around it

    assert chiefdom_of_point(*in_city, polys) == "Kenema City"
    assert chiefdom_of_point(*in_nongowa, polys) == "Nongowa"
    assert chiefdom_of(*in_city) == ("Kenema City", "Kenema")
    assert chiefdom_of(*in_nongowa) == ("Nongowa", "Kenema")


def test_chiefdom_layer_loads_with_parentage():
    """The 209 areas of the OCHA boundaries, where the layer before them had
    the 166 of before 2017."""
    areas = load_chiefdoms()
    assert len(areas) == 209
    # every chiefdom carries a valid parent district and a name and geometry
    for area in areas:
        assert area.name
        assert area.district in _DISTRICTS, area.district
        assert area.rings and area.rings[0].shape[1] == 2
    assert {area.district for area in areas} == _DISTRICTS
    assert len({area.name for area in areas}) == 209, "the lookups key on the name"


def test_chiefdom_of_known_towns():
    assert chiefdom_of(8.4657, -13.2317) == ("West II", "Western Area Urban")  # Freetown
    assert chiefdom_of(8.8817, -12.0442) == ("Makeni Town", "Bombali")  # Makeni
    # Kenema city. Like Freetown and Makeni above it has its own chiefdom,
    # here as an enclave cut out of Nongowa; this used to return the rural
    # chiefdom around the city because interior rings were discarded.
    assert chiefdom_of(7.8767, -11.1875) == ("Kenema City", "Kenema")


def test_chiefdom_of_offshore_is_empty():
    assert chiefdom_of(8.0, -14.0) == ("", "")


def test_chiefdom_district_agrees_with_district_lookup():
    from groundwater.mapping import district_of

    # for a town well inside the country, the chiefdom's parent district
    # matches the independent district lookup
    chief, district = chiefdom_of(8.8817, -12.0442)
    assert district == district_of(8.8817, -12.0442) == "Bombali"


def test_the_lookups_return_the_districts_as_they_are_today():
    """Karene and Falaba were created in 2017, and the boundaries the toolkit
    used to carry were older. Kamakwie once came back as Bombali and Falaba
    town as Koinadugu, and the app pre-filled those districts without a word."""
    from groundwater.mapping.regional import chiefdom_of, district_of, load_admin, load_chiefdoms

    assert chiefdom_of(9.4967, -12.2417) == ("Sella Limba", "Karene")   # Kamakwie
    assert district_of(9.4967, -12.2417) == "Karene"
    assert district_of(9.8586, -11.3211) == "Falaba"                    # Falaba town
    assert district_of(8.4403, -13.1716) == "Western Area Urban"        # Freetown
    assert district_of(8.7266, -12.7423) == "Port Loko"
    # the layer itself carries the current parentage, and both have ground of their own
    by_name = {area.name: area.district for area in load_chiefdoms()}
    assert by_name["Sella Limba"] == "Karene" and by_name["Sulima"] == "Falaba"
    _, districts = load_admin()
    assert {area.name for area in districts} == _DISTRICTS
    assert district_of(6.0, -13.5) == ""                                # offshore


def test_a_chiefdom_is_counted_where_the_census_counts_it():
    """The boundary release files Mara under Tonkolili and Wollay Barawa under
    Koinadugu; the census tables, laid out on the districts of 2017, count
    them in Bombali and Falaba. The populations are counted that way, so the
    map follows them (QUESTIONS.md item 7)."""
    by_name = {area.name: area.district for area in load_chiefdoms()}
    assert by_name["Mara"] == "Bombali"
    assert by_name["Wollay Barawa"] == "Falaba"


def test_no_chiefdom_claims_ground_it_is_nowhere_near():
    """A piece of a chiefdom 250 km from the rest of it is somebody else's.

    The layer before this one was made by dissolving same-named units, and a
    near-name collision there filed a 21 km2 wedge of Kono on the Guinea
    border under Maforki in Port Loko, 247 km away. A borehole sited there was
    reported in Port Loko - on the completion report, in the programme table
    and in the coverage ranking that decides where to drill next.
    """
    for area in load_chiefdoms():
        home = max(area.rings, key=lambda ring: _acres(ring)).mean(axis=0)
        for ring in area.rings:
            dx, dy = (ring.mean(axis=0) - home) * (110.2, 110.6)
            assert (dx * dx + dy * dy) ** 0.5 < 60, f"{area.name} has a part far from the rest of it"
    # the wedge, in the chiefdom it lies in
    assert chiefdom_of(8.673, -10.51) == ("Mafindor", "Kono")
    assert chiefdom_of(8.72, -12.75) == ("Maforki", "Port Loko")


def _acres(ring) -> float:
    """The ground in a ring, in square degrees."""
    x, y = ring[:, 0], ring[:, 1]
    return abs(float((x[:-1] * y[1:] - x[1:] * y[:-1]).sum())) / 2.0


def test_neighbours_share_their_borders_with_no_crack_and_no_overlap():
    """Every chiefdom used to be simplified on its own, so borders that were
    one line came apart: 37 km2 of the country lay in no chiefdom and more lay
    in two, and a point there got a different answer from every lookup.

    The borders are stored once each now. So every line between two chiefdoms
    is drawn by both of them, the same way to the last digit, and the pieces
    add up to their district and the districts to the country exactly.
    """
    import collections

    from groundwater.mapping.regional import load_admin

    def edges(rings) -> collections.Counter:
        found: collections.Counter = collections.Counter()
        for ring in rings:
            points = [tuple(p) for p in ring.tolist()]
            found.update((min(a, b), max(a, b)) for a, b in zip(points, points[1:], strict=False))
        return found

    areas = load_chiefdoms()
    drawn = edges(ring for area in areas for ring in
                  (*area.rings, *(hole for holes in area.holes for hole in holes)))
    assert set(drawn.values()) == {1, 2}, "a border is one chiefdom's or two neighbours'"
    outline, _ = load_admin()
    outside = {edge for edge, times in drawn.items() if times == 1}
    assert outside == set(edges(outline.rings)), "the country is not its chiefdoms"


def test_every_lookup_places_a_point_in_the_same_chiefdom():
    """The one-point lookups, the counting walk of a national pull of water
    points and the district the report prints are one answer, all over the
    country and to the metre at its borders."""
    import numpy as np

    from groundwater.coverage import (
        assign_chiefdoms,
        chiefdom_of_point,
        district_of_point,
        load_chiefdom_district,
        load_chiefdom_polys,
    )
    from groundwater.mapping.regional import district_of, load_admin
    from groundwater.waterpoints import WaterPoint

    polys = load_chiefdom_polys()
    crosswalk = load_chiefdom_district()
    outline, _ = load_admin()
    home = max(outline.rings, key=len)
    rng = np.random.default_rng(11)
    spots = [(float(lat), float(lon)) for lat, lon in
             zip(rng.uniform(6.95, 9.98, 160), rng.uniform(-13.25, -10.3, 160), strict=True)]
    # the borders themselves: a metre either side of points along the outlines
    for area in load_chiefdoms()[::19]:
        lon, lat = area.rings[0][len(area.rings[0]) // 2]
        spots += [(float(lat) + 1e-5, float(lon)), (float(lat) - 1e-5, float(lon))]
    points = [WaterPoint(row_id="", lat=lat, lon=lon, functional=True, status="",
                         source="Borehole", technology="", install_year=None, adm2="")
              for lat, lon in spots]
    placed = 0
    for (lat, lon), counted in zip(spots, assign_chiefdoms(points, polys), strict=True):
        name, district = chiefdom_of(lat, lon)
        assert name == counted == chiefdom_of_point(lat, lon, polys)
        assert district == district_of(lat, lon) == district_of_point(lat, lon, polys, crosswalk)
        assert crosswalk.get(name, "") == district
        placed += bool(name)
    assert placed > 100 and len(home) > 1000


def test_ground_no_ring_is_near_is_left_unplaced_by_every_lookup():
    """Being able to find a nearest chiefdom is not a reason to answer with it.

    One tolerance governs this, and it is the drawing error of a border: a
    point outside every ring by more than that is ground this toolkit cannot
    place, and it says so.
    """
    from groundwater.coverage import (
        CHIEFDOM_EDGE_TOLERANCE_M,
        chiefdom_of_point,
        district_of_point,
        load_chiefdom_district,
        load_chiefdom_polys,
        nearest_chiefdom_index,
    )
    from groundwater.mapping import regional
    from groundwater.mapping.regional import district_of

    polys = load_chiefdom_polys()
    crosswalk = load_chiefdom_district()
    rings = [poly.rings for poly in polys]

    for lat, lon in ((8.0, -14.0),       # offshore
                     (9.4, -10.2)):      # across the Guinea border
        assert chiefdom_of(lat, lon) == ("", "")
        assert district_of(lat, lon) == ""
        assert chiefdom_of_point(lat, lon, polys) == ""
        assert district_of_point(lat, lon, polys, crosswalk) == ""
        assert nearest_chiefdom_index(lon, lat, rings) is None

    assert nearest_chiefdom_index(-10.2, 9.4, rings, 90_000.0) is not None
    assert CHIEFDOM_EDGE_TOLERANCE_M == 50.0
    # the number is one number: the mapping lookups use the coverage constant
    # rather than keeping a second copy of it that could drift.
    assert regional.CHIEFDOM_EDGE_TOLERANCE_M is CHIEFDOM_EDGE_TOLERANCE_M


def test_a_name_written_another_way_still_finds_its_chiefdom():
    """Field sheets carry the census spelling, the boundary file's spelling, or
    the name from before the chiefdoms were divided in 2017."""
    from groundwater.mapping.regional import chiefdoms_named

    assert chiefdoms_named("kaffu bullom") == ("Kaffu Bullom",)
    assert chiefdoms_named("Bagbwe(Bagbe)") == ("Bagbwe",)               # the census
    assert chiefdoms_named("Sanda Magbolont") == ("Sanda Magbolontor",)  # the release
    # one chiefdom until 2017, two today: both are the ground it means
    assert chiefdoms_named("Makari Gbanti") == ("Gbanti (Bombali)", "Makari")
    assert chiefdoms_named("Atlantis") == chiefdoms_named(" - ") == ()
    # a space, a hyphen or a bracket more or less is the same name
    for written, name in (("Loko Masama", "Lokomasama"), ("Dembelia-Sinkunia", "Dembelia Sinkunia"),
                          ("Kholifa Mamuntha/ Mayosso", "Kholifa Mamuntha Mayosso"),
                          ("Pejeh(Futa peje", "Pejeh (Futa Peje)"), ("Ngowahun", "N'gowahun")):
        assert chiefdoms_named(written) == (name,), written
    assert chiefdoms_named("Port Loko City") == ("Maforki",)             # the chiefdom it lies in


def test_a_chiefdom_divided_in_2017_is_all_of_its_parts():
    """An old sheet names the whole, with the district of that day.

    The full names were not in the table, or stood for the 20 and 12 square
    kilometres the boundary file still files under them, and the parts that
    lie in another district today were left out of the map.
    """
    from groundwater.mapping import area_window
    from groundwater.mapping.regional import chiefdoms_named
    from groundwater.models import SiteMetadata

    whole = {
        ("Gbanti Kamaranka", "Bombali"): {"Gbanti (Karene)", "Kamaranka"},
        ("Folosaba Dembelia", "Koinadugu"): {"Dembelia", "Folosaba"},         # both in Falaba today
        ("Malal Mara", "Tonkolili"): {"Malal", "Mara"},
        ("TMS", "Port Loko"): {"Makama", "Safroko", "Tinkatopa"},
        ("Bureh Kasseh Maconteh", "Port Loko"): {"Bureh", "Bureh Kasseh Maconteh", "Kasseh", "Makonteh"},
        ("Gbendembu Ngowahun", "Bombali"): {"Gbendembu", "Gbendembu Ngowahun", "N'gowahun"},
    }
    for (written, district), parts in whole.items():
        assert set(chiefdoms_named(written, district)) == parts, written
        assert set(chiefdoms_named(written)) == parts, written
    window = area_window(SiteMetadata(chiefdom="Bureh Kasseh Maconteh", district="Port Loko"))
    assert window is not None and window.radius_km > 20.0                      # it was 12 km on the smallest piece
    # a name a chiefdom of today carries is that chiefdom, whatever was divided off it
    assert chiefdoms_named("Sengbe", "Koinadugu") == ("Sengbe",)


def test_a_name_that_chiefdoms_share_is_settled_by_the_district():
    """Koya is a chiefdom of Kenema, another of Port Loko, 170 km apart, and
    the short name of Koya Rural in the Western Area."""
    from groundwater.mapping import area_window
    from groundwater.mapping.regional import chiefdoms_named
    from groundwater.models import SiteMetadata

    assert chiefdoms_named("Koya") == ("Koya (Kenema)", "Koya (Port Loko)", "Koya Rural")
    assert chiefdoms_named("Koya", "Port Loko") == ("Koya (Port Loko)",)
    for district in ("Western Area Rural", "Western Area"):
        assert chiefdoms_named("Koya", district) == ("Koya Rural",)
    # there is none in Bo, so the map is of Bo and not of the other three
    assert chiefdoms_named("Koya", "Bo") == ()
    assert area_window(SiteMetadata(chiefdom="Koya", district="Bo")) == area_window(SiteMetadata(district="Bo"))
    # a district nobody can read says nothing of which
    assert len(chiefdoms_named("Koya", "Atlantis")) == 3
    west = area_window(SiteMetadata(chiefdom="Koya", district="Port Loko"))
    east = area_window(SiteMetadata(chiefdom="Koya", district="Kenema"))
    assert west is not None and east is not None
    assert west.label == east.label == "Koya chiefdom"
    assert west.lon < -12.5 and east.lon > -11.6
    # with no district all are framed, and the label says which they are
    any_of_them = area_window(SiteMetadata(chiefdom="Koya"))
    assert any_of_them is not None
    assert any_of_them.label == "Koya (Kenema), Koya (Port Loko) and Koya Rural chiefdoms"


def test_baoma_is_known_under_its_usual_spelling():
    """The census and the boundary file both write Boama, and a sheet that said
    Baoma was mapped as the whole of Bo District without a word."""
    from groundwater.mapping.regional import chiefdoms_named

    assert chiefdoms_named("Baoma", "Bo") == chiefdoms_named("Boama") == ("Boama",)


def test_every_spelling_in_the_names_table_leads_to_a_chiefdom_of_today():
    import csv
    import io
    from importlib import resources

    text = (resources.files("groundwater") / "data" / "sl_chiefdom_names.csv").read_text(encoding="utf-8")
    today = {area.name for area in load_chiefdoms()}
    rows = list(csv.DictReader(io.StringIO(text)))
    assert {row["basis"] for row in rows} == {
        "boundary release", "2015 census", "before 2017", "short form", "usual spelling"}
    assert not [row for row in rows if row["chiefdom"] not in today]
