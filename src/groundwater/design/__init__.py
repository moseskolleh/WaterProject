"""Borehole design: construction plan generation and schematic drawing."""

from .._lazy import lazy_exports as _lazy_exports
from .designer import (
    MAX_TOTAL_DEPTH_M,
    BoreholeDesign,
    CasingSegment,
    design_borehole,
    design_depth_limits,
    drilled_sections,
    logged_diameter_in,
    pump_intake_floor,
    seal_depth_for,
)
from .materials import rising_main_choice
from .lithology import (
    LITHOLOGY_CLASSES,
    LithologyClass,
    LithologySymbol,
    affirmed,
    drawn_bands,
    fracture_ranges,
    is_clayey,
    lithology_bands,
    lithology_class,
    lithology_symbol,
    overburden_thickness_m,
    read_fractures,
)

__all__ = [
    "LITHOLOGY_CLASSES",
    "MAX_TOTAL_DEPTH_M",
    "BoreholeDesign",
    "CasingSegment",
    "LithologyClass",
    "LithologySymbol",
    "affirmed",
    "design_borehole",
    "design_depth_limits",
    "draw_borehole_design",
    "drawn_bands",
    "drilled_sections",
    "fracture_ranges",
    "is_clayey",
    "lithology_bands",
    "lithology_class",
    "lithology_symbol",
    "logged_diameter_in",
    "overburden_thickness_m",
    "pump_intake_floor",
    "read_fractures",
    "rising_main_choice",
    "seal_depth_for",
]

# Deferred: these pull matplotlib, openpyxl or python-docx, which the
# analysis half of this package does not need. See groundwater._lazy.
_LAZY = {
    "draw_borehole_design": ".drawing",
}

# The submodules stayed reachable as attributes of the package while
# the eager imports bound them; keep that true without importing them.
_LAZY_MODULES = (
    "designer",
    "drawing",
    "lithology",
    "materials",
    "patterns",
    "sheet",
)

__getattr__, __dir__ = _lazy_exports(__name__, _LAZY, _LAZY_MODULES)
