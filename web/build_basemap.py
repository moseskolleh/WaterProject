"""Prepare the boundaries, the basemap and the shaded relief the maps draw.

Every map in both engines is drawn on the same ground: the coast, the
rivers, the roads and the towns as they are, the sixteen districts and the
chiefdoms as they are today, and a shaded picture of the relief. This script
makes the files that hold it, from three public sources:

``src/groundwater/data/sl_boundaries_cod_ab.topojson``
    The country, its 16 districts and its 209 chiefdoms from the Common
    Operational Dataset for Sierra Leone (OCHA, from Statistics Sierra
    Leone, revised by the World Food Programme), CC BY 3.0 IGO. TopoJSON,
    because a border between two chiefdoms is then stored once and is the
    same line for both: no seams, no overlaps, and a third of the weight.

``src/groundwater/data/sl_chiefdom_district.csv``,
``sl_census_crosswalk.csv`` and ``sl_chiefdom_names.csv``
    The district each chiefdom is in, the chiefdom each census row counts,
    and the other spellings a chiefdom is written under. All three are
    written from the same boundary file, so they cannot disagree with it.

``src/groundwater/data/sl_basemap_osm.json``
    Land, inland water, rivers, roads, towns, protected areas and peaks from
    OpenStreetMap (ODbL 1.0), read out of one Protomaps daily build.
    Sierra Leone and the ground of Guinea and Liberia a map can see.

``src/groundwater/data/sl_relief_shade.jpg`` and ``sl_relief_tint.jpg``
    Pictures of the relief, shaded and tinted from the SRTM heights in the
    AWS Terrain Tiles. The tint is a colour for each height on cells of about
    1 km, so a rough height can be worked back out of it. It is still a
    picture and not an elevation model: nothing in the toolkit is calculated
    from it, and it is too coarse to site a borehole by.

The raw inputs are not committed (about 60 MB). Fetch them and build with:

    python web/build_basemap.py --raw <empty directory> --fetch
    python web/build_basemap.py --raw <directory>

``--fetch`` is the only part that uses the network. Protomaps keeps a daily
build for some weeks and then deletes it, so a later rebuild names a later
day with ``--osm-build`` and says so in data_provenance.yaml. ``--check``
writes nothing: it measures the bundled boundaries against the release, which
is where the figures on their accuracy in data_provenance.yaml come from.

Needs ``shapely>=2.1``, ``pmtiles``, ``mapbox-vector-tile`` and ``scipy``
beside the package's own dependencies; none of them is needed to use the
files.
"""

from __future__ import annotations

import argparse
import collections
import csv
import gzip
import io
import itertools
import json
import math
import re
import sys
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "src"))
OUT = REPO / "src" / "groundwater" / "data"

#: The ground the basemap covers: the country and what a 40 km window at any
#: of its corners, or a national map in a wide frame, can see beyond it.
WINDOW = (-14.05, 6.35, -9.55, 10.60)  # lon_min, lat_min, lon_max, lat_max

COD_AB_URL = (
    "https://data.humdata.org/dataset/a4816317-a913-4619-b1e9-d89e21c056b4/"
    "resource/0b176d36-4148-4f8c-b8f1-93fdf282616d/download/"
    "sle_admin_boundaries.geojson.zip"
)
OSM_BUILD = "20261222"
OSM_URL = "https://build.protomaps.com/{build}.pmtiles"
TERRAIN_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
#: The tiles the whole window is read from, and the finer ones read wherever a
#: tile comes near the country: a coast drawn from zoom 10 is good to 150 m,
#: which on a map 20 km across is a coast of straight lines.
ZOOM = 10
OSM_ZOOM = 12
TERRAIN_ZOOM = 11
NEAR = 0.11  # degrees, about 12 km

BOUNDARY_ATTRIBUTION = (
    "Administrative boundaries of Sierra Leone, Common Operational Dataset "
    "(COD-AB v01), OCHA from Statistics Sierra Leone, revised by the World "
    "Food Programme. CC BY 3.0 IGO. Simplified; Mara and Wollay Barawa are "
    "placed in Bombali and Falaba, the districts the 2015 census counts them in."
)
OSM_ATTRIBUTION = (
    "(c) OpenStreetMap contributors, Open Database License 1.0 "
    "(openstreetmap.org/copyright), from the Protomaps daily build. This "
    "extract is likewise ODbL 1.0."
)
RELIEF_ATTRIBUTION = (
    "Shaded relief drawn from the AWS Terrain Tiles (Tilezen Joerd): SRTM "
    "(NASA/USGS, public domain) on land, ETOPO1 (NOAA) at sea."
)

#: The boundary release spells two districts short.
DISTRICT_NAMES = {
    "Western Rural": "Western Area Rural",
    "Western Urban": "Western Area Urban",
}

#: Two chiefdoms the boundary release files under one district (Tonkolili and
#: Koinadugu) and the census tables of Statistics Sierra Leone, laid out on
#: the districts of 2017, count in another. The census is followed: it is the
#: national list, and a district's people and its ground then agree. The
#: border of the chiefdom itself is the release's either way (QUESTIONS.md).
DISTRICT_OF_CENSUS = {"Mara": "Bombali", "Wollay Barawa": "Falaba"}

#: The name a chiefdom is printed under where the release's own spelling is
#: cut short, numbered to tell two chiefdoms apart, or a slip of the keyboard.
CHIEFDOM_NAMES = {
    "Bureh Kasseh Ma": "Bureh Kasseh Maconteh",
    "Gbendembu Ngowa": "Gbendembu Ngowahun",
    "Koya 1": "Koya (Kenema)",
    "Koya": "Koya (Port Loko)",
    "Gbantii": "Gbanti (Bombali)",
    "Gbanti": "Gbanti (Karene)",
    "Sanda Magbolont": "Sanda Magbolontor",
    "Kamadu Yirala": "Kamadu Yiraia",
    "Muna Thalla": "Munu Thalla",
    "Mafonda Makeremba": "Mafonda Makerembay",
    "Magbaimba Ndorhahun": "Magbaimba Ndohahun",
    "Kasunko Kakelian": "Kasunko Kakellian",
    "Mono Sakrim": "Mano Sakrim",
    "Pejeh": "Pejeh (Futa Peje)",
    "N'Gowahun": "N'gowahun",
    "Central Ii": "Central II",
    "East Ii": "East II",
    "East Iii": "East III",
    "West Ii": "West II",
    "West Iii": "West III",
}

#: Census rows whose chiefdom the boundary file spells another way, or, for
#: Port Loko City, does not draw: the city lies wholly inside Maforki.
CENSUS_TO_CHIEFDOM = {
    ("Bo", "Bagbwe(Bagbe)"): "Bagbwe",
    ("Bo", "Bo City"): "Bo Town",
    ("Bombali", "Bombali Shebora"): "Bombali Sebora",
    ("Bombali", "Gbanti"): "Gbanti (Bombali)",
    ("Bombali", "Magbaimba Ndorwahun"): "Magbaimba Ndohahun",
    ("Bombali", "Makani City"): "Makeni Town",
    ("Karene", "Gbanti"): "Gbanti (Karene)",
    ("Karene", "Libeisaygahun/Gbombahun"): "Libeisaygahun",
    ("Kenema", "Koya"): "Koya (Kenema)",
    ("Kono", "Faima"): "Fiama",
    ("Kono", "Goroma Kono"): "Gorama Kono",
    ("Kono", "Tankora"): "Tankoro",
    ("Port Loko", "Koya"): "Koya (Port Loko)",
    ("Port Loko", "Maconteh"): "Makonteh",
    ("Port Loko", "Port Loko City"): "Maforki",
    ("Port Loko", "Thainkatopa"): "Tinkatopa",
    ("Tonkolili", "Gbonkolenkeni/Masankong"): "Gbonkolenken",
    ("Western Area Urban", "Central 1"): "Central I",
    ("Western Area Urban", "Central 2"): "Central II",
    ("Western Area Urban", "East 1"): "East I",
    ("Western Area Urban", "East 2"): "East II",
    ("Western Area Urban", "East 3"): "East III",
    ("Western Area Urban", "West 1"): "West I",
    ("Western Area Urban", "West 2"): "West II",
    ("Western Area Urban", "West 3"): "West III",
}

#: A chiefdom as the sheets of its district write it. The Western Area has a
#: Koya of its own, which the census and the boundary file call Koya Rural.
WRITTEN_SHORT = {"Koya": "Koya Rural"}

#: A chiefdom under the name its people and the ministries use, where the census
#: and the boundary file both spell it another way.
WRITTEN_USUALLY = {"Baoma": "Boama"}

#: The chiefdoms divided in 2017 whose names the older layer cuts off at its
#: fifteenth letter, in full.
FORMER_NAMES = {
    "Bureh Kasseh Ma": "Bureh Kasseh Maconteh",
    "Folosaba Dembel": "Folosaba Dembelia",
    "Gbanti Kamarank": "Gbanti Kamaranka",
    "Gbendembu Ngowa": "Gbendembu Ngowahun",
}

#: Two pieces, 20 and 12 square kilometres, that the release still files under
#: the chiefdom divided in 2017 instead of under one of its successors. They
#: keep that name and their district. Which successor each belongs to is not
#: known, so it is not guessed: no census row counts them, and a point there
#: is placed in the district and in no chiefdom of today.
NOT_DIVIDED = ("Bureh Kasseh Maconteh", "Gbendembu Ngowahun")


# ---------------------------------------------------------------------------
# Fetching
# ---------------------------------------------------------------------------

def _get(url: str, headers: dict | None = None) -> bytes:
    request = urllib.request.Request(
        url, headers={"User-Agent": "basemap-build/1.0", **(headers or {})}
    )
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=90) as reply:
                return reply.read()
        except OSError:
            if attempt == 3:
                raise
    raise AssertionError("unreachable")


def _tile_range() -> tuple[range, range]:
    west, south, east, north = WINDOW

    def column(lon: float) -> int:
        return int((lon + 180.0) / 360.0 * 2**ZOOM)

    def row(lat: float) -> int:
        y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0
        return int(y * 2**ZOOM)

    return range(column(west), column(east) + 1), range(row(north), row(south) + 1)


def _tile_box(zoom: int, x: int, y: int) -> tuple[float, float, float, float]:
    def lat(row: int) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * row / 2**zoom))))

    return x / 2**zoom * 360.0 - 180.0, lat(y + 1), (x + 1) / 2**zoom * 360.0 - 180.0, lat(y)


def _near_tiles(raw: Path) -> set[tuple[int, int]]:
    """The tiles of the window that come within ``NEAR`` of the country."""
    import shapely
    from shapely.geometry import box, shape

    country = shapely.union_all([
        shape(f["geometry"]).simplify(0.01) for f in _read_cod(raw, 2)]).buffer(NEAR)
    columns, rows = _tile_range()
    return {(x, y) for x in columns for y in rows
            if country.intersects(box(*_tile_box(ZOOM, x, y)))}


def _tiles(raw: Path, zoom: int) -> list[tuple[int, int, int]]:
    """Every tile to read, fine near the country and coarse beyond it."""
    near, fold = _near_tiles(raw), 2 ** (zoom - ZOOM)
    columns, rows = _tile_range()
    out = []
    for x in columns:
        for y in rows:
            if (x, y) in near:
                out += [(zoom, x * fold + i, y * fold + j)
                        for i in range(fold) for j in range(fold)]
            else:
                out.append((ZOOM, x, y))
    return out


def fetch(raw: Path, build: str) -> None:
    """Download what the build reads into ``raw``."""
    from pmtiles.reader import Reader

    raw.mkdir(parents=True, exist_ok=True)
    archive = raw / "cod_ab.zip"
    if not archive.exists():
        archive.write_bytes(_get(COD_AB_URL))

    def terrain(job: tuple[int, int, int]) -> None:
        z, x, y = job
        path = raw / "terrain" / f"{z}_{x}_{y}.png"
        if not path.exists():
            path.write_bytes(_get(TERRAIN_URL.format(z=z, x=x, y=y)))

    url = OSM_URL.format(build=build)
    held: dict[tuple[int, int], bytes] = {}

    def span(offset: int, length: int) -> bytes:
        if (offset, length) in held:
            return held[offset, length]
        data = _get(url, {"Range": f"bytes={offset}-{offset + length - 1}"})
        if offset < 200_000_000 or length > 4000:
            held[offset, length] = data  # the header and the directories
        return data

    reader = Reader(span)

    def vector(job: tuple[int, int, int]) -> None:
        z, x, y = job
        path = raw / "osm" / f"{z}_{x}_{y}.mvt"
        if path.exists():
            return
        data = reader.get(z, x, y) or b""
        path.write_bytes(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data)

    for name, work, zoom in (("terrain", terrain, TERRAIN_ZOOM), ("osm", vector, OSM_ZOOM)):
        (raw / name).mkdir(exist_ok=True)
        jobs = _tiles(raw, zoom)
        work(jobs[0])  # the directory first, so the threads share it
        with ThreadPoolExecutor(8) as pool:
            list(pool.map(work, jobs))
        print(f"{len(jobs)} {name} tiles in {raw}")


# ---------------------------------------------------------------------------
# Boundaries
# ---------------------------------------------------------------------------

#: Visvalingam area tolerance for the shared borders, in degrees. A border
#: moves by a few tens of metres, and :func:`check_drift` holds it to that.
BOUNDARY_TOLERANCE = 0.0008

#: The basemap's coordinates are stored as whole ten-thousandths of a degree,
#: about 11 m, and the borders' as hundred-thousandths, about 1 m: rounded any
#: coarser, the two banks of a narrow creek land on one another.
SCALE = 1e-4
BORDER_SCALE = 1e-5


def _polygons(shape) -> list:
    if shape.geom_type == "Polygon":
        return [shape]
    return [p for part in getattr(shape, "geoms", []) for p in _polygons(part)]


def _lines(shape) -> list:
    if shape.geom_type in ("LineString", "LinearRing"):
        return [shape]
    return [p for part in getattr(shape, "geoms", []) for p in _lines(part)]


def _grid(ring) -> list[tuple[int, int]]:
    """A ring on the storage grid, without repeated points or spikes.

    A creek narrower than the grid closes to a line drawn out and back
    again. The line encloses nothing, and both areas beside it lose it.
    """
    grid = np.rint(np.asarray(ring.coords) / BORDER_SCALE).astype(int).tolist()
    points = [(x, y) for x, y in grid[:-1]]
    while True:
        kept: list[tuple[int, int]] = []
        for i, point in enumerate(points):
            after = points[(i + 1) % len(points)]
            if point == after or (kept[-1] if kept else points[-1]) == after:
                continue
            kept.append(point)
        if len(kept) == len(points) or len(kept) < 3:
            break
        points = kept
    if len(kept) < 3:
        return []
    return _uncrossed([*kept, kept[0]])


def _uncrossed(points: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """A ring that rounding made cross itself, without the point that did it.

    One neck of land on Sherbro is 20 m wide, and a point on one shore can
    be rounded on to the other. ``check`` refuses the file if the point
    taken out was one a neighbour shares.
    """
    from shapely.geometry import Polygon
    from shapely.validation import explain_validity

    while True:
        fault = re.search(r"\[([-\d.]+) ([-\d.]+)\]", explain_validity(Polygon(points)))
        if fault is None:
            return points
        x, y = float(fault[1]), float(fault[2])
        nearest = min(range(1, len(points) - 1),
                      key=lambda i: math.hypot(points[i][0] - x, points[i][1] - y))
        points = points[:nearest] + points[nearest + 1:]


def _read_cod(raw: Path, level: int) -> list[dict]:
    with zipfile.ZipFile(raw / "cod_ab.zip") as archive:
        name = next(n for n in archive.namelist() if n.endswith(f"admin{level}.geojson"))
        return json.loads(archive.read(name))["features"]


def chiefdom_shapes(raw: Path) -> list[dict]:
    """Every chiefdom: its name, its district today, its code, its ground."""
    import shapely
    from shapely.geometry import shape

    rows = []
    for feature in _read_cod(raw, 3):
        props = feature["properties"]
        released = props["adm3_name"].strip()
        district = props["adm2_name"].strip()
        rows.append({
            "name": CHIEFDOM_NAMES.get(released, released),
            "released": released,
            "district": DISTRICT_OF_CENSUS.get(
                released, DISTRICT_NAMES.get(district, district)),
            "pcode": props["adm3_pcode"],
            "shape": shape(feature["geometry"]),
        })
    rows.sort(key=lambda row: (row["district"], row["name"]))
    if len({row["name"] for row in rows}) != len(rows):
        raise ValueError("two chiefdoms share a name; the lookups key on it")
    simplified = shapely.coverage_simplify(
        [row["shape"] for row in rows], BOUNDARY_TOLERANCE)
    if not shapely.coverage_is_valid(simplified):
        raise ValueError("the simplified chiefdoms no longer share their borders")
    for row, geometry in zip(rows, simplified, strict=True):
        parts = _polygons(geometry)
        largest = max(p.area for p in parts)
        # islets of under a hectare and a half say nothing at any map scale
        row["shape"] = [p for p in parts if p.area > 1.2e-6 or p.area == largest]
    return rows


def _along_neighbours(rings: list, owners: dict, foreign) -> set[tuple]:
    """The edges of the country's outline that a neighbour lies along.

    The rest of the outline is shore: the open coast, and the banks of the
    creeks and estuaries, which the boundary file follows inland. Taken edge
    by edge, a neighbour comes and goes where a border runs along a river, so
    a stretch under about 3 km takes the kind of the ground either side.
    """
    import shapely

    shapely.prepare(foreign)
    found: set[tuple] = set()
    for _, points in rings:
        edges = [(min(a, b), max(a, b)) for a, b in zip(points, points[1:], strict=False)]
        outer = [len(owners[e]) == 1 for e in edges]
        if not any(outer):
            continue
        middle = np.array([[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] for a, b in edges]) * BORDER_SCALE
        near = shapely.dwithin(foreign, shapely.points(middle), 0.003)
        long = [math.hypot(b[0] - a[0], b[1] - a[1]) * BORDER_SCALE for a, b in edges]
        kind = [bool(n) if o else None for n, o in zip(near, outer, strict=True)]
        while True:
            runs = [[k, 0.0, []] for k in kind[:0]]
            for i, k in enumerate(kind):
                if not runs or runs[-1][0] is not k:
                    runs.append([k, 0.0, []])
                runs[-1][1] += long[i]
                runs[-1][2].append(i)
            short = [r for j, r in enumerate(runs) if r[0] is not None and r[1] < 0.03
                     and any(0 <= m < len(runs) and runs[m][0] is (not r[0]) for m in (j - 1, j + 1))]
            if not short:
                break
            least = min(short, key=lambda r: r[1])
            for i in least[2]:
                kind[i] = not least[0]
        found |= {e for e, k in zip(edges, kind, strict=True) if k}
    return found


def topology(rows: list[dict], foreign) -> dict:
    """The chiefdoms, the districts and the country as one TopoJSON file.

    The rings are laid on the storage grid, cut into arcs wherever the pair
    of areas either side changes, and each arc is written once. A district
    is then the arcs that have it on one side only, and the country is the
    arcs with no chiefdom on the other side.
    """
    from shapely.geometry.polygon import orient

    rings: list[tuple[int, list[tuple[int, int]]]] = []
    owners: dict[tuple, set[int]] = collections.defaultdict(set)
    parts: list[list[list[int]]] = []  # per chiefdom, per polygon: ring numbers
    for index, row in enumerate(rows):
        polygons = []
        for polygon in row["shape"]:
            polygon = orient(polygon)
            numbers = []
            for ring in (polygon.exterior, *polygon.interiors):
                points = _grid(ring)
                if len(points) < 4:
                    continue
                numbers.append(len(rings))
                rings.append((index, points))
                for a, b in zip(points, points[1:], strict=False):
                    owners[min(a, b), max(a, b)].add(index)
            if numbers:
                polygons.append(numbers)
        parts.append(polygons)

    # a point is a junction where the areas along the line change, or where
    # the outline of the country leaves the shore for a neighbour's ground
    abroad = _along_neighbours(rings, owners, foreign)
    around: dict[tuple[int, int], set] = collections.defaultdict(set)
    for (a, b), who in owners.items():
        side_of = (frozenset(who), (a, b) in abroad)
        around[a].add(side_of)
        around[b].add(side_of)
    ends: dict[tuple[int, int], int] = collections.Counter()
    for a, b in owners:
        ends[a] += 1
        ends[b] += 1
    junction = {p for p, sets in around.items() if len(sets) > 1 or ends[p] != 2}

    arcs: list[list[tuple[int, int]]] = []
    number: dict[tuple, int] = {}
    side: list[frozenset[int]] = []

    def arc_of(points: list[tuple[int, int]]) -> int:
        key, back = tuple(points), tuple(reversed(points))
        if key in number:
            return number[key]
        if back in number:
            return ~number[back]
        number[key] = len(arcs)
        side.append(frozenset(owners[min(points[0], points[1]), max(points[0], points[1])]))
        arcs.append(points)
        return number[key]

    ring_arcs: list[list[int]] = []
    for _, points in rings:
        body = points[:-1]
        cuts = [i for i, p in enumerate(body) if p in junction]
        if not cuts:
            # an island, or an enclave: one closed arc, from its lowest corner
            start = body.index(min(body))
            loop = body[start:] + body[:start]
            ring_arcs.append([arc_of([*loop, loop[0]])])
            continue
        body = body[cuts[0]:] + body[:cuts[0]]
        cuts = [i for i, p in enumerate(body) if p in junction] + [len(body)]
        body.append(body[0])
        ring_arcs.append([
            arc_of(body[a:b + 1]) for a, b in zip(cuts, cuts[1:], strict=False)
        ])

    def dissolve(members: set[int]) -> list[list[list[int]]]:
        """The outline of a group of chiefdoms, as polygons of arc numbers."""
        loose: dict[tuple[int, int], list[int]] = collections.defaultdict(list)
        for ring_number, (index, _) in enumerate(rings):
            if index not in members:
                continue
            for arc in ring_arcs[ring_number]:
                if len(side[arc if arc >= 0 else ~arc] & members) == 1:
                    line = arcs[arc] if arc >= 0 else arcs[~arc][::-1]
                    loose[line[0]].append(arc)
        loops = []
        while loose:
            start = min(loose)
            at, loop = start, []
            while True:
                arc = loose[at].pop()
                if not loose[at]:
                    del loose[at]
                loop.append(arc)
                at = arcs[arc][-1] if arc >= 0 else arcs[~arc][0]
                if at == start:
                    break
            loops.append(loop)
        return _nest(loops, arcs)

    def geometry(polygons: list, **properties) -> dict:
        if len(polygons) == 1:
            return {"type": "Polygon", "arcs": polygons[0], "properties": properties}
        return {"type": "MultiPolygon", "arcs": polygons, "properties": properties}

    districts = sorted({row["district"] for row in rows})
    chiefdoms = [
        geometry([[ring_arcs[n] for n in polygon] for polygon in polygons],
                 name=row["name"], district=row["district"], pcode=row["pcode"])
        for row, polygons in zip(rows, parts, strict=True)
    ]
    member = {
        name: {i for i, row in enumerate(rows) if row["district"] == name}
        for name in districts
    }
    lines = {"coast": [], "border": [], "district": [], "chiefdom": []}
    for arc, who in enumerate(side):
        if len(who) == 2:
            a, b = who
            same = rows[a]["district"] == rows[b]["district"]
            lines["chiefdom" if same else "district"].append([arc])
        else:
            a, b = arcs[arc][:2]
            lines["border" if (min(a, b), max(a, b)) in abroad else "coast"].append([arc])

    deltas = []
    for points in arcs:
        run, last = [], (0, 0)
        for x, y in points:
            run.append([x - last[0], y - last[1]])
            last = (x, y)
        deltas.append(run)
    return {
        "type": "Topology",
        "name": "sl_boundaries_cod_ab",
        "attribution": BOUNDARY_ATTRIBUTION,
        "transform": {"scale": [BORDER_SCALE, BORDER_SCALE], "translate": [0, 0]},
        "objects": {
            "country": {"type": "GeometryCollection", "geometries": [
                geometry(dissolve(set(range(len(rows)))),
                         level="ADM0", name="Sierra Leone")]},
            "districts": {"type": "GeometryCollection", "geometries": [
                geometry(dissolve(member[name]), level="ADM2", name=name)
                for name in districts]},
            "chiefdoms": {"type": "GeometryCollection", "geometries": chiefdoms},
            "lines": {"type": "GeometryCollection", "geometries": [
                {"type": "MultiLineString", "arcs": arcs_of,
                 "properties": {"kind": kind}}
                for kind, arcs_of in lines.items()]},
        },
        "arcs": deltas,
    }


def check(document: dict) -> None:
    """Refuse a boundary file whose areas do not fit together exactly."""
    import shapely
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    scale = document["transform"]["scale"][0]
    arcs = [np.cumsum(np.asarray(arc), axis=0) for arc in document["arcs"]]

    def ring(numbers: list[int]):
        line = [arcs[n] if n >= 0 else arcs[~n][::-1] for n in numbers]
        return np.vstack([line[0], *(part[1:] for part in line[1:])]) * scale

    def shapes(layer: str) -> dict:
        found = {}
        for item in document["objects"][layer]["geometries"]:
            parts = [item["arcs"]] if item["type"] == "Polygon" else item["arcs"]
            found[item["properties"]["name"]] = shapely.multipolygons(
                [Polygon(ring(part[0]), [ring(hole) for hole in part[1:]]) for part in parts])
        return found

    chiefdoms, districts = shapes("chiefdoms"), shapes("districts")
    everything = {**chiefdoms, **{f"{name} district": g for name, g in districts.items()},
                  **shapes("country")}
    faulty = [name for name, shape in everything.items() if not shape.is_valid]
    if faulty:
        raise ValueError(f"these areas cross themselves: {faulty}")
    if not shapely.coverage_is_valid(list(chiefdoms.values())):
        raise ValueError("two chiefdoms overlap or leave a gap")
    home = {item["properties"]["name"]: item["properties"]["district"]
            for item in document["objects"]["chiefdoms"]["geometries"]}
    for name, district in districts.items():
        together = unary_union([g for c, g in chiefdoms.items() if home[c] == name])
        if together.symmetric_difference(district).area > 1e-9:
            raise ValueError(f"{name} district is not its chiefdoms")
    print(f"  checked: {len(chiefdoms)} chiefdoms in {len(districts)} districts, "
          "no gap and no overlap")


#: How far apart the points are that a border is measured at, in metres, and
#: how far apart round the places that come out furthest from the release.
DRIFT_STEP_M = 25.0
DRIFT_FINE_M = 0.5


def _metres_along(line) -> np.ndarray:
    """How far along a line each of its points is, in metres."""
    from groundwater.coverage import _M_PER_DEG_LAT, _M_PER_DEG_LON

    east = np.diff(line[:, 0]) * _M_PER_DEG_LON * np.cos(np.radians(line[1:, 1]))
    return np.concatenate([[0.0], np.cumsum(np.hypot(east, np.diff(line[:, 1]) * _M_PER_DEG_LAT))])


def _metres_off(line, along, at, rings: list) -> np.ndarray:
    """Metres to the nearest of these rings from the places ``at`` along a line,
    measured as the lookups measure it."""
    from groundwater.coverage import _ring_distances_m

    points = np.column_stack([np.interp(at, along, line[:, 0]), np.interp(at, along, line[:, 1])])
    return np.concatenate([
        np.min([_ring_distances_m(points[i:i + 500], ring) for ring in rings], axis=0)
        for i in range(0, len(points), 500)])


def border_drift(raw: Path, document: dict, allowed: float) -> tuple[float, float]:
    """How far the borders of a boundary file are drawn from the release.

    The share of their length within ``allowed`` metres of it, and the metres
    at the worst place. Every border is taken once, to the outline the
    release gives the chiefdom it bounds. It is the file that is measured, and
    not the shapes it is made from: laying a border on the storage grid moves
    it, and taking out the point where it crosses itself moves it further.
    """
    released = {}
    for feature in _read_cod(raw, 3):
        shape = feature["geometry"]
        parts = [shape["coordinates"]] if shape["type"] == "Polygon" else shape["coordinates"]
        released[feature["properties"]["adm3_pcode"]] = [
            np.asarray(ring, dtype=float)[:, :2] for part in parts for ring in part]
    scale = document["transform"]["scale"][0]
    arcs = [np.cumsum(np.asarray(arc), axis=0) * scale for arc in document["arcs"]]

    measured, taken = [], set()
    for item in document["objects"]["chiefdoms"]["geometries"]:
        parts = [item["arcs"]] if item["type"] == "Polygon" else item["arcs"]
        own = {n if n >= 0 else ~n for part in parts for ring in part for n in ring} - taken
        taken |= own
        rings = released[item["properties"]["pcode"]]
        for number in sorted(own):
            line, along = arcs[number], _metres_along(arcs[number])
            count = max(1, math.ceil(along[-1] / DRIFT_STEP_M))
            at = (np.arange(count) + 0.5) * along[-1] / count
            measured.append((line, along, at, _metres_off(line, along, at, rings), rings))
    length = sum(along[-1] for _, along, *_ in measured)
    within = sum(np.mean(off <= allowed) * along[-1] for _, along, _, off, _ in measured)

    # The furthest place of all can lie between two of those points. The
    # distance changes by no more than a metre for each metre along the
    # border, so it is beside one that is at most half a step short of it.
    worst = furthest = max(off.max() for *_, off, _ in measured)
    for line, along, at, off, rings in measured:
        for place in at[off > furthest - DRIFT_STEP_M / 2]:
            near = np.arange(max(0.0, place - DRIFT_STEP_M), min(along[-1], place + DRIFT_STEP_M),
                             DRIFT_FINE_M)
            worst = max(worst, _metres_off(line, along, near, rings).max())
    return float(within / length), float(worst)


def check_drift(raw: Path, document: dict) -> None:
    """Refuse borders drawn further from the release than the toolkit says.

    A district written on a field sheet is not called wrong within
    ``DISTRICT_EDGE_TOLERANCE_M`` of a border, because that is how far the
    border may be drawn from where it is. The number is only true while the
    borders are thinned no further than this. How far they are drawn is said
    in data_provenance.yaml, THIRD_PARTY_NOTICES.md and the changelog, in the
    figures printed here.
    """
    from groundwater.ingestion.checks import DISTRICT_EDGE_TOLERANCE_M as allowed

    share, worst = border_drift(raw, document, allowed)
    print(f"  checked: {100 * share:.2f}% of the length of the borders is within {allowed:g} m of "
          f"the release, and the worst place is {worst:.0f} m off")
    if share < 0.995:
        raise ValueError("the borders have moved further than DISTRICT_EDGE_TOLERANCE_M allows")


def _nest(loops: list[list[int]], arcs: list) -> list[list[list[int]]]:
    """Loops sorted into polygons: an outline first, then what it encloses."""
    from shapely.geometry import Polygon

    def points(loop: list[int]) -> list[tuple[int, int]]:
        out: list[tuple[int, int]] = []
        for arc in loop:
            line = arcs[arc] if arc >= 0 else arcs[~arc][::-1]
            out.extend(line if not out else line[1:])
        return out

    shapes = [Polygon(points(loop)).buffer(0) for loop in loops]
    order = sorted(range(len(loops)), key=lambda i: -shapes[i].area)
    outer: list[int] = []
    inside: dict[int, list[int]] = {}
    for i in order:
        home = next((o for o in outer
                     if shapes[o].contains(shapes[i].representative_point())), None)
        if home is None:
            outer.append(i)
            inside[i] = []
        else:
            inside[home].append(i)
    return [[loops[o], *(loops[i] for i in inside[o])] for o in outer]


# ---------------------------------------------------------------------------
# The tables that go with the boundaries
# ---------------------------------------------------------------------------

def _write_csv(path: Path, header: list[str], rows: list[list[str]]) -> None:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(rows)
    path.write_text(out.getvalue(), encoding="utf-8")
    print(f"wrote {path.name}: {len(rows)} rows")


def _census_rows() -> list[dict]:
    with open(OUT / "sl_population_chiefdom.csv", encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def _plain(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def build_tables(rows: list[dict], former: Path | None) -> None:
    """The district, census and spelling tables, from the boundary file."""
    by_name = {row["name"]: row for row in rows}
    _write_csv(OUT / "sl_chiefdom_district.csv", ["chiefdom", "district"],
               [[row["name"], row["district"]] for row in rows])

    lookup = {(row["district"], _plain(row["name"])): row["name"] for row in rows}
    crosswalk = []
    for row in _census_rows():
        district, census = row["district"].strip(), row["chiefdom"].strip()
        name = CENSUS_TO_CHIEFDOM.get((district, census)) or lookup.get(
            (district, _plain(census)))
        if name is None:
            raise ValueError(f"no chiefdom polygon for the census row {district}, {census}")
        if by_name[name]["district"] != district:
            raise ValueError(f"{census} is counted in {district} but drawn in "
                             f"{by_name[name]['district']}")
        crosswalk.append([district, census, name])
    left = set(by_name) - {name for _, _, name in crosswalk}
    if left != set(NOT_DIVIDED):
        raise ValueError(f"chiefdoms no census row counts: {sorted(left)}")
    _write_csv(OUT / "sl_census_crosswalk.csv",
               ["district", "census_chiefdom", "chiefdom"], crosswalk)

    # the other spellings a chiefdom is written under
    other: dict[tuple[str, str], str] = {}
    for row in rows:
        if row["released"] != row["name"]:
            other[row["released"], row["name"]] = "boundary release"
    for _, census, name in crosswalk:
        if census != name:
            other.setdefault((census, name), "2015 census")
    for written, name in WRITTEN_SHORT.items():
        other.setdefault((written, name), "short form")
    for written, name in WRITTEN_USUALLY.items():
        other.setdefault((written, name), "usual spelling")
    for written, name in _kept_names() if former is None else former_names(rows, former):
        other.setdefault((written, name), "before 2017")
    # The lookups compare names by their letters alone, so one that differs
    # from a chiefdom's own in a space or a hyphen needs no row. The names of
    # the two pieces that were not divided do: on a sheet they mean the whole
    # chiefdom they were left over from.
    known = {_plain(name) for name in by_name if name not in NOT_DIVIDED}
    listed = [[written, name, basis] for (written, name), basis in sorted(other.items())
              if _plain(written) not in known]
    _write_csv(OUT / "sl_chiefdom_names.csv", ["written", "chiefdom", "basis"], listed)


def _kept_names() -> list[tuple[str, str]]:
    """The names from before 2017 as the table already has them.

    They are read off a layer of their own (:func:`former_names`), which a
    rebuild of the boundaries has no need of: the 2017 order is not going to
    divide the old chiefdoms again.
    """
    with open(OUT / "sl_chiefdom_names.csv", encoding="utf-8", newline="") as fh:
        return [(row["written"], row["chiefdom"]) for row in csv.DictReader(fh)
                if row["basis"] == "before 2017"]


def former_names(rows: list[dict], former: Path) -> list[tuple[str, str]]:
    """Chiefdoms as they were before 2017, and the ones on their ground today.

    ``former`` is the geoBoundaries ADM3 layer, which carries the 149
    chiefdoms the 2017 order divided. A sheet that says "Makari Gbanti"
    means ground that is now two chiefdoms, and the maps should frame both.
    """
    import shapely
    from shapely.geometry import shape
    from shapely.ops import unary_union

    layer = json.loads(former.read_text(encoding="utf-8"))["features"]
    out = []
    today = [(row["name"], unary_union(row["shape"])) for row in rows]
    for feature in layer:
        old = shapely.make_valid(shape(feature["geometry"]))
        name = feature["properties"]["name"].strip()
        for new, ground in today:
            if ground.area and shapely.intersection(ground, old).area > 0.5 * ground.area:
                out += [(written, new) for written in {name, FORMER_NAMES.get(name, name)}]
    return out


# ---------------------------------------------------------------------------
# Basemap
# ---------------------------------------------------------------------------

def osm_layers(raw: Path) -> dict[str, list]:
    """The vector tiles joined into layers of (shape in degrees, properties)."""
    import mapbox_vector_tile
    import shapely
    from shapely.geometry import box, shape

    layers: dict[str, list] = collections.defaultdict(list)
    for z, x, y in _tiles(raw, OSM_ZOOM):
        data = (raw / "osm" / f"{z}_{x}_{y}.mvt").read_bytes()
        tile = mapbox_vector_tile.decode(
            data, default_options={"y_coord_down": True}) if data else {}
        for name in ("earth", "water", "roads", "places", "landuse"):
            if name not in tile:
                continue
            layer = tile[name]
            extent = layer["extent"]
            frame = box(0, 0, extent, extent)

            def degrees(points, z=z, x=x, y=y, extent=extent):
                lon = (x + points[:, 0] / extent) / 2**z * 360.0 - 180.0
                turn = np.pi * (1.0 - 2.0 * (y + points[:, 1] / extent) / 2**z)
                return np.column_stack([lon, np.degrees(np.arctan(np.sinh(turn)))])

            for feature in layer["features"]:
                if not _wanted(name, feature["properties"]):
                    continue
                geometry = shape(feature["geometry"])
                if geometry.is_empty:
                    continue
                if geometry.geom_type.endswith("Point"):
                    if not frame.contains(geometry):
                        continue
                else:
                    if not geometry.is_valid:
                        geometry = shapely.make_valid(geometry)
                    geometry = geometry.intersection(frame)
                    if geometry.is_empty:
                        continue
                layers[name].append(
                    (shapely.transform(geometry, degrees), feature["properties"]))
    return layers


def _wanted(layer: str, about: dict) -> bool:
    """Whether the build reads this feature at all: a tile holds far more."""
    kind = about.get("kind")
    if layer == "roads":
        return str(about.get("kind_detail", "")).replace("_link", "") in ROAD_CLASSES
    if layer == "landuse":
        return kind in PARK_KINDS
    if layer == "places":
        return about.get("kind_detail") in ("city", "town", "village")
    if layer == "water":
        return kind in ("water", "lake", "river", "canal")
    return kind == "earth"


def _delta(points) -> list[int]:
    """A line on the storage grid: the first point, then the steps from it."""
    out: list[int] = []
    last = (0, 0)
    for x, y in np.rint(np.asarray(points) / SCALE).astype(int).tolist():
        if out and (x, y) == last:
            continue
        out += [x - last[0], y - last[1]]
        last = (x, y)
    return out


def _rings(shape, tolerance: float, smallest: float) -> list[list[int]]:
    """The rings of an area: outlines anticlockwise, the holes in them clockwise."""
    from shapely.geometry import Polygon
    from shapely.geometry.polygon import orient

    out = []
    for polygon in _polygons(shape.simplify(tolerance)):
        polygon = orient(polygon)
        for ring in (polygon.exterior, *polygon.interiors):
            if Polygon(ring).area < smallest:
                continue
            line = _delta(ring.coords)
            if len(line) >= 8:
                out.append(line)
    return sorted(out, key=lambda line: (-len(line), line))


#: How far inland of the shore the build looks for a river, in degrees: about
#: 55 m, a little more than the two outlines can be simplified apart.
MOUTH_REACH = 0.0005


def _mouths(land: list[list[int]], water: list[list[int]]) -> list[list[int]]:
    """The stretches of the shore that lie across the mouth of a wide river.

    The area of a river ends where the sea begins, and there the outline of
    the land runs from one bank to the other over open water. Drawn as a shore
    it is a dam across the estuary. Each stretch is the place of its outline in
    ``land``, the first and the last of its points, and the place in ``water``
    of the river, which a map of the whole country can leave out.

    The land lies to the left of every outline, holes and all.
    """
    import numpy as np
    from shapely import STRtree, points as as_points
    from shapely.geometry import LinearRing, Polygon

    def ring(row: list[int]):
        return np.cumsum(np.reshape(row, (-1, 2)), axis=0) * SCALE

    outlines = [ring(row) for row in water]
    outer = [LinearRing(outline).is_ccw for outline in outlines]
    tree = STRtree([Polygon(outline) for outline in outlines])
    mouths: list[list[int]] = []
    for place, row in enumerate(land):
        at = ring(row)
        step = np.diff(at, axis=0)
        inland = np.column_stack([-step[:, 1], step[:, 0]]) / np.hypot(*step.T)[:, None] * MOUTH_REACH
        rivers: list[set[int]] = []
        for along in (0.25, 0.5, 0.75):
            spots, held = tree.query(as_points(at[:-1] + step * along + inland), predicate="within")
            found: list[set[int]] = [set() for _ in step]
            for spot, river in zip(spots.tolist(), held.tolist(), strict=True):
                found[spot].add(river)
            # an island in the river is no river
            rivers = [a & b for a, b in zip(rivers, found, strict=True)] if rivers else found
        for k, here in enumerate(rivers):
            wide = [river for river in here if outer[river]]
            if not wide or any(not outer[river] for river in here):
                continue
            if mouths and mouths[-1][0] == place and mouths[-1][2] == k and mouths[-1][3] == wide[0]:
                mouths[-1][2] = k + 1
            else:
                mouths.append([place, k, k + 1, wide[0]])
    return mouths


def _joined(shapes: list, tolerance: float, shortest: float) -> list[list[int]]:
    """Lines merged end to end, simplified, the stubs left out.

    A short piece stays where it joins two others: between two stretches of
    dual carriageway a road is one line for a few hundred metres, and without
    it the road stopped and started again.
    """
    import shapely
    from shapely.ops import linemerge, unary_union

    merged = linemerge(unary_union(shapes)) if len(shapes) > 1 else shapes[0]
    lines = _lines(merged)
    tree = shapely.STRtree(lines)

    def joins(line) -> bool:
        ends = [shapely.Point(line.coords[i]) for i in (0, -1)]
        return ends[0].distance(ends[1]) > 0.0008 and all(
            len(tree.query(end, "dwithin", 0.0004)) > 1 for end in ends)

    kept = [line.simplify(tolerance) for line in lines
            if line.length >= shortest or joins(line)]
    return sorted((_delta(line.coords) for line in kept), key=lambda d: (-len(d), d))


def _without_strays(roads: dict[str, list]) -> dict[str, list]:
    """The roads by class, widest first, each piece in the class it stands among.

    A wide road leads somewhere. A piece with under ``STRAY_ROAD`` of road as
    wide as itself, its own length counted, within that distance is a slip in
    the source: 2.5 km of a mine's own road, entered as a motorway 38 km from
    the next one, was a red mark by itself on the map of the country. It goes
    one class down, and on down until it stands among roads of its class; the
    minor roads take what is left.
    """
    import shapely

    kinds, settled, wide = list(roads), dict(roads), []
    for kind, narrower in itertools.pairwise(kinds):
        lines = wide + settled[kind]
        tree = shapely.STRtree(lines)
        stays, stray = [], []
        for line in settled[kind]:
            near = sum(lines[i].length for i in tree.query(line, "dwithin", STRAY_ROAD))
            (stray if near < STRAY_ROAD else stays).append(line)
        settled[kind], settled[narrower] = stays, settled[narrower] + stray
        wide += stays
    return settled


def _river_name(props: dict) -> str:
    """A river's name as a map writes it.

    Some are entered with the abbreviation for river in front of the name and
    a row of spaces ("R.     Mafinsa"), some without a capital, and one creek
    with a slip of the key. Two stretches along the border carry the border's
    name ("Guinée - Sierra Leone"), and one two letters that are no name:
    those rivers are drawn without one.
    """
    name = " ".join((props.get("name:en") or props.get("name") or "").split())
    name = re.sub(r"^R\.\s*", "", name).replace("Creekk", "Creek")
    if "Sierra Leone" in name or len(name) < 3:
        return ""
    return name[:1].upper() + name[1:]


#: Protected areas a reader knows the country by. The tiles carry more, down
#: to classified plots; these are the national parks and the large reserves.
PARK_KINDS = ("national_park", "nature_reserve", "protected_area")

#: What each class of road is called here, widest first.
ROAD_CLASSES = {
    "motorway": "trunk", "trunk": "trunk", "primary": "primary",
    "secondary": "secondary", "tertiary": "tertiary",
}

#: How far a wide road runs, or how near it comes to another, in degrees:
#: about 5 km. A piece with less road as wide as itself in its reach is none.
STRAY_ROAD = 0.045

#: The mountain on every atlas map of the country, at its published height.
#: The relief picture shows it; a height is never read out of the picture.
PEAKS = [["Mount Bintumani", -11.1139, 9.2267, 1945]]

#: The order places are named in when there is not room for all of them: the
#: national capitals, the towns a district is run from with the other cities,
#: the towns, the villages. It is only that, an order: OpenStreetMap's own
#: classes put Kailahun below Ibo Town, a suburb of Freetown, and most of its
#: population figures here are placeholders, so neither can say which name a
#: reader is looking for.
CAPITALS = ("Freetown", "Conakry", "Monrovia")
DISTRICT_TOWNS = (
    "Bo", "Bonthe", "Kabala", "Bendugu", "Kailahun", "Kamakwie", "Kambia",
    "Kenema", "Koidu", "Magburaka", "Makeni", "Moyamba", "Port Loko",
    "Pujehun", "Waterloo",
)
#: A town this close to a city, in degrees, is one of its suburbs and is
#: named among the villages: about 13 km.
SUBURB = 0.12


#: How far, in degrees, a shore or a line may be moved to lose a corner. The
#: tiles are drawn to about 40 m near the country; this is under that.
SHORE_TOLERANCE = 0.00025
LINE_TOLERANCE = 0.0003


def build_basemap(raw: Path, rows: list[dict], build: str) -> tuple[dict, object]:
    """The OpenStreetMap layers as whole-number lines, and the neighbours' ground."""
    from shapely.geometry import box
    from shapely.ops import unary_union

    layers = osm_layers(raw)
    frame = box(*WINDOW)
    earth = unary_union([
        g for g, p in layers["earth"] if _polygons(g) and p.get("kind") == "earth"
    ]).intersection(frame)
    country = unary_union([p for row in rows for p in row["shape"]])

    water = unary_union([
        g for g, p in layers["water"]
        if _polygons(g) and p.get("kind") in ("water", "lake", "river", "canal")
    ]).intersection(frame)

    # Guinea and Liberia: the land that is not the country's, without the
    # slivers and the threads two drawings of one coast leave between them,
    # nor the islands of the Sierra Leone River that the boundary file leaves
    # out: each neighbour is one piece of over a thousand square kilometres
    beyond = earth.difference(country.buffer(1e-9))
    foreign = unary_union([
        p for p in _polygons(beyond.buffer(-0.003)) if p.area > 0.1]).buffer(0.0035)
    abroad = beyond.intersection(foreign.buffer(0.001))

    rivers: dict[str, list] = collections.defaultdict(list)
    for geometry, props in layers["water"]:
        if props.get("kind") == "river" and _lines(geometry):
            rivers[_river_name(props)] += _lines(geometry)
    river_rows = []
    for name in sorted(rivers):
        lines = _joined(rivers[name], LINE_TOLERANCE, 0.02 if name else 0.05)
        if lines:
            river_rows.append({"name": name, "lines": lines})

    roads: dict[str, list] = {kind: [] for kind in ROAD_CLASSES.values()}
    for geometry, props in layers["roads"]:
        kind = ROAD_CLASSES.get(str(props.get("kind_detail", "")).replace("_link", ""))
        if kind and _lines(geometry):
            roads[kind] += _lines(geometry)
    road_rows = [
        {"kind": kind, "lines": _joined(lines, LINE_TOLERANCE, 0.004)}
        for kind, lines in _without_strays(roads).items()
    ]

    found: dict[tuple[str, int, int], list] = {}
    for geometry, props in layers["places"]:
        kind = props.get("kind_detail")
        name = (props.get("name:en") or props.get("name") or "").strip()
        if kind not in ("city", "town", "village") or not name or geometry.geom_type != "Point":
            continue
        home = country.contains(geometry)
        if kind == "village" and not home:
            continue
        if name in CAPITALS and kind == "city":
            rank = 0
        elif kind == "city" or (home and kind == "town" and name in DISTRICT_TOWNS):
            rank = 1
        else:
            rank = 2 if kind == "town" else 3
        found.setdefault((name, round(geometry.x * 50), round(geometry.y * 50)), [
            name, rank, int(home), round(geometry.x, 4), round(geometry.y, 4)])
    cities = [p for p in found.values() if p[1] < 2]
    for place in found.values():
        if place[1] == 2 and any(
                math.hypot(place[3] - c[3], place[4] - c[4]) < SUBURB for c in cities):
            place[1] = 3
    places = sorted(found.values(), key=lambda p: (p[1], -p[2], p[0], p[3]))

    parks = []
    grouped: dict[str, list] = collections.defaultdict(list)
    for geometry, props in layers["landuse"]:
        if props.get("kind") in PARK_KINDS and _polygons(geometry):
            grouped[(props.get("name:en") or props.get("name") or "").strip()].append(geometry)
    for name in sorted(grouped):
        ground = unary_union(grouped[name]).intersection(earth)
        if ground.area * 12_200 >= 10:  # square kilometres
            parks.append({"name": name, "rings": _rings(ground, 0.001, 2e-5)})

    west, south, east, north = WINDOW
    shore, wide = _rings(earth, SHORE_TOLERANCE, 1.5e-6), _rings(water, SHORE_TOLERANCE, 4e-6)
    document = {
        "name": "sl_basemap_osm",
        "attribution": OSM_ATTRIBUTION,
        "osm_build": build,
        "window": list(WINDOW),
        "scale": SCALE,
        "relief": {
            "window": list(WINDOW), "shade": "sl_relief_shade.jpg",
            "tint": "sl_relief_tint.jpg", "attribution": RELIEF_ATTRIBUTION,
        },
        "land": shore,
        "abroad": _rings(abroad, SHORE_TOLERANCE, 2e-4),
        "water": wide,
        "mouths": _mouths(shore, wide),
        "rivers": river_rows,
        "roads": road_rows,
        "places": places,
        "parks": parks,
        "peaks": PEAKS,
    }
    assert west < east and south < north
    return document, foreign


# ---------------------------------------------------------------------------
# Relief
# ---------------------------------------------------------------------------

#: The shade picture's cell, in degrees: about 165 m on the ground. It is the
#: heaviest thing the maps draw, and one a third finer is half as heavy again
#: for a difference that shows only on maps under 20 km across, where the
#: shading is laid on lightly.
SHADE_CELL = 0.0015
#: The tint's. It is a wash of colour, so a coarse one serves.
TINT_CELL = 0.010

#: The wash of colour under a reference map, by height in metres.
TINT_STOPS = [
    (0, (236, 240, 224)), (40, (232, 238, 216)), (100, (236, 236, 210)),
    (200, (240, 232, 204)), (400, (238, 222, 188)), (700, (228, 205, 168)),
    (1100, (212, 186, 150)), (1900, (196, 170, 140)),
]


def heights(raw: Path):
    """The terrain tiles as one array of metres, and the reader of it."""
    from PIL import Image
    from scipy.ndimage import gaussian_filter, map_coordinates

    columns, rows = _tile_range()
    fold = 2 ** (TERRAIN_ZOOM - ZOOM)
    side = 256 * fold  # of a zoom 10 tile, in the cells of the mosaic
    mosaic = np.zeros((len(rows) * side, len(columns) * side), np.float32)
    for z, x, y in _tiles(raw, TERRAIN_ZOOM):
        tile = np.asarray(Image.open(raw / "terrain" / f"{z}_{x}_{y}.png").convert("RGB"),
                          dtype=np.float32)
        metres = tile[..., 0] * 256 + tile[..., 1] + tile[..., 2] / 256 - 32768
        if z == ZOOM:
            metres = metres.repeat(fold, axis=0).repeat(fold, axis=1)
        step = 256 if z == TERRAIN_ZOOM else side
        x0 = columns[0] * fold if z == TERRAIN_ZOOM else columns[0]
        y0 = rows[0] * fold if z == TERRAIN_ZOOM else rows[0]
        i, j = (x - x0) * step, (y - y0) * step
        mosaic[j:j + step, i:i + step] = metres
    mosaic = _without_spikes(mosaic, fold)

    def sample(cell: float, smooth: float):
        """Heights at the middle of each cell; ``smooth`` in cells."""
        west, south, east, north = WINDOW
        lons = np.arange(round((east - west) / cell)) * cell + west + cell / 2
        lats = north - np.arange(round((north - south) / cell)) * cell - cell / 2
        scale = 2**ZOOM * side
        px = (lons + 180) / 360 * scale - columns[0] * side - 0.5
        py = (1 - np.arcsinh(np.tan(np.radians(lats))) / np.pi) / 2 * scale - rows[0] * side - 0.5
        ground = gaussian_filter(mosaic, smooth * cell * scale / 360) if smooth else mosaic
        return lons, lats, map_coordinates(
            ground, np.meshgrid(py, px, indexing="ij"), order=1)

    return sample


def _without_spikes(measured, fold: int):
    """The heights, at sea level or above, without the radar's false ones.

    The tiles carry a few cells hundreds of metres off the ground around
    them: 1,796 m beside a creek near Waterloo, where the land is a metre
    above the tide. Shaded, one of those is a mountain. The false ones come
    in pairs, a peak with a pit far below sea level beside it, and that tells
    them from the granite hills standing 200 m over the northern plains,
    which are as sudden and are there.
    """
    from scipy.ndimage import binary_dilation, maximum_filter, median_filter, minimum_filter

    ground = np.maximum(measured, 0.0)
    high, wide = (n // fold for n in ground.shape)

    def blocks(values, take):
        return take(values.reshape(high, fold, wide, fold), axis=(1, 3))

    def fine(values):
        return values.repeat(fold, axis=0).repeat(fold, axis=1)

    middle = median_filter(blocks(ground, np.mean), size=9)
    gentle = maximum_filter(middle, size=15) - minimum_filter(middle, size=15) < 80.0
    beside_a_pit = minimum_filter(blocks(measured, np.min), size=11) < -20.0
    off = np.abs(ground - fine(middle))
    false = fine(gentle) & (((off > 60.0) & fine(beside_a_pit)) | (off > 300.0))
    print(f"  {int(false.sum())} false heights replaced")
    return np.where(binary_dilation(false, iterations=2 * fold), fine(middle), ground)


def build_relief(raw: Path) -> None:
    """The two pictures. Grey 128 is level ground; a flat map stays flat."""
    from PIL import Image

    from scipy.ndimage import gaussian_filter

    sample = heights(raw)
    lons, lats, ground = sample(SHADE_CELL, 0.6)
    north_step = SHADE_CELL * 110_574.0
    east_step = SHADE_CELL * 111_320.0 * np.cos(np.radians(lats))[:, None]
    down, right = np.gradient(ground)
    slope_e, slope_n = right / east_step, -down / north_step

    def light(azimuth: float, altitude: float, exaggeration: float = 7.0):
        turn, rise = math.radians(90.0 - azimuth), math.radians(altitude)
        x, y = -slope_e * exaggeration, -slope_n * exaggeration
        return (x * math.cos(rise) * math.cos(turn) + y * math.cos(rise) * math.sin(turn)
                + math.sin(rise)) / np.sqrt(x**2 + y**2 + 1.0)

    lit = sum(w * light(az, alt) / math.sin(math.radians(alt)) for w, az, alt in
              ((0.5, 315, 45), (0.2, 270, 40), (0.2, 0, 40), (0.1, 225, 40)))
    # level ground is 1.0; slopes facing the light rise above it, slopes away
    # from it fall below. Eased at the ends, so that the steep side of the
    # Freetown peninsula keeps its ridges instead of filling in solid.
    shade = 128.0 + 118.0 * np.tanh((lit - 1.0) * 1.3)
    # softer beyond the country, where it is only a setting: a third off the
    # weight of the picture
    near = np.zeros(shade.shape, np.float32)
    for x, y in _near_tiles(raw):
        west, south, east, north = _tile_box(ZOOM, x, y)
        near[np.ix_((lats > south) & (lats <= north), (lons >= west) & (lons < east))] = 1.0
    near = gaussian_filter(near, 0.02 / SHADE_CELL)
    shade = shade * near + gaussian_filter(shade, 2.2) * (1.0 - near)
    shade = shade.round().astype(np.uint8)
    path = OUT / "sl_relief_shade.jpg"
    Image.fromarray(shade, "L").save(path, quality=40, optimize=True, progressive=False)
    print(f"wrote {path.name}: {shade.shape[1]} x {shade.shape[0]}, {path.stat().st_size:,} B")

    _, _, ground = sample(TINT_CELL, 0.6)
    stops = [h for h, _ in TINT_STOPS]
    tint = np.stack([np.interp(ground, stops, [c[k] for _, c in TINT_STOPS])
                     for k in range(3)], axis=-1).round().astype(np.uint8)
    path = OUT / "sl_relief_tint.jpg"
    Image.fromarray(tint, "RGB").save(path, quality=88, subsampling=0, optimize=True)
    print(f"wrote {path.name}: {tint.shape[1]} x {tint.shape[0]}, {path.stat().st_size:,} B")


# ---------------------------------------------------------------------------

def _write_json(path: Path, document: dict) -> None:
    text = json.dumps(document, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text + "\n", encoding="utf-8")
    print(f"wrote {path.name}: {path.stat().st_size:,} B, "
          f"{len(gzip.compress(text.encode(), 9)):,} B compressed")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--raw", type=Path, required=True, help="where the raw inputs are kept")
    parser.add_argument("--fetch", action="store_true", help="download the raw inputs first")
    parser.add_argument("--osm-build", default=OSM_BUILD, help="Protomaps daily build, YYYYMMDD")
    parser.add_argument("--former", type=Path, default=None,
                        help="geoBoundaries SLE ADM3 GeoJSON, to read the names used before "
                             "2017 again; without it the table keeps the ones it has")
    parser.add_argument("--only", choices=("boundaries", "relief"), default=None)
    parser.add_argument("--check", action="store_true",
                        help="measure the bundled boundaries against the release and write nothing")
    args = parser.parse_args()
    if args.check:
        bundled = json.loads((OUT / "sl_boundaries_cod_ab.topojson").read_text(encoding="utf-8"))
        check(bundled)
        check_drift(args.raw, bundled)
        return
    if args.fetch:
        fetch(args.raw, args.osm_build)
    if args.only != "relief":
        rows = chiefdom_shapes(args.raw)
        basemap, foreign = build_basemap(args.raw, rows, args.osm_build)
        boundaries = topology(rows, foreign)
        check(boundaries)
        check_drift(args.raw, boundaries)
        _write_json(OUT / "sl_boundaries_cod_ab.topojson", boundaries)
        build_tables(rows, args.former)
        _write_json(OUT / "sl_basemap_osm.json", basemap)
    if args.only != "boundaries":
        build_relief(args.raw)


if __name__ == "__main__":
    main()
