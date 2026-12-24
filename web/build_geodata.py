"""Prepare the bundled geology, hydrogeology and population tables.

The coast, the borders, the rivers, the roads and the relief every map is
drawn on are made by ``web/build_basemap.py``. This script makes the layers
that lie on them:

``src/groundwater/data/sl_geology_usgs.geojson``
    Geology clipped to the Sierra Leone window from the USGS Geologic
    Map of Africa (geo2_7g, Open-File Report 97-470A; public domain),
    with the dataset's own unit codes, names, eras and colours.

``src/groundwater/data/sl_hydrogeology_bgs.geojson``
    Aquifer type and productivity from the BGS Africa Groundwater Atlas
    country map (CC BY-SA 4.0), from the shapefile committed in
    ``WaterProjectFiles/``.

``src/groundwater/data/sl_population_district.csv``
    Resident population of the 16 current districts from the Statistics
    Sierra Leone 2015 Population and Housing Census (sums to the official
    national total of 7,092,113). Built from embedded published figures,
    so no raw download is needed.

``src/groundwater/data/sl_population_chiefdom.csv``
    The 2015 census population of all 208 chiefdoms (Statistics Sierra
    Leone, "Distribution of Total Population by Regions, Districts and
    Chiefdoms"), extracted from the census PDF. A committed source file
    (the 16 district subtotals reproduce the official district totals
    exactly), not rebuilt here.

The raw geology is NOT committed (about 40 MB). To regenerate it, first
download into a working directory:

    Africa_Geological_Data.{shp,shx,dbf,prj} from
      https://github.com/Heed725/Africa_Geology_Data_Shapefile
      (mirror of the USGS data; also at pubs.usgs.gov OFR 97-470A)

then run:

    python web/build_geodata.py --raw <working directory>

Requires ``pyshp`` (pure Python) for the shapefile only.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "src" / "groundwater" / "data"

# Sierra Leone window with a margin so the country mask has clean edges.
BBOX = (-13.55, 6.70, -10.05, 10.15)  # lon_min, lat_min, lon_max, lat_max

GEOLOGY_ATTRIBUTION = (
    "Geology from the USGS Geologic Map of Africa (geo2_7g, Open-File "
    "Report 97-470A), public domain, 1:5,000,000 scale; clipped to the "
    "Sierra Leone window without modification of the unit boundaries "
    "beyond line simplification."
)
HYDRO_ATTRIBUTION = (
    "Hydrogeology (aquifer type and productivity) from the BGS Africa "
    "Groundwater Atlas country map for Sierra Leone (O Dochartaigh 2021, "
    "BGS Open Report OR/21/063), CC BY-SA 4.0. This derived file is "
    "likewise CC BY-SA 4.0. Source shapefile and licence in "
    "WaterProjectFiles/SierraLeone_BGS_Hydrogeology/."
)

# Display labels and colours for the BGS aquifer classes.
HYDRO_CLASSES = {
    "U-M/H": ("Unconsolidated intergranular aquifer - moderate to high productivity", "#6BAED6"),
    "CSF-L/M": ("Consolidated sedimentary aquifer, fracture flow - low to moderate productivity", "#74C476"),
    "B-L": ("Basement aquifer - low productivity", "#FDBB84"),
    "I-L": ("Igneous intrusive aquifer - low productivity", "#C994C7"),
    "n/a": ("Surface water", "#2171B5"),
}


# ---------------------------------------------------------------------------
# Geometry helpers (pure Python, degree coordinates)
# ---------------------------------------------------------------------------

def simplify_ring(points: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    """Douglas-Peucker simplification; keeps rings closed.

    A closed ring cannot go straight through DP (the anchor segment
    start == end is degenerate and the whole ring collapses), so it is
    split at the vertex farthest from the start and each half is
    simplified separately.
    """
    pts = [tuple(p) for p in points]
    closed = pts[0] == pts[-1]
    if not closed:
        return _dp(pts, tol)
    pts = pts[:-1]
    if len(pts) < 4:
        return pts + [pts[0]]
    x0, y0 = pts[0]
    split = max(
        range(1, len(pts)),
        key=lambda i: (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2,
    )
    first = _dp(pts[: split + 1], tol)
    second = _dp(pts[split:] + [pts[0]], tol)
    out = first[:-1] + second[:-1]
    if len(out) < 3:
        return pts + [pts[0]]
    return out + [out[0]]


def _dp(pts: list[tuple[float, float]], tol: float) -> list[tuple[float, float]]:
    if len(pts) < 3:
        return list(pts)
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    norm = (dx * dx + dy * dy) ** 0.5 or 1e-12
    index, dmax = 0, 0.0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        d = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / norm
        if d > dmax:
            index, dmax = i, d
    if dmax > tol:
        left = _dp(pts[: index + 1], tol)
        right = _dp(pts[index:], tol)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def clip_ring_to_bbox(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Sutherland-Hodgman clip of a polygon ring against the bbox."""
    lon_min, lat_min, lon_max, lat_max = BBOX
    edges = (
        lambda p: p[0] >= lon_min,
        lambda p: p[0] <= lon_max,
        lambda p: p[1] >= lat_min,
        lambda p: p[1] <= lat_max,
    )
    intersect = (
        lambda a, b: (lon_min, a[1] + (b[1] - a[1]) * (lon_min - a[0]) / (b[0] - a[0])),
        lambda a, b: (lon_max, a[1] + (b[1] - a[1]) * (lon_max - a[0]) / (b[0] - a[0])),
        lambda a, b: (a[0] + (b[0] - a[0]) * (lat_min - a[1]) / (b[1] - a[1]), lat_min),
        lambda a, b: (a[0] + (b[0] - a[0]) * (lat_max - a[1]) / (b[1] - a[1]), lat_max),
    )
    ring = [tuple(p) for p in points]
    for inside, cross in zip(edges, intersect, strict=True):
        if not ring:
            return []
        out: list[tuple[float, float]] = []
        prev = ring[-1]
        for cur in ring:
            if inside(cur):
                if not inside(prev):
                    out.append(cross(prev, cur))
                out.append(cur)
            elif inside(prev):
                out.append(cross(prev, cur))
            prev = cur
        ring = out
    if ring and ring[0] != ring[-1]:
        ring = ring + [ring[0]]
    return ring


def signed_ring_area(points: list[tuple[float, float]]) -> float:
    """Shoelace area in square degrees, keeping its sign.

    The sign is the winding, and the winding is what tells an outer ring
    from a hole. A shapefile writes outer rings clockwise and the holes
    that cut them counter-clockwise, which in the usual x-right, y-up
    reading makes an outer ring negative and a hole positive.
    """
    total = 0.0
    # points[1:] is one shorter by design: each vertex pairs with its successor.
    for (x1, y1), (x2, y2) in zip(points, points[1:], strict=False):
        total += x1 * y2 - x2 * y1
    return total / 2.0


def ring_area(points: list[tuple[float, float]]) -> float:
    """Absolute shoelace area in square degrees."""
    return abs(signed_ring_area(points))


def point_in_ring(point: tuple[float, float], ring: list[tuple[float, float]]) -> bool:
    """Ray casting, used only to decide which outer ring a hole cuts."""
    x, y = point
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False):
        if (y1 > y) != (y2 > y):
            crossing = x1 + (y - y1) * (x2 - x1) / (y2 - y1)
            if x < crossing:
                inside = not inside
    return inside


def rings_to_polygons(
    rings: list[list[tuple[float, float]]],
) -> list[list[list[tuple[float, float]]]]:
    """Group a shape's rings into polygons, each outer ring with its holes.

    Every ring used to become a filled polygon of its own, carrying the
    parent's unit code: 34 of the 92 geology features and 10 of the 40
    hydrogeology ones were holes, and thirteen of them were drawn on top of
    the unit they should have cut. The dolerite dykes in Kono, Koinadugu and
    Falaba, and the igneous aquifer around Kamakwie, vanished from the maps
    behind the hole that should have exposed them (ROADMAP
    data-ingestion-6).
    """
    outers = [r for r in rings if signed_ring_area(r) <= 0]
    holes = [r for r in rings if signed_ring_area(r) > 0]
    if not outers:
        # A shape whose every ring winds the other way is one this rule
        # cannot read; treat each ring as its own polygon rather than drop it.
        return [[r] for r in rings]
    polygons: list[list[list[tuple[float, float]]]] = [[r] for r in outers]
    for hole in holes:
        # A hole's own vertices decide which ring it cuts, not its first one
        # alone: a hole clipped at the window's edge starts on that edge,
        # which is also the edge of the outer ring clipped with it, and a ray
        # cast from a point on a boundary says "outside" as readily as
        # "inside". Three Precambrian holes were dropped that way. The outer
        # ring holding the most of its vertices wins, and among equals the
        # smallest, so a hole in an island is cut from the island and not
        # from the continent around it.
        counts = [
            sum(point_in_ring(p, poly[0]) for p in hole[:-1]) for poly in polygons
        ]
        if not any(counts):
            print(f"  a hole of {ring_area(hole):.5f} square degrees lies in no "
                  "outer ring of its shape and is left out")
            continue
        best = max(
            range(len(polygons)),
            key=lambda i: (counts[i], -ring_area(polygons[i][0])),
        )
        polygons[best].append(hole)
    return polygons


# ---------------------------------------------------------------------------
# Builders
# ---------------------------------------------------------------------------

def build_geology(raw: Path, tol: float = 0.004, min_area: float = 2e-4) -> Path:
    import shapefile  # pyshp, only needed here

    sf = shapefile.Reader(str(raw / "Africa_Geological_Data"))
    fields = [f[0] for f in sf.fields[1:]]
    features = []
    for i, shape in enumerate(sf.iterShapes()):
        x0, y0, x1, y1 = shape.bbox
        if x1 < BBOX[0] or x0 > BBOX[2] or y1 < BBOX[1] or y0 > BBOX[3]:
            continue
        rec = dict(zip(fields, sf.record(i), strict=True))
        if rec["GLG"] in ("SEA",):
            continue
        parts = list(shape.parts) + [len(shape.points)]
        kept = []
        for start, end in zip(parts[:-1], parts[1:], strict=True):
            ring = clip_ring_to_bbox(shape.points[start:end])
            if len(ring) < 4:
                continue
            ring = simplify_ring(ring, tol)
            if len(ring) < 4 or ring_area(ring) < min_area:
                continue
            kept.append(ring)
        # A hole is a hole, not another polygon of the same unit laid on top
        # of the one it cuts.
        for polygon in rings_to_polygons(kept):
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "glg": rec["GLG"],
                        "unit": str(rec["long_name"]),
                        "era": str(rec["era"]),
                        "color": str(rec["color"]),
                    },
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [
                            [[round(x, 4), round(y, 4)] for x, y in ring]
                            for ring in polygon
                        ],
                    },
                }
            )
    # biggest polygons first so small units draw on top
    features.sort(
        key=lambda f: ring_area(
            [tuple(p) for p in f["geometry"]["coordinates"][0]]
        ),
        reverse=True,
    )
    out = OUT / "sl_geology_usgs.geojson"
    payload = {
        "type": "FeatureCollection",
        "name": "sl_geology_usgs",
        "description": GEOLOGY_ATTRIBUTION,
        "features": features,
    }
    out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KB, {len(features)} polygons)")
    return out


def build_hydrogeology(tol: float = 0.002, min_area: float = 1e-4) -> Path:
    """BGS hydrogeology map from the committed source shapefile."""
    import shapefile  # pyshp, only needed here

    src = REPO / "WaterProjectFiles" / "SierraLeone_BGS_Hydrogeology"
    sf = shapefile.Reader(str(src / "SierraLeone_HG"))
    fields = [f[0] for f in sf.fields[1:]]
    features = []
    for i, shape in enumerate(sf.iterShapes()):
        rec = dict(zip(fields, sf.record(i), strict=True))
        code = str(rec.get("SLHGComb", "")).strip()
        label, color = HYDRO_CLASSES.get(
            code, (f"{rec.get('SLGLG', 'unit')} ({code})", "#CCCCCC")
        )
        parts = list(shape.parts) + [len(shape.points)]
        kept = []
        for start, end in zip(parts[:-1], parts[1:], strict=True):
            ring = simplify_ring([tuple(p) for p in shape.points[start:end]], tol)
            if len(ring) < 4 or ring_area(ring) < min_area:
                continue
            kept.append(ring)
        # as in the geology build: a hole cuts its unit, it does not cover it
        for polygon in rings_to_polygons(kept):
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "code": code,
                        "geology": str(rec.get("SLGLG", "")),
                        "unit": label,
                        "color": color,
                    },
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [
                            [[round(x, 4), round(y, 4)] for x, y in ring]
                            for ring in polygon
                        ],
                    },
                }
            )
    features.sort(
        key=lambda f: ring_area(
            [tuple(p) for p in f["geometry"]["coordinates"][0]]
        ),
        reverse=True,
    )
    out = OUT / "sl_hydrogeology_bgs.geojson"
    payload = {
        "type": "FeatureCollection",
        "name": "sl_hydrogeology_bgs",
        "description": HYDRO_ATTRIBUTION,
        "features": features,
    }
    out.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1024:.0f} KB, {len(features)} polygons)")
    return out


# Statistics Sierra Leone, 2015 Population and Housing Census: resident
# population of the 16 current districts. Published government statistics;
# the values sum to the official national total of 7,092,113.
DISTRICT_POPULATION_2015 = {
    "Bo": 575478, "Bombali": 422960, "Bonthe": 200781, "Falaba": 205353,
    "Kailahun": 526379, "Kambia": 345474, "Karene": 285546, "Kenema": 609891,
    "Koinadugu": 204019, "Kono": 506100, "Moyamba": 318588, "Port Loko": 530865,
    "Pujehun": 346461, "Tonkolili": 513984, "Western Area Rural": 444270,
    "Western Area Urban": 1055964,
}


def build_population() -> Path:
    """District population table (2015 census, 16 current districts).

    Writes ``sl_population_district.csv`` from the published Statistics Sierra
    Leone figures embedded above (they are the authoritative source, so no raw
    download is needed).
    """
    assert sum(DISTRICT_POPULATION_2015.values()) == 7_092_113
    out = OUT / "sl_population_district.csv"
    lines = ["district,population"] + [
        f"{d},{DISTRICT_POPULATION_2015[d]}"
        for d in sorted(DISTRICT_POPULATION_2015)
    ]
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(DISTRICT_POPULATION_2015)} districts)")
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", default=None,
                        help="directory holding the downloaded geology; omit to "
                        "rebuild only the layers with a committed source")
    args = parser.parse_args()
    if args.raw:
        build_geology(Path(args.raw))
    build_hydrogeology()
    build_population()


if __name__ == "__main__":
    main()
