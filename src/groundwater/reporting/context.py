"""Context map figures shared by the report builders.

When a site has coordinates, the reports embed the administrative
location map and the local geological and hydrogeological setting
maps, generated once into the report's figures directory.
"""

from __future__ import annotations

import math
import re
from collections import OrderedDict
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from threading import Lock
from typing import Any

from ..config import HouseStyle
from ..ingestion.checks import district_label, outside_country_note
from ..mapping import (
    area_window,
    on_known_ground,
    plot_admin_map,
    plot_geological_map,
    plot_hydrogeology_map,
    plot_study_area_map,
)
from ..models import SiteMetadata
from ..text import phrase
from ..utils import sum_in_order


def _figures_dir(figures_dir, out_path) -> Path:
    """Where a report's figures belong.

    A default of ``Path(".")`` meant a report built without one dropped its
    PNGs into whatever directory the process was started in - a user's home,
    a CI checkout, the repository root. The directory holding the document is
    always known by the time anything is drawn, and is where someone looking
    for the figures would look.
    """
    figures = Path(figures_dir) if figures_dir is not None else Path(out_path).parent
    figures.mkdir(parents=True, exist_ok=True)
    return figures


def _map_key(window) -> str:
    """The token in a context map's file name.

    A site with a GPS fix is keyed by its position, so two sites in one
    project keep their own maps rather than overwriting each other. A site
    without one is keyed by the area the map covers - "western_area_rural_
    district" - and not by that area's centroid: the centroid is a
    floating-point property of the boundary layer, and every rebuild of
    that layer moved it by a few metres, which left a stale twin of every
    area map beside the current one with nothing in either name to say
    which the report used.
    """
    if window.exact:
        return f"{window.lat:.4f}_{abs(window.lon):.4f}".replace(".", "p")
    slug = re.sub(r"[^a-z0-9]+", "_", window.label.lower()).strip("_")
    return slug or "area"


#: A study-area map of a site with a GPS fix spans this much either side
#: of it unless the overlay points need more: at 10 km the village, the
#: soundings and the recommended point are told apart, which at the old
#: fixed 40 km (an 80 km window) they never were.
STUDY_AREA_RADIUS_KM = 10.0


def study_area_radius_km(site: SiteMetadata | None, points: list[dict] | None,
                         ceiling_km: float = 40.0) -> float:
    """The half-width of the study-area map, from what has to fit on it."""
    lats, lons = [], []
    if site is not None and site.latlon is not None:
        lats.append(site.latlon[0])
        lons.append(site.latlon[1])
    for point in points or []:
        if point.get("lat") is not None and point.get("lon") is not None:
            lats.append(float(point["lat"]))
            lons.append(float(point["lon"]))
    if len(lats) < 2:
        return min(STUDY_AREA_RADIUS_KM, ceiling_km)
    # the map is centred on the site (area_window), so what has to fit is
    # the farthest point from it, not half the spread between the points
    if site is not None and site.latlon is not None:
        centre_lat, centre_lon = site.latlon
    else:
        centre_lat, centre_lon = sum_in_order(lats) / len(lats), sum_in_order(lons) / len(lons)
    cos_lat = math.cos(math.radians(centre_lat))
    farthest = max(
        math.hypot((lat - centre_lat) * 111.32, (lon - centre_lon) * 111.32 * cos_lat)
        for lat, lon in zip(lats, lons, strict=True)
    )
    # the farthest point with a quarter of the frame to spare beyond it
    needed = farthest * 1.25 + 1.0
    return float(min(max(STUDY_AREA_RADIUS_KM, needed), ceiling_km))


def study_area_sources(drawn: dict[str, Any]) -> str:
    """Whose data is on the study area map, for its caption."""
    if drawn.get("boundaries", True):
        return phrase("maps.caption_sources")
    return phrase("maps.caption_sources_no_boundary")


#: The maps drawn last, by all that they were drawn from, and how many are kept.
_DRAWN: OrderedDict[tuple, tuple[bytes, dict[str, Any]]] = OrderedDict()
_MAPS_KEPT = 12
_KEEPING = Lock()


def _map_file(path: Path, plot: Callable, site: SiteMetadata,
              drawn: dict[str, Any] | None = None, **how) -> Path:
    """One map, in its file.

    The reports of a project carry the same maps, and each takes a second or
    more to draw. One that was just drawn, by the same function of the same
    site in the same way, is written again. ``drawn``, where the function
    takes one, is told what it was told then.
    """
    key = (plot, repr(site), repr(sorted(how.items())))
    with _KEEPING:
        held = _DRAWN.pop(key, None)
    if held is None:
        told: dict[str, Any] = {}
        plot(site, path=path, **how, **({} if drawn is None else {"drawn": told}))
        held = (path.read_bytes(), told)
    else:
        path.write_bytes(held[0])
    with _KEEPING:
        _DRAWN[key] = held
        while len(_DRAWN) > _MAPS_KEPT:
            _DRAWN.popitem(last=False)
    if drawn is not None:
        drawn.update(held[1])
    return path


def context_map_figures(
    site: SiteMetadata | None,
    figures_dir: str | Path,
    style: HouseStyle | None = None,
    local_radius_km: float = 40.0,
    points: list[dict] | None = None,
    mark_site: bool = True,
    drawn: dict[str, Any] | None = None,
    detail: bool = True,
) -> dict[str, Path]:
    """Generate the context maps for a site.

    A GPS fix centres the local maps on the point. Without one they are
    centred on the recorded chiefdom, or failing that the district, and
    say so in their titles - the area is still worth mapping, and a
    report about a place that shows no map of it is worse than one whose
    map is a district rather than a point. Only a project that records
    neither a position nor an area gets nothing. A position off the bundled
    ground, which is a zone typed wrongly, gets the location map alone.

    Returns paths keyed ``study_area``, ``admin``, ``geology`` and
    ``hydrogeology``, the last two only with ``detail``.
    :func:`groundwater.mapping.area_window` gives the window they cover. A
    map that was left on disk by an earlier run is a map of what the
    project used to say, and is never used: reusing it is the one way this
    function can be wrong.

    ``study_area`` is the one a reader needs first and the one these
    reports had no equivalent of: the national location map answers
    "which district", and the geology and aquifer maps answer "what is
    the ground", but nothing showed the area itself at a scale where the
    distance from the borehole to the next village could be read off a
    scale bar.

    ``points`` are overlays for the study area map, as dicts
    ``{lat, lon, label, kind}``: the survey points, and any water points
    already found nearby. ``drawn`` is told, for the caption, whether that map
    has its ``inset`` and any of the ``boundaries``, and which points are
    ``beyond`` its edge.
    """
    if site is None:
        return {}
    window = area_window(site, local_radius_km)
    if window is None:
        return {}
    figures = Path(figures_dir)
    figures.mkdir(parents=True, exist_ok=True)
    token = _map_key(window)
    out: dict[str, Path] = {}
    if not on_known_ground(window.lon, window.lat):
        out["admin"] = plot_admin_map(site, path=figures / f"admin_map_{token}.png", style=style)
        return out
    study = figures / f"study_area_map_{token}.png"
    # area_window found a centre, so this should not fail; if the boundary
    # layers cannot frame it the rest of the maps are still worth having, and
    # a missing figure is better than a failed report
    with suppress(ValueError):
        # a site with a fix is mapped at the scale its points need; an
        # area without one is mapped at the area's own size by area_window
        out["study_area"] = _map_file(
            study, plot_study_area_map, site, {} if drawn is None else drawn, style=style,
            radius_km=study_area_radius_km(site, points, ceiling_km=min(local_radius_km, 40.0)),
            points=points or [], mark_site=mark_site)
    out["admin"] = _map_file(figures / f"admin_map_{token}.png", plot_admin_map, site, style=style)
    if detail:
        out["geology"] = _map_file(figures / f"geology_local_map_{token}.png", plot_geological_map,
                                   site, style=style, radius_km=local_radius_km)
        out["hydrogeology"] = _map_file(figures / f"hydro_local_map_{token}.png", plot_hydrogeology_map,
                                        site, style=style, radius_km=local_radius_km)
    return out


def area_map_note(site: SiteMetadata | None) -> str:
    """One sentence placing the site, for the paragraph above the map."""
    if site is None:
        return "No site metadata was supplied with this report."
    # the district as the area window resolves it: written as typed, a
    # sheet's "Port Loko District" became "Port Loko District district"
    where = ", ".join(
        part for part in (site.community, site.chiefdom and f"{site.chiefdom} chiefdom",
                          site.district and district_label(site.district))
        if part
    )
    if site.latlon is None:
        window = area_window(site)
        if window is None:
            return (
                (f"The site is recorded as {where}. " if where else "")
                + "Neither a GPS position nor an administrative area is "
                "recorded for it, so no map of the area can be drawn. A "
                "borehole that cannot be found again on the ground cannot be "
                "revisited or maintained: record the position on the field "
                "sheet and reissue this report."
            )
        return (
            (f"The site is recorded as {where}. " if where else "")
            + f"No GPS position is recorded for it, so the maps below cover "
            f"{window.label} rather than the borehole itself and carry no "
            "site marker. Record the position on the field sheet and reissue "
            "this report: a borehole that cannot be found again on the ground "
            "cannot be revisited or maintained."
        )
    lat, lon = site.latlon
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    outside = outside_country_note(lat, lon)
    return (
        (f"The site is at {where}, " if where else "The site is at ")
        + f"{abs(lat):.5f} {ns}, {abs(lon):.5f} {ew}."
        + (f" {outside}" if outside else "")
    )


def add_area_section(
    rb,
    site: SiteMetadata | None,
    figures_dir: str | Path,
    style: HouseStyle | None = None,
    *,
    heading: str | None = "Location and setting",
    level: int = 2,
    detail: bool = False,
    local_radius_km: float = 40.0,
    points: list[dict] | None = None,
) -> dict[str, Path]:
    """Put a map of the area into a report.

    Every report carries one, because every report is about a place and
    the reader has to be able to find it. ``detail`` adds the aquifer and
    geological setting maps as well as the locator; a desk study wants
    those, a payment certificate does not.

    Returns the figure paths, so a caller that wants to say more about
    them can. Without coordinates nothing is drawn and the paragraph
    says why.
    """
    if heading:
        rb.heading(heading, level)
    rb.paragraph(area_map_note(site), align="justify")
    drawn: dict[str, Any] = {}
    maps = context_map_figures(site, figures_dir, style,
                               local_radius_km=local_radius_km,
                               points=points, drawn=drawn, detail=detail)
    if not maps:
        return {}
    window = area_window(site, local_radius_km)
    where = (window.label if window is not None
             else ((site.community if site is not None else "") or "the site"))
    if "study_area" in maps:
        inset = ", with its location in Sierra Leone inset" if drawn.get("inset") else ""
        rb.figure(
            maps["study_area"],
            f"Study area at {where}{inset}. {study_area_sources(drawn)}",
            width_cm=14.0,
        )
    rb.figure(
        maps["admin"],
        f"Location of {where}. {phrase('maps.caption_sources')}",
        width_cm=14.0,
    )
    if detail and "hydrogeology" in maps:
        rb.figure(
            maps["hydrogeology"],
            "Aquifer type and productivity around the site, from the BGS "
            "Africa Groundwater Atlas country map (CC BY-SA 4.0).",
            width_cm=14.0,
        )
        rb.figure(
            maps["geology"],
            "Geological setting around the site, from the USGS Geologic Map "
            "of Africa (1:5,000,000).",
            width_cm=14.0,
        )
    return maps
