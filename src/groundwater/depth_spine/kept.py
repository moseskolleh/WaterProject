"""What the analyst does on the Depth Spine, kept with the borehole it is of.

The toolkit places the screens and works out the yield, the verdict and the
price. Two things on the page are the analyst's own: where they moved the
screens to, and what they signed. Both are kept in the app's session under
the hole they belong to, as plain values the project file carries::

    {hole: {"screens": [(top, base), ...], "decisions": {stage: record},
            "typed": {key: value}, "site": {key: value}, "answers": {key: value},
            "asset": record, "issued": [record, ...]}}

A record is what the workspace sends for a signed stage: its status
(accepted or overridden), the value signed, what the toolkit recommended
then, the reason where they differ, who signed, when, and whether every
check was clear. The others are of a hole that is no longer the one in
hand: ``typed`` is what was typed for it on the app's pages
(:func:`take_hole`), ``site`` the site details typed (:func:`take_site`),
``answers`` the supervision answers with their photographs and the texts of
the handover (:func:`take_answers`), ``asset`` its asset record and ``issued`` the issue records of the documents
built about it (:func:`take_records`).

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

#: What is typed on the app's pages for one hole and no other: the static
#: water level on the Borehole design page and the overburden on the Costing
#: page.
TYPED = ("design_swl", "cost_overburden")

#: The hole those two are typed for: its key, or "" while no log has been
#: read. It is not saved, because what a project file brings belongs to the
#: log the file brings.
IN_HAND = "hole_in_hand"

#: The site details typed in the sidebar, by what a log calls them: those
#: that are one hole's own, those it shares with its village, and those that
#: say whose project it is.
OF_THE_HOLE = {"meta_easting": "easting", "meta_northing": "northing", "meta_zone": "utm_zone",
               "meta_date": "date"}
OF_THE_VILLAGE = {"meta_community": "community", "meta_chiefdom": "chiefdom",
                  "meta_district": "district", "meta_province": "district"}
OF_THE_PROJECT = {"meta_client": "client", "meta_project": "project",
                  "meta_contractor": "contractor", "meta_supervisor": "supervisor"}

#: The hole the site details are of: its key, with the community and the
#: reference its log gives.
SITE_OF = "site_hole"

#: What else is typed, ticked or photographed at one hole, by how its keys
#: begin: the supervision answers, remarks and field checks, the photographs
#: that go with them, the texts of the handover and the swing of the water
#: table. The identifier on the plate goes with the asset record.
AT_THE_HOLE = ("chk_", "rmk_", "fx_", "sup_evidence", "ho_", "seasonal_")
_ON_THE_PLATE = ("ho_sheet_asset", "ho_sheet_asset_prefilled")

#: The rows of the committee, as the Handover page's table holds them. They
#: and the language of the sheet are the village's.
_COMMITTEE = ("ho_committee_data", "ho_committee_rows")
_OF_THE_PEOPLE = (*_COMMITTEE, "ho_sheet_language")

#: What the pages keep only to draw those: a table's own edits, and the boxes.
_DRAWN = ("ho_committee", "field_checks")
_BOXES = ("chkw_", "rmkw_", "upload_ev_")

#: The hole whose asset record and issued documents the session holds.
RECORDS_OF = "asset_hole"

#: The asset record as the app last drafted it, while nobody has recorded
#: anything on it.
DRAFTED = "asset_draft"

#: The pumping test the discharges typed are of, None for the one that a
#: project file brought with them, and those typed for others.
TEST_IN_HAND = "pump_test_in_hand"
DISCHARGES = "pump_discharges"

#: The stages that are signed, as the workspace names them.
STAGES = {"design": "Design", "quality": "Water quality", "costing": "Costing & BoQ"}

_TEXT = ("value", "recommended", "signatory", "at", "reason")
_SITE = {**OF_THE_HOLE, **OF_THE_VILLAGE, **OF_THE_PROJECT}


def hole_key(log) -> str:
    """What one hole is told from another by. A reference alone is not
    enough: every village's first borehole is "BH-1", and many a log gives
    none. The position and the day the drilling began tell two such holes of
    one village and one depth apart, where the log records them. The browser
    app's C.holeKey gives the same text."""
    site = log.site
    placed = site.easting is not None and site.northing is not None
    parts = (*_named(log), f"{site.easting:.0f} E, {site.northing:.0f} N" if placed else "", log.start_date)
    return "; ".join(part for part in parts if part) or "borehole"


def _named(log) -> tuple[str, str, str]:
    return log.site.community, log.borehole_ref, f"{log.total_depth_m:g} m" if log.total_depth_m else ""


def hole_names(sheet) -> tuple[str, str]:
    """The community and the reference a sheet names its hole by, to be
    compared with another's: two sheets with both, and both the same, are of
    one hole."""
    return sheet.site.community.strip().casefold(), sheet.borehole_ref.strip().casefold()


def key_among(kept, log) -> str:
    """The key ``log``'s hole has among those of ``kept``: its own, or that
    of another reading of its log, which names the same community and the same
    reference. What was put away under a log put right is this hole's when
    the first version of that log is opened again."""
    hole, named = hole_key(log), _named(log)[:2]
    if hole in kept or not all(named):
        return hole
    start = "; ".join((*named, "")).casefold()
    return next((key for key in kept if f"{key}; ".casefold().startswith(start)), hole)


def _older_key(log) -> str:
    """The key a project file has from before the position and the start date
    were part of it. Its commas tell it from the key of a hole that records
    neither, whose screens another hole of the village must not take."""
    return ", ".join(part for part in _named(log) if part) or "borehole"


def take_hole(session: MutableMapping, log) -> None:
    """Make ``log``'s hole the one in hand; None while there is no log: none
    has been read yet, or the last one was removed.

    The screens and the signatures are kept by hole already; only what an
    older project file kept is brought under the hole's key of today. What
    was typed for the last hole is put away under that hole's key, and what
    was typed for this one comes back if it has been in hand before, so that
    a wrong file in the drilling log box destroys nothing.

    What is typed before there is a log is not another hole's. A static
    water level is meant for the log to come, since nothing else uses it. An
    overburden is a plan's, and gives way to what the log records.

    A box with nothing typed in it holds 0, and is given that: a box on
    screen goes on showing, and using, what is only taken out of the session.
    """
    last = session.get(IN_HAND)
    if log is None and not last:
        session[IN_HAND] = ""
        return
    hole = hole_key(log) if log is not None else ""
    kept = {key: dict(entry) for key, entry in (session.get(KEPT) or {}).items()}
    older = _older_key(log) if log is not None else ""
    if older in kept and hole not in kept:
        kept[hole] = kept.pop(older)
        session[KEPT] = kept
    if last == hole:
        return
    session[IN_HAND] = hole
    if last is None:
        return
    if last:
        # a level the pumping test put in its box was typed by nobody
        kept.setdefault(last, {})["typed"] = {
            key: session.get(key) for key in TYPED
            if key != "design_swl" or session.get(key) != session.get("design_swl_prefilled")}
        session["design_swl"] = 0.0
    session["cost_overburden"] = 0.0
    session.update(_depths(kept.get(hole, {}).pop("typed", None)))
    session[KEPT] = clean_kept(kept)


def same_place(session, log) -> bool:
    """Whether the site details are of ``log``'s hole, or can be. A file with
    nothing of a hole in it is no other hole."""
    held, hole = session.get(SITE_OF), hole_key(log)
    return not held or held[0] == hole or hole == "borehole"


def take_site(session: MutableMapping, log, blank: dict) -> bool:
    """Let the site details typed go with the hole, as its screens do; True
    where they were another hole's. ``blank`` holds the boxes, empty.

    They stayed under the next hole's log: its handover report and its asset
    record named the last one's village and position, and its completion
    report, which reads the log, its own. What was typed of where the last
    hole is goes, and comes back with its log; what was typed of the village
    stays for another hole there, and what was typed of the project where the
    new log says nothing of it. A log that names the same community and the
    same reference is the same hole's, corrected.
    """
    held, hole, same = session.get(SITE_OF) or ("", "", ""), hole_key(log), same_place(session, log)
    named = hole_names(log)
    if hole != "borehole":
        session[SITE_OF] = (hole, *named)
    if same or (all(named) and tuple(held[1:]) == named):
        return False
    kept = {key: dict(entry) for key, entry in (session.get(KEPT) or {}).items()}
    kept.setdefault(held[0], {})["site"] = {key: session.get(key) for key in _SITE}
    own = kept.get(key_among([key for key in kept if "site" in kept[key]], log), {}).pop("site", {})
    stays = [key for key, name in OF_THE_PROJECT.items() if not getattr(log.site, name)]
    village = str(session.get("meta_community") or "").strip().casefold()
    if not own and village in ("", log.site.community.strip().casefold() or village):
        stays += OF_THE_VILLAGE
    # the zone has no empty box, and says nothing without a position
    now = {**blank, **{key: session.get(key) or "" for key in stays}, **own}
    session.update({key: value for key, value in now.items() if value or key in blank})
    session[KEPT] = clean_kept(kept)
    return True


def take_answers(session: MutableMapping, last: tuple[str, str], log) -> bool:
    """Let what was typed, ticked and photographed at the last hole go with
    it, and come back with its log; True where there was any of it. ``last``
    is that hole's key and the community its log names.

    The next hole's supervision record had the last one's answers and
    photographs, and its handover report another village's committee. A
    committee stays for another hole in its village.
    """
    kept = {key: dict(entry) for key, entry in (session.get(KEPT) or {}).items()}
    held = {key: session.pop(key) for key in list(session) if _is_answer(key)}
    for key in list(session):
        if key in _DRAWN or str(key).startswith(_BOXES):
            session.pop(key)
    answers = _answers(held)
    if answers:
        kept.setdefault(last[0], {})["answers"] = answers
    own = kept.get(key_among([key for key in kept if "answers" in kept[key]], log), {}).pop("answers", {})
    if not own and last[1] and last[1] == hole_names(log)[0]:
        own = {key: held[key] for key in _OF_THE_PEOPLE if key in held}
    session.update(own)
    session[KEPT] = clean_kept(kept)
    # the swing has a value before anybody types one
    return any(not key.startswith("seasonal_") for key in answers if own.get(key) != answers[key])


def _is_answer(key) -> bool:
    return str(key).startswith(AT_THE_HOLE) and key not in (*_ON_THE_PLATE, *_DRAWN)


def _answers(held) -> dict:
    """What was typed at a hole, without what says nothing: an empty box, an
    answer still pending, a committee without a name."""
    from ..project_io import _evidence

    out = {}
    for key, value in held.items() if isinstance(held, dict) else ():
        if not isinstance(key, str) or not _is_answer(key):
            continue
        if key == "sup_evidence":
            value = _evidence(value)
        elif key in _COMMITTEE:
            rows = [{str(name): str(text or "") for name, text in row.items()}
                    for row in _items(value) if isinstance(row, dict)]
            value = rows if any(text for row in rows for name, text in row.items() if name != "Role") else None
        elif not isinstance(value, (str, int, float)) or value == "Pending":
            continue
        if value or (value == 0 and not isinstance(value, bool)):
            out[key] = value
    return out


def take_records(session: MutableMapping, hole: str, asset_id: str) -> bool:
    """Make ``hole``'s the asset record and the documents in hand; True where
    the last hole's were put away for them.

    They stayed where they were when another hole's log was loaded: the next
    borehole's handover sheet, and the record saved with its project, had the
    last one's identifier. A log that puts the borehole where a record says it
    is (``asset_id``, the identifier of the project's position now) is of the
    same borehole, corrected, and has that record's history.
    """
    last, session[RECORDS_OF] = session.get(RECORDS_OF), hole
    asset = session.get("asset_record")
    if not last or last == hole or (asset_id and (asset or {}).get("asset_id") == asset_id):
        return False
    kept = {key: dict(entry) for key, entry in (session.get(KEPT) or {}).items()}
    kept.setdefault(last, {}).update(asset=None if asset == session.get(DRAFTED) else asset,
                                     issued=session.get("issued_documents"))
    own = kept.get(hole, {})
    if asset_id and "asset" not in own:
        own = next((entry for entry in kept.values()
                    if (entry.get("asset") or {}).get("asset_id") == asset_id), own)
    session["asset_record"] = own.pop("asset", None)
    session["issued_documents"] = own.pop("issued", None) or []
    session[KEPT] = clean_kept(kept)
    return True


def pump_test_key(test) -> str:
    """What one pumping test is told from another by, for the discharges
    typed for it. A sheet that is corrected and read again is the same test,
    so the level the water stood at counts only where nothing else is
    recorded. The browser app's C.testKey gives the same text."""
    site, level = test.site, test.static_water_level_m
    placed = site.easting is not None and site.northing is not None
    named = [test.borehole_ref, f"{site.easting:.0f} E, {site.northing:.0f} N" if placed else "", site.date]
    if not any(named) and level is not None:
        named.append(f"{level:g} m")
    return "; ".join(part for part in (site.community, *named, test.test_type) if part) or "test"


def take_test(session: MutableMapping, test) -> None:
    """Make ``test`` the one the discharge boxes are of (``q_1`` and so on,
    by step). What was typed for the last test is put away with it, and what
    was typed for this one comes back.

    A box is given 0 and not taken out of the session: one that is on screen
    goes on showing what was typed in it, and sends it back with the next
    thing typed, so that a second borehole was analysed at the discharges of
    the first."""
    key = pump_test_key(test)
    last = session.get(TEST_IN_HAND, "")
    session[TEST_IN_HAND] = key
    if last in (None, key):
        return
    others = dict(session.get(DISCHARGES) or {})
    typed = {box: session[box] for box in list(session) if str(box).startswith("q_")}
    if last:
        others[last] = typed
    session.update({**dict.fromkeys(typed, 0.0), **others.pop(key, {})})
    session[DISCHARGES] = others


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
    kept[hole] = {**kept.get(hole, {}), "screens": screens, "decisions": decisions}
    session[KEPT] = clean_kept(kept)


def clean_kept(value) -> dict[str, dict]:
    """What is kept of every hole, or {} for anything else.

    What a project file brings can have been edited by hand, and what the
    workspace sends is a browser's: an interval that is not two depths, and a
    record without its value, its signatory or its date, are left out.
    Whether a screen fits the hole is the designer's to say, with a flag.
    """
    from ..registry import asset_from_dict
    from ..verification import clean_issue_records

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
        typed = _depths(held.get("typed"))
        if typed:
            entry["typed"] = typed
        site = _details(held.get("site"))
        if site:
            entry["site"] = site
        answers = _answers(held.get("answers"))
        if answers:
            entry["answers"] = answers
        asset = asset_from_dict(held.get("asset") or {})
        if asset is not None:
            entry["asset"] = asset.as_dict()
        issued = clean_issue_records(held.get("issued"))
        if issued:
            entry["issued"] = issued
        if entry:
            out[str(hole)] = entry
    return out


def _depths(typed) -> dict[str, float]:
    """The typed values that are a depth; an empty box holds none, or 0."""
    return _positive(typed if isinstance(typed, dict) else {}, TYPED)


def _positive(held: dict, keys) -> dict[str, float]:
    values = {key: held.get(key) for key in keys}
    return {key: float(value) for key, value in values.items()
            if isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value > 0}


def _details(site) -> dict[str, float | str]:
    """The site details typed, a zone with a position alone."""
    held = site if isinstance(site, dict) else {}
    out: dict[str, float | str] = {**_positive(held, ("meta_easting", "meta_northing"))}
    texts = [key for key in _SITE if isinstance(held.get(key), str) and (key != "meta_zone" or out)]
    return {**out, **{key: held[key] for key in texts if held[key]}}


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
    signature needs its value, its name and its time. ``detail``, the design
    or the bill that the recommendation stood for, is kept where there is one.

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
        for field in ("value", "recommended"):
            if text[field] == "a pending yield":
                text[field] = phrase("signoff.yield_pending")
    detail = record.get("detail")
    if isinstance(detail, str) and detail.strip():
        text["detail"] = detail
    return {"stage": stage, "status": record["status"], "clean": record.get("clean") is True, **text}
