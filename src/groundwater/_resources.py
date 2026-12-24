"""Reading the data tables and map layers bundled in the wheel.

Every module that read a bundled file had grown its own few lines to do
it - coverage, mapping.regional three times over, mapping.lithology,
quality.standards, costing, supervision twice and readiness - each
spelling the package path and the encoding for itself. There is one way
here.

The map layers are the one thing held. :func:`bundled_json` parses a
bundled layer once per process, so coverage's chiefdom polygons and
mapping's chiefdom areas come off the same parse. The parsed layer is
shared, so a caller builds its own objects from it and never changes it.
The tables are small and the modules that ask for them often already keep
what they build from them.

The boundaries are one TopoJSON file, in which a border between two areas
is stored once. :func:`bundled_boundaries` unpacks one of its layers into
the GeoJSON every reader here already takes.

A file the *caller* names is never held: it can change between calls,
and a stale answer there would be a wrong answer. Only the copy that
ships in the wheel is kept, because it cannot change while the process
runs.
"""

from __future__ import annotations

import functools
import json
from importlib import resources
from pathlib import Path

__all__ = ["bundled_text", "bundled_bytes", "bundled_json", "bundled_boundaries"]


def bundled_text(name: str, path: str | Path | None = None) -> str:
    """Text of the bundled data file ``name``, or of ``path`` when given."""
    if path is not None:
        return Path(path).read_text(encoding="utf-8")
    return (resources.files("groundwater") / "data" / name).read_text(
        encoding="utf-8"
    )


@functools.lru_cache(maxsize=8)
def _bundled_json(name: str) -> dict:
    return json.loads(bundled_text(name))


def bundled_json(name: str, path: str | Path | None = None) -> dict:
    """Parsed JSON of the bundled file ``name``, or of ``path`` when given.

    The bundled copy is parsed once per process and shared; treat it as
    read-only. ``path`` is read afresh every time.
    """
    if path is not None:
        return json.loads(bundled_text(name, path))
    return _bundled_json(name)


def bundled_bytes(name: str) -> bytes:
    """The bundled data file ``name`` as it is stored: a picture."""
    return (resources.files("groundwater") / "data" / name).read_bytes()


#: The country, its districts and its chiefdoms, and the borders as lines.
BOUNDARIES = "sl_boundaries_cod_ab.topojson"


@functools.lru_cache(maxsize=1)
def _boundary_arcs() -> list[list[list[float]]]:
    """Every stored line of the boundary file, in degrees.

    A TopoJSON arc is whole numbers: its first point, then the step to each
    point after it, all to be multiplied by one scale.
    """
    document = bundled_json(BOUNDARIES)
    scale_x, scale_y = document["transform"]["scale"]
    arcs = []
    for arc in document["arcs"]:
        x = y = 0
        points = []
        for dx, dy in arc:
            x += dx
            y += dy
            points.append([x * scale_x, y * scale_y])
        arcs.append(points)
    return arcs


def _joined(numbers: list[int]) -> list[list[float]]:
    """Arcs joined end to end; a negative number is the arc read backwards."""
    arcs = _boundary_arcs()
    line: list[list[float]] = []
    for number in numbers:
        points = arcs[number] if number >= 0 else arcs[~number][::-1]
        line.extend(points[1:] if line else points)
    return line


@functools.lru_cache(maxsize=8)
def bundled_boundaries(layer: str) -> dict:
    """One layer of the bundled boundaries, as a GeoJSON FeatureCollection.

    ``country``, ``districts``, ``chiefdoms``, or ``lines``: every border
    once, by ``kind`` (coast, border, district or chiefdom). Unpacked once
    per process and shared; treat it as read-only.
    """
    document = bundled_json(BOUNDARIES)
    features = []
    for geometry in document["objects"][layer]["geometries"]:
        kind, arcs = geometry["type"], geometry["arcs"]
        coordinates = (
            [[_joined(ring) for ring in polygon] for polygon in arcs]
            if kind == "MultiPolygon" else [_joined(line) for line in arcs]
        )
        features.append({
            "type": "Feature",
            "properties": dict(geometry["properties"]),
            "geometry": {"type": kind, "coordinates": coordinates},
        })
    return {"type": "FeatureCollection", "name": layer,
            "attribution": document["attribution"], "features": features}
