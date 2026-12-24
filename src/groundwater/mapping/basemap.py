"""The ground under every map: coast, relief, rivers, roads, towns, borders.

A map of a borehole used to be a polygon, a dot and a scale bar. A reader
who knows the country finds a place by its river, its road and the next
town, so every map here is drawn on them: the real coast and inland water,
the rivers by name, the roads by class, the towns, the sixteen districts
and the chiefdoms, over a shaded picture of the relief.

:class:`MapSheet` is one map on a page. It is used in order:

1. ``ground()`` lays the sea, the land and, on a reference map, the wash of
   relief colour;
2. the caller draws its own polygons on ``sheet.ax`` (zorder 1 to 3);
3. ``reference()`` lays the shading, the sea again so that nothing runs over
   the shore, the water, the roads and the borders;
4. the caller draws its markers (zorder 7) and tells the sheet where they
   are with ``keep_clear``;
5. ``names()`` writes the place names where there is room for them, and
   ``finish()`` adds the graticule, scale bar, north arrow and credits.

What is drawn follows the width of ground on the map: a national map shows
the main rivers and the trunk roads, a 20 km one every track the data has.
The table that says so, with every colour and width, is
``data/map_style.json``, which the browser engine reads too
(``web/src/gwt-charts/125-maps-basemap.js`` is the same drawing there).

The layers are bundled and drawn offline. ``web/build_basemap.py`` makes
them from OpenStreetMap, the OCHA boundaries and the SRTM heights. The
relief is a picture, coloured by height on cells of about 1 km, and not an
elevation model: nothing in the toolkit is calculated from it, and it is
too coarse to site a borehole by.
"""

from __future__ import annotations

import functools
import io
import math
import textwrap
from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection
from matplotlib.font_manager import FontProperties
from matplotlib.lines import Line2D
from matplotlib.patches import PathPatch, Polygon, Rectangle
from matplotlib.path import Path as MplPath
from matplotlib.textpath import TextPath

from .._geometry import point_in_ring, points_in_ring
from .._resources import bundled_boundaries, bundled_bytes, bundled_json
from ..config import HouseStyle
from ..plotting import save_figure
from ..text import phrase
from . import cartography as carto

Box = tuple[float, float, float, float]  # lon_min, lat_min, lon_max, lat_max
Slant = Literal["normal", "italic"]

KM_PER_DEGREE = 111.32

#: Whose data each layer is, for the line under a map. In data/text/maps.yaml,
#: so both engines credit it in the same words.
ADMIN_CREDIT = phrase("maps.credit_boundaries")
BASEMAP_CREDIT = phrase("maps.credit_basemap")
ROADS_CREDIT = phrase("maps.credit_roads")
RELIEF_CREDIT = phrase("maps.credit_relief")


# ---------------------------------------------------------------------------
# The layers
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Place:
    name: str
    rank: int  # 0 a national capital, 1 a district town or city, 2 a town, 3 a village
    home: bool  # inside Sierra Leone
    lon: float
    lat: float


@dataclass(frozen=True)
class Line:
    points: np.ndarray
    box: Box

    @classmethod
    def of(cls, points: np.ndarray) -> Line:
        points = np.asarray(points, dtype=float)
        return cls(points, _bounds(points))


@dataclass(frozen=True)
class River:
    name: str
    lines: tuple[Line, ...]
    length_km: float


@dataclass(frozen=True)
class Basemap:
    land: tuple[Line, ...]
    abroad: tuple[Line, ...]
    water: tuple[Line, ...]
    #: where the outline of the land runs over the mouth of a wide river: the
    #: place in ``land``, the first and the last point, the place in ``water``
    mouths: tuple[tuple[int, int, int, int], ...]
    rivers: tuple[River, ...]
    roads: dict[str, tuple[Line, ...]]
    places: tuple[Place, ...]
    peaks: tuple[tuple[str, float, float, float], ...]


def style_table() -> dict:
    """The colours, widths and levels of detail both engines draw with."""
    return bundled_json("map_style.json")


def height_ramp():
    """The colours of the ground by height, from the coastal plain to the hills.

    The greens, buffs and browns of a printed topographic sheet. It was
    matplotlib's ``terrain``, whose lower quarter is blue and whose top is
    white, so low ground read as water and every hill stood under snow.
    """
    from matplotlib.colors import LinearSegmentedColormap

    return LinearSegmentedColormap.from_list("heights", style_table()["heights"])


def style_colour(name: str) -> str:
    return style_table()["colours"][name]


def _bounds(points: np.ndarray) -> Box:
    return (float(points[:, 0].min()), float(points[:, 1].min()),
            float(points[:, 0].max()), float(points[:, 1].max()))


def _length_km(points: np.ndarray) -> float:
    step = np.diff(points, axis=0) * KM_PER_DEGREE
    step[:, 0] *= math.cos(math.radians(float(points[:, 1].mean())))
    return float(np.hypot(step[:, 0], step[:, 1]).sum())


@functools.lru_cache(maxsize=1)
def load_basemap() -> Basemap:
    """The bundled OpenStreetMap layers, unpacked once per process."""
    data = bundled_json("sl_basemap_osm.json")
    scale = data["scale"]

    def lines(rows: list[list[int]]) -> tuple[Line, ...]:
        # the first pair is a position, every later pair the step to the next
        return tuple(
            Line.of(np.cumsum(np.asarray(row, dtype=float).reshape(-1, 2), axis=0) * scale)
            for row in rows
        )

    rivers = []
    for row in data["rivers"]:
        parts = lines(row["lines"])
        rivers.append(River(row["name"], parts, sum(_length_km(p.points) for p in parts)))
    return Basemap(
        land=lines(data["land"]), abroad=lines(data["abroad"]), water=lines(data["water"]),
        rivers=tuple(rivers),
        roads={row["kind"]: lines(row["lines"]) for row in data["roads"]},
        mouths=tuple((outline, first, last, river) for outline, first, last, river in data["mouths"]),
        places=tuple(Place(name, rank, bool(home), lon, lat)
                     for name, rank, home, lon, lat in data["places"]),
        peaks=tuple((name, lon, lat, metres) for name, lon, lat, metres in data["peaks"]),
    )


@functools.lru_cache(maxsize=1)
def border_lines() -> dict[str, tuple[Line, ...]]:
    """Every border once, by kind: coast, border, district, chiefdom."""
    return {
        feature["properties"]["kind"]: tuple(
            Line.of(np.asarray(line, dtype=float))
            for line in feature["geometry"]["coordinates"])
        for feature in bundled_boundaries("lines")["features"]
    }


@functools.lru_cache(maxsize=2)
def _relief(which: str) -> tuple[np.ndarray, Box]:
    """A relief picture as an array, north up, and the ground it covers."""
    from PIL import Image

    about = bundled_json("sl_basemap_osm.json")["relief"]
    with Image.open(io.BytesIO(bundled_bytes(about[which]))) as image:
        pixels = np.asarray(image)
    return pixels, tuple(about["window"])


def _known_ground() -> Box:
    """The box the bundled ground fills. Beyond it nothing is known."""
    west, south, east, north = bundled_json("sl_basemap_osm.json")["window"]
    return west, south, east, north


def ground_covers(box: Box) -> bool:
    """Whether the bundled ground reaches all of a map.

    Beyond it nothing is known, and drawing nothing would draw the sea.
    """
    west, south, east, north = _known_ground()
    return west <= box[0] and south <= box[1] and box[2] <= east and box[3] <= north


def in_box(box: Box, lon: float, lat: float) -> bool:
    """Whether a position is on a map of this ground."""
    return box[0] <= lon <= box[2] and box[1] <= lat <= box[3]


def on_known_ground(lon: float, lat: float) -> bool:
    """Whether the bundled ground reaches a position. Off it nothing is known."""
    return in_box(_known_ground(), lon, lat)


#: A map this many kilometres across or wider is drawn over the roads, the
#: rivers and the shore. They are placed to about 40 m: on a narrower map
#: that is a road drawn through the wrong peg.
GROUND_FROM_KM = 1.5


def ground_shown(box: Box) -> bool:
    """Whether the roads, the water and the towns belong on a map of a box:
    they are known all over it, and it is wide enough for them."""
    mid = math.radians((box[1] + box[3]) / 2.0)
    return ground_covers(box) and (box[2] - box[0]) * KM_PER_DEGREE * math.cos(mid) >= GROUND_FROM_KM


def drawn_in(lines: Iterable[Line], box: Box) -> bool:
    """Whether a part of any of these lines lies inside a window.

    Asked of the segments and not of the points: a straight road crosses a
    small window with no point of its own in it.
    """
    x0, y0, x1, y1 = box
    for line in lines:
        if not _touches(line.box, box):
            continue
        a, b = line.points[:-1], line.points[1:]
        low, high = np.minimum(a, b), np.maximum(a, b)
        near = (low[:, 0] < x1) & (high[:, 0] > x0) & (low[:, 1] < y1) & (high[:, 1] > y0)
        if not near.any():
            continue
        a, step = a[near], (b - a)[near]
        # it crosses the window when the corners are not all on one side of it
        sides = [step[:, 0] * (y - a[:, 1]) - step[:, 1] * (x - a[:, 0])
                 for x in (x0, x1) for y in (y0, y1)]
        if ((np.min(sides, axis=0) < 0) & (np.max(sides, axis=0) > 0)).any():
            return True
    return False


def roads_shown(box: Box) -> bool:
    """Whether a map of this ground has a road on it at its scale."""
    mid = math.radians((box[1] + box[3]) / 2.0)
    drawn = detail_for((box[2] - box[0]) * KM_PER_DEGREE * math.cos(mid))["roads"]
    return any(wide and drawn_in(load_basemap().roads[kind], box) for kind, wide in drawn.items())


def _rivers_shown(detail: dict) -> Iterator[River]:
    """The rivers a map of this detail draws: those long enough for it, and
    the ones without a name only on a map close in."""
    for river in load_basemap().rivers:
        if river.length_km >= detail["shortest_river_km"] and (river.name or detail["unnamed_rivers"]):
            yield river


def _is_wide(water: Line, detail: dict) -> bool:
    """Whether a map of this detail draws this river or lake as wide as it is."""
    west, south, east, north = water.box
    return max(east - west, north - south) >= detail["smallest_water_km"] / KM_PER_DEGREE


def _wide_water(detail: dict) -> list[Line]:
    """The rivers and lakes a map of this detail draws as wide as they are."""
    return [w for w in load_basemap().water if _is_wide(w, detail)]


def _shore(detail: dict) -> list[Line]:
    """The shore a map of this detail draws: the outlines of the land, open at
    the mouth of each river it draws as wide as it is. A line from one bank to
    the other was a dam across the estuary."""
    base = load_basemap()
    shore = []
    for place, line in enumerate(base.land):
        at = 0
        for outline, first, last, river in base.mouths:
            if outline == place and _is_wide(base.water[river], detail):
                shore += [Line.of(line.points[at:first + 1])] if first > at else []
                at = last
        shore += [Line.of(line.points[at:])] if at < len(line.points) - 1 else []
    return shore


def _filled(lines: Iterable[Line], lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Which of these positions the outlines hold, clear of the holes in them."""
    on = np.zeros(lon.size, dtype=bool)
    for line in lines:
        west, south, east, north = line.box
        near = (lon >= west) & (lon <= east) & (lat >= south) & (lat <= north)
        if near.any():
            on[near] ^= points_in_ring(lon[near], lat[near], line.points)
    return on


def _area_in(lines: Sequence[Line], box: Box, *, outside: bool = False) -> bool:
    """Whether a window has any of the ground these outlines hold, or with
    ``outside`` any that they do not. It has both where an outline crosses it."""
    lon, lat = np.array([(box[0] + box[2]) / 2.0]), np.array([(box[1] + box[3]) / 2.0])
    return drawn_in(lines, box) or bool(_filled(lines, lon, lat)[0]) != outside


def _river_line_shown(detail: dict, box: Box) -> bool:
    """Whether a part of a river is on a map of this detail as a line.

    The lines are drawn under the sea and the wide water, so where the map has
    a wide river from one side to the other it shows the water and no line.
    Asked every hundredth of the window along each line.
    """
    x0, y0, x1, y1 = box
    land = [line for line in load_basemap().land if _touches(line.box, box)]
    water = [line for line in _wide_water(detail) if _touches(line.box, box)]
    step = max(x1 - x0, y1 - y0) / 100.0
    for river in _rivers_shown(detail):
        for line in river.lines:
            if not _touches(line.box, box):
                continue
            a, b = line.points[:-1], line.points[1:]
            low, high = np.minimum(a, b), np.maximum(a, b)
            near = (low[:, 0] < x1) & (high[:, 0] > x0) & (low[:, 1] < y1) & (high[:, 1] > y0)
            a, run = a[near], (b - a)[near]
            pieces = np.maximum(np.ceil(np.abs(run).max(axis=1) / step), 1).astype(int)
            of = np.repeat(np.arange(len(a)), pieces)
            nth = np.arange(len(of)) - np.repeat(np.cumsum(pieces) - pieces, pieces)
            at = a[of] + run[of] * ((nth + 0.5) / pieces[of])[:, None]
            at = at[(at[:, 0] > x0) & (at[:, 0] < x1) & (at[:, 1] > y0) & (at[:, 1] < y1)]
            at = at[~_filled(water, at[:, 0], at[:, 1])]
            if _filled(land, at[:, 0], at[:, 1]).any():
                return True
    return False


def dry_ground(lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
    """Which cells of a grid lie on land, clear of the sea and the wide water.

    ``lons`` and ``lats`` are the cells' centres, evenly spaced and rising;
    the answer has a row for each latitude. An elevation model gives the sea
    and an estuary heights too, of a metre or two either way.
    """
    from PIL import Image, ImageDraw

    west, south = float(lons[0]), float(lats[0])
    dx = (float(lons[-1]) - west) / max(len(lons) - 1, 1)
    dy = (float(lats[-1]) - south) / max(len(lats) - 1, 1)
    window = (west - dx, south - dy, float(lons[-1]) + dx, float(lats[-1]) + dy)
    picture = Image.new("L", (len(lons), len(lats)), 0)
    pen = ImageDraw.Draw(picture)
    base = load_basemap()
    for lines, inside in ((base.land, 1), (base.water, 0)):
        shown = [line.points for line in lines if len(line.points) > 2 and _touches(line.box, window)]
        # the widest first: an island is painted over the water it stands in
        for ring in sorted(shown, key=_ground, reverse=True):
            cells = np.column_stack([(ring[:, 0] - west) / dx, (ring[:, 1] - south) / dy])
            # outlines run anticlockwise, and the holes in them clockwise
            pen.polygon([tuple(c) for c in cells.tolist()], fill=inside if _signed_ground(ring) > 0 else 1 - inside)
    return np.asarray(picture, dtype=bool)


def marker_style(kind: str) -> tuple[str, str, float]:
    """The shape, colour and size a point of this kind has on every map."""
    known = style_table()["markers"]
    shape, colour, size = known.get(kind) or known["other"]
    return shape, colour, float(size)


# The ground bundled for the two neighbours is one outline, which does not say
# whose it is. Their border lies between Foya in Liberia, 8.36 north, and
# Nongoa in Guinea, 8.51 north, and falls away to the south east of there:
# neither name is written near it.

def _guinea(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Ground abroad that is Guinea's beyond doubt."""
    return lat > 8.6


def _liberia(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """Ground abroad that is Liberia's beyond doubt."""
    return lat < np.where(lon < -10.0, 8.3, 8.0)


def _touches(a: Box, b: Box) -> bool:
    return a[0] <= b[2] and a[2] >= b[0] and a[1] <= b[3] and a[3] >= b[1]


def _plate_at(name: str, wide: float, high: float) -> tuple[float, float]:
    """The lower left of a box this size in a corner of the map, or in the
    middle of its lower or upper edge, in fractions."""
    x = 0.0 if "left" in name else 1.0 - wide if "right" in name else (1.0 - wide) / 2
    return x, 0.0 if "lower" in name else 1.0 - high


def detail_for(width_km: float) -> dict:
    """What a map this many kilometres across shows."""
    levels = style_table()["detail"]
    return next((level for level in levels if width_km >= level["from_km"]), levels[-1])


# ---------------------------------------------------------------------------
# Names
# ---------------------------------------------------------------------------

@functools.lru_cache(maxsize=4096)
def _text_width(text: str, size: float, weight: str, slant: Slant) -> float:
    """How wide a line of type is on the page, in points."""
    if not text.strip():
        return 0.0
    font = FontProperties(family="DejaVu Sans", weight=weight, style=slant)
    return float(TextPath((0, 0), text, size=size, prop=font).get_extents().width)


#: The most rows a name or a title is broken into. An ellipsis says that the
#: rest of a longer one is left out.
_MOST_ROWS = 5


def _words_of(text: str, size: float, weight: str, widest: float) -> list[str]:
    """The words of a line of type, one wider than ``widest`` cut in pieces,
    and no more of them than the most rows can hold."""
    words: list[str] = []
    length = 0.0
    for word in text.split():
        across = _text_width(word, size, weight, "normal")
        step = math.ceil(len(word) / max(1, math.ceil(across / widest)))
        words += [word[i:i + step] for i in range(0, len(word), step)]
        length += across
        if length > _MOST_ROWS * widest:
            break
    return words


def _rows_of(words: Sequence[str], size: float, weight: str, room: float) -> list[str]:
    """Words set in rows no wider than ``room``, as many to a row as it holds."""
    rows: list[str] = []
    for word in words:
        longer = f"{rows[-1]} {word}" if rows else word
        if rows and _text_width(longer, size, weight, "normal") <= room:
            rows[-1] = longer
        else:
            rows.append(word)
    return rows


def _even_rows(words: Sequence[str], size: float, weight: str, room: float) -> list[str]:
    """The fewest rows no wider than ``room``, none much shorter than another."""
    rows = _rows_of(words, size, weight, room)
    while len(rows) > 1 and room > 12.0:
        room -= 4.0
        closer = _rows_of(words, size, weight, room)
        if len(closer) > len(rows):
            break
        rows = closer
    if len(rows) > _MOST_ROWS:
        rows = [*rows[:_MOST_ROWS - 1], rows[_MOST_ROWS - 1] + "\u2026"]
    return rows


def name_rows(text: str, size: float, weight: str, wide: float) -> list[str]:
    """A marker's name on one row, or on the fewest that suit a map this wide.

    A name written right across a map hides what the map is of. One wider than
    two fifths of the frame is broken over two rows or three, and over more
    only where three would still be wider than the frame.
    """
    widest = wide - 12.0
    words = _words_of(text, size, weight, widest)
    room = min(max(0.4 * wide, 90.0), widest)
    while len(_rows_of(words, size, weight, room)) > 3 and room < widest:
        room = min(room + 4.0, widest)
    return _even_rows(words, size, weight, room)


#: A map's title, in points, and the smallest it is set before it is wrapped.
_TITLE_SIZE = 11.5
_TITLE_LEAST = 9.0


def title_rows(title: str, room: float) -> tuple[list[str], float]:
    """A title and its size: on one line while it can be read there, then over
    as many as it needs, as large as those lines let it be."""
    across = _text_width(title, _TITLE_SIZE, "bold", "normal")
    if across * _TITLE_LEAST / _TITLE_SIZE <= room:
        return [title], min(_TITLE_SIZE, _TITLE_SIZE * room / across if across else _TITLE_SIZE)
    words = _words_of(title, _TITLE_LEAST, "bold", room)
    lines, size = len(_rows_of(words, _TITLE_LEAST, "bold", room)), _TITLE_SIZE
    while size > _TITLE_LEAST and (
            len(_rows_of(words, size, "bold", room)) > lines
            or max(_text_width(word, size, "bold", "normal") for word in words) > room):
        size -= 0.5
    return _even_rows(words, size, "bold", room), size


#: A plate this near the middle of a marker, in points, covers part of it.
_MARKER_REACH = 7.0

#: A town's dot by its rank, in points across.
_TOWN_DOTS = {0: 4.6, 1: 3.6, 2: 2.8, 3: 1.9}

#: A name is told to be its own marker's when it is this much nearer to it, in
#: points, than to any other.
_TOLD_APART = 1.0
#: How far an area's name keeps from the markers, in points, where it can.
_AREA_OFF = 20.0
#: A leader is drawn to a marker only where no other lies this near its middle:
#: of two markers nearly on one spot nobody can say which the line ends at.
_LEADER_TELLS = 5.0
#: How far off its marker a name with a leader is tried, in points from the
#: marker's edge, and in which directions.
_LEADER_REACHES = (10.0, 17.0, 26.0, 38.0, 52.0, 70.0)
_LEADER_TURNS = (30, -30, 150, -150, 0, 180, 60, -60, 120, -120, 90, -90)

Leader = tuple[float, float, float, float]


class NameBoard:
    """Where names go on one map, so that no two of them share the ground and
    each is read as its own marker's.

    Works in points from the lower left of the frame. ``taken`` holds what a
    name may not touch: other names, their leaders, the inset, the scale bar.
    ``marks`` holds the ground under each marker, which it may not touch
    either, and may not stand nearer to than to its own. ``crossed`` holds the
    lines it should avoid but may break.
    """

    def __init__(self, to_points, width: float, height: float):
        self.to_points = to_points
        self.width, self.height = width, height
        self.taken: list[Box] = []
        self.marks: list[Box] = []
        #: the names with no leader, and how far each is from its own marker
        self.beside_own: list[tuple[Box, float]] = []
        self.crossed = np.empty((0, 2))

    def take(self, x0: float, y0: float, x1: float, y1: float) -> None:
        self.taken.append((min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)))

    def mark(self, x: float, y: float, radius: float) -> None:
        """A marker, and the ground under it."""
        self.marks.append((x - radius, y - radius, x + radius, y + radius))

    def avoid(self, points: np.ndarray, spacing: float = 3.0) -> None:
        """A drawn line, as dots a few points apart."""
        xy = self.to_points(points)
        step = np.hypot(*np.diff(xy, axis=0).T)
        count = np.maximum(np.ceil(step / spacing).astype(int), 1)
        near = ((xy[:-1, 0] > -60) & (xy[:-1, 0] < self.width + 60)
                & (xy[:-1, 1] > -60) & (xy[:-1, 1] < self.height + 60))
        start, run, count = xy[:-1][near], np.diff(xy, axis=0)[near], count[near]
        nth = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
        dots = (np.repeat(start, count, axis=0)
                + np.repeat(run, count, axis=0) * (nth * np.repeat(1.0 / count, count))[:, None])
        self.crossed = np.concatenate([self.crossed, dots])

    def fits(self, box: Box, margin: float = 1.0, among: Sequence[Box] | None = None) -> bool:
        x0, y0, x1, y1 = box
        if x0 < 3 or y0 < 3 or x1 > self.width - 3 or y1 > self.height - 3:
            return False
        return not any(x0 - margin < b[2] and x1 + margin > b[0]
                       and y0 - margin < b[3] and y1 + margin > b[1]
                       for b in ([*self.taken, *self.marks] if among is None else among))

    def dot_fits(self, x: float, y: float, radius: float, beside: float = 1.0) -> bool:
        """Whether a town's dot has room here: on no name and no plate, off
        the other markers by ``beside`` of their size, and not where it would
        take another's name."""
        return (self.fits((x - radius, y - radius, x + radius, y + radius), 0.0, self.taken)
                and all(math.hypot(mx - x, my - y) >= other * beside + radius
                        for mx, my, other in map(_round_mark, self.marks))
                and all(_off_box(box, x, y) >= own + _TOLD_APART for box, own in self.beside_own))

    def _others(self, x: float, y: float) -> tuple[list[Box], list[tuple[float, float]]]:
        """All the ground that is taken but that of the marker here, and the
        middles of the other markers."""
        ground = [b for b in (*self.taken, *self.marks)
                  if abs(b[0] + b[2] - 2 * x) + abs(b[1] + b[3] - 2 * y) > 0.01]
        middles = [(mx, my) for mx, my, _ in map(_round_mark, self.marks)
                   if abs(mx - x) + abs(my - y) > 0.005]
        return ground, middles

    def crossings(self, box: Box) -> int:
        x0, y0, x1, y1 = box
        x, y = self.crossed[:, 0], self.crossed[:, 1]
        return int(np.count_nonzero((x > x0) & (x < x1) & (y > y0) & (y < y1)))

    def beside(self, x: float, y: float, w: float, h: float,
               gap: float) -> tuple[float, float] | None:
        """The lower left of a name beside a marker, or None for no room.

        The marker's own ground does not keep its own name away. A place that
        is as near to another marker is no room: the name would be read as
        that one's.
        """
        ground, middles = self._others(x, y)
        best, best_cost = None, math.inf
        for order, (px, py) in enumerate(_places_beside(x, y, w, h, gap)):
            box = (px, py, px + w, py + h)
            if not self.fits(box, 1.0, ground) or _astray(box, x, y, middles):
                continue
            cost = order * 0.8 + self.crossings(box) * 1.5
            if cost < best_cost:
                best, best_cost = (px, py), cost
        if best is not None:
            box = (best[0], best[1], best[0] + w, best[1] + h)
            self.taken.append(box)
            self.beside_own.append((box, _off_box(box, x, y)))
        return best

    def _places_off(self, x: float, y: float, w: float, h: float,
                    radius: float) -> list[list[tuple[float, float]]]:
        """The lower left of a name a little way off a marker, ring by ring.

        On a phone's map the rings are closer in: a leader a third of the map
        long leads nowhere.
        """
        rings = []
        for off in _LEADER_REACHES:
            reach = radius + max(off * min(1.0, self.width / 400.0), 8.0)
            ends = [(reach * math.cos(math.radians(turn)), reach * math.sin(math.radians(turn)))
                    for turn in _LEADER_TURNS]
            # the leader meets the name at its nearest corner, or at the middle
            # of its nearest side
            rings.append([(x + dx - w * (0.0 if dx > 1 else 1.0 if dx < -1 else 0.5),
                           y + dy - h * (0.0 if dy > 1 else 1.0 if dy < -1 else 0.5))
                          for dx, dy in ends])
        return rings

    def with_leader(self, x: float, y: float, w: float, h: float,
                    radius: float) -> tuple[tuple[float, float], Leader] | None:
        """A name a little way off its marker and the leader that ties the two:
        the name's lower left and the line's ends, or None for no room.

        The leader runs over no name, no plate and no other marker.
        """
        ground, middles = self._others(x, y)
        if any(math.hypot(mx - x, my - y) < _LEADER_TELLS for mx, my in middles):
            return None
        for ring in self._places_off(x, y, w, h, radius):
            best, best_cost = None, math.inf
            for order, (px, py) in enumerate(ring):
                box = (px, py, px + w, py + h)
                if not self.fits(box):
                    continue
                leader = _leader_to(box, x, y, radius)
                cost = (order * 0.8 + self.crossings(box) * 1.5
                        + (4.0 if _astray(box, x, y, middles) else 0.0))
                if cost < best_cost and not lines_meet(leader, ground).any():
                    best, best_cost = ((px, py), leader), cost
            if best is not None:
                self.take_with_leader((best[0][0], best[0][1], best[0][0] + w, best[0][1] + h), best[1])
                return best
        return None

    def least_covering(self, x: float, y: float, w: float, h: float, gap: float,
                       radius: float) -> tuple[tuple[float, float], Leader | None] | None:
        """Where a name that has to be written covers least, on a map with no
        room for it: inside the frame and off its own marker, with a leader
        where it is not beside it or another marker is as near."""
        ground, middles = self._others(x, y)
        own = (x - radius, y - radius, x + radius, y + radius)
        beside = _places_beside(x, y, w, h, gap)
        best, best_cost = None, math.inf
        for order, (px, py) in enumerate([*beside, *(at for ring in self._places_off(x, y, w, h, radius)
                                                     for at in ring)]):
            px = min(max(px, 3.0), max(self.width - 3.0 - w, 3.0))
            py = min(max(py, 3.0), max(self.height - 3.0 - h, 3.0))
            box = (px, py, px + w, py + h)
            if _shared(box, own) > 0:
                continue
            leader = None
            cost = sum(_shared(box, b) for b in ground) * 4.0 + order * 0.01
            if order >= len(beside) or _astray(box, x, y, middles):
                leader = _leader_to(box, x, y, radius)
                cost += (math.hypot(leader[2] - leader[0], leader[3] - leader[1]) * 0.2
                         + lines_meet(leader, ground).sum() * 3.0
                         # one too short to see says nothing
                         + (40.0 if order < len(beside) else 0.0))
            if cost < best_cost:
                best, best_cost = ((px, py), leader), cost
        if best is None:
            return None
        (px, py), leader = best
        box = (px, py, px + w, py + h)
        if leader is not None:
            self.take_with_leader(box, leader)
        else:
            self.taken.append(box)
            self.beside_own.append((box, _off_box(box, x, y)))
        return best

    def take_with_leader(self, box: Box, leader: Leader) -> None:
        """The ground of a name and of its leader."""
        self.taken += [box, *boxes_along(leader)]

    def inside(self, rings: Sequence[np.ndarray], w: float, h: float,
               need: float = 0.6) -> tuple[float, float] | None:
        """The middle of a name on an area: well inside it, clear of its edge.

        The middle itself is on the area. A name with most of its letters
        there and its middle over the border was read as the neighbour's. It
        stands beside a marker only where the area has no other room for it:
        the name of the district beside a site's star was read as the site's.
        """
        parts = [self.to_points(ring) for ring in rings]
        xy = np.concatenate(parts)
        x0, x1 = max(xy[:, 0].min(), w / 2 + 3), min(xy[:, 0].max(), self.width - w / 2 - 3)
        y0, y1 = max(xy[:, 1].min(), h / 2 + 3), min(xy[:, 1].max(), self.height - h / 2 - 3)
        if x1 < x0 or y1 < y0:
            return None
        gx, gy = np.meshgrid(np.linspace(x0, x1, 17), np.linspace(y0, y1, 17))
        cx, cy = gx.ravel(), gy.ravel()
        # how much of the name's own box lies on the area
        def on(x: np.ndarray, y: np.ndarray) -> np.ndarray:
            return np.logical_or.reduce([points_in_ring(x, y, part) for part in parts])

        held = np.mean([on(cx + fx * w, cy + fy * h)
                        for fx in (-0.48, -0.24, 0.0, 0.24, 0.48) for fy in (-0.4, 0.4)], axis=0)
        held = np.where(on(cx, cy), held, 0.0)
        # and how far its middle is from the edge
        every = xy[:: max(1, len(xy) // 400)]
        edge = np.sqrt(((cx[:, None] - every[None, :, 0]) ** 2
                        + (cy[:, None] - every[None, :, 1]) ** 2).min(axis=1))
        score = held * 60.0 + np.minimum(edge, 60.0) * 0.55
        spots = [(float(cx[i]), float(cy[i])) for i in np.argsort(-score, kind="stable") if held[i] >= need]
        for off in (_AREA_OFF, 1.0):
            for x, y in spots:
                box = (x - w / 2, y - h / 2, x + w / 2, y + h / 2)
                if self.fits(box) and self.fits(box, off, self.marks):
                    self.take(*box)
                    return x, y
        return None

    def along(self, points: np.ndarray, w: float, h: float,
              gap: float = 1.6) -> tuple[float, float, float] | None:
        """The middle and angle of a name that follows a line, or None.

        A stretch of the line as long as the name, straight enough to be
        read along, is found, and the name set just above it.
        """
        # the course of the line, its meanders smoothed out: a name follows
        # the river, not each of its bends
        drawn = self.to_points(points)
        far = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(drawn, axis=0).T))])
        if far[-1] < w:
            return None
        at = np.arange(0.0, far[-1], 2.0)
        course = np.column_stack([np.interp(at, far, drawn[:, k]) for k in (0, 1)])
        reach = max(1, min(len(course) // 6, int(h * 1.6)))
        run = np.cumsum(np.vstack([np.zeros((1, 2)), course]), axis=0)
        low = np.maximum(np.arange(len(course)) - reach, 0)
        high = np.minimum(np.arange(len(course)) + reach + 1, len(course))
        xy = (run[high] - run[low]) / (high - low)[:, None]
        far = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(xy, axis=0).T))])
        if far[-1] < w * 1.1:
            return None
        best, best_cost = None, math.inf
        for start in np.arange(0.0, far[-1] - w, max(w * 0.35, 6.0)):
            at = np.linspace(start, start + w, 9)
            x = np.interp(at, far, xy[:, 0])
            y = np.interp(at, far, xy[:, 1])
            if x.min() < 4 or x.max() > self.width - 4 or y.min() < 4 or y.max() > self.height - 4:
                continue
            chord = math.hypot(x[-1] - x[0], y[-1] - y[0])
            if chord < 0.86 * w:
                continue
            angle = math.atan2(y[-1] - y[0], x[-1] - x[0])
            if angle > math.pi / 2:
                angle -= math.pi
            elif angle < -math.pi / 2:
                angle += math.pi
            # above the highest the line itself rises off the chord
            nx, ny = -math.sin(angle), math.cos(angle)
            tx, ty = drawn[:, 0] - x.mean(), drawn[:, 1] - y.mean()
            under = np.abs(tx * math.cos(angle) + ty * math.sin(angle)) < w / 2
            off = tx[under] * nx + ty[under] * ny
            off = off[np.abs(off) < h * 2.5]
            rise = max(0.0, float(off.max())) if off.size else 0.0
            mx, my = x.mean() + nx * (rise + gap + h / 2), y.mean() + ny * (rise + gap + h / 2)
            dots = [(mx + math.cos(angle) * d, my + math.sin(angle) * d)
                    for d in np.linspace(-w / 2, w / 2, max(3, int(w / h) + 1))]
            boxes = [(a - h * 0.55, b - h * 0.55, a + h * 0.55, b + h * 0.55) for a, b in dots]
            if not all(self.fits(box, 0.5) for box in boxes):
                continue
            cost = ((1 - chord / w) * 60 + abs(angle) * 4 + rise
                    + sum(self.crossings(box) for box in boxes) * 0.6)
            if cost < best_cost:
                best, best_cost = (mx, my, angle, boxes), cost
        if best is None:
            return None
        for box in best[3]:
            self.take(*box)
        return best[0], best[1], math.degrees(best[2])


def _places_beside(x: float, y: float, w: float, h: float, gap: float) -> tuple[tuple[float, float], ...]:
    """The lower left of a name on each side of its marker, the best first."""
    d = gap * 0.72
    return (
        (x + gap, y - h * 0.42), (x + d, y + d * 0.7), (x + d, y - h - d * 0.5),
        (x - gap - w, y - h * 0.42), (x - w - d, y + d * 0.7), (x - w - d, y - h - d * 0.5),
        (x - w / 2, y + gap), (x - w / 2, y - h - gap),
    )


def _round_mark(box: Box) -> tuple[float, float, float]:
    """The middle and the radius of a marker's ground."""
    return (box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0, (box[2] - box[0]) / 2.0


def _off_box(box: Box, x: float, y: float) -> float:
    """How far a spot lies from the nearest side of a box."""
    return math.hypot(max(box[0] - x, 0.0, x - box[2]), max(box[1] - y, 0.0, y - box[3]))


def _astray(box: Box, x: float, y: float, middles: Sequence[tuple[float, float]]) -> bool:
    """Whether a name in this box is as near to another marker as to its own."""
    own = _off_box(box, x, y) + _TOLD_APART
    return any(_off_box(box, mx, my) < own for mx, my in middles)


def _shared(a: Box, b: Box) -> float:
    """The ground two boxes share."""
    w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    return w * h if w > 0 and h > 0 else 0.0


def _leader_to(box: Box, x: float, y: float, radius: float) -> Leader:
    """The shortest line from a marker's edge to a name's box."""
    ex, ey = min(max(x, box[0]), box[2]), min(max(y, box[1]), box[3])
    far = math.hypot(ex - x, ey - y)
    start = min(1.0, (radius + 0.5) / far) if far > 0 else 1.0
    return x + (ex - x) * start, y + (ey - y) * start, ex, ey


def lines_meet(lines, boxes) -> np.ndarray:
    """Which of the lines, a row each as ``(x0, y0, x1, y1)``, run through
    which of the boxes, a column each as ``(x0, y0, x1, y1)``."""
    a = np.asarray(lines, dtype=float).reshape(-1, 1, 4)
    b = np.asarray(boxes, dtype=float).reshape(1, -1, 4)
    run = a[..., 2:] - a[..., :2]
    run = np.where(run == 0, 1e-12, run)
    one, two = (b[..., :2] - a[..., :2]) / run, (b[..., 2:] - a[..., :2]) / run
    enters = np.minimum(one, two).max(axis=2, initial=0.0)
    leaves = np.maximum(one, two).min(axis=2, initial=1.0)
    return enters <= leaves


def boxes_along(line: Leader, half: float = 1.0) -> list[Box]:
    """The ground a thin line covers, as small boxes end to end."""
    x0, y0, x1, y1 = line
    steps = max(2, math.ceil(math.hypot(x1 - x0, y1 - y0) / (2.0 * half)))
    return [(x - half, y - half, x + half, y + half)
            for x, y in zip(np.linspace(x0, x1, steps).tolist(), np.linspace(y0, y1, steps).tolist(),
                            strict=True)]


# ---------------------------------------------------------------------------
# The key
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Key:
    """One entry of the key under a map: a swatch, a line or a marker."""

    label: str
    kind: str  # "area" | "line" | "point"
    color: str
    edge: str = "#7A7A7A"
    width: float = 1.0
    dashes: tuple[float, ...] = ()
    marker: str = "o"
    size: float = 6.0

    def handle(self) -> Line2D | Rectangle:
        """An area or a line of the key as a legend of matplotlib's own draws
        it, for a figure that is laid out by one."""
        if self.kind == "area":
            return Rectangle((0, 0), 1, 1, facecolor=self.color, edgecolor=self.edge, lw=0.5, label=self.label)
        return Line2D([0], [0], color=self.color, lw=self.width, label=self.label,
                      linestyle=(0, tuple(d / self.width for d in self.dashes)) if self.dashes else "-")


#: What each area and line of the ground is called in the key.
_GROUND_NAMES = {
    "abroad": phrase("maps.key_abroad"),
    "sea": phrase("maps.key_sea"),
    "water": phrase("maps.key_water"),
    "road": phrase("maps.key_road"),
    "trunk": phrase("maps.key_trunk"),
    "primary": phrase("maps.key_primary"),
    "secondary": phrase("maps.key_secondary"),
    "tertiary": phrase("maps.key_tertiary"),
    "river": phrase("maps.key_river"),
    "border": phrase("maps.key_border"),
    "district": phrase("maps.key_district"),
    "chiefdom": phrase("maps.key_chiefdom"),
}

_KEY_SIZE = 6.8
_KEY_ROW = 0.155  # inches
_SWATCH = 17.0  # points


def key_for_ground(box: Box, borders: Sequence[str] = ("chiefdom", "district"), *, thematic: bool = False,
                   roads: bool = True, rivers: bool = True, plain: bool = False,
                   own: dict[str, tuple[Line, ...]] | None = None) -> list[Key]:
    """What a map of this window draws of the ground, for its key: the areas,
    then the lines.

    Asked with what the map gives :meth:`MapSheet.reference`, or with
    ``plain`` for :meth:`MapSheet.outline`, whose roads are all of one grey
    and which draws no water. An area or a line is keyed where a part of it
    is drawn in the window, and nowhere else. The shore is the edge of the
    sea, and the key draws it there.
    """
    table, base = style_table(), load_basemap()
    colours, lines, dashes = table["colours"], table["lines"], table["dashes"]
    mid = math.radians((box[1] + box[3]) / 2.0)
    detail = detail_for((box[2] - box[0]) * KM_PER_DEGREE * math.cos(mid))
    keys = []
    if thematic and _area_in(base.abroad, box):
        keys.append(Key(_GROUND_NAMES["abroad"], "area", carto.FOREIGN_LAND))
    if not plain and _area_in(base.land, box, outside=True):
        keys.append(Key(_GROUND_NAMES["sea"], "area", carto.SEA, edge=colours["coast"]))
    if not plain and _area_in(_wide_water(detail), box):
        keys.append(Key(_GROUND_NAMES["water"], "area", colours["water"], edge=colours["river"]))
    if plain and roads_shown(box):
        keys.append(Key(_GROUND_NAMES["road"], "line", colours["road_plain"], width=1.3))
    elif roads and not plain:
        for kind, wide in detail["roads"].items():
            if wide and drawn_in(base.roads[kind], box):
                keys.append(Key(_GROUND_NAMES[kind], "line", colours[kind], width=wide + 0.3))
    if rivers and not plain and _river_line_shown(detail, box):
        keys.append(Key(_GROUND_NAMES["river"], "line", colours["river"], width=detail["river_width"] + 0.4))
    for kind in ("border", *reversed(borders)):
        if drawn_in((own or border_lines())[kind], box):
            keys.append(Key(_GROUND_NAMES[kind], "line", colours[kind],
                            width=lines[kind] + 0.2, dashes=tuple(dashes[kind])))
    return keys


def credits_for_ground(box: Box, borders: Sequence[str] = ("chiefdom", "district"), *, named: bool = False,
                       thematic: bool = False, relief: bool = True, plain: bool = False,
                       own: dict[str, tuple[Line, ...]] | None = None) -> list[str]:
    """Whose data a map of this window shows of the ground, a line to a source.

    The boundaries where a border is drawn in the window, and on a map that
    names districts or chiefdoms or has the thumbnail of the country
    (``named``), whose sheet takes the line off again where none found room. The relief unless
    the map has none of it (``relief``): the wash of colour, or on a
    ``thematic`` map the shading alone, which a narrow map is without.
    ``plain`` is for :meth:`MapSheet.outline` with the places over it, which
    show the roads and the places and nothing else of the ground. ``own`` are
    borders of the caller's, which are not the bundled source's.
    """
    mid = math.radians((box[1] + box[3]) / 2.0)
    width_km = (box[2] - box[0]) * KM_PER_DEGREE * math.cos(mid)
    kinds = border_lines()
    bordered = own is None and any(drawn_in(kinds[kind], box) for kind in ("border", *borders))
    credits = [ADMIN_CREDIT] if named or bordered else []
    if not plain:
        credits.append(BASEMAP_CREDIT)
    elif roads_shown(box) or _places_in(box):
        credits.append(ROADS_CREDIT)
    if relief and not plain and (not thematic or MapSheet.relief_fades(width_km)):
        credits.append(RELIEF_CREDIT)
    return credits


def _places_in(box: Box) -> bool:
    """Whether a map of this ground has a town or a village on it to name."""
    mid = math.radians((box[1] + box[3]) / 2.0)
    rank = detail_for((box[2] - box[0]) * KM_PER_DEGREE * math.cos(mid))["place_rank"]
    return any(place.rank <= rank and (place.home or place.rank <= 1)
               and box[0] < place.lon < box[2] and box[1] < place.lat < box[3]
               for place in load_basemap().places)


def _key_rows(entries: Sequence[Key], room: float) -> tuple[list[list[tuple[Key, str]]], float]:
    """The entries in columns of one width, as many as the page holds.

    Returned row by row with each label wrapped to its column, and the
    height they need in inches.
    """
    if not entries:
        return [], 0.0
    widest = max(_text_width(e.label, _KEY_SIZE, "normal", "normal") for e in entries)
    columns = max(1, min(4, len(entries), int(room // (widest + _SWATCH + 14.0))))
    if columns == 1 and len(entries) > 2:
        columns = 2  # long names wrap rather than run down the page
    letters = max(12, int((room / columns - _SWATCH - 14.0) / (_KEY_SIZE * 0.54)))
    cells = [(e, textwrap.fill(e.label, letters)) for e in entries]
    deep = math.ceil(len(cells) / columns)
    rows = [cells[i::deep] for i in range(deep)]
    high = sum(max(text.count("\n") for _, text in row) * 0.105 + _KEY_ROW for row in rows)
    return rows, high + 0.05


# ---------------------------------------------------------------------------
# The sheet
# ---------------------------------------------------------------------------

#: The page around the frame, in inches: the latitudes, a hair of margin, the
#: title, the longitudes.
_LEFT, _RIGHT, _TOP, _BOTTOM = 0.32, 0.08, 0.34, 0.24
_CREDIT_SIZE = 5.8
_CREDIT_LINE = 0.112
_NOTE_SIZE = 6.4
_NOTE_LINE = 0.122


class MapSheet:
    """One map on a page, drawn over the bundled ground.

    ``box`` is the ground it covers, in degrees. With ``zone`` the map is
    drawn in that UTM zone's metres, for the survey maps. ``key`` is set in
    columns under the frame, where it covers none of the map, and the credits
    and notes under that.
    """

    def __init__(self, box: Box, style: HouseStyle, *, title: str = "",
                 credits: Sequence[str] = (), notes: Sequence[str] = (),
                 key: Sequence[Key] = (), key_title: str = "", tallest: float = 6.4,
                 zone: int | None = None):
        self._ground(box, style, zone)
        x0, y0, x1, y1 = self._extent()
        mid = (box[1] + box[3]) / 2.0
        # a frame as wide as the page allows, shaped like the ground it shows
        shape = (y1 - y0) / ((x1 - x0) * (1.0 if zone else math.cos(math.radians(mid))))
        page = style.figure_width_in
        wide = page - _LEFT - _RIGHT
        if wide * shape > tallest:
            wide = tallest / shape
        high = wide * shape
        columns = int((page - 0.3) * 72 / (_CREDIT_SIZE * 0.52))
        self._credits, self._credit_columns = [c for c in credits if c], columns
        credit = self._credit_text(self._credits)
        self._notes = textwrap.fill("  ".join(n for n in notes if n),
                                    int((page - 0.2) * 72 / (_NOTE_SIZE * 0.50)))
        self._key, key_in = _key_rows(key, (page - 0.2) * 72)
        self._key_title = key_title if key else ""
        if self._key_title:
            key_in += 0.16
        credit_in = (credit.count("\n") + 1) * _CREDIT_LINE + 0.05 if credit else 0.0
        note_in = (self._notes.count("\n") + 1) * _NOTE_LINE + 0.05 if self._notes else 0.0
        foot = _BOTTOM + key_in + credit_in + note_in
        rows, size = title_rows(title, (page - 0.2) * 72) if title else ([], _TITLE_SIZE)
        total = _TOP + max(len(rows) - 1, 0) * size * 1.2 / 72 + high + foot
        self.fig = plt.figure(figsize=(page, total))
        left = _LEFT + max(0.0, (page - _LEFT - _RIGHT - wide) / 2)
        self.ax = self.fig.add_axes((left / page, foot / total, wide / page, high / total))
        self._key_top = foot - _BOTTOM
        self._note_top = self._key_top - key_in
        self._credit_top = self._note_top - note_in
        self._page = (page, total)
        self._begin(wide * 72, high * 72)
        if rows:
            self.fig.text(0.5, 1 - 0.09 / total, "\n".join(rows), ha="center", va="top",
                          fontsize=size, fontweight="bold", color=carto.INK)

    def _credit_text(self, credits: Sequence[str]) -> str:
        return textwrap.fill(". ".join(c.rstrip(". ") for c in credits), self._credit_columns)

    @classmethod
    def over(cls, ax, box: Box, style: HouseStyle, zone: int | None = None) -> MapSheet:
        """The same drawing on axes a figure already has.

        The limits are the axes' own, and must already be the ones the map
        ends with: names are placed for the frame as it is now.
        """
        sheet = cls.__new__(cls)
        sheet._ground(box, style, zone)
        sheet.fig, sheet.ax = ax.figure, ax
        # where the frame really ends up: the equal aspect, and the room a
        # colour bar takes, are settled only when a figure is laid out
        ax.figure.draw_without_rendering()
        frame, scale = ax.get_window_extent(), ax.figure.dpi / 72.0
        sheet._limits = (*ax.get_xlim(), *ax.get_ylim())
        sheet._begin(frame.width / scale, frame.height / scale)
        return sheet

    def _ground(self, box: Box, style: HouseStyle, zone: int | None) -> None:
        self.box, self.style, self.zone = box, style, zone
        self._limits: tuple[float, float, float, float] | None = None
        self.table = style_table()
        self.colours = self.table["colours"]
        mid = (box[1] + box[3]) / 2.0
        self.width_km = (box[2] - box[0]) * KM_PER_DEGREE * math.cos(math.radians(mid))
        self.detail = detail_for(self.width_km)
        self._corner_taken: set[str] = set()
        #: the towns whose dot has its ground already, and those with a name
        self._towns_kept: set[Place] = set()
        self._towns_named: set[Place] = set()
        #: whether names are only being tried on the board: see _on_trial
        self._trying = False
        #: whether anything on the map is the boundaries': a border, the name
        #: of a district or a chiefdom, or the thumbnail of the country
        self.bounded = False
        self._exact: dict[str, None] = dict.fromkeys(
            [*self.colours.values(), carto.SEA, carto.LAND, carto.FOREIGN_LAND, carto.INK,
             carto.INK_MUTED, carto.SITE, "#FFFFFF"])

    def keep(self, *colours: str) -> None:
        """Colours the saved picture must hold exactly: see :func:`save_map`."""
        self._exact.update(dict.fromkeys(colours))

    def _begin(self, wide: float, high: float) -> None:
        self.frame_points = (wide, high)
        x0, y0, x1, y1 = self._extent()
        if self.zone:
            # the box in degrees is wider than a frame drawn in the zone's
            # metres, which is turned from north by the grid's convergence
            self.width_km = (x1 - x0) / 1000.0
            self.detail = detail_for(self.width_km)
        self.ax.set_xlim(x0, x1)
        self.ax.set_ylim(y0, y1)
        self.ax.set_autoscale_on(False)
        self.names_board = NameBoard(self.to_points, wide, high)

    # --- where things are ------------------------------------------------

    def _extent(self) -> Box:
        if self._limits is not None:
            x0, x1, y0, y1 = self._limits
            return x0, y0, x1, y1
        if self.zone is None:
            return self.box
        lon0, lat0, lon1, lat1 = self.box
        corners = self.project(np.array([[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1]]))
        return _bounds(corners)

    def project(self, lonlat: np.ndarray) -> np.ndarray:
        """Longitude and latitude to the sheet's own coordinates."""
        if self.zone is None:
            return np.asarray(lonlat, dtype=float)
        return utm_points(np.asarray(lonlat, dtype=float), self.zone)

    def to_points(self, lonlat: np.ndarray) -> np.ndarray:
        """Longitude and latitude to points from the frame's lower left."""
        x0, y0, x1, y1 = self._extent()
        wide, high = self.frame_points
        xy = self.project(np.atleast_2d(lonlat))
        return np.column_stack([(xy[:, 0] - x0) / (x1 - x0) * wide,
                                (xy[:, 1] - y0) / (y1 - y0) * high])

    # --- the ground ------------------------------------------------------

    def _area(self, lines: Iterable[Line], *, framed: bool = False):
        """Rings as one compound path; ``framed`` fills what is outside them."""
        vertices, codes = [], []
        if framed:
            x0, y0, x1, y1 = self._extent()
            px, py = (x1 - x0) * 0.02, (y1 - y0) * 0.02
            # clockwise, against the anticlockwise outlines it is cut by
            vertices.append(np.array([[x0 - px, y0 - py], [x0 - px, y1 + py], [x1 + px, y1 + py],
                                      [x1 + px, y0 - py], [x0 - px, y0 - py]]))
            codes.append([MplPath.MOVETO, *[MplPath.LINETO] * 3, MplPath.CLOSEPOLY])
        for line in lines:
            if framed or _touches(line.box, self.box):
                vertices.append(self.project(line.points))
                codes.append([MplPath.MOVETO, *[MplPath.LINETO] * (len(line.points) - 2),
                              MplPath.CLOSEPOLY])
        if not vertices:
            return None
        return MplPath(np.concatenate(vertices), np.concatenate(codes).tolist())

    def fill(self, lines: Iterable[Line], zorder: float, *, framed: bool = False, **paint) -> None:
        path = self._area(lines, framed=framed)
        if path is not None:
            self.lay(PathPatch(path, zorder=zorder, **paint))

    def lay(self, patch) -> None:
        """A patch on the map. The limits are set, so nothing is measured."""
        self.ax.add_artist(patch)

    def polygon(self, rings: Sequence[np.ndarray], zorder: float,
                holes: Sequence[Sequence[np.ndarray]] = (), **paint) -> None:
        """Outlines given in degrees, each filled on its own.

        ``holes`` has the holes of each outline in turn, which stay open:
        Nongowa surrounds Kenema City, and filled whole it hid the city.
        """
        for i, ring in enumerate(rings):
            inner = [self.project(hole) for hole in holes[i]] if i < len(holes) else []
            self.lay(PathPatch(cut_path(self.project(ring), inner), zorder=zorder, **paint))

    def stroke(self, lines: Iterable[Line], zorder: float, color: str, width: float,
               dashes: Sequence[float] | None = None, alpha: float = 1.0) -> None:
        shown = [self.project(line.points) for line in lines if _touches(line.box, self.box)]
        if shown:
            self.ax.add_collection(LineCollection(
                shown, colors=color, linewidths=width, zorder=zorder, alpha=alpha,
                linestyles="solid" if dashes is None else [(0, tuple(d / width for d in dashes))],
                capstyle="round" if dashes is None else "butt", joinstyle="round"),
                autolim=False)

    @staticmethod
    def relief_fades(width_km: float) -> float:
        """How much of its strength the shading keeps on a map this wide.

        The picture's cells are over 100 m on the ground. On a narrow map
        they are blots, not hills, so the shading goes as the map closes in.
        """
        none, full = style_table()["relief"]["fades_km"]
        return min(max((width_km - none) / (full - none), 0.0), 1.0)

    def ground(self, *, relief_colour: bool = False, land: str = carto.LAND) -> None:
        """The sea, the land on it and, on a reference map, the wash of colour."""
        x0, y0, x1, y1 = self._extent()
        self.lay(Rectangle((x0, y0), x1 - x0, y1 - y0, facecolor=carto.SEA,
                           edgecolor="none", zorder=0.3))
        base = load_basemap()
        self.fill(base.land, 0.4, facecolor=land, edgecolor="none")
        if relief_colour:
            picture, window = _relief("tint")
            self._image(picture, window, 0.5, alpha=0.75)

    def _image(self, picture: np.ndarray, window: Box, zorder: float, **paint) -> None:
        """The part of a relief picture under the frame."""
        rows, columns = picture.shape[:2]
        west, south, east, north = window
        dx, dy = (east - west) / columns, (north - south) / rows
        lon0, lat0, lon1, lat1 = self.box
        margin = 0.0 if self.zone is None else 0.02
        c0 = max(int((lon0 - margin - west) / dx) - 2, 0)
        c1 = min(int((lon1 + margin - west) / dx) + 3, columns)
        r0 = max(int((north - lat1 - margin) / dy) - 2, 0)
        r1 = min(int((north - lat0 + margin) / dy) + 3, rows)
        if c1 - c0 < 2 or r1 - r0 < 2:
            return
        crop = picture[r0:r1, c0:c1]
        extent = (west + c0 * dx, west + c1 * dx, north - r1 * dy, north - r0 * dy)
        limits = self._extent()
        if self.zone is not None:
            crop, extent = self._in_metres(crop, extent)
        else:
            crop = _no_finer(crop, int(self.frame_points[0] / 72 * self.style.figure_dpi))
        if crop.ndim == 2:
            crop = _shade_rgba(crop, paint.pop("strength", 0.5))
        # imshow sets the aspect and the limits of the axes to its own picture's,
        # and a survey map without its equal aspect is stretched
        aspect = self.ax.get_aspect()
        self.ax.imshow(crop, extent=extent, origin="upper", interpolation="bicubic",
                       aspect="auto", zorder=zorder, **paint)
        self.ax.set_aspect(aspect)
        self.ax.set_xlim(limits[0], limits[2])
        self.ax.set_ylim(limits[1], limits[3])

    def _in_metres(self, crop: np.ndarray, extent) -> tuple[np.ndarray, tuple]:
        """A picture in degrees resampled on to the sheet's metre grid."""
        from scipy.ndimage import map_coordinates

        lon0, lon1, lat0, lat1 = extent
        x0, y0, x1, y1 = self._extent()
        n = 240
        gx, gy = np.meshgrid(np.linspace(x0, x1, n), np.linspace(y1, y0, n))
        # over one map the zone's metres are a bilinear function of degrees to
        # a few metres, and a picture cell is 220 m
        lon, lat = _degrees_of(gx, gy, self.box, self._corner_metres())
        rows = (lat1 - lat) / (lat1 - lat0) * crop.shape[0] - 0.5
        columns = (lon - lon0) / (lon1 - lon0) * crop.shape[1] - 0.5
        if crop.ndim == 2:
            out = map_coordinates(crop.astype(float), [rows, columns], order=1, mode="nearest")
        else:
            out = np.stack([map_coordinates(crop[..., k].astype(float), [rows, columns],
                                            order=1, mode="nearest") for k in range(3)], axis=-1)
        half_x, half_y = (x1 - x0) / (n - 1) / 2, (y1 - y0) / (n - 1) / 2
        return out.astype(np.uint8), (x0 - half_x, x1 + half_x, y0 - half_y, y1 + half_y)

    def _corner_metres(self) -> np.ndarray:
        lon0, lat0, lon1, lat1 = self.box
        return self.project(np.array([[lon0, lat0], [lon1, lat0], [lon0, lat1], [lon1, lat1]]))

    # --- what lies over the data -----------------------------------------

    def reference(self, *, thematic: bool = False, relief: float | None = None,
                  roads: bool = True, rivers: bool = True, wash: bool = True,
                  borders: Sequence[str] = ("chiefdom", "district"),
                  own: dict[str, tuple[Line, ...]] | None = None) -> None:
        """The shading, the water, the roads and the borders, over the data.

        ``own`` is a caller's own borders by kind, in place of the bundled.
        ``wash=False`` leaves the ground across the border as bright as the
        rest, for a figure whose own picture goes on over it.
        """
        base, detail, colours = load_basemap(), self.detail, self.colours
        lines, dashes = self.table["lines"], self.table["dashes"]
        if thematic:
            # the ground across the border is outside the data, and is shown so
            self.fill(base.abroad, 4.0, facecolor=carto.FOREIGN_LAND, edgecolor="none")
        strength = relief if relief is not None else (
            self.table["relief"]["thematic" if thematic else "reference"]
            * self.relief_fades(self.width_km))
        if strength:
            picture, window = _relief("shade")
            self._image(picture, window, 4.1, strength=strength)
        if wash and not thematic:
            self.fill(base.abroad, 4.15, facecolor=carto.FOREIGN_LAND, edgecolor="none", alpha=0.45)
        if rivers:
            # under the sea and the wide water: a centre line stops at the shore
            wide = detail["river_width"]
            for river in _rivers_shown(detail):
                self.stroke(river.lines, 4.17, colours["river"], wide if river.name else wide * 0.6)
        # the sea again, cut round the land, so no fill and no shading runs
        # over the shore
        self.fill(base.land, 4.2, framed=True, facecolor=carto.SEA, edgecolor="none")
        self.fill(_wide_water(detail), 4.3, facecolor=colours["water"], edgecolor=colours["river"], lw=0.25)
        if roads:
            for kind in ("tertiary", "secondary", "primary", "trunk"):
                wide = detail["roads"].get(kind)
                if wide:
                    if wide >= 1.0:
                        self.stroke(base.roads[kind], 4.5, colours["road_case"], wide + 1.0,
                                    alpha=0.85)
                    self.stroke(base.roads[kind], 4.55, colours[kind], wide)
                    self._keep_names_off(base.roads[kind], wide)
        kinds = own or border_lines()
        for kind, zorder in (("chiefdom", 4.6), ("district", 4.7)):
            if kind in borders:
                self.stroke(kinds[kind], zorder, colours[kind], lines[kind], dashes[kind])
        if own is None and any(drawn_in(kinds[kind], self.box) for kind in ("border", *borders)):
            self.bounded = True
        self.stroke(kinds["border"], 4.75, colours["border_band"], lines["border_band"],
                    alpha=0.35)
        self.stroke(kinds["border"], 4.8, colours["border"], lines["border"], dashes["border"])
        self.stroke(_shore(detail), 4.85, colours["coast"], lines["coast"])
        for line in (*base.land, *(ln for kind in ("border", *borders) for ln in kinds[kind])):
            if _touches(line.box, self.box):
                self.names_board.avoid(line.points)

    def _keep_names_off(self, roads: Iterable[Line], wide: float) -> None:
        """A name may cross a thin road and still be read, not a thick one."""
        if wide >= 1.0:
            for line in roads:
                if _touches(line.box, self.box):
                    self.names_board.avoid(line.points)

    def outline(self, borders: Sequence[str] = ("district",)) -> None:
        """The roads and the borders as lines alone, over a picture whose
        colours are what the figure is about.

        The roads are all one grey, so that none reads as a value, or as a
        line the figure has found. The shore and the rivers are left to the
        figure: a terrain analysis has a sea and streams of its own, and two
        sets of blue lines cannot be told apart.
        """
        base, colours = load_basemap(), self.colours
        lines, dashes = self.table["lines"], self.table["dashes"]
        for kind in ("tertiary", "secondary", "primary", "trunk"):
            wide = self.detail["roads"].get(kind)
            if wide:
                self.stroke(base.roads[kind], 4.5, colours["road_case"], wide + 0.9, alpha=0.6)
                self.stroke(base.roads[kind], 4.55, colours["road_plain"], wide * 0.8)
                self._keep_names_off(base.roads[kind], wide)
        kinds = border_lines()
        for kind in (*borders, "border"):
            self.stroke(kinds[kind], 4.8 if kind == "border" else 4.7, colours[kind], lines[kind], dashes[kind])
            for line in kinds[kind]:
                if _touches(line.box, self.box):
                    self.names_board.avoid(line.points)

    # --- names -----------------------------------------------------------

    def marker(self, lon: float, lat: float, marker: str, size: float, colour: str, *,
               edge: str = "#FFFFFF", zorder: float = 7.4) -> None:
        """A marker, and the ground under it kept clear of names."""
        x, y = self.project(np.array([[lon, lat]]))[0]
        self.keep(colour)
        self.ax.plot(x, y, marker, ms=size, mfc=colour, mec=edge, mew=1.0, zorder=zorder)
        self.keep_clear(lon, lat, size * 0.5)

    def taken_pixels(self) -> list[tuple[float, float, float, float]]:
        """The ground names are kept off so far, in the figure's pixels."""
        frame, scale = self.ax.get_window_extent(), self.fig.dpi / 72.0
        return [(frame.x0 + a * scale, frame.y0 + b * scale, frame.x0 + c * scale, frame.y0 + d * scale)
                for a, b, c, d in self.names_board.taken]

    def keep_clear_of(self, texts) -> None:
        """No name over type that is already on the map."""
        frame, scale = self.ax.get_window_extent(), self.fig.dpi / 72.0
        for text in texts:
            box = text.get_window_extent()
            self.names_board.take((box.x0 - frame.x0) / scale - 2, (box.y0 - frame.y0) / scale - 2,
                                  (box.x1 - frame.x0) / scale + 2, (box.y1 - frame.y0) / scale + 2)

    def keep_clear(self, lon: float, lat: float, radius: float = 7.0) -> None:
        """No name within ``radius`` points of a marker drawn here, and none
        that would be read as this marker's when it is another's."""
        x, y = self.to_points(np.array([[lon, lat]]))[0]
        self.names_board.mark(float(x), float(y), radius)

    def write(self, x: float, y: float, text: str, size: float, colour: str, *,
              weight: str = "normal", slant: Slant = "normal", angle: float = 0.0,
              halo: float = 1.9, zorder: float = 8.0, alpha: float = 1.0) -> None:
        """Type centred on a spot given in points from the frame's lower left."""
        wide, high = self.frame_points
        self.ax.text(x / wide, y / high, text, transform=self.ax.transAxes, ha="center",
                     va="center", fontsize=size, color=colour, fontweight=weight,
                     fontstyle=slant, rotation=angle, rotation_mode="anchor",
                     zorder=zorder, linespacing=1.02, alpha=alpha,
                     path_effects=carto.halo(halo, "#FFFFFFCC"))

    def marker_name(self, lon: float, lat: float, text: str, size: float, colour: str, *,
                    weight: str = "normal", gap: float = 5.0, zorder: float = 8.4,
                    must: bool = False, leader: bool = True) -> bool:
        """A name beside its marker, or a little way off with a leader line.

        It is left out where there is room for neither, and always where it
        could only be read as another marker's. ``must`` writes it all the
        same, where it covers least: the names of the site and of the
        recommended point are not ones to leave out. Without ``leader`` it is
        beside the marker or nowhere.
        """
        x, y = (float(v) for v in self.to_points(np.array([[lon, lat]]))[0])
        wide, high = self.frame_points
        rows = name_rows(text, size, weight, wide)
        if not rows or not (0 <= x <= wide and 0 <= y <= high):
            return False
        board = self.names_board
        w = max(_text_width(row, size, weight, "normal") for row in rows) + 2.0
        h = size * (1.05 + 1.12 * (len(rows) - 1))
        at, line = board.beside(x, y, w, h, gap), None
        if at is None and (leader or must):
            radius = max((r for mx, my, r in map(_round_mark, board.marks)
                          if abs(mx - x) + abs(my - y) <= 0.005), default=max(gap - 2.6, 1.0))
            found = board.with_leader(x, y, w, h, radius)
            if found is None and must:
                found = board.least_covering(x, y, w, h, gap, radius)
            if found is not None:
                at, line = found
        if at is None:
            return False
        if not self._trying:
            if line is not None:
                self.leader(line, colour)
            self.write(at[0] + w / 2, at[1] + h / 2, "\n".join(rows), size, colour, weight=weight,
                       zorder=zorder)
        return True

    def leader(self, ends: Leader, colour: str) -> None:
        """The thin line from a marker to a name that stands off it, edged in
        white so that it can be followed over what it crosses."""
        wide, high = self.frame_points
        x0, y0, x1, y1 = ends
        self.ax.plot([x0 / wide, x1 / wide], [y0 / high, y1 / high], color=colour, lw=0.7,
                     transform=self.ax.transAxes, zorder=7.95, solid_capstyle="butt",
                     path_effects=carto.halo(1.0, "#FFFFFFCC"))

    def area_name(self, rings: Sequence[np.ndarray], text: str, size: float, colour: str, *,
                  weight: str = "normal", slant: Slant = "normal", need: float = 0.6) -> bool:
        """A name on an area, on one line or two, where it fits inside."""
        words = text.split(" ")
        forms = [text]
        if len(words) > 1:
            cut = min(range(1, len(words)),
                      key=lambda i: abs(len(" ".join(words[:i])) - len(" ".join(words[i:]))))
            forms.append(" ".join(words[:cut]) + "\n" + " ".join(words[cut:]))
        shown = [r for r in rings if _touches(_bounds(r), self.box)]
        if not shown:
            return False
        for form in forms:
            rows = form.split("\n")
            w = max(_text_width(row, size, weight, slant) for row in rows) + 2.0
            h = size * 1.12 * len(rows)
            at = self.names_board.inside(shown, w, h, need)
            if at is not None:
                self.write(at[0], at[1], form, size, colour, weight=weight, slant=slant)
                self.bounded = True
                return True
        return False

    def _towns_here(self, rank: int) -> Iterable[tuple[Place, float, float]]:
        """The towns to this rank on this map, largest first, and where."""
        lon0, lat0, lon1, lat1 = self.box
        for place in load_basemap().places:
            if place.rank > rank:
                break
            if (lon0 < place.lon < lon1 and lat0 < place.lat < lat1
                    and (place.home or place.rank <= 1)):
                x, y = self.to_points(np.array([[place.lon, place.lat]]))[0]
                yield place, float(x), float(y)

    def keep_headquarters(self) -> None:
        """The ground of the capital's and the district headquarters' dots,
        before any name is written.

        A reader finds a place by them. A town stands on one spot, while the
        name of a site or of a district can go to any side of it. One is left
        out only where the site's star, which fills about six tenths of its
        ground, would hide it.
        """
        for place, x, y in self._towns_here(1):
            if place.home and self.names_board.dot_fits(x, y, _TOWN_DOTS[place.rank] / 2, 0.6):
                self.names_board.mark(x, y, _TOWN_DOTS[place.rank] / 2)
                self._towns_kept.add(place)

    def places(self, *, most: int | None = None, rank: int | None = None,
               clear_of: Sequence[tuple[float, float]] = ()) -> int:
        """The towns and villages, largest first, as many as can be read."""
        rank = self.detail["place_rank"] if rank is None else rank
        most = self.detail["places"] if most is None else most
        shown = 0
        for place, x, y in self._towns_here(rank):
            if shown >= most:
                break
            shown += self._town(place, x, y)
        return shown

    def _town(self, place: Place, x: float, y: float) -> bool:
        """One town, its dot and its name, if there is room for both."""
        if place in self._towns_named:
            return True
        dot, kept = _TOWN_DOTS[place.rank], place in self._towns_kept
        if not kept and not self.names_board.dot_fits(x, y, dot / 2):
            return False
        sizes, colours = self.table["type"], self.colours
        size = sizes[("capital", "city", "town", "village")[place.rank]]
        weight = "bold" if place.rank == 0 else "normal"
        tone = colours["town"] if place.rank < 3 else colours["village"]
        if not place.home:
            tone = colours["country_name"]
        if not self.marker_name(place.lon, place.lat, place.name, size, tone,
                                weight=weight, gap=dot / 2 + 2.6, zorder=8.0, leader=kept):
            return False
        if not kept:
            self.names_board.mark(x, y, dot / 2)
        self._towns_named.add(place)
        if self._trying:
            return True
        wide, high = self.frame_points
        if place.rank < 3:
            self.ax.plot(x / wide, y / high, "o" if place.rank else "s", ms=dot,
                         mfc="#FFFFFF" if place.rank else tone, mec=tone, mew=0.9,
                         transform=self.ax.transAxes, zorder=6.4)
        else:
            self.ax.plot(x / wide, y / high, "o", ms=dot, mfc=tone, mec="none",
                         transform=self.ax.transAxes, zorder=6.4)
        return True

    def river_names(self, most: int | None = None) -> int:
        most = self.detail["river_names"] if most is None else most
        size, shown = self.table["type"]["river"], 0
        lengths = [(self._length_shown(river), river) for river in load_basemap().rivers
                   if len(river.name) > 2]
        for length, river in sorted(lengths, key=lambda row: -row[0]):
            if shown >= most or length <= 0:
                break
            w = _text_width(river.name, size, "normal", "italic") + 3.0
            for line in sorted(river.lines, key=lambda part: -len(part.points)):
                if not _touches(line.box, self.box):
                    continue
                at = self.names_board.along(line.points, w, size)
                if at is not None:
                    self.write(at[0], at[1], river.name, size, self.colours["river_name"],
                               slant="italic", angle=at[2], halo=1.6)
                    shown += 1
                    break
        return shown

    def _length_shown(self, river: River) -> float:
        lon0, lat0, lon1, lat1 = self.box
        total = 0.0
        for line in river.lines:
            if _touches(line.box, self.box):
                p = line.points
                here = ((p[:, 0] > lon0) & (p[:, 0] < lon1) & (p[:, 1] > lat0) & (p[:, 1] < lat1))
                if here.sum() > 1:
                    total += _length_km(p) * float(here.mean())
        return total

    def district_names(self, *, home: Iterable[str] = (), skip: Iterable[str] = ()) -> None:
        """Each district's name on its own ground, and the headquarters' names.

        A district with little more ground than its name covers is named beside
        it, and those and the headquarters come first: few places will do for
        them. The other names have a whole district to stand in.
        """
        home = {name.lower() for name in home}
        skip = {name.lower() for name in skip}
        size = self.table["type"]["district"]
        rows, small = [], []
        for feature in bundled_boundaries("districts")["features"]:
            name = feature["properties"]["name"]
            if name.lower() in skip:
                continue
            rings, not_home = _outlines(feature["geometry"]), name.lower() not in home
            colour = self.colours["district_name"] if not_home else carto.SITE
            covers = _text_width(name, size, "bold", "normal") * size * 1.12
            ground = max(_ground(self.to_points(r)) for r in rings)
            (rows if ground > 3.0 * covers else small).append(
                (not_home, -max(_ground(r) for r in rings), name, rings, colour))
        self._crowded_names([functools.partial(self.outside_name, rings, name, size, colour)
                             for *_, name, rings, colour in sorted(small, key=lambda row: -row[1])])
        for *_, name, rings, colour in sorted(rows, key=lambda row: row[:3]):
            if not self.area_name(rings, name, size, colour, weight="bold", need=0.7):
                self.outside_name(rings, name, size, colour)

    def _crowded_names(self, small: Sequence[Callable[[], bool]]) -> None:
        """The headquarters' names, and those of the ``small`` districts, given
        as what names each, the smallest first.

        On the Freetown peninsula they all want the same ground, and which of
        them find room turns on which goes first. So a few orders are tried,
        and the one that leaves out least is drawn. A headquarters weighs more
        than a district: a reader finds a place by it.
        """
        towns = [(2, functools.partial(self._town, *town)) for town in self._towns_here(1)
                 if town[0] in self._towns_kept]
        areas = [(1, name) for name in small]
        best, least = [], math.inf
        for order in ([*towns[:1], *areas, *towns[1:]], [*areas[:1], *towns, *areas[1:]], [*towns, *areas]):
            with self._on_trial():
                lost = sum(weight for weight, name in order if not name())
            if lost < least:
                best, least = order, lost
            if not lost:
                break
        for _, name in best:
            name()

    @contextmanager
    def _on_trial(self) -> Iterator[None]:
        """Names placed in here are tried on the board, and not drawn."""
        board, named = self.names_board, set(self._towns_named)
        held = [(rows, len(rows)) for rows in (board.taken, board.marks, board.beside_own)]
        self._trying = True
        yield
        self._trying, self._towns_named = False, named
        for rows, count in held:
            del rows[count:]

    def outside_name(self, rings: Sequence[np.ndarray], text: str, size: float,
                     colour: str) -> bool:
        """A name an area is too small for, set beside it with a leader.

        On ground of the country it would say that ground is its own, so it
        stands at sea or abroad, in two rows or in three, and its leader runs
        over no other name.
        """
        big = max(rings, key=_ground)
        west, south, east, north = _bounds(big)
        # the leader starts in the middle, or elsewhere on the same ground
        # where the site's own marker or name stands in its way
        starts = [_middle(big), *(at for at in ((west + (east - west) * u, south + (north - south) * v)
                                                for u in (0.5, 0.25, 0.75) for v in (0.5, 0.25, 0.75))
                                  if point_in_ring(*at, big))]
        spots = [(float(x), float(y)) for x, y in self.to_points(np.array(starts))]
        # the nearest place first, from whichever of these spots it is near:
        # with all the places round the middle tried before the next spot, a
        # name stood a quarter of the map away
        return any(self._name_from(spot, reach, text, size, colour)
                   for reach in (16.0, 26.0, 38.0, 52.0, 68.0, 86.0, 106.0) for spot in spots)

    def _name_from(self, spot: tuple[float, float], reach: float, text: str, size: float,
                   colour: str) -> bool:
        """The outside name as far as `reach` off this spot, where its leader
        starts, if one has room."""
        x, y = spot
        board = self.names_board
        if not (6 < x < board.width - 6 and 6 < y < board.height - 6):
            return False
        words = text.split(" ")
        forms = [[text]] if len(words) < 3 else [[" ".join(words[:-1]), words[-1]], words]
        lon0, lat0, lon1, lat1 = self.box
        wide, high = self.frame_points
        for rows in forms:
            w = max(_text_width(row, size, "bold", "normal") for row in rows) + 2.0
            h = size * 1.12 * len(rows)
            for turn in (200, 180, 225, 160, 240, 255, 140, 20, 340, 45, 315, 90, 270):
                a = math.radians(turn)
                cx = x + math.cos(a) * (reach + w / 2 * abs(math.cos(a)))
                cy = y + math.sin(a) * (reach + h / 2 * abs(math.sin(a)))
                cx = min(max(cx, 3.5 + w / 2), wide - 3.5 - w / 2)
                box = (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
                if not board.fits(box, 1.5) or board.crossings(box) > 3:
                    continue
                gx, gy = np.meshgrid(np.linspace(box[0], box[2], 5),
                                     np.linspace(box[1], box[3], 3))
                lon = lon0 + gx.ravel() / wide * (lon1 - lon0)
                lat = lat0 + gy.ravel() / high * (lat1 - lat0)
                if any(points_in_ring(lon, lat, ring).any() for ring in _country_rings()):
                    continue
                ex, ey = min(max(x, box[0]), box[2]), min(max(y, box[1]), box[3])
                if (math.hypot(ex - x, ey - y) < 8.0
                        or lines_meet((x, y, ex, ey), board.taken).any()):
                    continue
                board.take_with_leader(box, (x, y, ex, ey))
                if not self._trying:
                    self.leader((x, y, ex, ey), colour)
                    self.write(cx, cy, "\n".join(rows), size, colour, weight="bold")
                    self.bounded = True
                return True
        return False

    def country_names(self) -> None:
        """Guinea, Liberia and the ocean, on the ground they name."""
        size = self.table["type"]["country"]
        base = load_basemap()
        lon0, lat0, lon1, lat1 = self.box
        for text, near, its in (("GUINEA", (-10.9, 10.2), _guinea),
                                ("LIBERIA", (-10.2, 6.95), _liberia)):
            self._wide_name(text, [line.points for line in base.abroad], near, its, size,
                            self.colours["country_name"])
        gx, gy = (g.ravel() for g in np.meshgrid(np.linspace(lon0, lon1, 36),
                                                 np.linspace(lat0, lat1, 36)))
        land = _on_land(gx, gy)
        if (~land).mean() > 0.06:
            self._sea_name(gx, gy, ~land, self.table["type"]["sea"])

    def _wide_name(self, text: str, rings: Sequence[np.ndarray], near, its, size: float,
                   colour: str) -> None:
        """A country's name, letters apart, as near ``near`` as there is room
        on the ground that ``its`` says is that country's."""
        spaced = " ".join(text)
        shown = [r for r in rings if _touches(_bounds(r), self.box)]
        if not shown:
            return
        w = _text_width(spaced, size, "bold", "normal") + 4.0
        best, score = None, math.inf
        target = self.to_points(np.array([near]))[0]
        lon0, lat0, lon1, lat1 = self.box
        gx, gy = np.meshgrid(np.linspace(lon0, lon1, 34), np.linspace(lat0, lat1, 34))
        centres = np.column_stack([gx.ravel(), gy.ravel()])
        xy = self.to_points(centres)
        half = (w / 2 / self.frame_points[0] * (lon1 - lon0))
        held = np.ones(len(centres), dtype=bool)
        for shift in (-half, -half / 2, 0.0, half / 2, half):
            on = np.zeros(len(centres), dtype=bool)
            for ring in shown:
                on |= points_in_ring(centres[:, 0] + shift, centres[:, 1], ring)
            held &= on & its(centres[:, 0] + shift, centres[:, 1])
        for i in np.flatnonzero(held):
            box = (xy[i, 0] - w / 2, xy[i, 1] - size, xy[i, 0] + w / 2, xy[i, 1] + size)
            if not self.names_board.fits(box, 2.0):
                continue
            far = math.hypot(*(xy[i] - target)) + self.names_board.crossings(box) * 12.0
            if far < score:
                best, score = (xy[i, 0], xy[i, 1], box), far
        if best is not None:
            self.names_board.take(*best[2])
            self.write(best[0], best[1], spaced, size, colour, weight="bold")

    def _sea_name(self, lon: np.ndarray, lat: np.ndarray, at_sea: np.ndarray,
                  size: float) -> None:
        text = "Atlantic\nOcean"
        w = _text_width("Atlantic", size, "normal", "italic") + 6.0
        h = size * 2.4
        xy = self.to_points(np.column_stack([lon, lat]))
        sea, land = xy[at_sea], xy[~at_sea]
        lon, lat = lon[at_sea], lat[at_sea]
        far = np.full(len(sea), 1e3) if not len(land) else np.sqrt(
            ((sea[:, None, 0] - land[None, :, 0]) ** 2
             + ((sea[:, None, 1] - land[None, :, 1]) * 1.4) ** 2).min(axis=1))
        for i in np.argsort(-np.minimum(far, 70.0), kind="stable"):
            if far[i] < w * 0.5:
                return
            box = (sea[i, 0] - w / 2, sea[i, 1] - h / 2, sea[i, 0] + w / 2, sea[i, 1] + h / 2)
            if self.names_board.fits(box, 2.0) and _open_sea(float(lon[i]), float(lat[i])):
                self.names_board.take(*box)
                self.write(float(sea[i, 0]), float(sea[i, 1]), text, size,
                           self.colours["sea_name"], slant="italic", halo=1.2)
                return

    def peaks(self) -> None:
        for name, lon, lat, metres in load_basemap().peaks:
            lon0, lat0, lon1, lat1 = self.box
            if not (lon0 < lon < lon1 and lat0 < lat < lat1):
                continue
            tone = self.colours["peak"]
            if self.marker_name(lon, lat, f"{name} {metres:,.0f} m", 5.8, tone, gap=5.0):
                self.ax.plot(*self.project(np.array([[lon, lat]]))[0], "^", ms=3.8, mfc=tone,
                             mec="none", zorder=6.4)
                self.keep_clear(lon, lat, 3.0)

    # --- the furniture ---------------------------------------------------

    def corner(self, wide: float, high: float, points: Sequence[tuple[float, float]] = (),
               among: Sequence[str] = ("lower right", "upper left", "lower left", "upper right"),
               ) -> str:
        """The corner where a box this size, in fractions, hides least; the
        middle of the lower or the upper edge where a marker stands in every
        corner that is left, and none there."""
        best, under = self._best_corner(wide, high, points, among, self._corner_taken)
        if under:
            edge, fewer = self._best_corner(wide, high, points, ("lower middle", "upper middle"),
                                            self._corner_taken)
            best = edge if fewer < under else best
        self._corner_taken.add(best)
        return best

    def _best_corner(self, wide: float, high: float, points: Sequence[tuple[float, float]],
                     among: Sequence[str], taken: set[str]) -> tuple[str, int]:
        """That corner, and how many markers a box there would cover.

        A marker under it is the worst thing it can hide, then the room for a
        marker's name beside it, then land: a corner of open sea is where a
        reader loses nothing.
        """
        base = load_basemap()
        lon0, lat0, lon1, lat1 = self.box
        frame_w, frame_h = self.frame_points
        spots = (self.to_points(np.array(points)) / [frame_w, frame_h]
                 if len(points) else np.zeros((0, 2)))
        best, least, under = among[0], math.inf, 0
        for order, name in enumerate(c for c in among if c not in taken):
            x, y = _plate_at(name, wide, high)
            # how far each marker is outside the box, in fractions of the map
            off = np.maximum(np.maximum(x - spots[:, 0], spots[:, 0] - x - wide),
                             np.maximum(y - spots[:, 1], spots[:, 1] - y - high))
            hidden, close = int((off < 0.04).sum()), bool((off < 0.2).any())
            covered = int((np.maximum(np.maximum(x - spots[:, 0], spots[:, 0] - x - wide) * frame_w,
                                      np.maximum(y - spots[:, 1], spots[:, 1] - y - high) * frame_h)
                           < _MARKER_REACH).sum())
            gx, gy = np.meshgrid(np.linspace(x, x + wide, 12), np.linspace(y, y + high, 12))
            lon, lat = lon0 + gx.ravel() * (lon1 - lon0), lat0 + gy.ravel() * (lat1 - lat0)
            on = np.zeros(lon.size, dtype=bool)
            for line in base.land:
                if _touches(line.box, self.box):
                    on |= points_in_ring(lon, lat, line.points)
            cost = (covered * 1000.0 + hidden * 100.0 + close * 12.0 + float(on.mean()) * 10.0
                    + order * 0.1)
            if cost < least:
                best, least, under = name, cost, covered
        return best, under

    def reserve(self, corner: str, wide: float, high: float) -> tuple[float, float]:
        """Keep a corner clear of names and of the other furniture; returns
        its lower left, in fractions."""
        self._corner_taken.add(corner)
        x, y = _plate_at(corner, wide, high)
        frame_w, frame_h = self.frame_points
        self.names_board.take(x * frame_w, y * frame_h, (x + wide) * frame_w, (y + high) * frame_h)
        return x, y

    def scale_and_north(self, points: Sequence[tuple[float, float]] = ()) -> None:
        """The scale bar and the arrow, each on the corner that hides least.

        Settled before the names are placed, and drawn now, on plates.
        """
        total_km = carto.scale_length(self.width_km)
        (wide, high, among), arrow = self._plates()
        x, y = self.reserve(self.corner(wide, high, points, among), wide, high)
        carto.scale_plate(self.ax, x, y, wide, high, total_km / self.width_km, total_km)
        wide, high, among = arrow
        x, y = self.reserve(self.corner(wide, high, points, among), wide, high)
        carto.north_plate(self.ax, x, y, wide, high)

    def _plates(self) -> tuple[tuple[float, float, tuple[str, ...]], ...]:
        """The scale bar's plate and the arrow's, in fractions, and the
        corners each may take, the usual one first."""
        frame_w, frame_h = self.frame_points
        bar = carto.scale_length(self.width_km) / self.width_km
        return ((bar + 34.0 / frame_w, 23.0 / frame_h,
                 ("lower left", "lower right", "upper left", "upper right")),
                (22.0 / frame_w, 34.0 / frame_h,
                 ("upper right", "upper left", "lower right", "lower left")))

    def _plates_cover(self, points: Sequence[tuple[float, float]], taken: set[str]) -> int:
        """How many markers the bar and the arrow cover with these corners gone."""
        covered = 0
        for wide, high, among in self._plates():
            corner, under = self._best_corner(wide, high, points, among, taken)
            covered, taken = covered + under, taken | {corner}
        return covered

    def _inset_corner(self, wide: float, high: float,
                      points: Sequence[tuple[float, float]]) -> str | None:
        """The corner where a thumbnail covers no marker, and leaves the bar
        and the arrow a corner where they cover no more than without it."""
        corners = ["lower right", "upper left", "lower left", "upper right"]
        without = self._plates_cover(points, self._corner_taken)
        while corners:
            corner, under = self._best_corner(wide, high, points, corners, self._corner_taken)
            if under:
                return None
            if self._plates_cover(points, self._corner_taken | {corner}) <= without:
                return corner
            corners.remove(corner)
        return None

    def inset(self, points: Sequence[tuple[float, float]] = (), size: float = 0.27) -> bool:
        """A thumbnail of the country with this map's ground marked on it.

        It is left out, and the answer is no, where it would cover a marker or
        push the scale bar or the arrow onto one: a covered point is gone, and
        nothing on the map would say so. So it is on a map of most of the
        country, which shows where it is.
        """
        frame_w, frame_h = self.frame_points
        country = _country_rings()
        west, south, east, north = _bounds(np.concatenate(country))
        shown = ((min(self.box[2], east) - max(self.box[0], west))
                 * (min(self.box[3], north) - max(self.box[1], south)))
        if shown > 0.5 * (east - west) * (north - south):
            return False
        # more room above, for the name of the country over its straight
        # northern border, and over this map's own ground where that reaches
        # past it; none past the ground that is known, which ends in Guinea
        # and was drawn there with a sea and a coast
        west, south, east = west - 0.12, south - 0.12, east + 0.12
        north = min(max(north + 0.42, self.box[3] + 0.4), _known_ground()[3])
        shape = (north - south) / ((east - west) * math.cos(math.radians((south + north) / 2)))
        wide, high = size, size * frame_w / frame_h * shape
        gx, gy = 5.0 / frame_w, 5.0 / frame_h
        corner = self._inset_corner(wide + 2 * gx, high + 2 * gy, points)
        if corner is None:
            return False
        self.bounded = True
        x, y = self.reserve(corner, wide + 2 * gx, high + 2 * gy)
        axes = self.ax.inset_axes((x + gx, y + gy, wide, high), zorder=9.0)
        axes.set_xlim(west, east)
        axes.set_ylim(south, north)
        axes.set_facecolor(carto.SEA)
        base = load_basemap()
        window = (west, south, east, north)
        shore = [line.points for line in base.land if _touches(line.box, window)
                 and max(line.box[2] - line.box[0], line.box[3] - line.box[1]) > 0.05]
        for ring in shore:
            axes.add_artist(Polygon(ring, closed=True, facecolor=carto.FOREIGN_LAND,
                                    edgecolor=self.colours["coast"], lw=0.4, zorder=1))
        for ring in country:
            axes.add_artist(Polygon(ring, closed=True, facecolor="#FFFFFF",
                                    edgecolor="none", zorder=2))
        for kind, wide in (("district", 0.35), ("border", 0.8)):
            axes.add_collection(LineCollection(
                [line.points for line in border_lines()[kind]], colors=self.colours[kind],
                linewidths=wide, zorder=3), autolim=False)
        axes.add_collection(LineCollection(shore, colors=self.colours["coast"],
                                           linewidths=0.5, zorder=4), autolim=False)
        lon0, lat0, lon1, lat1 = self.box
        if max(lon1 - lon0, lat1 - lat0) > 0.24:
            axes.add_artist(Rectangle((lon0, lat0), lon1 - lon0, lat1 - lat0,
                                      facecolor="#B3261E22", edgecolor=carto.SITE,
                                      lw=1.2, zorder=6))
        else:
            axes.plot((lon0 + lon1) / 2, (lat0 + lat1) / 2, "o", ms=5.0, mfc=carto.SITE,
                      mec="#FFFFFF", mew=0.9, zorder=6)
        axes.text(0.5, 0.965, "Sierra Leone", transform=axes.transAxes, ha="center", va="top",
                  fontsize=6.4, fontweight="bold", color=carto.INK, zorder=7,
                  path_effects=carto.halo(1.6))
        axes.set_xticks([])
        axes.set_yticks([])
        axes.grid(False)
        for spine in axes.spines.values():
            spine.set_edgecolor("#7A7A7A")
            spine.set_linewidth(0.8)
            spine.set_zorder(8)
        return True

    def finish(self) -> None:
        """The frame, its coordinates, the key, and the small print under it."""
        if self.zone is None:
            carto.graticule(self.ax, upright=False, label_size=6.4)
        carto.neatline(self.ax)
        self.ax.set_xlabel("")
        self.ax.set_ylabel("")
        page, total = self._page
        self._draw_key()
        # a source is credited for what came to be on the map: the names and
        # the thumbnail find room, or do not, while it is drawn
        credit = self._credit_text([c for c in self._credits if self.bounded or c != ADMIN_CREDIT])
        for text, top, size, tone in (
            (self._notes, self._note_top, _NOTE_SIZE, carto.INK_MUTED),
            (credit, self._credit_top, _CREDIT_SIZE, carto.INK_FAINT),
        ):
            if text:
                self.fig.text(0.1 / page, (top - 0.03) / total, text, ha="left", va="top",
                              fontsize=size, color=tone, linespacing=1.36)

    def _draw_key(self) -> None:
        if not self._key:
            return
        page, total = self._page
        columns = max(len(row) for row in self._key)
        step = (page - 0.2) / columns
        y = self._key_top - 0.02
        axes = self.fig.add_axes((0, 0, 1, 1), zorder=-1)
        axes.set_xlim(0, page)
        axes.set_ylim(0, total)
        axes.axis("off")
        if self._key_title:
            axes.text(0.1, y - 0.01, self._key_title, ha="left", va="top", fontsize=7.2,
                      fontweight="bold", color=carto.INK)
            y -= 0.16
        for row in self._key:
            high = max(text.count("\n") for _, text in row) * 0.105 + _KEY_ROW
            middle = y - _KEY_ROW / 2.0
            for column, (entry, text) in enumerate(row):
                self.keep(entry.color)
                x = 0.1 + column * step
                reach = _SWATCH / 72
                if entry.kind == "area":
                    axes.add_patch(Rectangle((x, middle - 0.045), reach, 0.09, lw=0.5,
                                             facecolor=entry.color, edgecolor=entry.edge))
                elif entry.kind == "line":
                    axes.plot([x, x + reach], [middle, middle], color=entry.color,
                              lw=entry.width, solid_capstyle="butt",
                              ls="-" if not entry.dashes else
                              (0, tuple(d / entry.width for d in entry.dashes)))
                else:
                    axes.plot(x + reach / 2, middle, entry.marker, ms=entry.size,
                              mfc=entry.color, mec=entry.edge, mew=0.8)
                axes.text(x + reach + 0.06, middle + 0.045, text[:1].upper() + text[1:],
                          ha="left", va="top",
                          fontsize=_KEY_SIZE, color=carto.INK, linespacing=1.1)
            y -= high

    def save(self, path) -> object:
        """Write the map, or hand back the figure when no path is given."""
        if path is None:
            return self.fig
        return save_map(self.fig, path, self.style, tuple(self._exact))


def save_map(fig, path, style: HouseStyle, exact: Sequence[str] = ()):
    """Save a map as a PNG of 256 colours.

    The shading gives a map thousands of tones, and as true colour one is
    two megabytes in a report that holds five. Reduced to a palette it is a
    third of that and looks the same, as long as the few colours that mean
    something are in the palette: they cover too little ground to be picked,
    and a red star came out the brown of a road. ``exact`` names those.
    """
    from PIL import Image

    path = Path(path)
    if path.suffix.lower() != ".png":
        return save_figure(fig, path, style)
    path.parent.mkdir(parents=True, exist_ok=True)
    # matplotlib finds the edge of what is drawn by laying the figure out once
    # before it paints, and brings a relief picture to the dots of the page
    # both times. No picture reaches beyond its frame, so they are left out
    # of the first.
    pictures = [picture for ax in fig.axes for picture in ax.images]
    for picture in pictures:
        picture.set_visible(False)
    fig.set_dpi(style.figure_dpi)
    fig.draw_without_rendering()
    edge = fig.get_tightbbox().padded(plt.rcParams["savefig.pad_inches"])
    for picture in pictures:
        picture.set_visible(True)
    drawn = io.BytesIO()
    fig.savefig(drawn, format="png", dpi=style.figure_dpi, bbox_inches=edge,
                metadata={"Software": None}, pil_kwargs={"compress_level": 0})
    plt.close(fig)
    with Image.open(drawn) as image:
        dpi, picture = image.info.get("dpi"), image.convert("RGB")
    small = _in_few_colours(picture, exact)
    small.save(path, optimize=True, **({"dpi": dpi} if dpi else {}))
    return path


def _in_few_colours(picture, exact: Sequence[str]):
    """A picture on a palette of 256: the exact ones, the common, the rare.

    The common tones carry the shading. The rare ones are what a key and a
    colour bar are made of, and a palette chosen by area alone leaves them
    out. An exact colour stands only for itself: matched to the shading, the
    violet of a district border came up as a stain on every dark hillside.
    """
    from PIL import Image

    def packed(colour: Sequence[int]) -> int:
        return colour[0] << 16 | colour[1] << 8 | colour[2]

    kept = [packed([int(c[i:i + 2], 16) for i in (1, 3, 5)]) for c in exact][:96]
    tones: list[int] = []
    # every other dot is enough to choose the common tones by
    half = Image.fromarray(np.asarray(picture)[::2, ::2])
    for count, method, sample in ((156 - len(kept), Image.Quantize.MEDIANCUT, half),
                                  (96, Image.Quantize.MAXCOVERAGE, picture)):
        flat = sample.quantize(count, method=method, dither=Image.Dither.NONE).getpalette() or []
        tones += [packed(flat[i:i + 3]) for i in range(0, min(len(flat), count * 3), 3)]
    palette = list(dict.fromkeys([*kept, *tones]))[:256]
    shades = np.array([(c >> 16, c >> 8 & 255, c & 255) for c in palette], dtype=np.float32)
    free = np.arange(len(set(kept)), len(palette)) if len(palette) > len(set(kept)) else np.arange(len(palette))
    pixels = np.asarray(picture, dtype=np.int32)
    dots = pixels[..., 0] << 16 | pixels[..., 1] << 8 | pixels[..., 2]
    # one place for each of the 16.7 million colours: to sort two million dots
    # for the tones among them is slow
    table = np.zeros(1 << 24, dtype=np.uint8)
    table[dots] = 1
    codes = np.flatnonzero(table)
    found = np.column_stack([codes >> 16, codes >> 8 & 255, codes & 255]).astype(np.float32)
    index = np.empty(len(codes), dtype=np.uint8)
    # the square of the distance less that of the tone itself, which is the
    # same for every shade; all of it whole numbers a float32 holds exactly
    lengths = (shades[free] ** 2).sum(axis=1)
    for start in range(0, len(codes), 8192):
        apart = lengths - 2.0 * found[start:start + 8192] @ shades[free].T
        index[start:start + 8192] = free[apart.argmin(axis=1)]
    same = {code: i for i, code in enumerate(palette)}
    for i in np.flatnonzero(np.isin(codes, palette)):
        index[i] = same[int(codes[i])]
    table[codes] = index
    small = Image.fromarray(table[dots])
    small.putpalette(shades.astype(np.uint8).tobytes())
    return small


# ---------------------------------------------------------------------------
# Small geometry
# ---------------------------------------------------------------------------

def _no_finer(picture: np.ndarray, across: int) -> np.ndarray:
    """A picture brought down to the dots it is printed with."""
    from PIL import Image

    rows, columns = picture.shape[:2]
    if columns <= across * 1.25:
        return picture
    size = (across, max(round(rows * across / columns), 2))
    return np.asarray(Image.fromarray(picture).resize(size, Image.Resampling.BOX))


def _shade_rgba(grey: np.ndarray, strength: float) -> np.ndarray:
    """The shade picture as light and shadow laid over what is beneath it.

    One row of four numbers per tone of grey. ``contrast`` above one holds
    the faint slopes back: over level ground they are the noise of the radar,
    and drawn as strongly as the hills they made the north a leopard skin.
    """
    turn = (np.arange(256) - 128.0) / 127.0
    deep = np.sign(turn) * np.abs(turn) ** float(style_table()["relief"]["contrast"])
    tones = np.zeros((256, 4), dtype=np.uint8)
    tones[:, :3] = np.where(deep[:, None] > 0, 255, (41, 36, 51))
    tones[:, 3] = np.round(255 * np.clip(np.where(deep > 0, deep * 0.75, -deep) * strength, 0, 1))
    return tones[grey]


def _on_land(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    on = np.zeros(lon.size, dtype=bool)
    box = (float(lon.min()), float(lat.min()), float(lon.max()), float(lat.max()))
    for line in load_basemap().land:
        if _touches(line.box, box):
            on |= points_in_ring(lon, lat, line.points)
    return on


def _open_sea(lon: float, lat: float) -> bool:
    """Whether a place at sea is the ocean and not an estuary.

    The coast faces south-west, so from the ocean nothing but water lies that
    way. From the Sierra Leone River the peninsula does, and from the Sherbro
    River the island.
    """
    away = np.linspace(0.0, 0.7, 36)
    return not _on_land(lon - away, lat - away).any()


@functools.lru_cache(maxsize=1)
def _country_rings() -> tuple[np.ndarray, ...]:
    return tuple(ring for feature in bundled_boundaries("country")["features"]
                 for ring in _outlines(feature["geometry"]))


def _outlines(geometry: dict) -> list[np.ndarray]:
    parts = (geometry["coordinates"] if geometry["type"] == "MultiPolygon"
             else [geometry["coordinates"]])
    return [np.asarray(part[0], dtype=float) for part in parts]


def cut_path(ring: np.ndarray, holes: Iterable[np.ndarray] = ()) -> MplPath:
    """An outline and the holes in it, as one path that is filled clear of them.

    A hole must run against its outline or it is filled solid.
    """
    vertices = [np.asarray(ring, dtype=float)]
    turn = _signed_ground(vertices[0]) > 0
    for hole in holes:
        inner = np.asarray(hole, dtype=float)
        if len(inner) >= 3:
            vertices.append(inner[::-1] if (_signed_ground(inner) > 0) == turn else inner)
    codes = [code for part in vertices
             for code in (MplPath.MOVETO, *[MplPath.LINETO] * (len(part) - 2), MplPath.CLOSEPOLY)]
    return MplPath(np.concatenate(vertices), codes)


def _signed_ground(ring: np.ndarray) -> float:
    """The ground in an outline, below zero for one that runs clockwise."""
    x, y = ring[:, 0], ring[:, 1]
    return 0.5 * float(np.sum(x[:-1] * y[1:] - x[1:] * y[:-1]))


def _ground(ring: np.ndarray) -> float:
    return abs(_signed_ground(ring))


def _middle(ring: np.ndarray) -> tuple[float, float]:
    x, y = ring[:, 0], ring[:, 1]
    cross = x[:-1] * y[1:] - x[1:] * y[:-1]
    area = float(np.sum(cross)) / 2.0
    lon = float(np.sum((x[:-1] + x[1:]) * cross)) / (6.0 * area)
    lat = float(np.sum((y[:-1] + y[1:]) * cross)) / (6.0 * area)
    if point_in_ring(lon, lat, ring):
        return lon, lat
    return float(x.mean()), float(y.mean())


def _degrees_of(gx: np.ndarray, gy: np.ndarray, box: Box, corners: np.ndarray):
    """Where points of a metre grid are, in degrees, by the box's corners.

    ``corners`` are the box's lower left, lower right, upper left and upper
    right in metres. Two passes undo the slight shear between the grids.
    """
    lon0, lat0, lon1, lat1 = box
    u = np.full(gx.shape, 0.5)
    v = np.full(gx.shape, 0.5)
    (ax, ay), (bx, by), (cx, cy), (dx, dy) = corners
    for _ in range(4):
        fx = ax * (1 - u) * (1 - v) + bx * u * (1 - v) + cx * (1 - u) * v + dx * u * v - gx
        fy = ay * (1 - u) * (1 - v) + by * u * (1 - v) + cy * (1 - u) * v + dy * u * v - gy
        xu, xv = (bx - ax) * (1 - v) + (dx - cx) * v, (cx - ax) * (1 - u) + (dx - bx) * u
        yu, yv = (by - ay) * (1 - v) + (dy - cy) * v, (cy - ay) * (1 - u) + (dy - by) * u
        det = xu * yv - xv * yu
        u = u - (fx * yv - fy * xv) / det
        v = v - (fy * xu - fx * yu) / det
    return lon0 + u * (lon1 - lon0), lat0 + v * (lat1 - lat0)


def utm_points(lonlat: np.ndarray, zone: int) -> np.ndarray:
    """Many positions to one UTM zone's metres, as geo.geographic_to_utm does."""
    from ..geo import _A1, _ALPHA, _E, _FALSE_EASTING, _K0, _central_meridian

    lam = np.radians(lonlat[:, 0] - _central_meridian(zone))
    t = np.tan(np.radians(lonlat[:, 1]))
    sigma = np.sinh(_E * np.arctanh(_E * t / np.sqrt(1 + t * t)))
    tau = t * np.sqrt(1 + sigma * sigma) - sigma * np.sqrt(1 + t * t)
    xi_p = np.arctan2(tau, np.cos(lam))
    eta_p = np.arcsinh(np.sin(lam) / np.hypot(tau, np.cos(lam)))
    xi, eta = xi_p.copy(), eta_p.copy()
    for j, alpha in enumerate(_ALPHA, start=1):
        xi += alpha * np.sin(2 * j * xi_p) * np.cosh(2 * j * eta_p)
        eta += alpha * np.cos(2 * j * xi_p) * np.sinh(2 * j * eta_p)
    return np.column_stack([_FALSE_EASTING + _K0 * _A1 * eta, _K0 * _A1 * xi])


def country_box(pad_lon: float = 0.22, pad_lat: float = 0.18) -> Box:
    """The country's own extent, with a margin of the ground around it."""
    west, south, east, north = _bounds(np.concatenate(_country_rings()))
    return west - pad_lon, south - pad_lat, east + pad_lon, north + pad_lat


def window_box(lon: float, lat: float, radius_km: float) -> Box:
    """The square of ground a local map covers, no wider than the ground known.

    A window of 150 km round Falaba reaches past the ground that is bundled,
    and drawn there it showed Guinea as sea, with the edge of the data for a
    coast.
    """
    dlat = radius_km / KM_PER_DEGREE
    dlon = radius_km / (KM_PER_DEGREE * math.cos(math.radians(lat)))
    box = lon - dlon, lat - dlat, lon + dlon, lat + dlat
    known = _known_ground()
    if not _touches(box, known):
        return box
    return max(box[0], known[0]), max(box[1], known[1]), min(box[2], known[2]), min(box[3], known[3])
