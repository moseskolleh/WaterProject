"""Subsurface maps and sections from the survey's own measurements.

Everything here is drawn from what the soundings measured and the
inversion interpreted, so unlike the geology and aquifer layers - which
are national datasets read at a site - these are maps of this site, at
the scale the site was surveyed at.

Five things the survey already knows and did not previously draw:

* **depth to bedrock**, the overburden the driller passes through,
* **aquifer thickness**, the saturated weathered and fractured section
  that decides whether the borehole is worth completing,
* **bedrock elevation**, the same surface as a landform rather than a
  depth - which is what shows a buried valley, where basement groundwater
  collects,
* **protective capacity**, the longitudinal conductance of the cover, so
  a productive but unprotected aquifer is not sited beside a latrine,
* **the apparent-resistivity pseudo-section**, the measurements
  themselves laid out along the traverse before any inversion has been
  believed.

Every interpolated surface is masked to the hull of the soundings, the
same rule the iso-resistivity and overburden maps already follow: a
contour 400 m from the nearest sounding is the interpolator continuing a
trend, and somebody will drill on it.
"""

from __future__ import annotations

import copy
import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import BoundaryNorm, ListedColormap, LogNorm

from ..config import HouseStyle
from ..design.sheet import COLOURS
from ..geo import infer_zone_for_sierra_leone
from ..plotting import figure_context, key_below, log_ticks, plain_number, save_figure
from .basemap import height_ramp
from .maps import MapPoint, _interpolated_map, to_zone

#: The crystalline-basement protective-capacity classes, as
#: ``groundwater.ves.interpret`` rates them. The breaks are the standard
#: longitudinal-conductance classification and the colours run from
#: exposed (red) to protected (blue); the map and its key read from this
#: one table, so the two can never disagree.
PROTECTIVE_CLASSES: tuple[tuple[float, float, str, str], ...] = (
    (0.0, 0.1, "poor", "#B2182B"),
    (0.1, 0.2, "weak", "#EF8A62"),
    (0.2, 0.7, "moderate", "#FDDBC7"),
    (0.7, 5.0, "good", "#92C5DE"),
    (5.0, math.inf, "very good", "#2166AC"),
)

SUBSURFACE_CREDIT = (
    "Subsurface interpretation from this survey's vertical electrical "
    "soundings; no external dataset"
)


# ---------------------------------------------------------------------------
# Turning interpretations into mappable points
# ---------------------------------------------------------------------------

def survey_zone(interpretations: list) -> int | None:
    """The UTM zone the survey's own figures are drawn in.

    The zone of the first sounding that carries a position, read off its
    easting; None when none does.
    """
    for interp in interpretations:
        if (getattr(interp, "site_easting", None) is not None
                and getattr(interp, "site_northing", None) is not None):
            return infer_zone_for_sierra_leone(float(interp.site_easting))
    return None


def _positioned(interpretations: list, zone: int | None = None) -> list:
    """The soundings that carry a position, all in one UTM zone.

    A survey straddling the 28N/29N boundary records its soundings in both
    zones, and every figure here subtracts eastings: three soundings 400 m
    apart came out as a 660 km suitability map and a "659732 m along"
    section. Each position is brought into ``zone`` (by default the first
    positioned sounding's) through its latitude and longitude; a sounding
    that needed moving is returned as a copy, so the caller's
    interpretation keeps the position that was recorded.
    """
    placed = [
        interp for interp in interpretations
        if getattr(interp, "site_easting", None) is not None
        and getattr(interp, "site_northing", None) is not None
    ]
    if zone is None:
        zone = survey_zone(placed)
    out = []
    for interp in placed:
        easting, northing = to_zone(interp.site_easting, interp.site_northing, zone)
        if (easting, northing) != (float(interp.site_easting), float(interp.site_northing)):
            interp = copy.copy(interp)
            interp.site_easting = easting
            interp.site_northing = northing
        out.append(interp)
    return out


#: Quantities that are only a lower bound at a sounding whose curve never
#: reached the base of its water-bearing zone: the zone runs on below the
#: depth the sounding resolves, so its thickness is a minimum.
_OPEN_ENDED_MINIMA = ("aquifer_thickness_m",)


def subsurface_map_points(
    interpretations: list,
    attribute: str,
    zone: int | None = None,
) -> list[MapPoint]:
    """Build :class:`~groundwater.mapping.maps.MapPoint` list for one quantity.

    ``attribute`` names a field of
    :class:`~groundwater.ves.interpret.SiteInterpretation`, for example
    ``depth_to_basement_m`` or ``aquifer_thickness_m``. Soundings without
    a position are dropped - they cannot be put on a map - and so are
    those whose value the interpretation left unset, because a sounding
    whose curve never reached basement has no depth to basement and
    plotting a zero there would draw basement at the surface. An aquifer
    thickness at such a sounding is kept but marked a minimum. The points
    are in the UTM zone ``zone``, by default the first positioned
    sounding's.
    """
    points: list[MapPoint] = []
    for interp in _positioned(interpretations, zone):
        value = getattr(interp, attribute, None)
        if value is None or not math.isfinite(float(value)):
            continue
        points.append(
            MapPoint(
                label=interp.sounding_id or "VES",
                easting=float(interp.site_easting),
                northing=float(interp.site_northing),
                value=float(value),
                kind="VES point",
                minimum=(attribute in _OPEN_ENDED_MINIMA
                         and bool(getattr(interp, "basement_not_resolved", False))),
            )
        )
    return points


def bedrock_elevation_points(interpretations: list,
                             zone: int | None = None) -> list[MapPoint]:
    """Bedrock surface elevation: ground level less the depth to basement.

    Needs both numbers at the same sounding. A survey that recorded no
    elevations gives an empty list rather than a bedrock surface at
    sea level, which is what subtracting a depth from nothing amounts to.
    """
    points: list[MapPoint] = []
    for interp in _positioned(interpretations, zone):
        ground = getattr(interp, "site_elevation_m", None)
        depth = getattr(interp, "depth_to_basement_m", None)
        if ground is None or depth is None:
            continue
        points.append(
            MapPoint(
                label=interp.sounding_id or "VES",
                easting=float(interp.site_easting),
                northing=float(interp.site_northing),
                value=float(ground) - float(depth),
                kind="VES point",
            )
        )
    return points


def common_ab2_spacings(soundings: list) -> list[float]:
    """The AB/2 spacings every sounding in the survey actually measured.

    An iso-resistivity map compares one spacing across the site, so the
    spacings worth offering are the ones present in every curve. Offering
    a spacing two of five soundings skipped produces a map interpolated
    from three points and labelled as though it came from five.
    """
    if not soundings:
        return []
    shared: set[float] | None = None
    for sounding in soundings:
        present = {round(float(v), 4) for v in sounding.ab2 if math.isfinite(v)}
        shared = present if shared is None else (shared & present)
    return sorted(shared or set())


def iso_resistivity_points(
    soundings: list,
    ab2: float,
    tolerance: float = 1e-6,
    zone: int | None = None,
) -> list[MapPoint]:
    """Measured apparent resistivity at one spacing, at each sounding.

    The reading is taken, not interpolated: a curve without that spacing
    contributes nothing rather than a value read off between its points.
    Where a Schlumberger segment change recorded the same AB/2 twice with
    different MN, the readings are averaged geometrically, which is how
    the two overlapping segments are spliced everywhere else in the
    toolkit. The points are in one UTM zone, as :func:`_positioned` puts
    the soundings.
    """
    points: list[MapPoint] = []
    for sounding in soundings:
        site = getattr(sounding, "site", None)
        if site is None or site.easting is None or site.northing is None:
            continue
        if zone is None:
            zone = infer_zone_for_sierra_leone(float(site.easting))
        easting, northing = to_zone(site.easting, site.northing, zone)
        hits = [
            float(rho)
            for spacing, rho in zip(sounding.ab2, sounding.rho_app, strict=True)
            if abs(float(spacing) - ab2) <= max(tolerance, abs(ab2) * 1e-6)
            and math.isfinite(rho) and rho > 0
        ]
        if not hits:
            continue
        value = math.exp(sum(math.log(h) for h in hits) / len(hits))
        points.append(
            MapPoint(
                label=sounding.sounding_id or "VES",
                easting=easting,
                northing=northing,
                value=value,
                kind="VES point",
            )
        )
    return points


def _require_points(
    points: list[MapPoint],
    what: str,
    need: int = 3,
    interpretations: list | None = None,
    lacking: str = "",
) -> None:
    """Refuse a map with too few points, naming what is actually missing.

    The reason used to be the same whatever the shortfall - "record the
    GPS position of every sounding" - which sent the Rokel reader looking
    for positions both soundings carried, when what they lacked was a
    basement the curves never reached. Given the interpretations, the
    shortfall is split into its causes: the soundings with no position,
    and ``lacking``, the caller's sentence for the positioned soundings
    that have no value.
    """
    if len(points) >= need:
        return
    reason = (
        f"{'an' if what[:1] in 'aeiou' else 'a'} {what} needs at least "
        f"{need} soundings that carry both a position and the value; "
        f"{len(points)} do."
    )
    if interpretations is None:
        reason += " Record the GPS position of every sounding on the field sheet."
    else:
        total = len(interpretations)
        placed = len(_positioned(interpretations))
        if placed < total:
            reason += (
                f" {total - placed} of {total} soundings "
                f"{'carries' if total - placed == 1 else 'carry'} no recorded "
                "position: record the GPS position of every sounding on the "
                "field sheet."
            )
        if lacking:
            reason += " " + lacking
    raise ValueError(reason)


def _unresolved_basement(interpretations: list, quantity: str) -> str:
    """The positioned soundings with no basement, and what that costs a map."""
    placed = _positioned(interpretations)
    missing = sum(1 for i in placed if getattr(i, "depth_to_basement_m", None) is None)
    if not missing:
        return ""
    return (
        f"{missing} of {len(placed)} positioned soundings did not reach "
        f"basement within the depth they resolve, so they have no {quantity}."
    )


# ---------------------------------------------------------------------------
# The interpolated subsurface maps
# ---------------------------------------------------------------------------

def depth_to_bedrock_map(
    interpretations: list,
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Depth to bedrock",
):
    """Overburden the driller passes through before fresh basement.

    The same surface as the overburden thickness map, built from the
    interpretations rather than from a hand-assembled point list, so the
    Maps page can draw it without the caller re-deriving anything.
    """
    points = subsurface_map_points(interpretations, "depth_to_basement_m", zone)
    _require_points(points, "depth to bedrock map", 3, interpretations,
                    _unresolved_basement(interpretations, "depth to bedrock"))
    return _interpolated_map(
        points, zone, title=title, cbar_label="Depth to bedrock (m)",
        path=path, style=style, log_scale=False, cmap="YlOrBr",
    )


def aquifer_thickness_map(
    interpretations: list,
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Interpreted aquifer thickness",
):
    """Saturated weathered and fractured thickness, the yield's raw material.

    At a sounding that never reached the base of its water-bearing zone
    the thickness is a minimum, and the point is labelled "at least". A
    survey where every thickness is a minimum gets no map: contours
    through lower bounds were drawn as though they were the thickness, and
    a reader reads the colour, not the footnote.
    """
    points = subsurface_map_points(interpretations, "aquifer_thickness_m", zone)
    _require_points(points, "aquifer thickness map", 3, interpretations)
    if all(p.minimum for p in points):
        raise ValueError(
            f"the water-bearing zone at every one of the {len(points)} "
            "positioned soundings continues below the depth the sounding "
            "resolves, so each thickness is only a minimum; a surface "
            "contoured through minima reads as the thickness itself, so none "
            "is drawn"
        )
    return _interpolated_map(
        points, zone, title=title,
        cbar_label="Interpreted aquifer thickness (m)",
        path=path, style=style, log_scale=False, cmap="GnBu",
    )


def bedrock_elevation_map(
    interpretations: list,
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Bedrock surface elevation",
):
    """The basement surface as a landform.

    A depth map and an elevation map of the same contact are different
    pictures on sloping ground: the deepest overburden is not
    necessarily the lowest bedrock, and it is the low bedrock - the
    buried valley - that basement groundwater drains towards.
    """
    points = bedrock_elevation_points(interpretations, zone)
    placed = _positioned(interpretations)
    unlevelled = sum(1 for i in placed if getattr(i, "site_elevation_m", None) is None)
    lacking = [
        _unresolved_basement(interpretations, "bedrock elevation"),
        (f"{unlevelled} of {len(placed)} positioned soundings "
         f"{'carries' if unlevelled == 1 else 'carry'} no recorded ground "
         "elevation to take the depth from." if unlevelled else ""),
    ]
    _require_points(points, "bedrock elevation map", 3, interpretations,
                    " ".join(s for s in lacking if s))
    return _interpolated_map(
        points, zone, title=title,
        cbar_label="Bedrock surface elevation (m)",
        path=path, style=style, log_scale=False, cmap=height_ramp(),
    )


def transverse_resistance_map(
    interpretations: list,
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Transverse resistance (Dar-Zarrouk T)",
):
    """Transverse resistance, which tracks transmissivity in basement terrain.

    T = Sum(h x rho) over the overburden. It is not transmissivity and is
    not labelled as though it were: the two correlate where the
    resistivity of the water is roughly constant across a small area,
    which is the assumption, not a result.
    """
    points = subsurface_map_points(interpretations, "transverse_resistance_t", zone)
    _require_points(points, "transverse resistance map", 3, interpretations)
    return _interpolated_map(
        points, zone, title=title,
        cbar_label="Transverse resistance (ohm m2)",
        path=path, style=style, log_scale=True, cmap="magma",
    )


def protective_capacity_map(
    interpretations: list,
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Aquifer protective capacity",
):
    """Longitudinal conductance of the cover, in its standard classes.

    Drawn in classes rather than on a continuous ramp, because the
    decision this map informs is categorical - is this aquifer protected
    enough to site a borehole near a latrine or a cattle crossing - and a
    smooth ramp invites reading a difference between 0.68 and 0.71
    siemens that the method does not support.

    Class colours and breaks come from :data:`PROTECTIVE_CLASSES`, the
    same table ``groundwater.ves.interpret`` rates a sounding against, so
    a point's colour and the word in its report cannot disagree.
    """
    style = style or HouseStyle()
    points = subsurface_map_points(interpretations, "protective_conductance_s", zone)
    _require_points(points, "protective capacity map", 1, interpretations)

    bounds = [c[0] for c in PROTECTIVE_CLASSES]
    # the top class is unbounded; contouring needs a finite ceiling, so use
    # the largest value on this map or the class floor, whichever is bigger
    bounds.append(max(max(p.value for p in points if p.value is not None), 5.0) * 1.05)
    cmap = ListedColormap([c[3] for c in PROTECTIVE_CLASSES])
    norm = BoundaryNorm(bounds, cmap.N)

    from matplotlib.patches import Patch

    from .maps import (
        _SURFACE,
        _clip_to_surveyed_ground,
        _extent,
        _figsize,
        _lay_out,
        _no_surface_note,
        _pad_limits,
        _peg_label,
        _surface,
    )

    with figure_context(style):
        fig, ax = plt.subplots(figsize=_figsize(style, *_extent(points)))
        _pad_limits(ax, points)
        if len(points) >= 3:
            e = np.array([p.easting for p in points])
            n = np.array([p.northing for p in points])
            v = np.array([p.value for p in points], dtype=float)
            x0, x1 = ax.get_xlim()
            y0, y1 = ax.get_ylim()
            gx, gy = np.meshgrid(np.linspace(x0, x1, 200), np.linspace(y0, y1, 200))
            grid = _surface(e, n, v, gx, gy)
            if grid is not None:
                grid, _clipped = _clip_to_surveyed_ground(ax, grid, e, n, gx, gy)
                ax.contourf(gx, gy, grid, levels=bounds, cmap=cmap, norm=norm,
                            alpha=0.8, zorder=_SURFACE)
            else:
                _no_surface_note(ax, len(points))
        for p in points:
            ax.plot(p.easting, p.northing, "o", ms=11, mfc=_protective_colour(p.value),
                    mec="#222222", mew=1.3, zorder=7.4)
        labels = [_peg_label(ax, p, f"{p.label}\n{p.value:.2f} S") for p in points]
        # every class in the key, in their order: which ones a survey found
        # none of is part of what the map says
        key = {
            f"{name} ({lo:g}" + (f"-{hi:g} S)" if math.isfinite(hi) else "+ S)"):
                Patch(facecolor=colour, edgecolor="#222222", linewidth=0.6)
            for lo, hi, name, colour in PROTECTIVE_CLASSES
        }
        # No GeoTIFF beside this one, unlike the continuous surfaces: a
        # raster would hand a GIS the conductance to the hundredth of a
        # siemens that the classes are drawn to keep anyone from reading.
        return _lay_out(fig, ax, points, zone, style, title, key, labels,
                        key_title="Longitudinal conductance of the cover").save(path)


def _protective_colour(conductance: float | None) -> str:
    if conductance is None:
        return "#BBBBBB"
    for lo, hi, _name, colour in PROTECTIVE_CLASSES:
        if lo <= conductance < hi:
            return colour
    return PROTECTIVE_CLASSES[-1][3]


# ---------------------------------------------------------------------------
# The traverse: putting the soundings on a line
# ---------------------------------------------------------------------------

#: Two soundings recorded closer together than this are one station: a
#: metre is well inside the error of a handheld GPS, and no survey pegs
#: two soundings that close on purpose.
COINCIDENT_STATION_M = 1.0


@dataclass
class TraverseProfile:
    """Soundings projected onto the best-fit line through them.

    ``chainage_m`` is the distance along that line from its first
    station, which is what a cross-section's horizontal axis wants.
    ``offset_m`` is how far each sounding sits off the line, and it is
    the number that decides whether a section through these points means
    anything: soundings scattered 300 m either side of a line are not a
    section, they are a map drawn edge-on, and ``straightness`` says so
    rather than leaving the figure to imply otherwise.
    """

    labels: list[str]
    chainage_m: np.ndarray
    offset_m: np.ndarray
    #: the largest perpendicular offset, in metres
    max_offset_m: float
    #: max offset as a fraction of the traverse length
    straightness: float
    #: the bearing the chainage runs along, degrees clockwise from north:
    #: under 180 for a line run eastwards, and within a degree of 0 (or of
    #: 360, just west of north) for one within a degree of north-south,
    #: which runs northwards
    bearing_deg: float
    eastings: np.ndarray
    northings: np.ndarray
    #: where each station's sounding sits in the list the profile was built
    #: from. A figure takes its soundings by this, not by identifier: two
    #: soundings both called "VES 1" drew the second one's model at both
    #: stations when the section looked them up by name.
    indices: list[int] = field(default_factory=list)

    @property
    def is_collinear(self) -> bool:
        """True when the soundings sit close enough to a line to section.

        A tenth of the traverse length is the working rule: on a 400 m
        line that is 40 m, which is inside the positional error of a
        handheld GPS under canopy and well inside the lateral resolution
        of a Schlumberger sounding.
        """
        return self.straightness <= 0.10

    @property
    def length_m(self) -> float:
        return float(self.chainage_m.max() - self.chainage_m.min())


#: The east component of a unit direction within a degree of north-south.
_NORTH_SOUTH_EAST_COMPONENT = math.sin(math.radians(1.0))


def bearing_text(bearing_deg: float) -> str:
    """A traverse's bearing as a title prints it, to the degree.

    A line just west of north runs at a bearing just under 360, which is
    written as 0, the bearing of the line it is within a degree of.
    """
    text = f"{bearing_deg:.0f}"
    return "0" if text == "360" else text


def traverse_profile(interpretations: list) -> TraverseProfile:
    """Project positioned soundings onto the best-fit line through them.

    The line is the principal axis of the positions (total least
    squares), not the line joining the first and last sounding: a
    traverse with a dog-leg in the middle has no reason to be summarised
    by its endpoints, and the endpoints are exactly the two stations most
    likely to have been added last and placed loosely.

    Soundings are returned in order along the line, which is the order a
    section draws them in. That is not always field order, and where it
    differs, field order was drawing the section back on itself.

    A traverse needs stations at distinct places. Soundings all recorded
    at one position used to come out as a "0 m along bearing 90 degrees"
    section, and two sharing a position shrank every column on it to a
    sliver, one drawn over the other; both are refused, with the reason.
    """
    listed = list(interpretations)
    positioned = _positioned(listed)
    if len(positioned) < 2:
        raise ValueError(
            f"{len(positioned)} of {len(listed)} soundings carry a "
            "position. A traverse needs at least two: record the GPS "
            "position of every sounding on the field sheet."
        )
    # _positioned keeps the order it was given, so its k-th sounding is the
    # k-th of those in the list that carry a position
    source = [
        k for k, i in enumerate(listed)
        if getattr(i, "site_easting", None) is not None
        and getattr(i, "site_northing", None) is not None
    ]
    e = np.array([float(i.site_easting) for i in positioned])
    n = np.array([float(i.site_northing) for i in positioned])
    labels = [i.sounding_id or f"VES {k + 1}" for k, i in enumerate(positioned)]
    pairs = [(a, b) for a in range(len(positioned)) for b in range(a + 1, len(positioned))]
    shared = [
        f"{labels[a]} and {labels[b]}" for a, b in pairs
        if math.hypot(e[a] - e[b], n[a] - n[b]) < COINCIDENT_STATION_M
    ]
    if len(shared) == len(pairs):
        raise ValueError(
            f"all {len(positioned)} positioned soundings are recorded at one "
            "position, so there is no traverse to draw them along; check the "
            "positions against the field notes"
        )
    if shared:
        raise ValueError(
            f"{'two soundings share' if len(shared) == 1 else 'soundings share'} "
            f"one position (less than {COINCIDENT_STATION_M:g} m apart): "
            f"{'; '.join(shared)}. A traverse has one sounding at each station, "
            "and a figure along it would draw one on top of the other; check "
            "the positions against the field notes"
        )

    centre = np.array([e.mean(), n.mean()])
    coords = np.column_stack([e, n]) - centre
    # the principal axis is the first right singular vector
    _u, _s, vt = np.linalg.svd(coords, full_matrices=False)
    direction = vt[0]
    # The sign of a singular vector is arbitrary, so the same five soundings
    # handed over in a different order came back as a section drawn the other
    # way round - the same ground, mirrored, with the chainages reversed. The
    # line is made to run eastwards, or northwards where it is within a degree
    # of north-south, so a survey has one section rather than two. Only an
    # exactly north-south line used to run northwards: one whose eastings
    # differed by 0.3 m, as a handheld GPS reads the same pegs, ran from the
    # south end, its stations reversed and its title at bearing 180.
    if abs(direction[0]) < _NORTH_SOUTH_EAST_COMPONENT:
        if direction[1] < 0:
            direction = -direction
    elif direction[0] < 0:
        direction = -direction
    normal = np.array([-direction[1], direction[0]])
    along = coords @ direction
    across = coords @ normal

    order = np.argsort(along)
    along, across = along[order], across[order]
    chainage = along - along.min()
    # never zero: distinct stations more than a metre apart were required
    # above, and the principal axis runs through the widest spread of them
    length = float(chainage.max())
    max_offset = float(np.abs(across).max())
    bearing = (math.degrees(math.atan2(direction[0], direction[1]))) % 360.0
    return TraverseProfile(
        labels=[labels[k] for k in order],
        chainage_m=chainage,
        offset_m=across,
        max_offset_m=max_offset,
        straightness=max_offset / length,
        bearing_deg=bearing,
        eastings=e[order],
        northings=n[order],
        indices=[source[k] for k in order],
    )


def geoelectric_section_state(
    interpretations: list, title: str | None = None, depth_max: float | None = None,
) -> dict:
    """What the interpreted section along the traverse shows, apart from how it
    is drawn. ``geoelectricSectionGeometry`` in the browser gives the same.

    The soundings are projected onto the best-fit line through their recorded
    positions, so ``positions_m`` is ground distance. ``correlate`` says across
    which gaps a boundary may be joined and ``note`` which it may not and why;
    :func:`groundwater.ves.section.section_ground` gives the ground itself, each
    column to the depth its own sounding resolves. Where there is no section to
    draw, a ValueError says why.
    """
    from ..ves.plots import column_half_width, section_depth_m
    from ..ves.section import section_ground

    listed = list(interpretations)
    profile = traverse_profile(listed)
    # by position in the list, not by identifier: two soundings both called
    # "VES 1" drew the second one's model at both stations
    ordered = [listed[k] for k in profile.indices]
    models = [interp.model for interp in ordered]
    if title is None:
        title = (
            f"Interpreted geoelectric section, {profile.length_m:.0f} m along "
            f"bearing {bearing_text(profile.bearing_deg)} degrees"
        )
        if not profile.is_collinear:
            title += (
                f" (soundings up to {profile.max_offset_m:.0f} m off the line)"
            )
    # A column stands for the ground the sounding sampled, which is about
    # its largest electrode half-spacing either side of the peg - not for
    # an equal share of the profile. Two Rokel soundings 20 km apart came
    # out as two columns 8 km wide, which claims each sounding measured
    # 8 km of ground.
    reaches = [_reach_m(i) for i in ordered]
    reach = max(reaches)
    if depth_max is None and reach > 0:
        # the section is drawn to the depth the soundings resolve, the same
        # rule as every other figure, and never so shallow that a fitted
        # interface falls off the bottom of it
        deepest_interface = max(
            (float(m.depths_top[-1]) for m in models if m.n_layers > 1), default=0.0)
        depth_max = max(reach, deepest_interface * 1.2 + 2.0)
    # A boundary is correlated between two stations only when they are
    # within the correlation rule of each other. Two Rokel soundings 20.7 km
    # apart used to come out as a 60 m section with a dashed horizon joining
    # them: a line between two points in different chiefdoms, called a
    # section. Where no pair of neighbours is within reach there is no
    # section to draw and the caller is told why; where some are, the
    # boundaries are correlated across those gaps only. Each gap is judged by
    # its own two soundings: one long sounding at the end of a line used to
    # join two short ones 900 m apart, which see 20 m each.
    gaps = np.diff(np.asarray(profile.chainage_m, float))
    wide = _wide_gaps(profile, reaches)
    if wide and all(wide):
        k = int(np.argmax(gaps))
        widest, own = float(gaps[k]), _gap_reach(*reaches[k:k + 2])
        shorter = _shorter(profile.labels, reaches, k)
        raise ValueError(
            f"the soundings are {widest:,.0f} m apart, about {widest / own:.0f} "
            f"times the {own:,.0f} m {f'{shorter} resolves' if shorter else 'they resolve'}; "
            "a section between them would "
            "join two measurements with no measurement between, so none is drawn. "
            "A section needs stations within a few times the depth of "
            "investigation of each other."
        )
    positions = [float(x) for x in profile.chainage_m]
    correlate = [not w for w in wide] or [True] * (len(models) - 1)
    depth = float(depth_max) if depth_max is not None else section_depth_m(models)
    return {
        "title": title,
        "interpretations": ordered,
        "labels": [interp.sounding_id or "VES" for interp in ordered],
        "positions_m": positions,
        "reach_m": reach,
        "depth_max_m": depth,
        "half_width_m": column_half_width(positions, reach or None),
        "correlate": correlate,
        "note": _correlation_note(profile, reaches, wide),
        "ground": section_ground(models, depth, ordered, correlate),
    }


def geoelectric_section_along_traverse(
    interpretations: list,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str | None = None,
    depth_max: float | None = None,
):
    """The interpreted section, drawn at the soundings' real spacing.

    :func:`groundwater.ves.plots.plot_geoelectric_section` already draws
    this picture, but it has to be told where the soundings are and its
    default is to space them 100 m apart in the order they were handed
    over. A survey that walked 40 m between two pegs and 300 m to the
    next came out evenly spaced, which reads as a uniformly thickening
    weathered zone when what the ground did was thicken over 40 m and
    hold for 300.

    This projects the soundings onto the best-fit line through their
    recorded positions and hands the real chainages over, so the
    horizontal axis is ground distance (:func:`geoelectric_section_state`).
    Where the soundings are too scattered for a line to mean anything the
    title says so, rather than the figure implying a section nobody could
    walk. Each column is filled with the ground its layers are interpreted as.
    """
    from ..ves.plots import plot_geoelectric_section

    state = geoelectric_section_state(interpretations, title=title, depth_max=depth_max)
    return plot_geoelectric_section(
        [interp.model for interp in state["interpretations"]],
        positions=state["positions_m"], labels=state["labels"], path=path, style=style,
        depth_max=state["depth_max_m"], title=state["title"], half_width_m=state["reach_m"] or None,
        correlate=state["correlate"], note=state["note"], interpretations=state["interpretations"],
    )


#: Stations further apart than this many times the depth of investigation
#: have nothing measured between them: no boundary is correlated across
#: such a gap, and a survey with no closer pair gets no section at all. The
#: depth is that of the shorter of the gap's own two soundings.
CORRELATION_REACH_MULTIPLE = 10.0


def _reach_m(interpretation) -> float:
    """The depth of investigation of one sounding, 0 where it is not known."""
    return float(getattr(interpretation, "investigation_depth_m", None) or 0.0)


def _gap_reach(one: float, two: float) -> float:
    """The depth of investigation the gap between two soundings is judged by:
    the smaller of theirs, or the one that is known, or 0."""
    return min((reach for reach in (one, two) if reach > 0), default=0.0)


def _too_wide(gap_m: float, reach_m: float) -> bool:
    """Whether a gap is wider than :data:`CORRELATION_REACH_MULTIPLE` allows.

    A gap of exactly the limit is not, whatever the last digit its chainage
    came out with. No depth of investigation gives no limit.
    """
    return reach_m > 0 and gap_m > reach_m * CORRELATION_REACH_MULTIPLE * (1.0 + 1e-9)


def _shorter(labels: Sequence[str], reaches: Sequence[float], k: int) -> str:
    """Which of the two soundings of the k-th gap its limit comes from, where
    they do not resolve the same depth; else nothing."""
    one, two = reaches[k], reaches[k + 1]
    return "" if one == two else labels[k] if one == _gap_reach(one, two) else labels[k + 1]


def ground_profile_state(interpretations: list) -> dict:
    """The ground profile the traverse supports, under the section's rules.

    Every positioned sounding is a station, levelled or not. Only the
    levelled ones used to be handed over, so a station nobody levelled
    vanished and the figure's "N of M stations recorded no elevation"
    could never be printed. The line is not drawn across a gap between
    levels wider than :data:`CORRELATION_REACH_MULTIPLE` times the depth
    the shorter of its two soundings resolves, and where every gap is that
    wide there is no profile at all: Rokel's two levels, 20.7 km apart, were
    joined by a straight 71 to 68 m slope that the section beside it refuses
    to draw.

    Returns the stations in order along the line (``labels``,
    ``chainage_m``, ``elevation_m`` with NaN for a missing level), the
    ``runs`` of them the line may join, a width no gap it crosses is over
    (``max_gap_m``: the limit itself where the soundings resolve one depth),
    the gaps left open, the number of stations with no level, the ``note``
    that says both on the figure, and ``reason`` when there is no profile to
    draw; a traverse that cannot be placed raises instead.
    """
    listed = list(interpretations)
    profile = traverse_profile(listed)
    stations = [listed[k] for k in profile.indices]
    elevation = [
        float(i.site_elevation_m)
        if getattr(i, "site_elevation_m", None) is not None else math.nan
        for i in stations
    ]
    known = [k for k, z in enumerate(elevation) if math.isfinite(z)]
    levelled = [(profile.labels[k], float(profile.chainage_m[k])) for k in known]
    gaps = [(a[0], b[0], b[1] - a[1])
            for a, b in zip(levelled, levelled[1:], strict=False)]
    # each gap has the limit of its own two soundings
    depths = [_reach_m(stations[k]) for k in known]
    reaches = [_gap_reach(*pair) for pair in zip(depths, depths[1:], strict=False)]
    wide = [_too_wide(gap[2], reach) for gap, reach in zip(gaps, reaches, strict=True)]
    open_gaps = [gap for gap, over in zip(gaps, wide, strict=True) if over]
    limits = [reach * CORRELATION_REACH_MULTIPLE for reach in reaches]
    limiting = [limit for limit, over in zip(limits, wide, strict=True) if over] or [z for z in limits if z > 0]
    drawn = [gap[2] for gap, over in zip(gaps, wide, strict=True) if not over]
    max_gap = max([min(limiting), *drawn]) if limiting else None
    reason = ""
    if len(levelled) < 2:
        reason = (
            f"{len(levelled)} of {len(stations)} stations carry an elevation. A "
            "ground profile needs at least two levelled points; record them on "
            "the field sheet."
        )
    elif len(open_gaps) == len(gaps):
        k = max(range(len(gaps)), key=lambda k: gaps[k][2])
        widest, own = gaps[k][2], reaches[k]
        shorter = _shorter([label for label, _x in levelled], depths, k)
        reason = (
            f"the levelled stations are {widest:,.0f} m apart, about "
            f"{widest / own:.0f} times the {own:,.0f} m "
            f"{f'{shorter} resolves' if shorter else 'the soundings resolve'}; "
            "a ground line between them would be a straight slope across ground "
            "nobody levelled, so none is drawn"
        )
    # a gap wider than the soundings resolve starts a new run, and neither
    # the line nor the ground under it crosses it
    runs: list[list[int]] = [known[:1]]
    for k, over in zip(known[1:], wide, strict=True):
        if over:
            runs.append([])
        runs[-1].append(k)
    missing = len(stations) - len(known)
    notes = []
    if missing:
        notes.append(f"{missing} of {len(stations)} stations recorded no elevation and are not drawn.")
    if open_gaps:
        notes.append(
            "The line is not drawn across "
            + "; ".join(f"{a or 'station'} to {b or 'station'} ({gap:,.0f} m)" for a, b, gap in open_gaps)
            + ": nothing was levelled between those stations."
        )
    return {
        "labels": list(profile.labels),
        "chainage_m": [float(x) for x in profile.chainage_m],
        "elevation_m": elevation,
        "max_gap_m": max_gap,
        "open_gaps": open_gaps,
        "runs": runs,
        "missing": missing,
        "levelled": len(levelled),
        "note": " ".join(notes),
        "reason": reason,
    }


def ground_profile_along_traverse(
    interpretations: list,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
):
    """The ground surface along the traverse, as :func:`ground_profile_state`
    finds it: every station, gaps left open, or a ValueError saying why
    there is no profile to draw.

    A ground line with grass on it and earth under it, at the elevations the
    crew recorded, and a peg at each station they were recorded at. Between
    two pegs the line is straight, because nothing was levelled there.
    """
    from ..ves.plots import (
        NAME_SIZE,
        Paper,
        PegKey,
        draw_earth,
        draw_grass,
        mark_stations,
        place_names,
        title_over,
    )

    state = ground_profile_state(interpretations)
    if state["reason"]:
        raise ValueError(state["reason"])
    style = style or HouseStyle()
    chainage, elevation = state["chainage_m"], state["elevation_m"]
    known = [k for run in state["runs"] for k in run]
    names = [state["labels"][k] for k in known]
    low, high = min(elevation[k] for k in known), max(elevation[k] for k in known)
    first, last = min(chainage[k] for k in known), max(chainage[k] for k in known)
    # a metre of relief is not drawn as a hillside
    level, relief = (low + high) / 2, max(high - low, 2.0)
    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 2.7), layout="constrained")
        ax.set_autoscale_on(False)
        ax.set_xlabel("Distance along traverse (m)")
        ax.set_ylabel("Elevation (m)")
        title = "Ground surface along the survey traverse"
        ax.set_title(title)
        ax.spines[["top", "right"]].set_visible(False)
        ax.grid(False)
        ax.grid(True, axis="y", color="#E3E3E3", linewidth=0.5)
        ax.set_axisbelow(True)
        key_below(fig, [PegKey()], ["Levelled at the station"], notes=[state["note"]] if state["note"] else [])
        fig.draw_without_rendering()

        widths = [Paper(ax).text_width(name, NAME_SIZE, bold=True) for name in names]

        def lay(sky: float) -> tuple:
            """The profile with ``sky`` points over its highest peg, and where
            that puts the ground, the pegs and their names."""
            paper = Paper(ax)
            across = (last - first) / (paper.width - 32.0)
            up = relief / (paper.height - sky - 28.0)
            ax.set_xlim(first - 16.0 * across, last + 16.0 * across)
            ax.set_ylim(level - relief / 2 - 28.0 * up, level + relief / 2 + sky * up)
            paper = Paper(ax)
            grounds = []
            for run in state["runs"]:
                points = [paper.at(chainage[k], elevation[k]) for k in run]
                # the peg stands on a little of its own ground at either end
                grounds.append([(points[0][0] - 7.0, points[0][1]), *points, (points[-1][0] + 7.0, points[-1][1])])
            pegs = [paper.at(chainage[k], elevation[k]) for k in known]
            # a name clears the highest ground under the whole of it
            tops = []
            for (x, y), wide in zip(pegs, widths, strict=True):
                under = [y]
                for ground in grounds:
                    xs, ys = [u for u, _v in ground], [v for _u, v in ground]
                    under += [v for u, v in ground if abs(u - x) < wide / 2 + 3.0]
                    under += [float(np.interp(u, xs, ys)) for u in (x - wide / 2 - 3.0, x + wide / 2 + 3.0)
                              if xs[0] <= u <= xs[-1]]
                tops.append((x, min(under)))
            return paper, grounds, pegs, place_names(tops, widths, 3.0, paper.width + 6.0)

        lay(30.0)
        paper, grounds, pegs, places = lay(30.0)
        for _pass in range(4):
            # Names lifted clear of each other may rise out of the frame, where
            # the title makes room for them. That takes height from the ground,
            # the pegs come closer together, and another name may have to rise.
            highest = min(up for _x, up in places)
            title_over(paper, title, places)
            fig.draw_without_rendering()
            paper, grounds, pegs, places = lay(30.0)
            if min(up for _x, up in places) >= highest - 0.5:
                break
        fig.set_layout_engine("none")
        title_over(paper, title, places)
        for run, ground in zip(state["runs"], grounds, strict=True):
            draw_earth(paper, ground)
            ax.plot([chainage[k] for k in run], [elevation[k] for k in run], "-", color=COLOURS["soil"], lw=1.8,
                    zorder=4.1)
            paper.strokes([ground[:2], ground[-2:]], COLOURS["soil"], 1.8, 4.1)
            draw_grass(paper, ground, [(x - 4.5, x + 4.5) for x, _y in pegs])
        mark_stations(paper, pegs, names, places, style.accent_color)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def _each_reach(profile: TraverseProfile, reach_m: float | Sequence[float]) -> list[float]:
    """The depth each station of the profile resolves, given one for all of
    them or one for each."""
    if isinstance(reach_m, (int, float)):
        return [float(reach_m)] * len(profile.chainage_m)
    return [float(reach) for reach in reach_m]


def _wide_gaps(profile: TraverseProfile, reach_m: float | Sequence[float]) -> list[bool]:
    """Which gaps between neighbouring stations are too wide to correlate.

    ``reach_m`` is the depth of investigation, of every station or of each in
    its order. A gap is judged by the smaller of its own two. Empty where no
    station has one, which leaves nothing to judge by.
    """
    reaches = _each_reach(profile, reach_m)
    if len(reaches) < 2 or max(reaches) <= 0:
        return []
    gaps = np.diff(np.asarray(profile.chainage_m, float))
    return [_too_wide(float(gap), _gap_reach(*pair))
            for gap, pair in zip(gaps, zip(reaches, reaches[1:], strict=False), strict=True)]


def _correlation_note(profile: TraverseProfile, reach_m: float | Sequence[float],
                      wide: list[bool] | None = None) -> str:
    """What is not correlated on the section, and why.

    A sounding sees the ground under it, to a lateral reach of roughly
    its largest electrode half-spacing. Joining a layer boundary across
    a gap many times that is drawing a line between two points and
    calling it a horizon. The classic rule of thumb is that correlation
    needs stations no more than a few times the depth of investigation
    apart; beyond about ten times there is nothing between them at all,
    and the section leaves such a gap uncorrelated and says so.
    """
    if wide is None:
        wide = _wide_gaps(profile, reach_m)
    reaches = _each_reach(profile, reach_m)
    if len(reaches) < 2 or max(reaches) <= 0 or not any(wide):
        return ""
    gaps = np.diff(np.asarray(profile.chainage_m, float))
    parts = []
    for k, is_wide in enumerate(wide):
        if is_wide:
            own = _gap_reach(*reaches[k:k + 2])
            parts.append(
                f"{profile.labels[k]} to {profile.labels[k + 1]} ({gaps[k]:,.0f} m, about "
                f"{gaps[k] / own:.0f} times the {own:,.0f} m "
                f"{_shorter(profile.labels, reaches, k) or 'the soundings'} reached)")
    return (
        "No boundary is correlated across the gap "
        + "; ".join(parts)
        + ": there is no measurement between those stations, and a dashed "
        "line across them would be a proposal drawn as a horizon."
    )


# ---------------------------------------------------------------------------
# The pseudo-section
# ---------------------------------------------------------------------------

def apparent_resistivity_pseudosection(
    soundings: list,
    profile: TraverseProfile | None = None,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Apparent resistivity pseudo-section along the traverse",
):
    """The measurements themselves, laid out along the traverse.

    Every other subsurface figure in this module is drawn from the
    inverted layer models, which are one interpretation of the curves
    among several that fit them. This one is not: each cell is a reading
    off the instrument, plotted at the station it was taken at and the
    electrode spacing it was taken with. If the inversion is wrong, this
    figure is still right.

    The vertical axis is AB/2 - the electrode half-spacing - and is
    labelled as such rather than converted to a depth. Current spreads
    further as the electrodes spread, so a larger AB/2 does see deeper,
    but the pseudo-depth conversions are rules of thumb that vary with
    the very layering the section is being drawn to reveal. Calling a
    measurement geometry a depth is how a pseudo-section starts being
    read as a cross-section.

    ``profile`` places the stations; without one the soundings are laid
    out in the order given, evenly spaced, and the figure says so. Where
    ``soundings`` is the list the profile was built from, each station
    takes its own sounding by position; otherwise they are matched by
    identifier.

    A Wenner sounding's spacing is a, not AB/2, and the axis and its note
    name the spacing the readings were taken with.
    """
    style = style or HouseStyle()
    if len(soundings) < 2:
        raise ValueError(
            f"a pseudo-section needs at least two soundings; got {len(soundings)}"
        )
    listed = list(soundings)
    ids = [s.sounding_id or f"VES {k + 1}" for k, s in enumerate(listed)]
    if profile is not None:
        if profile.indices and all(
            k < len(listed) and ids[k] == label
            for k, label in zip(profile.indices, profile.labels, strict=True)
        ):
            # two soundings both called "VES 1" drew the second one's
            # readings at both stations when they were looked up by name
            ordered = [listed[k] for k in profile.indices]
            stations = [float(x) for x in profile.chainage_m]
        else:
            by_id = dict(zip(ids, listed, strict=True))
            ordered = [by_id[label] for label in profile.labels if label in by_id]
            stations = [
                float(x)
                for label, x in zip(profile.labels, profile.chainage_m, strict=True)
                if label in by_id
            ]
        x_label = "Distance along traverse (m)"
        spaced_evenly = False
    else:
        ordered = list(soundings)
        stations = [float(k) * 100.0 for k in range(len(ordered))]
        x_label = "Station (evenly spaced; no positions recorded)"
        spaced_evenly = True
    if len(ordered) < 2:
        raise ValueError(
            "the traverse profile and the soundings share fewer than two "
            "sounding identifiers, so the stations cannot be placed"
        )

    xs: list[float] = []
    ys: list[float] = []
    vs: list[float] = []
    #: the station each reading was taken at, by its place along the line
    taken_at: list[int] = []
    for k, (station, sounding) in enumerate(zip(stations, ordered, strict=True)):
        for ab2, rho in zip(sounding.ab2, sounding.rho_app, strict=True):
            if not (math.isfinite(ab2) and math.isfinite(rho)) or rho <= 0:
                continue
            xs.append(station)
            ys.append(float(ab2))
            vs.append(float(rho))
            taken_at.append(k)
    if len(vs) < 4:
        raise ValueError(
            f"{len(vs)} usable readings across {len(ordered)} soundings; a "
            "pseudo-section needs a curve at each station."
        )

    x = np.array(xs)
    y = np.array(ys)
    v = np.array(vs)
    # Colour is interpolated between two stations only when they are within
    # the correlation rule of each other; between a pair further apart
    # there is no measurement, and a continuous banded fill across 20 km
    # read as a 20 km resistivity cross-section. Half the longest spread of
    # a station is taken as the depth it resolves.
    reaches = [0.0] * len(stations)
    for k, spacing_m in zip(taken_at, ys, strict=True):
        reaches[k] = max(reaches[k], spacing_m * 0.5)

    def apart(a: int, b: int) -> bool:
        """Whether nothing may be interpolated from one station to another:
        they, or two neighbours between them, are too far apart."""
        return any(_too_wide(stations[q] - stations[p], _gap_reach(reaches[p], reaches[q]))
                   for p, q in [(a, b), *zip(range(a, b), range(a + 1, b + 1), strict=True)])

    uncorrelated = [
        (ordered[k].sounding_id or "VES", ordered[k + 1].sounding_id or "VES", stations[k + 1] - stations[k])
        for k in range(len(stations) - 1) if apart(k, k + 1)]
    from ..ves.plots import NAME_SIZE, Paper, place_names, plain_colour_bar, title_over

    with figure_context(style):
        fig, ax = plt.subplots(figsize=(style.figure_width_in, 3.2), layout="constrained")
        ax.set_autoscale_on(False)
        vmin = max(float(v.min()), 1.0)
        vmax = max(float(v.max()), vmin * 1.05)
        norm = LogNorm(vmin=vmin, vmax=vmax)
        # Levels spaced the way the colours are. Asking for a plain level
        # count under a log norm gets evenly spaced levels in ohm-m, which
        # a log ramp then squeezes into two bands: a section spanning 60 to
        # 900 ohm-m came out one flat colour with a stripe through it, and
        # the fill disagreed with the very readings drawn on top of it.
        levels = np.logspace(math.log10(vmin), math.log10(vmax), 14)
        # a triangulated fill between the readings, then the readings
        # themselves on top: the colour between two stations is
        # interpolation and the dots are where the instrument actually was
        if len(np.unique(x)) >= 2 and len(np.unique(y)) >= 2:
            from matplotlib.tri import Triangulation

            tri = Triangulation(x, np.log10(y))
            corners = np.asarray(taken_at)[tri.triangles]
            tri.set_mask([apart(int(first), int(last))
                          for first, last in zip(corners.min(axis=1), corners.max(axis=1), strict=True)])
            if not tri.mask.all():
                ax.tricontourf(tri, v, levels=levels, cmap="viridis",
                               norm=norm, alpha=0.85, extend="both")
        sc = ax.scatter(x, np.log10(y), c=v, cmap="viridis", norm=norm,
                        s=22, edgecolors="white", linewidths=0.6, zorder=5)
        cbar = fig.colorbar(sc, ax=ax, pad=0.02)
        cbar.set_label("Apparent resistivity (ohm-m)")
        plain_colour_bar(cbar)
        # the spacings the readings reach, and no others: an 80 m spread does
        # not get a 100 m tick
        ticks = log_ticks(float(y.min()), float(y.max()), most=9)
        ax.set_yticks([math.log10(t) for t in ticks], labels=[plain_number(t) for t in ticks])
        spacing = spacing_name(ordered)
        ax.set_ylabel(f"{spacing} (m)")
        ax.set_xlabel(x_label)
        notes = [spacing_note(spacing)]
        if uncorrelated:
            notes.append(
                "No colour is interpolated across "
                + "; ".join(f"{a} to {b} ({gap:,.0f} m)" for a, b, gap in uncorrelated)
                + ": nothing was measured between those stations."
            )
        if spaced_evenly:
            notes.append(
                "Stations are drawn evenly spaced because no sounding "
                "positions were recorded; the horizontal scale is not ground "
                "distance."
            )
        elif profile is not None and not profile.is_collinear:
            notes.append(
                f"The soundings sit up to {profile.max_offset_m:.0f} m off the "
                f"profile line ({profile.straightness * 100:.0f}% of its "
                f"{profile.length_m:.0f} m length), so this section cuts "
                "across the survey rather than along it."
            )
        ax.set_title(title)
        ax.grid(True, color="#DDDDDD", lw=0.4)
        said = key_below(fig, [], [], notes=[" ".join(notes)], fontsize=7.0)
        said.get_title().set_color("#555555")
        fig.draw_without_rendering()

        # Ground and spacings a little beyond the readings: the frame ran
        # through the end stations, and cut every dot on it in half.
        top, foot = math.log10(float(y.min())), math.log10(float(y.max()))
        paper = Paper(ax)
        across = (max(stations) - min(stations)) / (paper.width - 20.0)
        down = max(foot - top, 0.1) / (paper.height - 20.0)
        ax.set_xlim(min(stations) - 10.0 * across, max(stations) + 10.0 * across)
        ax.set_ylim(foot + 10.0 * down, top - 10.0 * down)

        def named(paper: Paper) -> list[tuple[float, float]]:
            """The names stand on the frame, clear of the readings and of
            each other, with the title over them."""
            return place_names([(paper.at(at, 0.0)[0], 0.0) for at in stations],
                               [paper.text_width(name, NAME_SIZE, bold=True) for name in station_names],
                               -30.0, paper.width + 20.0, over=3.0)

        station_names = [sounding.sounding_id or "VES" for sounding in ordered]
        title_over(paper, title, named(paper))
        fig.draw_without_rendering()
        fig.set_layout_engine("none")
        paper = Paper(ax)
        title_over(paper, title, named(paper))
        for at, name, (x_name, y_name) in zip(stations, station_names, named(paper), strict=True):
            if y_name < -NAME_SIZE * 1.2:
                peg = paper.at(at, 0.0)[0]
                paper.strokes([[(peg, 0.0), (peg, y_name + NAME_SIZE * 0.5)]], COLOURS["leader"], 0.5, clip=False)
            paper.write(x_name, y_name, name, NAME_SIZE, colour=style.accent_color, bold=True)
        if path is not None:
            return save_figure(fig, path, style)
        return fig


def spacing_name(soundings: list) -> str:
    """What the soundings' electrode spacing is called: AB/2, a, or both.

    A Wenner sounding is read against the spacing a, and a pseudo-section
    of Wenner readings labelled "AB/2 (m)" named a spacing nobody set out.
    """
    wenner = {
        str(getattr(s, "array_type", "") or "schlumberger").startswith("wenner")
        for s in soundings
    }
    if wenner == {True}:
        return "a"
    if True in wenner:
        return "AB/2 or a"
    return "AB/2"


def spacing_note(name: str) -> str:
    """The pseudo-section's warning that its vertical axis is not a depth."""
    if name == "a":
        return ("The Wenner spacing a is the electrode spacing, not a depth: a "
                "deeper reading is a wider spread, not a measured horizon.")
    if name == "AB/2":
        return ("AB/2 is the electrode half-spacing, not a depth: a deeper "
                "reading is a wider spread, not a measured horizon.")
    return ("AB/2 and a are electrode spacings, not depths: a deeper reading is "
            "a wider spread, not a measured horizon.")
