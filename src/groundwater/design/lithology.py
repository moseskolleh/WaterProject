"""One reading of the driller's words, shared by every drawing.

The borehole drawing, the browser drawing and the Depth Spine each kept
their own table of lithology keywords, so the same log was "clay" on one
figure, "clay and saprolite" on another and "fresh basement" on a third
for an interval the driller had called slightly weathered granite. This
module is the one table. A description is matched against the classes in
order and the first match wins, except that a fracture zone named with a
depth range inside a longer interval ("Light colour granite, fracture zone
49-52 m") is a band of its own: the range is the fracture zone, the rest
of the interval is the rock it is in, and the drawing used to hatch the
whole five metres.

What a description says is not there, and what it mentions only in passing,
names no ground: "Fresh granite, no fractures" was drawn as fractured granite
and screened, and "Fresh granite, joints filled with clay" was clay. Rock that
is named before any clay or sand decides, too: "Sandstone, hard" was sand.
The words that say so are the "reading" of ``data/lithology_patterns.json``,
which both engines read.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, replace
from functools import cache

from ..ingestion.common import normalise_dashes
from ..models import LithologyInterval
from .patterns import pattern, pattern_table

_RANGE = r"(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*m\b"

#: "fracture zone", "fractured", "fractures": the words that name a fracture.
#: The depths they name are read from the rest of the clause.
FRACTURE_PHRASE_RE = re.compile(r"\bfracture[ds]?\b(?:\s+zones?\b)?", re.IGNORECASE)

#: Any depth range written into a description.
ANY_RANGE_RE = re.compile(_RANGE, re.IGNORECASE)

# One depth range in a fracture clause: "49-52 m", "49 m to 52 m", "between
# 49 and 52 m", "49-52 metres", or "49-52" with the unit left off. A range
# followed by another unit ("2-3 mm", "1-2 per metre") is an aperture or a
# count, not depths, and is not read.
_NUMBER = r"(\d+(?:\.\d+)?)"
_METRES = r"(?:metres?|meters?|mtrs?|m)\b"
_DEPTH_RANGE_RE = re.compile(
    r"(?:between\s+" + _NUMBER + r"\s*(?:" + _METRES + r")?\s*(?:and|-|to)\s*" + _NUMBER
    + r"|" + _NUMBER + r"\s*(?:" + _METRES + r")?\s*(?:-|to)\s*" + _NUMBER + r")"
    + r"(?:\s*" + _METRES + r")?"
    + r"(?!\s*(?:mm|cm|%|in\b|inch|\"|ft\b|feet|per\b|/|x\b|\d|m\s*/))",
    re.IGNORECASE,
)

# Where a fracture clause ends: a semicolon, a bracket, a line break, a full
# stop that is not a decimal point, or a comma that does not lead straight on
# to another range ("fractured zones 49-52 m, 55-56 m" is one clause,
# "fractured, quartz vein at 52-53 m" is two).
_CLAUSE_END_RE = re.compile(r"[;()\n]|\.(?!\d)|,(?!\s*(?:and\s+|&\s*)?\d)")

# "at" or "from" before the first range belongs to the fracture phrase, so it
# goes with it when the zone is taken out of the description.
_RANGE_LEAD_RE = re.compile(r"\s*\b(?:at|from)\s*$", re.IGNORECASE)

#: How far outside the row it is written on a named zone may lie and still be
#: read as a depth. The driller logs "fracture zone 60-62 m" against the
#: 55-60 m row he was drilling when he saw it; a "range" tens of metres from
#: its row is something else (a count, a date), and the row is screened
#: instead.
NAMED_ZONE_REACH_M = 5.0


@dataclass(frozen=True)
class LithologyClass:
    key: str
    label: str
    colour: str
    hatch: str


#: In matching order. The regexes are applied to the lowercased description.
LITHOLOGY_CLASSES: tuple[tuple[LithologyClass, re.Pattern], ...] = tuple(
    (LithologyClass(key, label, colour, hatch), re.compile(pattern))
    for key, label, colour, hatch, pattern in (
        ("fracture", "Fracture zone", "#9FB6CD", "xx", r"fracture|fissure"),
        ("topsoil", "Topsoil", "#8B5A2B", "", r"topsoil|top soil"),
        ("laterite", "Laterite", "#C4703E", "", r"laterit|duricrust"),
        ("saprolite", "Saprolite", "#D2B48C", "..", r"saprolit|regolith"),
        ("clay", "Clay", "#B8860B", "--", r"\bclay"),
        ("sand", "Sand and gravel", "#E8D8A0", "..", r"\bsand|gravel"),
        ("weathered", "Weathered rock", "#A98F63", "//", r"weather|\bdecompos"),
        ("sedimentary", "Sedimentary rock", "#CDBB8C", "..",
         r"sandstone|siltstone|mudstone|claystone|\bshale|limestone|\bdolomit|sedimentary"),
        ("basement", "Basement rock", "#A9A9A9", "++",
         (r"granit|granodiorite|gneiss|migmatite|schist|phyllite|doler|gabbro|diabase|norite"
          r"|basalt|andesite|volcanic|\blava|\btuff|quartzite|amphibolite|pegmatite"
          r"|basement|bedrock|\brock\b|fresh")),
    )
)

OTHER = LithologyClass("other", "Other material", "#CCCCCC", "")

#: Words that make an interval clayey ground: a seepage in it is cased and
#: grouted off, not screened, whatever the strike column says.
CLAYEY_RE = re.compile(r"\bclay(?!stone)|laterit|topsoil|top soil")


@cache
def _reading(name: str) -> re.Pattern:
    """A rule of the shared table on how the driller's words are read."""
    return re.compile(pattern_table()["reading"][name], re.IGNORECASE)


def affirmed(description: str) -> str:
    """The words of a description, in lower case, less what they deny.

    "Fresh granite, no fractures" says "fresh granite". The designer reads
    what is worth screening from this, and every drawing its symbol.
    """
    return _reading("denied").sub(" ", (description or "").lower())


def _ground_words(description: str) -> str:
    """What is left once the mentions in passing are out as well: the clay in
    a joint, the size of the cuttings, a trace of sand."""
    return _reading("in_passing").sub(" ", affirmed(description))


def _names_rock(text: str) -> bool:
    """Whether the ground is a rock the words name, and not loose ground.

    The noun that comes first decides: "Granite with clay" is granite and
    "Clay with granite" is clay. "Clayey" and "sandy" are no nouns, and a
    boulder of rock in something else is not the ground.
    """
    whole = _reading("pieces").sub(" ", text)
    rock = _reading("rock").search(whole)
    loose = _reading("loose").search(whole)
    return rock is not None and (loose is None or rock.start() < loose.start())


def _class_of(text: str) -> LithologyClass:
    rock = _names_rock(text)
    for klass, words in LITHOLOGY_CLASSES:
        if rock and klass.key in ("clay", "sand"):
            continue
        if words.search(text):
            return klass
    return OTHER


def lithology_class(description: str) -> LithologyClass:
    """The class of a description as a whole."""
    return _class_of(_ground_words(description))


def is_clayey(description: str) -> bool:
    """Whether the interval is clayey ground, which clay in a joint is not."""
    return bool(CLAYEY_RE.search(_ground_words(description)))


@dataclass(frozen=True)
class FractureReading:
    """What a description says about named fracture zones.

    ``ranges`` are the zones read, in metres. ``unread`` is true when a
    fracture phrase names depths that could not be read as a zone near the
    row ("fractures at 49 and 52 m"), so the caller treats the whole logged
    interval as the target as well. ``cuts`` are the spans of the
    (dash-normalised) text that name the zones read, for taking them out.
    """

    ranges: list[tuple[float, float]]
    unread: bool
    cuts: list[tuple[int, int]]
    text: str


def read_fractures(
    description: str, top_m: float | None = None, bottom_m: float | None = None,
) -> FractureReading:
    """Read every depth range a fracture phrase names, to the end of its clause.

    Only the first range right after the phrase used to be read, so
    "fractures at 30-31 m and 33-34 m" left 33-34 m behind plain casing,
    and "between 49 and 52 m", "49 m to 52 m", "49-52 metres", "49-52" and
    an em dash all read as nothing, which screened the whole logged row.
    Given the row (``top_m``, ``bottom_m``), a range further than
    :data:`NAMED_ZONE_REACH_M` from it is not taken as a depth.
    """
    text = normalise_dashes(description or "")
    ranges: list[tuple[float, float]] = []
    cuts: list[tuple[int, int]] = []
    unread = False
    # "no fractures 40-50 m" names none
    denied = [m.span() for m in _reading("denied").finditer(text)]
    phrases = [m for m in FRACTURE_PHRASE_RE.finditer(text)
               if not any(a <= m.start() < b for a, b in denied)]
    for i, phrase in enumerate(phrases):
        limit = phrases[i + 1].start() if i + 1 < len(phrases) else len(text)
        end = _CLAUSE_END_RE.search(text, phrase.end(), limit)
        clause_end = end.start() if end else limit
        clause = text[phrase.end():clause_end]
        read: list[tuple[int, int]] = []
        for match in _DEPTH_RANGE_RE.finditer(clause):
            numbers = [float(g) for g in match.groups() if g is not None]
            top, bottom = min(numbers), max(numbers)
            near = top_m is None or bottom_m is None or (
                top >= top_m - NAMED_ZONE_REACH_M
                and bottom <= bottom_m + NAMED_ZONE_REACH_M
            )
            if bottom > top and near:
                ranges.append((top, bottom))
                read.append(match.span())
        # whatever digits are left in the clause name something that was
        # not read as a zone
        left = "".join(
            clause[a:b] for a, b in zip(
                [0] + [e for _, e in read], [s for s, _ in read] + [len(clause)],
                strict=True,
            )
        )
        if re.search(r"\d", left):
            unread = True
        elif read:
            start = read[0][0]
            lead = _RANGE_LEAD_RE.search(clause[:start])
            if lead:
                start = lead.start()
            cuts.append((phrase.start(), phrase.end()))
            cuts.append((phrase.end() + start, phrase.end() + read[-1][1]))
    return FractureReading(ranges=ranges, unread=unread, cuts=cuts, text=text)


def fracture_ranges(
    description: str, top_m: float | None = None, bottom_m: float | None = None,
) -> list[tuple[float, float]]:
    """Depth ranges a description names as fractured, in metres."""
    return read_fractures(description, top_m, bottom_m).ranges


def host_description(
    description: str, top_m: float | None = None, bottom_m: float | None = None,
) -> str:
    """The description with its named fracture ranges taken out.

    "Light colour granite, fracture zone 49-52 m" -> "Light colour granite",
    so the rock around a named zone is classed as what it is. A fracture
    phrase whose depths could not all be read is left in, so the row it is
    written on is still classed as fractured.
    """
    reading = read_fractures(description, top_m, bottom_m)
    text, kept, cursor = reading.text, [], 0
    for start, end in reading.cuts:
        kept.append(text[cursor:start])
        cursor = end
    kept.append(text[cursor:])
    return re.sub(r"\s+", " ", "".join(kept)).strip(" ,;.")


def host_class(
    description: str, top_m: float | None = None, bottom_m: float | None = None,
) -> LithologyClass:
    """The class of the rock a row is logged as, once any zone it names is out.

    "Light colour granite, fracture zone 49-52 m" is basement rock with a
    fracture zone drawn in it as a band of its own; the class of the whole
    description would call the row a fracture zone.
    """
    if fracture_ranges(description, top_m, bottom_m):
        return lithology_class(host_description(description, top_m, bottom_m))
    return lithology_class(description)


def _split_bands(
    intervals: list[LithologyInterval] | LithologyInterval,
) -> Iterator[tuple[float, float, LithologyInterval, bool]]:
    """The log cut at its named fracture zones: top, bottom, row, in a zone."""
    if isinstance(intervals, LithologyInterval):
        intervals = [intervals]
    named = sorted(
        zone for interval in intervals
        for zone in fracture_ranges(interval.description, interval.top_m, interval.bottom_m)
    )
    for interval in sorted(intervals, key=lambda iv: iv.top_m):
        top, bottom = float(interval.top_m), float(interval.bottom_m)
        cursor = top
        for t, b in named:
            t, b = max(t, top), min(b, bottom)
            if b <= max(t, cursor):
                continue
            if t > cursor:
                yield cursor, t, interval, False
            yield max(t, cursor), b, interval, True
            cursor = b
        if cursor < bottom:
            yield cursor, bottom, interval, False


def lithology_bands(
    intervals: list[LithologyInterval] | LithologyInterval,
) -> list[tuple[float, float, LithologyClass]]:
    """The log split into bands, each with its class.

    A fracture zone named with its depths is a band of its own wherever
    those depths fall, which is not always the row it was written on: the
    driller logs "fracture zone 60-62 m" against the 55-60 m interval he was
    drilling when he saw it. The rest of every interval is the rock the
    description names once the zone is taken out of it. Pass one interval
    to band it alone (the named zones of the others are then unknown).
    """
    fracture = lithology_class("fracture")
    # the host rock is the description without the zone it names, so
    # "Light colour granite, fracture zone 49-52 m" is granite here
    return [
        (top, bottom, fracture if zone
         else host_class(row.description, float(row.top_m), float(row.bottom_m)))
        for top, bottom, row, zone in _split_bands(intervals)
    ]


# ------------------------------------------------------------ the drawn symbol


@dataclass(frozen=True)
class LithologySymbol:
    """What a drawing fills a stretch of ground with.

    ``rock`` is a pattern of ``data/lithology_patterns.json``. The two
    states are laid over it, so weathered granite reads as granite that is
    weathered and a fracture zone keeps the rock it is in.
    """

    rock: str
    weathered: bool = False
    fractured: bool = False

    @property
    def label(self) -> str:
        """The symbol in words, for a key or a caption."""
        states = [word for word, on in (("weathered", self.weathered),
                                        ("fractured", self.fractured)) if on]
        name = pattern(self.rock).label
        if self.rock == "basement" and self.weathered:
            # the words were "weathered rock" and named no rock
            name, states = pattern("weathered").label, states[1:]
        return f"{name}, {' and '.join(states)}" if states else name


#: Every form of the words that name a fracture, for reading the rock around
#: them.
_FRACTURE_WORD_RE = re.compile(r"\b(?:fractur|fissur)\w*")

#: The classes whose ground is rock, which can be weathered or not. Soil,
#: laterite and saprolite are what weathering has already made of it.
_ROCK_CLASSES = frozenset({"weathered", "sedimentary", "basement", "other"})


def lithology_symbol(description: str) -> LithologySymbol:
    """The symbol of a description: a finer reading of its class.

    The class (:func:`lithology_class`) puts granite, gneiss and dolerite
    together as basement rock, which is right for a design and wrong for a
    drawing, where each has a symbol of its own. The rock is one the words
    name; where they name none, "basement rock" or "other material" is
    drawn, never a guess.
    """
    table = pattern_table()
    text = _ground_words(description)
    fractured = _class_of(text).key == "fracture"
    if fractured:
        text = _FRACTURE_WORD_RE.sub(" ", text)
    klass = _class_of(text)
    # the names that decide it, then the symbols of its class, whose last
    # one matches anything
    rock = next(name for name, words in (*table["named"], *table["classes"][klass.key])
                if re.search(words, text))
    weathered = (
        klass.key in _ROCK_CLASSES and rock != "other"
        and bool(re.search(table["weathered"], re.sub(table["not_weathered"], " ", text)))
    )
    return LithologySymbol(rock=rock, weathered=weathered, fractured=fractured)


@dataclass(frozen=True)
class DrawnBand:
    """A stretch of the log with one symbol."""

    top_m: float
    bottom_m: float
    symbol: LithologySymbol


def drawn_bands(
    intervals: list[LithologyInterval] | LithologyInterval,
) -> list[DrawnBand]:
    """The bands of :func:`lithology_bands`, with the symbol each is drawn in.

    A named fracture zone is the rock it lies in with fractures across it.
    Neighbouring bands with one symbol are joined, so a rock logged over six
    rows is one body of rock on the drawing.
    """
    bands: list[DrawnBand] = []
    for top, bottom, row, zone in _split_bands(intervals):
        named = fracture_ranges(row.description, row.top_m, row.bottom_m)
        symbol = lithology_symbol(
            host_description(row.description, row.top_m, row.bottom_m) if named
            else row.description)
        if zone:
            symbol = replace(symbol, fractured=True)
        if bands and bands[-1].symbol == symbol and abs(bands[-1].bottom_m - top) < 1e-9:
            bands[-1] = replace(bands[-1], bottom_m=bottom)
        else:
            bands.append(DrawnBand(top, bottom, symbol))
    return bands


# What the drag bit cuts, and what the hammer has to break. A description is
# read with its fracture words out, so "Weathered granite, fractured" is the
# rock it names and "Fracture zone" on its own is rock too: a fracture is a
# break in rock.
_LOOSE_KEYS = frozenset({"topsoil", "laterite", "saprolite", "clay", "sand"})
_ROCK_KEYS = frozenset({"weathered", "sedimentary", "basement"})

#: Rock so far gone to soil that the drag bit still cuts it.
SOFT_ROCK_RE = re.compile(
    r"\b(?:highly|completely|strongly|deeply|heavily|extremely|very)[\s-]+"
    r"(?:weathered|decomposed)|\bdecomposed\b"
)

#: Weathered rock the drag bit does not cut: hardly touched, or hard still.
HARD_ROCK_RE = re.compile(
    r"\b(?:slightly|moderately|partly|partially|faintly|less)[\s-]+(?:weathered|decomposed)\b"
    r"|\b(?:fresh|unweathered|hard|massive)\b"
)

#: Loose ground that has no class of its own.
_OTHER_LOOSE_RE = re.compile(r"\b(?:silts?|silty|peat|alluvi\w*|colluvi\w*)\b")

#: How thick a body of rock over loose ground may be and still be a boulder.
BOULDER_MAX_M = 5.0


def _ground(interval: LithologyInterval) -> str:
    """``loose``, ``rock`` or ``unknown``: how a logged row is drilled."""
    text = _ground_words(host_description(interval.description, interval.top_m, interval.bottom_m))
    key = _class_of(_FRACTURE_WORD_RE.sub(" ", text)).key
    if key in _LOOSE_KEYS:
        return "loose"
    if key in _ROCK_KEYS:
        soft = SOFT_ROCK_RE.search(text) or (key == "weathered" and not HARD_ROCK_RE.search(text))
        return "loose" if soft else "rock"
    if _FRACTURE_WORD_RE.search(affirmed(interval.description)):
        return "rock"
    return "loose" if _OTHER_LOOSE_RE.search(text) else "unknown"


def overburden_thickness_m(intervals: list[LithologyInterval]) -> tuple[float, bool] | None:
    """How deep the loose ground goes, and whether the log reaches rock.

    The overburden is what a drag bit cuts: soil, laterite, clay, sand,
    saprolite and weathered rock, as in the depth to basement of a sounding
    and in the note of the rate it is priced at. The hammer takes over at the
    first rock that is fresh, or no more than slightly or moderately
    weathered. A body of rock no thicker than :data:`BOULDER_MAX_M` with loose
    ground under it is a boulder and is passed over; a fractured zone under
    the rock is a zone in it, however soft. The bill used to be split at the
    first row whose description said "fresh", so a log with hard granite from
    30 m that called only its last row fresh was priced as 65 m of overburden
    in a 70 m hole.

    ``None`` when the log's words do not say: no interval, or rows below the
    loose ground that name neither loose ground nor rock.
    """
    rows = sorted(intervals or [], key=lambda iv: iv.top_m)
    kinds = [_ground(iv) for iv in rows]
    top: float | None = None
    for i, kind in enumerate(kinds):
        if kind != "rock":
            continue
        # the body of rock this row belongs to, which a log kept metre by
        # metre writes over several rows
        if top is None or kinds[i - 1] != "rock":
            top = float(rows[i].top_m)
        under = rows[i + 1] if i + 1 < len(rows) else None
        if under is not None and kinds[i + 1] == "rock":
            continue
        boulder = (under is not None and kinds[i + 1] == "loose"
                   and rows[i].bottom_m - top <= BOULDER_MAX_M + 1e-9
                   and not _FRACTURE_WORD_RE.search(affirmed(under.description)))
        if not boulder:
            return top, True
    if kinds and kinds[-1] == "loose":
        return float(rows[-1].bottom_m), False
    return None
