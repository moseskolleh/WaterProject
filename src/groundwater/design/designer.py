"""Generate a borehole construction design from the available data.

Inputs are whatever exists at design time: the drilling log (lithology
intervals, water strikes, total depth), the VES interpretation (water
zones, recommended depth) when the hole is still to be drilled, the
static water level and the pumping test results when available.

The rules follow common Sierra Leone practice and RWSN professional
drilling guidance and live in :class:`~groundwater.config.DesignRules`
so they can be adjusted per client without touching code:

* plain casing from surface, screens set against the aquifer zones,
* screens kept below static water level by a configurable margin,
* a sump of plain casing below the lowest screen,
* gravel pack from the bottom to a margin above the top screen,
* backfill above the gravel pack up to the sanitary seal,
* cement sanitary seal from surface,
* casing stick-up above ground.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

from ..config import DesignRules
from ..models import DataFlag, DrillingLog
from ..text import phrase
from ..utils import and_join, sum_in_order
from ..ves.interpret import SiteInterpretation
from .lithology import affirmed, is_clayey, read_fractures
from .materials import rising_main_choice

# Lithology phrases that mark an interval as a screening target, and phrases
# that negate it. Matching is on whole words/phrases so a description like
# "dry, no water struck" is not screened just because it contains "water".
_AQUIFER_WORDS = {"fracture", "fractured", "fractures", "aquifer"}
_AQUIFER_PHRASES = ("water-bearing", "water bearing", "waterbearing",
                    "water strike", "water struck", "water inflow")
_NEGATION_PHRASES = ("no water", "not reached", "without water", "water table not")

#: The annular fill a design carries, decided by the annulus the hole and
#: casing leave: a filter pack needs 70 mm a side, anything can be placed
#: past 50 mm, and under that nothing can be poured without bridging.
ANNULUS_PACK_MIN_MM = 50.0
ANNULUS_FILTER_MIN_MM = 70.0

#: The deepest hole designed or priced. No borehole for a rural supply is near
#: it, and a depth typed with a digit too many is well past it.
MAX_TOTAL_DEPTH_M = 300.0


def design_depth_limits(rules: DesignRules) -> tuple[float, float]:
    """The least and the greatest total depth a design is made for. The least
    leaves 1 m for a screen between the seal and the sump: in a shallower
    hole the rules have nowhere to put one but inside the grout."""
    return rules.sanitary_seal_depth_m + 1.0 + rules.sump_length_m, MAX_TOTAL_DEPTH_M


def _pairs(screens_m) -> list[tuple[float, float]]:
    """Screens as (top, bottom) pairs of numbers, from the top down."""
    return sorted((float(top), float(bottom)) for top, bottom in screens_m or [])


def _screens_text(pairs: list[tuple[float, float]]) -> str:
    return and_join([f"{top:g}-{bottom:g} m" for top, bottom in pairs])


@dataclass
class CasingSegment:
    top_m: float
    bottom_m: float
    kind: str  # "plain" | "screen" | "sump"

    @property
    def length_m(self) -> float:
        return self.bottom_m - self.top_m


@dataclass
class BoreholeDesign:
    total_depth_m: float
    borehole_diameter_in: float
    casing_diameter_in: float
    casing_material: str
    segments: list[CasingSegment]
    gravel_pack: tuple[float, float]
    backfill: tuple[float, float]
    sanitary_seal: tuple[float, float]
    stickup_m: float
    screen_slot_mm: float
    water_strikes_m: list[float] = field(default_factory=list)
    static_water_level_m: float | None = None
    pump_intake_m: float | None = None
    design_basis: list[str] = field(default_factory=list)
    flags: list[DataFlag] = field(default_factory=list)
    # "gravel pack" (a filter pack, 70 mm or more a side), "formation
    # stabiliser" (placeable but too thin to filter) or "none" (an annulus
    # nothing can be poured into). The drawing, the summary and the bill of
    # quantities all read this; a 19 mm annulus used to carry a 2-4 mm pack
    # on every one of them.
    annular_fill: str = "gravel pack"
    annular_fill_material: str = ""
    annulus_mm: float = 0.0
    # the hole as it was drilled, (top, bottom, diameter) down it: more than
    # one where the log records a narrower bit further down
    drilled_sections: list[tuple[float, float, float]] = field(default_factory=list)
    # Who placed the screens: "rules", "analyst", or "log" where they are the
    # ones recorded as installed on it; and the screens the log records, None
    # before there is a log
    placed_by: str = "rules"
    # What set the pump intake where that is not the yield recommendation's
    # own depth: "seasonal", "analyst", "design" where it was moved out of a
    # screen, and "" where nobody said
    pump_intake_by: str = ""
    recorded_screens_m: list[tuple[float, float]] | None = field(default_factory=list)
    # What the design specifies for the rising main and how often it is
    # inspected, from the water quality sample (design/materials.py,
    # rising_main_choice). None on a design not built by design_borehole;
    # the bill of quantities then prices the handpump line as it is.
    rising_main: dict | None = None

    @property
    def as_built(self) -> bool:
        """The string is as built when the log records its screens as installed."""
        return self.placed_by == "log"

    @property
    def pump_intake_label(self) -> str:
        """The intake's name in a table: the recommended one, or the analyst's."""
        return (phrase("design.intake_row_analyst") if self.pump_intake_by == "analyst"
                else "Recommended pump intake")

    @property
    def construction_note(self) -> str:
        """How the construction was arrived at, printed under every drawing.

        Who placed the screens, and what the drilling log records of them.
        "The log records no casing string" was printed under a design of
        which the analyst had moved one of the screens it records.
        """
        if self.as_built:
            return phrase("design.note_as_built")
        recorded = self.recorded_screens_m
        record = (phrase("design.note_no_log") if recorded is None
                  else phrase("design.note_other_record", screens=_screens_text(recorded)) if recorded
                  else phrase("design.note_no_record"))
        if self.placed_by == "analyst":
            return phrase("design.note_analyst") + " " + record
        return record if recorded is None else phrase("design.note_rules") + " " + record

    @property
    def log_record(self) -> str:
        """What the log records instead, as the end of an item of the works;
        nothing where the string is the one it records."""
        if self.as_built:
            return ""
        recorded = self.recorded_screens_m
        if recorded is None:
            return phrase("design.record_no_log")
        return (phrase("design.record_other", screens=_screens_text(recorded)) if recorded
                else phrase("design.record_none"))

    @property
    def screens(self) -> list[CasingSegment]:
        return [s for s in self.segments if s.kind == "screen"]

    @property
    def total_screen_length_m(self) -> float:
        return sum_in_order(s.length_m for s in self.screens)

    @property
    def annular_fill_label(self) -> str:
        """What the annulus below the seal holds, for a drawing or a table."""
        if self.annular_fill == "none":
            return (f"no gravel pack: the {self.annulus_mm:.0f} mm annulus is too "
                    "thin to place one")
        if self.annular_fill == "formation stabiliser":
            return (f"formation stabiliser ({self.annular_fill_material}); the "
                    f"{self.annulus_mm:.0f} mm annulus is too thin for a filter pack")
        return f"gravel pack ({self.annular_fill_material})"

    def summary_rows(self) -> list[tuple[str, str]]:
        # depths print as written (14.5, not 14): the table used to round
        # 14.5 m to "14" beside a drawing that said 14.5
        rows = [
            ("Total depth", f"{self.total_depth_m:g} m"),
            ("Drilled diameter", ", ".join(
                f'{size:g}" to {bottom:g} m' for _, bottom, size in self.drilled_sections)
             if len(self.drilled_sections) > 1 else f'{self.borehole_diameter_in:g}"'),
            (
                "Casing",
                (f'{self.casing_diameter_in:g}" {self.casing_material}, stick-up '
                f"{self.stickup_m:g} m"),
            ),
            (
                "Screens" + (" (as installed)" if self.as_built else ""),
                "; ".join(f"{s.top_m:g}-{s.bottom_m:g} m" for s in self.screens)
                + f" (slot {self.screen_slot_mm:g} mm)",
            ),
            (
                "Annular fill",
                (f"{self.gravel_pack[0]:g}-{self.gravel_pack[1]:g} m: "
                 f"{self.annular_fill_label}"),
            ),
            # the fill can reach the seal, and "Backfill 20-20 m" was printed
            ("Backfill", f"{self.backfill[0]:g}-{self.backfill[1]:g} m"
             if self.backfill[1] > self.backfill[0] else "none"),
            (
                "Sanitary seal",
                f"{self.sanitary_seal[0]:g}-{self.sanitary_seal[1]:g} m cement grout",
            ),
        ]
        if self.static_water_level_m is not None:
            rows.append(("Static water level", f"{self.static_water_level_m:.2f} m"))
        if self.water_strikes_m:
            rows.append(
                ("Water strikes", ", ".join(f"{w:g} m" for w in self.water_strikes_m))
            )
        if self.pump_intake_m is not None:
            rows.append((self.pump_intake_label, f"{self.pump_intake_m:g} m"))
        return rows


def seal_depth_for(
    log: DrillingLog | None, rules: DesignRules, total_depth_m: float | None = None,
) -> float:
    """The cement seal: the recorded grout depth, never less than the rule.

    Dr Timbo's log records grouting to 20 m; the drawing showed a 6 m seal
    with a screen and a gravel pack inside the grouted interval.

    A grout recorded at or below the top of the sump cannot be what was
    placed: it leaves nowhere for a screen, and 70 m in a 60 m hole printed
    a "0-70 m" seal over "Annular fill 70-60 m". It is held at the top of
    the sump, and :func:`design_borehole` flags it as ``grout_too_deep``.
    """
    grout = float(getattr(log, "grouting_depth_m", None) or 0.0) if log else 0.0
    if total_depth_m is None and log is not None and log.total_depth_m:
        total_depth_m = float(log.total_depth_m)
    if total_depth_m is not None:
        grout = min(grout, max(total_depth_m - rules.sump_length_m, 0.0))
    return max(rules.sanitary_seal_depth_m, grout)


def logged_diameter_in(log: DrillingLog | None) -> float | None:
    """The drilled diameter the log records, from its diameter column.

    The deepest interval with a diameter is the production diameter; a
    hole reamed wider at the top is logged that way.
    """
    if log is None:
        return None
    with_diameter = [iv for iv in log.intervals if iv.bit_diameter_in]
    if not with_diameter:
        return None
    return float(max(with_diameter, key=lambda iv: iv.bottom_m).bit_diameter_in)


def drilled_sections(
    log: DrillingLog | None, total_depth_m: float, default_in: float,
) -> list[tuple[float, float, float]]:
    """The hole as it was drilled: ``(top, bottom, diameter)`` down it.

    From the diameter column of the log. A row with none was drilled with the
    bit of the row above it, and the rows above the first diameter with that
    one. A log that records no diameter is one hole of the default. The
    drawing used to take one diameter for the whole hole, so 10 inches to
    20 m over 6.5 inches was drawn as 6.5 inches from the surface.
    """
    sections: list[list[float]] = []
    rows = sorted((iv for iv in (log.intervals if log else []) if iv.bit_diameter_in),
                  key=lambda iv: iv.top_m)
    for iv in rows:
        size = float(iv.bit_diameter_in)
        if iv.top_m >= total_depth_m or (sections and sections[-1][2] == size):
            continue
        top = float(iv.top_m) if sections else 0.0
        if sections:
            sections[-1][1] = top
        sections.append([top, float(total_depth_m), size])
    if not sections:
        return [(0.0, float(total_depth_m), float(default_in))]
    return [(top, bottom, size) for top, bottom, size in sections]


def _interval_at(log: DrillingLog | None, depth: float):
    if log is None:
        return None
    for interval in log.intervals:
        if interval.top_m <= depth < interval.bottom_m:
            return interval
    return None


def _annular_fill(log: DrillingLog | None, rules: DesignRules) -> tuple[str, str, float, float]:
    """``(fill, material, annulus_mm, bore_in)``: what the annulus can hold.

    The same annulus rule the field checks apply (50 mm per side to place
    gravel, 70 mm for it to filter), on the diameter the log says was
    drilled, or the rule's when it records none. ``fill`` is ``"none"``,
    ``"formation stabiliser"`` or ``"gravel pack"``.
    """
    bore_in = logged_diameter_in(log) or rules.borehole_diameter_in
    # a casing wider than the hole leaves no annulus, not a negative one
    annulus_mm = max(bore_in - rules.casing_diameter_in, 0.0) * 25.4 / 2.0
    if annulus_mm < ANNULUS_PACK_MIN_MM:
        return "none", "", annulus_mm, bore_in
    if annulus_mm < ANNULUS_FILTER_MIN_MM:
        return "formation stabiliser", rules.gravel_pack_material, annulus_mm, bore_in
    return "gravel pack", rules.gravel_pack_material, annulus_mm, bore_in


def _screen_floor(log: DrillingLog | None, rules: DesignRules, swl: float | None,
                  total_depth: float) -> tuple[float, bool, str]:
    """``(floor, sealed, why)``: the shallowest depth a designed screen may
    start at, whether the seal rather than the static water level sets it,
    and what a sentence calls the seal's part of it.

    Below the seal, and below the fill the rules put above the top screen:
    a screen placed at the seal's foot had grout sitting on it, with the
    pack clamped to the seal and no word said. A hole too narrow for a fill
    keeps the seal alone. Moving the screen rather than shortening the pack
    is a choice (QUESTIONS.md item 24).
    """
    seal = seal_depth_for(log, rules, total_depth)
    swl_floor = (swl or 0.0) + rules.min_screen_below_swl_m
    fill = _annular_fill(log, rules)[0]
    pack = rules.gravel_pack_above_top_screen_m if fill != "none" else 0.0
    why = (phrase("design.under_seal", seal=seal, pack=pack, fill=fill) if pack > 0
           else f"the {seal:g} m grouted interval")
    return max(swl_floor, seal + pack), seal + pack >= swl_floor, why


@dataclass
class _Target:
    """One depth the log says is worth screening, and what became of it."""

    kind: str  # "strike", "zone" (a named fracture zone) or "interval"
    label: str  # "30 m", "49-52 m", "25-30 m"
    candidate: tuple[float, float]  # the screen asked for, before clipping
    clipped: tuple[float, float] | None = None
    # where the clip took the rest of it: "within the 20 m grouted interval"
    cut: list[str] = field(default_factory=list)

    @property
    def noun(self) -> str:
        return {"strike": "strike", "zone": "fracture zone"}.get(self.kind, "interval")


@dataclass
class _Targets:
    zones: list[tuple[float, float]]
    targets: list[_Target]
    # sentences that do not depend on what survives: a strike in clay or in
    # the grout, a clayey interval
    excluded: list[str]
    ves: list[str]


def _half_metres(zone: tuple[float, float]) -> tuple[float, float]:
    """A screen interval rounded inwards to the half metre, as every screen is."""
    return math.ceil(zone[0] * 2.0) / 2.0, math.floor(zone[1] * 2.0) / 2.0


def _target_zones(
    log: DrillingLog | None,
    interpretation: SiteInterpretation | None,
    swl: float | None,
    total_depth: float,
    rules: DesignRules,
) -> _Targets:
    """Candidate aquifer intervals from strikes, lithology and VES.

    The basis sentences are written from the zones that survive clipping,
    not from the candidates: a strike above the static-level floor used to
    leave "screens positioned against the water strikes (8 m)" in the client
    document beside "no aquifer intervals identified", and blocked the VES
    fallback while contributing no screen. Each candidate is kept with what
    the clip did to it, so :func:`_placement_basis` can say why a zone the log
    names is screened only in part, or not at all.
    """
    seal = seal_depth_for(log, rules, total_depth)
    # nothing is screened inside the grouted interval, whatever the log says
    # is wet there: the grout is there to keep that water out; nor in the
    # fill the rules put above the top screen
    floor, sealed, under_seal = _screen_floor(log, rules, swl, total_depth)
    sump_top = total_depth - rules.sump_length_m

    def clip_one(zone):
        top = math.ceil(max(zone[0], floor) * 2.0) / 2.0
        bottom = math.floor(min(zone[1], sump_top) * 2.0) / 2.0
        return (top, bottom) if bottom - top >= 1.0 else None

    def clip(candidates):
        return [c for c in (clip_one(zone) for zone in candidates) if c]

    def target(kind, label, first, candidate):
        cut = []
        if candidate[0] < floor:
            cut.append(
                f"within {under_seal}" if sealed
                else f"shallower than {floor:g} m, {rules.min_screen_below_swl_m:g} m "
                "below the static water level"
            )
        if candidate[1] > sump_top:
            cut.append(
                f"below the {total_depth:g} m bottom of the hole" if first >= total_depth
                else f"below the top of the {rules.sump_length_m:g} m sump, at {sump_top:g} m"
            )
        return _Target(kind, label, candidate, clip_one(candidate), cut)

    targets: list[_Target] = []
    excluded: list[str] = []
    if log is not None:
        for strike in log.water_strikes_m:
            host = _interval_at(log, strike)
            reasons = []
            if host is not None and is_clayey(host.description):
                reasons.append(
                    f"it is in {host.description.lower()}, a seepage horizon that "
                    "is cased and grouted off rather than screened"
                )
            if strike < seal:
                reasons.append(f"it lies within the {seal:g} m grouted interval")
            if reasons:
                excluded.append(
                    f"the {strike:g} m strike is not screened: " + " and ".join(reasons)
                )
                continue
            targets.append(target("strike", f"{strike:g} m", strike,
                                  (max(strike - 1.0, 0.0), strike + 5.0)))
        for interval in log.intervals:
            if any(neg in interval.description.lower() for neg in _NEGATION_PHRASES):
                continue  # e.g. "dry, no water struck" is not an aquifer
            # and "fresh granite, no fractures" is no fracture to screen
            text = affirmed(interval.description)
            words = set(re.findall(r"[a-z]+", text))
            hinted = (words & _AQUIFER_WORDS) or any(p in text for p in _AQUIFER_PHRASES)
            if not hinted:
                continue
            if is_clayey(interval.description):
                excluded.append(
                    f"the {interval.top_m:g}-{interval.bottom_m:g} m interval is not "
                    f"screened: {interval.description.lower()} is clayey ground"
                )
                continue
            # "fracture zone 49-52 m" on the 45-50 m row: the zone is the
            # target, with a margin, not the five metres it was logged on.
            # The screens used to cover one metre of that zone and none of
            # the next, which sat behind plain casing. A fracture phrase
            # whose depths cannot be read leaves the row a target as well,
            # rather than leaving it to plain casing.
            reading = read_fractures(interval.description, interval.top_m, interval.bottom_m)
            for top, bottom in reading.ranges:
                targets.append(target(
                    "zone", f"{top:g}-{bottom:g} m", top,
                    (top - rules.fracture_zone_margin_m,
                     bottom + rules.fracture_zone_margin_m),
                ))
            if reading.unread or not reading.ranges:
                targets.append(target(
                    "interval", f"{interval.top_m:g}-{interval.bottom_m:g} m",
                    interval.top_m, (interval.top_m, interval.bottom_m),
                ))
    # one target per thing the log names, however many rows name it
    seen: set[tuple[str, str]] = set()
    targets = [t for t in targets
               if not ((t.kind, t.label) in seen or seen.add((t.kind, t.label)))]
    clipped = [t.clipped for t in targets if t.clipped]
    ves: list[str] = []
    if not clipped and interpretation is not None and interpretation.water_zones:
        clipped = clip([(t, b) for t, b in interpretation.water_zones])
        if clipped:
            ves.append(
                "screens positioned against the low resistivity zones of the VES "
                "interpretation ("
                + ", ".join(f"{int(t)}-{int(b)} m" for t, b in interpretation.water_zones)
                + ")"
            )
    clipped.sort()
    merged: list[tuple[float, float]] = []
    for zone in clipped:
        if merged and zone[0] <= merged[-1][1] + 1.0:
            merged[-1] = (merged[-1][0], max(merged[-1][1], zone[1]))
        else:
            merged.append(zone)
    return _Targets(merged, targets, excluded, ves)


def _placement_basis(
    found: _Targets, screens: list[tuple[float, float]], rules: DesignRules,
) -> list[str]:
    """The basis sentences, written from the screens that are actually built.

    A zone clipped by the grout, the sump or the bottom of the hole, or
    trimmed away with the shallowest screens, used to stay in the basis as
    "screens positioned against the fracture zones the log names (16-18 m,
    49-52 m, 59-62 m), with 1 m of screen either side" beside a single
    48-53 m screen. Each target is now described by what covers it: in full,
    in part with the reason, or not at all with the reason.
    """
    margin = rules.fracture_zone_margin_m
    trim_reason = ("the screens were trimmed to 60 percent of the hole, keeping "
                   "the deepest sections")

    def covered(zone):
        pieces = [(max(zone[0], top), min(zone[1], bottom)) for top, bottom in screens
                  if min(zone[1], bottom) > max(zone[0], top)]
        if not pieces:
            return None
        return min(p[0] for p in pieces), max(p[1] for p in pieces)

    strikes, zones, intervals, partial, dropped = [], [], [], [], []
    for t in found.targets:
        cover = covered(t.clipped) if t.clipped else None
        trimmed = t.clipped is not None and cover != t.clipped
        why = []
        if t.cut and (cover is None or cover[0] > t.candidate[0] or cover[1] < t.candidate[1]):
            why.append(("it lies " if cover is None else "the rest of it lies ")
                       + " and ".join(t.cut))
        if trimmed:
            why.append(trim_reason)
        if cover is None:
            if why:
                dropped.append(f"the {t.label} {t.noun} is not screened: " + "; ".join(why))
            continue
        if t.kind == "strike":
            strikes.append(t.label)
        elif t.kind == "interval":
            intervals.append(t.label)
        elif cover == _half_metres(t.candidate):
            zones.append(t.label)
        else:
            partial.append(
                f"the {t.label} fracture zone is screened at {cover[0]:g}-{cover[1]:g} m, "
                f"not with {margin:g} m of screen either side: "
                + "; ".join(why or ["the screen is rounded to the half metre"])
            )
    basis = []
    if strikes:
        basis.append(
            "screens positioned against the water strikes recorded in the "
            "drilling log (" + ", ".join(strikes) + ")"
        )
    if zones:
        basis.append(
            "screens positioned against the fracture zones the log names ("
            + ", ".join(zones) + f"), with {margin:g} m of screen either side"
        )
    if intervals:
        basis.append(
            "screens positioned against the fractured or water-bearing intervals "
            "logged at " + ", ".join(intervals)
        )
    return basis + partial + found.excluded + dropped + found.ves


def design_borehole(
    log: DrillingLog | None = None,
    interpretation: SiteInterpretation | None = None,
    static_water_level_m: float | None = None,
    pump_intake_m: float | None = None,
    rules: DesignRules | None = None,
    total_depth_m: float | None = None,
    screens_m: list[tuple[float, float]] | None = None,
    pump_intake_floor_m: float | None = None,
    quality=None,
    pump_intake_by: str = "",
) -> BoreholeDesign:
    """Produce a construction design from the drilling log and/or VES model.

    ``screens_m`` overrides the automatic screen placement with intervals the
    analyst has chosen. The rest of the string - plain casing, sump, gravel
    pack, backfill and seal - is still assembled by the same rules, and the
    same checks still run, so an analyst-placed screen is validated exactly
    like a generated one rather than being taken on trust. Where none of them
    is in the hole, it is designed without them and a warning says so.

    A hole no design can be made for raises ``ValueError``: one with no total
    depth, or with one outside :func:`design_depth_limits`.

    ``pump_intake_floor_m`` is the shallowest depth the pumping test supports
    for the intake (see :func:`pump_intake_floor`). An intake that falls in a
    screen is moved up into plain casing only as far as that; without it, it
    is moved down or not at all. ``pump_intake_by`` says what set the intake
    where it is not the yield recommendation's own depth, for the reports:
    "seasonal" or "analyst".

    ``quality`` is the project's water quality assessment (or a bare
    sample), from which the design chooses the rising main material and its
    inspection interval (:func:`~groundwater.design.materials.rising_main_choice`);
    without one the design says that choice rests on no chemistry.
    """
    rules = rules or DesignRules()
    flags: list[DataFlag] = []

    if total_depth_m is None:
        if log is not None and log.total_depth_m:
            total_depth_m = float(log.total_depth_m)
        elif interpretation is not None:
            total_depth_m = float(interpretation.max_drilling_depth_m)
        else:
            raise ValueError(phrase("design.no_depth"))
    low, high = design_depth_limits(rules)
    if not low <= total_depth_m <= high:
        raise ValueError(phrase("design.depth_outside", depth=total_depth_m, low=low, high=high))

    swl = static_water_level_m

    # The analyst's screens, or else those the sheet records the crew set, and
    # then the drawing is an as-built record rather than a design. Screens put
    # back to where the log records them are the record again.
    recorded = _pairs(log.installed_screens_m) if log is not None else None
    placed = _pairs(screens_m)
    if placed == recorded:
        placed = []
    for placed_by, given in (("analyst", placed), ("log", recorded)):
        if not given:
            continue
        screens, basis, said = _given_screens(given, total_depth_m, rules, as_built=placed_by == "log")
        flags += said
        if not screens:
            continue
        return _assemble(
            screens=screens,
            basis=basis,
            flags=flags,
            total_depth_m=total_depth_m,
            swl=swl,
            pump_intake_m=pump_intake_m,
            pump_intake_floor_m=pump_intake_floor_m,
            pump_intake_by=pump_intake_by,
            rules=rules,
            log=log,
            placed_by=placed_by,
            recorded=recorded,
            quality=quality,
        )

    found = _target_zones(log, interpretation, swl, total_depth_m, rules)

    # screens: cover the zones, at least the default screen length overall
    screens: list[tuple[float, float]] = []
    for top, bottom in found.zones:
        screens.append((top, bottom))
    fallback: list[str] = []
    if not screens:
        # fall back: screen the bottom third of the hole below the SWL margin
        floor, sealed, under_seal = _screen_floor(log, rules, swl, total_depth_m)
        sump_top = max(total_depth_m - rules.sump_length_m, 0.0)
        bottom = sump_top
        # rounded to 0.5 m like every other screen top, so the summary does
        # not read "27-38 m" over a segment that carries 26.666...
        top = math.ceil(max(total_depth_m * 2.0 / 3.0, floor) * 2.0) / 2.0
        if bottom - top < 3.0:
            top = max(bottom - rules.screen_length_default_m, floor)
        if bottom - top < 1.0:
            # The static water level margin, or the recorded grout, plus the
            # sump leave no room for a valid screen. Clamp to a positive
            # interval just above the sump so the geometry stays valid (no
            # negative-length screen, no casing past the hole bottom) and
            # flag it loudly for manual review rather than emitting garbage.
            # The message names whichever of the two is in the way: a grout
            # recorded below the hole was blamed on the static water level.
            top = max(min(bottom - rules.screen_length_default_m, bottom - 1.0), 0.0)
            cause = (
                under_seal[0].upper() + under_seal[1:] if sealed
                else f"Static water level plus the {rules.min_screen_below_swl_m:g} m "
                "minimum screen depth"
            )
            flags.append(
                DataFlag(
                    "error",
                    "hole_too_shallow",
                    f"{cause} leaves no room for a screen above the sump "
                    f"in this {total_depth_m:g} m hole. Screen placement is a best "
                    "effort only - deepen the hole or revise the design manually.",
                )
            )
        screens = [(top, bottom)]
        # the targets the log names and the design could not screen are
        # listed above this sentence, so it does not say there were none
        fallback.append(
            ("none of the aquifer intervals identified from the data can be screened"
             if found.targets or found.excluded
             else "no aquifer intervals identified from the data")
            + "; screens default to the lower third of the hole"
        )
        flags.append(
            DataFlag(
                "warning",
                "default_screens",
                "Screen placement fell back to the lower third of the hole; "
                "review against the drilling observations.",
            )
        )

    # trim overall screen length to a sensible share of the hole
    total_screen = sum_in_order(b - t for t, b in screens)
    if total_screen > 0.6 * total_depth_m:
        # keep the deepest sections, which sit in the main fractured zone
        keep: list[tuple[float, float]] = []
        budget = 0.6 * total_depth_m
        for top, bottom in reversed(screens):
            length = bottom - top
            if budget <= 0:
                break
            if length > budget:
                top = bottom - budget
                length = budget
            keep.append((top, bottom))
            budget -= length
        screens = sorted(keep)
        flags.append(
            DataFlag(
                "info",
                "screen_trimmed",
                "Total screen length was trimmed to 60 percent of the hole, "
                "keeping the deepest aquifer sections.",
            )
        )

    return _assemble(
        screens=screens,
        basis=_placement_basis(found, screens, rules) + fallback,
        flags=flags,
        total_depth_m=total_depth_m,
        swl=swl,
        pump_intake_m=pump_intake_m,
        pump_intake_floor_m=pump_intake_floor_m,
        pump_intake_by=pump_intake_by,
        rules=rules,
        log=log,
        placed_by="rules",
        recorded=recorded,
        quality=quality,
    )


def pump_intake_floor(recommendation, submergence_m: float) -> float | None:
    """The shallowest pump intake the pumping test supports.

    That is the deepest level the test drew the water to, with the
    submergence margin under it: the floor the yield recommendation itself
    never sets the intake above. ``None`` when the test gives no level.
    """
    deepest = getattr(recommendation, "deepest_pumping_level_m", None)
    if deepest is None:
        return None
    return float(deepest) + float(submergence_m)


def _given_screens(
    pairs: list[tuple[float, float]],
    total_depth_m: float,
    rules: DesignRules,
    as_built: bool,
) -> tuple[list[tuple[float, float]], list[str], list[DataFlag]]:
    """Clean up given screen intervals without silently moving them.

    Intervals, from the top down, are clipped to the hole above the sump and
    merged where they touch. Anything the clipping actually changed is flagged
    rather than absorbed, because a screen that has quietly moved is worse
    than one that was refused. None left means that none of them is in this
    hole, and the design is made without them.

    Screens recorded as installed are a record, not a choice: two that meet
    stay two, and a clip is a warning that reaches the client documents. It
    used to be an info flag, so "48-54; 54-60 m" in a 60 m hole was printed
    "Screens (as installed) 48-58 m" without a word.
    """
    sump_top = total_depth_m - rules.sump_length_m
    cleaned: list[tuple[float, float]] = []
    flags: list[DataFlag] = []
    for top, bottom in pairs:
        clipped_top = max(0.0, min(top, sump_top))
        clipped_bottom = max(clipped_top, min(bottom, sump_top))
        if clipped_bottom - clipped_top < 0.5:
            flags.append(
                DataFlag(
                    "warning",
                    "screen_dropped",
                    f"A screen interval at {top:g}-{bottom:g} m does not fit above "
                    f"the {rules.sump_length_m:g} m sump and was dropped.",
                )
            )
            continue
        if (clipped_top, clipped_bottom) != (top, bottom):
            if as_built:
                flags.append(
                    DataFlag(
                        "warning",
                        "screen_clipped",
                        f"The screen recorded as installed at {top:g}-{bottom:g} m "
                        f"runs below the top of the {rules.sump_length_m:g} m sump "
                        f"the design rules place at {sump_top:g} m in this "
                        f"{total_depth_m:g} m hole; it is drawn as "
                        f"{clipped_top:g}-{clipped_bottom:g} m. Check the record "
                        "against the hole.",
                    )
                )
            else:
                flags.append(
                    DataFlag(
                        "info",
                        "screen_clipped",
                        f"Screen {top:g}-{bottom:g} m was clipped to "
                        f"{clipped_top:g}-{clipped_bottom:g} m to stay inside the hole "
                        "and above the sump.",
                    )
                )
        if cleaned and (clipped_top < cleaned[-1][1]
                        or (clipped_top == cleaned[-1][1] and not as_built)):
            cleaned[-1] = (cleaned[-1][0], max(cleaned[-1][1], clipped_bottom))
        else:
            cleaned.append((clipped_top, clipped_bottom))

    if not cleaned:
        flags = [DataFlag(
            "warning", "screens_left_out",
            phrase("design.record_left_out" if as_built else "design.placed_left_out",
                   screens=_screens_text(pairs), sump=rules.sump_length_m, depth=total_depth_m),
        )]
    # the record as the crew wrote it: where the drawing has had to differ
    # from it, a screen_clipped warning says how
    basis = [
        ("screens as installed, recorded on the drilling log (" if as_built
         else "screen intervals set by the analyst on the borehole section (")
        + ", ".join(f"{t:g}-{b:g} m" for t, b in (pairs if as_built else cleaned))
        + ")"
    ]
    return cleaned, basis, flags


def _assemble(
    *,
    screens: list[tuple[float, float]],
    basis: list[str],
    flags: list[DataFlag],
    total_depth_m: float,
    swl: float | None,
    pump_intake_m: float | None,
    rules: DesignRules,
    log: DrillingLog | None,
    placed_by: str,
    recorded: list[tuple[float, float]] | None,
    pump_intake_floor_m: float | None = None,
    pump_intake_by: str = "",
    quality=None,
) -> BoreholeDesign:
    """Build the casing string and annulus around a set of screen intervals."""
    as_built = placed_by == "log"
    segments: list[CasingSegment] = []
    cursor = 0.0
    sump_top = total_depth_m - rules.sump_length_m
    for top, bottom in screens:
        if top > cursor:
            segments.append(CasingSegment(cursor, top, "plain"))
        segments.append(CasingSegment(top, bottom, "screen"))
        cursor = bottom
    if cursor < sump_top:
        segments.append(CasingSegment(cursor, sump_top, "plain"))
    segments.append(CasingSegment(sump_top, total_depth_m, "sump"))

    top_screen = screens[0][0]
    seal_depth = seal_depth_for(log, rules, total_depth_m)
    grout = float(getattr(log, "grouting_depth_m", None) or 0.0) if log else 0.0
    if grout > 0 and grout >= sump_top:
        flags.append(
            DataFlag(
                "error",
                "grout_too_deep",
                f"The drilling log records grouting to {grout:g} m, at or below the "
                f"top of the sump at {sump_top:g} m in this {total_depth_m:g} m hole, "
                "which leaves nowhere below the grout for a screen. The seal is "
                f"drawn to {seal_depth:g} m; check the grouting depth on the log.",
            )
        )
    # A screen inside the grout is sealed off from the water it is there to
    # take. The design never places one there; a screen recorded as
    # installed, or placed by the analyst, can say otherwise, and 15-20 m of
    # an as-built screen inside a 20 m grout used to go unmentioned.
    for top, bottom in screens:
        if top < seal_depth:
            sealed = min(bottom, seal_depth) - top
            flags.append(
                DataFlag(
                    "warning",
                    "screen_in_grout",
                    (f"The screen recorded as installed at {top:g}-{bottom:g} m"
                     if as_built else f"The screen at {top:g}-{bottom:g} m")
                    + f" runs inside the {seal_depth:g} m grouted interval, which "
                    f"seals {sealed:g} m of it off"
                    + ("; the record of the grout or of the screen needs checking."
                       if as_built else "."),
                )
            )
    rule = rules.gravel_pack_above_top_screen_m
    # where the fill's top falls against the top screen: the rule's height,
    # unless the seal holds it lower. Compared to a nanometre, not to the
    # last bit: a screen at 17.4 m under a 15.4 m seal leaves 17.4 - 2 =
    # 15.399999999999999 m, and was flagged short of the 2 m it has; one at
    # 8.3 m under a 7.3 m seal and a 1 m rule left 7.300000000000001 m, and
    # the summary printed "Backfill 7.3-7.3 m".
    pack_top = top_screen - rule
    pack_held = seal_depth - pack_top > 1e-9
    gravel_top = pack_top if pack_top - seal_depth > 1e-9 else seal_depth
    margin = round(top_screen - seal_depth, 9) if pack_held else rule
    gravel = (gravel_top, total_depth_m)
    seal = (0.0, seal_depth)
    backfill = (seal_depth, gravel_top)

    # the drilled diameter is what the log says was drilled, not the rule's
    # default; the rule applies when the log records none
    diameter_source = " as logged" if logged_diameter_in(log) else ""

    # The same annulus rule the field checks apply (50 mm per side to place
    # gravel, 70 mm for it to filter). It used to raise a flag that reached
    # no document while the drawing, the summary and the bill of quantities
    # carried a 2-4 mm pack that cannot be poured through 19 mm. The fill
    # now follows the annulus, and every document follows the fill.
    fill, material, annulus_mm, bore_in = _annular_fill(log, rules)
    sections = drilled_sections(log, total_depth_m, bore_in)
    # Hard rock is often left open under a casing set at its top, in a hole
    # drilled through that casing. The rules put the string to the bottom,
    # and it does not go there.
    narrow = next((s for s in sections if s[2] <= rules.casing_diameter_in), None)
    if narrow is not None:
        values = {"casing": rules.casing_diameter_in, "hole": narrow[2]}
        flags.append(DataFlag("error", "casing_too_wide", (
            phrase("design.casing_too_wide", top=narrow[0], **values) if narrow[0] > 0
            else phrase("design.casing_too_wide_all", **values))))
    elif fill == "none":
        flags.append(
            DataFlag(
                "warning",
                "thin_annulus",
                f"A {rules.casing_diameter_in:g} inch casing in a "
                f"{bore_in:g} inch hole leaves {annulus_mm:.0f} mm "
                f"of annulus per side, under the {ANNULUS_PACK_MIN_MM:g} mm needed "
                "to place gravel without bridging "
                f"({ANNULUS_FILTER_MIN_MM:g} mm for a true filter pack), so no "
                "gravel pack is drawn or priced and the screen slot must suit "
                "the formation; use a larger bit or smaller casing to fit one.",
            )
        )
    elif fill == "formation stabiliser":
        flags.append(
            DataFlag(
                "info",
                "thin_annulus",
                f"The {annulus_mm:.0f} mm annulus meets the {ANNULUS_PACK_MIN_MM:g} mm "
                f"placement minimum but is under {ANNULUS_FILTER_MIN_MM:g} mm, so "
                "the annular fill acts as a formation stabiliser rather than a "
                "filter pack.",
            )
        )
    if fill != "none" and pack_held:
        # The basis said "2 m above the top screen" of a pack the seal held
        # level with it, or 5 m below it round a screen in the grout.
        flags.append(
            DataFlag(
                "warning",
                "gravel_pack_short",
                phrase("design.fill_short", fill=fill, top=gravel_top, seal=seal_depth,
                       screen=top_screen, rule=rule, need=seal_depth + rule),
            )
        )

    if narrow is not None:
        fill_sentence = phrase("design.fill_no_room", casing=rules.casing_diameter_in, hole=narrow[2],
                               top=narrow[0])
    elif fill == "none":
        fill_sentence = (
            f"no gravel pack: the {annulus_mm:.0f} mm annulus between the "
            f"{rules.casing_diameter_in:g} inch casing and the {bore_in:g} inch hole "
            "is too thin to place one, so the annulus below the seal is left to "
            "the formation"
        )
    else:
        where = ("design.fill_above" if margin > 0
                 else "design.fill_below" if margin < 0 else "design.fill_level")
        values = {"fill": fill, "material": material, "top": gravel[0]}
        if margin:
            values["margin"] = abs(margin)
        fill_sentence = phrase(where, **values)
    if grout > seal_depth:
        # held at the top of the sump: not what the log records
        seal_sentence = (
            f"cement grout from surface to {seal_depth:g} m, the top of the sump, "
            f"where the drilling log records {grout:g} m (see the design notes), "
            "with " + rules.apron_note
        )
    elif seal_depth > rules.sanitary_seal_depth_m:
        seal_sentence = (
            f"cement grout from surface to {seal_depth:g} m as recorded on the "
            f"drilling log (the rule's minimum is {rules.sanitary_seal_depth_m:g} m), "
            "with " + rules.apron_note
        )
    else:
        seal_sentence = (
            f"cement sanitary seal from surface to {seal_depth:g} m with "
            + rules.apron_note
        )
    hole_sentence = (f"{rules.casing_diameter_in:g} inch {rules.casing_material} casing in a "
                     f"{bore_in:g} inch hole{diameter_source}")
    if len(sections) > 1:
        hole_sentence = phrase(
            "design.hole_sections", casing=rules.casing_diameter_in, material=rules.casing_material,
            sections=", ".join(f"{size:g} inch to {bottom:g} m" for _, bottom, size in sections))
    # what the screens were held to, which is nothing where no static level is
    # recorded, and what a screen somebody else set does not always keep
    level_sentence = (f"screens kept at least {rules.min_screen_below_swl_m:g} m below the "
                      "static water level")
    if swl is None:
        level_sentence = phrase("design.swl_unknown")
    elif top_screen - swl < rules.min_screen_below_swl_m - 1e-9:
        level_sentence = phrase(
            "design.screen_near_swl" if top_screen >= swl else "design.screen_over_swl",
            distance=round(abs(top_screen - swl), 2), rule=rules.min_screen_below_swl_m)
    basis.extend([hole_sentence, fill_sentence, seal_sentence, level_sentence])

    if swl is not None and top_screen < swl:
        flags.append(
            DataFlag(
                "warning",
                "screen_above_swl",
                "The top screen is above the static water level; check the design.",
            )
        )

    # A pump intake inside a screen is moved into plain casing, downwards
    # where the string allows it (deeper is more submergence) and upwards
    # otherwise, by the same clearance the pumping rules use. The yield
    # recommendation cannot know where the screens are; the design can.
    held = ""
    typed = pump_intake_by == "analyst"
    if pump_intake_m is not None:
        hit = next(((t, b) for t, b in screens if t <= pump_intake_m <= b), None)
        if hit is not None:
            clearance = 1.0
            below = hit[1] + clearance
            above = hit[0] - clearance
            plain_below = below <= sump_top and not any(
                t <= below <= b for t, b in screens
            )
            plain_above = above > 0 and (swl is None or above > swl) and not any(
                t <= above <= b for t, b in screens
            )
            # Moving the intake up spends drawdown the yield was worked out
            # on. It goes up only as far as the deepest level the pumping
            # test reached plus the submergence margin, the floor the yield
            # itself holds to: a 40-68 m screen used to lift a 52 m intake to
            # 39 m, above the 42.3 m the test had drawn the water to, which
            # is the intake hydraulics-4 took out of the yield. Without that
            # floor there is nothing to check a shallower setting against.
            if plain_above and not plain_below:
                if pump_intake_floor_m is None:
                    held = (f"the plain casing above it, at {above:g} m, cannot be "
                            "checked against the level the pumping test reached")
                elif above < pump_intake_floor_m:
                    held = (f"the plain casing above it, at {above:g} m, is shallower "
                            f"than the {pump_intake_floor_m:g} m the pumping test "
                            "supports (the deepest level it reached with the "
                            "submergence margin)")
                if held:
                    plain_above = False
            moved = below if plain_below else (above if plain_above else None)
            if moved is not None:
                flags.append(
                    DataFlag(
                        "info",
                        "pump_intake_moved",
                        f"The pump intake of {pump_intake_m:g} m "
                        + ("set by the analyst" if typed else "from the yield recommendation")
                        + f" sits inside the {hit[0]:g}-{hit[1]:g} m screen; it is set at "
                        f"{moved:g} m, {clearance:g} m "
                        + ("below" if moved > pump_intake_m else "above")
                        + " that screen in plain casing, so the inflow is not "
                        "drawn across the pump.",
                    )
                )
                basis.append(
                    f"pump intake at {moved:g} m, in plain casing {clearance:g} m "
                    + ("below" if moved > pump_intake_m else "above")
                    + f" the {hit[0]:g}-{hit[1]:g} m screen rather than the "
                    f"{pump_intake_m:g} m the "
                    + ("analyst" if typed else "yield recommendation") + " asked for"
                )
                pump_intake_m, pump_intake_by = moved, "design"
    # a pump intake is written straight through from the caller; it used to
    # be accepted below the hole bottom, inside a screen or above the water
    if pump_intake_m is not None:
        if pump_intake_m > sump_top:
            flags.append(
                DataFlag(
                    "error",
                    "pump_intake_below_hole",
                    f"The pump intake at {pump_intake_m:g} m is below the top of the "
                    f"sump at {sump_top:g} m in a {total_depth_m:g} m hole; it cannot "
                    "be set there.",
                )
            )
        elif held:
            flags.append(
                DataFlag(
                    "warning",
                    "pump_intake_in_screen",
                    f"The pump intake at {pump_intake_m:g} m sits inside a screened "
                    "interval and is kept there: there is no plain casing below "
                    f"that screen above the sump, and {held}. Set the screens so "
                    "there is plain casing at a depth the test supports, or accept "
                    "the inflow drawn across the pump.",
                )
            )
        elif any(top <= pump_intake_m <= bottom for top, bottom in screens):
            flags.append(
                DataFlag(
                    "warning",
                    "pump_intake_in_screen",
                    f"The pump intake at {pump_intake_m:g} m sits inside a screened "
                    "interval; set it in plain casing above or below the screen so "
                    "the inflow is not drawn across the pump.",
                )
            )
        if swl is not None and pump_intake_m <= swl:
            flags.append(
                DataFlag(
                    "error",
                    "pump_intake_above_swl",
                    f"The pump intake at {pump_intake_m:g} m is at or above the static "
                    f"water level of {swl:g} m; the pump would run dry.",
                )
            )
        elif typed and pump_intake_floor_m is not None and pump_intake_m < pump_intake_floor_m:
            flags.append(DataFlag("warning", "pump_intake_too_shallow", phrase(
                "design.intake_too_shallow", intake=pump_intake_m, floor=pump_intake_floor_m)))

    return BoreholeDesign(
        total_depth_m=total_depth_m,
        borehole_diameter_in=bore_in,
        casing_diameter_in=rules.casing_diameter_in,
        casing_material=rules.casing_material,
        segments=segments,
        gravel_pack=gravel,
        backfill=backfill,
        sanitary_seal=seal,
        stickup_m=rules.stickup_m,
        screen_slot_mm=rules.screen_slot_mm,
        water_strikes_m=list(log.water_strikes_m) if log else [],
        static_water_level_m=swl,
        pump_intake_m=pump_intake_m,
        design_basis=basis,
        flags=flags,
        annular_fill=fill,
        annular_fill_material=material,
        annulus_mm=annulus_mm,
        drilled_sections=sections,
        placed_by=placed_by,
        pump_intake_by=pump_intake_by,
        recorded_screens_m=recorded,
        rising_main=rising_main_choice(quality, rules),
    )
