"""The maps of a survey: its pegs, and the surfaces between them.

Drawn in UTM metres, which keeps the scale bar honest and is what a field
team sets a tape or a GPS to. A survey wide enough for it is drawn over the
ground it stands on (:mod:`.basemap`): the shore, the rivers, the roads and
the nearest villages, because a peg is walked to from somewhere. A layer of
a caller's own can be laid over that from a GeoJSON file in WGS84.

Every map gets a scale bar, a north arrow, a coordinate grid with its UTM
zone, and a key. The key and the notes stand under the frame: nothing but
the plates of the scale bar and the arrow covers the map.
"""

from __future__ import annotations

import json
import textwrap
from dataclasses import dataclass
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection
from matplotlib.colors import BoundaryNorm, Colormap
from matplotlib.ticker import FixedLocator, MaxNLocator
from matplotlib.transforms import ScaledTranslation
from scipy.interpolate import griddata

from ..config import HouseStyle, VESConfig
from ..geo import geographic_to_utm, infer_zone_for_sierra_leone, utm_to_geographic
from ..plotting import figure_context
from ..text import phrase
from . import cartography as carto
from .basemap import (
    MapSheet,
    credits_for_ground,
    ground_shown,
    key_for_ground,
    lines_meet,
    marker_style,
    name_rows,
    title_rows,
)


@dataclass
class MapPoint:
    label: str
    easting: float
    northing: float
    value: float | None = None  # attribute for interpolated maps
    kind: str = "VES point"
    #: 1 for the recommended drill target on a suitability map, so the
    #: figure can distinguish it from the alternatives
    rank: int | None = None
    #: True when ``value`` is a lower bound rather than a measurement: an
    #: aquifer thickness at a sounding that never reached the base of its
    #: water-bearing zone. The map labels it "at least", because a contour
    #: through it reads as the thickness itself.
    minimum: bool = False


def to_zone(easting: float, northing: float, zone: int) -> tuple[float, float]:
    """A recorded position re-expressed in the UTM zone ``zone``.

    Sierra Leone straddles the 28N/29N boundary at 12 degrees W, and a
    survey on that line can record its soundings in both zones: 829580 E in
    zone 28 and 170420 E in zone 29 are 400 m apart on the ground and 659 km
    apart as numbers. Every survey-scale figure subtracts eastings, so each
    sounding is brought into one zone, through its latitude and longitude,
    before any of them is drawn. The zone a position was recorded in is
    read off its easting, which in Sierra Leone identifies it.
    """
    own = infer_zone_for_sierra_leone(float(easting))
    if own == zone:
        return float(easting), float(northing)
    lat, lon = utm_to_geographic(float(easting), float(northing), own)
    utm = geographic_to_utm(lat, lon, zone)
    return utm.easting, utm.northing


def points_enclose_an_area(e, n, tolerance: float = 1e-6) -> bool:
    """True when the points span a two-dimensional patch of ground.

    Three pegs on one line - the standard VES layout, and what a tape-and-
    compass traverse or chainages typed by hand produce exactly - enclose
    no area. Handed to a triangulation they raise a Qhull precision error,
    which is a RuntimeError and walked straight past every ``except
    ValueError`` between the map and the report, so the standard field
    layout took the whole geophysical report down. The test is the smaller
    singular value of the centred coordinates against the larger: below the
    tolerance the points are a line to numerical precision.
    """
    e = np.asarray(e, float)
    n = np.asarray(n, float)
    if len(e) < 3:
        return False
    coords = np.column_stack([e - e.mean(), n - n.mean()])
    singular = np.linalg.svd(coords, compute_uv=False)
    if singular[0] <= 0:
        return False
    return bool(singular[-1] / singular[0] > tolerance)


def _surface(e, n, v, gx, gy):
    """The interpolated surface, or None when the points cannot support one.

    The linear interpolant needs a triangulation, which needs an area; the
    nearest-neighbour fill outside it is what the maps show at the edges.
    Any triangulation failure is reported as "no surface" rather than as an
    exception, because the figure is one of several in a report and none
    of them should cost the document the others.
    """
    if not points_enclose_an_area(e, n):
        return None
    try:
        grid_lin = griddata((e, n), v, (gx, gy), method="linear")
        grid_near = griddata((e, n), v, (gx, gy), method="nearest")
    except Exception:  # noqa: BLE001 - Qhull raises a RuntimeError subclass
        return None
    return np.where(np.isnan(grid_lin), grid_near, grid_lin)


def _note(ax, text: str) -> None:
    """A line the map owes its reader, in red, under the frame.

    Written on the axes it belongs to, and put in its place with the key and
    the credits when the page is laid out (:func:`_lay_out`).
    """
    ax.text(0.5, -0.1, text, transform=ax.transAxes, ha="center", va="top",
            fontsize=7.0, color="#B00020", zorder=8, gid=_NOTE)


#: Marks the notes among the axes' texts.
_NOTE = "survey-note"


def _no_surface_note(ax, n_points: int) -> None:
    _note(ax, "Surface not drawn: the survey points lie on one line and enclose "
              "no area, so only the values at the points are shown."
          if n_points >= 3 else
          "Surface not drawn: fewer than three points carry a value.")


def _extent(points: list[MapPoint], pad_frac=0.25, min_pad=150.0):
    e = np.array([p.easting for p in points])
    n = np.array([p.northing for p in points])
    pe = max((e.max() - e.min()) * pad_frac, min_pad)
    pn = max((n.max() - n.min()) * pad_frac, min_pad)
    pad = max(pe, pn)
    return e.min() - pad, e.max() + pad, n.min() - pad, n.max() + pad


def _figsize(style: HouseStyle, x0, x1, y0, y1) -> tuple[float, float]:
    """A figure shaped like the ground it shows.

    A fixed 5.4 in height squashed a traverse three times longer than it is
    wide into a strip a third of the figure tall, beside a colour bar that
    ran the full height. The height follows the extent's aspect within
    limits a page can hold, with room under the frame for the key and the
    small print.
    """
    aspect = (y1 - y0) / max(x1 - x0, 1e-9)
    height = style.figure_width_in * 0.86 * aspect + 1.35
    return style.figure_width_in, float(min(max(height, 3.8), 7.2))


def _plot_boundary(ax, geojson_path: str | Path, zone: int, color="#888888") -> None:
    """Overlay polygon/line features from a WGS84 GeoJSON file."""
    with open(geojson_path, encoding="utf-8") as fh:
        data = json.load(fh)
    features = data.get("features", [data] if data.get("type") == "Feature" else [])

    def draw_ring(ring):
        coords = np.array(
            [
                (geographic_to_utm(lat, lon, zone).easting,
                 geographic_to_utm(lat, lon, zone).northing)
                for lon, lat in ring
            ]
        )
        ax.plot(coords[:, 0], coords[:, 1], color=color, lw=1.0)

    for feature in features:
        geom = feature.get("geometry", {})
        gtype = geom.get("type")
        coords = geom.get("coordinates", [])
        if gtype == "Polygon":
            for ring in coords:
                draw_ring(ring)
        elif gtype == "MultiPolygon":
            for poly in coords:
                for ring in poly:
                    draw_ring(ring)
        elif gtype == "LineString":
            draw_ring(coords)
        elif gtype == "MultiLineString":
            for line in coords:
                draw_ring(line)


def _format_grid(ax, zone: int) -> None:
    # at most five or six round-numbered grid lines an axis: a seven-digit
    # northing label every 25 m printed nine of them on top of one another.
    # The northings are printed on end, and one is about half an inch long,
    # so the northing axis gets no more grid lines than its drawn height
    # holds: an elongated survey's map is an inch tall, and five northings
    # on it still ran into each other.
    ax.set_aspect("equal")
    ax.apply_aspect()
    height_in = ax.get_position().height * ax.figure.get_figheight()
    y_bins = int(min(5, max(1, height_in // 0.6)))
    ax.xaxis.set_major_locator(MaxNLocator(nbins=5, steps=[1, 2, 2.5, 5, 10]))
    ax.yaxis.set_major_locator(MaxNLocator(nbins=y_bins, steps=[1, 2, 2.5, 5, 10]))
    # no label where the two axes meet, or the two run into each other there
    for axis in (ax.xaxis, ax.yaxis):
        low, high = axis.get_view_interval()
        ticks = [t for t in axis.get_major_locator()() if low + 0.05 * (high - low) < t <= high]
        axis.set_major_locator(FixedLocator(ticks))
    ax.ticklabel_format(style="plain", useOffset=False)
    ax.tick_params(labelsize=7.0, length=3, width=0.6, color=carto.INK_FAINT,
                   labelcolor=carto.INK_MUTED, pad=2)
    for label in ax.get_yticklabels():
        label.set_rotation(90)
        label.set_va("center")
    ax.set_xlabel(f"Easting (m), UTM zone {zone}N / WGS84", fontsize=7.5, color=carto.INK_MUTED)
    ax.set_ylabel("Northing (m)", fontsize=7.5, color=carto.INK_MUTED)
    # hairlines over the ground and under the names, as on every other map
    ax.grid(False)
    x0, x1 = ax.get_xlim()
    y0, y1 = ax.get_ylim()
    lines = [[(x, y0), (x, y1)] for x in ax.get_xticks() if x0 < x < x1]
    lines += [[(x0, y), (x1, y)] for y in ax.get_yticks() if y0 < y < y1]
    ax.add_collection(LineCollection(lines, colors=carto.GRATICULE, linewidths=0.5, zorder=5.0),
                      autolim=False)
    ax.set_aspect("equal")


#: Where the interpolated surfaces lie: over the water, whose edge is no
#: better placed than the pegs are, and under the roads.
_SURFACE = 4.4


def _box_of(ax, zone: int) -> tuple[float, float, float, float]:
    """A map drawn in UTM metres, in degrees."""
    x0, x1 = ax.get_xlim()
    y0, y1 = ax.get_ylim()
    corners = [utm_to_geographic(e, n, zone) for e in (x0, x1) for n in (y0, y1)]
    return (min(lon for _, lon in corners), min(lat for lat, _ in corners),
            max(lon for _, lon in corners), max(lat for lat, _ in corners))


def _lay_out(fig, ax, points: list[MapPoint], zone: int, style: HouseStyle, title: str,
             handles: dict | None = None, labels=(), compact=(), names=(), key_title: str = "",
             drawn: dict | None = None) -> MapSheet:
    """Everything the survey maps share, once the data is drawn.

    The order matters. The page is laid out first, because the names are
    placed for the frame as it ends up. Then the pegs' own labels are, which
    are what the map is for; ``compact`` holds the shorter wording of each,
    for a survey too dense for every label in full, and ``names`` the shortest,
    for one too dense for that as well. ``drawn`` is told whether the map came
    to ``names_only``. The towns and the rivers take the room that is left.
    """
    _format_grid(ax, zone)
    rows, size = title_rows(title, 0.86 * 72.0 * fig.get_figwidth())
    ax.set_title("\n".join(rows), fontsize=size, fontweight="bold", color=carto.INK, pad=7)
    box = _box_of(ax, zone)
    ground = ground_shown(box)
    foot = 32.0  # points under the frame, past the eastings
    if ground:
        handles = {**(handles or {}), **{entry.label: entry.handle() for entry in key_for_ground(box, ())}}
    if handles:
        columns = min(len(handles), 3)
        ax.legend(handles.values(), handles.keys(), loc="upper center", ncol=columns,
                  markerscale=0.72,
                  bbox_to_anchor=(0.5, 0.0), borderaxespad=0.0, frameon=False,
                  bbox_transform=_below(fig, ax, foot), fontsize=7.2, handletextpad=0.5,
                  columnspacing=1.6, title=key_title or None, title_fontsize=7.4)
        foot += 14.0 * -(-len(handles) // columns) + (13.0 if key_title else 0.0)
    for text in [t for t in ax.texts if t.get_gid() == _NOTE]:
        text.set_text(textwrap.fill(text.get_text(), 104))
        text.set_transform(_below(fig, ax, foot))
        text.set_position((0.5, 0.0))
        foot += 9.6 * (text.get_text().count("\n") + 1) + 2.0
    if ground:
        credits = [phrase("maps.note_generalised"), *credits_for_ground(box, ())]
        ax.text(0.5, 0.0, textwrap.fill(". ".join(c.rstrip(". ") for c in credits), 124),
                transform=_below(fig, ax, foot), ha="center", va="top", fontsize=5.6,
                color=carto.INK_FAINT, linespacing=1.36)
    fig.tight_layout()
    sheet = MapSheet.over(ax, box, style, zone)
    if ground:
        sheet.ground(relief_colour=True)
        sheet.reference(borders=())
    else:
        ax.set_facecolor(carto.LAND)
    spots = [(lon, lat) for lat, lon in
             (utm_to_geographic(p.easting, p.northing, zone) for p in points)]
    sheet.scale_and_north(spots)
    carto.neatline(ax)
    dearest, leaders = _separate_labels(fig, ax, labels, sheet.taken_pixels())
    # A survey too dense for every label in full: the grade line, which the
    # table above carries for every point, gives way, and the labels are placed
    # again. The target keeps its full label. Where one still cannot be read
    # the names alone are written, and only those there is room for, in the
    # order given: labels on top of one another name nobody.
    for wording, enough, sparing in ((compact, _CROSSING, False), (names, _UNREAD, True)):
        if wording and dearest >= enough:
            for leader in leaders:
                leader.remove()
            for ann, shorter in zip(labels, wording, strict=True):
                ann.set_text(_in_rows(ax, shorter))
            dearest, leaders = _separate_labels(fig, ax, labels, sheet.taken_pixels(), sparing)
            if drawn is not None:
                drawn["names_only"] = sparing
    if ground:
        sheet.keep_clear_of([label for label in labels if label.get_visible()])
        for lon, lat in spots:
            sheet.keep_clear(lon, lat, 9.0)
        sheet.places(most=8)
        sheet.river_names(most=3)
        sheet.country_names()
    return sheet


def _below(fig, ax, points: float):
    """Fractions of the frame's width across, and points under its foot down."""
    return ax.transAxes + ScaledTranslation(0.0, -points / 72.0, fig.dpi_scale_trans)


def _in_rows(ax, text: str) -> str:
    """A peg's label with its name, the first line, broken over rows as on the
    other maps: a long one ran out of the frame on both sides."""
    name, *more = text.split("\n")
    return "\n".join([*name_rows(name, _PEG_TYPE, "bold", 0.8 * 72.0 * ax.figure.get_figwidth()), *more])


#: The type of a peg's label, in points.
_PEG_TYPE = 8.0


def _peg_label(ax, p: MapPoint, text: str, bold: bool = True):
    """What is written beside a peg, where :func:`_separate_labels` starts from."""
    return ax.annotate(
        _in_rows(ax, text), xy=(p.easting, p.northing), xytext=_LABEL_WRITTEN,
        textcoords="offset points", fontsize=_PEG_TYPE, fontweight="bold" if bold else "normal",
        color=carto.INK, zorder=8.6, path_effects=carto.halo(2.2, "#FFFFFFE6"))


def _colour_bar(fig, ax, mappable, label: str):
    """A colour bar exactly as tall as the map it sits beside.

    Sized as a share of the figure, the bar kept the height of the space
    the map was given rather than of the map, and a map of an elongated
    survey - drawn an inch tall to keep a metre east equal to a metre
    north - stood beside a bar three times its height. A bar cut from the
    map's own side follows the map.
    """
    from mpl_toolkits.axes_grid1 import make_axes_locatable

    cax = make_axes_locatable(ax).append_axes("right", size="3.5%", pad=0.08)
    bar = fig.colorbar(mappable, cax=cax)
    # in the type of the map, and wrapped to the height of the bar
    ax.apply_aspect()
    tall = ax.get_position().height * fig.get_figheight() * 72.0
    bar.set_label(textwrap.fill(label, max(16, int(tall / 4.2))), fontsize=7.4,
                  color=carto.INK_MUTED)
    bar.ax.tick_params(labelsize=6.8, length=2.5, width=0.6, color=carto.INK_FAINT,
                       labelcolor=carto.INK_MUTED, pad=2)
    bar.outline.set_edgecolor(carto.COAST)
    bar.outline.set_linewidth(0.7)
    return bar


def _pad_limits(ax, points: list[MapPoint], pad_frac=0.25, min_pad=150.0) -> None:
    x0, x1, y0, y1 = _extent(points, pad_frac, min_pad)
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)


def site_location_map(
    points: list[MapPoint],
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Site location map",
    boundary_geojson: str | Path | None = None,
):
    """Survey point location map on a UTM grid."""
    if not points:
        raise ValueError("site_location_map needs at least one survey point")
    style = style or HouseStyle()
    with figure_context(style):
        fig, ax = plt.subplots(figsize=_figsize(style, *_extent(points)))
        _pad_limits(ax, points)
        if boundary_geojson:
            _plot_boundary(ax, boundary_geojson, zone)
        kinds: dict[str, object] = {}
        for p in points:
            shape, colour, size = marker_style(p.kind)
            handle, = ax.plot(p.easting, p.northing, shape, ms=size, mfc=colour,
                              mec="white", mew=1.0, zorder=7.4)
            kinds.setdefault(p.kind, handle)
        labels = [_peg_label(ax, p, p.label) for p in points]
        sheet = _lay_out(fig, ax, points, zone, style, title, kinds, labels, names=[p.label for p in points])
        return sheet.save(path)


def _clip_to_surveyed_ground(ax, grid, e, n, gx, gy):
    """Blank the interpolated surface outside the ground the survey covered.

    An interpolated resistivity or thickness surface is read as data: a
    hydrogeologist looking at a contour 400 m from the nearest sounding will
    site a borehole on it. Outside the hull of the points there is no
    measurement behind the colour at all - it is the interpolator continuing a
    trend - so the surface is blanked there rather than drawn in a shade that
    looks like every other shade on the map.

    Points along a single traverse line enclose no area and so have no hull to
    clip to. That is an ordinary survey, not an error, so the surface is drawn
    and the figure says on its own face that the values away from the line are
    extrapolated. A caption can be skipped; a line across the middle of the
    figure cannot.
    """
    try:
        from matplotlib.path import Path as MplPath
        from scipy.spatial import ConvexHull

        hull = ConvexHull(np.column_stack([e, n]))
        poly = np.column_stack([e, n])[hull.vertices]
        inside = MplPath(poly).contains_points(
            np.column_stack([gx.ravel(), gy.ravel()])
        ).reshape(gx.shape)
        return np.where(inside, grid, np.nan), True
    except Exception:  # noqa: BLE001 - said on the map itself
        _note(ax, "Surface not clipped: the survey points enclose no "
                  "area, so values away from them are extrapolated.")
        return grid, False


def _keep_surface(path, grid, gx, gy, zone: int, log_scale: bool = False):
    """Write the surface a map drew beside its picture, as a GeoTIFF.

    The grid is computed to draw the map; rendering it and dropping it is
    what made these maps answer "what does it look like" and nothing
    else. As a raster the same numbers can be sampled at the borehole,
    contoured at a chosen interval, or laid under imagery, in any GIS.

    ``grid`` is the clipped surface, or ``None`` when there is none a
    raster can stand for, and then a raster an earlier drawing left
    beside the same picture is removed rather than left to describe a
    map that no longer says it.

    ``gx`` and ``gy`` are pixel *centres* from :func:`numpy.linspace`, so
    the corner written is half a pixel out from the first one: the file
    says ``PixelIsArea``, and a raster shifted half a pixel is a raster
    nobody notices is wrong. A surface interpolated in log10 is written
    un-logged, because a raster of resistivity has to hold ohm-m -
    nobody opening it in a GIS will know to raise it to the power.
    """
    raster = Path(path).with_suffix(".tif")
    if grid is None:
        raster.unlink(missing_ok=True)
        return None
    from ..geotiff import utm_epsg, write_geotiff

    pixel_width = float(gx[0, 1] - gx[0, 0])
    pixel_height = float(gy[1, 0] - gy[0, 0])
    return write_geotiff(
        raster,
        np.power(10.0, grid) if log_scale else grid,
        west=float(gx.min()) - pixel_width / 2.0,
        north=float(gy.max()) + pixel_height / 2.0,
        pixel_width=pixel_width,
        pixel_height=pixel_height,
        epsg=utm_epsg(zone),
    )


def _raster_worthy(grid, clipped: bool, points: list[MapPoint]):
    """The surface a raster may carry, or ``None`` when it may carry none.

    Only a surface blanked outside the surveyed hull: an unclipped one
    says on the face of the map that its values away from the points are
    extrapolated, and a raster has no face to say it on. And none where a
    point is a lower bound: the map writes "at least" beside it, and a
    GIS sampling the raster there would read the floor as the value.
    """
    if grid is None or not clipped or any(p.minimum for p in points):
        return None
    return grid


def interpolated_label(p: MapPoint, surface: bool) -> str:
    """What an interpolated map writes beside a point."""
    text = p.label
    if p.minimum:
        # a lower bound is said to be one beside its peg whether or not a
        # surface is drawn: the contour there is a floor, and without the
        # words it reads as the value itself
        text += f"\nat least {p.value:.3g}"
    elif not surface and p.value is not None:
        # p.value is the value as measured; only the gridded array was ever
        # log10'd. Exponentiating it again labelled a 250 ohm-m point
        # "1e+250", and a 1000 ohm-m point raised OverflowError, which is
        # neither ValueError nor RuntimeError and so walked past the
        # geophysical report's per-figure guard and took the whole document
        # down.
        text += f"\n{p.value:.3g}"
    return text


def _interpolated_map(
    points: list[MapPoint],
    zone: int,
    title: str,
    cbar_label: str,
    path: str | Path | None,
    style: HouseStyle | None,
    log_scale: bool = False,
    cmap: str | Colormap = "viridis",
    raster: bool = True,
):
    """An interpolated survey surface, drawn and, with ``path``, kept.

    With ``path`` and ``raster`` the surface is also written beside the
    picture as a GeoTIFF of the same name (:func:`_keep_surface`).
    """
    style = style or HouseStyle()
    valued = [p for p in points if p.value is not None]
    if len(valued) < 3:
        raise ValueError(
            "Interpolated maps need at least three points with values; "
            f"got {len(valued)}. Produce a site location map instead."
        )
    e = np.array([p.easting for p in valued])
    n = np.array([p.northing for p in valued])
    v = np.array([p.value for p in valued], dtype=float)
    if log_scale:
        v = np.log10(v)
    pad = max(max(e.max() - e.min(), n.max() - n.min()) * 0.25, 100.0)
    gx, gy = np.meshgrid(
        np.linspace(e.min() - pad, e.max() + pad, 220),
        np.linspace(n.min() - pad, n.max() + pad, 220),
    )
    grid = _surface(e, n, v, gx, gy)

    with figure_context(style):
        fig, ax = plt.subplots(
            figsize=_figsize(style, gx.min(), gx.max(), gy.min(), gy.max()))
        clipped = False
        if grid is not None:
            grid, clipped = _clip_to_surveyed_ground(ax, grid, e, n, gx, gy)
            cs = ax.contourf(gx, gy, grid, levels=12, cmap=cmap, alpha=0.86, zorder=_SURFACE)
            ax.contour(gx, gy, grid, levels=cs.levels, colors="white", linewidths=0.5,
                       zorder=_SURFACE + 0.02)
            cbar = _colour_bar(fig, ax, cs, cbar_label)
            if log_scale:
                ticks = cbar.get_ticks()
                cbar.set_ticks(ticks)
                cbar.set_ticklabels([f"{10**t:.0f}" for t in ticks])
        else:
            # a line of pegs: the values are printed at the points instead
            _no_surface_note(ax, len(valued))
        for p in valued:
            ax.plot(p.easting, p.northing, "o", ms=7, mfc="white",
                    mec=carto.INK, mew=1.2, zorder=7.4)
        labels = [_peg_label(ax, p, interpolated_label(p, grid is not None)) for p in valued]
        ax.set_xlim(gx.min(), gx.max())
        ax.set_ylim(gy.min(), gy.max())
        sheet = _lay_out(fig, ax, valued, zone, style, title, None, labels)
        if path is not None and raster:
            _keep_surface(path, _raster_worthy(grid, clipped, valued), gx, gy, zone, log_scale)
        return sheet.save(path)


def _suitability_ranking(
    points: list[MapPoint],
    tie: bool | None = None,
    ranking: list[str] | None = None,
) -> dict:
    """What the ranking lets a suitability map say about which peg to drill.

    ``tie`` is the ranking's own verdict on its two leaders, from
    :func:`groundwater.siting.ranking_tie` with the project's
    ``ranking_tie_points``. The map used to decide it again, three points
    apart on the rounded values it prints, and a project with a different
    tie margin got a report calling two points indistinguishable over a map
    that starred one of them. Left unset, as by a caller drawing points on
    their own, it is decided here by the same rule on the points' values,
    and only between the points ranked first and second.

    ``ranking`` is every scored sounding in rank order, placed or not. The
    points on the map are only the ones with a recorded position, and a
    recommended point that has none is not on the map at all: the caption
    used to promise a star over a map with no star on it, naming the
    runner-up as the target. Left unset, every ranked point is taken to be
    on the map.
    """
    valued = [p for p in points if p.value is not None]
    ranked = sorted((p for p in valued if p.rank is not None), key=lambda p: p.rank)
    if ranking is None:
        ranking = [p.label for p in ranked]
    if tie is None:
        # the gap to the tenth of a point, as tied_leaders takes it: 64.1
        # less 61.1 is 2.999999999999993 in doubles, not under 3
        tie = (
            len(ranked) >= 2 and ranked[0].rank == 1 and ranked[1].rank == 2
            and round(abs(float(ranked[0].value) - float(ranked[1].value)), 1)
            < VESConfig().ranking_tie_points
        )
    leaders = list(ranking[: 2 if tie else 1])
    on_map = {p.label for p in points}
    unplaced = [label for label in leaders if label not in on_map]
    return {
        "tie": bool(tie),
        "leaders": leaders,
        "unplaced": unplaced,
        "recommended": leaders[0] if leaders and not tie and not unplaced else None,
    }


def unplaced_text(unplaced: list[str], where: str = "this map") -> str:
    """The sentence a map owes its reader for a leading point it cannot show."""
    if not unplaced:
        return ""
    if len(unplaced) == 1:
        return f"{unplaced[0]} has no recorded position and is not on {where}."
    return (f"{' and '.join(unplaced)} have no recorded position and are not "
            f"on {where}.")


def suitability_map(
    points: list[MapPoint],
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
    title: str = "Drill-target suitability",
    tie: bool | None = None,
    ranking: list[str] | None = None,
    raster: bool = True,
    drawn: dict | None = None,
):
    """Drill-target suitability map from scored VES points.

    Each point carries its confidence-weighted suitability as ``value``
    (the number the ranking is decided on), its grade as ``kind`` and its
    rank. Points are coloured red (poor) to green (good). The recommended
    target - rank 1 - is drawn as a star with its grid coordinates written
    beside it, because the point of this map is that somebody walks to
    that peg and not to the other one; two points that cannot be told
    apart on geophysical grounds are said to be a tie. With three or more
    points that enclose an area a suitability surface is interpolated,
    masked to the convex hull of the surveyed points so it never
    extrapolates a drill-target confidence beyond where data exists.

    ``tie`` and ``ranking`` are the ranking's own verdict and order, as
    :func:`_suitability_ranking` reads them; a report passes both, so the
    map, its caption and the text around it say the same thing.

    Each point is labelled with its rank and weighted score, and with its
    grade named as the grade of its suitability. The label used to pair
    the weighted score with that grade - "29 - Good" - when 29 is Poor on
    the grade's own scale: the grade is of the score before the confidence
    discount, and the label now says which score it grades. A survey with no
    room for that carries the names alone, and ``drawn`` is told so under
    ``names_only``, for the caption.

    With ``path`` and ``raster`` the masked surface is also written beside
    the picture as a GeoTIFF of the same name. Outside the hull it is
    NaN: a suitability of zero there would be a score rather than the
    absence of one.
    """
    style = style or HouseStyle()
    valued = [p for p in points if p.value is not None]
    if not points:
        raise ValueError("suitability_map needs at least one point")
    kept = gx = gy = None
    verdict = _suitability_ranking(points, tie, ranking)
    # ten steps, the same for the pegs, the surface and the bar
    steps = np.linspace(0, 100, 11)
    cmap, norm = plt.get_cmap("RdYlGn"), BoundaryNorm(steps, 256)
    with figure_context(style):
        fig, ax = plt.subplots(figsize=_figsize(style, *_extent(points)))
        _pad_limits(ax, points)
        shown = None
        if len(valued) >= 3:
            e = np.array([p.easting for p in valued])
            n = np.array([p.northing for p in valued])
            v = np.array([p.value for p in valued], dtype=float)
            x0, x1 = ax.get_xlim()
            y0, y1 = ax.get_ylim()
            gx, gy = np.meshgrid(np.linspace(x0, x1, 200), np.linspace(y0, y1, 200))
            grid = _surface(e, n, v, gx, gy)
            if grid is not None:
                grid, clipped = _clip_to_surveyed_ground(ax, grid, e, n, gx, gy)
                kept = _raster_worthy(grid, clipped, valued)
                shown = ax.contourf(
                    gx, gy, grid, levels=steps, cmap=cmap, norm=norm, alpha=0.75,
                    zorder=_SURFACE,
                )
            else:
                _no_surface_note(ax, len(valued))
        if valued:
            # two pegs have colours as much as twenty do, and a colour with no
            # key is a guess
            _colour_bar(fig, ax, shown or plt.cm.ScalarMappable(norm, cmap),
                        "Drilling suitability, confidence weighted (0-100)")
        handles: dict[str, object] = {}
        labels = []
        for p in points:
            colour = cmap(norm(min(p.value, 99.999))) if p.value is not None else "#888888"
            recommended = p.rank == 1 and not verdict["tie"]
            handle, = ax.plot(
                p.easting, p.northing, "*" if recommended else "o",
                ms=18 if recommended else 11, mfc=colour, mec=carto.INK, mew=1.2,
                zorder=7.8 if recommended else 7.4,
            )
            handles.setdefault(
                "recommended drill target" if recommended else "surveyed point",
                handle,
            )
            labels.append((
                (0 if recommended else 1, p.rank if p.rank is not None else 10**6),
                _peg_label(ax, p, suitability_label(p, recommended), recommended),
                suitability_label(p, recommended, compact=True),
                suitability_label(p, True) if recommended else p.label,
            ))
        note = suitability_map_note(verdict)
        if note:
            # why there is no star, on the face of the map: a reader who sees
            # the pegs and no star reads the omission as an oversight
            _note(ax, note)
        labels.sort(key=lambda item: item[0])
        _, written, compact, names = zip(*labels, strict=True)
        sheet = _lay_out(fig, ax, points, zone, style, title, handles, written, compact, names, drawn=drawn)
        if path is not None and raster:
            _keep_surface(path, kept, gx, gy, zone)
        return sheet.save(path)


#: Where every label is written, up and to the right of its point, in points.
_LABEL_WRITTEN = (11, 6)
#: The directions a label is tried in around its point, the diagonals and
#: the four quarters first and every ten degrees after them.
_LABEL_ANGLES = (30, 150, -30, -150, 90, -90, 0, 180) + tuple(
    a for a in range(-170, 180, 10) if a not in (30, 150, -30, -150, 90, -90, 0)
)
#: How far out, in points, a label is tried in each direction.
_LABEL_RADII = tuple(range(12, 330, 8))
#: Past this distance from its point, in points, a label gets a leader line.
_LEADER_FROM = 16.0
#: What a clear place costs over one a point nearer. A leader through a peg, a
#: label or another leader costs more than any distance. A place as near to
#: another peg as to the label's own costs a few rings, close by more than far
#: off: the label would be read as that peg's.
_CROSSING = 1000.0
_ASTRAY = (40.0, 12.0)
#: And one that covers something more than any that does not, by its square
#: points. A label is still read with a few of its letters over a peg, but not
#: with four or more of them under another label.
_COVERING = 1e6
_UNREAD = _COVERING + 200.0
#: A label is told to be its own peg's when it is this much nearer to it, in
#: points, than to any other.
_TOLD_APART = 1.0
#: How often the labels a leader runs through are placed again.
_SWEEPS = 4


def _label_slots() -> np.ndarray:
    """Every place a label is tried, as ``(dx, dy, hx, vy, radius)`` rows,
    nearest first. The first row is the place it is written.

    ``dx, dy`` is the offset in points from the point to the label's anchor,
    and ``hx, vy`` where the anchor sits on the label's box as a share of
    its width and height from the lower left: a label to the right of its
    point is anchored on its left edge, one above it on its bottom edge.
    """
    rows = [(*_LABEL_WRITTEN, 0.0, 0.0, 0.0)]
    for radius in _LABEL_RADII:
        for angle in _LABEL_ANGLES:
            dx = radius * np.cos(np.radians(angle))
            dy = 0.6 * radius * np.sin(np.radians(angle))
            hx = 0.0 if dx > 1 else 1.0 if dx < -1 else 0.5
            vy = 0.0 if dy > 1 else 1.0 if dy < -1 else 0.5
            rows.append((dx, dy, hx, vy, radius))
    return np.array(rows)


_LABEL_SLOTS = _label_slots()
_ALIGN = {0.0: ("left", "bottom"), 0.5: ("center", "center"), 1.0: ("right", "top")}


def _separate_labels(fig, ax, annotations, taken=(), sparing: bool = False) -> tuple[float, list]:
    """Move each label to the nearest place where it covers nothing and is
    read as its own point's.

    Every label was written up and to the right of its point, so on a
    dense survey the four-line labels ran through each other and through
    the neighbouring pegs, and the map named nobody. A label stays where it
    was written if it has room there and stands nearer to its own peg than
    to another. Otherwise :func:`_label_places` finds it a place round its
    point, and one moved off its point, or as near to another peg as to its
    own, is tied to its own by a leader line.

    ``taken`` is the ground under the scale bar and the arrow, in pixels.
    Returns what the worst place cost, which is under ``_CROSSING`` where no
    leader runs through anything and under ``_COVERING`` where no label covers
    anything, and the leader lines drawn. With ``sparing`` a label that has no
    room is left out, and not laid over another.
    """
    if not annotations:
        return 0.0, []
    # drawn once so the frame is measured where it will be: the equal aspect
    # and the colour bar are only applied when the figure is drawn. Not through
    # the figure's canvas, which may be gone by now, as figure_context says
    fig.draw_without_rendering()
    frame = ax.get_window_extent()
    own = set(map(id, annotations))
    boxes = [line.get_window_extent() for line in ax.get_lines()]
    boxes += [
        t.get_window_extent() for t in ax.texts
        if id(t) not in own and (t.get_text() or getattr(t, "arrow_patch", None))
    ]
    legend = ax.get_legend()
    if legend is not None:
        boxes.append(legend.get_window_extent())
    written = []
    for ann in annotations:
        # from where it is written, whatever an earlier pass did with it
        ann.xyann = _LABEL_WRITTEN
        ann.set_horizontalalignment("left")
        ann.set_verticalalignment("baseline")
        written.append(ann.get_window_extent())
    scale = fig.dpi / 72.0
    slots, tied, dearest = _label_places(
        np.array([ax.transData.transform(ann.xy) for ann in annotations]) / scale,
        np.array([[b.x0, b.y0, b.x1, b.y1] for b in written]) / scale,
        np.array([[b.x0, b.y0, b.x1, b.y1] for b in boxes] + [*taken]).reshape(-1, 4) / scale,
        # a label against the neatline would lose its last letter's halo
        np.array([frame.x0, frame.y0, frame.x1, frame.y1]) / scale + (2.0, 2.0, -2.0, -2.0), sparing)
    leaders = []
    for ann, slot, leads in zip(annotations, slots, tied, strict=True):
        ann.set_visible(slot >= 0)
        dx, dy, hx, vy, _ = _LABEL_SLOTS[slot]
        if slot > 0:
            ann.xyann = (float(dx), float(dy))
            ann.set_horizontalalignment(_ALIGN[hx][0])
            ann.set_verticalalignment(_ALIGN[vy][1])
        if leads:
            leader = ax.annotate(
                "", xy=ann.xy, xytext=(float(dx), float(dy)), textcoords="offset points",
                arrowprops=dict(arrowstyle="-", color="#555555", lw=0.6, shrinkA=0, shrinkB=7),
                zorder=7.0,
            )
            leader.set_in_layout(False)
            leaders.append(leader)
    return dearest, leaders


def _label_places(pegs: np.ndarray, written: np.ndarray, solid: np.ndarray, frame: np.ndarray,
                  sparing: bool = False) -> tuple[list[int], list[bool], float]:
    """The place of each label, as a row of :data:`_LABEL_SLOTS`, or -1 for one
    that is left out; whether it needs a leader; and what the worst place cost.

    All in points: where the pegs are, the box each label has where it is
    written, the boxes no label may touch, and the frame. Labels are placed
    in the order given - the recommended target first, then by rank, so the
    peg somebody walks to keeps the nearest place. Each takes the place that
    costs least of those inside the frame and clear of every box, and the
    ones a leader runs through, or whose own leader runs through something,
    are then placed again round the others while that costs less. Where
    nothing is clear, a label goes where it covers least; with ``sparing`` it
    is left out, unless it is the first.
    """
    offsets, ring = _LABEL_SLOTS[:, :2], _LABEL_SLOTS[:, 4]
    far = np.hypot(*offsets.T)
    # a leader leaves its own peg nine points out
    start = np.minimum(1.0, 9.0 / far)[:, None]
    choices = []
    for peg, box in zip(pegs, written, strict=True):
        size = box[2:] - box[:2]
        corner = peg + offsets - _LABEL_SLOTS[:, 2:4] * size
        corner[0] = box[:2]
        places = np.hstack([corner, corner + size])
        lines = np.hstack([peg + offsets * start, peg + offsets])
        gone = size.prod() - _shared_ground(places, frame[None])[:, 0]
        # two readings on one peg are told apart by their labels alone
        apart = np.hypot(*(pegs - peg).T) > 0.5
        off = np.hypot(*(np.maximum(np.maximum(places[:, None, i] - pegs[None, :, i],
                                               pegs[None, :, i] - places[:, None, i + 2]), 0.0)
                         for i in (0, 1)))
        astray = (off[:, apart].min(axis=1, initial=np.inf)
                  < off[:, ~apart].min(axis=1) + _TOLD_APART)
        leads = (far > _LEADER_FROM) & (ring > 0) | astray
        beside = ~((solid[:, :2] <= peg) & (peg <= solid[:, 2:])).all(axis=1)
        cost = (ring + astray * np.where(far > _LEADER_FROM, _ASTRAY[1], _ASTRAY[0])
                + _CROSSING * leads * lines_meet(lines, solid[beside]).sum(axis=1))
        choices.append((places, lines, leads, cost,
                        _shared_ground(places, solid).sum(axis=1) + gone))

    slots = [-1] * len(pegs)

    def costs(k: int) -> np.ndarray:
        """What each place costs label k among the others as they stand."""
        places, lines, leads, cost, covers = choices[k]
        others = [(choices[j], slot) for j, slot in enumerate(slots) if j != k and slot >= 0]
        # two labels side by side need a space between them, as two words do
        boxes = np.array([c[0][slot] + (-2.5, 0.0, 2.5, 0.0) for c, slot in others]).reshape(-1, 4)
        strings = np.array([c[1][slot] for c, slot in others if c[2][slot]]).reshape(-1, 4)
        crossed = (lines_meet(strings, places).sum(axis=0)
                   + leads * (lines_meet(lines, boxes).sum(axis=1)
                              + _lines_cut(lines, strings).sum(axis=1)))
        covers = covers + _shared_ground(places, boxes).sum(axis=1)
        # a crossed leader is untidy, overlapping words cannot be read
        return np.where(covers > 1e-9, _COVERING + covers, cost + _CROSSING * crossed)

    for k in range(len(pegs)):
        cost = costs(k)
        slots[k] = -1 if sparing and k and cost.min() >= _COVERING else int(np.argmin(cost))
    for _ in range(_SWEEPS):
        moved = False
        for k, slot in enumerate(slots):
            if slot < 0:
                continue
            cost = costs(k)
            if cost[slot] >= _CROSSING and cost.min() < cost[slot] - 1e-9:
                slots[k], moved = int(np.argmin(cost)), True
        if not moved:
            break
    dearest = max(float(costs(k)[slot]) for k, slot in enumerate(slots) if slot >= 0)
    return slots, [slot >= 0 and bool(choices[k][2][slot]) for k, slot in enumerate(slots)], dearest


def _shared_ground(some: np.ndarray, others: np.ndarray) -> np.ndarray:
    """The ground each box, a row, shares with each of the others."""
    sides = (np.minimum(some[:, None, 2:], others[None, :, 2:])
             - np.maximum(some[:, None, :2], others[None, :, :2]))
    return np.clip(sides, 0.0, None).prod(axis=2)


def _lines_cut(some: np.ndarray, others: np.ndarray) -> np.ndarray:
    """Whether each line, a row, cuts each of the others."""
    a, b = some[:, None, :], others[None, :, :]
    (ux, uy), (vx, vy) = (np.moveaxis(line[..., 2:] - line[..., :2], 2, 0) for line in (a, b))
    gx, gy = np.moveaxis(b[..., :2] - a[..., :2], 2, 0)
    turn = ux * vy - uy * vx
    turn = np.where(turn == 0, 1e-12, turn)
    s, t = (gx * vy - gy * vx) / turn, (gx * uy - gy * ux) / turn
    return (s >= 0) & (s <= 1) & (t >= 0) & (t <= 1)


def suitability_label(p: MapPoint, recommended: bool, compact: bool = False) -> str:
    """What a suitability map writes beside a point.

    The rank and the weighted score, and the grade named as the grade of
    the suitability; the grid coordinates too at the recommended target.
    ``compact`` is the label of a map too dense for every label in full:
    the grade line gives way, except at the recommended target.
    """
    label = p.label
    if p.value is not None:
        label += ("\n" + (f"Rank {p.rank}, " if p.rank is not None else "")
                  + f"weighted {p.value:.0f}")
        if recommended or not compact:
            label += f"\n{p.kind} suitability"
    if recommended:
        label += f"\nE {p.easting:.0f}  N {p.northing:.0f}"
    return label


def suitability_map_note(verdict: dict) -> str:
    """The line under a suitability map that has no star."""
    if verdict["tie"]:
        note = (
            f"{verdict['leaders'][0]} and {verdict['leaders'][1]} are "
            "indistinguishable on geophysical grounds; choose between them on "
            "access and sanitary distances."
        )
        if verdict["unplaced"]:
            note += " " + unplaced_text(verdict["unplaced"])
        return note
    if verdict["unplaced"]:
        return (f"The recommended point, {verdict['unplaced'][0]}, has no recorded "
                "position and is not on this map.")
    return ""


def suitability_map_state(
    points: list[MapPoint],
    tie: bool | None = None,
    ranking: list[str] | None = None,
) -> dict:
    """What a suitability map of these points will show, for its caption.

    A caption used to promise "the interpolated surface is blanked outside
    the ground the survey covered" over a figure of two dots with no
    surface at all, and "the star is the recommended target" over a map
    whose recommended point had no position and so no star. The caption is
    written from this, so it describes the figure it sits under. ``tie``
    and ``ranking`` are the ones the map is drawn with.
    """
    valued = [p for p in points if p.value is not None]
    e = [p.easting for p in valued]
    n = [p.northing for p in valued]
    return {
        "n_points": len(valued),
        "surface": len(valued) >= 3 and points_enclose_an_area(e, n),
        **_suitability_ranking(points, tie, ranking),
    }


def iso_resistivity_map(
    points: list[MapPoint],
    zone: int,
    ab2: float,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
):
    """Iso-apparent-resistivity map for one AB/2 spacing.

    ``points`` carry the apparent resistivity at that spacing as their
    value. Needs at least three sounding positions.
    """
    return _interpolated_map(
        points,
        zone,
        title=f"Iso-resistivity map at AB/2 = {ab2:g} m",
        cbar_label="Apparent resistivity (ohm-m)",
        path=path,
        style=style,
        log_scale=True,
    )


def overburden_thickness_map(
    points: list[MapPoint],
    zone: int,
    path: str | Path | None = None,
    style: HouseStyle | None = None,
):
    """Overburden (depth to bedrock) thickness map from the VES models."""
    return _interpolated_map(
        points,
        zone,
        title="Overburden thickness map",
        cbar_label="Overburden thickness (m)",
        path=path,
        style=style,
        log_scale=False,
        cmap="YlGnBu",
    )
