"""Borehole cost estimation following the RWSN costing methodology.

The structure follows the RWSN Borehole Costing Model (Heath, Carter
and Danert, Cost-Effective Boreholes Flagship) and the RWSN guide
"Costing and Pricing: a Guide for Water Well Drilling Enterprises":

- every cost line item carries a construction *stage* (mobilisation,
  drilling, casing, development, test pumping, water quality, wellhead)
  and a *resource category* (equipment, labour, consumables, fuel,
  vehicles), so the same items roll up along both axes;
- the model computes the actual *cost* of the borehole; the *price* is
  derived separately as cost plus overheads plus margin, keeping the
  contractor's cost and the client's price clearly apart;
- all amounts are stored in US dollars with a single exchange rate for
  display in the local currency, mirroring the reference-cell rule of
  the RWSN workbook.

Unit rates live in an editable CSV (``data/borehole_cost_items.csv``);
the bundled values are indicative and must be confirmed against local
Sierra Leone prices - no code change is needed to update them.
"""

from __future__ import annotations

import csv
import math
from dataclasses import dataclass, field, replace
from pathlib import Path

from .._resources import bundled_text
from ..config import DesignRules
from ..models import DataFlag
from ..registry import trim_field
from ..text import phrase
from ..utils import fmt_num, fmt_usd, sum_in_order

# Canonical stage order for tables and charts (the six RWSN cost
# components, with development and test pumping kept separate and the
# water quality sampling shown in its own stage).
STAGES = (
    "Siting",
    "Mobilisation",
    "Drilling",
    "Casing",
    "Development",
    "Test pumping",
    "Water quality",
    "Wellhead",
)

# The five RWSN resource categories.
RESOURCE_CATEGORIES = ("equipment", "labour", "consumables", "fuel", "vehicles")

# The stages an attempt that finds no water still pays for: the hole is
# sited, the rig set up and the hole drilled, then it is abandoned before
# casing, development, testing and the wellhead. The programme estimate, the
# cost distribution and the risk-loaded price all count a dry attempt so.
_DRY_STAGES = ("Siting", "Mobilisation", "Drilling")

#: A dry attempt does not pay this basis: the rig has made the journey.
_JOURNEY = "per_km_round_trip"

# Default exchange rate for display only (new Sierra Leonean leone per
# US dollar). Confirm against the current market rate.
DEFAULT_EXCHANGE_RATE_SLE_PER_USD = 23.0

#: The quantity basis that prices a rising main in place of the one the
#: handpump line includes (PLAN.md step 7.2), by material, lower case. Its
#: quantity is the rising main's length for each handpump, and nothing for a
#: material the design did not specify. A material with no basis here, or
#: none in the catalogue, is flagged on the estimate as unpriced.
RISING_MAIN_BASES = {"stainless steel": "per_m_rising_main_stainless_steel"}


# ---------------------------------------------------------------------------
# Rate catalogue
# ---------------------------------------------------------------------------

@dataclass
class RateItem:
    """One row of the unit rate catalogue."""

    code: str
    stage: str
    category: str
    item: str
    unit: str
    quantity_basis: str
    unit_cost_usd: float
    note: str = ""
    #: The ends of the triangle the cost distribution draws this rate from
    #: (PLAN.md step 3.4); ``unit_cost_usd`` is its likely value, the one the
    #: bill of quantities prices. None is the likely value itself, so a
    #: catalogue written before the spread was added prices without one.
    min_usd: float | None = None
    max_usd: float | None = None
    #: Rates in one group of ``borehole_cost_spread.yaml`` move together in
    #: the distribution: they share a cause (the pump price, a scarce
    #: material), so one draw places all of them. Blank is a group of its own.
    spread_group: str = ""

    def triangle(self) -> tuple[float, float, float]:
        """The rate's (minimum, likely, maximum)."""
        lo = self.unit_cost_usd if self.min_usd is None else self.min_usd
        hi = self.unit_cost_usd if self.max_usd is None else self.max_usd
        return lo, self.unit_cost_usd, hi

    def with_likely(self, value: float) -> RateItem:
        """This rate with its likely value edited, and its minimum and maximum
        scaled by the same factor, so an edited rate keeps its relative spread
        and its triangle stays around it. A rate whose likely value was zero
        has no spread to scale, and takes none."""
        value = float(value)
        lo, likely, hi = self.triangle()
        if likely == value:
            return replace(self)
        if likely == 0.0:
            return replace(self, unit_cost_usd=value, min_usd=value, max_usd=value)
        factor = value / likely
        return replace(self, unit_cost_usd=value, min_usd=lo * factor, max_usd=hi * factor)


def _price(direct: float, overheads: float, margin: float, vat: float) -> float:
    """The contract price with any VAT on a direct cost, worked out in the
    order CostEstimate works it out, so a borehole drawn at every likely rate
    is priced to the bit as the bill of quantities prices it."""
    total = direct + direct * overheads / 100.0
    price = total + total * margin / 100.0
    return price + price * vat / 100.0


def load_rates(path: str | Path | None = None) -> list[RateItem]:
    """Load the unit rate catalogue (bundled CSV unless a path is given).

    ``min_usd`` and ``max_usd`` may be missing, or blank, in a catalogue of
    one's own; the rate then has no spread. A minimum above the likely rate,
    or a maximum below it, is refused, naming the row.
    """
    text = bundled_text("borehole_cost_items.csv", path)
    rates: list[RateItem] = []

    def bound(row, key):
        value = (row.get(key) or "").strip()
        return float(value) if value else None

    for row in csv.DictReader(text.splitlines()):
        rate = RateItem(
            code=row["code"].strip(),
            stage=row["stage"].strip(),
            category=row["category"].strip().lower(),
            item=row["item"].strip(),
            unit=row["unit"].strip(),
            quantity_basis=row["quantity_basis"].strip(),
            unit_cost_usd=float(row["unit_cost_usd"]),
            note=(row.get("note") or "").strip(),
            min_usd=bound(row, "min_usd"),
            max_usd=bound(row, "max_usd"),
            spread_group=(row.get("spread_group") or "").strip(),
        )
        lo, likely, hi = rate.triangle()
        if not lo <= likely <= hi:
            raise ValueError(
                f"rate {rate.code}: the minimum {lo:g} and maximum {hi:g} must "
                f"bracket the likely rate {likely:g}"
            )
        rates.append(rate)
    return rates


# ---------------------------------------------------------------------------
# Inputs
# ---------------------------------------------------------------------------

@dataclass
class CostingInputs:
    """Quantities that drive the bill of quantities.

    Only ``total_depth_m`` is required; every derived field falls back
    to a documented rule of thumb and the assumption is recorded on the
    estimate so nothing is hidden.
    """

    total_depth_m: float
    overburden_m: float | None = None  # weathered zone drilled by rotary
    casing_m: float | None = None  # plain casing length
    screen_m: float | None = None  # screen length
    borehole_diameter_in: float = 6.5
    casing_diameter_in: float = 5.0
    gravel_interval_m: float | None = None  # gravel packed annulus length
    cement_bags: float | None = None  # sanitary seal and grout
    # Depth of the grout seal the cement is worked out for when cement_bags
    # is not given. None means the design rules' default; a caller working to
    # its own rules passes the rule it draws so the BoQ prices that seal.
    sanitary_seal_m: float | None = None
    crew_days: float | None = None  # days on site including moves
    development_hours: float = 6.0
    test_pumping_hours: float = 30.0  # step plus constant plus recovery
    mobilisation_distance_km: float = 0.0  # one way, base to site
    wq_samples: int = 1
    handpumps: int = 1  # set 0 when the pump is a separate contract
    # The rising main the design specifies in place of the one the handpump
    # line includes (PLAN.md step 7.2), and its length: blank prices the
    # handpump line as it is. The length is the pump intake depth; None
    # takes the total depth, the most it can be, and says so.
    rising_main_material: str = ""
    rising_main_m: float | None = None

    def resolved(self) -> tuple[CostingInputs, list[str]]:
        """Fill missing fields from rules of thumb; return the assumptions."""
        r = CostingInputs(**self.__dict__)
        assumptions: list[str] = []
        if r.overburden_m is None:
            r.overburden_m = default_overburden_m(r.total_depth_m)
            assumptions.append(
                f"Overburden thickness assumed {fmt_num(r.overburden_m)} m "
                "(half the total depth, at most 30 m); supply the real "
                "split from the drilling log or the VES interpretation."
            )
        r.overburden_m = min(r.overburden_m, r.total_depth_m)
        if r.screen_m is None:
            r.screen_m = 9.0
            assumptions.append("Screen length assumed 9 m (design default).")
        if r.casing_m is None:
            r.casing_m = default_casing_m(r.total_depth_m, r.screen_m)
            assumptions.append(
                f"Plain casing length taken as {fmt_num(r.casing_m)} m "
                "(total depth plus 0.5 m stick-up minus the screen length)."
            )
        if r.gravel_interval_m is None:
            r.gravel_interval_m = default_gravel_interval_m(r.total_depth_m)
            assumptions.append(
                f"Gravel packed interval assumed {fmt_num(r.gravel_interval_m)} m "
                "(from 15 m below ground to the bottom of the borehole)."
            )
        if r.cement_bags is None:
            # the seal the design rules draw, not a 15 m one nobody drew
            seal_m = (r.sanitary_seal_m if r.sanitary_seal_m is not None
                      else DesignRules().sanitary_seal_depth_m)
            r.cement_bags = cement_bags_for_seal(
                r.borehole_diameter_in, r.casing_diameter_in, seal_m
            )
            assumptions.append(
                f"Cement estimated at {fmt_num(r.cement_bags)} bags for a "
                f"{fmt_num(seal_m)} m grout seal (about 20 bags per cubic metre "
                "of annulus)."
            )
        if r.crew_days is None:
            r.crew_days = default_crew_days(r.total_depth_m)
            assumptions.append(
                f"Crew time assumed {fmt_num(r.crew_days)} days on site "
                "(drilling at 25 m per day plus four days for moving, "
                "set up, development, testing and completion)."
            )
        if r.rising_main_material and r.handpumps > 0 and r.rising_main_m is None:
            r.rising_main_m = r.total_depth_m
            assumptions.append(phrase("rising_main.length_assumed", depth=r.rising_main_m))
        return r, assumptions

    @property
    def bedrock_m(self) -> float:
        over = self.overburden_m if self.overburden_m is not None else 0.0
        return max(0.0, self.total_depth_m - over)

    @property
    def gravel_pack_m3(self) -> float:
        interval = self.gravel_interval_m or 0.0
        return annulus_volume_m3(
            self.borehole_diameter_in, self.casing_diameter_in, interval, allowance=1.3
        )


# The rules of thumb that fill a quantity nobody supplied, as functions of
# the depth: the cost distribution (costing/distribution.py) applies them
# again at every depth it draws, so they are written once, here.

def default_overburden_m(depth_m: float) -> float:
    """Half the total depth, at most 30 m."""
    return min(30.0, 0.5 * depth_m)


def overburden_basis(log=None, interpretation=None,
                     total_depth_m: float | None = None) -> tuple[float, str] | None:
    """The overburden to split the drilling at, and the sentence saying why.

    The drilling log comes first: the driller saw where the rock starts.
    Without one, or where its words do not say, the depth to basement of the
    sounding ranked first (``interpretation``) stands in. ``None`` leaves the
    split to the rule of thumb, which :meth:`CostingInputs.resolved` records
    as an assumption. ``total_depth_m`` is the hole that is priced: no more
    of it than it has is overburden, and the sentence says so. Both apps split
    the bill here, so one project is not priced two ways.
    """
    from ..design.lithology import overburden_thickness_m

    read = overburden_thickness_m(log.intervals) if log is not None else None
    hole = math.inf if total_depth_m is None else float(total_depth_m)
    if read is not None:
        over, reaches_rock = read
        if reaches_rock and over >= hole:
            return hole, phrase("costing.split_log_deep", over=over, depth=hole)
        if reaches_rock:
            return over, phrase("costing.split_log", over=over)
        if total_depth_m is not None and over < hole:
            return over, phrase("costing.split_log_short", over=over)
        return min(over, hole), phrase("costing.split_log_no_rock", over=min(over, hole))
    basement = getattr(interpretation, "depth_to_basement_m", None)
    if basement is None:
        return None
    if basement >= hole:
        return hole, phrase("costing.split_sounding_deep", over=basement, depth=hole)
    return basement, phrase("costing.split_sounding", over=basement)


def default_casing_m(depth_m: float, screen_m: float) -> float:
    """The total depth plus 0.5 m of stick-up, less the screen."""
    return max(0.0, depth_m + 0.5 - screen_m)


def default_gravel_interval_m(depth_m: float) -> float:
    """From 15 m below ground to the bottom of the borehole."""
    return max(0.0, depth_m - 15.0)


def default_crew_days(depth_m: float) -> int:
    """Drilling at 25 m a day, plus four days for moving, set-up,
    development, testing and completion."""
    return math.ceil(depth_m / 25.0) + 4


def cement_bags_for_seal(
    borehole_diameter_in: float, casing_diameter_in: float, seal_m: float
) -> float:
    """Bags of cement for a grout seal over ``seal_m`` of annulus.

    About 20 bags per cubic metre of annulus, never fewer than four: a seal
    is mixed by the bag and a thin one still needs a batch.
    """
    return _cement_bags(annulus_volume_m3(borehole_diameter_in, casing_diameter_in, seal_m))


def _cement_bags(volume_m3: float) -> float:
    return max(4.0, float(math.ceil(volume_m3 * 20.0)))


def _seal_volume_m3(design) -> float:
    """The annulus the drawn seal fills, at each diameter the hole was
    drilled at: a hole of 10 inches to 20 m over 6.5 inches used to be
    priced for the cement of a 6.5 inch one."""
    top, bottom = design.sanitary_seal
    sections = getattr(design, "drilled_sections", None) or [
        (0.0, design.total_depth_m, design.borehole_diameter_in)]
    return sum_in_order(
        annulus_volume_m3(size, design.casing_diameter_in, min(bottom, base) - max(top, start))
        for start, base, size in sections)


def annulus_volume_m3(
    borehole_diameter_in: float,
    casing_diameter_in: float,
    interval_m: float,
    allowance: float = 1.0,
) -> float:
    """Volume of the borehole/casing annulus over an interval.

    ``allowance`` covers washout and placement losses (a 1.3 factor is
    common for gravel pack ordering).
    """
    to_m = 0.0254
    d_bore = borehole_diameter_in * to_m
    d_casing = casing_diameter_in * to_m
    area = math.pi / 4.0 * max(0.0, d_bore**2 - d_casing**2)
    return area * max(0.0, interval_m) * allowance


def inputs_from_design(design, *, mobilisation_distance_km: float = 0.0,
                       overburden_m: float | None = None) -> CostingInputs:
    """Pre-fill costing quantities from a :class:`BoreholeDesign`.

    Casing and screen lengths, diameters and the gravel packed interval
    come straight from the design so the bill of quantities always
    matches the drawing.
    """
    screen_m = design.total_screen_length_m
    casing_m = max(
        0.0,
        design.total_depth_m + design.stickup_m - screen_m,
    )
    gravel_top, gravel_bottom = design.gravel_pack
    # an annulus too thin to take a pack is priced as none: the bill used
    # to carry gravel the drawing's own flag said could not be placed
    packed = getattr(design, "annular_fill", "gravel pack") != "none"
    # the rising main the water calls for, over the pump intake depth
    choice = getattr(design, "rising_main", None) or {}
    upgraded = bool(choice.get("upgraded"))
    return CostingInputs(
        total_depth_m=design.total_depth_m,
        overburden_m=overburden_m,
        casing_m=casing_m,
        screen_m=screen_m,
        borehole_diameter_in=design.borehole_diameter_in,
        casing_diameter_in=design.casing_diameter_in,
        gravel_interval_m=max(0.0, gravel_bottom - gravel_top) if packed else 0.0,
        # the cement follows the drawing's seal, so the BoQ prices what the
        # completion report shows
        cement_bags=_cement_bags(_seal_volume_m3(design)),
        mobilisation_distance_km=mobilisation_distance_km,
        rising_main_material=str(choice.get("material", "")) if upgraded else "",
        rising_main_m=design.pump_intake_m if upgraded else None,
    )


# ---------------------------------------------------------------------------
# Estimate
# ---------------------------------------------------------------------------

@dataclass
class CostLineItem:
    """One priced line of the bill of quantities."""

    code: str
    stage: str
    category: str
    item: str
    unit: str
    quantity: float
    unit_cost_usd: float
    note: str = ""
    #: the rate's quantity basis, so that the journey from the base can be
    #: told from the other mobilisation lines
    quantity_basis: str = ""

    @property
    def amount_usd(self) -> float:
        return self.quantity * self.unit_cost_usd


@dataclass
class CostEstimate:
    """A complete borehole cost estimate with both RWSN roll-ups."""

    items: list[CostLineItem]
    inputs: CostingInputs
    overheads_percent: float
    margin_percent: float
    contingency_percent: float
    exchange_rate_sle_per_usd: float
    vat_percent: float = 0.0
    assumptions: list[str] = field(default_factory=list)
    flags: list[DataFlag] = field(default_factory=list)

    # ---- roll-ups ------------------------------------------------------

    @property
    def direct_cost_usd(self) -> float:
        return sum_in_order(i.amount_usd for i in self.items)

    @property
    def overheads_usd(self) -> float:
        return self.direct_cost_usd * self.overheads_percent / 100.0

    @property
    def total_cost_usd(self) -> float:
        """The contractor's full cost (direct plus overheads)."""
        return self.direct_cost_usd + self.overheads_usd

    @property
    def margin_usd(self) -> float:
        return self.total_cost_usd * self.margin_percent / 100.0

    @property
    def price_usd(self) -> float:
        """A sustainable contract price: cost plus margin."""
        return self.total_cost_usd + self.margin_usd

    @property
    def cost_per_meter_usd(self) -> float:
        """Total cost per drilled metre, the sector's comparison figure."""
        depth = self.inputs.total_depth_m
        return self.total_cost_usd / depth if depth else 0.0

    @property
    def vat_usd(self) -> float:
        return self.price_usd * self.vat_percent / 100.0

    @property
    def price_with_vat_usd(self) -> float:
        return self.price_usd + self.vat_usd

    @property
    def contingency_usd(self) -> float:
        return self.price_with_vat_usd * self.contingency_percent / 100.0

    @property
    def budget_usd(self) -> float:
        """Client-side planning budget: price (with any VAT) plus contingency."""
        return self.price_with_vat_usd + self.contingency_usd

    @property
    def dry_attempt_direct_usd(self) -> float:
        """The direct cost of an attempt that finds no water: its siting,
        set-up and drilling lines, without the journey from the base, which
        the rig makes once. Added stage by stage, as the programme estimate
        adds them."""
        totals = {stage: 0.0 for stage in _DRY_STAGES}
        for item in self.items:
            if item.stage in totals and item.quantity_basis != _JOURNEY:
                totals[item.stage] += item.amount_usd
        return sum_in_order(totals[stage] for stage in _DRY_STAGES)

    @property
    def dry_attempt_price_usd(self) -> float:
        """A dry attempt priced as the borehole is: the overheads, margin and
        any VAT on :attr:`dry_attempt_direct_usd`."""
        return _price(self.dry_attempt_direct_usd, self.overheads_percent,
                      self.margin_percent, self.vat_percent)

    def price_per_successful_well_usd(
        self, success_rate_percent: float, failed_attempt_usd: float | None = None
    ) -> float:
        """Risk loaded price under a no water no pay contract.

        The client pays nothing for an attempt that finds no water, so the
        price of each successful well carries the attempts expected to fail
        before it: (1 - p) / p of them at a success rate p, each at
        ``failed_attempt_usd``. By default that is
        :attr:`dry_attempt_price_usd`, the dry attempt the programme
        estimate and the cost distribution count: siting, set-up and
        drilling, priced with the estimate's overheads, margin and VAT.

        RWSN's pricing guide (Costing and Pricing, Publication 2014-12)
        tells a driller paid only for successful wells to "increase the
        price of each successful well to cover your costs", and gives no
        formula. What a failure costs is what has been done to the hole by
        the time it is judged, which the contract and the ground decide:
        the same guide warns that "when mud drilling in sediments you will
        only know if you have been successful once you have installed your
        casing and screens". Such a contract should pass that price here.
        Passing :attr:`price_with_vat_usd` prices every failure as a whole
        completed borehole, journey, handpump and all, which is what this
        returned before (the price over the success rate): 10,272 against
        9,232 for a 60 m hole at 80 percent.
        """
        if not 0 < success_rate_percent <= 100:
            raise ValueError("success rate must be in (0, 100]")
        failed = self.dry_attempt_price_usd if failed_attempt_usd is None else failed_attempt_usd
        if not (math.isfinite(failed) and failed >= 0.0):
            raise ValueError("the price of a failed attempt must be a number, 0 or more")
        p = success_rate_percent / 100.0
        return self.price_with_vat_usd + failed * ((1.0 - p) / p)

    def in_local(self, usd: float) -> float:
        return usd * self.exchange_rate_sle_per_usd

    def by_stage(self) -> list[tuple[str, float]]:
        totals = {stage: 0.0 for stage in STAGES}
        for item in self.items:
            totals.setdefault(item.stage, 0.0)
            totals[item.stage] += item.amount_usd
        return [(s, v) for s, v in totals.items() if v > 0]

    def by_category(self) -> list[tuple[str, float]]:
        totals = {cat: 0.0 for cat in RESOURCE_CATEGORIES}
        for item in self.items:
            totals.setdefault(item.category, 0.0)
            totals[item.category] += item.amount_usd
        return [(c, v) for c, v in totals.items() if v > 0]

    def boq_rows(self) -> list[dict]:
        rows = []
        for item in sorted(
            self.items,
            key=lambda i: (STAGES.index(i.stage) if i.stage in STAGES else 99, i.code),
        ):
            rows.append(
                {
                    "Code": item.code,
                    "Stage": item.stage,
                    "Item": item.item,
                    "Unit": item.unit,
                    "Quantity": round(item.quantity, 2),
                    "Rate (USD)": round(item.unit_cost_usd, 2),
                    "Amount (USD)": round(item.amount_usd, 2),
                }
            )
        return rows

    def summary_rows(self) -> list[tuple[str, str, str]]:
        def pair(usd: float) -> tuple[str, str]:
            return fmt_usd(usd), fmt_usd(self.in_local(usd))

        rows = [
            ("Direct works cost", *pair(self.direct_cost_usd)),
            (f"Overheads ({self.overheads_percent:g}%)", *pair(self.overheads_usd)),
            ("Total cost", *pair(self.total_cost_usd)),
            ("Cost per metre drilled", *pair(self.cost_per_meter_usd)),
            (f"Margin ({self.margin_percent:g}%)", *pair(self.margin_usd)),
            ("Contract price", *pair(self.price_usd)),
        ]
        if self.vat_percent:
            rows += [
                (f"VAT/GST ({self.vat_percent:g}%)", *pair(self.vat_usd)),
                ("Price including VAT", *pair(self.price_with_vat_usd)),
            ]
        rows += [
            (
                f"Contingency ({self.contingency_percent:g}%)",
                *pair(self.contingency_usd),
            ),
            ("Planning budget", *pair(self.budget_usd)),
        ]
        return rows


def _quantity(basis: str, inputs: CostingInputs) -> float | None:
    """Quantity for a rate item, or None when the basis is unknown."""
    return _quantity_table(inputs).get(basis)


def _rising_main_basis(material: str) -> str | None:
    """The quantity basis that prices ``material`` as a rising main, if any,
    its case and the blanks at its ends ignored as risingMainBasis ignores them."""
    return RISING_MAIN_BASES.get(trim_field(material).lower())


def _quantity_table(inputs: CostingInputs) -> dict[str, float]:
    """The quantity of every basis the estimate knows, for ``inputs``
    resolved."""
    chosen = _rising_main_basis(inputs.rising_main_material)
    rising = (inputs.rising_main_m or 0.0) * float(inputs.handpumps)
    table = {
        "lump_sum": 1.0,
        "per_km_round_trip": 2.0 * inputs.mobilisation_distance_km,
        "per_crew_day": inputs.crew_days or 0.0,
        "per_m_drilled": inputs.total_depth_m,
        "per_m_overburden": inputs.overburden_m or 0.0,
        "per_m_bedrock": inputs.bedrock_m,
        "per_m_casing": inputs.casing_m or 0.0,
        "per_m_screen": inputs.screen_m or 0.0,
        "per_m3_gravel": inputs.gravel_pack_m3,
        "per_bag_cement": inputs.cement_bags or 0.0,
        "per_hour_development": inputs.development_hours,
        "per_hour_test": inputs.test_pumping_hours,
        "per_sample": float(inputs.wq_samples),
        "per_handpump": float(inputs.handpumps),
    }
    for basis in RISING_MAIN_BASES.values():
        table[basis] = rising if basis == chosen else 0.0
    return table


def estimate_borehole_cost(
    inputs: CostingInputs,
    rates: list[RateItem] | None = None,
    *,
    overheads_percent: float = 15.0,
    margin_percent: float = 20.0,
    contingency_percent: float = 10.0,
    vat_percent: float = 0.0,
    exchange_rate_sle_per_usd: float = DEFAULT_EXCHANGE_RATE_SLE_PER_USD,
) -> CostEstimate:
    """Build the bill of quantities and roll it up to a cost and a price.

    Percentage defaults follow the RWSN costing and pricing guidance
    for drilling enterprises: overheads on top of direct works cost,
    then a margin that keeps the business viable; the contingency is a
    client-side planning allowance, shown separately so the contract
    price stays honest.
    """
    if inputs.total_depth_m <= 0:
        raise ValueError("total depth must be positive")
    resolved, assumptions = inputs.resolved()
    rates = rates if rates is not None else load_rates()
    items: list[CostLineItem] = []
    flags: list[DataFlag] = []
    for rate in rates:
        quantity = _quantity(rate.quantity_basis, resolved)
        if quantity is None:
            flags.append(
                DataFlag(
                    "warning",
                    "unknown_quantity_basis",
                    f"Rate {rate.code} uses unknown quantity basis "
                    f"'{rate.quantity_basis}' and was skipped.",
                    context=rate.code,
                )
            )
            continue
        if quantity <= 0:
            continue
        items.append(
            CostLineItem(
                code=rate.code,
                stage=rate.stage,
                category=rate.category,
                item=rate.item,
                unit=rate.unit,
                quantity=quantity,
                unit_cost_usd=rate.unit_cost_usd,
                note=rate.note,
                quantity_basis=rate.quantity_basis,
            )
        )
    if (resolved.rising_main_material and resolved.handpumps > 0
            and (resolved.rising_main_m or 0.0) > 0):
        basis = _rising_main_basis(resolved.rising_main_material)
        if basis is None or not any(rate.quantity_basis == basis for rate in rates):
            # fail closed: the bill still carries the handpump line's main
            flags.append(DataFlag(
                "warning", "rising_main_unpriced",
                phrase("rising_main.unpriced", material=resolved.rising_main_material),
            ))
    if resolved.mobilisation_distance_km <= 0:
        flags.append(
            DataFlag(
                "info",
                "no_mobilisation_distance",
                "Mobilisation distance is zero; transport costs are not "
                "included. Enter the one way distance from the "
                "contractor's base to the site.",
            )
        )
    return CostEstimate(
        items=items,
        inputs=resolved,
        overheads_percent=overheads_percent,
        margin_percent=margin_percent,
        contingency_percent=contingency_percent,
        vat_percent=vat_percent,
        exchange_rate_sle_per_usd=exchange_rate_sle_per_usd,
        assumptions=assumptions,
        flags=flags,
    )
