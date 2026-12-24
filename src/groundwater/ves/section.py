"""What a section through several soundings shows of the ground, apart from
how it is drawn.

Each sounding is a column of its own layers. It is ground down to the depth
that sounding resolves and no deeper: the longest sounding of a line used to
set the depth of every column, and a 40 m spread was drawn as 50 m of
weathered rock.

Between two soundings nothing was measured, so what is drawn there is an
interpretation, and it follows one rule. A contact runs from one column to
the next only where it parts the same two grounds under both. The boundaries
were joined by their number, the first with the first and the second with the
second, so one thin layer more under one peg joined its laterite to the
bedrock of the next. The bodies of ground under the two pegs are now matched,
from the surface down and from the bedrock up, and a body found under one of
them only pinches out or ends half way.

:mod:`groundwater.ves.plots` draws it, and ``sectionGround`` in the browser
(``web/src/gwt-core/545-ves-section.js``) works out the same, number for
number.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field

from ..design.lithology import LithologySymbol, lithology_symbol
from ..design.patterns import pattern_table
from ..models import LayeredModel
from ..text import phrase
from ..utils import fmt_num

__all__ = ["layer_symbols", "resolved_depth_m", "section_ground"]


def layer_symbols(model: LayeredModel, interpretation) -> list[LithologySymbol] | None:
    """The symbol of each layer, read from the words it is interpreted as.

    None where there is no interpretation of this model. A resistivity on its
    own names no rock, so such a sounding is drawn in the colours of its
    resistivity, never filled with a rock nobody read into it.
    """
    layers = list(getattr(interpretation, "layers", None) or [])
    if len(layers) != model.n_layers:
        return None
    return [lithology_symbol(layer.unit) for layer in layers]


def resolved_depth_m(interpretation, depth_max: float) -> float:
    """How deep a figure drawn to ``depth_max`` may show ground under a sounding.

    To its own depth of investigation, or to the foot of the figure where that
    comes first or where nobody worked the depth of investigation out.
    """
    reach = float(getattr(interpretation, "investigation_depth_m", None) or 0.0)
    return min(reach, float(depth_max)) if reach > 0 else float(depth_max)


def section_ground(
    models: Sequence[LayeredModel],
    depth_max: float,
    interpretations: Sequence | None = None,
    correlate: Sequence[bool] | None = None,
) -> dict:
    """What a section shows of the ground, apart from how it is drawn.

    ``columns``
        For each sounding, its layers down to ``depth_max``: their depths, the
        resistivity and the number written for it, the symbol of the words the
        layer is interpreted as (None without an interpretation), whether the
        sounding ``resolved`` it, and whether the ground ``continues`` below
        what is drawn of it, so that the end of it is not its foot. A layer is
        drawn to the depth its own sounding resolves. One that starts below
        that was fitted and not seen: it keeps its number and has no symbol.
    ``resolved_m``
        That depth, for each column (:func:`resolved_depth_m`).
    ``contacts``
        The contacts between two neighbours, each a ``line`` of ``[share,
        depth]``: 0 is the side of the one column, 1 the side of the next and
        a half is half way. One that runs from 0 to 1 parts the same two
        grounds under both soundings; every other one stops half way.
    ``fills``
        The ground between two neighbours, faintly, in the order it is laid:
        its symbol and its ``sides``, ``[share, top, foot]``. One that lies
        ``over`` the one before it is a lens in it. Both are given only across
        a gap that ``correlate`` allows, and the ground only where both
        soundings are interpreted. Anywhere else the paper is left as it is.
    ``key``
        The words of the key: each symbol drawn, from the top of the section
        down, then the inferred contact, then the ground not resolved.
    """
    read = interpretations if interpretations is not None else [None] * len(models)
    joined = correlate if correlate is not None else [True] * max(len(models) - 1, 0)
    resolved = [resolved_depth_m(interpretation, depth_max) for interpretation in read]
    columns = [_column(model, interpretation, float(depth_max), floor)
               for model, interpretation, floor in zip(models, read, resolved, strict=True)]
    contacts: list[dict] = []
    fills: list[dict] = []
    for a, allowed in enumerate(joined):
        if allowed:
            lines, grounds = _between(columns[a], columns[a + 1], resolved[a], resolved[a + 1])
            contacts += [{"gap": a, "line": line} for line in lines]
            fills += [{"gap": a, **ground} for ground in grounds]

    drawn = sorted(
        (layer["top_m"], a, k) for a, layers in enumerate(columns)
        for k, layer in enumerate(layers) if layer["symbol"] is not None)
    key = list(dict.fromkeys(columns[a][k]["symbol"].label for _top, a, k in drawn))
    if contacts:
        key.append(phrase("ves.inferred_contact"))
    if any(floor < depth_max for floor in resolved):
        key.append(phrase("ves.not_resolved"))
    return {"columns": columns, "resolved_m": resolved, "contacts": contacts, "fills": fills, "key": key}


def _column(model: LayeredModel, interpretation, depth_max: float, resolved: float) -> list[dict]:
    """The layers of one sounding, down to the foot of the figure."""
    tops = [float(z) for z in model.depths_top]
    symbols = layer_symbols(model, interpretation)
    layers = []
    for k, rho in enumerate(model.resistivities):
        if k and tops[k] >= depth_max:
            break
        seen = tops[k] < resolved
        floor = resolved if seen else depth_max
        foot = tops[k + 1] if k + 1 < len(tops) else floor
        layers.append({
            "top_m": tops[k],
            "bottom_m": min(foot, floor),
            "rho_ohm_m": float(rho),
            "text": fmt_num(rho, 4),
            "symbol": symbols[k] if symbols and seen else None,
            "resolved": seen,
            "continues": foot >= floor,
        })
    return layers


# ------------------------------------------------- the ground between two pegs


@dataclass
class _Body:
    """Ground of one symbol under one sounding, however many layers it is."""

    symbol: LithologySymbol
    top: float
    #: Where it ends, or where the sounding stops resolving it.
    foot: float
    #: False for bedrock that lies deeper than this sounding resolves.
    found: bool = True
    #: The boundaries inside it: how deep, and whether the resistivity rises.
    changes: list[tuple[float, bool]] = field(default_factory=list)


def _changes(layers: Sequence[dict]) -> list[tuple[float, bool]]:
    """The boundaries a sounding resolves: how deep, and whether the
    resistivity rises across them."""
    return [(layer["top_m"], layer["rho_ohm_m"] > above["rho_ohm_m"])
            for above, layer in zip(layers, layers[1:], strict=False) if layer["resolved"]]


def _bodies(layers: Sequence[dict]) -> list[_Body]:
    """The ground a sounding resolves, neighbouring layers of one ground as one."""
    bodies: list[_Body] = []
    changes = [(0.0, False), *_changes(layers)]
    for layer, change in zip((layer for layer in layers if layer["resolved"]), changes, strict=True):
        if bodies and bodies[-1].symbol == layer["symbol"]:
            bodies[-1].foot = layer["bottom_m"]
            bodies[-1].changes.append(change)
        else:
            bodies.append(_Body(layer["symbol"], layer["top_m"], layer["bottom_m"]))
    return bodies


def _is_bedrock(symbol: LithologySymbol) -> bool:
    """Whether a symbol is rock that is not weathered."""
    return not symbol.weathered and any(symbol.rock == rock for rock, _words in pattern_table()["classes"]["basement"])


def _alike(one: _Body, two: _Body) -> bool:
    """Whether two bodies are one kind of ground: fractures do not make another."""
    return one.symbol.rock == two.symbol.rock and one.symbol.weathered == two.symbol.weathered


def _between(left: Sequence[dict], right: Sequence[dict], left_floor: float,
             right_floor: float) -> tuple[list[list[list[float]]], list[dict]]:
    """The contacts and the ground between two neighbouring columns.

    ``left_floor`` and ``right_floor`` are how deep the two soundings resolve.
    """
    if left[0]["symbol"] is None or right[0]["symbol"] is None:
        # nobody read any ground here: the boundaries are known by the way the
        # resistivity changes across them, and what lies between them is not
        return _matched_changes(_changes(left), _changes(right)), []
    one, two = _bodies(left), _bodies(right)
    if _is_bedrock(one[-1].symbol) != _is_bedrock(two[-1].symbol):
        # the bedrock one sounding found lies deeper than the other resolves
        near, far, floor = (one, two, right_floor) if _is_bedrock(one[-1].symbol) else (two, one, left_floor)
        deep = max(near[-1].top, floor)
        far.append(_Body(near[-1].symbol, deep, deep, found=False))
    ends = (len(one), len(two))
    tops = ([body.top for body in one] + [left_floor], [body.top for body in two] + [right_floor])
    pairs = _joined_bodies(one, two, tops)
    if not any(one[i].found and two[j].found for i, j in pairs):
        return [], []

    lines: list[list[list[float]]] = []
    fills: list[dict] = []
    # where every contact stands half way across; the last of each side is
    # the foot of what is drawn
    middle = ([0.0] * len(tops[0]), [0.0] * len(tops[1]))

    def half(side: int, k: int) -> dict:
        """One body of one side, from its column to half way."""
        body = (one, two)[side][k]
        sides = [[float(side), body.top, body.foot], [0.5, middle[side][k], middle[side][k + 1]]]
        return {"symbol": body.symbol, "sides": sides[::-1] if side else sides, "over": False}

    steps = list(zip([(-1, -1), *pairs], [*pairs, ends], strict=True))
    for before, after in steps:
        spans = [range(before[side] + 1, after[side] + 1) for side in (0, 1)]
        halves = _half_way(one, two, tops, before, after)
        for side in (0, 1):
            for k, depth in zip(spans[side], halves[side], strict=True):
                middle[side][k] = depth
    for before, after in steps:
        spans = [range(before[side] + 1, after[side] + 1) for side in (0, 1)]
        # the ground surface, the depth a sounding resolves and bedrock it did
        # not find are no contacts
        drawn = [[k for k in spans[side] if 0 < k < ends[side] and (one, two)[side][k].found] for side in (0, 1)]
        if len(spans[0]) == len(spans[1]) == 1 and drawn[0] and drawn[1]:
            lines.append([[0.0, tops[0][drawn[0][0]]], [1.0, tops[1][drawn[1][0]]]])
        else:
            lines += [[[0.0, tops[0][k]], [0.5, middle[0][k]]] for k in drawn[0]]
            lines += [[[0.5, middle[1][k]], [1.0, tops[1][k]]] for k in drawn[1]]
        if min(len(span) for span in spans) > 1:
            # different ground under each peg, which meets half way
            lines.append([[0.5, middle[0][spans[0][0]]], [0.5, middle[0][spans[0][-1]]]])
        if spans[0] and spans[1]:
            # the ground of one peg only. The last of a column has no known
            # foot, and is drawn only where other ground meets it half way
            for side in (0, 1):
                shut = after != ends or len(spans[1 - side]) > 1
                fills += [half(side, k) for k in spans[side][:-1 if shut else -2]]
        if after != ends and (one[after[0]].found and two[after[1]].found):
            i, j = after
            if sum(pair[0] == i or pair[1] == j for pair in pairs) == 1:
                lines += _matched_changes(one[i].changes, two[j].changes)
    for first, last in _runs(pairs):
        fills += _joined_ground(one, two, first, last, half)
    return lines, fills


def _joined_bodies(one: Sequence[_Body], two: Sequence[_Body], tops) -> list[tuple[int, int]]:
    """Which bodies of two neighbouring soundings are one body, from the
    surface down: pairs of their places in the two columns.

    The order of the ground is kept, so no two contacts cross. A body may be
    paired with two of the other side: what lies between those two is a lens
    in it. Of all the ways to pair them the one taken joins the most bodies,
    then the most that are wholly alike, then does so in the fewest pairs,
    then with the least change of depth.
    """
    ends = (len(one), len(two))
    best: dict[tuple[int, int], tuple[tuple[int, int, int, float], list[tuple[int, int]]]] = {}

    def reached(pair: tuple[int, int], joined: int, same: int):
        """The best way down to a pair, or past the last one."""
        ways = [((0, 0, 0, 0.0), [])] if pair != ends else []
        ways += [best[p, q] for p in range(min(pair[0] + 1, ends[0])) for q in range(min(pair[1] + 1, ends[1]))
                 if (p, q) != pair and (p, q) in best]
        found = None
        for score, way in ways:
            before = way[-1] if way else (-1, -1)
            more = (before[0] < pair[0]) + (before[1] < pair[1]) if joined else 0
            total = (score[0] + more, score[1] + same, score[2] - joined,
                     score[3] - _change_of_depth(one, two, tops, before, pair))
            if found is None or total > found[0]:
                found = (total, [*way, pair] if joined else way)
        return found

    for i, upper in enumerate(one):
        for j, lower in enumerate(two):
            if _alike(upper, lower):
                best[i, j] = reached((i, j), 1, int(upper.symbol == lower.symbol))
    found = reached(ends, 0, 0)
    return found[1] if found else []


def _half_way(one: Sequence[_Body], two: Sequence[_Body], tops, before: tuple[int, int],
              after: tuple[int, int]) -> tuple[list[float], list[float]]:
    """How deep the contacts between two joined pairs stand half way across.

    ``before`` and ``after`` are the pairs, (-1, -1) for the ground surface
    and the two numbers of bodies for the foot of what the soundings resolve.
    The contacts are the tops of the bodies below ``before``, down to that of
    ``after``.
    """
    ends = (len(one), len(two))
    left, right = (tops[side][before[side] + 1:after[side] + 1] for side in (0, 1))
    if not left or not right:
        # one body on the one side, two parts of it on the other: what is
        # between them is a lens, which ends inside the body
        several, body = (right, one[before[0]]) if not left else (left, two[before[1]])
        level = (several[0] + several[-1]) / 2
        level = (min(max(level, body.top), body.foot) + level) / 2
        return [level] * len(left), [level] * len(right)
    first, last = (left[0] + right[0]) / 2, (left[-1] + right[-1]) / 2
    if len(left) > 1 and len(right) > 1:
        # other ground under each: it meets half way, between the contact over
        # it and the one under it
        def shared(depths: Sequence[float]) -> list[float]:
            thick = depths[-1] - depths[0]
            return [first + (last - first) * ((z - depths[0]) / thick if thick > 0 else 0.0) for z in depths]

        return shared(left), shared(right)
    if len(left) == 1 and len(right) == 1:
        return [first], [first]
    side = 0 if len(left) == 1 else 1
    several = right if side == 0 else left
    if after[side] == ends[side] or not (one, two)[side][after[side]].found:
        # the other sounding found nothing under the body they share, as deep
        # as it resolves. What this one found there lies deeper under the
        # other, or where the other could not see it
        floor = tops[side][-1]
        levels = [(z + max(z, floor)) / 2 for z in several]
        return ([levels[0]], levels) if side == 0 else (levels, [levels[0]])
    # ground under one peg only pinches out: against the surface, on the
    # bedrock, or between the two bodies it lies between
    if before == (-1, -1):
        level = first
    elif _is_bedrock(one[after[0]].symbol):
        level = last
    else:
        level = ((left, right)[side][0] + (several[0] + several[-1]) / 2) / 2
    return [level] * len(left), [level] * len(right)


def _change_of_depth(one: Sequence[_Body], two: Sequence[_Body], tops, before: tuple[int, int],
                     after: tuple[int, int]) -> float:
    """How far the contacts between two joined pairs rise and fall, in all."""
    halves = _half_way(one, two, tops, before, after)
    change = 0.0
    for side in (0, 1):
        for z, level in zip(tops[side][before[side] + 1:after[side] + 1], halves[side], strict=True):
            change += abs(z - level)
    if min(len(levels) for levels in halves) > 1:
        change += halves[0][-1] - halves[0][0]
    return change


def _runs(pairs: Sequence[tuple[int, int]]) -> list[tuple[tuple[int, int], tuple[int, int]]]:
    """The first and the last pair of each body that is joined in several pairs."""
    runs: list[tuple[tuple[int, int], tuple[int, int]]] = []
    for pair in pairs:
        if runs and (pair[0] == runs[-1][1][0] or pair[1] == runs[-1][1][1]):
            runs[-1] = (runs[-1][0], pair)
        else:
            runs.append((pair, pair))
    return runs


def _joined_ground(one: Sequence[_Body], two: Sequence[_Body], first: tuple[int, int], last: tuple[int, int],
                   half) -> list[dict]:
    """The ground of one joined body, from the one column to the next.

    Laid as one where both sides have it alike, with the lenses in it over it;
    else, as where it is fractured under one peg only, each side to half way.
    Bedrock under one peg only is not laid: it does not end half way.
    """
    parts = [(side, k) for side in (0, 1) for k in range(first[side], last[side] + 1)]
    if not all((one, two)[side][k].found for side, k in parts):
        return []
    symbols = [[body.symbol for body in bodies[first[side]:last[side] + 1]] for side, bodies in ((0, one), (1, two))]
    whole = next((symbol for symbol in symbols[0] if symbol in symbols[1]), None)
    laid = []
    if whole is not None:
        top, foot = half(0, first[0])["sides"], half(0, last[0])["sides"]
        over, under = half(1, first[1])["sides"], half(1, last[1])["sides"]
        sides = [[0.0, top[0][1], foot[0][2]], [0.5, top[1][1], foot[1][2]], [1.0, over[1][1], under[1][2]]]
        if all(abs(sides[1][n] - (sides[0][n] + sides[2][n]) / 2) <= 1e-9 * max(1.0, sides[1][n]) for n in (1, 2)):
            del sides[1]
        laid.append({"symbol": whole, "sides": sides, "over": False})
    for side, k in parts:
        if (one, two)[side][k].symbol != whole:
            laid.append({**half(side, k), "over": whole is not None})
    return laid


def _matched_changes(left: Sequence[tuple[float, bool]],
                     right: Sequence[tuple[float, bool]]) -> list[list[list[float]]]:
    """The boundaries inside one ground, or in ground nobody has read, that
    are joined: in their order, a rise of the resistivity with a rise and a
    fall with a fall, as many as there are and then the nearest in depth."""
    best: list[list[tuple[int, float, list]]] = [[(0, 0.0, [])] * (len(right) + 1) for _ in range(len(left) + 1)]
    for i, (z, rises) in enumerate(left):
        for j, (deep, too) in enumerate(right):
            found = best[i][j + 1]
            ways = [best[i + 1][j]]
            if rises == too:
                count, change, lines = best[i][j]
                ways.append((count + 1, change + abs(z - deep), [*lines, [[0.0, z], [1.0, deep]]]))
            for way in ways:
                if way[0] > found[0] or (way[0] == found[0] and way[1] < found[1]):
                    found = way
            best[i + 1][j + 1] = found
    return best[-1][-1][2]
