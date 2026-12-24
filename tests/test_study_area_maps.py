"""The study area, topographic and subsurface maps.

Three groups of assertions, and they are not the same kind of assertion.
The figures are checked for having been drawn at all - a PNG a report can
embed - because asserting on the contents of a raster is asserting on
matplotlib. The terrain figures are the exception: the browser draws the
same four, so their PNGs are read at cells whose colours the two apps
share. What is checked properly is everything around the figure: the
readers, which parse real file formats byte for byte and must not quietly
mis-place a tile by a degree; the geometry, which decides whether a
cross-section through these soundings means anything; and the refusals,
which are the point of the whole module. A map that cannot be drawn
honestly must fail loudly rather than draw something plausible.
"""

from __future__ import annotations

import math
import struct
from pathlib import Path

import numpy as np
import pytest

from groundwater.mapping import (
    ElevationGrid,
    apparent_resistivity_pseudosection,
    aquifer_thickness_map,
    bedrock_elevation_map,
    bedrock_elevation_points,
    common_ab2_spacings,
    depth_to_bedrock_map,
    iso_resistivity_points,
    load_elevation,
    plot_ground_profile,
    plot_study_area_map,
    plot_topographic_map,
    protective_capacity_map,
    read_esri_ascii,
    read_srtm_hgt,
    read_xyz,
    subsurface_map_points,
    transverse_resistance_map,
    traverse_profile,
)
from groundwater.mapping.elevation import row_metric
from groundwater.mapping.subsurface import PROTECTIVE_CLASSES
from groundwater.mapping.terrain import hillshade, slope_percent
from groundwater.models import LayeredModel, SiteMetadata, VESSounding
from groundwater.ves import interpret_model

# Kuntolo, in basement terrain well inside the country, so the window is
# never half ocean and the chiefdom layer always has something to draw.
KUNTOLO = dict(easting=178000.0, northing=1000000.0, utm_zone=29)


def _site(**over) -> SiteMetadata:
    fields = dict(community="Kuntolo", district="Bombali", **KUNTOLO)
    fields.update(over)
    return SiteMetadata(**fields)


def _traverse(n: int = 5, scatter_m: float = 8.0, seed: int = 3):
    """A synthetic basement traverse: topsoil, weathered zone, fresh rock."""
    rng = np.random.default_rng(seed)
    ab2 = np.array([1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 25, 32, 40, 50, 65, 80, 100.0])
    soundings, interps = [], []
    for k in range(n):
        easting = KUNTOLO["easting"] + k * 120.0 + rng.normal(0, scatter_m)
        northing = KUNTOLO["northing"] + k * 55.0 + rng.normal(0, scatter_m)
        site = _site(easting=easting, northing=northing,
                     elevation_m=70.0 + k * 3.5)
        rho_app = np.interp(
            np.log10(ab2), np.log10([1, 5, 20, 100]),
            [300.0, 120.0, 70.0 + k * 8, 900.0],
        )
        sounding = VESSounding(
            site=site, sounding_id=f"VES {k + 1}", ab2=ab2,
            mn=np.full(ab2.size, 0.5), rho_app=rho_app,
        )
        model = LayeredModel(
            resistivities=np.array([320.0, 55.0 + k * 9, 4200.0]),
            thicknesses=np.array([2.5 + k * 0.4, 14.0 + k * 5.5]),
            sounding_id=sounding.sounding_id,
        )
        interp = interpret_model(sounding, model)
        interp.site_easting = easting
        interp.site_northing = northing
        interp.site_elevation_m = site.elevation_m
        soundings.append(sounding)
        interps.append(interp)
    return soundings, interps


# ---------------------------------------------------------------------------
# Study area map
# ---------------------------------------------------------------------------

def test_study_area_map_renders_with_its_overlays(tmp_path):
    path = plot_study_area_map(
        _site(), path=tmp_path / "study.png", radius_km=25,
        points=[
            {"lat": 9.04, "lon": -12.05, "label": "VES 1", "kind": "VES point"},
            {"lat": 9.05, "lon": -12.06, "label": "BH 1", "kind": "borehole"},
            {"lat": 9.03, "lon": -12.04, "kind": "water point"},
        ],
    )
    assert path.stat().st_size > 30_000


def test_study_area_map_without_a_gps_fix_covers_the_recorded_area(tmp_path):
    """A district is still a study area, and the title says which."""
    site = SiteMetadata(community="Kuntoloh", district="Port Loko")
    path = plot_study_area_map(site, path=tmp_path / "study.png", radius_km=30)
    assert path.exists()


def test_study_area_map_needs_somewhere_to_centre_on(tmp_path):
    with pytest.raises(ValueError, match="somewhere to centre on"):
        plot_study_area_map(SiteMetadata(community="Nowhere"),
                            path=tmp_path / "study.png")


def test_study_area_map_takes_the_geological_tint(tmp_path):
    path = plot_study_area_map(_site(), path=tmp_path / "study_geo.png",
                               radius_km=20, show_geology=True)
    assert path.stat().st_size > 30_000


def test_a_zoomed_unit_map_says_what_scale_it_came_from():
    """The 1:5M caveat appears on a local window and not on a national map."""
    from groundwater.mapping.regional import _BGS_SOURCE_SCALE, _scale_caveat

    assert _scale_caveat(None, _BGS_SOURCE_SCALE) == ""
    assert _scale_caveat(200.0, _BGS_SOURCE_SCALE) == ""
    note = _scale_caveat(20.0, _BGS_SOURCE_SCALE, "Publisher says so.")
    assert "1:5,000,000" in note
    assert "2.5 km" in note
    assert note.endswith("Publisher says so.")


def test_a_local_unit_map_legends_only_what_is_in_the_window(tmp_path):
    """A legend naming formations that are not on the map is a wrong legend."""
    from groundwater.mapping.regional import _ring_in_box

    box = (-12.2, 8.9, -11.9, 9.2)
    inside = np.array([[-12.1, 9.0], [-12.0, 9.0], [-12.0, 9.1], [-12.1, 9.0]])
    # extents overlap the window, but the shape is nowhere near it: this is
    # the case the old extent-only test got wrong
    elsewhere = np.array([[-13.4, 7.0], [-11.0, 7.0], [-11.0, 7.05],
                          [-13.4, 7.0]])
    crossing = np.array([[-13.0, 9.05], [-11.0, 9.05], [-11.0, 9.06],
                         [-13.0, 9.05]])
    enclosing = np.array([[-14.0, 6.0], [-10.0, 6.0], [-10.0, 11.0],
                          [-14.0, 11.0], [-14.0, 6.0]])
    assert _ring_in_box(inside, box)
    assert not _ring_in_box(elsewhere, box)
    assert _ring_in_box(crossing, box), "a unit slicing the window is in view"
    assert _ring_in_box(enclosing, box), "a unit the window sits inside is in view"


# ---------------------------------------------------------------------------
# Elevation readers
# ---------------------------------------------------------------------------

def _write_hgt(path, side=1201, base=100.0):
    y = np.linspace(0, 1, side)[:, None]
    x = np.linspace(0, 1, side)[None, :]
    z = base + 200 * x + 60 * np.sin(y * 6)
    # the file runs north first, which is the flip the reader has to undo
    np.round(z[::-1, :]).astype(">i2").tofile(str(path))
    return z


def test_srtm_hgt_is_read_the_right_way_up_and_in_the_right_degree_square(tmp_path):
    path = tmp_path / "N08W013.hgt"
    z = _write_hgt(path)
    grid = read_srtm_hgt(path)

    assert grid.bounds == pytest.approx((-13.0, 8.0, -12.0, 9.0))
    assert grid.resolution_note.startswith("3 arc-second")
    # row 0 is the southern edge: the reader flipped the file, so the value
    # at the south-west corner is the one the source had at its last row
    assert grid.z[0, 0] == pytest.approx(z[0, 0], abs=1.0)
    assert grid.z[-1, 0] == pytest.approx(z[-1, 0], abs=1.0)
    # and east is higher, as it was written
    assert grid.z[0, -1] > grid.z[0, 0]


def test_load_elevation_credits_an_undeclared_hgt_as_source_not_stated(tmp_path):
    """An .hgt tile read whole is labelled as the windowed read labels it:
    an SRTM-format tile of unstated source, with no product credit, since
    NASA's SRTM, NASADEM and void-filled compilations all come in this
    format and the file says nothing of whose it is. Prevents the whole-file
    reader crediting NASA/USGS for heights that may be someone else's."""
    from groundwater.mapping.elevation import read_elevation
    from groundwater.text import phrase

    path = tmp_path / "N08W013.hgt"
    _write_hgt(path)
    grid = load_elevation(path)
    assert grid.source == phrase("terrain.label_hgt", n=1, files="N08W013.hgt")
    assert "NASA" not in grid.source
    assert (grid.credit, grid.source_id, grid.sea_clean, grid.files) == ("", "hgt", True, ("N08W013.hgt",))
    windowed = read_elevation([("N08W013.hgt", path)], None, 1.0, margin_km=0.0)
    assert (windowed.grid.source, windowed.grid.credit) == (grid.source, grid.credit)
    # a tile within a degree of a pole is still read whole, as it always was;
    # only the windowed read, which divides by a cell's width, refuses it
    polar = tmp_path / "N89W013.hgt"
    _write_hgt(polar)
    assert load_elevation(polar).source == phrase("terrain.label_hgt", n=1, files="N89W013.hgt")


def test_an_srtm_tile_that_does_not_name_its_corner_is_refused(tmp_path):
    path = tmp_path / "elevation.hgt"
    _write_hgt(path)
    with pytest.raises(ValueError, match="does not name its corner"):
        read_srtm_hgt(path)


def test_an_srtm_tile_of_the_wrong_length_is_refused(tmp_path):
    path = tmp_path / "N08W013.hgt"
    path.write_bytes(struct.pack(">10h", *range(10)))
    with pytest.raises(ValueError, match="not a square"):
        read_srtm_hgt(path)


def test_srtm_voids_survive_as_voids_rather_than_as_a_depth(tmp_path):
    side = 1201
    z = np.full((side, side), 120, dtype=">i2")
    z[600, 600] = -32768
    z.tofile(str(tmp_path / "N08W013.hgt"))
    grid = read_srtm_hgt(tmp_path / "N08W013.hgt")
    assert np.isnan(grid.z).sum() == 1
    assert np.nanmin(grid.z) == 120  # the void did not become the lowest ground


def test_esri_ascii_grid_reads_corner_and_centre_headers(tmp_path):
    corner = tmp_path / "corner.asc"
    corner.write_text(
        "ncols 3\nnrows 2\nxllcorner -13.0\nyllcorner 8.0\ncellsize 0.01\n"
        "NODATA_value -9999\n"
        "10 11 12\n20 21 -9999\n",
        encoding="utf-8",
    )
    grid = read_esri_ascii(corner)
    # xllcorner is the cell's outer edge, so the first centre is half a cell in
    assert grid.lons[0] == pytest.approx(-12.995)
    assert grid.lats[0] == pytest.approx(8.005)
    # the file runs north first, so its last row is this grid's first
    assert grid.z[0].tolist() == [20.0, 21.0, pytest.approx(float("nan"), nan_ok=True)] \
        or (grid.z[0, 0] == 20.0 and math.isnan(grid.z[0, 2]))
    assert grid.z[1].tolist() == [10.0, 11.0, 12.0]

    centre = tmp_path / "centre.asc"
    centre.write_text(
        "ncols 2\nnrows 2\nxllcenter -13.0\nyllcenter 8.0\ncellsize 0.01\n"
        "1 2\n3 4\n",
        encoding="utf-8",
    )
    assert read_esri_ascii(centre).lons[0] == pytest.approx(-13.0)


def test_an_ascii_grid_that_does_not_hold_what_it_declares_is_refused(tmp_path):
    path = tmp_path / "short.asc"
    path.write_text(
        "ncols 3\nnrows 3\nxllcorner -13\nyllcorner 8\ncellsize 0.01\n1 2 3\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="declares 3x3 cells"):
        read_esri_ascii(path)


def test_xyz_columns_are_placed_on_the_grid_whatever_order_they_arrive_in(tmp_path):
    path = tmp_path / "points.xyz"
    path.write_text(
        "# lon lat elevation\n"
        "-13.00 8.01 40\n"
        "-12.99 8.00 20\n"
        "-13.00 8.00 10\n"
        "-12.99 8.01 30\n",
        encoding="utf-8",
    )
    grid = read_xyz(path)
    assert grid.z.shape == (2, 2)
    assert grid.z[0, 0] == 10 and grid.z[1, 1] == 30


def test_unevenly_spaced_points_are_refused_rather_than_interpolated(tmp_path):
    """Gridding scattered heights is the thing this module will not do."""
    path = tmp_path / "scatter.xyz"
    path.write_text(
        "-13.000 8.000 10\n-12.990 8.000 20\n-12.937 8.000 35\n"
        "-13.000 8.010 30\n-12.990 8.010 40\n-12.937 8.010 55\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="unevenly spaced longitudes"):
        read_xyz(path)


def test_a_thin_scatter_on_a_regular_lattice_is_refused_too(tmp_path):
    """Evenly spaced is not the same as a grid: most cells must be filled."""
    path = tmp_path / "sparse.xyz"
    # a tidy 4x4 lattice with only the diagonal recorded
    rows = [f"{-13.0 + k * 0.01:.3f} {8.0 + k * 0.01:.3f} {10 * k}"
            for k in range(4)]
    path.write_text("\n".join(rows) + "\n", encoding="utf-8")
    with pytest.raises(ValueError, match="fills 4 of 16 cells"):
        read_xyz(path)


def test_a_grid_with_a_hole_in_it_is_still_a_grid(tmp_path):
    """A partial export is a map with a gap, not a refusal."""
    path = tmp_path / "holed.xyz"
    rows = [
        f"{-13.0 + i * 0.01:.3f} {8.0 + j * 0.01:.3f} {10 * (i + j)}"
        for i in range(3) for j in range(3)
        if not (i == 1 and j == 1)
    ]
    path.write_text("\n".join(rows) + "\n", encoding="utf-8")
    grid = read_xyz(path)
    assert np.isnan(grid.z).sum() == 1


def test_load_elevation_reads_a_geotiff_and_names_the_formats_it_reads(tmp_path):
    """A GeoTIFF tile reads as it is published, with no GDAL to convert it
    first: the heights the raw reader gives, its source credited only when
    its name says so, and a file of another kind refused with the list of
    what is read rather than with advice to install GDAL."""
    from pathlib import Path

    from groundwater.geotiff import read_geotiff
    from groundwater.text import phrase

    dem = Path(__file__).resolve().parent / "webapp" / "fixtures" / "dem"
    name = "Copernicus_DSM_COG_10_N08_00_W011_00_DEM.tif"
    path = tmp_path / name
    path.write_bytes((dem / name).read_bytes())
    grid = load_elevation(path)
    raster = read_geotiff(dem / name)
    assert np.array_equal(grid.z, raster.z) and np.array_equal(grid.lons, raster.x)
    assert np.array_equal(grid.lats, raster.y) and grid.lats[0] < grid.lats[-1]
    assert grid.source == phrase("terrain.label_copernicus", n=1, tiles="N08 W011")
    assert grid.credit == phrase("terrain.credit_copernicus_modified") and grid.sea_clean
    renamed = tmp_path / "clip.TIFF"
    renamed.write_bytes((dem / name).read_bytes())
    assert load_elevation(renamed).source == phrase("terrain.label_unidentified", files="clip.TIFF")
    path = tmp_path / "dem.dat"
    path.write_bytes(b"II*\x00")
    with pytest.raises(ValueError) as excinfo:
        load_elevation(path)
    message = str(excinfo.value)
    assert ".hgt" in message and ".asc" in message and ".tif" in message
    assert "gdal_translate" not in message


# ---------------------------------------------------------------------------
# Elevation grid and topographic map
# ---------------------------------------------------------------------------

def _grid(n=60, relief=180.0) -> ElevationGrid:
    lons = np.linspace(-12.2, -11.9, n)
    lats = np.linspace(8.9, 9.2, n)
    z = relief * np.sin(np.linspace(0, math.pi, n))[None, :] + 40
    return ElevationGrid(lons, lats, np.repeat(z, n, axis=0),
                         source="test grid", resolution_note="90 m cell")


def test_an_elevation_grid_checks_its_own_shape():
    with pytest.raises(ValueError, match="latitudes and"):
        ElevationGrid(np.arange(3.0), np.arange(4.0), np.zeros((3, 3)))


def test_elevation_at_a_point_is_bilinear_and_refuses_voids():
    grid = _grid()
    assert grid.elevation_at(0.0, 0.0) is None, "outside the grid is not zero"
    inside = grid.elevation_at(-12.05, 9.05)
    assert inside is not None and 40 <= inside <= 230

    holed = _grid()
    holed.z[:] = 100.0
    holed.z[30, 30] = np.nan
    assert holed.elevation_at(float(holed.lons[30]), float(holed.lats[30])) is None


def test_a_window_that_the_model_does_not_cover_says_so():
    with pytest.raises(ValueError, match="Supply a model covering the site"):
        _grid().window(-5.0, 5.0, 10.0)


def test_hillshade_lights_the_north_west_by_default():
    """The default sun is in the north-west, so on a ridge running north and
    south the slope facing west is the brighter. The shading used to
    measure its azimuth a quarter turn out and lit 315 from the north-east,
    where the east-facing slope was brighter and the relief read inverted;
    the old test asked only that the two slopes differ. The values are the
    cosine of incidence, 0 to 1, with no value on the edge of the grid."""
    grid = _grid()
    shade = hillshade(grid)
    assert shade.shape == grid.z.shape
    assert np.nanmin(shade) >= 0.0 and np.nanmax(shade) <= 1.0
    assert np.isnan(shade[0]).all() and np.isnan(shade[:, -1]).all()
    west_facing = float(np.nanmean(shade[:, 10]))
    east_facing = float(np.nanmean(shade[:, -10]))
    assert west_facing > east_facing + 0.01


def test_slope_is_reported_as_a_percentage_of_real_ground():
    """A slope is a hundred times its tangent, measured on each row's cell
    size in metres: a plane rising 3 m in every 100 m eastwards is 3%
    wherever it is measured. The edge has no slope, so the largest is
    taken over the cells that have one."""
    flat = _grid(relief=0.0)
    assert np.nanmax(slope_percent(flat)) == pytest.approx(0.0, abs=1e-9)
    assert np.nanmax(slope_percent(_grid(relief=400.0))) > np.nanmax(slope_percent(_grid()))
    grid = _grid()
    dx = row_metric(grid.lons, grid.lats).dx
    columns = np.arange(len(grid.lons), dtype=float)[None, :]
    plane = ElevationGrid(grid.lons, grid.lats, 50.0 + 0.03 * columns * dx[:, None])
    slope = slope_percent(plane)
    assert np.isnan(slope[0]).all() and np.isnan(slope[:, 0]).all()
    assert np.nanmin(slope) == pytest.approx(3.0, rel=1e-4)
    assert np.nanmax(slope) == pytest.approx(3.0, rel=1e-4)


def test_slope_is_nan_beside_a_void_rather_than_a_cliff():
    """A void has no height, so the eight cells round it have no slope and
    neither does the edge of the grid: they are NaN. The shading used to
    stand the grid's mean height in for a void and drew a cliff round it,
    and the slope took one-sided differences at the edge. Every other cell
    keeps the slope it has without the void."""
    grid = _grid()
    clean = slope_percent(grid)
    holed = _grid()
    holed.z[30, 30] = np.nan
    slope = slope_percent(holed)
    shade = hillshade(holed)
    beside = np.zeros(slope.shape, dtype=bool)
    beside[29:32, 29:32] = True
    edge = np.zeros(slope.shape, dtype=bool)
    edge[[0, -1], :] = True
    edge[:, [0, -1]] = True
    for layer in (slope, shade):
        assert np.isnan(layer[beside]).all()
        assert np.isnan(layer[edge]).all()
        assert np.isfinite(layer[~beside & ~edge]).all()
    assert np.array_equal(slope[~beside & ~edge], clean[~beside & ~edge])
    assert np.nanmax(slope) <= np.nanmax(clean)


def test_topographic_map_renders_with_contours_and_spot_heights(tmp_path):
    path = plot_topographic_map(
        _grid(), _site(), path=tmp_path / "topo.png",
        spot_heights=[(-12.05, 9.05, "VES 1  84 m")],
    )
    assert path.stat().st_size > 30_000


def test_the_contours_numbers_stand_whole_inside_the_frame():
    """matplotlib numbers a contour wherever it runs straight, and the frame
    cut the numbers it put at the edge in half. Each is the height of the
    ground it stands on."""
    import matplotlib.pyplot as plt
    from matplotlib.contour import ContourSet

    grid = _grid()
    fig = plot_topographic_map(grid, _site())
    fig.canvas.draw()
    ax = fig.axes[0]
    frame = ax.get_window_extent()
    numbers = [t for t in ax.texts if t.get_text().isdigit()]
    assert numbers
    for text in numbers:
        box = text.get_window_extent()
        assert box.x0 > frame.x0 and box.x1 < frame.x1, text.get_text()
        assert box.y0 > frame.y0 and box.y1 < frame.y1, text.get_text()
    contours = next(c for c in ax.collections if isinstance(c, ContourSet))
    heights = [t for t in contours.labelTexts if t in numbers]
    assert len(heights) > 3
    for text in heights:
        assert grid.elevation_at(*text.get_position()) == pytest.approx(int(text.get_text()), abs=0.5)
    # the picture reaches the frame on every side: no strip of bare paper
    picture = ax.images[0].get_extent()
    (x0, x1), (y0, y1) = ax.get_xlim(), ax.get_ylim()
    assert picture[0] <= x0 and picture[1] >= x1 and picture[2] <= y0 and picture[3] >= y1
    plt.close(fig)


#: Two abutting GLO-30-style tiles, 40 cells square, named as Copernicus
#: names them (tests/webapp/fixtures/dem/MANIFEST.json)
DEM = Path(__file__).resolve().parent / "webapp" / "fixtures" / "dem"
COPERNICUS_PAIR = ("Copernicus_DSM_COG_10_N08_00_W012_00_DEM.tif",
                   "Copernicus_DSM_COG_10_N08_00_W011_00_DEM.tif")


def _figure_text(fig) -> str:
    """Every piece of text drawn in a figure, with its wrapping undone."""
    texts = list(fig.texts) + [t for ax in fig.axes for t in ax.texts]
    return " ".join(" ".join(t.get_text().split()) for t in texts)


def test_a_topographic_map_is_framed_on_the_square_asked_for_beyond_the_grid_edge():
    """A window running off the edge of a grid used to be cut to the grid,
    so the map came out narrower than the square asked for and off centre,
    with nothing on it to say that ground was missing. The frame is the
    square, the part the grid does not reach is left blank inside it, and
    the share of it is worked out for the page to say."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import area_window
    from groundwater.mapping.basemap import BASEMAP_CREDIT
    from groundwater.mapping.terrain import uncovered_cells

    grid = _grid(n=300)                     # 12.2-11.9 W, 8.9-9.2 N
    site = _site()
    centre = area_window(site, 5.0)
    assert centre is not None
    dlon = 5.0 / (111.32 * math.cos(math.radians(centre.lat)))
    dlat = 5.0 / 111.32
    beyond = centre.lon + dlon - float(grid.lons.max())
    assert 0.0 < beyond < dlon, "Kuntolo's square runs off the grid's east edge"

    fig = plot_topographic_map(grid, site, radius_km=5.0)
    try:
        ax = fig.axes[0]
        assert ax.get_xlim() == pytest.approx((centre.lon - dlon, centre.lon + dlon))
        assert ax.get_ylim() == pytest.approx((centre.lat - dlat, centre.lat + dlat))
        # the catalogue's credit line, with the cell size worked out on the
        # ellipsoid, then the ground's; no border runs through this square
        text = _figure_text(fig)
        assert "Elevation: test grid. Cells about 110 by 111 m. " + BASEMAP_CREDIT in text
        key = [entry.get_text() for entry in ax.get_legend().get_texts()]
        assert key[0].startswith("Contour, every ") and "River" in key and "District border" not in key
    finally:
        plt.close(fig)

    # the share beyond the edge, counted in the grid's own cells
    count, cells = uncovered_cells(grid, site, 5.0)
    assert 100.0 * count / cells == pytest.approx(100.0 * beyond / (2 * dlon), abs=2.0)
    assert uncovered_cells(grid, None, 5.0)[0] == 0, "the middle of the grid is covered"


@pytest.mark.parametrize("count, cells, said", [
    (0, 400, None),
    (2, 401, "Less than 1% of the window read (2 cells)"),
    (1, 200, "1% of the window read"),
    (5, 200, "3% of the window read"),
    (199, 200, "99% of the window read"),
    (200, 200, "100% of the window read"),
])
def test_the_gap_in_a_grid_map_is_said_in_whole_per_cents_worked_out_in_integers(count, cells, said):
    """The share of a grid map's square the grid did not reach was a float
    formatted with no decimals: a real gap of a few cells read "0% of the
    window read lies outside the files supplied", and half a per cent
    rounded to even, not up as the read report of tiles rounds it. The
    share is now worked out in integers, half up; a gap under half a per
    cent is counted in cells, and a share short of the whole is not called
    100%."""
    from groundwater.mapping.terrain import uncovered_note

    note = uncovered_note(count, cells)
    if said is None:
        assert note is None
    else:
        assert note is not None and note.startswith(said), note


def test_a_sliver_of_gap_or_a_corner_of_cover_in_a_grid_map_is_not_rounded_away():
    """The two ends a float share got wrong, on real grids: a 3-arc-second
    grid read 27.6 km around its middle misses about a third of a per cent
    of the square, which was reported as 0%, and a square that reaches two
    rows and two columns into a grid's corner was reported as 100% outside
    it beside a map drawn from those cells."""
    from groundwater.mapping import area_window
    from groundwater.mapping.terrain import uncovered_cells, uncovered_note

    step = 3 / 3600
    lons, lats = -12.0 + step * np.arange(601), 8.5 + step * np.arange(601)
    grid = ElevationGrid(lons, lats, np.full((601, 601), 50.0), source="test grid")
    count, cells = uncovered_cells(grid, None, 27.6)
    assert (count, cells) == (1190, 358785)
    assert uncovered_note(count, cells) == (
        "Less than 1% of the window read (1,190 cells) lies outside the files "
        "supplied and is treated as a gap.")

    # a one-arc-second grid whose south-west corner lies a cell and a half
    # inside the north-east corner of Kuntolo's 10 km square
    site = _site()
    centre = area_window(site, 10.0)
    assert centre is not None
    step = 1 / 3600
    west = centre.lon + 10.0 / (111.32 * math.cos(math.radians(centre.lat))) - 1.5 * step
    south = centre.lat + 10.0 / 111.32 - 1.5 * step
    grid = ElevationGrid(west + step * np.arange(400), south + step * np.arange(400),
                         np.full((400, 400), 50.0), source="test grid")
    assert grid.window(centre.lon, centre.lat, 10.0).z.shape == (3, 3), "a map can be drawn"
    count, cells = uncovered_cells(grid, site, 10.0)
    assert cells - count == 4
    assert uncovered_note(count, cells) == (
        "99% of the window read lies outside the files supplied and is treated as a gap.")


def test_a_topographic_map_of_tiles_is_drawn_from_the_window_read_and_framed_on_it():
    """The map of GeoTIFF tiles is drawn from the window read for it, framed
    on the whole of that window even where the tiles stop short of it, and
    credited with the read's own credit line, Copernicus notice included."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import read_elevation
    from groundwater.mapping.basemap import BASEMAP_CREDIT

    read = read_elevation([(n, DEM / n) for n in COPERNICUS_PAIR], None, 1.0, margin_km=0.0)
    assert read.uncovered > 0, "the 1 km window runs off the 40-row tiles"
    fig = plot_topographic_map(read)
    try:
        ax = fig.axes[0]
        assert ax.get_xlim() == (read.grid.lons[0], read.grid.lons[-1])
        assert ax.get_ylim() == (read.grid.lats[0], read.grid.lats[-1])
        text = _figure_text(fig)
        assert " ".join(f"{read.figure_credit} {BASEMAP_CREDIT}".split()) in text
        assert "Copernicus WorldDEM-30" in read.figure_credit
        assert "One cell in" not in text, "read at the files' own spacing"
    finally:
        plt.close(fig)


def test_a_topographic_map_wider_than_the_cap_says_it_draws_one_cell_in_several():
    """A wide map reads every few cells rather than refusing, and the figure
    says it is not an average of them."""
    import matplotlib.pyplot as plt

    from groundwater.config import TerrainConfig
    from groundwater.mapping import read_elevation

    read = read_elevation([(n, DEM / n) for n in COPERNICUS_PAIR], None, 1.0, TerrainConfig(max_cells=1000),
                          stride=0, margin_km=0.0)
    assert read.plan is not None and read.plan.stride > 1
    fig = plot_topographic_map(read)
    try:
        assert f"One cell in {read.plan.stride} each way is drawn, without averaging." in _figure_text(fig)
    finally:
        plt.close(fig)


def test_a_topographic_map_of_nothing_but_voids_is_refused(tmp_path):
    grid = _grid()
    grid.z[:] = np.nan
    with pytest.raises(ValueError, match="every sample is a void"):
        plot_topographic_map(grid, _site(), path=tmp_path / "topo.png")


def _svg_text(path: Path) -> str:
    """The text drawn in a matplotlib SVG, which writes each line of text as
    glyph outlines after a comment holding the line, with its wrapping
    undone."""
    import re

    lines = re.findall(r"<!-- (.*?) -->", path.read_text(encoding="utf-8"), re.S)
    return " ".join(" ".join(lines).split())


def test_the_four_terrain_figures_are_drawn_as_png_and_svg(tmp_path):
    """The terrain figures were the browser's alone to draw, and a figure
    saved as a PNG only cannot be scaled or edited for a report. Each of
    the four is saved as a PNG and, beside it, an SVG, and each carries
    its title, the model's credit line and the analysis's caveat inside
    the figure, where both files keep them: the captions are printed under
    the figure by the page, and a download leaves them behind."""
    from groundwater.config import TerrainConfig
    from groundwater.mapping import (
        analyse_terrain,
        plot_curvature,
        plot_hillshade_directions,
        plot_terrain_relief,
        plot_wetness_index,
        read_elevation,
        terrain_captions,
    )

    read = read_elevation([(n, DEM / n) for n in COPERNICUS_PAIR], None, 0.4, margin_km=0.2)
    a = analyse_terrain(read.grid, TerrainConfig(drainage_area_km2=0.01), assumed_sea=read.assumed_sea,
                        shown=read.shown)
    assert a.parts, "lines to draw"
    caps = terrain_captions(a, read, "Kakua")
    figures = {"relief": plot_terrain_relief, "wetness": plot_wetness_index, "curvature": plot_curvature,
               "directions": plot_hillshade_directions}
    for key, draw in figures.items():
        path = tmp_path / f"terrain_{key}.png"
        assert draw(a, caps, path=path, svg=True, credit=read.figure_credit) == path
        svg = path.with_suffix(".svg")
        assert path.stat().st_size > 20_000, key
        assert svg.stat().st_size > 20_000, key
        assert path.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n" and svg.read_text(encoding="utf-8").startswith("<?xml")
        text = _svg_text(svg)
        for line in (caps[f"title_{key}"], read.figure_credit, caps["figure_caveat"]):
            assert " ".join(line.split()) in text, (key, line)
        # matplotlib writes the date as <dc:date> and names itself with its
        # version in the SVG's metadata unless save_figure says otherwise
        head = svg.read_text(encoding="utf-8").split("</metadata>")[0]
        assert "<dc:date>" not in head and "Matplotlib v" not in head, "no date or version in the SVG"
    # each panel of the directions is titled with its light
    assert all(caps[f"panel_{n}"] in _svg_text(tmp_path / "terrain_directions.svg") for n in range(4))
    # without a path the figure itself comes back, and nothing is written
    import matplotlib.pyplot as plt

    fig = plot_terrain_relief(a, caps)
    try:
        assert _figure_text(fig).count("Worked out from the elevation model alone") == 1
    finally:
        plt.close(fig)


def _coast_analysis():
    """A coast to draw the terrain figures over, 48 cells of about 110 m
    square: sea along the west edge, deepening seawards; a missing tile
    taken as open sea in the north-west corner; a gap on the north slope;
    and between two ridges a valley running west to the sea, which a line
    down each slope joins. The lines below the gap, and the valley below
    them, drain the gap's edge."""
    from groundwater.config import TerrainConfig
    from groundwater.mapping import analyse_terrain

    n = 48
    r, c = np.arange(n)[:, None], np.arange(n)[None, :]
    across = np.where(abs(r - 24) <= 18, abs(r - 24), 36 - abs(r - 24))   # ridges on rows 6 and 42
    along = np.where(c <= 40, c - 7, 73 - c)                              # and on column 40
    z = np.where(c <= 7, 6.0 * (c - 7) + 0.0 * r, 2.0 * along + 6.0 * across + 1.0)
    z[36:39, 30:34] = np.nan
    assumed = np.zeros((n, n), dtype=bool)
    assumed[42:, :12] = True
    z[assumed] = np.nan
    grid = ElevationGrid(-12.2 + 0.001 * np.arange(n), 8.9 + 0.001 * np.arange(n), z, source="test grid",
                         resolution_note="110 m cell", sea_clean=True)
    return analyse_terrain(grid, TerrainConfig(drainage_area_km2=0.15), assumed_sea=assumed)


def test_a_long_site_name_makes_a_terrain_title_taller_not_the_map_smaller():
    """The page grew as wide as a title on one line, so the full name of a
    school left its map under half as large."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import plot_curvature, plot_terrain_relief, terrain_captions

    a = _coast_analysis()
    name = ("Saint Augustine Agricultural Secondary School and Community Health Post, "
            "Upper Makonkonde Section")
    for draw, key in ((plot_terrain_relief, "title_relief"), (plot_curvature, "title_curvature")):
        shares = []
        for place in ("Kakua", name):
            caps = terrain_captions(a, None, place)
            fig = draw(a, caps)
            try:
                fig.draw_without_rendering()
                title = next(text for text in fig.findobj(plt.Text)
                             if " ".join(text.get_text().split()) == caps[key])
                ink, page = title.get_window_extent(), fig.get_tightbbox()
                assert ink.x0 >= 0 and ink.x1 <= fig.bbox.x1 and title.get_fontsize() >= 9.0
                shares.append(fig.axes[0].get_window_extent().width / fig.dpi / page.width)
            finally:
                plt.close(fig)
        assert shares[1] > 0.9 * shares[0], key


def _commonest(png: np.ndarray, at: tuple[int, int], half: int = 2) -> tuple[int, ...]:
    """The colour most of the pixels round ``at`` have: the cell's own where
    a graticule line crosses a few of them."""
    row, col = at
    patch = png[row - half:row + half + 1, col - half:col + half + 1].reshape(-1, 3)
    colours, counts = np.unique(patch, axis=0, return_counts=True)
    return tuple(int(v) for v in colours[counts.argmax()])


def _drainage_runs(ax, parts, lons, lats, dpi):
    """Check a relief's drainage lines, drawn at ``dpi``, run by run as
    gwt-charts.js draws them, and return the runs that end square, as
    (width, points along the part before the run, or None for a solid run),
    and the widths of those that end round.

    Each run of stretches routed alike is a line in the browser's blue. A
    dashed run, or one routed by slope, ends square, and a dashed run takes
    up its pattern where the run before it on its part left off; a solid
    run routed across a flat ends round, at the opacity of a flat."""
    from matplotlib.collections import LineCollection
    from matplotlib.colors import to_rgb

    square, rounded = [], []
    for part in parts:
        xy = ax.transData.transform([(lons[c], lats[r]) for r, c in part.vertices])
        along = np.concatenate(([0.0], np.cumsum(np.hypot(*np.diff(xy, axis=0).T)))) * 72 / dpi
        width, start, last = 0.6 + 0.5 * (part.strahler - 1), 0, len(part.vertices) - 1
        for s in range(1, last + 1):
            if s < last and part.stretch_flat[s] == part.stretch_flat[start]:
                continue
            if part.edge_contaminated or not part.stretch_flat[start]:
                square.append((width, along[start] if part.edge_contaminated else None))
            else:
                rounded.append(width)
            start = s
    lines = {line.get_capstyle(): line for line in ax.collections if isinstance(line, LineCollection)}
    assert sorted(lines) == [kind for kind, runs in (("butt", square), ("round", rounded)) if runs]
    assert all(np.allclose(line.get_colors()[:, :3], to_rgb("#1F5C99")) for line in lines.values())
    if square:
        assert list(lines["butt"].get_linewidths()) == pytest.approx([width for width, _ in square])
        for (width, before), (offset, dashes) in zip(square, lines["butt"].get_linestyles(), strict=True):
            if before is None:
                assert dashes is None
            else:
                assert dashes == pytest.approx([2.6 * width + 1.4, 1.6 * width + 0.9])
                assert offset == pytest.approx(before % sum(dashes), abs=1e-6)
    if rounded:
        assert list(lines["round"].get_linewidths()) == pytest.approx(rounded)
        assert all(dashes is None for _, dashes in lines["round"].get_linestyles())
        assert np.allclose(lines["round"].get_colors()[:, 3], 0.45)
    return square, rounded


def test_the_terrain_figures_paint_their_layers_as_the_browser_does(tmp_path):
    """A blank terrain figure passed every test, which read only its text
    and its size. Each figure's PNG is read here at cells of a coast whose
    analysis says what they are: in every map the sea, the assumed sea
    hatched in its darker blue and the gap take the browser's colours
    (gwt-charts.js, as smoke.mjs reads them off its figures); on the
    wetness map a cell receiving water from beyond the square is lightened
    35% towards white, stream or not, and no other cell is; the contours
    stop at the coast; and the relief's drainage lines are the browser's
    blue, dashed as the browser dashes them where their area is uncertain.
    Each map holds its picture in bytes, not in floats eight times the
    size."""
    import matplotlib.pyplot as plt
    from matplotlib.colors import Normalize
    from matplotlib.contour import ContourSet

    from groundwater.config import HouseStyle
    from groundwater.mapping import (
        plot_curvature,
        plot_hillshade_directions,
        plot_terrain_relief,
        plot_wetness_index,
        terrain_captions,
    )
    from groundwater.mapping.terrain_analysis import LAND, SEA, VOID

    a = _coast_analysis()
    caps = terrain_captions(a, None, "the coast")
    cls, flag, z = a.core.cls, a.core.flag.astype(bool), a.grid.z
    # cells clear of the graticule, which crosses the centres of every tenth
    # row and column, and of the scale bar and the north arrow
    sea, hatched, assumed, gap = (23, 3), (44, 3), (44, 6), (37, 31)
    assert cls[sea] == cls[hatched] == cls[assumed] == SEA and cls[gap] == VOID
    assert np.isfinite(z[sea]) and np.isnan(z[hatched]) and np.isnan(z[assumed])
    # hatched where the column plus the row from the top leaves 0 or 1 in 6
    assert (3 + 47 - 44) % 6 < 2 <= (6 + 47 - 44) % 6
    painted = {sea: (207, 227, 242), hatched: (157, 189, 216), assumed: (207, 227, 242), gap: (230, 230, 230)}
    beyond, within = (33, 31), (33, 21)
    assert cls[beyond] == cls[within] == LAND and flag[beyond] and not flag[within]
    assert not (a.stream[beyond] or a.stream[within])
    valley = next(p for p in a.parts if p.vertices == ((24, 37), (24, 36)))
    assert valley.strahler == 2 and not valley.edge_contaminated and not any(valley.stretch_flat)
    lons, lats = a.core.lons, a.core.lats
    style = HouseStyle()
    labels = {"relief": ["Ground elevation (m)"], "wetness": ["Wetness index"],
              "curvature": ["Curvature (per km)"] * 2, "directions": []}
    figures = {"relief": (plot_terrain_relief, 1), "wetness": (plot_wetness_index, 1),
               "curvature": (plot_curvature, 2), "directions": (plot_hillshade_directions, 4)}
    for key, (draw, count) in figures.items():
        fig = draw(a, caps, style=style)
        try:
            maps = [ax for ax in fig.axes if ax.images]
            assert len(maps) == count, key
            assert all(ax.images[0].get_array().dtype == np.uint8 for ax in maps), key
            bars = [ax for ax in fig.axes if ax.get_label() == "<colorbar>"]
            assert [bar.get_ylabel() or bar.get_xlabel() for bar in bars] == labels[key]
            # where each cell's centre falls in the PNG save_figure writes at
            # the figure's dpi, cropped to the drawing (bbox_inches="tight")
            dpi = style.figure_dpi
            fig.set_dpi(dpi)
            fig.canvas.draw()
            box = fig.get_tightbbox(fig.canvas.get_renderer()).padded(plt.rcParams["savefig.pad_inches"])

            def pixel(ax, row: float, col: float) -> tuple[int, int]:
                x, y = ax.transData.transform((np.interp(col, np.arange(lons.size), lons),
                                               np.interp(row, np.arange(lats.size), lats)))
                return int(box.y1 * dpi - y), int(x - box.x0 * dpi)

            spots = [{cell: pixel(ax, *cell) for cell in (*painted, beyond, within, (24, 36.5), (38, 1), (10, 5))}
                     for ax in maps]
            if key == "relief":
                ax = maps[0]
                # the coast's lines are each one run, routed by slope
                square, rounded = _drainage_runs(ax, a.parts, lons, lats, dpi)
                assert square and not rounded
                contours = [c for c in ax.collections if isinstance(c, ContourSet)]
                assert len(contours) == 1 and contours[0].get_alpha() == 0.7
        finally:
            plt.close(fig)

        png = np.round(plt.imread(draw(a, caps, path=tmp_path / f"{key}.png", style=style))[..., :3] * 255)
        png = png.astype(int)
        for spot in spots:
            for cell, colour in painted.items():
                assert _commonest(png, spot[cell]) == colour, (key, cell)
        if key == "wetness":
            lo, hi = a.summary["twi_range"]
            for cell, lighten in ((beyond, 0.35), (within, 0.0)):
                ramp = np.asarray(plt.get_cmap("GnBu")(Normalize(lo, hi, clip=True)(float(a.twi[cell])))[:3])
                want = 255 * ((1.0 - lighten) * ramp + lighten)
                assert np.abs(np.asarray(_commonest(png, spots[0][cell])) - want).max() <= 1, (cell, want)
        if key == "relief":
            # the sea three cells and more from the coast has no contour
            # on it, whose brown is redder than it is blue
            (top, left), (bottom, right) = spots[0][(38, 1)], spots[0][(10, 5)]
            sea_area = png[top:bottom, left:right]
            assert not (sea_area[..., 0] > sea_area[..., 2]).any(), "a contour over the sea"
            # half way along a stretch of the valley, three pixels wide,
            # some pixel takes the line's colour whole
            row, col = spots[0][(24, 36.5)]
            near = png[row - 3:row + 4, col - 3:col + 4].reshape(-1, 3)
            assert (np.abs(near - (31, 92, 153)).max(axis=1) <= 1).any(), "the valley's line"


def _lineament_analysis():
    """A window of gentle relief, 160 cells of 1 arc-second square, with a
    valley 8 m deep cut due north along column 60 and a ridge 8 m high
    raised north-west of it, along a line at 45 degrees: the analysis and
    the lineament candidates it holds, one of each."""
    from groundwater.config import TerrainConfig
    from groundwater.mapping import analyse_terrain, lineament_candidates

    n = 160
    r, c = np.mgrid[0:n, 0:n].astype(float)
    z = 100.0 + 0.02 * c + 1.5 * np.sin(r / 9.0) * np.cos(c / 11.0)
    z -= 8.0 * np.exp(-((c - 60.0) / 3.0) ** 2) * ((r > 20) & (r < 140))
    along, across = (r + c) / np.sqrt(2.0), (r - c) / np.sqrt(2.0)
    z += 8.0 * np.exp(-((across - 20.0) / 3.0) ** 2) * ((along > 60) & (along < 170))
    grid = ElevationGrid(-12.0 + np.arange(n) / 3600, 8.5 + np.arange(n) / 3600, z, source="test grid",
                         source_id="copernicus_glo30", sea_clean=True)
    a = analyse_terrain(grid, TerrainConfig(), shown=(10, 150, 10, 150), precision="float64")
    lin = lineament_candidates(a)
    assert [(item.kind, round(item.strike_deg)) for item in lin.lineaments] == [("valley", 0), ("ridge", 45)]
    return a, lin


def test_the_terrain_figures_key_every_tint_and_every_look_of_their_lines():
    """The purple over a filled hollow, the paler drainage lines, the
    lightened cells, the sea and the gaps were explained in the captions
    under the figures alone, which a saved figure leaves behind. Each has its
    entry in the key now, on a figure that has it and on no other."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import (
        lineament_captions,
        plot_lineaments,
        plot_terrain_relief,
        plot_wetness_index,
        terrain_captions,
    )

    def keyed(fig) -> dict[str, tuple]:
        try:
            legend = fig.axes[0].get_legend()
            return {text.get_text(): handle.get_facecolor() if hasattr(handle, "get_facecolor") else handle.get_color()
                    for text, handle in zip(legend.get_texts(), legend.legend_handles, strict=True)}
        finally:
            plt.close(fig)

    ground = {"Taken as sea (hatched: no height)", "No height in the model"}
    pale, hollow, lighter = ("Drainage line on flat or filled ground", "Hollow filled to route the water",
                             "Lightened: value uncertain")
    # a coast with a missing tile and a gap, whose lines all follow a slope
    a = _coast_analysis()
    caps = terrain_captions(a, None, "the coast")
    relief = keyed(plot_terrain_relief(a, caps))
    assert {*ground, "Drainage line", "Drainage line of uncertain area"} <= set(relief)
    assert not {pale, hollow, lighter} & set(relief)
    wetness = keyed(plot_wetness_index(a, caps))
    assert {*ground, lighter} <= set(wetness) and not {"Drainage line", hollow} & set(wetness)

    # inland, with hollows the routing filled and lines across them
    a, lin = _lineament_analysis()
    caps = {**terrain_captions(a, None, "inland"), **lineament_captions(lin, "inland")}
    fig = plot_terrain_relief(a, caps)
    # the hollows' box has the colour they come to on this ground on average
    r0, r1, c0, c1 = a.core.shown
    tinted = np.asarray(fig.axes[0].images[0].get_array())[a.core.raised[r0:r1, c0:c1].astype(bool)]
    relief = keyed(fig)
    assert {"Drainage line", pale, hollow} <= set(relief)
    assert not {*ground, "Taken as sea", lighter} & set(relief)
    assert len(tinted) and np.abs(255 * np.asarray(relief[hollow]) - tinted.mean(axis=0)).max() <= 1
    assert not {*ground, "Taken as sea"} & set(keyed(plot_lineaments(a, caps, lineaments=lin)))


def test_the_lineament_candidates_and_their_rose_are_drawn_with_the_note_inside(tmp_path):
    """PLAN.md step 4.2 draws the lineament candidates and a rose of their
    strikes, captioned as inferred from terrain, not confirmed by
    geophysics. Both figures are saved as PNG and SVG, with the title, the
    credit line, that note and the analysis's caveat inside them, where a
    download keeps them. The map draws each candidate from its start to its
    end, valleys blue and ridges orange, keyed; the rose draws each band
    with a candidate twice, opposite itself, the longest band of either
    rose reaching the outer ring and the other petals reaching the square
    root of their share of it, so that a petal's area goes with its length;
    and a rose with no candidate to draw is refused rather than drawn
    empty."""
    import dataclasses

    import matplotlib.pyplot as plt
    from matplotlib.collections import LineCollection
    from matplotlib.colors import to_hex

    from groundwater.mapping import lineament_captions, plot_lineament_rose, plot_lineaments, terrain_captions
    from groundwater.mapping.lineaments import lineament_lonlat

    a, lin = _lineament_analysis()
    caps = {**terrain_captions(a, None, "Testville"), **lineament_captions(lin, "Testville")}
    credit = "Elevation: a test grid. Cells about 31 by 31 m."
    for key, draw in (("lineaments", plot_lineaments), ("rose", plot_lineament_rose)):
        path = tmp_path / f"terrain_{key}.png"
        assert draw(a, caps, path=path, svg=True, credit=credit, lineaments=lin) == path
        assert path.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n" and path.stat().st_size > 20_000, key
        text = _svg_text(path.with_suffix(".svg"))
        for line in (caps[f"title_{key}"], credit, caps["figure_note"], caps["figure_caveat"]):
            assert " ".join(line.split()) in text, (key, line)
    assert "Straight valley" in _svg_text(tmp_path / "terrain_lineaments.svg")
    assert all(caps[k] in _svg_text(tmp_path / "terrain_rose.svg") for k in ("rose_valleys", "rose_ridges"))
    assert caps["rose_valleys"] == "1 valley, 3.6 km" and caps["rose_ridges"] == "1 ridge, 3.4 km"

    fig = plot_lineaments(a, caps, lineaments=lin)
    try:
        lines = [c for c in fig.axes[0].collections if isinstance(c, LineCollection)]
        drawn = {to_hex(c.get_colors()[0]): [s.tolist() for s in c.get_segments()] for c in lines}
        lons, lats = a.grid.lons, a.grid.lats
        for item, colour in zip(lin.lineaments, ("#1d4e89", "#c15a2a"), strict=True):
            ends = [list(lineament_lonlat(lin, lons, lats, p)) for p in (item.start, item.end)]
            assert drawn[colour] == [ends], item.kind
    finally:
        plt.close(fig)

    fig = plot_lineament_rose(a, caps, lineaments=lin)
    try:
        roses = [ax for ax in fig.axes if ax.name == "polar"]
        assert len(roses) == 2
        valley_m, ridge_m = sum(lin.rose_valley_m), sum(lin.rose_ridge_m)
        longest = max(valley_m, ridge_m)
        for ax, length, band in zip(roses, (valley_m, ridge_m), (0, 4), strict=True):
            petals = ax.patches
            assert len(petals) == 2, "each band drawn twice, opposite itself"
            assert sorted(round(math.degrees(p.get_x() + p.get_width() / 2)) for p in petals) == [
                10 * band + 5, 10 * band + 185]
            assert all(p.get_height() == pytest.approx(math.sqrt(length / longest)) for p in petals)
        assert _figure_text(fig).count(" km") >= 8, "the rings name their lengths"
    finally:
        plt.close(fig)

    none = dataclasses.replace(lin, lineaments=(), rose_valley_m=(0.0,) * 18, rose_ridge_m=(0.0,) * 18,
                               rose_valleys=(0,) * 18, rose_ridges=(0,) * 18)
    with pytest.raises(ValueError, match="needs a candidate"):
        plot_lineament_rose(a, caps, lineaments=none)
    plt.close("all")


def test_a_drainage_line_is_drawn_run_by_run_as_the_browser_draws_it(tmp_path):
    """Each run of stretches routed alike is a line of its own. A dashed
    run started its pattern again, so a dashed part of runs each shorter
    than a dash was drawn solid; and a run routed by slope ended round, its
    ends covering a flat-routed stretch beside it shorter than the line is
    wide, which was then drawn in the line's full colour. As gwt-charts.js
    now draws them, a dashed run takes up the pattern where the run before
    it left off, and a run routed by slope ends square, so that stretch is
    drawn paler: 45% of the line over the ground."""
    import dataclasses

    import matplotlib.pyplot as plt
    from matplotlib.colors import to_rgb

    from groundwater.config import HouseStyle
    from groundwater.mapping import plot_terrain_relief, terrain_captions

    a = _coast_analysis()
    caps = terrain_captions(a, None, "the coast")
    lons, lats = a.core.lons, a.core.lats
    # on the land, clear of the graticule on every tenth row and column: a
    # line wider than a cell, routed by slope but for one stretch, and a
    # dashed one turning from slope to flat at every stretch
    wide = dataclasses.replace(a.parts[2], id=900, vertices=tuple((15, c) for c in range(30, 36)),
                               stretch_flat=(False, False, True, False, False), strahler=16,
                               edge_contaminated=False)
    dashed = dataclasses.replace(a.parts[2], id=901, vertices=tuple((33, c) for c in range(12, 19)),
                                 stretch_flat=(False, True, False, True, False, True), strahler=3,
                                 edge_contaminated=True)
    drawn = dataclasses.replace(a, parts=(wide, dashed))
    style = HouseStyle()
    dpi = style.figure_dpi
    fig = plot_terrain_relief(drawn, caps, style=style)
    try:
        ax = fig.axes[0]
        fig.set_dpi(dpi)
        fig.canvas.draw()
        square, rounded = _drainage_runs(ax, drawn.parts, lons, lats, dpi)
        assert rounded == [8.1] and sum(before is not None and before > 0 for _, before in square) == 5
        box = fig.get_tightbbox(fig.canvas.get_renderer()).padded(plt.rcParams["savefig.pad_inches"])
        x0, y0 = ax.transData.transform((lons[30], lats[15]))
        x1, _ = ax.transData.transform((lons[31], lats[15]))
        assert (x1 - x0) * 72 / dpi < wide.strahler * 0.5 + 0.1, "the flat stretch is shorter than the line is wide"

        def pixel(col: float) -> tuple[int, int]:
            x = x0 + (x1 - x0) * (col - 30)
            return int(box.y1 * dpi - y0), int(x - box.x0 * dpi)
    finally:
        plt.close(fig)

    def png(analysis, name: str) -> np.ndarray:
        path = plot_terrain_relief(analysis, caps, path=tmp_path / name, style=style)
        return np.round(plt.imread(path)[..., :3] * 255).astype(int)

    lines, ground = png(drawn, "lines.png"), png(dataclasses.replace(a, parts=()), "ground.png")
    line = 255 * np.asarray(to_rgb("#1F5C99"))
    flat, slopes = pixel(32.5), (pixel(31.0), pixel(34.0))
    assert np.abs(lines[flat] - (0.45 * line + 0.55 * ground[flat])).max() <= 2, (lines[flat], ground[flat])
    assert all(np.abs(lines[at] - line).max() <= 1 for at in slopes), [lines[at] for at in slopes]


def test_a_terrain_press_hands_the_memory_it_freed_back_where_glibc_can(monkeypatch):
    """The Streamlit app's terrain press ends with glibc's malloc_trim(0),
    which hands the system back the pages the analysis and the figures
    held (app/views/site_maps.py). Where the C library cannot be loaded as
    glibc, or has no malloc_trim, as on macOS, Windows and musl, the press
    still ends quietly."""
    import ctypes
    import sys

    app_dir = str(Path(__file__).resolve().parents[1] / "app")
    if app_dir not in sys.path:
        sys.path.insert(0, app_dir)
    from views import site_maps

    trimmed = []

    class Glibc:
        def malloc_trim(self, pad: int) -> int:
            trimmed.append(pad)
            return 1

    class Other:
        """A C library with no malloc_trim."""

    def missing(name):
        raise OSError(f"{name}: cannot open shared object file")

    for library in (lambda name: Glibc(), lambda name: Other(), missing):
        monkeypatch.setattr(ctypes, "CDLL", library)
        site_maps._give_back_memory()
    assert trimmed == [0]


def test_a_grid_read_whole_is_analysed_in_a_window_held_to_the_same_cap():
    """An ESRI ASCII or XYZ grid is held whole, so it is not planned and
    read as tiles are, and its analysis had no cap: a grid of a whole
    district went to the analysis as it was. Its window is cut around the
    site with the margin, refused over the cap with the largest radius
    that fits (which does fit), or with no radius when the margin alone is
    over it, and the square shown sits inside it; the captions and the
    drainage lines' GeoJSON measure the margin from the window, and the
    figures carry the grid's own credit line."""
    import json
    import re

    import matplotlib.pyplot as plt

    from groundwater.config import TerrainConfig
    from groundwater.mapping import analyse_terrain, drainage_geojson, plot_terrain_relief, terrain_captions
    from groundwater.mapping.terrain import geojson_meta, grid_analysis_window
    from groundwater.text import phrase

    grid = _grid(n=300)                     # about 111 m cells over 12.2-11.9 W, 8.9-9.2 N
    tight = TerrainConfig(max_cells=2500, analysis_buffer_km=1.0)
    with pytest.raises(ValueError) as refused:
        grid_analysis_window(grid, None, 5.0, tight)
    said = re.fullmatch(r"A 5 km radius, with the 1 km margin analysed around it, needs more cells than the "
                        r"2,500 the analysis takes; a radius of ([0-9.]+) km fits\.", str(refused.value))
    assert said, str(refused.value)
    fit = float(said.group(1))
    window, _, _ = grid_analysis_window(grid, None, fit, tight)
    assert window.z.size <= 2500
    with pytest.raises(ValueError, match="needs more cells than"):
        grid_analysis_window(grid, None, round(fit + 0.1, 1), tight)
    with pytest.raises(ValueError) as margin:
        grid_analysis_window(grid, None, 1.0, TerrainConfig(max_cells=100, analysis_buffer_km=2.0))
    assert str(margin.value) == phrase("terrain.margin_too_many_cells", margin=2.0, cap=100)

    cfg = TerrainConfig(analysis_buffer_km=1.0, drainage_area_km2=0.2)
    window, shown, centre = grid_analysis_window(grid, None, 2.0, cfg)
    assert centre.note == phrase("terrain.centre_no_site")
    assert (centre.lon, centre.lat) == (float(np.mean(grid.lons)), float(np.mean(grid.lats)))
    r0, r1, c0, c1 = shown
    dlon = 2.0 / (111.32 * math.cos(math.radians(centre.lat)))
    assert window.lons[c0] >= centre.lon - dlon > window.lons[c0 - 1]
    assert window.lons[c1 - 1] <= centre.lon + dlon < window.lons[c1]
    assert min(r0, c0, window.z.shape[0] - r1, window.z.shape[1] - c1) >= 9, "a margin of about 1 km"

    a = analyse_terrain(window, cfg, shown=shown)
    caps = terrain_captions(a, None, centre.label)
    meta = geojson_meta(a, None, centre)
    assert meta["notice"] is None and meta["label"] == "test grid"
    assert meta["figure_credit"].startswith("Elevation: test grid. Cells about 110 by 111 m.")
    lines = json.loads(drainage_geojson(a.core, a.parts, meta))
    assert lines["description"] == caps["geojson_description"]
    # the margin asked for, and the cell beyond it that the window keeps
    assert 0.9 <= meta["margin"] <= 1.2 and phrase("terrain.caption_edge", margin=meta["margin"]) in caps["relief"]
    fig = plot_terrain_relief(a, caps)
    try:
        assert meta["figure_credit"] in _figure_text(fig)
    finally:
        plt.close(fig)


def test_ground_profile_needs_two_levelled_stations(tmp_path):
    with pytest.raises(ValueError, match="at least two levelled"):
        plot_ground_profile([0, 100, 200], [70.0, float("nan"), float("nan")],
                            path=tmp_path / "profile.png")


def test_ground_profile_draws_the_stations_it_has(tmp_path):
    path = plot_ground_profile(
        [0, 120, 260, 400], [70.0, 73.5, float("nan"), 81.0],
        labels=["VES 1", "VES 2", "VES 3", "VES 4"],
        path=tmp_path / "profile.png",
    )
    assert path.stat().st_size > 10_000


def test_a_ground_profile_needs_one_elevation_per_station(tmp_path):
    with pytest.raises(ValueError, match="one elevation per station"):
        plot_ground_profile([0, 100], [70.0, 71.0, 72.0],
                            path=tmp_path / "profile.png")


# ---------------------------------------------------------------------------
# Subsurface maps
# ---------------------------------------------------------------------------

def test_subsurface_points_drop_what_cannot_be_mapped():
    _soundings, interps = _traverse()
    assert len(subsurface_map_points(interps, "aquifer_thickness_m")) == 5

    interps[0].site_easting = None          # no position
    interps[1].depth_to_basement_m = None   # never reached basement
    placed = subsurface_map_points(interps, "depth_to_basement_m")
    assert [p.label for p in placed] == ["VES 3", "VES 4", "VES 5"]


def test_bedrock_elevation_needs_both_the_ground_and_the_depth():
    _soundings, interps = _traverse()
    assert len(bedrock_elevation_points(interps)) == 5
    # ground level less depth to basement, at the sounding
    first = bedrock_elevation_points(interps)[0]
    assert first.value == pytest.approx(
        interps[0].site_elevation_m - interps[0].depth_to_basement_m
    )

    for interp in interps:
        interp.site_elevation_m = None
    assert bedrock_elevation_points(interps) == [], \
        "no elevations means no bedrock surface, not a surface at sea level"


def test_subsurface_maps_render(tmp_path):
    _soundings, interps = _traverse()
    for name, fn in (
        ("depth", depth_to_bedrock_map),
        ("aquifer", aquifer_thickness_map),
        ("bedrock", bedrock_elevation_map),
        ("transverse", transverse_resistance_map),
        ("protective", protective_capacity_map),
    ):
        path = fn(interps, zone=29, path=tmp_path / f"{name}.png")
        assert path.stat().st_size > 20_000, name
    # the continuous surfaces are kept as rasters; the protective capacity
    # is drawn in classes, and a raster of it would hand back the precision
    # the classes withhold - the apps and the README say which is which
    assert sorted(p.stem for p in tmp_path.glob("*.tif")) == [
        "aquifer", "bedrock", "depth", "transverse"]


def test_a_surface_from_two_soundings_is_refused(tmp_path):
    _soundings, interps = _traverse(n=2)
    with pytest.raises(ValueError, match="at least 3 soundings"):
        aquifer_thickness_map(interps, zone=29, path=tmp_path / "aq.png")


def test_protective_classes_cover_the_range_without_a_gap():
    """The map's colours and the report's words read one table."""
    from groundwater.ves.interpret import _protective_capacity

    assert PROTECTIVE_CLASSES[0][0] == 0.0
    assert PROTECTIVE_CLASSES[-1][1] == math.inf
    for (_lo, hi, _name, _colour), (next_lo, *_rest) in zip(
        PROTECTIVE_CLASSES, PROTECTIVE_CLASSES[1:], strict=False
    ):
        assert hi == next_lo, "the classes must not leave a conductance unrated"
    # and the words match the ones the interpretation writes into the report
    for lo, hi, name, _colour in PROTECTIVE_CLASSES:
        probe = lo + (0.05 if math.isinf(hi) else (hi - lo) / 2)
        assert _protective_capacity(probe) == name


# ---------------------------------------------------------------------------
# The traverse and the pseudo-section
# ---------------------------------------------------------------------------

def test_the_traverse_orders_soundings_along_its_own_line():
    _soundings, interps = _traverse()
    profile = traverse_profile(interps)
    assert list(profile.labels) == [f"VES {k}" for k in range(1, 6)]
    assert profile.chainage_m[0] == pytest.approx(0.0)
    assert np.all(np.diff(profile.chainage_m) > 0)
    # 120 m east and 55 m north per station, five stations
    assert profile.length_m == pytest.approx(528.0, rel=0.1)
    assert profile.is_collinear


def test_a_traverse_is_the_same_section_whichever_order_it_arrives_in():
    """Field order is not always along the line; the section draws the line.

    The principal axis comes back from an SVD, whose singular vectors have
    an arbitrary sign, so the same five soundings handed over reversed used
    to produce the same ground mirrored - the section drawn the other way
    round, with the chainages running backwards.
    """
    _soundings, interps = _traverse()
    forwards = traverse_profile(interps)
    backwards = traverse_profile(list(reversed(interps)))
    assert list(backwards.labels) == list(forwards.labels)
    assert backwards.chainage_m == pytest.approx(forwards.chainage_m)
    assert backwards.bearing_deg == pytest.approx(forwards.bearing_deg)


def test_a_north_south_traverse_runs_northwards_through_gps_scatter():
    """Within a degree of north-south a line runs northwards, as the code said.

    Only an exactly north-south line did: the same three pegs read 0.3 m
    east and 0.1 m west, as a handheld GPS reads them, ran from the south
    end, every station reversed and the title at bearing 180, while the
    exact survey ran from VES 1 at bearing 0.
    """
    from groundwater.mapping.subsurface import bearing_text

    _soundings, interps = _traverse(n=3)
    for offsets in ((0.0, 0.0, 0.0), (0.0, 0.3, -0.1), (0.2, 0.0, 0.1)):
        for k, (interp, east) in enumerate(zip(interps, offsets, strict=True)):
            interp.site_easting = KUNTOLO["easting"] + east
            interp.site_northing = KUNTOLO["northing"] + 100.0 * k
        for listed in (interps, list(reversed(interps))):
            profile = traverse_profile(listed)
            assert list(profile.labels) == ["VES 1", "VES 2", "VES 3"], offsets
            assert profile.chainage_m == pytest.approx([0.0, 100.0, 200.0], abs=0.01)
            assert bearing_text(profile.bearing_deg) == "0", profile.bearing_deg
    # a line more than a degree off north-south still runs eastwards
    for k, interp in enumerate(interps):
        interp.site_easting = KUNTOLO["easting"] - 2.0 * k
        interp.site_northing = KUNTOLO["northing"] + 100.0 * k
    profile = traverse_profile(interps)
    assert list(profile.labels) == ["VES 3", "VES 2", "VES 1"]
    assert bearing_text(profile.bearing_deg) == "179"
    assert [bearing_text(b) for b in (359.6, 359.4, 90.0, 0.4)] == ["0", "359", "90", "0"]


def test_scattered_soundings_are_reported_as_not_a_section():
    _soundings, interps = _traverse(scatter_m=250.0, seed=11)
    profile = traverse_profile(interps)
    assert profile.max_offset_m > 100
    assert not profile.is_collinear, \
        "soundings this scattered do not make a cross-section"


def test_a_traverse_needs_two_positioned_soundings():
    _soundings, interps = _traverse(n=3)
    for interp in interps[1:]:
        interp.site_easting = None
    with pytest.raises(ValueError, match="1 of 3 soundings carry a position"):
        traverse_profile(interps)


def test_pseudosection_renders_from_the_readings(tmp_path):
    soundings, interps = _traverse()
    profile = traverse_profile(interps)
    path = apparent_resistivity_pseudosection(
        soundings, profile, path=tmp_path / "pseudo.png")
    assert path.stat().st_size > 20_000


def test_pseudosection_without_positions_says_the_axis_is_not_ground_distance(
    tmp_path,
):
    soundings, _interps = _traverse()
    path = apparent_resistivity_pseudosection(
        soundings, None, path=tmp_path / "pseudo.png")
    assert path.exists()


def test_a_pseudosection_of_one_sounding_is_refused(tmp_path):
    soundings, _interps = _traverse(n=1)
    with pytest.raises(ValueError, match="at least two soundings"):
        apparent_resistivity_pseudosection(soundings, None,
                                           path=tmp_path / "pseudo.png")


# ---------------------------------------------------------------------------
# Iso-resistivity, from the measured curves
# ---------------------------------------------------------------------------

def test_only_spacings_every_sounding_measured_are_offered():
    soundings, _interps = _traverse()
    shared = common_ab2_spacings(soundings)
    assert shared[0] == 1.0 and shared[-1] == 100.0

    # one sounding stops short: the spacings past it are no longer shared
    soundings[2].ab2 = soundings[2].ab2[:10]
    soundings[2].rho_app = soundings[2].rho_app[:10]
    assert max(common_ab2_spacings(soundings)) == 20.0
    assert common_ab2_spacings([]) == []


def test_iso_resistivity_takes_the_reading_rather_than_interpolating_one():
    soundings, _interps = _traverse()
    points = iso_resistivity_points(soundings, 20.0)
    assert len(points) == 5
    measured = float(
        soundings[0].rho_app[list(soundings[0].ab2).index(20.0)]
    )
    assert points[0].value == pytest.approx(measured)

    # a spacing nobody measured contributes nothing at all
    assert iso_resistivity_points(soundings, 17.3) == []


def test_a_repeated_spacing_across_a_segment_change_is_averaged_once():
    """A Schlumberger segment change records one AB/2 twice, not two points."""
    site = _site()
    sounding = VESSounding(
        site=site, sounding_id="VES 1",
        ab2=np.array([10.0, 20.0, 20.0, 40.0]),
        mn=np.array([0.5, 0.5, 5.0, 5.0]),
        rho_app=np.array([100.0, 200.0, 800.0, 300.0]),
    )
    points = iso_resistivity_points([sounding], 20.0)
    assert len(points) == 1
    assert points[0].value == pytest.approx(math.sqrt(200.0 * 800.0))


def test_the_section_is_drawn_at_the_soundings_real_spacing(tmp_path):
    """Evenly spaced columns read as a uniformly thickening weathered zone."""
    _soundings, interps = _traverse()
    from groundwater.mapping import geoelectric_section_along_traverse

    path = geoelectric_section_along_traverse(
        interps, path=tmp_path / "section.png")
    assert path.stat().st_size > 20_000

    # the chainages it draws at are the surveyed ones, not 0/100/200/300
    profile = traverse_profile(interps)
    assert profile.chainage_m[1] != pytest.approx(100.0, abs=1.0)


def test_a_section_through_one_sounding_is_refused(tmp_path):
    _soundings, interps = _traverse(n=1)
    from groundwater.mapping import geoelectric_section_along_traverse

    with pytest.raises(ValueError, match="at least two"):
        geoelectric_section_along_traverse(interps,
                                           path=tmp_path / "section.png")


def _said(fig) -> str:
    """Everything written on a figure, on one line."""
    from matplotlib.text import Text

    return " ".join(" ".join(t.get_text().split()) for t in fig.findobj(Text))


def test_a_column_stands_for_the_ground_the_sounding_reached(tmp_path):
    """Two soundings 20 km apart are not two columns 8 km wide."""
    from groundwater.ves.plots import plot_geoelectric_section

    models = [
        LayeredModel(resistivities=np.array([300.0, 60.0, 4000.0]),
                     thicknesses=np.array([2.0, 18.0]), sounding_id="A"),
        LayeredModel(resistivities=np.array([280.0, 55.0, 3800.0]),
                     thicknesses=np.array([2.5, 20.0]), sounding_id="B"),
    ]
    wide = plot_geoelectric_section(models, positions=[0.0, 20000.0],
                                    labels=["A", "B"])
    narrow = plot_geoelectric_section(models, positions=[0.0, 20000.0],
                                      labels=["A", "B"], half_width_m=80.0)
    # the drawn column is a filled polygon; its width is what changed
    def widest(fig):
        ground = fig.axes[0].transData.inverted()
        return max(
            float(np.ptp(ground.transform(p.get_transform().transform(p.get_xy()))[:, 0]))
            for p in fig.axes[0].patches if hasattr(p, "get_xy"))

    assert widest(wide) > 3000, "the old default really is kilometres wide"
    assert widest(narrow) < 500, "the reach-limited column is metres wide"
    plot_geoelectric_section(models, positions=[0.0, 20000.0],
                             labels=["A", "B"], half_width_m=80.0,
                             path=tmp_path / "section.png")


def test_a_correlation_across_ground_nobody_surveyed_says_so():
    """The dashed lines are a proposal when the gap dwarfs the reach."""
    from groundwater.mapping.subsurface import _correlation_note

    _soundings, close = _traverse()
    profile = traverse_profile(close)
    reaches = [close[k].investigation_depth_m for k in profile.indices]
    # stations ~130 m apart, soundings reaching 100 m: correlation is fine
    assert _correlation_note(profile, reaches) == ""

    # push the last sounding 20 km away and it is not fine
    far = close[:]
    far[-1].site_easting = float(far[-1].site_easting) + 20_000.0
    note = _correlation_note(traverse_profile(far), reaches)
    assert "no measurement between those stations" in note
    assert "times the" in note


def test_the_note_is_silent_when_there_is_nothing_to_measure_it_against():
    from groundwater.mapping.subsurface import _correlation_note

    _soundings, interps = _traverse()
    assert _correlation_note(traverse_profile(interps), [0.0] * len(interps)) == ""


# ---------------------------------------------------------------------------
# Lithology: what the geology polygons are made of
# ---------------------------------------------------------------------------

def test_the_freetown_peninsula_is_named_for_its_rock_not_its_age():
    """The user's complaint, as a test.

    The bundled USGS layer calls the one polygon over the Western Area
    "Paleozoic Igneous". It is the Freetown Layered Complex - Jurassic
    layered gabbro - and a driller told "Paleozoic Igneous" has been
    given a wrong age and no rock at all.
    """
    from groundwater.mapping.lithology import lithology_for

    rock = lithology_for("Pi", "Western Area")
    assert rock is not None
    assert rock.formation_name == "Freetown Layered Complex"
    assert rock.formation_code == "Jf"
    assert "gabbro" in rock.lithology
    assert "Jurassic" in rock.era_actual
    assert rock.usgs_era_wrong, "the source's age for this polygon is wrong"
    note = rock.provenance_note("Paleozoic Igneous")
    # both ages are stated: the source is not silently corrected
    assert "Paleozoic Igneous" in note and "Jurassic" in note
    assert "1:5,000,000 one either way" in note


def test_the_coastal_plain_is_the_bullom_group():
    from groundwater.mapping.lithology import lithology_for

    rock = lithology_for("Qe", "Western Area")
    assert rock.formation_name == "Bullom Group"
    assert "sand" in rock.lithology and "clay" in rock.lithology
    assert "saline" in rock.aquifer_character, "the coastal risk has to be said"


def test_a_class_annotated_for_one_region_is_not_applied_to_another():
    """The Freetown gabbro is not under Kono, and must not be claimed to be.

    A named district is a claim about where the reader is, so a row scoped
    to somewhere else cannot answer it. That is different from having no
    district at all, which is a national map with no region to choose by;
    test_a_national_map_still_names_the_freetown_gabbro covers that case.
    """
    from groundwater.mapping.lithology import lithology_for

    assert lithology_for("Pi", "Kono") is None
    assert lithology_for("Pi", "Bombali") is None
    assert lithology_for("Qe", "Koinadugu") is None


def test_the_units_that_are_not_in_sierra_leone_are_left_unnamed():
    """'Ordovician' and 'Silurian' are in Guinea, not Sierra Leone.

    Every one of their vertices is in the Bove Basin, inside the bundled
    window only because the clip box reaches 10.15 N. Naming them for a
    Sierra Leonean formation would put a name on another country's ground.
    """
    from groundwater._geometry import point_in_ring
    from groundwater.mapping.lithology import lithology_for
    from groundwater.mapping.regional import load_admin, load_geology

    outline, _ = load_admin()
    units = load_geology()
    for code in ("O", "S"):
        rings = [u.ring for u in units if u.glg == code]
        assert rings, code
        inside = sum(
            1 for ring in rings for v in ring
            if any(point_in_ring(v[0], v[1], r) for r in outline.rings)
        )
        assert inside == 0, f"{code} now reaches Sierra Leone; revisit the crosswalk"
        assert lithology_for(code, "Bombali") is None


def test_the_basement_class_admits_it_is_not_one_rock():
    """'Precambrian' covers most of the country and at least ten formations."""
    from groundwater.mapping.lithology import lithology_for

    rock = lithology_for("pCm", "Kono")
    assert "Leonean granite" in rock.formation_name
    assert "Rokel River" in rock.lithology, "the metasediments inside it are named"
    assert "not one rock" in rock.aquifer_character


def test_every_crosswalk_row_says_where_it_came_from():
    from groundwater.mapping.lithology import load_crosswalk

    rows = load_crosswalk()
    assert rows
    for row in rows:
        assert row.basis in {"legend", "published"}, row.usgs_code
        assert row.usgs_code and row.region


def _national_grid(step=0.0125):
    """Land points inside Sierra Leone, and the two bundled layers on them.

    One cross-tabulation, shared by the tests below, because it takes a few
    seconds and they all want the same table.
    """
    import numpy as np
    from matplotlib.path import Path as MplPath

    from groundwater.mapping.regional import (
        load_admin, load_geology, load_hydrogeology,
    )

    country, _ = load_admin()
    lons = np.concatenate([r[:, 0] for r in country.rings])
    lats = np.concatenate([r[:, 1] for r in country.rings])
    xx, yy = np.meshgrid(
        np.arange(lons.min(), lons.max() + step, step),
        np.arange(lats.min(), lats.max() + step, step),
    )
    pts = np.column_stack([xx.ravel(), yy.ravel()])
    land = np.zeros(len(pts), dtype=bool)
    for ring in country.rings:
        land |= MplPath(ring).contains_points(pts)
    for parts in country.holes:
        for hole in parts:
            land &= ~MplPath(hole).contains_points(pts)
    pts = pts[land]

    geo = np.full(len(pts), "", dtype=object)
    for unit in load_geology():
        geo[MplPath(unit.ring).contains_points(pts)] = unit.glg
    hyd = np.full(len(pts), "", dtype=object)
    for unit in load_hydrogeology():
        hyd[MplPath(unit.ring).contains_points(pts)] = unit.glg
    return pts, geo, hyd


def test_the_holocene_class_really_is_the_bullom_group():
    """The crosswalk calls USGS 'Qe' the Bullom Group. Check it against a
    source that was not consulted when the row was written.

    This one earns its runtime. An earlier pass proposed rewriting these
    rows as "85% Bullom, 15% metasediment" on the strength of a nearest
    label sample of the 2017 map's PDF text layer - a Voronoi over label
    positions, not an overlay of mapped contacts. The BGS hydrogeology
    layer is independent of the USGS one, at a different scale, from a
    different publisher, and it puts the whole class on unconsolidated
    ground. The qualification was wrong and the test is here so nobody
    reintroduces it from the same artefact.
    """
    _, geo, hyd = _national_grid()
    qe = hyd[geo == "Qe"]
    assert len(qe) > 3000, "the grid got coarser; the fractions below move"
    unconsolidated = (qe == "U-M/H").sum() / len(qe)
    assert unconsolidated > 0.98, (
        f"only {unconsolidated:.1%} of USGS Qe is BGS unconsolidated; the "
        "Bullom Group attribution in the crosswalk needs revisiting"
    )


def test_the_precambrian_class_hides_the_rokel_river_metasediments():
    """A ninth of 'Precambrian' is a different aquifer, and the row says so.

    The BGS layer separates consolidated sedimentary fracture-flow ground
    from basement; the USGS layer at 1:5,000,000 does not. The belt that
    falls out is the Rokel River Group, and a driller who reads one colour
    as one aquifer targets the wrong thing there.
    """
    from groundwater.mapping.lithology import lithology_for

    pts, geo, hyd = _national_grid()
    mask = geo == "pCm"
    belt = hyd[mask] == "CSF-L/M"
    share = belt.sum() / mask.sum()
    assert 0.10 < share < 0.14, f"{share:.1%} of pCm is consolidated sedimentary"
    # and it is a belt, not scattered noise: north-south across the middle
    ground = pts[mask][belt]
    assert ground[:, 1].max() - ground[:, 1].min() > 1.5
    assert ground[:, 0].max() - ground[:, 0].min() < 1.2
    assert "12%" in lithology_for("pCm", "Kono").lithology


def test_the_geology_layer_leaves_the_coast_unmapped_and_the_key_says_so():
    """2.5% of the country is in no USGS polygon, all of it coastal, and
    another 0.5% in one of water: the shares docs/user_guide.md gives.

    At 1:5,000,000 the coastal units stop short of the shore. That ground
    used to be painted the same white as the ocean, so the Bullom shore and
    the Sherbro estuaries read as sea on a map of a country whose coastal
    aquifer is its most productive ground.
    """
    from groundwater.mapping.regional import district_of

    pts, geo, _ = _national_grid()
    gaps = pts[geo == ""]
    share = len(gaps) / len(pts)
    assert 0.02 < share < 0.035, f"{share:.2%} of the land is in no polygon"
    water = float((geo == "H2O").mean())
    assert 0.004 < water < 0.006, f"{water:.2%} of the land is in a polygon of water"

    coastal = {
        "Bonthe", "Port Loko", "Moyamba", "Kambia", "Pujehun",
        "Western Area Rural", "Western Area Urban",
    }
    # sample rather than test all of them; district_of is the slow part
    for lon, lat in gaps[:: max(1, len(gaps) // 40)]:
        assert district_of(float(lat), float(lon)) in coastal


def test_the_key_names_the_unmapped_ground_only_where_it_shows():
    """A legend entry for something not on the map is its own small lie."""
    import numpy as np

    from groundwater.mapping.regional import (
        _unmapped_land_in_view, load_admin, load_geology,
    )

    outline, _ = load_admin()
    units = load_geology()
    whole = np.concatenate(outline.rings)
    national = (whole[:, 0].min(), whole[:, 1].min(),
                whole[:, 0].max(), whole[:, 1].max())
    assert _unmapped_land_in_view(outline, units, national)
    # Kono, deep in the basement interior, has no gaps in it
    assert not _unmapped_land_in_view(outline, units, (-11.1, 8.5, -10.7, 8.9))


def test_the_key_leaves_out_units_that_are_in_another_country():
    """Ordovician and Silurian are masked away when the map is drawn.

    They are inside the clip window but wholly across the Guinea border, so
    the map shows nothing for them. A key entry for a colour that is not on
    the map sends a reader hunting for it.
    """
    from groundwater.mapping.regional import (
        _ring_meets_country, load_admin, load_geology,
    )

    outline, _ = load_admin()
    units = load_geology()
    kept = {u.glg for u in units if _ring_meets_country(u.ring, outline.rings)}
    assert "O" not in kept and "S" not in kept
    # and the test is not passing by rejecting everything
    assert {"Qe", "pCm", "Pi", "Mi", "H2O"} <= kept


def test_a_national_map_still_names_the_freetown_gabbro():
    """With no district there is no region to choose by - but only one
    answer exists, so refusing to give it just reprints the wrong age.

    The national geological map passes no district. It used to key the
    Freetown peninsula as "Paleozoic Igneous (Pi)": the one polygon in the
    layer whose age is demonstrably wrong, shown with its wrong age, on the
    map most likely to be read by somebody who does not know better.
    """
    from groundwater.mapping.lithology import lithology_for

    rock = lithology_for("Pi")
    assert rock is not None and rock.formation_name == "Freetown Layered Complex"
    assert lithology_for("Qe").formation_name == "Bullom Group"
    # but a named district that has neither still gets no answer
    assert lithology_for("Pi", "Kono") is None
    assert lithology_for("Qe", "Kono") is None
    # and a class nobody has annotated stays unnamed either way
    assert lithology_for("O") is None and lithology_for("S") is None


def test_a_window_that_could_not_be_placed_does_not_claim_one():
    """A radius the site cannot be placed in falls back to the national map.

    The scale caveat was written from the radius that was asked for rather
    than the window that was drawn, so a map of the whole country carried
    "a boundary on this map is placed to roughly 2.5 km, which is 4% of
    this 60 km window" - a measurement of a window that is not on the
    figure, on the one figure where the data is at its published scale and
    needs no apology at all.
    """
    from groundwater.mapping.regional import _scale_caveat, area_window
    from groundwater.models import SiteMetadata

    # "Freetown" is a city, not a district, so no window resolves. This used
    # "Western Area", which is the region's two districts and now frames
    # them as the consistency check reads it.
    site = SiteMetadata(community="Rokel", district="Freetown")
    assert area_window(site, 30.0) is None
    assert _scale_caveat(None, 5_000_000) == ""
    assert "60 km window" in _scale_caveat(30.0, 5_000_000)


def test_the_national_map_carries_no_window_caveat():
    import matplotlib

    matplotlib.use("Agg")
    from groundwater.mapping.regional import plot_geological_map
    from groundwater.models import SiteMetadata

    # a district no window can be placed in, so the map is the national one
    fig = plot_geological_map(
        site=SiteMetadata(community="Rokel", district="Freetown"),
        radius_km=30.0,
    )
    text = " ".join(t.get_text() for t in fig.findobj(match=matplotlib.text.Text))
    assert "km window" not in text, "the national map claims a window"
    assert "Freetown Layered Complex" in text
    assert "Not mapped at this scale" in text


# ---------------------------------------------------------------------------
# A straight traverse is the ordinary field layout, not a crash
# ---------------------------------------------------------------------------

def _collinear_interps(n: int = 3, spacing_m: float = 50.0):
    """n copies of a sounding pegged exactly along one easting line."""
    soundings, interps = _traverse(n=n)
    for k, (s, i) in enumerate(zip(soundings, interps, strict=True)):
        s.site.easting = 708958.0 + spacing_m * k
        s.site.northing = 926355.0
        i.site_easting = s.site.easting
        i.site_northing = s.site.northing
    return soundings, interps


def test_points_on_one_line_enclose_no_area():
    from groundwater.mapping import points_enclose_an_area

    assert not points_enclose_an_area([0.0, 50.0, 100.0], [0.0, 0.0, 0.0])
    assert not points_enclose_an_area([0.0, 50.0], [0.0, 10.0])
    assert points_enclose_an_area([0.0, 50.0, 100.0], [0.0, 30.0, 0.0])


def test_a_straight_traverse_draws_its_points_rather_than_crashing(tmp_path):
    """Three pegs on one line used to raise a Qhull 'initial simplex is
    flat' error, a RuntimeError that walked past every except ValueError
    between the map and the report and took the whole document down."""
    from groundwater.mapping import MapPoint, suitability_map

    _soundings, interps = _collinear_interps()
    for name, fn in (
        ("aquifer", aquifer_thickness_map),
        ("protective", protective_capacity_map),
    ):
        path = fn(interps, zone=28, path=tmp_path / f"{name}.png")
        assert path.stat().st_size > 10_000, name
    points = [
        MapPoint(label=f"P{k}", easting=708958.0 + 50.0 * k, northing=926355.0,
                 value=60.0 + k, kind="Good", rank=3 - k)
        for k in range(3)
    ]
    fig = suitability_map(points, zone=28)
    try:
        said = " ".join(t.get_text() for t in fig.axes[0].texts)
    finally:
        import matplotlib.pyplot as plt
        plt.close(fig)
    assert "enclose no area" in said


@pytest.mark.slow
def test_a_straight_traverse_still_gets_its_report(tmp_path):
    from groundwater.reporting.geophysical import (
        GeophysicalReportInputs,
        build_geophysical_report,
    )
    from groundwater.ves import invert_sounding

    soundings, interps = _collinear_interps()
    inversions = [invert_sounding(s) for s in soundings]
    path = build_geophysical_report(
        GeophysicalReportInputs(soundings=soundings, inversions=inversions,
                                interpretations=interps, figures_dir=tmp_path),
        tmp_path / "collinear.docx",
    )
    assert path.exists() and path.stat().st_size > 100_000


# ---------------------------------------------------------------------------
# A section joins stations that can be correlated, and no others
# ---------------------------------------------------------------------------

def test_a_section_across_an_uncorrelatable_gap_is_refused(tmp_path):
    """Two Rokel soundings 20.7 km apart are not a 60 m section."""
    from groundwater.mapping import geoelectric_section_along_traverse

    _soundings, interps = _traverse(n=2)
    interps[1].site_easting = interps[0].site_easting + 20_750.0
    interps[1].site_northing = interps[0].site_northing
    with pytest.raises(ValueError, match="no measurement between"):
        geoelectric_section_along_traverse(interps, path=tmp_path / "section.png")


def test_a_wide_gap_on_a_section_is_left_uncorrelated():
    from groundwater.mapping import geoelectric_section_along_traverse
    from groundwater.mapping.subsurface import _correlation_note, traverse_profile

    _soundings, interps = _traverse(n=3)
    base_e, base_n = interps[0].site_easting, interps[0].site_northing
    for k, gap in enumerate((0.0, 60.0, 5_000.0)):
        interps[k].site_easting = base_e + gap
        interps[k].site_northing = base_n
    profile = traverse_profile(interps)
    note = _correlation_note(profile, [interps[k].investigation_depth_m for k in profile.indices], [False, True])
    assert "No boundary is correlated across the gap" in note
    assert "4,940 m" in note
    fig = geoelectric_section_along_traverse(interps)
    try:
        said = _said(fig)
    finally:
        import matplotlib.pyplot as plt
        plt.close(fig)
    assert note in said


def test_the_section_state_is_what_the_section_draws():
    """The parity check compares the state with the browser's, so the figure
    has to be drawn from it: the ground of each sounding at its chainage, the
    gaps that may be correlated and the words of the key."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import geoelectric_section_along_traverse
    from groundwater.mapping.subsurface import geoelectric_section_state
    from groundwater.ves.plots import layer_symbols

    _soundings, interps = _traverse(n=4)
    interps[3].site_easting = float(interps[3].site_easting) + 5_000.0
    state = geoelectric_section_state(interps)
    assert state["positions_m"] == list(traverse_profile(interps).chainage_m)
    assert state["correlate"] == [True, True, False]
    ground = state["ground"]
    assert [[layer["symbol"] for layer in layers] for layers in ground["columns"]] == [
        layer_symbols(i.model, i) for i in state["interpretations"]]
    assert {c["gap"] for c in ground["contacts"]} == {0, 1} >= {f["gap"] for f in ground["fills"]}
    # a column never covers more than half the ground to the nearest peg
    assert state["half_width_m"] == pytest.approx(min(np.diff(state["positions_m"])) / 4)
    fig = geoelectric_section_along_traverse(interps)
    said = _said(fig)
    assert [t.get_text() for t in fig.legends[0].get_texts()] == ground["key"]
    assert state["note"] in said and state["title"] in said
    assert all(name in said for name in state["labels"])
    plt.close(fig)


def test_the_pseudosection_does_not_paint_across_a_wide_gap():
    soundings, interps = _traverse(n=2)
    interps[1].site_easting = interps[0].site_easting + 20_750.0
    interps[1].site_northing = interps[0].site_northing
    soundings[1].site.easting = interps[1].site_easting
    soundings[1].site.northing = interps[1].site_northing
    profile = traverse_profile(interps)
    fig = apparent_resistivity_pseudosection(soundings, profile)
    try:
        said = _said(fig)
        filled = [c for c in fig.axes[0].collections if type(c).__name__ != "PathCollection"]
    finally:
        import matplotlib.pyplot as plt
        plt.close(fig)
    assert "No colour is interpolated across" in said
    assert not filled, "nothing should be contoured between two stations 20 km apart"


# ---------------------------------------------------------------------------
# Survey-scale figures: one zone, distinct stations, the section's rules
# ---------------------------------------------------------------------------

def _stations(stations, array_type="schlumberger"):
    """Soundings and interpretations for (id, easting, northing, elevation,
    resistivities, thicknesses) stations; a None easting is no position."""
    ab2 = np.array([1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 25, 32, 40, 50, 65, 80, 100.0])
    soundings, interps = [], []
    for sid, e, n, z, rho, h in stations:
        site = SiteMetadata(community="Kuntolo", district="Bombali",
                            easting=e, northing=n, elevation_m=z)
        sounding = VESSounding(site=site, sounding_id=sid, ab2=ab2,
                               mn=np.full(ab2.size, 0.5),
                               rho_app=100.0 + 10.0 * np.arange(ab2.size),
                               array_type=array_type)
        model = LayeredModel(resistivities=np.array(rho, float),
                             thicknesses=np.array(h, float), sounding_id=sid,
                             fit_error_percent=0.5)
        soundings.append(sounding)
        interps.append(interpret_model(sounding, model))
    return soundings, interps


_E, _N = KUNTOLO["easting"], KUNTOLO["northing"]
_H = ([320, 60, 4200], [2.5, 16])


def test_a_survey_across_the_zone_boundary_is_drawn_in_one_zone(tmp_path):
    """Three soundings either side of 12 W, each recorded in its own zone:
    400 m of ground, not a 660 km map and a "659732 m along" section."""
    from groundwater.geo import geographic_to_utm
    from groundwater.mapping import survey_zone

    stations = []
    for k, lon in enumerate((-12.0036, -11.9964, -11.995)):
        utm = geographic_to_utm(8.9, lon)
        stations.append((f"VES {k + 1}", utm.easting, utm.northing, 30.0 + k, *_H))
    _soundings, interps = _stations(stations)
    assert survey_zone(interps) == 28
    points = subsurface_map_points(interps, "aquifer_thickness_m", 28)
    eastings = [p.easting for p in points]
    assert max(eastings) - min(eastings) < 1_000.0
    profile = traverse_profile(interps)
    assert profile.length_m < 1_000.0
    # the recorded position is kept: only the figure's copy is moved
    assert interps[1].site_easting < 550_000
    path = aquifer_thickness_map(interps, zone=28, path=tmp_path / "aq.png")
    assert path.exists()


def test_a_traverse_needs_its_stations_at_distinct_places():
    _s, one_point = _stations([(f"VES {k}", _E, _N, 70.0, *_H) for k in (1, 2, 3)])
    with pytest.raises(ValueError, match="all 3 positioned soundings are recorded at one"):
        traverse_profile(one_point)
    _s, shared = _stations([("VES 1", _E, _N, 70.0, *_H), ("VES 2", _E, _N, 71.0, *_H),
                            ("VES 3", _E + 100, _N + 30, 72.0, *_H)])
    with pytest.raises(ValueError, match="two soundings share one position.*VES 1 and VES 2"):
        traverse_profile(shared)


def test_a_section_takes_each_station_by_position_not_by_name(tmp_path):
    """Two soundings both called VES 1 drew the second one's model at both."""
    from groundwater.mapping import geoelectric_section_along_traverse

    soundings, interps = _stations([
        ("VES 1", _E, _N, 70.0, [320, 150, 4200], [2.5, 5]),
        ("VES 1", _E + 100, _N, 71.0, [320, 60, 4200], [2.5, 15]),
        ("VES 2", _E + 200, _N, 72.0, [320, 160, 4200], [2.5, 5]),
    ])
    profile = traverse_profile(interps)
    assert profile.indices == [0, 1, 2]
    fig = geoelectric_section_along_traverse(interps)
    import matplotlib.pyplot as plt
    plt.close(fig)
    fig = apparent_resistivity_pseudosection(soundings, profile)
    plt.close(fig)
    # the models drawn, in station order
    assert [interps[k].model.resistivities[1] for k in profile.indices] == [150, 60, 160]


def test_the_ground_profile_follows_the_section_rules(tmp_path):
    from groundwater.mapping import ground_profile_along_traverse, ground_profile_state

    # every positioned station is profiled, levelled or not
    _s, levels = _stations([("VES 1", _E, _N, 70.0, *_H), ("VES 2", _E + 100, _N, None, *_H),
                            ("VES 3", _E + 200, _N, None, *_H), ("VES 4", _E + 300, _N, 64.0, *_H)])
    state = ground_profile_state(levels)
    assert state["labels"] == ["VES 1", "VES 2", "VES 3", "VES 4"]
    assert state["missing"] == 2 and not state["reason"]
    assert state["runs"] == [[0, 3]]
    fig = ground_profile_along_traverse(levels)
    said = _said(fig)
    import matplotlib.pyplot as plt
    # the pegs are the stations that were levelled, at the elevations recorded
    assert [t.get_text() for t in fig.axes[0].texts] == ["VES 1", "VES 4"]
    (line,) = fig.axes[0].get_lines()
    assert list(line.get_ydata()) == [70.0, 64.0]
    plt.close(fig)
    assert "2 of 4 stations recorded no elevation and are not drawn." in said
    assert "Levelled at the station" in said

    # a gap wider than ten depths of investigation is left open
    _s, gap = _stations([("VES 1", _E, _N, 70.0, *_H), ("VES 2", _E + 100, _N, 71.0, *_H),
                         ("VES 3", _E + 5000, _N, 64.0, *_H)])
    state = ground_profile_state(gap)
    assert state["open_gaps"] == [("VES 2", "VES 3", 4900.0)]
    assert state["runs"] == [[0, 1], [2]]
    fig = ground_profile_along_traverse(gap)
    said = _said(fig)
    spans = [max(ln.get_xdata()) - min(ln.get_xdata()) for ln in fig.axes[0].get_lines()]
    plt.close(fig)
    assert "not drawn across VES 2 to VES 3 (4,900 m)" in said
    assert len(spans) == 2 and max(spans) < 4000, "no line crosses the open gap"

    # and where every gap is that wide there is no profile at all: Rokel
    _s, far = _stations([("A (1)", 708958.0, 926355.0, 71.0, [320, 60], [2.5]),
                         ("B (2)", 727012.0, 916125.0, 68.0, [320, 70], [3.0])])
    with pytest.raises(ValueError, match="20,751 m apart.*nobody levelled"):
        ground_profile_along_traverse(far)


def test_the_names_on_a_ground_profile_stand_clear_of_the_ground():
    """A name wider than a steep stretch of ground was written across it."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import ground_profile_along_traverse

    _s, steep = _stations([
        ("Rokel school A", _E, _N, 80.0, *_H), ("Rokel school B", _E + 14, _N + 2, 88.0, *_H),
        ("Health post", _E + 90, _N, 93.0, *_H), ("Market", _E + 110, _N, 76.0, *_H)])
    fig = ground_profile_along_traverse(steep)
    ax = fig.axes[0]
    renderer = fig.canvas.get_renderer()
    boxes = [t.get_window_extent(renderer) for t in ax.texts]
    assert len(boxes) == 4
    ground = [ax.transData.transform(np.column_stack(line.get_data())) for line in ax.get_lines()]
    for box in boxes:
        for points in ground:
            across = np.linspace(max(box.x0, points[0, 0]), min(box.x1, points[-1, 0]), 50)
            assert (np.interp(across, points[:, 0], points[:, 1]) < box.y0).all()
    for k, a in enumerate(boxes):
        for b in boxes[k + 1:]:
            assert min(a.x1, b.x1) <= max(a.x0, b.x0) or min(a.y1, b.y1) <= max(a.y0, b.y0)
    plt.close(fig)


@pytest.mark.parametrize("levels", [
    (72.5, 75.0, 75.3, 73.5, 70.6, 68.3, 64.5),
    # a hill, whose foot is under the names at the ends of the line
    (64.0, 65.0, 80.0, 79.0, 78.0, 66.0, 64.0),
])
@pytest.mark.parametrize("name", ["VES {}", "Rokel VES {}", "Rokel primary school VES {}"])
def test_names_over_a_ground_profile_stand_clear_of_the_title_the_pegs_and_each_other(name, levels):
    """Seven soundings on 295 m of ground. Their names are lifted over each
    other, and the title was given its place before the last of them had
    theirs: it was printed over one. Those at the ends of the line are kept on
    the figure, over ground that is not that of their pegs."""
    import matplotlib.pyplot as plt

    from groundwater.mapping import ground_profile_along_traverse

    walk = zip((0, 57.2, 105.2, 142.3, 197.1, 249.3, 295.3), levels, strict=True)
    _s, interps = _stations([(name.format(k + 1), _E + x, _N, level, *_H) for k, (x, level) in enumerate(walk)])
    fig = ground_profile_along_traverse(interps)
    fig.draw_without_rendering()
    ax, renderer = fig.axes[0], fig.canvas.get_renderer()
    names = [t.get_window_extent(renderer) for t in ax.texts]
    assert [t.get_text() for t in ax.texts] == [name.format(k + 1) for k in range(7)]
    for k, a in enumerate(names):
        for b in names[k + 1:]:
            assert min(a.x1, b.x1) <= max(a.x0, b.x0) or min(a.y1, b.y1) <= max(a.y0, b.y0)
    title = ax.title.get_window_extent(renderer)
    assert max(box.y1 for box in names) < title.y0 and title.y1 <= fig.bbox.y1
    points = np.vstack([ax.transData.transform(np.column_stack(line.get_data())) for line in ax.get_lines()])
    pegs = [ax.transData.transform((x, z)) for x, z in zip(*ax.get_lines()[0].get_data(), strict=True)]
    for box in names:
        across = np.linspace(max(box.x0, points[0, 0]), min(box.x1, points[-1, 0]), 50)
        assert (np.interp(across, points[:, 0], points[:, 1]) < box.y0).all()
        # the peg stands 10.5 points out of the ground
        assert not [x for x, y in pegs if box.x0 < x < box.x1 and y + 10.5 * fig.dpi / 72 > box.y0]
    # however far the names are lifted, the ground under them keeps its size
    assert ax.get_position().height * fig.get_figheight() > 1.9
    plt.close(fig)


def test_the_pseudosection_cuts_no_reading_in_half():
    """The frame ran through the end stations and the widest spacing, and the
    colour bar was numbered 2 x 10^2."""
    import matplotlib.pyplot as plt

    soundings, interps = _traverse(n=3)
    fig = apparent_resistivity_pseudosection(soundings, traverse_profile(interps))
    fig.draw_without_rendering()
    ax, bar = fig.axes
    dots = ax.collections[-1]
    places = ax.transAxes.inverted().transform(ax.transData.transform(dots.get_offsets()))
    assert places.min() > 0.015 and places.max() < 0.985
    numbers = [t.get_text() for t in bar.get_yticklabels()]
    assert len(numbers) >= 3 and all(n.replace(",", "").isdigit() for n in numbers)
    assert [t.get_text() for t in ax.get_yticklabels()] == ["1", "2", "5", "10", "20", "50", "100"]
    plt.close(fig)


def test_an_aquifer_thickness_that_is_only_a_minimum_says_so(tmp_path):
    _s, some = _stations([("VES 1", _E, _N, 70.0, [320, 60], [2.5]),
                          ("VES 2", _E + 100, _N + 30, 71.0, [320, 70, 4200], [3.0, 14]),
                          ("VES 3", _E + 40, _N + 120, 72.0, [320, 65, 4200], [2.0, 18])])
    points = subsurface_map_points(some, "aquifer_thickness_m")
    assert [p.minimum for p in points] == [True, False, False]
    fig = aquifer_thickness_map(some, zone=29)
    said = " ".join(t.get_text() for t in fig.axes[0].texts)
    import matplotlib.pyplot as plt
    plt.close(fig)
    assert "at least" in said
    # every thickness a minimum: no surface is contoured through them
    _s, open_ = _stations([("VES 1", _E, _N, 70.0, [320, 60], [2.5]),
                           ("VES 2", _E + 100, _N + 30, 71.0, [320, 70], [3.0]),
                           ("VES 3", _E + 40, _N + 120, 72.0, [320, 65], [2.0])])
    with pytest.raises(ValueError, match="each thickness is only a minimum"):
        aquifer_thickness_map(open_, zone=29, path=tmp_path / "aq.png")


def test_a_refused_map_names_what_is_actually_missing(tmp_path):
    """Rokel: both soundings positioned, neither reached basement. The reason
    used to ask for GPS positions both soundings carried."""
    _s, far = _stations([("A (1)", 708958.0, 926355.0, 71.0, [320, 60], [2.5]),
                         ("B (2)", 727012.0, 916125.0, 68.0, [320, 70], [3.0])])
    with pytest.raises(ValueError) as refused:
        depth_to_bedrock_map(far, zone=28, path=tmp_path / "d.png")
    assert "2 of 2 positioned soundings did not reach basement" in str(refused.value)
    assert "Record the GPS position" not in str(refused.value)
    _s, placed = _stations([("VES 1", _E, _N, 70.0, *_H), ("VES 2", _E + 80, _N + 40, 72.0, *_H),
                            ("VES 3", None, None, None, *_H)])
    with pytest.raises(ValueError, match="1 of 3 soundings carries no recorded position"):
        depth_to_bedrock_map(placed, zone=29, path=tmp_path / "d.png")


def test_a_wenner_pseudosection_names_its_spacing_a():
    from groundwater.mapping import spacing_name

    soundings, interps = _stations([(f"VES {k + 1}", _E + 100 * k, _N, 70.0, *_H)
                                    for k in range(3)], array_type="wenner")
    assert spacing_name(soundings) == "a"
    fig = apparent_resistivity_pseudosection(soundings, traverse_profile(interps))
    try:
        assert fig.axes[0].get_ylabel() == "a (m)"
        assert "The Wenner spacing a is the electrode spacing" in _said(fig)
    finally:
        import matplotlib.pyplot as plt
        plt.close(fig)


def test_every_figure_of_a_model_is_drawn_to_one_depth(tmp_path):
    """A basement at 61 m under a 50 m depth of investigation: the curve's
    panel ran to 75 m and the layer column stopped at 50 m, dropping it."""
    import matplotlib.pyplot as plt

    from groundwater.ves.plots import (
        model_depth_m,
        plot_model_pseudosection,
        plot_sounding_curve,
    )

    soundings, interps = _stations([("VES 1", _E, _N, 70.0, [320, 60, 4200], [2.5, 58.5])])
    model, doi = interps[0].model, interps[0].investigation_depth_m
    assert doi == 50.0 and model_depth_m(model, doi) == pytest.approx(75.2)
    fig = plot_sounding_curve(soundings[0], model, depth_max=doi)
    panel = fig.axes[1]
    assert panel.get_ylim()[0] == pytest.approx(75.2)
    plt.close(fig)
    fig = plot_model_pseudosection(model, investigation_depth_m=doi)
    column = fig.axes[0]
    said = [t.get_text() for t in column.texts]
    assert column.get_ylim()[0] == pytest.approx(75.2)
    assert "4,200 ohm-m" in said and "depth of investigation" in said
    plt.close(fig)
