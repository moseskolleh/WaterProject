"""Regional context maps: where a site is, and the ground under it.

The thematic layers are real, freely licensed datasets bundled as package
data (see ``web/build_geodata.py`` for the reproducible preparation):

- ``data/sl_geology_usgs.geojson``: the USGS Geologic Map of Africa
  (geo2_7g, Open-File Report 97-470A; public domain, 1:5,000,000
  scale) clipped to the Sierra Leone window, keeping the dataset's
  own unit codes, names, eras and colours.
- ``data/sl_hydrogeology_bgs.geojson``: aquifer type and productivity from
  the BGS Africa Groundwater Atlas (OR/21/063, CC BY-SA 4.0).
- ``data/sl_boundaries_cod_ab.topojson``: the country, its sixteen districts
  and its chiefdoms as they are today, from the common operational dataset
  OCHA keeps with Statistics Sierra Leone (CC BY 3.0 IGO), prepared by
  ``web/build_basemap.py``.

Every map is drawn over the bundled ground - coast, relief, rivers, roads
and towns - by :mod:`.basemap`, and carries the attribution of its sources.
The loaders accept a replacement GeoJSON path, so newer or survey grade data
can be dropped in without code changes.
"""

from __future__ import annotations

import csv
import functools
import io
import math
import re
from dataclasses import dataclass, field
from pathlib import Path
from collections.abc import Iterable, Sequence
from typing import Any

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import PathPatch
from matplotlib.path import Path as MplPath

from .._geometry import RingIndex, point_in_ring
from .._resources import bundled_boundaries, bundled_json, bundled_text
from ..config import HouseStyle
from ..coverage import (
    CHIEFDOM_EDGE_TOLERANCE_M,
    POPULATION_CREDIT,
    _ring_distances_m,
    load_service_classes,
    nearest_chiefdom_index,
    service_class_of,
)
from ..models import SiteMetadata
from ..plotting import figure_context
from ..text import phrase
from ..waterpoints import WPDX_CREDIT
from . import cartography as carto
from .basemap import (
    ADMIN_CREDIT,
    Box,
    Key,
    Line,
    MapSheet,
    country_box,
    credits_for_ground,
    cut_path,
    in_box,
    key_for_ground,
    marker_style,
    on_known_ground,
    style_colour,
    window_box,
)
from .lithology import LITHOLOGY_CREDIT, lithology_for, region_of  # noqa: F401

GEOLOGY_CREDIT = "Geology: USGS Geologic Map of Africa (1:5M), public domain"
HYDRO_CREDIT = (
    "Hydrogeology: BGS Africa Groundwater Atlas (OR/21/063), CC BY-SA 4.0"
)

# Order for the geology legend, oldest last.
_ERA_ORDER = ("Cenozoic", "Mesozoic", "Paleozoic", "Precambrian", "Non-geological")


@dataclass
class GeologyUnit:
    """One polygon of the geological map."""

    glg: str  # USGS unit code, e.g. "pCm"
    unit: str  # unit name from the dataset, e.g. "Precambrian"
    era: str
    color: str
    ring: np.ndarray  # (n, 2) lon/lat outer ring
    #: The interior rings this polygon is cut by, if any. A hole used to be
    #: emitted as a filled polygon of its own carrying the parent's code, so
    #: it was painted over the unit it should have exposed: the dolerite
    #: dykes in Kono, Koinadugu and Falaba disappeared under the Precambrian
    #: they cut (ROADMAP data-ingestion-6).
    holes: tuple = ()


@dataclass
class AdminArea:
    level: str  # "ADM0" | "ADM2" | "ADM3"
    name: str
    rings: list[np.ndarray] = field(default_factory=list)
    district: str = ""  # parent district, for ADM3 chiefdoms
    # interior rings per part, aligned with ``rings``. Only the point tests
    # use them: Nongowa encloses Kenema Town, and ignoring the hole labelled
    # every site in the town with the rural chiefdom around it.
    holes: list[list[np.ndarray]] = field(default_factory=list)

    @property
    def label(self) -> str:
        """The name as a map writes it: see :func:`chiefdom_label`."""
        return chiefdom_label(self.name)

    @property
    def label_point(self) -> tuple[float, float]:
        """Centroid of the largest ring (shoelace)."""
        best = max(self.rings, key=lambda r: abs(_ring_area(r)))
        return _ring_centroid(best)


def chiefdom_label(name: str) -> str:
    """A chiefdom's name without the district two of a name are told apart by.

    There is a Koya in Kenema and another in Port Loko, so the layer calls
    them "Koya (Kenema)" and "Koya (Port Loko)". A map shows the district
    already.
    """
    return name.partition(" (")[0]


def _ring_area(ring: np.ndarray) -> float:
    x, y = ring[:, 0], ring[:, 1]
    return 0.5 * float(np.sum(x[:-1] * y[1:] - x[1:] * y[:-1]))


def _ring_centroid(ring: np.ndarray) -> tuple[float, float]:
    x, y = ring[:, 0], ring[:, 1]
    cross = x[:-1] * y[1:] - x[1:] * y[:-1]
    area = np.sum(cross) / 2.0
    if abs(area) < 1e-12:
        return float(x.mean()), float(y.mean())
    cx = np.sum((x[:-1] + x[1:]) * cross) / (6.0 * area)
    cy = np.sum((y[:-1] + y[1:]) * cross) / (6.0 * area)
    return float(cx), float(cy)


# A bundled layer is parsed once per process and shared with coverage:
# district_of and chiefdom_of used to re-read and re-parse the GeoJSON on
# every Streamlit rerun. The loaders below build their own arrays from the
# parsed dict and never change it.
_read_geojson = bundled_json


def load_geology(path: str | Path | None = None) -> list[GeologyUnit]:
    """The USGS geology polygons for the Sierra Leone window."""
    data = _read_geojson("sl_geology_usgs.geojson", path)
    units: list[GeologyUnit] = []
    for feature in data.get("features", []):
        props = feature.get("properties", {})
        geom = feature.get("geometry", {})
        polys = (
            geom["coordinates"]
            if geom.get("type") == "MultiPolygon"
            else [geom.get("coordinates", [])]
        )
        for poly in polys:
            if not poly:
                continue
            units.append(
                GeologyUnit(
                    glg=props.get("glg", ""),
                    unit=props.get("unit", props.get("glg", "unit")),
                    era=props.get("era", ""),
                    color=props.get("color", "#CCCCCC"),
                    ring=np.asarray(poly[0], dtype=float),
                    holes=tuple(
                        np.asarray(hole, dtype=float) for hole in poly[1:]
                    ),
                )
            )
    return units


def load_hydrogeology(path: str | Path | None = None) -> list[GeologyUnit]:
    """The BGS aquifer type and productivity polygons.

    Returned as :class:`GeologyUnit` items: ``glg`` carries the BGS
    combined code (for example ``B-L``), ``unit`` the readable label
    and ``era`` the underlying geology class.
    """
    data = _read_geojson("sl_hydrogeology_bgs.geojson", path)
    units: list[GeologyUnit] = []
    for feature in data.get("features", []):
        props = feature.get("properties", {})
        geom = feature.get("geometry", {})
        polys = (
            geom["coordinates"]
            if geom.get("type") == "MultiPolygon"
            else [geom.get("coordinates", [])]
        )
        for poly in polys:
            if not poly:
                continue
            units.append(
                GeologyUnit(
                    glg=props.get("code", ""),
                    unit=props.get("unit", "unit"),
                    era=props.get("geology", ""),
                    color=props.get("color", "#CCCCCC"),
                    ring=np.asarray(poly[0], dtype=float),
                    holes=tuple(
                        np.asarray(hole, dtype=float) for hole in poly[1:]
                    ),
                )
            )
    return units


def load_admin(path: str | Path | None = None) -> tuple[AdminArea, list[AdminArea]]:
    """The national outline and the sixteen district polygons."""
    if path is None:
        features = [*bundled_boundaries("country")["features"],
                    *bundled_boundaries("districts")["features"]]
    else:
        features = _read_geojson("", path).get("features", [])
    outline: AdminArea | None = None
    districts: list[AdminArea] = []
    for feature in features:
        props = feature.get("properties", {})
        geom = feature.get("geometry", {})
        polys = (
            geom["coordinates"]
            if geom.get("type") == "MultiPolygon"
            else [geom.get("coordinates", [])]
        )
        area = AdminArea(
            level=props.get("level", "ADM2"),
            name=props.get("name", ""),
            rings=[np.asarray(p[0], dtype=float) for p in polys if p],
        )
        if area.level == "ADM0":
            outline = area
        else:
            districts.append(area)
    if outline is None:
        raise ValueError("admin dataset has no ADM0 outline feature")
    return outline, districts


def district_of(
    lat: float, lon: float, admin_path: str | Path | None = None
) -> str:
    """The district containing a point, as the districts are today.

    The answer is the chiefdom's, from :func:`chiefdom_of`: one lookup, one
    answer, and the same one the coverage tables use. Returns an empty
    string when no chiefdom is near enough to place the point (offshore,
    across the border, wrong coordinates). A replacement district layer
    passed as ``admin_path`` is read as given: it is the caller's own layer.
    """
    if admin_path is None:
        return chiefdom_of(lat, lon)[1]
    hit = RingIndex(load_admin(admin_path)[1]).locate(lon, lat)
    return hit.name if hit is not None else ""


def _plain_name(written: str) -> str:
    """A name by its letters and digits alone, which is how two are compared:
    a sheet has "Dembelia-Sinkunia" and the census "Loko Masama"."""
    return re.sub(r"[^a-z0-9]", "", (written or "").lower())


@functools.lru_cache(maxsize=1)
def _written_names() -> tuple[tuple[str, str, str], ...]:
    """The other ways a chiefdom is written: ``(as written, chiefdom, basis)``.

    The census spells some its own way, the boundary release cuts some
    short, and the chiefdoms split in 2017 still stand on older sheets
    under the name of the whole.
    """
    text = bundled_text("sl_chiefdom_names.csv")
    return tuple(
        (_plain_name(row["written"]), row["chiefdom"].strip(), row["basis"].strip())
        for row in csv.DictReader(io.StringIO(text))
    )


def chiefdoms_named(written: str, district: str = "") -> tuple[str, ...]:
    """The chiefdoms of today a written name covers, in the layer's order.

    Usually one. "Makari Gbanti" was split in 2017 and is two, and a chiefdom
    split then is all of its parts, whatever district each is in today.
    "Koya" is three chiefdoms in three districts, and ``district``, as the
    sheet gives it, says which. Empty when nothing answers to the name, or
    nothing in the district stated: the map is then the district's.
    """
    wanted = _plain_name(written)
    if not wanted:
        return ()
    areas = _cached_chiefdoms()
    listed = {name: basis for other, name, basis in _written_names() if other == wanted}
    if not listed:
        return tuple(area.name for area in areas if _plain_name(area.name) == wanted)
    found = [area for area in areas if area.name in listed]
    # a district the layer does not know says nothing of where the site is
    there = {area.district for area in areas} & set(_district_named(district)[1])
    if there and "before 2017" not in listed.values():
        found = [area for area in found if area.district in there]
    return tuple(area.name for area in found)


def load_chiefdoms(path: str | Path | None = None) -> list[AdminArea]:
    """The chiefdom (ADM3) polygons as they are today, each with its district."""
    data = (bundled_boundaries("chiefdoms") if path is None
            else _read_geojson("", path))
    areas: list[AdminArea] = []
    for feature in data.get("features", []):
        props = feature.get("properties", {})
        geom = feature.get("geometry", {})
        polys = (
            geom["coordinates"]
            if geom.get("type") == "MultiPolygon"
            else [geom.get("coordinates", [])]
        )
        rings = [np.asarray(p[0], dtype=float) for p in polys if p]
        holes = [
            [np.asarray(r, dtype=float) for r in p[1:]] for p in polys if p
        ]
        if rings:
            areas.append(
                AdminArea(
                    level="ADM3",
                    name=props.get("name", ""),
                    rings=rings,
                    district=props.get("district", ""),
                    holes=holes,
                )
            )
    return areas


def chiefdom_of(
    lat: float, lon: float, path: str | Path | None = None
) -> tuple[str, str]:
    """The chiefdom and its district containing a point.

    Returns ``(chiefdom, district)`` or ``("", "")`` when no chiefdom is
    near the point.

    The bundled rings share their borders exactly, so inside the country
    there is no gap between two of them. The shore is where a point can
    still fall just outside: a village on a beach is metres from the drawn
    coast, and it is placed on the chiefdom whose ring is nearest when that
    is within :data:`CHIEFDOM_EDGE_TOLERANCE_M`. Anything further out gets
    nothing, and saying so is the honest answer (ROADMAP data-ingestion-7).
    """
    if path is None:
        areas, index = _cached_chiefdoms(), _cached_chiefdom_index()
    else:
        areas = load_chiefdoms(path)
        index = RingIndex(areas)
    # the first chiefdom in the layer's order that holds the point, enclaves
    # honoured: Kenema Town is a hole in Nongowa
    hit = index.locate(lon, lat)
    if hit is not None:
        return hit.name, hit.district
    near = nearest_chiefdom_index(
        lon, lat, (area.rings for area in areas), CHIEFDOM_EDGE_TOLERANCE_M
    )
    if near is None:
        return "", ""
    area = areas[near]
    return area.name, area.district


@functools.lru_cache(maxsize=1)
def _cached_chiefdoms() -> tuple:
    """The bundled chiefdom areas, built once; callers only read them."""
    return tuple(load_chiefdoms())


@functools.lru_cache(maxsize=1)
def _cached_chiefdom_index() -> RingIndex:
    """The bundled chiefdom rings and their bounding boxes, indexed once."""
    return RingIndex(_cached_chiefdoms())


def near_districts(
    lat: float, lon: float, districts: Iterable[str], tolerance_m: float
) -> bool:
    """Whether a point is inside, or within ``tolerance_m`` of, these districts.

    A district is its chiefdoms, the same rings :func:`chiefdom_of` places a
    point by, and the distance is to the ring as a line, measured as the
    seam lookup measures it.
    """
    wanted = set(districts)
    rings = []
    for area in _cached_chiefdoms():
        if area.district not in wanted:
            continue
        for i, ring in enumerate(area.rings):
            inner = area.holes[i] if i < len(area.holes) else []
            if point_in_ring(lon, lat, ring) and not any(
                point_in_ring(lon, lat, hole) for hole in inner
            ):
                return True
            rings.append(ring)
    return nearest_chiefdom_index(lon, lat, [rings], tolerance_m) is not None


def _unit_patch(unit: GeologyUnit, **kwargs):
    """The polygon, with the ground its holes cut left unpainted.

    A hole used to be a filled polygon of its own carrying the parent's
    code, drawn over the unit it should have exposed. Now it is a hole, and
    a compound path is what makes it one: the interior rings wind against
    the outer one so matplotlib leaves them open instead of filling them.
    """
    if not unit.holes:
        return plt.Polygon(unit.ring, closed=True, **kwargs)
    return PathPatch(cut_path(unit.ring, unit.holes), **kwargs)


def _point_in_unit(lon: float, lat: float, unit: GeologyUnit) -> bool:
    """Inside the polygon, and not in a hole that cuts it.

    A hole is ground the unit does not cover - a dyke cutting the country
    rock, a window of something else - so a point in one is not on this
    unit, whatever the outer ring says.
    """
    if not point_in_ring(lon, lat, unit.ring):
        return False
    return not any(point_in_ring(lon, lat, hole) for hole in unit.holes)


def geology_unit_at(lat: float, lon: float,
                    path: str | Path | None = None) -> GeologyUnit | None:
    """The USGS geology polygon under a point, or None outside the layer.

    A report used to choose its geology paragraph by the substring
    "western" in the district name, and said "Freetown Basic Complex" of a
    site its own map placed on the Bullom Group.
    """
    for unit in load_geology(path):
        if _point_in_unit(lon, lat, unit):
            return unit
    return None


def aquifer_unit_at(lat: float, lon: float,
                    path: str | Path | None = None) -> GeologyUnit | None:
    """The BGS aquifer type and productivity polygon under a point."""
    for unit in load_hydrogeology(path):
        if _point_in_unit(lon, lat, unit):
            return unit
    return None


#: The codes the two layers give a river, a lake or an estuary.
_WATER_CODES = frozenset({"H2O", "n/a"})

#: How far from a site its nearest unit is still named, in km. The coastal
#: units stop as much as 5.4 km short of a village on the coast; the next
#: ones, on the Banana and the Turtle Islands, are 9 km and more from any
#: rock mapped.
NEAREST_UNIT_KM = 6.0


def _without_water(units: list[GeologyUnit]) -> list[GeologyUnit]:
    """The rocks or the aquifers of a layer. Both layers also carry areas they
    call water, up to 5 km wide along the rivers and most of it dry land: a
    town on one was said to stand on "Surface water"."""
    return [unit for unit in units if unit.glg not in _WATER_CODES]


def _nearest_unit(units: list[GeologyUnit], lat: float,
                  lon: float) -> tuple[GeologyUnit, float] | None:
    """The unit under a point, or the nearest within ``NEAREST_UNIT_KM``, and
    how far off it is in km: 0 where the point is on it."""
    point = np.array([[lon, lat]], dtype=float)
    best: tuple[GeologyUnit, float] | None = None
    for unit in _without_water(units):
        if _point_in_unit(lon, lat, unit):
            return unit, 0.0
        km = min(float(_ring_distances_m(point, ring)[0]) for ring in (unit.ring, *unit.holes)) / 1000.0
        if km <= NEAREST_UNIT_KM and (best is None or km < best[1]):
            best = (unit, km)
    return best


def rock_near(lat: float, lon: float) -> tuple[GeologyUnit, float] | None:
    """The USGS geology unit at a site or near it, and its distance in km.

    At 1:5,000,000 the layer stops short of the shore, and it has water where
    a wide valley is; the site is then named by the nearest rock, with its
    distance. ``None`` where there is no rock within ``NEAREST_UNIT_KM``.
    """
    return _nearest_unit(load_geology(), lat, lon)


def aquifer_near(lat: float, lon: float) -> tuple[GeologyUnit, float] | None:
    """The same of the BGS aquifer classes."""
    return _nearest_unit(load_hydrogeology(), lat, lon)


def _unit_district(unit: GeologyUnit) -> str:
    """The district a polygon lies in, for the crosswalk that names it.

    The crosswalk used to be scoped by the site's district, so the same
    Freetown Complex polygon was "Freetown Layered Complex" on a Rokel map
    and "Paleozoic Igneous", the age the crosswalk itself calls wrong, on
    a Kuntolo map 100 km away. A polygon is where it is.
    """
    lon, lat = _ring_centroid(unit.ring)
    found = district_of(lat, lon)
    if found:
        return found
    # a polygon straddling the border can have its centroid abroad; any
    # vertex inside the country places it
    for vlon, vlat in unit.ring[:: max(1, len(unit.ring) // 24)]:
        found = district_of(float(vlat), float(vlon))
        if found:
            return found
    return ""


def _site_lonlat(site: SiteMetadata) -> tuple[float, float] | None:
    latlon = site.latlon
    if latlon is None:
        return None
    lat, lon = latlon
    return lon, lat


@dataclass
class AreaWindow:
    """Where to centre a local map, and how wide to make it.

    A site with a GPS fix gives a point. A site with only a chiefdom or a
    district recorded still gives an area, and an area is what most of
    these maps are actually asked for: the reader wants to know where in
    the country this is and what the ground is like around it. Only a
    project with neither falls back to the national extent.
    """

    lon: float
    lat: float
    radius_km: float
    label: str
    #: True when the centre is a real GPS fix rather than an area centroid
    exact: bool = True


def _ring_span_km(rings: list[np.ndarray]) -> float:
    pts = np.concatenate(rings)
    lat = float(np.mean(pts[:, 1]))
    dlat = float(pts[:, 1].max() - pts[:, 1].min()) * 111.32
    dlon = (float(pts[:, 0].max() - pts[:, 0].min()) * 111.32
            * math.cos(math.radians(lat)))
    return max(dlat, dlon) / 2.0


def _extent_window(rings: list[np.ndarray]) -> tuple[float, float, float]:
    """The middle of the rings' combined extent, and its half-span in km."""
    pts = np.concatenate(rings)
    lon = float(pts[:, 0].min() + pts[:, 0].max()) / 2.0
    lat = float(pts[:, 1].min() + pts[:, 1].max()) / 2.0
    return lon, lat, _ring_span_km(rings)


def _district_named(name: str) -> tuple[str, tuple[str, ...]]:
    """What a district written on a sheet covers, and what a map calls it.

    Read with :func:`~groundwater.ingestion.checks.match_district`, as the
    consistency check reads it, so "Port Loko District" is Port Loko and
    "Western Area" is the region's two districts. The window and the
    locator used to compare the name as typed with the layer's own names,
    so both of those got no map at all, and the report said that no
    administrative area was recorded right after naming it. A name the
    matcher cannot resolve is kept as written, for a replacement boundary
    layer that spells its districts its own way.
    """
    # imported here: the ingestion package brings every sheet reader with
    # it, and a map should not load them to read a district's name
    from ..ingestion.checks import district_label, match_district

    written = (name or "").strip()
    if not written:
        return "", ()
    resolved = match_district(written)[0]
    return district_label(written), (resolved or (written,))


def _joined_names(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def area_window(
    site: SiteMetadata | None,
    radius_km: float | None = None,
    admin_path: str | Path | None = None,
    chiefdom_path: str | Path | None = None,
) -> AreaWindow | None:
    """The window a local map of this site should cover, if there is one."""
    if site is None:
        return None
    lonlat = _site_lonlat(site)
    if lonlat is not None:
        return AreaWindow(lonlat[0], lonlat[1], radius_km or 40.0,
                          site.community or "the site", True)
    named = set(chiefdoms_named(site.chiefdom, site.district))
    written = (site.chiefdom or "").strip().lower()
    areas = [area for area in load_chiefdoms(chiefdom_path)
             if area.name in named or (written and area.name.strip().lower() == written)]
    if len(areas) == 1:
        lon, lat = areas[0].label_point
        return AreaWindow(lon, lat,
                          max(_ring_span_km(areas[0].rings) * 1.35, 12.0),
                          f"{areas[0].label} chiefdom", False)
    if areas:
        # a chiefdom split since the sheet was printed, all of its parts; or a
        # name two chiefdoms share on a sheet that gives no district
        lon, lat, span = _extent_window([r for area in areas for r in area.rings])
        labels = [area.label for area in areas]
        if len(set(labels)) < len(labels):
            labels = [area.name for area in areas]
        return AreaWindow(lon, lat, max(span * 1.35, 12.0),
                          f"{_joined_names(labels)} chiefdoms", False)
    label, names = _district_named(site.district)
    if not names:
        return None
    _, districts = load_admin(admin_path)
    by_name = {area.name.strip().lower(): area for area in districts}
    homes = [by_name[name.lower()] for name in names if name.lower() in by_name]
    if not homes:
        return None
    if len(homes) == 1:
        lon, lat = homes[0].label_point
        return AreaWindow(lon, lat,
                          max(_ring_span_km(homes[0].rings) * 1.2, 20.0),
                          label, False)
    # a region is its districts together, framed on the middle of the whole,
    # because no one part of it is the centre
    lon, lat, span = _extent_window([r for area in homes for r in area.rings])
    return AreaWindow(lon, lat, max(span * 1.2, 20.0), label, False)


def _local_box(window: AreaWindow) -> Box:
    """The ground a local map covers.

    A position off the bundled ground has no such map: nothing is known
    there, and drawn all the same it was a blank sea named the Atlantic
    Ocean, in the middle of Ivory Coast. It is a zone typed wrongly that
    puts a site there, so that is what is said in place of the map.
    """
    if not on_known_ground(window.lon, window.lat):
        from ..ingestion.checks import outside_country_sentence

        raise ValueError(outside_country_sentence(window.lat, window.lon))
    return window_box(window.lon, window.lat, window.radius_km)


def _ring_meets_country(ring: np.ndarray, country: list[np.ndarray],
                        holes: tuple = (), box: Box | None = None) -> bool:
    """Does this unit polygon cover any ground inside Sierra Leone?

    The bundled layers are clipped to a rectangle, not to the border, so
    they carry polygons that lie wholly in Guinea or Liberia - the
    Ordovician and Silurian of the Bove Basin are entirely across the
    northern border, inside the window only because the clip box reaches
    10.15 N. Everything outside the country is masked away when the map
    is drawn, so those units are invisible; listing them in the key sends
    a reader hunting the map for a colour that is not on it.

    Cheap and symmetric: a unit vertex inside the country, or a border
    vertex inside the unit. That misses only the case where the two
    outlines cross without either carrying a vertex inside the other,
    which no polygon pair in these layers does. A border vertex in one of
    the unit's ``holes`` is not inside the unit - some other unit covers
    that ground - which is how the browser's ``unitShows`` reads it.

    With a ``box`` it is asked of the ground inside that window alone, of
    which the corners of the window and the places where an outline leaves
    it are points too. A unit that is in the window out at sea or across the
    border, and in the country somewhere else, is not on that map.
    """
    rings = (ring, *holes)
    if _covered(country, _outline_in(rings, box)).any() or _covered(rings, _outline_in(country, box)).any():
        return True
    if box is None:
        return False
    corners = np.array([(x, y) for x in (box[0], box[2]) for y in (box[1], box[3])])
    return bool((_covered(country, corners) & _covered(rings, corners)).any())


def _outline_in(rings: Iterable[np.ndarray], box: Box | None) -> np.ndarray:
    """The points of some outlines in a window, and those where they leave it."""
    points = [np.empty((0, 2))]
    for ring in rings:
        if box is None:
            points.append(ring)
            continue
        points.append(ring[(ring[:, 0] > box[0]) & (ring[:, 0] < box[2])
                           & (ring[:, 1] > box[1]) & (ring[:, 1] < box[3])])
        for axis, limit in ((0, box[0]), (1, box[1]), (0, box[2]), (1, box[3])):
            crosses = (ring[:-1, axis] < limit) != (ring[1:, axis] < limit)
            start, end = ring[:-1][crosses], ring[1:][crosses]
            share = (limit - start[:, axis]) / (end[:, axis] - start[:, axis])
            at, other = start + share[:, None] * (end - start), 1 - axis
            points.append(at[(at[:, other] > box[other]) & (at[:, other] < box[other + 2])])
    return np.vstack(points)


def _covered(rings: Iterable[np.ndarray], points: np.ndarray) -> np.ndarray:
    """Which of the points lie in these outlines, one inside another being a hole in it."""
    on = np.zeros(len(points), dtype=bool)
    if len(points):
        west, south, east, north = *points.min(axis=0), *points.max(axis=0)
        for ring in rings:
            if (ring[:, 0].max() >= west and ring[:, 0].min() <= east
                    and ring[:, 1].max() >= south and ring[:, 1].min() <= north):
                on ^= MplPath(ring).contains_points(points)
    return on


#: The points a side at which a map is asked for ground that is not mapped:
#: about a millimetre apart on the printed page.
_ASKED = 160


def _clear_of_the_frame(box: Box) -> Box:
    """A window without the half millimetre at its edge that the line of the
    frame is drawn over: what lies there alone is not on the map."""
    across, up = (box[2] - box[0]) / _ASKED / 2, (box[3] - box[1]) / _ASKED / 2
    return box[0] + across, box[1] + up, box[2] - across, box[3] - up


def _unmapped_land_in_view(outline: AdminArea, units: list[GeologyUnit], box: Box) -> bool:
    """Is there ground in view that the source layer draws no polygon for?

    The bundled layers stop short of the coast in places - the Bullom
    shore and the Sherbro estuaries most of all - and that ground is
    painted the not-mapped tint. Beige with nothing in the key leaves a
    reader guessing whether it is sea, a gap, or a unit whose colour they
    have misread, so the key has to carry it. Only when it is actually on
    screen, though: a window over the interior has no gaps in it and a
    legend entry for something not on the map is its own small lie. The
    points are close enough to find the strips left open between two rocks.
    """
    x0, y0, x1, y1 = _clear_of_the_frame(box)
    xs = np.linspace(x0, x1, _ASKED)
    ys = np.linspace(y0, y1, _ASKED)
    grid = np.meshgrid(xs, ys)
    pts = np.column_stack([grid[0].ravel(), grid[1].ravel()])
    # the units first: their outlines are short, the country's is long, and
    # it is then asked at the few points that no unit covers
    for unit in units:
        covered = MplPath(unit.ring).contains_points(pts)
        # ground a hole cuts out is not covered by this unit, so it stays in
        # the running as ground the layer maps nothing for
        for hole in unit.holes:
            covered &= ~MplPath(hole).contains_points(pts)
        pts = pts[~covered]
    land = np.zeros(len(pts), dtype=bool)
    for ring in outline.rings:
        land |= MplPath(ring).contains_points(pts)
    for parts in outline.holes:
        for hole in parts:
            land &= ~MplPath(hole).contains_points(pts)
    return bool(land.any())


def _units_in_view(units: list[GeologyUnit], outline: AdminArea, box: Box) -> list[GeologyUnit]:
    """The units that cover ground of the country inside a window. What the
    layers call water is no unit: left out, it shows as land they do not map,
    with the real river on it."""
    box = _clear_of_the_frame(box)
    return [unit for unit in _without_water(units)
            if _ring_in_box(unit.ring, box)
            and _ring_meets_country(unit.ring, outline.rings, unit.holes, box)]


def _unit_keys(units: list[GeologyUnit], outline: AdminArea, box: Box, district: str | None,
               credit: str, *, name_lithology: bool = True, label_with_code: bool = True,
               source_colours: bool = False) -> tuple[list[Key], list[str], list[str]]:
    """The key of the units in a window, the notes it needs and its credits.

    A unit is called what the rock is, where the crosswalk knows; by the
    source's own wording where it does not, because a guess in a key is worse
    than a coarse truth. The crosswalk is scoped by where the polygon is, not
    by the site's ``district``. The youngest comes first and the basement
    last, and then the land the source draws nothing for, named rather than
    left as an unexplained tint.
    """
    keys: dict[str, tuple[tuple[int, str], Key]] = {}
    notes: list[str] = []
    named = False
    for unit in units:
        rock = lithology_for(unit.glg, _unit_district(unit) or district) if name_lithology else None
        label = f"{unit.unit} ({unit.glg})" if label_with_code and unit.glg else unit.unit
        if rock is not None:
            named = True
            label, note = rock.legend_label(unit.unit, unit.glg), rock.provenance_note(unit.unit)
            if note and note not in notes:
                notes.append(note)
        era = _ERA_ORDER.index(unit.era) if unit.era in _ERA_ORDER else 99
        keys.setdefault(label, ((era, unit.glg), Key(
            label, "area", carto.geology_colour(unit.glg, unit.color, source_colours))))
    if _unmapped_land_in_view(outline, units, box):
        gap = phrase("maps.key_not_mapped")
        keys[gap] = ((100, "~"), Key(gap, "area", carto.NOT_MAPPED))
        notes.append(phrase("maps.note_not_mapped"))
    credits = [credit] if keys else []
    if named:
        credits.append(LITHOLOGY_CREDIT)
    return [key for _, key in sorted(keys.values(), key=lambda row: row[0])], notes, credits


def _plot_units_map(
    units: list[GeologyUnit],
    credit: str,
    legend_title: str,
    scope_word: str,
    site: SiteMetadata | None,
    path: str | Path | None,
    style: HouseStyle | None,
    radius_km: float | None,
    admin_path: str | Path | None,
    title: str | None,
    label_with_code: bool,
    source_scale: int | None,
    publisher_note: str = "",
    name_lithology: bool = True,
    prefer_source_colours: bool = False,
):
    """Shared renderer for the unit-coloured maps (geology, hydrogeology)."""
    style = style or HouseStyle()
    outline, _ = load_admin(admin_path)
    # The window is settled before anything is drawn, because it decides
    # which units are on this map. Drawing them all first and zooming
    # afterwards built the legend from the whole country: a 10 km window
    # over the Freetown peninsula listed Ordovician, Silurian and
    # Precambrian formations alongside the two units actually under the
    # site, and a reader has no way to tell which two those were.
    window = area_window(site, radius_km, admin_path) if radius_km else None
    box = _local_box(window) if window is not None else country_box()
    in_view = _units_in_view(units, outline, box)
    # None, not "": an unknown district is not the interior, and the
    # crosswalk treats the two differently
    district = (site.district if site is not None else "") or None
    keys, notes, credits = _unit_keys(
        in_view, outline, box, district, credit, name_lithology=name_lithology,
        label_with_code=label_with_code, source_colours=prefer_source_colours)
    # the Rokel River Group belt sits inside the USGS Precambrian polygon,
    # which the 1:5M map does not separate from the granite around it; the
    # aquifer map beside this one shows the belt as fracture flow in indurated
    # sediments, and a reader comparing the two was given nothing to reconcile
    # them with
    if (name_lithology and any(u.glg == "pCm" for u in in_view)
            and region_of(district) in ("coastal plain", "north and centre")):
        notes.append(
            "The Precambrian polygon here spans both the Leonean "
            "granite-gneiss and the Rokel River Group belt (Port Loko, "
            "Kambia, Moyamba, Tonkolili), which the 1:5,000,000 map does "
            "not separate; the aquifer map shows the belt as fracture flow "
            "in indurated sediments."
        )
    # the window that was drawn, not the one that was asked for: a radius the
    # site could not be placed in falls back to the national map, and a
    # national map carrying "4% of this 60 km window" is a figure asserting
    # something that is not on it
    caveat = _scale_caveat(window.radius_km if window is not None else None,
                           source_scale, publisher_note)
    if keys and caveat:
        notes.append(caveat)
    elif window is not None and not keys:
        # none of the country is in the window, and no unit is on the map
        from ..ingestion.checks import outside_country_sentence

        notes.append(outside_country_sentence(window.lat, window.lon))
    if title is None:
        if window is not None:
            title = f"Local {scope_word.lower()} setting - {window.label}"
            if not window.exact:
                title += " (no site position recorded)"
        elif site is not None and (site.community or ""):
            title = f"{scope_word} map - {site.community}"
        else:
            title = f"{scope_word} map of Sierra Leone"

    own = _own_lines(admin_path)
    with figure_context(style):
        sheet = MapSheet(
            box, style, title=title, notes=notes, key_title=legend_title if keys else "",
            credits=[*credits, *credits_for_ground(box, ("district",), named=True, thematic=True, own=own)],
            key=[*keys, *key_for_ground(box, ("district",), thematic=True, own=own)],
        )
        sheet.ground(land=carto.NOT_MAPPED)
        for unit in in_view:
            sheet.lay(_unit_patch(
                unit,
                facecolor=carto.geology_colour(unit.glg, unit.color, prefer_source_colours),
                edgecolor=carto.LINES["contact"].color,
                lw=carto.LINES["contact"].width, zorder=2,
            ))
        sheet.reference(thematic=True, borders=("district",), own=own)
        spots = _mark_sites(sheet, site)
        if window is not None:
            sheet.inset(spots)
        sheet.scale_and_north(spots)
        sheet.keep_headquarters()
        _name_sites(sheet, site)
        sheet.district_names()
        sheet.places(most=max(6, sheet.detail["places"] // 2))
        sheet.river_names()
        sheet.country_names()
        sheet.finish()
        return sheet.save(path)


def plot_geological_map(
    site: SiteMetadata | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    radius_km: float | None = None,
    geology_path: str | Path | None = None,
    admin_path: str | Path | None = None,
    title: str | None = None,
    name_lithology: bool = True,
    prefer_source_colours: bool = False,
):
    """Geological map from the USGS data, national or zoomed to the site.

    ``radius_km`` zooms to a window around the site (local geological
    setting); leave it ``None`` for the national map.
    """
    return _plot_units_map(
        load_geology(geology_path),
        GEOLOGY_CREDIT,
        "Geological units (USGS)",
        "Geological",
        site, path, style, radius_km, admin_path, title,
        label_with_code=True, source_scale=_USGS_SOURCE_SCALE,
        name_lithology=name_lithology,
        prefer_source_colours=prefer_source_colours,
    )


def plot_hydrogeology_map(
    site: SiteMetadata | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    radius_km: float | None = None,
    hydro_path: str | Path | None = None,
    admin_path: str | Path | None = None,
    title: str | None = None,
):
    """Aquifer type and productivity map from the BGS Atlas data."""
    return _plot_units_map(
        load_hydrogeology(hydro_path),
        HYDRO_CREDIT,
        "Aquifer type and productivity (BGS)",
        "Hydrogeological",
        site, path, style, radius_km, admin_path, title,
        label_with_code=False, source_scale=_BGS_SOURCE_SCALE,
        publisher_note=_BGS_PUBLISHER_NOTE, name_lithology=False,
        prefer_source_colours=True,
    )


def plot_portfolio_map(
    points: list[dict],
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    admin_path: str | Path | None = None,
    title: str = "Borehole portfolio",
):
    """National map of all boreholes coloured by status.

    ``points`` are dicts ``{label, lat, lon, status}`` as produced by
    :func:`groundwater.portfolio.portfolio_points`.
    """
    from ..portfolio import STATUS_COLORS, STATUS_LABELS

    style = style or HouseStyle()
    box = country_box()
    off = [str(p.get("label") or "site") for p in points if not in_box(box, p["lon"], p["lat"])]
    points = [p for p in points if in_box(box, p["lon"], p["lat"])]
    colours = {p.get("status", "other"): STATUS_COLORS.get(p.get("status", "other"),
                                                           STATUS_COLORS["other"])
               for p in points}
    own = _own_lines(admin_path)
    with figure_context(style):
        sheet = MapSheet(
            box, style, title=title,
            credits=credits_for_ground(box, ("district",), named=True, own=own),
            notes=[phrase("maps.note_off_the_map", names=", ".join(off))] if off else (),
            key=[*(Key(STATUS_LABELS.get(status, status), "point", colour, edge="#FFFFFF",
                       size=7.0) for status, colour in colours.items()),
                 *key_for_ground(box, ("district",), own=own)],
        )
        sheet.ground(relief_colour=True)
        sheet.reference(borders=("district",), own=own)
        spots = []
        for point in points:
            lon, lat = point["lon"], point["lat"]
            sheet.marker(lon, lat, "o", 7.5, colours[point.get("status", "other")])
            spots.append((lon, lat))
        sheet.scale_and_north(spots)
        sheet.keep_headquarters()
        _name_points(sheet, points)
        sheet.district_names()
        sheet.peaks()
        sheet.places()
        sheet.river_names()
        sheet.country_names()
        sheet.finish()
        return sheet.save(path)


def plot_admin_map(
    site: SiteMetadata | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    admin_path: str | Path | None = None,
    title: str | None = None,
):
    """Where the site is in the country: its district, the rivers, the roads.

    A site with no position has its district lit and no star, and the key
    says why: a locator map with no locator on it is the kind of figure that
    gets signed off by mistake. A position that is off the map is said under
    it for the same reason.
    """
    from ..ingestion.checks import outside_country_sentence

    style = style or HouseStyle()
    box = country_box()
    _, districts = load_admin(admin_path)
    home_name, home_names = _home_district(site)
    if title is None:
        title = (
            f"Location map - {site.community}"
            + (f", {home_name} District" if home_name else "")
            if site and site.community
            else "Administrative map of Sierra Leone"
        )
    lit = [area for area in districts if area.name.strip().lower() in home_names]
    star, notes = [], []
    lonlat = _site_lonlat(site) if site is not None else None
    if lonlat is not None and in_box(box, *lonlat):
        star = [Key("Site", "point", carto.SITE, edge="#FFFFFF", marker="*", size=9.0)]
    elif lonlat is not None:
        notes = [outside_country_sentence(lonlat[1], lonlat[0])]
    elif site is not None:
        star = [Key(phrase("maps.key_no_position"), "point", "#FFFFFF", edge="#8A8A8A",
                    marker="*", size=8.0)]
    own = _own_lines(admin_path)
    with figure_context(style):
        sheet = MapSheet(
            box, style, title=title, notes=notes,
            credits=credits_for_ground(box, ("district",), named=True, own=own),
            key=[
                *star,
                *([Key(f"{home_name} District" if len(lit) == 1 else home_name, "area",
                       style_colour("home"), edge=style_colour("district"))] if lit else []),
                *key_for_ground(box, ("district",), own=own),
            ],
        )
        sheet.ground(relief_colour=True)
        for area in lit:
            sheet.polygon(area.rings, 2, facecolor=style_colour("home"), alpha=0.62, lw=0)
        sheet.reference(borders=("district",), own=own)
        spots = _mark_sites(sheet, site)
        sheet.scale_and_north(spots)
        sheet.keep_headquarters()
        _name_sites(sheet, site)
        sheet.district_names(home=home_names)
        sheet.peaks()
        sheet.places()
        sheet.river_names()
        sheet.country_names()
        sheet.finish()
        return sheet.save(path)


def _home_district(site: SiteMetadata | None) -> tuple[str, set[str]]:
    """Which district a location map lights, and under what name.

    The position decides when there is one: "Western Area" written on a
    sheet resolves to Western Area Rural from the coordinates. Without a
    position the written name is used, read as the area window reads it:
    "Port Loko District" is Port Loko, and "Western Area" lights both halves
    of the peninsula. Returns the name for the title and the districts to
    light, in lower case.
    """
    if site is None:
        return "", set()
    name = (site.district or "").strip()
    if site.latlon is not None:
        name = district_of(site.latlon[0], site.latlon[1]) or name
    if not name:
        return "", set()
    from ..ingestion.checks import district_display_name

    return district_display_name(name), {n.lower() for n in _district_named(name)[1]}


def _own_lines(admin_path: str | Path | None) -> dict[str, tuple[Line, ...]] | None:
    """The borders of a replacement boundary layer, or None for the bundled ones."""
    if admin_path is None:
        return None
    outline, districts = load_admin(admin_path)
    return {
        "border": tuple(Line.of(ring) for ring in outline.rings),
        "district": tuple(Line.of(ring) for area in districts for ring in area.rings),
        "chiefdom": (),
    }


def _mark_sites(sheet: MapSheet, site: SiteMetadata | None) -> list[tuple[float, float]]:
    """The site's star, over every other mark, and where it is for the
    furniture to stay clear of."""
    lonlat = _site_lonlat(site) if site is not None else None
    if lonlat is None or not in_box(sheet.box, *lonlat):
        return []
    sheet.marker(*lonlat, "*", 14.0, carto.SITE, zorder=7.9)
    return [lonlat]


def _name_sites(sheet: MapSheet, site: SiteMetadata | None) -> None:
    lonlat = _site_lonlat(site) if site is not None else None
    if site is not None and lonlat is not None:
        sheet.marker_name(*lonlat, site.community or "Site", 8.6, carto.SITE,
                          weight="bold", gap=8.0, must=True)


def plot_coverage_choropleth(
    chiefdom_values: dict[str, float],
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    chiefdom_path: str | Path | None = None,
    admin_path: str | Path | None = None,
    title: str = "",
    legend_label: str = "People per functional water point",
    credit: str = ADMIN_CREDIT,
    group_labels: dict[str, str] | None = None,
    data_credits: Sequence[str] = (WPDX_CREDIT, POPULATION_CREDIT),
):
    """Choropleth of unmet water need, one colour per chiefdom polygon.

    Each chiefdom polygon is filled by ``chiefdom_values[name]``. Warmer =
    worse; ``None`` is drawn grey (no data) and an infinite value dark (no
    functional source). For the district view, pass district values expanded
    onto every chiefdom (see ``coverage.expand_district_values``) with
    ``group_labels`` mapping each chiefdom to its district, so no chiefdom
    border is drawn through a district of one colour; for the chiefdom view,
    omit ``group_labels``. The title says which of the two it is.
    ``data_credits`` are the sources of the figures the colours stand for:
    a map saved from the page leaves the page's own credits behind.
    """
    style = style or HouseStyle()
    title = title or f"Water coverage gap by {'district' if group_labels else 'chiefdom'}"
    areas = load_chiefdoms(chiefdom_path)
    # A fixed scale, not one stretched to whatever is on this map. Rescaling
    # per figure made two maps of the same country incomparable: a chiefdom at
    # 900 people per functional point was pale beside a worst case of 40,000
    # and dark beside a worst case of 1,200, and no key said what a colour
    # meant. The bands and their colours come from the table both engines read.
    classes = load_service_classes()
    box, own = country_box(), _own_lines(admin_path)
    borders = ("district",) if group_labels else ("chiefdom", "district")
    with figure_context(style):
        # Every class is a key, including the two that are not on the ramp, so
        # a reader can tell the darkest areas are the worst case rather than
        # the top of whatever range this particular map happened to span.
        sheet = MapSheet(
            box, style, title=title, key_title=legend_label,
            credits=list(dict.fromkeys([
                *data_credits, credit, *credits_for_ground(box, borders, named=True, relief=False, own=own)])),
            key=[*(Key(c.label, "area", c.colour) for c in classes),
                 *key_for_ground(box, borders, thematic=True, roads=False, rivers=False, own=own)],
        )
        sheet.ground()
        for area in areas:
            face = service_class_of(chiefdom_values.get(area.name), classes).colour
            # an edge in the fill's own colour: two fills that share a border
            # otherwise leave a hairline of paper between them
            sheet.polygon(area.rings, 2, area.holes, facecolor=face, edgecolor=face, lw=0.3)
        sheet.reference(thematic=True, relief=0.0, roads=False, rivers=False, borders=borders, own=own)
        sheet.scale_and_north()
        sheet.keep_headquarters()
        sheet.district_names()
        sheet.places(rank=1, most=12)
        sheet.country_names()
        sheet.finish()
        return sheet.save(path)


# Both bundled unit datasets are published at 1:5,000,000. At that scale a
# 0.5 mm drafting line is 2.5 km wide on the ground, so a 40 km window - the
# toolkit's own default - is reading a contact to a fortieth of the frame it
# is drawn in. The zoom is still worth having: it is how a reader sees which
# unit the site sits on. What it must not do is let a crisp polygon edge
# imply a contact somebody walked, so below the threshold the figure says
# what it is made of.
_USGS_SOURCE_SCALE = 5_000_000
_BGS_SOURCE_SCALE = 5_000_000
_HONEST_WINDOW_KM = 60.0

#: The BGS Africa Groundwater Atlas user guide (OR/21/063, section 2.2) on
#: what its country maps are for. Quoted rather than paraphrased: it is the
#: publisher's own limit on its own data, and it is more use to a reader
#: deciding what to trust than any sentence this toolkit could write.
_BGS_PUBLISHER_NOTE = (
    'Its publisher states these maps are "not suitable for providing '
    'detailed information on geology and hydrogeology at a sub-national '
    '(e.g. catchment) scale".'
)


def _scale_caveat(
    radius_km: float | None,
    source_scale: int | None,
    publisher_note: str = "",
) -> str:
    """The note a small window over a small-scale dataset has earned.

    Returns an empty string for a national map, which is the scale the
    data was published at and needs no apology.
    """
    if radius_km is None or source_scale is None or radius_km > _HONEST_WINDOW_KM:
        return ""
    line_km = source_scale * 0.0005 / 1000.0  # a 0.5 mm line on the sheet
    share = line_km / (2 * radius_km) * 100
    # The window to the kilometre. A chiefdom or district window is the
    # area's own size, and "this 43.4293 km window" claimed a precision the
    # sentence is there to disown.
    note = (
        f"Drawn from a 1:{source_scale:,} dataset: a boundary on this map is "
        f"placed to roughly {line_km:g} km, which is {share:.0f}% of this "
        f"{2 * radius_km:.0f} km window. Read the contacts as regional "
        "context, not as mapped ground."
    )
    return f"{note} {publisher_note}".strip()


def plot_study_area_map(
    site: SiteMetadata | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    radius_km: float = 25.0,
    points: list[dict] | None = None,
    admin_path: str | Path | None = None,
    chiefdom_path: str | Path | None = None,
    title: str | None = None,
    show_geology: bool = False,
    geology_path: str | Path | None = None,
    mark_site: bool = True,
    drawn: dict[str, Any] | None = None,
):
    """The study area at a readable scale, with a locator inset.

    This is the map a report opens on. The national location map says
    which district; this says what the study area itself contains - the
    chiefdom boundaries around it, the site, the survey points, any
    existing water points found nearby - at a scale where the distances
    between them can be read off the scale bar.

    ``points`` are dicts ``{lat, lon, label, kind}``. ``kind`` chooses
    the marker: ``VES point``, ``borehole``, ``water point`` or
    ``settlement``; anything else is drawn as a plain dot and named in
    the legend under its own word, because a map that silently reuses one
    marker for two things is a map that will be misread.

    ``show_geology`` tints the area with the geological units behind
    everything else. It is off by default: at 25 km the 1:5M units are
    large flat washes, and the study-area map's job is the local
    furniture, not the regional geology, which has its own figure.

    ``mark_site`` draws the site star at the site's own position. A siting
    survey's "site" is the first sounding's position, and the star drawn
    over it read as "drill here" on the runner-up peg while the recommended
    one was an undistinguished triangle 20 km away; such a report passes
    False and marks the recommended sounding among ``points`` instead. A
    sounding on the site's own position is drawn in place of the star.

    ``drawn`` is told, for the caption, whether the map has its ``inset``,
    which is left out where points lie in every corner, whether any of the
    ``boundaries`` is in the picture, and the names of the points ``beyond``
    its edge. Those are said under the map as well: a sounding with a digit of
    its northing mistyped was left off it without a word.
    """
    style = style or HouseStyle()
    window = area_window(site, radius_km, admin_path, chiefdom_path)
    if window is None:
        raise ValueError(
            "a study area map needs somewhere to centre on: a GPS position, "
            "a chiefdom or a district. None of the three is recorded for this "
            "site, so there is no study area to draw."
        )
    box = _local_box(window)
    if title is None:
        title = f"Study area - {window.label}"
        if not window.exact:
            title += " (no site position recorded)"
    # only what the window holds: a key that names a sounding 20 km off the map
    # sends its reader looking for it
    positioned = [p for p in points or [] if p.get("lon") is not None and p.get("lat") is not None]
    placed = [p for p in positioned if in_box(box, p["lon"], p["lat"])]
    # the water points are the neighbours', and past the edge are not missed
    beyond = [str(p["label"]) for p in positioned if not in_box(box, p["lon"], p["lat"])
              and p.get("label") and p.get("kind") != "water point"]
    lonlat = _site_lonlat(site) if site is not None and window.exact and mark_site else None
    starred = lonlat is not None and not any(
        p.get("kind") in ("VES point", "recommended point")
        and abs(p["lon"] - lonlat[0]) < 1e-6 and abs(p["lat"] - lonlat[1]) < 1e-6 for p in placed)

    keys: list[Key] = []
    if starred:
        keys.append(Key("site", "point", carto.SITE, edge="#FFFFFF", marker="*", size=9.0))
    for kind in dict.fromkeys(str(p.get("kind") or "point") for p in placed):
        marker, colour, _ = marker_style(kind)
        keys.append(Key(kind, "point", colour, edge="#FFFFFF", marker=marker,
                        size={"*": 9.0, ".": 9.0}.get(marker, 6.5)))
    own = _own_lines(admin_path)
    keys += key_for_ground(box, thematic=show_geology, own=own)
    notes: list[str] = []
    credits: list[str] = []
    units: list[GeologyUnit] = []
    if show_geology:
        outline, _ = load_admin(admin_path)
        units = _units_in_view(load_geology(geology_path), outline, box)
        rocks, notes, credits = _unit_keys(
            units, outline, box, (site.district if site is not None else "") or None, GEOLOGY_CREDIT)
        keys += rocks
        if rocks:
            notes.append(_scale_caveat(window.radius_km, _USGS_SOURCE_SCALE))
    if beyond:
        notes.insert(0, phrase("maps.note_beyond_the_map", names=", ".join(beyond)))
    if any(p.get("kind") == "water point" for p in placed):
        credits.append(WPDX_CREDIT)
    ground = {named: credits_for_ground(box, named=named, thematic=show_geology, own=own)
              for named in (True, False)}

    with figure_context(style):
        sheet = MapSheet(box, style, title=title, credits=[*credits, *ground[True]], notes=notes, key=keys)
        sheet.ground(relief_colour=not show_geology, land=carto.NOT_MAPPED if show_geology else carto.LAND)
        for unit in units:
            sheet.lay(_unit_patch(
                unit, facecolor=carto.geology_colour(unit.glg, unit.color),
                edgecolor="none", alpha=0.75, zorder=2))
        # the chiefdom borders are the ones a community is found by; the
        # rocks end at the border, and so does the tint of land without one
        sheet.reference(thematic=show_geology, own=own)
        _plot_area_points(sheet, placed, style)
        spots = [(p["lon"], p["lat"]) for p in placed]
        # the site last: forty water points round it would bury its star
        if starred:
            spots += _mark_sites(sheet, site)
        inset = sheet.inset(spots)
        sheet.scale_and_north(spots)
        sheet.keep_headquarters()
        if starred:
            _name_sites(sheet, site)
        _name_points(sheet, placed)
        sheet.places(most=8, rank=2)
        shown = [area for area in load_chiefdoms(chiefdom_path)
                 if any(_ring_in_box(ring, box) for ring in area.rings)]
        named = [sheet.area_name(area.rings, area.label, sheet.table["type"]["chiefdom"],
                                 sheet.colours["chiefdom_name"], slant="italic", need=0.85)
                 for area in sorted(shown, key=lambda a: -max(abs(_ring_area(r)) for r in a.rings))]
        # a map full of points can be without the thumbnail and every name
        sources = ground[inset or any(named)]
        sheet.credit([*credits, *sources])
        if drawn is not None:
            drawn.update(inset=inset, beyond=beyond, boundaries=ADMIN_CREDIT in sources)
        sheet.peaks()
        sheet.river_names()
        sheet.places()
        sheet.country_names()
        sheet.finish()
        return sheet.save(path)


def _plot_area_points(sheet: MapSheet, points: list[dict], style: HouseStyle) -> None:
    """The study-area overlays, the recommended point over the others."""
    for point in sorted(points, key=lambda p: p.get("kind") == "recommended point"):
        shape, colour, size = marker_style(str(point.get("kind") or "point"))
        sheet.marker(point["lon"], point["lat"], shape, size, colour,
                     zorder=7.8 if shape == "*" else 7.4)


def _name_points(sheet: MapSheet, points: list[dict]) -> None:
    """The names of the points. The recommended one has its choice of place,
    and is always named."""
    for point in sorted(points, key=lambda p: p.get("kind") != "recommended point"):
        if point.get("label"):
            size = marker_style(str(point.get("kind") or "point"))[2]
            sheet.marker_name(point["lon"], point["lat"], str(point["label"]), 7.2, "#222222",
                              weight="bold", gap=max(6.0, size / 2 + 1.5),
                              must=point.get("kind") == "recommended point")


def _ring_in_box(ring: np.ndarray, box: tuple[float, float, float, float]) -> bool:
    """Does a ring actually reach into the window?

    The extents are tested first because they reject almost everything
    almost free - drawing all 209 chiefdoms and the whole geological map
    into a 25 km window and letting matplotlib discard them costs a
    second a figure, and the reports draw several.

    What follows the extent test is the part that matters for the legend.
    Two rectangles can overlap while the shapes inside them do not touch,
    and a legend built on the cheap test alone named a consolidated
    sedimentary aquifer on a map of the Freetown peninsula because that
    unit's bounding box reaches across the country the polygon does not.
    So: a vertex inside the window, a window corner inside the ring, or
    an edge of one crossing an edge of the other. Those three are the
    whole of it.
    """
    lon_min, lat_min, lon_max, lat_max = box
    if not (
        ring[:, 0].max() >= lon_min and ring[:, 0].min() <= lon_max
        and ring[:, 1].max() >= lat_min and ring[:, 1].min() <= lat_max
    ):
        return False
    inside = (
        (ring[:, 0] >= lon_min) & (ring[:, 0] <= lon_max)
        & (ring[:, 1] >= lat_min) & (ring[:, 1] <= lat_max)
    )
    if inside.any():
        return True
    corners = (
        (lon_min, lat_min), (lon_max, lat_min),
        (lon_max, lat_max), (lon_min, lat_max),
    )
    if any(point_in_ring(lon, lat, ring) for lon, lat in corners):
        return True
    return _ring_crosses_box_edge(ring, box)


def _ring_crosses_box_edge(
    ring: np.ndarray, box: tuple[float, float, float, float]
) -> bool:
    """A ring that slices the window without a vertex landing in it.

    The remaining case: a long thin polygon - a dyke, a river, a coastal
    strip - passing clean through the frame. Its segments are tested
    against the four sides of the window, vectorised, because a national
    geology layer holds tens of thousands of segments and this runs once
    per unit per figure.
    """
    lon_min, lat_min, lon_max, lat_max = box
    p1 = ring[:-1]
    p2 = ring[1:]
    sides = (
        ((lon_min, lat_min), (lon_max, lat_min)),
        ((lon_max, lat_min), (lon_max, lat_max)),
        ((lon_max, lat_max), (lon_min, lat_max)),
        ((lon_min, lat_max), (lon_min, lat_min)),
    )
    for (ax_, ay), (bx, by) in sides:
        q1 = np.array([ax_, ay])
        q2 = np.array([bx, by])
        d1 = _cross_sign(q1, q2, p1)
        d2 = _cross_sign(q1, q2, p2)
        d3 = _cross_sign(p1, p2, q1)
        d4 = _cross_sign(p1, p2, q2)
        if np.any((d1 * d2 < 0) & (d3 * d4 < 0)):
            return True
    return False


def _cross_sign(a, b, c) -> np.ndarray:
    """Which side of the line a-b each point c falls on."""
    a = np.atleast_2d(np.asarray(a, dtype=float))
    b = np.atleast_2d(np.asarray(b, dtype=float))
    c = np.atleast_2d(np.asarray(c, dtype=float))
    return ((b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1])
            - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]))
