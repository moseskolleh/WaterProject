"""What a section through several soundings shows of the ground, apart from
how it is drawn.

Each sounding is a column of its own layers. It is ground down to the depth
that sounding resolves and no deeper: the longest sounding of a line used to
set the depth of every column, and a 40 m spread was drawn as 50 m of
weathered rock.

Between two soundings nothing was measured, so what is drawn there is an
interpretation. A contact is the top of a layer, and it is joined to the top
of the same layer under the next peg: the same rock, with a resistivity of the
same order, in the same order down the column. Where nobody read a rock into
one of the two, the resistivity alone says which layer is which. The contacts
were joined by their number, the first with the first and the second with the
second, so one thin layer more under one peg joined its laterite to the
bedrock of the next. A contact does one of three things:

* the top of ground that both soundings found is joined;
* ground that only one found, between two that both found, pinches out: its
  contacts close half way across;
* any other contact is left open. It runs out a little way from its column
  and ends in a question mark, because nothing says where it goes.

The ground between two columns is filled only where both soundings read the
same rock, and no deeper than both of them see it.

:mod:`groundwater.ves.plots` draws it, and ``sectionGround`` in the browser
(``web/src/gwt-core/545-ves-section.js``) works out the same, number for
number.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace

from ..design.lithology import LithologySymbol, lithology_symbol
from ..design.patterns import pattern_table
from ..models import LayeredModel
from ..text import phrase
from ..utils import fmt_num

__all__ = ["layer_symbols", "resolved_depth_m", "section_ground"]

#: Ground of one rock is one layer from peg to peg only where neither has more
#: than this many times the resistivity of the other: a dry weathered rock and
#: a clay are both drawn as saprolite, a hundred times apart.
SAME_GROUND_RATIO = 10.0

#: Places in the gap between two columns, ``[share, depth]``: the share is 0
#: at the side of the one column and 1 at the side of the next.
Line = list[list[float]]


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
        a half is half way. One that is ``open`` is given as far as half way,
        clear of all the others, and only the first of it is drawn.
    ``fills``
        The ground between two neighbours, faintly: its symbol and its
        ``sides``, ``[share, top, foot]``. Both contacts and fills are given
        only across a gap that ``correlate`` allows, and fills only where both
        soundings are interpreted. Anywhere else the paper is left as it is.
    ``key``
        The words of the key: each symbol drawn, from the top of the section
        down, then the inferred contact, the open one and the ground that is
        not resolved, where the section has them.
    """
    read = interpretations if interpretations is not None else [None] * len(models)
    joined = correlate if correlate is not None else [True] * max(len(models) - 1, 0)
    resolved = [resolved_depth_m(interpretation, depth_max) for interpretation in read]
    columns = [_column(model, interpretation, float(depth_max), floor)
               for model, interpretation, floor in zip(models, read, resolved, strict=True)]
    contacts: list[dict] = []
    fills: list[dict] = []
    for gap, allowed in enumerate(joined):
        if allowed:
            closed, left_open, grounds = _between(columns[gap], columns[gap + 1])
            contacts += [{"gap": gap, "line": line, "open": False} for line in closed]
            contacts += [{"gap": gap, "line": line, "open": True} for line in left_open]
            fills += [{"gap": gap, **ground} for ground in grounds]

    drawn = sorted(
        (layer["top_m"], a, k) for a, layers in enumerate(columns)
        for k, layer in enumerate(layers) if layer["symbol"] is not None)
    key = list(dict.fromkeys(columns[a][k]["symbol"].label for _top, a, k in drawn))
    if not all(contact["open"] for contact in contacts):
        key.append(phrase("ves.inferred_contact"))
    if any(contact["open"] for contact in contacts):
        key.append(phrase("ves.open_contact"))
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
class _Contact:
    """A contact under one sounding, and what it is known by from peg to peg."""

    top: float
    #: The rock under it. Inside a rock, whether the resistivity rises there.
    kind: str
    #: The lowest and the highest resistivity of each ground it is known by.
    rho: list[tuple[float, float]]


@dataclass
class _Body(_Contact):
    """Ground of one kind, however many layers it is, and the contact over it."""

    symbol: LithologySymbol | None
    #: Where it ends, or where the sounding stops resolving it.
    foot: float
    layers: list[dict]


def _between(left: Sequence[dict], right: Sequence[dict]) -> tuple[list[Line], list[Line], list[dict]]:
    """The contacts between two neighbouring columns, those that are joined or
    close and those left open, and the ground between them."""
    read = left[0]["symbol"] is not None and right[0]["symbol"] is not None
    sides = [_bodies(layers, read) for layers in (left, right)]
    # as deep as the deeper of the two sees, whatever the figure is drawn to: a
    # sounding elsewhere on the line changes nothing between them
    deep = max(bodies[-1].foot for bodies in sides)
    pairs = _matched(sides[0], sides[1], deep)
    closed: list[Line] = []
    fills: list[dict] = []
    # the top of each body that both have, and the foot of the body over it,
    # which is not known where both have other ground between the two
    tops: list[Line] = []
    feet: list[Line | None] = []
    for before, pair in zip([(-1, -1), *pairs], pairs, strict=False):
        lower = [bodies[k] for bodies, k in zip(sides, pair, strict=True)]
        only = [bodies[last + 1:k] for bodies, last, k in zip(sides, before, pair, strict=True)]
        under = [(more or [body])[0].top for more, body in zip(only, lower, strict=True)]
        top: Line = [[0.0, lower[0].top], [1.0, lower[1].top]]
        foot: Line = [[0.0, under[0]], [1.0, under[1]]]
        if bool(only[0]) != bool(only[1]):
            # What one of them only found closes on the ground under it, whose
            # top then runs straight from peg to peg; or on the ground over
            # it, where that is thin and would swell to meet it.
            side = 0 if only[0] else 1
            roof = _depth_at(tops[-1], 0.5) if tops else 0.0
            high, low = [(body.top + lower[1 - side].top) / 2 for body in (only[side][0], lower[side])]
            tip = [0.5, high if low - roof > 2 * (high - roof) else low]
            top.insert(1, tip)
            foot.insert(1, tip)
            for body in only[side]:
                closed += [_to_tip(side, layer["top_m"], tip) for layer in body.layers]
                fills.append({"symbol": body.symbol,
                              "sides": _filled(_to_tip(side, body.top, tip), _to_tip(side, body.foot, tip))})
        closed.append(top)
        tops.append(top)
        feet.append(None if only[0] and only[1] else foot)
    for (i, j), top, joined in zip(pairs, tops, [*feet, None][1:], strict=True):
        one, two = sides[0][i], sides[1][j]
        inside = [_inside(body) for body in (one, two)]
        closed += [[[0.0, inside[0][a].top], [1.0, inside[1][b].top]]
                   for a, b in _matched(inside[0], inside[1], deep)]
        # ground whose foot is not joined goes no deeper than both have it
        level = min(one.foot, two.foot)
        fills.append({"symbol": _of_both(one.symbol, two.symbol),
                      "sides": _filled(top, joined or [[0.0, level], [1.0, level]])})
    known = [[[0.0, 0.0], [1.0, 0.0]], *closed, [[0.0, deep], [1.0, deep]]]
    met = [at for line in known for at in line]
    left_open = [_open(side, layer["top_m"], known) for side, layers in enumerate((left, right))
                 for layer in layers if layer["resolved"] and [side, layer["top_m"]] not in met]
    return ([line for line in map(_under_ground, closed) if line], left_open,
            [fill for fill in fills if read and fill["sides"]])


def _bodies(layers: Sequence[dict], read: bool) -> list[_Body]:
    """The ground a sounding resolves, neighbouring layers of one kind as one.
    Where nobody ``read`` a rock into it each layer is ground of its own, known
    by its resistivity: nothing says that two of them are one rock."""
    bodies: list[_Body] = []
    for layer in layers:
        if not layer["resolved"]:
            continue
        symbol, rho = layer["symbol"] if read else None, layer["rho_ohm_m"]
        kind = "" if symbol is None else f"weathered {symbol.rock}" if symbol.weathered else symbol.rock
        # a sounding hardly resolves how resistive bedrock is
        known_by = [] if _is_bedrock(symbol) else [(rho, rho)]
        body = _Body(layer["top_m"], kind, known_by, symbol, layer["bottom_m"], [layer])
        over = bodies[-1] if bodies else None
        if over and read and _apart(over, body) is not None:
            over.rho = [(min(low, rho), max(high, rho)) for low, high in over.rho]
            over.symbol, over.foot = _of_both(over.symbol, symbol), body.foot
            over.layers.append(layer)
        else:
            bodies.append(body)
    return bodies


def _inside(body: _Body) -> list[_Contact]:
    """The contacts inside a body, where its resistivity changes."""
    contacts = []
    for over, under in zip(body.layers, body.layers[1:], strict=False):
        above, below = over["rho_ohm_m"], under["rho_ohm_m"]
        contacts.append(_Contact(under["top_m"], "rise" if below > above else "fall", [(above, above), (below, below)]))
    return contacts


def _is_bedrock(symbol: LithologySymbol | None) -> bool:
    """Whether a symbol is rock that is not weathered."""
    return symbol is not None and not symbol.weathered and any(
        symbol.rock == rock for rock, _words in pattern_table()["classes"]["basement"])


def _of_both(one: LithologySymbol | None, two: LithologySymbol | None) -> LithologySymbol | None:
    """The symbol of two grounds of one kind: fractured where both are."""
    return replace(one, fractured=one.fractured and two.fractured) if one and two else None


def _apart(one: _Contact, two: _Contact) -> float | None:
    """How far two contacts are from being the same by their resistivities: 0
    where these meet, 1 for each that is as many times the other as one ground
    may be. None where the two are not the same."""
    if one.kind != two.kind:
        return None
    apart = 0.0
    for (low, high), (lowest, highest) in zip(one.rho, two.rho, strict=True):
        times = max(low / highest, lowest / high, 1.0)
        if times > SAME_GROUND_RATIO:
            return None
        apart += (times - 1.0) / (SAME_GROUND_RATIO - 1.0)
    return apart


def _matched(one: Sequence[_Contact], two: Sequence[_Contact], deep: float) -> list[tuple[int, int]]:
    """Which contacts of two soundings are the same, as pairs of their places.

    Both lists run from the surface down, and so do the pairs: no two contacts
    cross. Of all the ways to pair them the one taken pairs the most, and of
    those the one whose pairs lie nearest in resistivity and in depth, which
    is measured against ``deep``.
    """
    best: list[list[tuple[int, float, list[tuple[int, int]]]]] = [
        [(0, 0.0, [])] * (len(two) + 1) for _ in range(len(one) + 1)]
    for i, upper in enumerate(one):
        for j, lower in enumerate(two):
            ways = [best[i][j + 1], best[i + 1][j]]
            apart = _apart(upper, lower)
            if apart is not None:
                count, near, pairs = best[i][j]
                ways.append((count + 1, near - (apart + abs(upper.top - lower.top) / deep), [*pairs, (i, j)]))
            best[i + 1][j + 1] = max(ways, key=lambda way: way[:2])
    return best[-1][-1][2]


def _to_tip(side: int, depth: float, tip: list[float]) -> Line:
    """The line from the side of a column, at a depth, to where it closes."""
    return [tip, [1.0, depth]] if side else [[0.0, depth], tip]


def _depth_at(line: Line, share: float) -> float:
    """How deep a line stands at a share of the gap."""
    for (start, depth), (end, deep) in zip(line, line[1:], strict=False):
        if start <= share < end:
            return depth + (deep - depth) * (share - start) / (end - start)
    return line[-1][1]


def _filled(top: Line, foot: Line) -> Line:
    """The sides of the ground between two lines, ``[share, top, foot]``, less
    what lies where the foot has come up to the top."""
    sides = [[share, _depth_at(top, share), _depth_at(foot, share)]
             for share in sorted({at[0] for at in [*top, *foot]})]
    filled = []
    for n, (share, over, under) in enumerate(sides):
        if n and (under > over) != (sides[n - 1][2] > sides[n - 1][1]):
            start, above, below = sides[n - 1]
            part = (below - above) / ((below - above) - (under - over))
            depth = above + (over - above) * part
            filled.append([start + (share - start) * part, depth, depth])
        if under > over:
            filled.append([share, over, under])
    return filled


def _open(side: int, depth: float, known: Sequence[Line]) -> Line:
    """A contact that nothing joins, from its column to half way.

    It keeps its place between the lines over and under it, so it crosses
    neither, and says nothing else of where the contact goes.
    """
    here = sorted((_depth_at(line, side), _depth_at(line, 0.5)) for line in known
                  if side in (line[0][0], line[-1][0]))
    over = [at for at in here if at[0] < depth][-1]
    under = [at for at in here if at[0] > depth][0]
    return _to_tip(side, depth, [0.5, over[1] + (under[1] - over[1]) * (depth - over[0]) / (under[0] - over[0])])


def _under_ground(line: Line) -> Line:
    """A contact less any stretch along the ground surface, which is none."""
    return [at for n, at in enumerate(line) if max(depth for _share, depth in line[max(n - 1, 0):n + 2]) > 0]
