"""Borehole cost estimation, pricing and bill of quantities.

Follows the RWSN Cost-Effective Boreholes methodology: line items
tagged by construction stage and resource category, cost kept apart
from price, and an editable unit rate catalogue.
"""

from .._lazy import lazy_exports as _lazy_exports
from .model import (
    DEFAULT_EXCHANGE_RATE_SLE_PER_USD,
    RESOURCE_CATEGORIES,
    STAGES,
    CostEstimate,
    CostLineItem,
    CostingInputs,
    RateItem,
    annulus_volume_m3,
    estimate_borehole_cost,
    cement_bags_for_seal,
    inputs_from_design,
    load_rates,
    overburden_basis,
)
from .enterprise import (
    DRAG_BIT,
    DRILL_STRING,
    HAMMER,
    HAMMER_BIT,
    LoanSummary,
    RigSpec,
    WearItem,
    loan_schedule,
    rig_cost_per_well,
    running_cost_overburden_per_m,
    running_cost_rock_per_m,
)
from .programme import ProgrammeEstimate, estimate_programme_cost
from .distribution import (
    CostDistribution,
    DepthSpread,
    ProgrammeDistribution,
    depth_spread,
    sample_cost,
    sample_programme_cost,
)

__all__ = [
    "DEFAULT_EXCHANGE_RATE_SLE_PER_USD",
    "RESOURCE_CATEGORIES",
    "STAGES",
    "CostEstimate",
    "CostLineItem",
    "CostingInputs",
    "RateItem",
    "annulus_volume_m3",
    "estimate_borehole_cost",
    "cement_bags_for_seal",
    "inputs_from_design",
    "load_rates",
    "overburden_basis",
    "plot_cost_breakdown",
    "plot_cost_distribution",
    "plot_programme_gantt",
    "ProgrammeEstimate",
    "estimate_programme_cost",
    "CostDistribution",
    "DepthSpread",
    "ProgrammeDistribution",
    "depth_spread",
    "sample_cost",
    "sample_programme_cost",
    "write_boq_workbook",
    "DRAG_BIT",
    "DRILL_STRING",
    "HAMMER",
    "HAMMER_BIT",
    "LoanSummary",
    "RigSpec",
    "WearItem",
    "loan_schedule",
    "rig_cost_per_well",
    "running_cost_overburden_per_m",
    "running_cost_rock_per_m",
]

# Deferred: these pull matplotlib, openpyxl or python-docx, which the
# analysis half of this package does not need. See groundwater._lazy.
_LAZY = {
    "plot_cost_breakdown": ".plots",
    "plot_cost_distribution": ".plots",
    "plot_programme_gantt": ".plots",
    "write_boq_workbook": ".export",
}

# The submodules stayed reachable as attributes of the package while
# the eager imports bound them; keep that true without importing them.
_LAZY_MODULES = (
    "model",
    "enterprise",
    "programme",
    "distribution",
    "plots",
    "export",
)

__getattr__, __dir__ = _lazy_exports(__name__, _LAZY, _LAZY_MODULES)
