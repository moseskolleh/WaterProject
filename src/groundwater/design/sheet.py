"""The borehole design sheet, laid out as a list of shapes.

The drawing used to be laid out twice, by matplotlib axes here and by an
SVG of its own in the browser, and the two had drifted: other colours,
other words, other things in the key, and cement hatched across the inside
of the casing on one of them. The sheet is now worked out once, as a flat
list of shapes in points from the top left corner, by :func:`design_sheet`
here and by ``C.designSheet`` in the browser, step for step
(``tests/test_design_sheet.py`` compares the two lists).
:mod:`groundwater.design.drawing` paints the list with matplotlib and
``gwt-charts.js`` paints it as SVG.

A shape is a dict with a ``shape`` and a ``role``. The role says what is
drawn (``grout``, ``slot``, ``gravel_pack``, ``label``), which is what the
tests ask about and what the browser names for a screen reader.

========  ==========================================================
shape     fields
========  ==========================================================
fill      points, pattern, scale, origin, ground
path      points, closed, fill, stroke, width, dash
circle    x, y, r, fill, stroke, width
text      x, y (baseline), text, size, colour, anchor, bold
========  ==========================================================

A ``fill`` lays the pattern's marks on one grid through ``origin``, over the
pattern's own colour where ``ground`` is true and over what is already
there where it is not.

Depth is to scale. Widths and the headworks are not: a 5 inch casing in a
70 m hole would be a hairline.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

from ..models import DrillingLog, LithologyInterval
from ..text import phrase
from .designer import BoreholeDesign, CasingSegment
from .lithology import DrawnBand, drawn_bands
from .patterns import ground_colours, mix, pattern

#: The page, in points: the width of a figure in the reports, and a height
#: that leaves room for its caption.
SHEET_WIDTH = 453.6
SHEET_HEIGHT = 648.0

#: How much wider than :func:`text_width` thinks the page's face sets text.
#: DejaVu Sans, which the reports' figures are set in, runs a twelfth wider
#: than the screen faces the estimate was made for, and bold type wider still.
REPORT_FACE = 1.09
_BOLD = 1.25

INK = "#1D2629"
SOFT = "#46525A"
MUTED = "#66727A"
FRAME = "#36444A"
RULE = "#C3CACC"
COLOURS = {
    "casing": "#F4F6F6", "casing_edge": "#37444A", "screen": "#BFD8EA", "slot": "#1F323E",
    "sump": "#A9B4B9", "cap": "#3B484E", "water": "#CFE5F4", "water_line": "#1F6FAE",
    "strike": "#1467A8", "pumping": "#B4531D", "steel": "#C9D1D4", "steel_dark": "#7C898F",
    "rod": "#37444A", "cylinder": "#C8A052", "pump_body": "#5E6C73", "void": "#F3EFE6",
    "unlogged": "#E9E4D8", "soil": "#7A5B3A", "grass": "#5F8040", "leader": "#5B676D",
    "warning": "#A3271F",
}

#: How far the wall of the hole wanders from the bit's own diameter, in
#: points, one step after another down the hole.
_WALL = (0.0, 0.6, -0.4, 0.9, 0.2, -0.7, 0.5, -0.2, 0.8, -0.6, 0.1, 0.7, -0.8, 0.3, -0.1, 0.6)
_WALL_STEP = 5.0

#: What lies in the annulus below the seal: its symbol and its name.
ANNULAR_FILLS = {
    "gravel pack": ("gravel_pack", "gravel pack"),
    "formation stabiliser": ("stabiliser", "formation stabiliser"),
    "none": (None, "no gravel pack (formation)"),
}

#: What a recorded pump is, from the words and the makes it is known by.
_NO_PUMP_RE = re.compile(
    r"^\s*(?:none|nil|no|n/?a)\s*(?:$|[,;(])|^\s*none\b|\bno\s+pump|\bnot\s+(?:yet\s+)?(?:installed|fitted)"
    r"|\bwithout\s+(?:a\s+)?pump"
    r"|\bcapped\b")
_HAND_PUMP_RE = re.compile(
    r"hand\s*-?\s*pump|india\s*mark|\bmark\s*(?:ii|iii|2|3)\b|afridev|vergnet|\bu3m\b|kardia|volanta|blue\s*pump"
    r"|\brope\s+pump|\bfoot\s*-?\s*pump")
_SURFACE_RE = re.compile(r"\bsurface\b|\bsuction\b|\bjet\b")
_SUBMERSIBLE_RE = re.compile(
    r"submers|\bsolar|electric|\bmotor|\bpv\b|lorentz|grundfos|sq\s*-?\s*flex|franklin|pedrollo|dayliff")


def is_motor_pump(pump_type: str) -> bool:
    """Whether the pump on record is driven by a motor, in the hole or beside
    it: what the care of it follows."""
    words = (pump_type or "").lower()
    if _HAND_PUMP_RE.search(words):
        return False
    return bool(_SUBMERSIBLE_RE.search(words) or _SURFACE_RE.search(words))


def pump_kind(design: BoreholeDesign, pump_type: str = "") -> str:
    """``handpump``, ``submersible`` or ``""`` for a capped wellhead.

    The pump somebody recorded is drawn where one is recorded, and a name
    that says neither kind is not drawn as a guess: the casing has a cap on
    it and the name beside it. Every name the rules did not know used to be
    drawn as a handpump, "None installed, capped" with it. Where nothing is
    recorded, a design that carries a handpump line's rising main is for a
    handpump, and one that carries none is capped.
    """
    words = (pump_type or "").lower()
    if words.strip():
        if _NO_PUMP_RE.search(words):
            return ""
        if _HAND_PUMP_RE.search(words):
            return "handpump"
        return "submersible" if _SUBMERSIBLE_RE.search(words) and not _SURFACE_RE.search(words) else ""
    return "handpump" if design.rising_main else ""


# ------------------------------------------------------------------ the text


def text_width(text: str, size: float) -> float:
    """Roughly how wide ``text`` is set, a little generously."""
    width = 0.0
    for ch in str(text):
        if ch in "iljt.,:;'`|!":
            width += 0.30
        elif ch in "fr()[]{}/\\ ":
            width += 0.38
        elif ch in "mwMW@":
            width += 0.90
        elif "A" <= ch <= "Z":
            width += 0.68
        else:
            width += 0.545
    return width * size


#: A number and its unit, which stay on one line.
_MEASURE_RE = re.compile(r"(\d) (?=(?:m|mm|in)\b)")


def wrap_text(text: str, max_width: float, size: float) -> list[str]:
    """``text`` in lines no wider than ``max_width``; a long word is broken.

    A unit is never left alone at the start of a line.
    """
    lines: list[str] = []
    line = ""
    tied = _MEASURE_RE.sub("\\1~", " ".join(str(text).split()).replace("~", "-"))
    for word in tied.split(" "):
        candidate = f"{line} {word}" if line else word
        if text_width(candidate, size) <= max_width:
            line = candidate
            continue
        if line:
            lines.append(line)
        while text_width(word, size) > max_width and len(word) > 1:
            cut = len(word)
            while cut > 1 and text_width(word[:cut] + "-", size) > max_width:
                cut -= 1
            lines.append(word[:cut] + "-")
            word = word[cut:]
        line = word
    if line:
        lines.append(line)
    return [entry.replace("~", " ") for entry in lines] or [""]


def shorten_lines(lines: list[str], count: int, max_width: float, size: float) -> list[str]:
    """The first ``count`` lines, the last with an ellipsis if some are left out."""
    if len(lines) <= count:
        return lines
    last = lines[count - 1]
    while last and text_width(last + "…", size) > max_width:
        last = last[:-1]
    return lines[: count - 1] + [last.rstrip(" ,;:.-") + "…"]


def stack_blocks(anchors: Sequence[float], heights: Sequence[float], pad: float,
                 y_min: float, y_max: float) -> list[float]:
    """Where to centre blocks of text so that none meets another.

    The blocks come in the order of their anchors. Each is pushed down until
    it clears the one above, then the lot is pulled back up from the bottom,
    so every block stays between ``y_min`` and ``y_max`` when they fit.
    """
    centres: list[float] = []
    level = y_min
    for anchor, height in zip(anchors, heights, strict=True):
        centre = max(anchor, level + height / 2)
        centres.append(centre)
        level = centre + height / 2 + pad
    limit = y_max
    for i in range(len(centres) - 1, -1, -1):
        centres[i] = min(centres[i], limit - heights[i] / 2)
        limit = centres[i] - heights[i] / 2 - pad
    return centres


def number(value: float) -> str:
    """A depth or a diameter as it is written: 14.5, 70, 0.75."""
    return f"{value:g}"


def _step(span: float, points: float, least: float) -> float:
    """The smallest round step whose labels stand ``least`` points apart."""
    for step in (1, 2, 5, 10, 20, 25, 50, 100, 200):
        if points / span * step >= least:
            return float(step)
    return 500.0


# --------------------------------------------------------------- the shapes


class _Shapes:
    """The list being drawn, with a short way to add each shape."""

    def __init__(self, ground: float = 0.0) -> None:
        self.items: list[dict] = []
        #: Where the grid of the patterns starts: ground level, once it is known.
        self.origin = (0.0, ground)

    def fill(self, role: str, points, name: str, scale: float = 1.0,
             origin: tuple[float, float] | None = None, ground: bool = True) -> None:
        x, y = origin or self.origin
        self.items.append({"shape": "fill", "role": role, "points": _rounded(points),
                           "pattern": name, "scale": scale, "origin": [_r(x), _r(y)],
                           "ground": ground})

    def path(self, role: str, points, *, closed: bool = False, fill: str | None = None,
             stroke: str | None = None, width: float = 0.6,
             dash: Sequence[float] | None = None) -> None:
        self.items.append({"shape": "path", "role": role, "points": _rounded(points),
                           "closed": closed, "fill": fill, "stroke": stroke, "width": width,
                           "dash": list(dash) if dash else None})

    def box(self, role: str, x0: float, y0: float, x1: float, y1: float, fill: str | None,
            stroke: str | None = None, width: float = 0.6) -> None:
        self.path(role, _box(x0, y0, x1, y1), closed=True, fill=fill, stroke=stroke, width=width)

    def circle(self, role: str, x: float, y: float, r: float, fill: str | None,
               stroke: str | None = None, width: float = 0.5) -> None:
        self.items.append({"shape": "circle", "role": role, "x": _r(x), "y": _r(y), "r": _r(r),
                           "fill": fill, "stroke": stroke, "width": width})

    def text(self, role: str, x: float, y: float, text: str, size: float, colour: str = INK,
             anchor: str = "start", bold: bool = False) -> None:
        self.items.append({"shape": "text", "role": role, "x": _r(x), "y": _r(y), "text": text,
                           "size": _r(size), "colour": colour, "anchor": anchor, "bold": bold})


def _r(value: float) -> float:
    return round(float(value), 2)


def _rounded(points) -> list[list[float]]:
    return [[_r(x), _r(y)] for x, y in points]


def _box(x0: float, y0: float, x1: float, y1: float) -> list[tuple[float, float]]:
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def _wall_line(x: float, side: int, y0: float, y1: float, ground: float,
               rough: float = 1.0) -> list[tuple[float, float]]:
    """The wall of the hole from ``y0`` to ``y1``, as rough as a drilled one.

    ``side`` is -1 for the left wall and 1 for the right. The roughness hangs
    on the depth, so two fills that meet share one wall.
    """
    def out(k: int) -> float:
        index = k if side < 0 else k * 7 + 3
        return x + side * _WALL[index % len(_WALL)] * rough

    def at(y: float) -> float:
        t = (y - ground) / _WALL_STEP
        k = int(t // 1)
        return out(k) + (out(k + 1) - out(k)) * (t - k)

    points = [(at(y0), y0)]
    k = int((y0 - ground) / _WALL_STEP // 1) + 1
    while ground + k * _WALL_STEP < y1 - 1e-6:
        if ground + k * _WALL_STEP > y0 + 1e-6:
            points.append((out(k), ground + k * _WALL_STEP))
        k += 1
    points.append((at(y1), y1))
    return points


# ---------------------------------------------------------------- the sheet


def design_sheet(
    design: BoreholeDesign, log: DrillingLog | None = None, *, title: str | None = None,
    header_pairs: Sequence[tuple[str, str]] | None = None, pump_type: str = "",
    pumping_level_m: float | None = None, accent: str = "#155D92", face: float = 1.0,
) -> dict:
    """The sheet as ``{"width", "height", "items"}``.

    ``pumping_level_m`` is the water level the pumping test reached, drawn
    only where a test says so. ``face`` is how much wider than
    :func:`text_width` the page's typeface runs.
    """
    s = _Shapes()
    width, height = SHEET_WIDTH, SHEET_HEIGHT
    depth = float(design.total_depth_m)
    stickup = float(design.stickup_m or 0.0)
    intervals = sorted(log.intervals, key=lambda iv: iv.top_m) if log is not None else []
    bands = [b for b in drawn_bands(intervals) if b.top_m < depth] if intervals else []
    gaps = _unlogged(intervals, depth) if intervals else []
    pump = pump_kind(design, pump_type)
    intake = design.pump_intake_m
    if intake is not None and not 0 < intake <= depth:
        intake = None
    swl = design.static_water_level_m
    if swl is not None and swl >= depth:
        swl = None
    strikes = [w for w in design.water_strikes_m if 0 <= w <= depth]
    fill_pattern, fill_name = ANNULAR_FILLS.get(design.annular_fill, ANNULAR_FILLS["gravel pack"])
    # the hole as drilled, and how far down it the casing goes: a string is
    # not drawn in a hole it does not fit into
    casing_in = float(design.casing_diameter_in)
    sections = [s for s in design.drilled_sections if s[0] < depth] or [
        (0.0, depth, float(design.borehole_diameter_in))]
    narrow = next((s for s in sections if s[2] <= casing_in), None)
    foot_of_string = narrow[0] if narrow else depth
    segments = [
        CasingSegment(seg.top_m, min(seg.bottom_m, foot_of_string), seg.kind)
        for seg in sorted(design.segments, key=lambda seg: seg.top_m) if seg.top_m < foot_of_string]

    # the columns: with a log the formation has its own, and without one the
    # hole and its labels take the room
    if intervals:
        ruler_x, rock_x0, rock_x1, words_x0, words_x1 = 31.0, 37.0, 81.0, 87.0, 165.0
        gutter_x, centre, hole, strip, call_x = 205.0, 263.0, 32.0, 19.0, 325.0
    else:
        ruler_x, rock_x0, rock_x1, words_x0, words_x1 = 31.0, 0.0, 0.0, 0.0, 0.0
        gutter_x, centre, hole, strip, call_x = 116.0, 197.0, 40.0, 34.0, 296.0
    casing, wall = hole * 0.55, 4.2
    inner = casing - wall
    # a narrower hole keeps its share of the annulus, and enough of one to
    # see what is in it
    widest = max(size for _, _, size in sections)

    def half_of(size: float) -> float:
        if size <= casing_in:
            return casing * size / casing_in
        return hole if size == widest else casing + max(
            7.0, (hole - casing) * (size - casing_in) / (widest - casing_in))

    def half_at(d: float) -> float:
        return half_of(next((size for _, base, size in sections if d < base), sections[-1][2]))
    call_width = width - 9.0 - call_x

    # ---------------------------------------------------- the title block
    heading = title or ("As-built borehole record" if design.as_built else "Borehole design")
    room = width - 24.0
    size = 11.5
    while size > 8.0 and text_width(heading, size * face * _BOLD) > room:
        size -= 0.25
    heading_lines = wrap_text(heading, room, size * face * _BOLD)
    y = 8.0
    for line in heading_lines:
        y += size * 1.12
        s.text("title", 12.0, y, line, size, accent, bold=True)
    rule_y = y + 5.5
    s.path("frame", [(4, rule_y), (width - 4, rule_y)], stroke=FRAME, width=0.8)

    pairs = [(str(k), str(v)) for k, v in (header_pairs or []) if str(v).strip()]
    drilled = ", ".join(f'{number(size)}" to {number(base)} m' for _, base, size in sections)
    if len(sections) == 1:
        drilled = f'{number(sections[0][2])}"'
    pairs.append(("Construction", f'{drilled} hole, {number(casing_in)}" {design.casing_material}'))
    # what the drawing is: unless the log records the screens as installed, it
    # says on its own face that it is a design, and whose the screens are
    pairs.append(("Drawing", "as built" if design.as_built
                  else "design, " + phrase("design.by_analyst") if design.placed_by == "analyst"
                  else "design generated from the log" if intervals else "design, before drilling"))
    cell_x = (12.0, 12.0 + (centre - 78.0) / 2)
    cell_w = (centre - 78.0) / 2 - 6.0
    y = rule_y + 4.0
    for i in range(0, len(pairs), 2):
        tallest = 0
        for column, (name, value) in enumerate(pairs[i:i + 2]):
            lines = wrap_text(value, cell_w, 7.0 * face)
            s.text("heading", cell_x[column], y + 6.0, name, 6.3, MUTED)
            for n, line in enumerate(lines):
                s.text("heading", cell_x[column], y + 14.4 + 8.2 * n, line, 7.0, INK)
            tallest = max(tallest, len(lines))
        y += 10.0 + 8.2 * tallest
    note = "" if intervals else "No drilling log: the ground is not drawn."
    if note:
        for line in wrap_text(note, 2 * cell_w + 6.0, 6.6 * face):
            s.text("heading", 12.0, y + 8.0, line, 6.6, MUTED)
            y += 8.0
    headworks = {"handpump": 76.0, "submersible": 52.0}.get(pump, 40.0)
    ground = max(y + 24.0, rule_y + headworks)

    # ------------------------------------------------------------- the key
    fills = [(role, (top, min(base, foot_of_string))) for role, (top, base) in (
        ("grout", design.sanitary_seal), ("backfill", design.backfill), ("pack", design.gravel_pack))]
    seal, back, pack = (span if span[1] > span[0] else (span[0], span[0]) for _, span in fills)
    key = _key_entries((seal, back, pack), bands, segments, fill_pattern, fill_name, swl, strikes,
                       intake if pump else None, pump, pumping_level_m, bool(gaps))
    columns = 3
    rows = (len(key) + columns - 1) // columns
    row_h = 11.4
    foot = 9.5
    key_top = height - 5.0 - foot - rows * row_h - 13.0
    bottom = key_top - 29.0
    if bottom - ground < 230.0:
        # a long header or a long key makes the page longer, never the hole
        # too short to read
        extra = 230.0 - (bottom - ground)
        height += extra
        key_top += extra
        bottom += extra
    per_m = (bottom - ground) / depth
    s.origin = (0.0, ground)

    def fy(d: float) -> float:
        return ground + min(max(d, 0.0), depth) * per_m

    # ----------------------------------------------------- the depth ruler
    major = _step(depth, bottom - ground, 26.0)
    minor = major / 5 if per_m * major / 5 >= 4.5 else major / 2
    s.text("heading", ruler_x + 1.5, ground - 13.0, "Depth", 6.6, SOFT, "end", True)
    s.text("heading", ruler_x + 1.5, ground - 5.5, "(m)", 6.6, SOFT, "end", True)
    k = 0
    while k * minor < depth - 1e-9:
        a, b = k * minor, min((k + 1) * minor, depth)
        s.box("ruler", ruler_x - 2.6, fy(a), ruler_x, fy(b), INK if k % 2 == 0 else "#FFFFFF",
              INK, 0.4)
        k += 1
    k = 0
    while k * major <= depth + 1e-9:
        d = k * major
        if d == depth or (depth - d) * per_m > 8.0:
            s.path("ruler", [(ruler_x - 5.0, fy(d)), (ruler_x - 2.6, fy(d))], stroke=INK, width=0.6)
            s.text("depth", ruler_x - 6.5, fy(d) + 2.4, number(d), 6.8, INK, "end")
        k += 1
    if abs(depth / major - round(depth / major)) > 1e-9:
        s.path("ruler", [(ruler_x - 5.0, bottom), (ruler_x - 2.6, bottom)], stroke=INK, width=0.6)
        s.text("depth", ruler_x - 6.5, bottom + 2.4, number(depth), 6.8, INK, "end", True)

    # ------------------------------------------------- the formation column
    def rock(role: str, x_left, x_right) -> None:
        """The bands between two edges, each edge a function of a depth range."""
        def region(y0: float, y1: float) -> list[tuple[float, float]]:
            return [*x_left(y0, y1), *reversed(x_right(y0, y1))]

        # the grounds first, each reaching a little under the next, so that no
        # light shows through at a joint
        for band in bands:
            y0, y1 = fy(band.top_m), fy(band.bottom_m)
            top_colour, foot_colour = ground_colours(band.symbol.rock, band.symbol.weathered)
            shades = 1 if top_colour == foot_colour else max(2, min(14, int((y1 - y0) / 3)))
            for n in range(shades):
                s.path(role, region(y0 + (y1 - y0) * n / shades, min(y1 + 0.4, bottom)), closed=True,
                       fill=mix(top_colour, foot_colour, n / max(shades - 1, 1)))
        for band in bands:
            if fy(band.bottom_m) > fy(band.top_m):
                s.fill(role, region(fy(band.top_m), fy(band.bottom_m)), band.symbol.rock, ground=False)
        # what has happened to the rock runs on across a change of rock
        for state in ("weathered", "fractured"):
            for top, base in _runs(bands, state):
                y0, y1 = fy(top), fy(base)
                if y1 > y0:
                    s.fill(role, region(y0, y1), state, 0.9, (x_left(y0, y1)[0][0] - 2.0, y0), False)
        for a, b in zip(bands, bands[1:], strict=False):
            if a.symbol.rock != b.symbol.rock and 0 < b.top_m < depth:
                yb = fy(b.top_m)
                left, right = x_left(yb, yb + 1)[0][0], x_right(yb, yb + 1)[0][0]
                s.path("contact", [(left, yb), (right, yb)], stroke=INK, width=0.55)

    def edge(x: float):
        return lambda y0, y1: [(x, y0), (x, y1)]

    if intervals:
        s.text("heading", rock_x0, ground - 5.5, "Formation, in the driller's words", 6.6, SOFT, bold=True)
        for top, base in gaps:
            s.box("unlogged", rock_x0, fy(top), rock_x1, fy(base), COLOURS["unlogged"])
        rock("formation", edge(rock_x0), edge(rock_x1))
        s.box("formation_edge", rock_x0, ground, rock_x1, bottom, None, INK, 0.7)
        # a log of one row a metre says one thing many times: the words stand
        # once, against the metres they are true of
        beds = _word_rows(intervals, gaps, depth)
        for row_top, _, _, _ in beds[1:]:
            if row_top > 0:
                s.path("joint", [(rock_x1, fy(row_top)), (rock_x1 + 3.0, fy(row_top))], stroke=INK, width=0.5)
        words_room = bottom + 4.0 - ground

        def fitted(rows):
            return _fit_blocks([[(words, soft)] for _, _, words, soft in rows], words_x1 - words_x0, face,
                               words_room, 6.8, 4)

        blocks, words_size, whole = fitted(beds)
        # where the words of every bed do not fit, those of some are written
        # whole: the first words of every bed said the same of all of them
        most = int((words_room + 2.6) / (2 * 6.8 * 0.85 * 1.17 + 2.6))
        if not whole and len(beds) > most:
            s.text("note", rock_x0, bottom + 13.0,
                   f"The words of {most} of the {len(beds)} beds logged are written.", 6.3, MUTED)
            beds = _spread_rows(beds, most, depth)
            blocks, words_size, whole = fitted(beds)
        anchors = [(fy(top) + fy(base)) / 2 for top, base, _, _ in beds]
        lead = words_size * 1.16
        for iv_block, anchor, middle in zip(
                blocks, anchors,
                stack_blocks(anchors, [len(b) * lead for b in blocks], 1.6, ground, bottom + 4.0),
                strict=True):
            s.path("leader", [(rock_x1 + 0.8, anchor), (words_x0 - 1.5, middle)],
                   stroke=RULE, width=0.5)
            first = middle - len(iv_block) * lead / 2 + words_size * 0.86
            for n, (line, soft) in enumerate(iv_block):
                s.text("log", words_x0, first + n * lead, line, words_size, MUTED if soft else INK)

    # ------------------------------------------- the ground beside the hole
    left_x, right_x = centre - hole, centre + hole

    def wall_line(side: int, y0: float, y1: float) -> list[tuple[float, float]]:
        """The wall over a stretch of the page, stepped where the bit changed."""
        points: list[tuple[float, float]] = []
        for i, (top, base, size) in enumerate(sections):
            a = y0 if i == 0 else max(y0, fy(top))
            b = y1 if i == len(sections) - 1 else min(y1, fy(base))
            if b > a:
                points.extend(_wall_line(centre + side * half_of(size), side, a, b, ground))
        return points

    def wall_left(y0: float, y1: float) -> list[tuple[float, float]]:
        return wall_line(-1, y0, y1)

    def wall_right(y0: float, y1: float) -> list[tuple[float, float]]:
        return wall_line(1, y0, y1)

    if gaps or not bands:
        for region in ([(left_x - strip, ground), (left_x - strip, bottom), *reversed(wall_left(ground, bottom))],
                       [(right_x + strip, ground), (right_x + strip, bottom), *reversed(wall_right(ground, bottom))]):
            s.path("ground", region, closed=True, fill=COLOURS["unlogged"])
    rock("ground", edge(left_x - strip), wall_left)
    rock("ground", wall_right, edge(right_x + strip))

    # --------------------------------------------------------- the annulus
    # from the wall of the hole to the outside of the casing on either side,
    # and nowhere else: cement was once hatched across the inside
    annulus: list[tuple[str, str | None, tuple[float, float]]] = [
        ("grout", "grout", seal),
        ("backfill", "backfill", back),
        (fill_pattern or "open_annulus", fill_pattern, pack),
    ]
    for role, name, (top, base) in annulus:
        y0, y1 = fy(top), fy(base)
        if y1 - y0 < 0.05:
            continue
        for region in ([*wall_left(y0, y1), (centre - casing, y1), (centre - casing, y0)],
                       [*wall_right(y0, y1), (centre + casing, y1), (centre + casing, y0)]):
            if name:
                s.fill(role, region, name)
            else:
                s.path(role, region, closed=True, fill=COLOURS["void"])
        if top > 0:
            for x0, x1 in ((wall_left(y0, y0 + 1)[0][0], centre - casing),
                           (centre + casing, wall_right(y0, y0 + 1)[0][0])):
                s.path("annulus_joint", [(x0, y0), (x1, y0)], stroke=INK, width=0.5)
    s.path("hole", [*wall_left(ground, bottom), *reversed(wall_right(ground, bottom))],
           stroke=INK, width=1.0)

    # ---------------------------------------------- the inside of the casing
    string_foot = fy(foot_of_string)
    if string_foot > ground:
        s.box("casing_inside", centre - inner, ground, centre + inner, string_foot, "#FFFFFF")
    if swl is not None and fy(swl) < string_foot:
        s.box("water", centre - inner, fy(swl), centre + inner, string_foot, COLOURS["water"])
    if narrow is not None:
        # below the string the hole stands open, and the water fills it
        wet = bottom if swl is None else max(string_foot, fy(swl))
        for role, y0, y1, colour in (("open_hole", string_foot, wet, "#FFFFFF"),
                                     ("open_water", wet, bottom, COLOURS["water"])):
            if y1 - y0 > 0.05:
                s.path(role, [*wall_left(y0, y1), *reversed(wall_right(y0, y1))], closed=True, fill=colour)
    if swl is not None and swl >= 0:
        reach = inner if fy(swl) < string_foot else half_at(swl) - 1.0
        s.path("water_level", [(centre - reach, fy(swl)), (centre + reach, fy(swl))],
               stroke=COLOURS["water_line"], width=0.9)

    # ------------------------------------------------------ the casing string
    for seg in segments:
        y0, y1 = fy(seg.top_m), fy(seg.bottom_m)
        if y1 - y0 < 0.05:
            continue
        tint = {"screen": COLOURS["screen"], "sump": COLOURS["sump"]}.get(seg.kind, COLOURS["casing"])
        for x0 in (centre - casing, centre + inner):
            s.box(seg.kind if seg.kind != "plain" else "casing", x0, y0, x0 + wall, y1, tint,
                  COLOURS["casing_edge"], 0.6)
        if seg.kind == "screen":
            pitch = min(3.1, (y1 - y0) / 3)
            n = int((y1 - y0 - 1.2) / pitch)
            for j in range(n):
                ys = y0 + (y1 - y0 - (n - 1) * pitch) / 2 + j * pitch
                s.path("slot", [(centre - inner + 1.2, ys), (centre + inner - 1.2, ys)],
                       stroke="#7FA6C2", width=0.45)
                for x0 in (centre - casing, centre + inner):
                    s.path("slot", [(x0, ys), (x0 + wall, ys)], stroke=COLOURS["slot"], width=1.15)
    if narrow is None:
        s.path("end_cap", [(centre - casing, bottom - 3.2), (centre + casing, bottom - 3.2),
                           (centre + casing, bottom - 0.6), (centre + casing - 3, bottom + 0.6),
                           (centre - casing + 3, bottom + 0.6), (centre - casing, bottom - 0.6)],
               closed=True, fill=COLOURS["cap"], stroke=COLOURS["casing_edge"], width=0.5)

    # ----------------------------- the headworks, then the main through them
    plinth = _apron(s, centre, ground, hole, casing, wall, inner, strip, pump, rock_x0 or gutter_x - 40.0,
                    bool(intervals), swl is not None and swl < 0)
    if intake is not None and pump:
        _pump_line(s, centre, plinth, fy(intake), pump, bottom)
    elif intake is not None:
        # no pump is drawn where none is in, or where the record does not say
        # which kind: the depth the design recommends is marked instead
        s.path("intake", [(centre - inner, fy(intake)), (centre + inner, fy(intake))],
               stroke=COLOURS["pumping"], width=0.9, dash=(1.2, 1.4))
    if pump == "handpump":
        _handpump(s, centre, plinth)
    else:
        _well_cap(s, centre, plinth, casing, pump)

    # ------------------------------------- the levels and strikes, on the left
    levels: list[tuple[float, list[str], str, str, float]] = []
    if swl is not None and swl < 0:
        # the water stands in the casing above the ground, or runs out of it
        levels.append((ground, [f"SWL {-swl:.2f} m", "above ground"], COLOURS["water_line"], "artesian", hole))
    elif swl is not None:
        levels.append((fy(swl), [f"SWL {swl:.2f} m"], COLOURS["water_line"], "swl", hole))
    if pumping_level_m is not None and 0 < pumping_level_m < depth:
        levels.append((fy(pumping_level_m), ["pumping level", f"{pumping_level_m:.2f} m"],
                       COLOURS["pumping"], "pumping", hole))
    for strike in strikes:
        levels.append((fy(strike), ["water strike", f"{number(strike)} m"], COLOURS["strike"], "strike",
                       half_at(strike)))
    levels.sort(key=lambda item: item[0])
    # they start under the drain, whose outline went through a level near the
    # ground
    centres = stack_blocks([a for a, *_ in levels], [len(t) * 7.4 for _, t, *_ in levels], 2.0,
                           ground + 6.0, bottom)
    for (at, lines, colour, kind, half), middle in zip(levels, centres, strict=True):
        tail, elbow = gutter_x + 1.5, left_x - strip - 1.0
        if kind == "strike":
            wall_x = centre - half
            s.path("strike", [(tail, middle), (elbow, at), (wall_x - 4.5, at)], stroke="#FFFFFF", width=2.2)
            s.path("strike", [(tail, middle), (elbow, at), (wall_x - 4.5, at)], stroke=colour, width=1.1)
            s.path("strike", [(wall_x + 0.6, at), (wall_x - 6.0, at - 2.7), (wall_x - 6.0, at + 2.7)],
                   closed=True, fill=colour, stroke="#FFFFFF", width=0.4)
        elif kind != "artesian":
            s.path(kind, [(tail, middle), (elbow, at), (centre - inner, at)], stroke="#FFFFFF", width=1.8)
            s.path(kind, [(tail, middle), (elbow, at), (centre - inner, at)], stroke=colour, width=0.8,
                   dash=(3.0, 1.8))
            if kind == "pumping":
                s.path(kind, [(centre - inner, at), (centre + inner, at)], stroke=colour, width=0.9,
                       dash=(3.0, 1.8))
            _level_mark(s, kind, centre - inner + 4.9, at, colour)
        for n, line in enumerate(lines):
            s.text("level", gutter_x, middle - len(lines) * 3.7 + 5.8 + n * 7.4, line, 6.5, colour, "end")

    # --------------------------------------------- the callouts, on the right
    calls = _callouts(design, (seal, back, pack), segments, sections, narrow, fill_name, intake, pump,
                      pump_type, ground, fy, half_at, centre, casing, hole, strip, stickup, depth)
    top_limit = rule_y + 5.0
    blocks, call_size, _ = _fit_blocks([c["lines"] for c in calls], call_width, face,
                                       bottom + 3.0 - top_limit, 6.9, 3)
    lead = call_size * 1.17
    middles = stack_blocks([c["y"] for c in calls], [len(b) * lead for b in blocks], 2.6,
                           top_limit, bottom + 3.0)
    for call, block, middle in zip(calls, blocks, middles, strict=True):
        line = [(call["x"], call["y"]), (max(right_x + strip + 2.0, call["x"] + 1.0), call["y"]),
                (call_x - 2.5, middle)]
        s.path("leader", line, stroke="#FFFFFF", width=1.7)
        s.path("leader", line, stroke=COLOURS["leader"], width=0.55)
        s.circle("leader", call["x"], call["y"], 1.05, COLOURS["leader"], "#FFFFFF", 0.4)
        first = middle - len(block) * lead / 2 + call_size * 0.86
        for n, (text, soft) in enumerate(block):
            s.text("label", call_x, first + n * lead, text, call_size,
                   MUTED if soft else call["colour"])

    # -------------------------------------------------- the diameters, below
    last = sections[-1]
    dimensions = [(casing, f'{number(casing_in)}" {design.casing_material} casing')] if segments else []
    dimensions.append((half_of(last[2]), f'{number(last[2])}" hole'
                       + (f" from {number(last[0])} m" if len(sections) > 1 else "")))
    for row, (half, text) in enumerate(dimensions):
        yd = bottom + 9.0 + row * 9.5
        for side in (-1, 1):
            x = centre + side * half
            s.path("dimension", [(x, bottom + 2.4), (x, yd + 2.4)], stroke=SOFT, width=0.4)
            s.path("dimension", [(x, yd), (x - side * 4.0, yd - 1.5), (x - side * 4.0, yd + 1.5)],
                   closed=True, fill=SOFT)
        s.path("dimension", [(centre - half + 3.0, yd), (centre + half - 3.0, yd)], stroke=SOFT, width=0.5)
        s.text("dimension", centre + hole + 6.0, yd + 2.3, text, 6.6, SOFT)

    # --------------------------------------------------------------- the key
    s.path("frame", [(4, key_top), (width - 4, key_top)], stroke=FRAME, width=0.8)
    s.text("key", 12.0, key_top + 9.5, "Key", 7.0, INK, bold=True)
    column_w = (width - 20.0) / columns
    for i, (label, kind, value) in enumerate(key):
        x = 12.0 + (i // rows) * column_w
        yk = key_top + 14.0 + (i % rows) * row_h
        _key_swatch(s, kind, value, x, yk, 17.0, 8.4)
        s.text("key", x + 21.5, yk + 6.6, label, 6.6, SOFT)
    s.text("note", 12.0, height - 8.0,
           "Depths are metres below ground level, to scale. Widths and headworks are not to scale.",
           6.3, MUTED)
    s.box("frame", 4.0, 4.0, width - 4.0, height - 4.0, None, FRAME, 1.0)
    return {"width": _r(width), "height": _r(height), "ground": _r(ground), "items": s.items}


# ------------------------------------------------------------ parts of it


def _unlogged(intervals: Sequence[LithologyInterval], depth: float) -> list[tuple[float, float]]:
    """The depths of the hole that no row of the log covers."""
    gaps: list[tuple[float, float]] = []
    reached = 0.0
    for iv in intervals:
        if min(iv.top_m, depth) - reached > 0.05:
            gaps.append((reached, float(min(iv.top_m, depth))))
        reached = max(reached, float(iv.bottom_m))
    if depth - reached > 0.05:
        gaps.append((reached, depth))
    return gaps


def _word_rows(intervals: Sequence[LithologyInterval], gaps: Sequence[tuple[float, float]],
               depth: float) -> list[tuple[float, float, str, bool]]:
    """What is written beside the column: ``(top, bottom, words, soft)``.

    Neighbouring rows with the same words are one, and a stretch with no row
    says so.
    """
    rows: list[tuple[float, float, str, bool]] = []
    entries = [(float(iv.top_m), float(iv.bottom_m), " ".join(str(iv.description or "").split()), False)
               for iv in intervals if iv.top_m < depth]
    entries.extend((top, base, "not logged", True) for top, base in gaps)
    for top, base, words, soft in sorted(entries, key=lambda row: row[0]):
        last = rows[-1] if rows else None
        if last and last[2].lower() == words.lower() and abs(last[1] - top) < 1e-9:
            rows[-1] = (last[0], base, last[2], soft)
        else:
            rows.append((top, base, words, soft))
    return rows


def _spread_rows(rows: list[tuple[float, float, str, bool]], most: int, depth: float,
                 ) -> list[tuple[float, float, str, bool]]:
    """``most`` of the rows, spread down the hole: where a page has no room
    for every row, words at even steps say more than the first ones do. The
    thickest of the others take what room is left."""
    kept: set[int] = set()
    for k in range(most):
        at = depth * (k + 0.5) / most
        for i, (top, base, _, _) in enumerate(rows):
            if top <= at < base:
                kept.add(i)
                break
    for i in sorted(range(len(rows)), key=lambda i: (rows[i][0] - rows[i][1], i)):
        if len(kept) >= most:
            break
        kept.add(i)
    return [rows[i] for i in sorted(kept)]


def _runs(bands: Sequence[DrawnBand], state: str) -> list[tuple[float, float]]:
    """The depths over which the rock is in a state, whatever the rock."""
    runs: list[tuple[float, float]] = []
    for band in bands:
        if not getattr(band.symbol, state):
            continue
        if runs and abs(runs[-1][1] - band.top_m) < 1e-9:
            runs[-1] = (runs[-1][0], band.bottom_m)
        else:
            runs.append((band.top_m, band.bottom_m))
    return runs


def _fit_blocks(entries, max_width: float, face: float, room: float, size: float,
                most: int) -> tuple[list[list[tuple[str, bool]]], float, bool]:
    """Blocks of wrapped lines that fit ``room``, the size they are set in,
    and whether every word is there.

    An entry is a list of ``(text, soft)``. Where they are too many the type
    is made smaller, and only then are lines left out, which an ellipsis
    says.
    """
    blocks: list[list[tuple[str, bool]]] = []
    for keep in range(most, 0, -1):
        for factor in (1.0, 0.95, 0.9, 0.85, 0.8):
            set_in = size * factor
            blocks, whole = [], True
            for entry in entries:
                block: list[tuple[str, bool]] = []
                for text, soft in entry:
                    lines = wrap_text(text, max_width, set_in * face)
                    whole = whole and len(lines) <= keep
                    block.extend((line, soft) for line in shorten_lines(lines, keep, max_width, set_in * face))
                blocks.append(block)
            total = sum(len(b) for b in blocks) * set_in * 1.17 + 2.6 * max(len(blocks) - 1, 0)
            if total <= room:
                return blocks, set_in, whole
    return blocks, size * 0.8, False


def _level_mark(s: _Shapes, role: str, x: float, y: float, colour: str) -> None:
    """The water level sign: a triangle standing on its point, lines below."""
    s.path(role, [(x, y - 0.4), (x - 3.2, y - 5.6), (x + 3.2, y - 5.6)], closed=True,
           fill="#FFFFFF" if role == "pumping" else colour, stroke=colour, width=0.7)
    s.path(role, [(x - 2.1, y + 1.9), (x + 2.1, y + 1.9)], stroke=colour, width=0.7)
    s.path(role, [(x - 1.0, y + 3.5), (x + 1.0, y + 3.5)], stroke=colour, width=0.7)


def _pump_line(s: _Shapes, x: float, top: float, y: float, pump: str, bottom: float) -> None:
    """The rising main from the headworks at ``top`` down to the pump at ``y``."""
    if pump == "submersible":
        body_top, body_base = y - 13.0, min(y + 13.0, bottom - 4.5)
        s.box("rising_main", x - 2.6, top, x + 2.6, body_top, COLOURS["steel"], COLOURS["steel_dark"], 0.6)
        s.path("cable", [(x + 4.4, top), (x + 4.4, body_top + 3.0)], stroke=COLOURS["rod"], width=0.8)
        s.box("pump", x - 5.6, body_top, x + 5.6, body_base, COLOURS["pump_body"], INK, 0.6)
        s.box("pump", x - 3.6, body_top - 3.0, x + 3.6, body_top, COLOURS["steel_dark"], INK, 0.5)
        s.box("pump", x - 5.6, y - 2.4, x + 5.6, y + 2.4, COLOURS["steel"], INK, 0.5)
        for dy in (-1.2, 0.0, 1.2):
            s.path("pump", [(x - 4.4, y + dy), (x + 4.4, y + dy)], stroke=INK, width=0.45)
        return
    cylinder = y - 17.0
    s.box("rising_main", x - 2.8, top, x + 2.8, cylinder, COLOURS["steel"], COLOURS["steel_dark"], 0.6)
    s.path("rod", [(x, top), (x, cylinder + 6.0)], stroke=COLOURS["rod"], width=0.9)
    s.box("pump", x - 5.0, cylinder, x + 5.0, y - 3.6, COLOURS["cylinder"], INK, 0.6)
    s.path("rod", [(x, cylinder), (x, cylinder + 6.0)], stroke=COLOURS["rod"], width=0.9)
    s.box("pump", x - 3.8, cylinder + 5.4, x + 3.8, cylinder + 8.0, COLOURS["rod"])
    s.box("pump", x - 6.0, cylinder - 1.4, x + 6.0, cylinder + 0.8, COLOURS["pump_body"], INK, 0.4)
    s.box("pump", x - 6.0, y - 4.6, x + 6.0, y - 2.8, COLOURS["pump_body"], INK, 0.4)
    s.box("pump", x - 3.4, y - 2.8, x + 3.4, y + 1.2, COLOURS["steel"], INK, 0.45)
    for dx in (-1.7, 0.0, 1.7):
        s.path("pump", [(x + dx, y - 2.2), (x + dx, y + 0.7)], stroke=INK, width=0.45)


def _apron(s: _Shapes, x: float, g: float, hole: float, casing: float, wall: float, inner: float,
           strip: float, pump: str, grass_from: float, logged: bool, artesian: bool) -> float:
    """The ground, the apron and its drain, and the casing standing in the plinth.

    Returns where the pump or the cap goes on.
    """
    half = hole + strip + 7.0
    left, right = x - half, x + half
    # the soil line, with grass where the ground is not covered
    spans = [(grass_from, left - 24.0), (right, right + 2.0)] if logged else [(grass_from, left - 24.0)]
    for a, b in spans:
        if b - a < 4.0:
            continue
        s.path("ground_line", [(a, g), (b, g)], stroke=COLOURS["soil"], width=1.4)
        n = int((b - a) / 7.0)
        for k in range(n):
            gx = a + 3.0 + k * 7.0 + (k * 5 % 3) * 0.7
            tall = 2.6 + (k * 7 % 4) * 0.45
            for dx in (-1.5, 0.0, 1.4):
                s.path("grass", [(gx, g - 0.5), (gx + dx * 0.45, g - tall * 0.6), (gx + dx, g - tall)],
                       stroke=COLOURS["grass"], width=0.55)
    # the drain, falling away from the slab
    s.fill("apron", [(left + 0.5, g - 2.4), (left - 3.0, g - 1.6), (left - 3.6, g + 1.2), (left - 20.0, g + 1.9),
                     (left - 20.6, g - 0.9), (left - 23.4, g - 0.9), (left - 23.0, g + 4.6), (left + 0.5, g + 3.4)],
           "concrete", 0.6)
    s.path("apron", [(left + 0.5, g - 2.4), (left - 3.0, g - 1.6), (left - 3.6, g + 1.2), (left - 20.0, g + 1.9),
                     (left - 20.6, g - 0.9), (left - 23.4, g - 0.9), (left - 23.0, g + 4.6), (left + 0.5, g + 3.4)],
           closed=True, stroke=FRAME, width=0.5)
    # the slab: a raised rim, and a fall from the plinth to the drain
    slab = [(left, g + 3.4), (left, g - 3.0), (x - 27.0, g - 5.6), (x + 27.0, g - 5.6), (right - 3.6, g - 4.2),
            (right - 3.6, g - 6.6), (right, g - 6.6), (right, g + 3.4)]
    s.fill("apron", slab, "concrete", 0.6)
    s.path("apron", slab, closed=True, stroke=FRAME, width=0.7)
    # the casing comes up through the plinth
    plinth_top = g - 18.0 if pump == "handpump" else g - 11.0
    plinth = [(x - 28.0, g - 5.6), (x - 24.0, plinth_top), (x + 24.0, plinth_top), (x + 28.0, g - 5.6)]
    s.fill("plinth", plinth, "concrete", 0.6)
    s.path("plinth", plinth, closed=True, stroke=FRAME, width=0.7)
    casing_top = plinth_top + 3.0 if pump == "handpump" else plinth_top - 9.0
    s.box("casing_inside", x - inner, casing_top, x + inner, g, COLOURS["water"] if artesian else "#FFFFFF")
    for x0 in (x - casing, x + inner):
        s.box("casing", x0, casing_top, x0 + wall, g, COLOURS["casing"], COLOURS["casing_edge"], 0.6)
    return plinth_top if pump == "handpump" else casing_top


def _well_cap(s: _Shapes, x: float, cap: float, casing: float, pump: str) -> None:
    """A casing closed with a cap, and the main leaving it where a pump is in."""
    s.box("well_cap", x - casing - 2.6, cap - 3.0, x + casing + 2.6, cap + 1.2, COLOURS["cap"], INK, 0.5)
    if pump != "submersible":
        return
    # the main turns over the cap and leaves through a gate valve
    bend = [(x - 2.6, cap - 3.0), (x - 2.6, cap - 12.0), (x - 1.0, cap - 14.8), (x + 2.0, cap - 16.0),
            (x + 40.0, cap - 16.0), (x + 40.0, cap - 10.8), (x + 4.2, cap - 10.8), (x + 2.6, cap - 9.2),
            (x + 2.6, cap - 3.0)]
    s.path("rising_main", bend, closed=True, fill=COLOURS["steel"], stroke=COLOURS["rod"], width=0.6)
    s.path("valve", [(x + 18.0, cap - 17.6), (x + 28.0, cap - 9.2), (x + 28.0, cap - 17.6), (x + 18.0, cap - 9.2)],
           closed=True, fill=COLOURS["steel_dark"], stroke=INK, width=0.5)
    s.path("valve", [(x + 23.0, cap - 13.4), (x + 23.0, cap - 21.0)], stroke=INK, width=0.9)
    s.path("valve", [(x + 18.6, cap - 21.0), (x + 27.4, cap - 21.0)], stroke=INK, width=1.4)
    s.path("cable", [(x + 4.4, cap - 3.0), (x + 7.0, cap - 6.6), (x + 14.0, cap - 7.2)],
           stroke=COLOURS["rod"], width=0.8)


def _handpump(s: _Shapes, x: float, base: float) -> None:
    """A deep-well handpump: stand, water tank with its spout, head, handle."""
    light, dark = COLOURS["steel"], COLOURS["steel_dark"]
    s.box("handpump", x - 15.0, base - 2.0, x + 15.0, base, dark, INK, 0.5)
    for side in (-1, 1):
        s.path("handpump", [(x + side * 6.0, base - 9.5), (x + side * 12.0, base - 2.0), (x + side * 6.0, base - 2.0)],
               closed=True, fill=dark, stroke=INK, width=0.45)
        s.circle("handpump", x + side * 12.8, base - 2.6, 0.8, INK)
    s.box("handpump", x - 6.0, base - 11.5, x + 6.0, base - 2.0, light, INK, 0.6)
    s.box("handpump", x - 9.0, base - 13.4, x + 9.0, base - 11.5, dark, INK, 0.5)
    # the spout, turned down over the bucket
    s.path("handpump", [(x - 7.0, base - 21.6), (x - 17.0, base - 21.6), (x - 20.4, base - 20.6),
                        (x - 22.6, base - 18.0), (x - 23.0, base - 13.0), (x - 19.4, base - 13.0),
                        (x - 19.0, base - 16.4), (x - 17.6, base - 17.8), (x - 15.6, base - 18.2),
                        (x - 7.0, base - 18.2)],
           closed=True, fill=light, stroke=INK, width=0.6)
    s.box("handpump", x - 7.6, base - 25.4, x + 7.6, base - 13.4, light, INK, 0.6)
    s.box("handpump", x - 9.6, base - 27.2, x + 9.6, base - 25.4, dark, INK, 0.5)
    # the handle runs through the head on its axle and ends in a grip
    s.path("handpump", [(x - 4.0, base - 38.4), (x + 10.0, base - 36.8), (x + 56.0, base - 27.0),
                        (x + 55.4, base - 24.4), (x + 9.4, base - 33.4), (x - 4.0, base - 35.0)],
           closed=True, fill=dark, stroke=INK, width=0.5)
    s.path("handpump", [(x + 56.6, base - 30.0), (x + 54.8, base - 21.4)], stroke=INK, width=2.4)
    s.path("handpump", [(x - 8.2, base - 27.2), (x - 8.2, base - 41.4), (x - 5.6, base - 44.4), (x + 7.0, base - 44.4),
                        (x + 9.6, base - 41.4), (x + 9.6, base - 27.2)],
           closed=True, fill=light, stroke=INK, width=0.7)
    s.path("handpump", [(x - 5.6, base - 41.0), (x + 4.4, base - 41.0), (x + 4.4, base - 30.0), (x - 5.6, base - 30.0)],
           closed=True, stroke=dark, width=0.6)
    s.circle("handpump", x + 7.0, base - 35.0, 1.7, dark, INK, 0.5)


def _callouts(design, fills, segments, sections, narrow, fill_name, intake, pump, pump_type, ground, fy,
              half_at, x, casing, hole, strip, stickup, depth) -> list[dict]:
    """What is written on the right, each with the point it names."""
    calls: list[dict] = []

    def add(y: float, at: float, *lines, colour: str = INK) -> None:
        calls.append({"y": y, "x": at, "lines": [(t, soft) for t, soft in lines if t],
                      "colour": colour})

    def span(top: float, base: float) -> str:
        return f"{number(top)}-{number(base)} m"

    def gap(d: float) -> float:
        return x + (casing + half_at(d)) / 2

    named = " ".join(str(pump_type or "").split())
    if pump == "handpump":
        add(ground - 57.0, x + 9.0, ("handpump", False),
            (named if re.sub(r"[\s-]", "", named.lower()) != "handpump" else "", True))
    elif pump == "submersible":
        add(ground - 33.4, x + 38.0, ("rising main to the tank", False))
    elif named:
        add(ground - 21.6, x + casing, ("casing capped", False), (f"pump on record: {named}", True))
    if stickup > 0:
        add(ground - (12.0 if pump == "handpump" else 17.0), x + casing - 1.6,
            (f"casing stick-up {number(stickup)} m", False))
    add(ground - 3.0, x + hole + strip - 4.0, ("concrete apron, drained", False))
    seal, back, pack = fills
    if seal[1] > seal[0]:
        # above the middle, where the casing inside it is named
        at = seal[0] + 0.38 * (seal[1] - seal[0])
        add(fy(at), gap(at), (f"cement grout 0-{number(seal[1])} m", False))
    # the fill can reach the seal, which left "backfill 20-20 m" on the
    # drawing
    if back[1] > back[0]:
        add((fy(back[0]) + fy(back[1])) / 2, gap((back[0] + back[1]) / 2), (f"backfill {span(*back)}", False))
    if pack[1] > pack[0]:
        at = _clear_of_screens(pack, segments)
        add(fy(at), gap(at),
            (f"{fill_name} {span(pack[0], min(pack[1], depth))}", False),
            (design.annular_fill_material if design.annular_fill != "none" else "", True))
    for (_, base, size), (_, _, below) in zip(sections, sections[1:], strict=False):
        add(fy(base), x + min(half_at(base - 1e-6), half_at(base)) + 1.2,
            (f'{number(size)}" hole to {number(base)} m, {number(below)}" below', False))
    if narrow is not None:
        words = (f'the {number(design.casing_diameter_in)}" casing does not go into the '
                 f'{number(narrow[2])}" hole: the string designed here is not drawn')
        add((fy(narrow[0]) + fy(depth)) / 2, x, (words, False), colour=COLOURS["warning"])
    for seg in segments:
        middle = (fy(seg.top_m) + fy(seg.bottom_m)) / 2
        if seg.kind == "screen":
            slot = f"{number(design.screen_slot_mm)} mm slots" if design.screen_slot_mm else ""
            add(middle, x + casing - 1.6, (f"screen {span(seg.top_m, seg.bottom_m)}", False), (slot, True))
        elif seg.kind == "sump":
            text = f"sump (sediment trap) {span(seg.top_m, seg.bottom_m)}, bottom plug at {number(depth)} m"
            add(middle, x + casing - 1.6, (text, False))
        else:
            add(middle, x + casing - 1.6, (f"plain casing {span(seg.top_m, seg.bottom_m)}", False))
    if narrow is None and not any(seg.kind == "sump" for seg in segments):
        add(fy(depth) - 1.4, x + casing - 1.6, (f"bottom plug at {number(depth)} m", False))
    if intake is not None:
        # the intake is the recommended one or the analyst's: an as-built record
        # carries the screens the crew set, but no record of a pump
        at = (phrase("design.intake_analyst", intake=number(intake)) if design.pump_intake_by == "analyst"
              else f"pump intake {number(intake)} m (recommended)")
        add(fy(intake), x + 3.4, (at, False),
            (named if pump == "submersible" else "", True), colour=COLOURS["pumping"])
    order = sorted(range(len(calls)), key=lambda i: (calls[i]["y"], i))
    return [calls[i] for i in order]


def _clear_of_screens(pack, segments) -> float:
    """The depth on the pack to point at: its longest stretch beside plain
    casing."""
    best = (0.0, (pack[0] + pack[1]) / 2)
    for seg in segments:
        if seg.kind == "plain":
            top, base = max(seg.top_m, pack[0]), min(seg.bottom_m, pack[1])
            if base - top > best[0] + 1e-9:
                # a third of the way down: the casing's own label is at half
                best = (base - top, top + (base - top) / 3)
    return best[1]


def _key_entries(fills, bands, segments, fill_pattern, fill_name, swl, strikes, intake, pump,
                 pumping_level_m, unlogged) -> list[tuple[str, str, str]]:
    """The key: only what is on the sheet, each once."""
    seal, back, pack = fills
    key: list[tuple[str, str, str]] = []
    if seal[1] > seal[0]:
        key.append((pattern("grout").label, "pattern", "grout"))
    if back[1] > back[0]:
        key.append((pattern("backfill").label, "pattern", "backfill"))
    if pack[1] > pack[0]:
        key.append((fill_name, "pattern" if fill_pattern else "colour", fill_pattern or COLOURS["void"]))
    kinds = [seg.kind for seg in segments]
    for kind, label in (("plain", "plain casing"), ("screen", "slotted screen"),
                        ("sump", "sump and end cap")):
        if kind in kinds:
            key.append((label, "string", kind))
    if intake is not None:
        key.append(("rising main and pump" if pump == "submersible" else "rising main, rods, cylinder",
                    "pump", pump))
    if swl is not None:
        key.append(("water in the casing", "colour", COLOURS["water"]))
        if swl >= 0:
            key.append(("static water level (SWL)", "level", "swl"))
    if pumping_level_m is not None:
        key.append(("pumping level", "level", "pumping"))
    if strikes:
        key.append(("water strike", "strike", ""))
    rocks: list[str] = []
    for band in bands:
        if band.symbol.rock not in rocks:
            rocks.append(band.symbol.rock)
    key.extend((pattern(rock).label, "pattern", rock) for rock in rocks)
    if any(band.symbol.weathered for band in bands):
        key.append((pattern("weathered").label, "state", "weathered"))
    if any(band.symbol.fractured for band in bands):
        key.append((pattern("fractured").label, "state", "fractured"))
    if unlogged:
        key.append(("not logged", "colour", COLOURS["unlogged"]))
    return key


def _key_swatch(s: _Shapes, kind: str, value: str, x: float, y: float, w: float, h: float) -> None:
    if kind in ("pattern", "state"):
        if kind == "state":
            s.box("key_swatch", x, y, x + w, y + h, "#FFFFFF")
        s.fill("key_swatch", _box(x, y, x + w, y + h), value, 0.8)
        s.box("key_swatch", x, y, x + w, y + h, None, INK, 0.5)
    elif kind == "colour":
        s.box("key_swatch", x, y, x + w, y + h, value, INK, 0.5)
    elif kind == "string":
        tint = {"screen": COLOURS["screen"], "sump": COLOURS["sump"]}.get(value, COLOURS["casing"])
        for x0 in (x + 3.5, x + w - 6.5):
            s.box("key_swatch", x0, y, x0 + 3.0, y + h, tint, COLOURS["casing_edge"], 0.5)
            if value == "screen":
                for k in range(3):
                    s.path("key_swatch", [(x0, y + 1.7 + 2.5 * k), (x0 + 3.0, y + 1.7 + 2.5 * k)],
                           stroke=COLOURS["slot"], width=1.0)
        if value == "sump":
            s.box("key_swatch", x + 3.5, y + h - 2.2, x + w - 3.5, y + h, COLOURS["cap"])
    elif kind == "level":
        colour = COLOURS["pumping"] if value == "pumping" else COLOURS["water_line"]
        _level_mark(s, "key_swatch", x + w / 2, y + 5.4, colour)
    elif kind == "strike":
        s.path("key_swatch", [(x + 1.0, y + h / 2), (x + w - 5.0, y + h / 2)], stroke=COLOURS["strike"], width=1.1)
        s.path("key_swatch", [(x + w - 0.5, y + h / 2), (x + w - 6.5, y + h / 2 - 2.6), (x + w - 6.5, y + h / 2 + 2.6)],
               closed=True, fill=COLOURS["strike"])
    elif kind == "pump":
        middle = y + h / 2
        s.box("key_swatch", x, middle - 1.6, x + 8.0, middle + 1.6, COLOURS["steel"], COLOURS["steel_dark"], 0.5)
        body = COLOURS["pump_body"] if value == "submersible" else COLOURS["cylinder"]
        s.box("key_swatch", x + 8.0, middle - 3.0, x + w, middle + 3.0, body, INK, 0.5)
