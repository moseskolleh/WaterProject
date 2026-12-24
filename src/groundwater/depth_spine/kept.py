"""What the analyst does on the Depth Spine, kept with the borehole it is of.

The toolkit places the screens and works out the yield, the verdict and the
price. Two things on the page are the analyst's own: where they moved the
screens to, and what they signed. Both are kept in the app's session under
the hole they belong to, as plain values the project file carries::

    {hole: {"screens": [(top, base), ...], "decisions": {stage: record}}}

A record is what the workspace sends for a signed stage: its status
(accepted or overridden), the value signed, what the toolkit recommended
then and the design or the bill it stood for, the reason where the value is
another, who signed, when, and whether every check was clear.

Pure and Streamlit-free: the functions take the session as a mapping.
"""

from __future__ import annotations

import math
from collections.abc import MutableMapping

from ..text import phrase

#: Where the session keeps it.
KEPT = "spine_kept"

#: The mark of the workspace's last act. Streamlit hands the component's last
#: value back on every run, so without the mark an act would be taken again
#: after a later one had undone it. It is not named "spine_", because loading
#: a project clears those keys and leaves the workspace holding its last act.
TAKEN = "_spine_taken"

#: The stages that are signed, as the workspace names them.
STAGES = {"design": "Design", "quality": "Water quality", "costing": "Costing & BoQ"}

_TEXT = ("value", "recommended", "signatory", "at", "reason")


def hole_key(log) -> str:
    """What one hole is told from another by. A reference alone is not
    enough: every village's first borehole is "BH-1"."""
    depth = f"{log.total_depth_m:g} m" if log.total_depth_m else ""
    return ", ".join(part for part in (log.site.community, log.borehole_ref, depth) if part) or "borehole"


def placed_screens(session, hole: str) -> list[tuple[float, float]] | None:
    """The screens where the analyst put them; None for the generated design."""
    return (session.get(KEPT) or {}).get(hole, {}).get("screens")


def signed_decisions(session, hole: str) -> dict[str, dict]:
    """The hole's signed stages and the record of each."""
    return (session.get(KEPT) or {}).get(hole, {}).get("decisions", {})


def place_screens(session: MutableMapping, hole: str, screens) -> None:
    """Keep the screens where the analyst put them, or forget them (None).

    A signature belongs to the figures that were in front of the person, so
    those on the design and on the price go with the screens they were made
    on. The water is the same water, and its verdict stands.
    """
    _keep(session, hole, screens, {"quality": signed_decisions(session, hole).get("quality")})


def take_act(session: MutableMapping, hole: str, act) -> bool:
    """Take what the analyst last did in the workspace; True when it is new.

    ``act`` is the component's value: ``id``, the ``ledger`` of signed stages
    as it now stands and, where the act moved a screen, ``screens``.
    """
    if not isinstance(act, dict) or not act.get("id") or act["id"] == session.get(TAKEN):
        return False
    session[TAKEN] = act["id"]
    _keep(session, hole, placed_screens(session, hole), act.get("ledger"))
    if "screens" in act:
        place_screens(session, hole, act["screens"])
    return True


def _keep(session: MutableMapping, hole: str, screens, decisions) -> None:
    kept = dict(session.get(KEPT) or {})
    kept[hole] = {"screens": screens, "decisions": decisions}
    session[KEPT] = clean_kept(kept)


def clean_kept(value) -> dict[str, dict]:
    """The kept screens and decisions of every hole, or {} for anything else.

    What a project file brings can have been edited by hand, and what the
    workspace sends is a browser's: an interval that is not two depths, and a
    record without its value, its signatory or its date, are left out.
    Whether a screen fits the hole is the designer's to say, with a flag.
    """
    out = {}
    for hole, held in value.items() if isinstance(value, dict) else ():
        if not isinstance(held, dict):
            continue
        entry = {}
        screens = [pair for pair in map(_interval, _items(held.get("screens"))) if pair]
        if screens:
            entry["screens"] = screens
        records = held.get("decisions")
        decisions = {stage: record for stage in STAGES
                     if (record := clean_record(stage, records.get(stage) if isinstance(records, dict) else None))}
        if decisions:
            entry["decisions"] = decisions
        if entry:
            out[str(hole)] = entry
    return out


def _items(value) -> list:
    return list(value) if isinstance(value, (list, tuple)) else []


def _interval(pair) -> tuple[float, float] | None:
    try:
        top, base = (float(depth) for depth in pair)
    except (TypeError, ValueError):
        return None
    return (top, base) if math.isfinite(top) and math.isfinite(base) else None


def clean_record(stage: str, record) -> dict | None:
    """One signed stage as it is kept, or None where it is not a decision: a
    signature needs its value, its name and its time.

    The first browser app signed a decision without a name as "unsigned", and
    wrote "a pending yield" for the design whose test gives no yield yet. The
    one is nobody's signature, and the other is read in the words of today, or
    the design would read as changed. The browser's ``cleanDecision`` is this
    function.
    """
    if not isinstance(record, dict) or record.get("status") not in ("accepted", "overridden"):
        return None
    text = {field: record[field] for field in _TEXT if isinstance(record.get(field), str) and record[field].strip()}
    needed = _TEXT if record["status"] == "overridden" else _TEXT[:-1]
    if any(field not in text for field in needed) or text["signatory"].strip() == "unsigned":
        return None
    if stage == "design":
        text = {field: phrase("signoff.yield_pending") if words == "a pending yield" else words
                for field, words in text.items()}
    # what the figure stood for; a decision kept before this was has none
    detail = record.get("detail")
    if isinstance(detail, str) and detail.strip():
        text["detail"] = detail
    return {"stage": stage, "status": record["status"], "clean": record.get("clean") is True, **text}
