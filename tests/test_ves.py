from itertools import combinations

import matplotlib.pyplot as plt
import numpy as np
import pytest

from groundwater.design.lithology import lithology_symbol
from groundwater.models import LayeredModel, SiteMetadata, VESSounding
from groundwater.utils import fmt_num
from groundwater.ves import classify_curve, interpret_model, invert_sounding
from groundwater.ves.arrays import geometric_factor
from groundwater.ves import forward, inversion
from groundwater.ves.forward import (
    forward_for_sounding,
    forward_schlumberger,
    forward_schlumberger_finite_mn,
    forward_schlumberger_models,
    forward_wenner,
    two_layer_schlumberger_series,
)
from groundwater.ves.interpret import drilling_preference_table
from groundwater.ves.inversion import _unpack, fit_error_percent
from groundwater.ves.plots import (
    layer_symbols,
    plot_geoelectric_section,
    plot_model_pseudosection,
    plot_sounding_curve,
    section_ground,
)
from groundwater.ves.splice import splice_segments

AB2 = np.array([1, 2, 3, 5, 7, 10, 15, 20, 30, 40, 50, 70, 80, 100], dtype=float)


def test_geometric_factor_schlumberger():
    # K = pi (L^2 - b^2) / (2b); L = 10, MN = 2 -> b = 1
    k = geometric_factor("schlumberger", ab2=10.0, mn=2.0)
    assert np.isclose(k, np.pi * (100 - 1) / 2.0)


def test_geometric_factor_wenner():
    assert np.isclose(geometric_factor("wenner", a=10.0), 2 * np.pi * 10.0)


def test_forward_half_space():
    rho = forward_schlumberger((np.array([500.0]), np.array([])), AB2)
    assert np.allclose(rho, 500.0, rtol=1e-9)


@pytest.mark.parametrize(
    "rho1,rho2,h",
    [(100, 2000, 5), (1000, 30, 8), (832, 36.7, 8.37), (50, 5000, 3), (2000, 20, 0.5)],
)
def test_forward_two_layer_vs_image_series(rho1, rho2, h):
    numeric = forward_schlumberger((np.array([rho1, rho2], float), np.array([h], float)), AB2)
    analytic = two_layer_schlumberger_series(rho1, rho2, h, AB2, n_terms=50000)
    assert np.max(np.abs(numeric - analytic) / analytic) < 5e-3


@pytest.mark.parametrize(
    "rho1,rho2,h,ab2_max",
    [(300, 30, 0.5, 1000), (1000, 10, 0.2, 1000), (100, 20, 0.05, 1000)],
)
def test_forward_stays_exact_when_the_spacing_dwarfs_the_layer(
    rho1, rho2, h, ab2_max
):
    """The quadrature runs out to the largest tabulated Bessel zero.

    A sounding needs panels out to at least 9 * (AB/2) / h1, so the fixed
    1200-zero table covered spacings only up to about 419 times the top layer.
    Past that the integral was truncated part-way through an oscillation of
    J1, leaving a large spurious residue: 574 ohm-m instead of 30 at
    AB/2 = 1000 m over a 0.5 m layer. The inversion explores thin layers, so
    it can walk into that regime and fit against nonsense.
    """
    ab2 = np.array([1.0, 10.0, 100.0, 400.0, float(ab2_max)])
    numeric = forward_schlumberger(
        (np.array([rho1, rho2], float), np.array([h], float)), ab2
    )
    analytic = two_layer_schlumberger_series(rho1, rho2, h, ab2, n_terms=400000)
    assert np.max(np.abs(numeric - analytic) / analytic) < 5e-3


def test_forward_finite_mn_vs_image_series():
    rho1, rho2, h = 300.0, 30.0, 5.0
    k = (rho2 - rho1) / (rho2 + rho1)
    n = np.arange(1, 50001)

    def g(r):
        return 1.0 / r + 2.0 * np.sum(k**n / np.sqrt(r**2 + (2 * n * h) ** 2))

    for L, mn in [(20.0, 8.0), (40.0, 7.6), (80.0, 14.0)]:
        b = mn / 2.0
        expected = np.pi * (L**2 - b**2) / (2 * b) * (rho1 / np.pi) * (g(L - b) - g(L + b))
        numeric = forward_schlumberger_finite_mn(
            (np.array([rho1, rho2]), np.array([h])), np.array([L]), np.array([mn])
        )[0]
        assert abs(numeric - expected) / expected < 5e-3


def test_forward_wenner_vs_series():
    rho1, rho2, h = 300.0, 30.0, 5.0
    k = (rho2 - rho1) / (rho2 + rho1)
    n = np.arange(1, 50001)
    for a in (1.0, 20.0, 60.0):
        expected = rho1 * (
            1 + 4 * np.sum(k**n * (1 / np.sqrt(1 + (2 * n * h / a) ** 2)
                                   - 1 / np.sqrt(4 + (2 * n * h / a) ** 2)))
        )
        numeric = forward_wenner((np.array([rho1, rho2]), np.array([h])), np.array([a]))[0]
        assert abs(numeric - expected) / expected < 5e-3


@pytest.mark.parametrize("label", ["Wenner", " WENNER ", "Wenner alpha"])
def test_array_type_is_matched_regardless_of_case(label):
    """A capitalised "Wenner" must not be inverted as Schlumberger.

    forward_for_sounding and the inversion match the array with a bare
    startswith("wenner"), so an un-normalised label silently selected the
    wrong forward model - apparent resistivities out by tens of percent
    with no warning.
    """
    model = (np.array([300.0, 60.0, 2000.0]), np.array([2.0, 15.0]))
    a = np.array([1.0, 3.0, 10.0, 30.0, 60.0])
    sounding = VESSounding(
        site=SiteMetadata(community="T", district="Bo"), sounding_id="S1",
        ab2=a, mn=a / 3, rho_app=np.full_like(a, 100.0), array_type=label,
    )
    assert sounding.array_type == label.strip().lower()
    assert np.allclose(forward_for_sounding(model, sounding),
                       forward_wenner(model, a))


def test_splice_modes(rokel_ves_a):
    ab2, rho, shifts = splice_segments(rokel_ves_a, mode="merge")
    assert np.all(np.diff(ab2) > 0)  # strictly increasing
    assert len(ab2) == 14  # 18 readings, 4 duplicates merged
    assert all(s == 1.0 for s in shifts)
    _, _, shifts_first = splice_segments(rokel_ves_a, mode="first")
    assert shifts_first[0] == 1.0 and len(shifts_first) == 5


def test_inversion_recovers_synthetic_model():
    truth = (np.array([800.0, 60.0]), np.array([6.0]))
    ab2 = np.geomspace(1, 80, 15)
    rho_app = forward_schlumberger(truth, ab2)
    sounding = VESSounding(
        site=SiteMetadata(), sounding_id="SYN",
        ab2=ab2, mn=np.full_like(ab2, np.nan), rho_app=rho_app,
    )
    result = invert_sounding(sounding)
    assert result.fit_error_percent < 2.0
    assert result.model.n_layers == 2
    assert abs(result.model.resistivities[0] - 800) / 800 < 0.15
    assert abs(result.model.thicknesses[0] - 6.0) / 6.0 < 0.2


@pytest.mark.parametrize(
    "rho,thicknesses",
    [
        ([300.0, 55.0, 4000.0], [5.0, 60.0]),            # deep basement
        ([250.0, 900.0, 45.0, 3000.0], [2.0, 6.0, 35.0]),  # thick regolith
        ([200.0, 1500.0, 60.0, 4000.0], [1.5, 5.0, 25.0]),  # KH curve
    ],
)
@pytest.mark.slow
def test_a_simple_model_never_hides_a_far_better_one(rho, thicknesses):
    """Parsimony accepted the simplest model under the 10 percent target.

    A two-layer model can sit at 8.8 percent while a three-layer one fits the
    same curve to 0.0 percent - and puts basement at 65 m instead of 4 m.
    Drilling depth comes straight off that, so the simple model has to be
    rejected when a richer one more than halves the misfit.
    """
    ab2 = np.geomspace(1, 100, 20)
    rho_app = forward_schlumberger(
        (np.array(rho, float), np.array(thicknesses, float)), ab2
    )
    sounding = VESSounding(
        site=SiteMetadata(community="S", district="Bo"), sounding_id="X",
        ab2=ab2, mn=ab2 / 5, rho_app=rho_app,
    )
    result = invert_sounding(sounding)
    recovered = float(np.sum(result.model.thicknesses))
    assert result.fit_error_percent < 1.0
    assert abs(recovered - sum(thicknesses)) / sum(thicknesses) < 0.25


def test_starting_interfaces_span_the_investigated_depth():
    """An n-layer model has n-1 interfaces. Spacing n depths and dropping the
    last left the deepest starting interface at the second point - 6 m for a
    sounding reaching 56 m - so every search began with basement far too
    shallow."""
    from groundwater.ves.inversion import _starting_models

    ab2 = np.array([1.0, 2, 3, 5, 10, 20, 40, 80])
    for n_layers in (3, 4, 5):
        for _, h0 in _starting_models(ab2, np.full_like(ab2, 100.0), n_layers):
            assert len(h0) == n_layers - 1
            # the deepest interface reaches the investigated depth scale
            assert np.sum(h0) >= 0.3 * ab2[-1]


def test_inversion_reports_parameter_uncertainty():
    truth = (np.array([800.0, 60.0]), np.array([6.0]))
    ab2 = np.geomspace(1, 80, 15)
    sounding = VESSounding(
        site=SiteMetadata(), sounding_id="SYN",
        ab2=ab2, mn=np.full_like(ab2, np.nan),
        rho_app=forward_schlumberger(truth, ab2),
    )
    result = invert_sounding(sounding)
    rf = result.rho_uncertainty_factor
    hf = result.h_uncertainty_factor
    assert rf is not None and hf is not None
    assert rf.shape == (2,) and hf.shape == (1,)
    # multiplicative 1-sigma factors are >= 1, finite, and capped at 10
    assert np.all(np.isfinite(rf)) and np.all(np.isfinite(hf))
    assert np.all(rf >= 1.0) and np.all(hf >= 1.0)
    assert np.all(rf <= 10.0) and np.all(hf <= 10.0)
    # a clean two-layer synthetic resolves the first-layer resistivity well
    assert rf[0] < 1.5


def test_inversion_rokel_beats_report_fit(rokel_ves_a):
    result = invert_sounding(rokel_ves_a)
    # the report's IPI2Win model shows ERR = 21.5; ours should be comparable
    assert result.fit_error_percent < 21.5
    ipi = LayeredModel(np.array([832.14, 2102.80, 36.71]), np.array([1.0, 7.37]))
    calc = forward_schlumberger(ipi, result.ab2)
    assert fit_error_percent(result.rho_obs, calc) > result.fit_error_percent


def test_classify_types():
    assert classify_curve(LayeredModel([100, 10, 1000], [2, 5])) == "H"
    assert classify_curve(LayeredModel([10, 100, 5], [2, 5])) == "K"
    assert classify_curve(LayeredModel([10, 100, 1000], [2, 5])) == "A"
    assert classify_curve(LayeredModel([1000, 100, 10], [2, 5])) == "Q"
    assert classify_curve(LayeredModel([100, 10, 1000, 5], [2, 5, 10])) == "HK"
    assert classify_curve(LayeredModel([500, 50], [5])) == "2-layer descending"


def test_interpretation_and_preference(rokel_ves_a):
    """A conductive half-space is an open-ended zone, not an aquifer 72 m thick.

    Both report models end in a 35-37 ohm-m half-space below about 8-10 m.
    The sounding was expanded to AB/2 = 80 m, which resolves the ground to
    about 40 m: the zone runs from 8 m to at least 40 m, the thickness is a
    minimum, the drilling depth is a minimum, and the interpretation says so.
    It used to run to 80 m, the array length, and recommend drilling there.
    """
    model_a = LayeredModel(np.array([832.14, 2102.80, 36.71]), np.array([1.0, 7.37]),
                           sounding_id="A (1)")
    model_b = LayeredModel(np.array([1398.18, 703.0, 1912.4, 34.71]),
                           np.array([0.71, 0.87, 8.42]), sounding_id="B (2)")
    interp_a = interpret_model(rokel_ves_a, model_a)
    interp_b = interpret_model(rokel_ves_a, model_b)
    assert interp_a.max_spacing_m == 80
    assert interp_a.investigation_depth_m == 40  # half the largest AB/2
    assert interp_a.max_drilling_depth_m == 40  # capped at the depth of investigation
    assert interp_a.water_zones and interp_a.water_zones[0][1] == 40
    assert interp_a.basement_not_resolved
    assert any(f.code == "basement_not_resolved" for f in interp_a.flags)
    assert "at least 40 m" in interp_a.narrative
    assert "base is not resolved" in interp_a.narrative
    assert "fractured bedrock" not in interp_a.layers[-1].unit
    # neither transcribed model carries a misfit, so only the unresolved
    # basement discounts them, equally
    assert interp_a.confidence == interp_b.confidence == 0.85
    assert interp_a.fit_quality == "ok"

    rows = drilling_preference_table([interp_a, interp_b])
    ranks = {r["VES Point"]: r["Ranking"] for r in rows}
    # the two transcribed models score within the tie margin, so the table
    # does not rank them 1st and 2nd on a difference the ranking cannot see
    assert sorted(ranks.values()) == ["=1st", "=1st"]
    assert "Layer resistivity (ohm-m)" in rows[0]
    assert "Apparent Resistivity (Ohm-m)" not in rows[0]
    assert rows[0]["Possible Water Zones (m)"].endswith("+")
    assert rows[0]["Max Drilling Depth (m)"] == "at least 40 m"

    # near-ties are the analyst's call: preferred_order still sets the ranking
    rows = drilling_preference_table([interp_a, interp_b], preferred_order=["B (2)"])
    ranks = {r["VES Point"]: r["Ranking"] for r in rows}
    assert ranks["B (2)"] == "1st"


def test_a_poor_fit_is_flagged_and_discounts_the_ranking(rokel_ves_a):
    """The Rokel models never reach the 10 percent target; the report used to
    prefer B (2), fitted to 26.8 percent, over A (1) at 13.3 percent, on a
    2.7 ohm-m difference in half-space resistivity."""
    from groundwater.ves.interpret import fit_confidence, rank_interpretations

    assert fit_confidence(5.0) == 1.0
    assert fit_confidence(10.0) == 1.0
    assert abs(fit_confidence(15.0) - 0.75) < 1e-9
    assert fit_confidence(20.0) == 0.5
    assert fit_confidence(40.0) == 0.5

    good = LayeredModel(np.array([1100.0, 1600.0, 47.0]), np.array([1.0, 7.0]),
                        fit_error_percent=13.3, sounding_id="A (1)")
    bad = LayeredModel(np.array([1190.0, 50.0]), np.array([8.3]),
                       fit_error_percent=26.8, sounding_id="B (2)")
    interp_good = interpret_model(rokel_ves_a, good)
    interp_bad = interpret_model(rokel_ves_a, bad)
    assert interp_good.fit_quality == "poor"
    assert interp_bad.fit_quality == "unreliable"
    assert [f.code for f in interp_bad.flags][:1] == ["poor_fit"]
    assert "indicative only" in interp_bad.narrative
    assert "approximate" in interp_good.narrative
    assert interp_bad.confidence < interp_good.confidence < 1.0

    ranked = rank_interpretations([interp_bad, interp_good])
    assert [i.sounding_id for i in ranked] == ["A (1)", "B (2)"]


def test_the_drilling_depth_is_a_minimum_when_the_base_was_never_reached():
    from groundwater.ves.interpret import SiteInterpretation, drilling_depth_text

    resolved = SiteInterpretation(
        sounding_id="R", model=LayeredModel([1000.0, 50.0, 3000.0], [5.0, 20.0]),
        curve_type="H", layers=[], water_zones=[(5, 25)], depth_to_basement_m=25.0,
        aquifer_thickness_m=20.0, max_drilling_depth_m=35.0, investigation_depth_m=50.0,
        score=1.0,
    )
    assert drilling_depth_text(resolved) == "about 35 m"
    resolved.basement_not_resolved = True
    assert drilling_depth_text(resolved) == "at least 35 m"


def test_a_section_will_not_draw_a_sounding_it_was_not_given():
    """Positions and labels must match the models one for one.

    The workbook reader skips a sheet whose resistivity column was never
    labelled, so a survey typed up as three chainages can arrive here as two
    models. Zipped, that drew the section a sounding short - or, when the
    labels were the longer list, put every label against the wrong column -
    and the finished figure gave no sign of it.
    """
    models = [
        LayeredModel(np.array([500.0, 40.0]), np.array([6.0]), sounding_id="A"),
        LayeredModel(np.array([700.0, 55.0]), np.array([8.0]), sounding_id="B"),
    ]

    with pytest.raises(ValueError, match="2 soundings need 2 positions"):
        plot_geoelectric_section(models, positions=[0.0, 60.0, 120.0],
                                 labels=["A", "B"], depth_max=45.0)

    with pytest.raises(ValueError, match="2 soundings need 2 positions"):
        plot_geoelectric_section(models, positions=[0.0, 60.0],
                                 labels=["A", "B", "C"], depth_max=45.0)

    with pytest.raises(ValueError, match="at least one sounding"):
        plot_geoelectric_section([], depth_max=45.0)

    # the matched case still draws
    fig = plot_geoelectric_section(models, positions=[0.0, 60.0],
                                   labels=["A", "B"], depth_max=45.0)
    assert fig is not None


@pytest.mark.parametrize("rho, h, depth_max", [
    # Rokel A (1) and B (2) as they are fitted: 1,105, 1,637 and 1,193 ran
    # across the right edge of the panel
    ([1104.9, 1637.1, 47.3], [1.02, 7.08], 40.0),
    ([1193.1, 50.0], [8.28], 40.0),
    ([1450.0, 310.0, 95.0, 4200.0], [0.9, 3.4, 13.0], 50.0),
    # thin layers, whose middles are closer together than their figures, with
    # the depth of investigation written on the panel as well
    ([4200.0, 1500.0, 300.0, 60.0, 20.0], [0.6, 0.8, 1.0, 30.0], 30.0),
    ([20.0, 60.0, 300.0, 1500.0, 4200.0], [0.6, 0.8, 1.0, 30.0], 30.0),
    # nothing is clear beside any layer of this one
    ([100.0, 2000.0, 90.0, 3000.0, 80.0, 2500.0, 70.0, 2800.0], [0.5, 0.5, 0.6, 0.7, 0.4, 0.5, 0.6], 40.0),
    # and layers of nearly one resistivity, whose axis had no number on it
    ([300.0, 310.0, 305.0], [3.0, 20.0], 40.0),
])
def test_a_layers_resistivity_is_written_clear_of_the_line_the_frame_and_the_others(
        rokel_ves_a, rho, h, depth_max):
    model = LayeredModel(np.array(rho), np.array(h), sounding_id="A (1)", fit_error_percent=2.0)
    fig = plot_sounding_curve(rokel_ves_a, model, depth_max=depth_max)
    fig.draw_without_rendering()
    renderer, panel = fig.canvas.get_renderer(), fig.axes[1]
    frame = panel.get_window_extent(renderer)
    written = [t for t in panel.texts if t.get_text()]
    boxes = {t.get_text(): t.get_window_extent(renderer) for t in written}
    figures = [fmt_num(r, 4) + (" (half-space)" if k == len(rho) - 1 else "") for k, r in enumerate(rho)]
    assert set(figures) <= set(boxes) and len(boxes) == len(written)
    (line,) = [ln for ln in panel.get_lines() if ln.get_label() == "fitted model"]
    corners = panel.transData.transform(np.column_stack(line.get_data()))
    for text, box in boxes.items():
        assert frame.x0 < box.x0 and box.x1 < frame.x1, f"{text} crosses the side of the frame"
        assert frame.y0 < box.y0 and box.y1 < frame.y1 + 1.0, f"{text} crosses the top or the foot of the frame"
        for (x0, y0), (x1, y1) in zip(corners, corners[1:], strict=False):
            struck = (min(x0, x1) < box.x1 and max(x0, x1) > box.x0
                      and min(y0, y1) < box.y1 and max(y0, y1) > box.y0)
            assert not struck, f"the line runs through {text}"
    for (one, a), (two, b) in combinations(boxes.items(), 2):
        over = min(a.x1, b.x1) - max(a.x0, b.x0) > 0.5 and min(a.y1, b.y1) - max(a.y0, b.y0) > 1.0
        assert not over, f"{one} is written over {two}"
    assert sum(1 for t in panel.get_xticklabels() if t.get_text()) >= 2
    plt.close(fig)


#: Five soundings along a walked line: a dry cap, a valley of weathered rock,
#: and bedrock that is itself fractured under the fourth of them.
WALKED = [
    (0.0, [1450.0, 310.0, 95.0, 4200.0], [0.9, 3.4, 13.0]),
    (74.0, [1200.0, 280.0, 60.0, 3900.0], [1.2, 4.1, 21.0]),
    (175.0, [420.0, 45.0, 52.0, 3600.0], [1.6, 6.5, 24.0]),
    (278.0, [260.0, 24.0, 210.0, 1100.0], [1.4, 9.0, 12.0]),
    (360.0, [350.0, 75.0, 5200.0], [2.4, 9.5]),
]


@pytest.fixture
def walked():
    """The chainages, the models and the interpretations of the walked line."""
    models, interps = [], []
    for k, (_x, rho, h) in enumerate(WALKED):
        sounding = VESSounding(site=SiteMetadata(community="Kuntolo", district="Bombali"),
                               sounding_id=f"VES {k + 1}", ab2=AB2, mn=np.full(AB2.size, 0.5),
                               rho_app=np.full(AB2.size, 100.0))
        models.append(LayeredModel(np.array(rho), np.array(h), sounding_id=sounding.sounding_id))
        interps.append(interpret_model(sounding, models[-1]))
    return [x for x, _rho, _h in WALKED], models, interps


def test_a_section_carries_the_ground_its_layers_are_read_as(walked):
    """The words of the interpretation choose the symbol, by the rule the
    borehole drawing is filled by, so the two figures agree on the ground."""
    _positions, models, interps = walked
    ground = section_ground(models, 50.0, interps)
    for layers, model, interp in zip(ground["columns"], models, interps, strict=True):
        assert [layer["symbol"] for layer in layers] == [lithology_symbol(read.unit) for read in interp.layers]
        assert [layer["text"] for layer in layers] == [fmt_num(rho, 4) for rho in model.resistivities]
        # the half-space goes on below the figure, and no other layer does
        assert [layer["continues"] for layer in layers] == [False] * (model.n_layers - 1) + [True]
    # each symbol once, from the top of the section down, then the dashes; the
    # dry crust on the first two is laterite, the soil on the others is soil
    assert ground["key"] == ["laterite", "topsoil", "weathered rock, fractured", "basement rock",
                             "basement rock, fractured", "Inferred contact", "Contact not traced further"]


def test_ground_is_joined_only_where_both_soundings_read_it_alike(walked):
    _positions, models, interps = walked
    ground = section_ground(models, 50.0, interps, [True, False, True, True])
    columns = ground["columns"]
    # nothing crosses the gap that may not be correlated
    assert {c["gap"] for c in ground["contacts"]} == {0, 2, 3}
    assert {f["gap"] for f in ground["fills"]} == {0, 2, 3}
    for fill in ground["fills"]:
        for share, top, foot in fill["sides"]:
            beside = [layer["symbol"] for layer in columns[fill["gap"] + int(share)]
                      if layer["top_m"] < foot and layer["bottom_m"] > top]
            assert {(symbol.rock, symbol.weathered) for symbol in beside} == {
                (fill["symbol"].rock, fill["symbol"].weathered)}
    # the bedrock under VES 4 is read as fractured and that under VES 3 is
    # not: it is one rock, and it is drawn without the fractures of one
    (bedrock,) = [f for f in ground["fills"] if f["gap"] == 2 and f["symbol"].label == "basement rock"]
    assert bedrock["sides"] == [[0, 32.1, 50], [1, 22.4, 50]]
    # VES 5 has one layer fewer: its bedrock is that of VES 4 all the same
    assert [[0, 22.4], [1, 11.9]] in [c["line"] for c in ground["contacts"] if c["gap"] == 3]
    nothing = section_ground(models, 50.0, interps, [False] * 4)
    assert not nothing["contacts"] and not nothing["fills"]
    assert "Inferred contact" not in nothing["key"]


def test_no_rock_is_named_where_nobody_read_one(walked):
    _positions, models, interps = walked
    bare = section_ground(models, 50.0)
    assert not bare["fills"] and bare["key"] == ["Inferred contact"]
    assert all(layer["symbol"] is None for layers in bare["columns"] for layer in layers)
    # their resistivities still say which layer is which: 260, 24, 210 and
    # 1,100 ohm-m beside 350, 75 and 5,200, and the 210 is under one peg only
    assert [np.round(c["line"], 2).tolist() for c in bare["contacts"] if c["gap"] == 3] == [
        [[0, 1.4], [1, 2.4]], [[0, 10.4], [0.5, 17.15]], [[0, 22.4], [0.5, 17.15], [1, 11.9]]]
    partly = section_ground(models, 50.0, [interps[0], None, *interps[2:]])
    assert {layer["symbol"] for layer in partly["columns"][1]} == {None}
    assert not {0, 1} & {fill["gap"] for fill in partly["fills"]}
    assert {0, 1} < {contact["gap"] for contact in partly["contacts"]}
    # the interpretation of another model is not this model's
    assert layer_symbols(models[0], interps[4]) is None
    with pytest.raises(ValueError, match="5 soundings need 5 interpretations; got 2"):
        plot_geoelectric_section(models, interpretations=interps[:2], depth_max=50.0)


def _apart(fig, texts):
    """Every one of these texts on the figure and clear of the others."""
    fig.draw_without_rendering()
    boxes = [(t.get_text(), t.get_window_extent()) for t in texts]
    for text, box in boxes:
        assert box.x0 >= 0 and box.x1 <= fig.bbox.x1 and box.y1 <= fig.bbox.y1, f"{text} runs off the figure"
    for (one, a), (two, b) in combinations(boxes, 2):
        over = min(a.x1, b.x1) - max(a.x0, b.x0) > 0.5 and min(a.y1, b.y1) - max(a.y0, b.y0) > 1.0
        assert not over, f"{one} is written over {two}"


def test_the_section_figure_shows_what_the_section_says(walked):
    positions, models, interps = walked
    names = [f"VES {k + 1}" for k in range(5)]
    how = dict(positions=positions, labels=names, depth_max=50.0, half_width_m=100.0)
    ground = section_ground(models, 50.0, interps)
    fig = plot_geoelectric_section(models, interpretations=interps, **how)
    ax = fig.axes[0]
    assert [t.get_text() for t in fig.legends[0].get_texts()] == ground["key"]
    # every sounding is named and every layer has its resistivity, clear of
    # each other: the thin top layers' stand over the ground
    numbers = [layer["text"] for layers in ground["columns"] for layer in layers]
    # and every contact that is left open ends in a question mark
    marks = ["?"] * sum(contact["open"] for contact in ground["contacts"])
    assert marks and sorted(t.get_text() for t in ax.texts) == sorted(names + numbers + marks)
    _apart(fig, ax.texts)
    # and as the strip on the column's edge, in the colours of the bar
    norm, shown = fig.axes[1]._colorbar.norm, {p.get_facecolor() for p in ax.patches}
    colour = plt.get_cmap("viridis")
    for model in models:
        for rho in model.resistivities:
            assert any(np.allclose(colour(norm(rho)), face, atol=0.003) for face in shown), rho
    # what lies between the columns is drawn under them, and only there
    between = [p for p in ax.patches if p.get_zorder() < 2.0]
    assert between
    plt.close(fig)
    fig = plot_geoelectric_section(models, interpretations=interps, correlate=[False] * 4, **how)
    assert not [p for p in fig.axes[0].patches if p.get_zorder() < 2.0]
    assert "Inferred contact" not in [t.get_text() for t in fig.legends[0].get_texts()]
    assert "?" not in [t.get_text() for t in fig.axes[0].texts]
    plt.close(fig)


def test_the_names_of_close_soundings_stand_clear_of_each_other(walked):
    _positions, models, interps = walked
    names = ["Rokel school A", "Rokel school B", "Health post"]
    fig = plot_geoelectric_section(models[:3], positions=[0.0, 14.0, 210.0], labels=names, depth_max=50.0,
                                   half_width_m=100.0, interpretations=interps[:3])
    written = [t for t in fig.axes[0].texts if t.get_text() in names]
    assert len(written) == 3
    _apart(fig, written)
    plt.close(fig)


def test_a_column_with_a_close_neighbour_keeps_its_numbers(walked):
    """The third column has another 14 m to its right, and open ground to its
    left: its resistivities are written there, not left out."""
    _positions, models, interps = walked
    names = ["School A", "School B", "Market", "Clinic"]
    fig = plot_geoelectric_section(models[:4], positions=[0.0, 14.0, 210.0, 224.0], labels=names, depth_max=50.0,
                                   half_width_m=100.0, interpretations=interps[:4])
    texts = fig.axes[0].texts
    numbers = [fmt_num(rho, 4) for model in models[:4] for rho in model.resistivities]
    assert sorted(t.get_text().removesuffix(" ohm-m") for t in texts if t.get_text() != "?") == sorted(
        names + numbers)
    _apart(fig, texts)
    plt.close(fig)


def test_the_column_beside_a_model_shows_the_ground_it_is_read_as(rokel_ves_a):
    model = LayeredModel(np.array([1104.9, 1637.1, 47.3]), np.array([1.02, 7.08]), sounding_id="A (1)")
    interp = interpret_model(rokel_ves_a, model)
    fig = plot_sounding_curve(rokel_ves_a, model, depth_max=40.0, interpretation=interp)
    key = [t.get_text() for t in fig.legends[0].get_texts()]
    read = list(dict.fromkeys(lithology_symbol(layer.unit).label for layer in interp.layers))
    assert key[-len(read):] == read
    assert len(fig.axes) == 3 and fig.axes[2].get_title() == "Read as"
    assert fig.axes[2].get_ylim() == fig.axes[1].get_ylim()
    plt.close(fig)
    # the resistivities alone name no rock
    fig = plot_sounding_curve(rokel_ves_a, model, depth_max=40.0)
    assert len(fig.axes) == 2
    assert not set(read) & {t.get_text() for t in fig.legends[0].get_texts()}
    plt.close(fig)


@pytest.mark.parametrize("figure", ["section", "curve", "profile", "pseudo-section"])
def test_a_section_closed_while_it_is_drawn_comes_out_the_same(figure, walked, tmp_path, monkeypatch):
    """Streamlit closes every figure in the process when a visitor's page has
    run, and these are laid out before they are drawn."""
    from groundwater.mapping import (
        apparent_resistivity_pseudosection,
        ground_profile_along_traverse,
        traverse_profile,
    )

    positions, models, interps = walked
    for x, interp in zip(positions, interps, strict=True):
        interp.site_easting, interp.site_northing, interp.site_elevation_m = 178000.0 + x, 1e6 + x / 9, 80.0 - x / 50
    soundings = [VESSounding(site=SiteMetadata(community="Kuntolo"), sounding_id=m.sounding_id, ab2=AB2,
                             mn=np.full(AB2.size, 0.5), rho_app=np.linspace(100.0, 900.0, AB2.size)) for m in models]

    def draw(path):
        if figure == "section":
            plot_geoelectric_section(models, positions=positions, interpretations=interps, path=path)
        elif figure == "curve":
            plot_sounding_curve(soundings[0], models[0], interpretation=interps[0], path=path)
        elif figure == "profile":
            ground_profile_along_traverse(interps, path=path)
        else:
            apparent_resistivity_pseudosection(soundings, traverse_profile(interps), path=path)

    draw(tmp_path / "alone.png")
    make, closed = plt.subplots, []

    def closed_at_once(*args, **kwargs):
        made = make(*args, **kwargs)
        plt.close("all")
        closed.append(made)
        return made

    monkeypatch.setattr(plt, "subplots", closed_at_once)
    draw(tmp_path / "disturbed.png")
    assert closed
    assert (tmp_path / "disturbed.png").read_bytes() == (tmp_path / "alone.png").read_bytes()


def test_the_figure_of_a_thin_layer_stands_beside_its_column():
    """1,105 ohm-m on a layer 1 m thick was printed across the layers either
    side of it and into the title."""
    model = LayeredModel(np.array([1104.9, 1637.1, 47.3]), np.array([1.02, 7.08]), sounding_id="A (1)")
    fig = plot_model_pseudosection(model, investigation_depth_m=40.0)
    fig.draw_without_rendering()
    ax = fig.axes[0]
    _apart(fig, ax.texts)
    frame = ax.get_window_extent()
    across = {t.get_text(): (t.get_window_extent().x0 - frame.x0) / frame.width for t in ax.texts}
    assert across["1,105 ohm-m"] > 0.6 > across["1,637 ohm-m"]
    assert [t.get_text() for t in fig.axes[1].get_yticklabels()] == ["10", "100", "1,000", "10,000"]
    plt.close(fig)


def test_the_layer_search_does_not_stop_at_a_good_enough_two_layer_fit():
    """A noise-free A-type curve over a 15 m aquifer above basement: the
    two-layer model fits to 4.7%, under the target, and the search used to
    stop there - reporting basement at 6 m instead of 19 m and no water
    zone at all. The richer model must at least be tried so the parsimony
    rule can see that it fits an order of magnitude better."""
    ab2 = np.array([1, 1.5, 2, 3, 4, 5, 7, 10, 15, 20, 30, 40, 50, 70, 100], float)
    rho_app = forward_schlumberger(
        (np.array([100.0, 400.0, 3000.0]), np.array([4.0, 15.0])), ab2
    )
    sounding = VESSounding(
        site=SiteMetadata(community="synthetic"), sounding_id="S1",
        ab2=ab2, mn=np.full_like(ab2, np.nan), rho_app=rho_app,
    )
    result = invert_sounding(sounding)
    assert result.model.n_layers == 3
    assert abs(float(np.sum(result.model.thicknesses)) - 19.0) / 19.0 < 0.25
    assert result.fit_error_percent < 1.0
    assert [n for n, _ in result.trials][:2] == [2, 3]


# --- reading the array from the sheet (ROADMAP data-ingestion-11) -----------

def _ves_sheet(path, header_block, columns, rows):
    """Write a VES field sheet as CSV: a header block, then the data table."""
    lines = [",".join(str(cell) for cell in row) for row in header_block]
    lines.append("")
    lines.append(",".join(columns))
    lines += [",".join(str(value) for value in row) for row in rows]
    path.write_text("\n".join(lines) + "\n")
    return path


def test_a_wenner_sheet_headed_ab_over_two_is_read_at_its_own_spacing(tmp_path):
    """A Wenner sounding headed AB/2 was inverted with AB/2 for the spacing a.

    The Wenner array is A M N B at one spacing a, so AB = 3a and the AB/2
    column of a Wenner sheet holds 1.5 a. Read as a, every reading sat at
    half again its true spacing: the curve shifted bodily along the depth
    axis, and since the array was never established from the sheet the
    Schlumberger kernel was often used on it as well.
    """
    from groundwater.ingestion.ves import read_ves_csv

    model = (np.array([300.0, 30.0, 900.0]), np.array([3.0, 12.0]))
    a = np.array([1.0, 2.0, 3.0, 5.0, 8.0, 12.0, 20.0, 30.0])
    rho = forward_wenner(model, a)
    path = _ves_sheet(
        tmp_path / "wenner_ab2.csv",
        [["Community", "Rokel"], ["Sounding Number", "W 1"], ["Array", "Wenner"]],
        ["No.", "AB/2 (m)", "Apparent Resistivity (ohm-m)"],
        [[i + 1, 1.5 * spacing, value]
         for i, (spacing, value) in enumerate(zip(a, rho, strict=True))],
    )

    sounding = read_ves_csv(path)
    assert sounding.array_type == "wenner"
    assert np.allclose(sounding.ab2, a)  # a, not the tabulated 1.5 a
    # so the sounding reproduces the model it was synthesised from
    assert np.allclose(forward_for_sounding(model, sounding), rho)
    assert [f.code for f in sounding.flags] == ["wenner_spacing_from_ab2"]
    assert "two thirds" in sounding.flags[0].message


def test_a_column_headed_a_is_the_wenner_spacing_not_a_sheet_without_a_table(tmp_path):
    """A column headed "a" had no meaning to the reader at all.

    A Wenner sheet that tabulates its spacing the way Wenner sheets do was
    dropped whole, as a sheet with no data table, so the sounding never
    reached the report and the only trace was a skipped-sheet warning.
    """
    from groundwater.ingestion.ves import read_ves_csv

    a = [1.0, 2.0, 3.0, 5.0, 8.0]
    rho = [420.0, 400.0, 350.0, 190.0, 96.0]
    path = _ves_sheet(
        tmp_path / "wenner_a.csv",
        [["Community", "Rokel"], ["Sounding Number", "W 2"]],
        ["No.", "a (m)", "Apparent Resistivity (ohm-m)"],
        [[i + 1, s, r] for i, (s, r) in enumerate(zip(a, rho, strict=True))],
    )

    sounding = read_ves_csv(path)
    assert sounding.array_type == "wenner"
    assert list(sounding.ab2) == a  # the a column is the spacing as it stands
    assert list(sounding.rho_app) == rho
    assert [f.code for f in sounding.flags] == ["array_type_inferred"]


def test_a_wenner_resistance_sheet_uses_the_wenner_geometric_factor(tmp_path):
    """A sheet that records V/I needs K to become a resistivity, and the
    reader knew only the Schlumberger factor, which needs an MN spacing a
    Wenner sheet does not carry: K stayed unknown and every row was dropped.
    The Wenner factor is 2 pi a and needs nothing but the spacing."""
    from groundwater.ingestion.ves import read_ves_csv

    a = [1.0, 2.0, 5.0, 10.0]
    resistance = [66.8, 31.8, 11.1, 3.05]
    path = _ves_sheet(
        tmp_path / "wenner_resistance.csv",
        [["Sounding Number", "W 3"], ["Array", "Wenner alpha"]],
        ["No.", "a (m)", "R (ohm)"],
        [[i + 1, s, r] for i, (s, r) in enumerate(zip(a, resistance, strict=True))],
    )

    sounding = read_ves_csv(path)
    assert sounding.array_type == "wenner"
    assert sounding.n_readings == 4
    expected = [float(geometric_factor("wenner", a=s)) * r
                for s, r in zip(a, resistance, strict=True)]
    assert np.allclose(sounding.rho_app, expected)
    assert [f.code for f in sounding.flags] == ["rho_computed_from_resistance"]


def test_an_unnamed_array_is_recorded_as_assumed_not_chosen_in_silence(tmp_path):
    """Schlumberger was the default for every sheet, whatever the sheet said
    or failed to say. A sheet that names no array and carries no MN column
    settles nothing, and a Wenner sounding inverted as Schlumberger is wrong
    by tens of percent, so the assumption now goes on the record."""
    from groundwater.ingestion.ves import read_ves_csv

    rows = [[1, 1.0, 420.0], [2, 2.0, 400.0], [3, 5.0, 190.0], [4, 10.0, 96.0]]
    path = _ves_sheet(
        tmp_path / "silent.csv", [["Sounding Number", "S 1"]],
        ["No.", "AB/2 (m)", "Apparent Resistivity (ohm-m)"], rows,
    )
    sounding = read_ves_csv(path)
    assert sounding.array_type == "schlumberger"
    assert [f.code for f in sounding.flags] == ["array_type_assumed"]
    assert sounding.flags[0].level == "warning"
    assert "Schlumberger was assumed" in sounding.flags[0].message

    # an MN column is the Schlumberger construct, and settles it: the sheets
    # the toolkit has always read are not now flagged for saying nothing
    with_mn = _ves_sheet(
        tmp_path / "schlumberger.csv", [["Sounding Number", "S 2"]],
        ["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"],
        [[i + 1, ab2, 0.5, rho] for i, (_n, ab2, rho) in enumerate(rows)],
    )
    assert read_ves_csv(with_mn).flags == []


def test_a_sheet_that_contradicts_itself_about_the_array_is_not_guessed_at(tmp_path):
    """The header block says Schlumberger and the table heads its spacing
    column "a", the Wenner spacing. The two readings of that one column
    differ by half again, so the reader keeps the default and says what it
    assumed rather than picking the array it likes."""
    from groundwater.ingestion.ves import read_ves_csv

    path = _ves_sheet(
        tmp_path / "conflict.csv",
        [["Sounding Number", "S 3"], ["Array", "Schlumberger"]],
        ["No.", "a (m)", "Apparent Resistivity (ohm-m)"],
        [[1, 1.0, 420.0], [2, 2.0, 400.0], [3, 5.0, 190.0], [4, 10.0, 96.0]],
    )

    sounding = read_ves_csv(path)
    assert sounding.array_type == "schlumberger"
    assert list(sounding.ab2) == [1.0, 2.0, 5.0, 10.0]  # taken as AB/2, unconverted
    assert [f.code for f in sounding.flags] == ["array_type_conflict"]
    assert sounding.flags[0].level == "warning"


def test_an_array_the_reader_cannot_place_is_named_in_the_flag(tmp_path):
    """"Dipole-dipole" in the array field was read straight into array_type,
    where every downstream startswith("wenner") test failed and the sounding
    was inverted as Schlumberger without a word. The toolkit models two
    arrays; a sheet naming a third has to say so on the face of the report."""
    from groundwater.ingestion.ves import read_ves_csv

    path = _ves_sheet(
        tmp_path / "dipole.csv",
        [["Sounding Number", "S 4"], ["Array", "Dipole-dipole"]],
        ["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"],
        [[1, 1.0, 0.5, 420.0], [2, 2.0, 0.5, 400.0],
         [3, 5.0, 0.5, 190.0], [4, 10.0, 0.5, 96.0]],
    )

    sounding = read_ves_csv(path)
    assert sounding.array_type == "schlumberger"
    assert [f.code for f in sounding.flags] == ["array_type_unrecognised"]
    assert "Dipole-dipole" in sounding.flags[0].message


# --- the interpretation stops where the sounding stops seeing ---------------

def _synthetic_interp(sid, rho, h, err=5.0, ab2=(1, 2, 5, 10, 20, 40, 80), rho_app=None,
                      h_factor=None):
    ab2 = np.array(ab2, dtype=float)
    model = LayeredModel(np.array(rho, float), np.array(h, float),
                         fit_error_percent=err, sounding_id=sid)
    if h_factor is not None:
        model.h_uncertainty_factor = np.array(h_factor, float)
    sounding = VESSounding(
        site=SiteMetadata(), sounding_id=sid, ab2=ab2, mn=np.full_like(ab2, np.nan),
        rho_app=np.array(rho_app if rho_app is not None else [100.0] * len(ab2), float),
    )
    return interpret_model(sounding, model)


def test_nothing_below_the_depth_of_investigation_is_reported_as_resolved():
    """A sounding to AB/2 80 m sees about 40 m. A weathered zone the model
    carries from 5 m to 65 m used to be reported as "5 m to 65 m", with
    basement at 65 m and "drill about 40 m": the zone and the basement came
    from the model's extrapolation, and only the drilling depth was cut back,
    silently. A zone wholly below the depth of investigation was reported as
    a zone, with a depth to bedrock, and ranked as a good target."""
    from groundwater.siting import assess_siting
    from groundwater.ves.interpret import drilling_depth_text

    past = _synthetic_interp("past", [1000, 100, 5000], [5, 60])
    assert past.investigation_depth_m == 40
    assert past.water_zones == [(5, 40)]
    assert past.basement_not_resolved and past.drilling_depth_capped
    assert past.depth_to_basement_m is None
    assert drilling_depth_text(past) == "at least 40 m"
    assert "5 m to at least 40 m" in past.narrative
    assert "depth to bedrock is not resolved within the depth of investigation" in past.narrative
    flag = next(f for f in past.flags if f.code == "basement_not_resolved")
    assert "the model puts its base at 65 m" in flag.message
    assert "half-space" not in flag.message

    below = _synthetic_interp("below", [1000, 1500, 100, 5000], [10, 40, 20],
                              ab2=(1, 2, 5, 10, 20, 40, 60))
    assert below.investigation_depth_m == 30
    assert below.water_zones == [] and below.depth_to_basement_m is None
    assert ("The water-bearing layer from 50 m lies below the 30 m the sounding "
            "resolves, so it is not counted as a water zone.") in below.narrative
    assert assess_siting([below])[0].suitability < 35

    # a zone resolved inside the depth of investigation, whose margin is not
    margin = _synthetic_interp("margin", [1000, 100, 5000], [5, 33])
    assert margin.water_zones == [(5, 38)] and margin.depth_to_basement_m == 38
    assert not margin.basement_not_resolved and margin.drilling_depth_capped
    assert drilling_depth_text(margin) == "at least 40 m"


def test_the_depth_of_investigation_comes_from_the_readings_that_were_fitted():
    """A last reading recorded as 0 is dropped by the inversion, and the
    depth of investigation used to count it anyway: 40 m from a sounding
    whose deepest fitted reading was AB/2 40 m."""
    interp = _synthetic_interp("zero", [1000, 100], [8],
                               rho_app=[300, 250, 200, 150, 120, 110, 0])
    assert interp.max_spacing_m == 40
    assert interp.investigation_depth_m == 20
    assert interp.water_zones == [(8, 20)]


def test_two_soundings_with_one_id_are_ranked_on_their_own_weights():
    """A copied sheet with an unchanged Sounding Number gave both soundings
    the weight of the last one, so a point with no water zone could come
    first while the suitability table ranked the other."""
    from groundwater.siting import assess_siting
    from groundwater.ves.interpret import rank_interpretations

    weak = _synthetic_interp("VES 1", [300, 1500], [30])
    strong = _synthetic_interp("VES 1", [1000, 100, 5000], [5, 20])
    ranked = rank_interpretations([weak, strong])
    assert ranked[0] is strong and strong.rank == 1 and weak.rank == 2
    suit = assess_siting([weak, strong])
    assert suit[0].rationale == assess_siting([strong])[0].rationale
    rows = drilling_preference_table([weak, strong])
    assert [r["Possible Water Zones (m)"] for r in rows] == ["5-25", "none resolved"]


def test_a_poorly_resolved_boundary_is_not_read_as_a_resolved_layer(rokel_ves_a):
    """"The data at A (1) resolves a 3 layer subsurface" stood a paragraph
    after the report said its first boundary was known only to x/ 3.7."""
    soft = _synthetic_interp("A (1)", [1100, 1600, 47], [1.0, 7.0], h_factor=[3.7, 1.4])
    assert soft.narrative.startswith(
        "The data at A (1) are fitted with a 3 layer model (")
    assert ("though the boundary at 1 m is poorly resolved, so the layer count is "
            "uncertain.") in soft.narrative
    assert "resolves a 3 layer subsurface" not in soft.narrative
    firm = _synthetic_interp("A (1)", [1100, 1600, 47], [1.0, 7.0], h_factor=[1.2, 1.4])
    assert firm.narrative.startswith("The data at A (1) resolves a 3 layer subsurface")

    # the inversion hands its thickness uncertainty on with the model
    result = invert_sounding(rokel_ves_a)
    assert np.array_equal(result.model.h_uncertainty_factor, result.h_uncertainty_factor)


def test_a_sheet_named_wenner_that_carries_schlumberger_marks_is_warned_about(tmp_path):
    """A Schlumberger sheet with only its array field changed to "Wenner" was
    read as Wenner, every spacing divided by 1.5, with nothing but
    information notes: its MN column and the AB/2 repeated at each MN change
    are things a Wenner array cannot have."""
    from groundwater.ingestion.ves import read_ves_csv

    rows = [[1, 1.5, 1.0, 300.0], [2, 3.0, 1.0, 280.0], [3, 6.0, 1.0, 200.0],
            [4, 6.0, 4.0, 190.0], [5, 15.0, 4.0, 120.0], [6, 30.0, 4.0, 90.0]]
    path = _ves_sheet(
        tmp_path / "relabelled.csv",
        [["Sounding Number", "W 5"], ["Array", "Wenner"]],
        ["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"], rows,
    )
    sounding = read_ves_csv(path)
    assert sounding.array_type == "wenner"
    flag = next(f for f in sounding.flags if f.code == "array_type_wenner_contradicted")
    assert flag.level == "warning"
    assert "its MN column holds spacings other than a and it repeats 1 spacing" in flag.message

    # a Wenner sheet that tabulates MN keeps it equal to a, and is not flagged
    honest = _ves_sheet(
        tmp_path / "wenner_mn.csv",
        [["Sounding Number", "W 6"], ["Array", "Wenner"]],
        ["No.", "AB/2 (m)", "MN (m)", "Apparent Resistivity (ohm-m)"],
        [[1, 1.5, 1.0, 300.0], [2, 3.0, 2.0, 280.0], [3, 7.5, 5.0, 200.0],
         [4, 15.0, 10.0, 120.0]],
    )
    assert "array_type_wenner_contradicted" not in [f.code for f in read_ves_csv(honest).flags]


@pytest.mark.parametrize("ab2_max", [80.0, 300.0, 1000.0])
def test_a_batch_of_models_answers_exactly_as_one_at_a_time(ab2_max):
    """The batched forward model is the same numbers, not merely close.

    The inversion's Jacobian takes differences over a 1e-4 step, so a
    last-bit difference here is a different fitted layer sixty iterations
    later, not a rounding detail. ``ab2_max`` walks the batch across the
    reach threshold where it stops batching and evaluates one at a time.
    """
    rng = np.random.default_rng(19)
    ab2 = np.geomspace(1.0, ab2_max, 15)
    for n_layers in (1, 2, 3, 4):
        rho = np.exp(rng.uniform(np.log(5), np.log(9000), size=(6, n_layers)))
        # 0.2 m is the inversion's own thickness floor, and the reach it
        # implies is what the batch has to decide about
        h = np.exp(rng.uniform(np.log(0.2), np.log(80), size=(6, n_layers - 1)))
        batched = forward_schlumberger_models(rho, h, ab2)
        for k in range(len(rho)):
            alone = forward_schlumberger((rho[k], h[k]), ab2)
            assert np.array_equal(alone, batched[k])


def test_finite_mn_readings_answer_exactly_as_one_at_a_time():
    """Every reading's two potentials are integrated in one batch, and the
    answer is still the one each reading gets on its own.

    The spacings are ones where squaring a scalar and squaring an array
    disagree in the last bit - ``L**2`` on a scalar goes through pow(), on
    an array through ``x * x`` - so a combination step that moved to array
    arithmetic would show up here rather than in a fitted layer.
    """
    grid = np.linspace(1.0, 250.0, 60001)
    ab2 = np.array([v for v in grid if v**2 != v * v][:12])
    assert len(ab2) == 12
    mn = np.where(ab2 < 40, 1.0, 10.0)
    mn[3] = np.nan  # no MN recorded: the ideal gradient value stands in
    rho, h = np.array([420.0, 35.0, 2600.0]), np.array([2.5, 11.0])

    batched = forward_schlumberger_finite_mn((rho, h), ab2, mn)
    for i, (L, m) in enumerate(zip(ab2, mn, strict=True)):
        b = m / 2.0
        if not np.isfinite(b):
            alone = forward_schlumberger((rho, h), np.array([L]))[0]
        else:
            f_in, f_out = forward._potential_integrals(rho, h, np.array([L - b, L + b]))
            alone = (L**2 - b**2) / (2.0 * b) * (f_in - f_out)
        assert batched[i] == alone
    with pytest.raises(ValueError, match="MN spacings"):
        forward_schlumberger_finite_mn((rho, h), ab2, mn[:1])


def test_a_grown_table_does_not_open_the_batch_to_far_reaching_models():
    """The batch gate is the base table's reach, whatever has grown since.

    A far-reaching sounding grows the cached quadrature table, and a gate
    read off the cache then let every later far-reaching Jacobian through
    as one batch - 16 MB integrand buffers, and an inversion of three
    synthetic traverse soundings twice as slow as one model at a time.
    """
    forward._table_for(1, 0.0)
    base = forward._BASE_REACH[1]
    far = 1.5 * base  # a cut past the base table's reach
    assert not forward._batchable(1, 5, far)
    forward._table_for(1, far)  # what a far sounding does to the cache
    assert forward._TABLES[1]["panel_ends"][-1] > far
    assert not forward._batchable(1, 5, far)
    assert forward._batchable(1, 5, 0.5 * base)


def test_the_batched_jacobian_matches_a_column_by_column_one(rokel_ves_a):
    """The Jacobian must not depend on how its columns were assembled.

    Including the memory layout. The columns arrive from a transpose, and
    ``J.T @ J`` in the solver dispatches on layout: an F-ordered J takes a
    different path through BLAS and rounds differently, which twenty
    iterations later is a different fitted layer rather than a different
    last bit. The values alone do not catch that, so the layout is asserted
    on the array the inversion actually builds.
    """
    ab2 = rokel_ves_a.ab2
    n_layers = 3
    theta = np.log(np.array([1105.0, 1638.0, 47.3, 1.02, 7.08]))
    log_obs = np.log(rokel_ves_a.rho_app)
    res = np.log(
        np.maximum(forward_schlumberger(_unpack(theta, n_layers), ab2), 1e-9)
    ) - log_obs
    step = inversion.JACOBIAN_STEP

    reference = np.empty((len(ab2), len(theta)))
    for j in range(len(theta)):
        nudged = theta.copy()
        nudged[j] += step
        calc = forward_schlumberger(_unpack(nudged, n_layers), ab2)
        reference[:, j] = (np.log(np.maximum(calc, 1e-9)) - log_obs - res) / step

    built = inversion._jacobian(
        theta, res, log_obs, n_layers, ab2, "schlumberger"
    )
    assert np.array_equal(reference, built)
    assert built.flags.c_contiguous


def test_batching_does_not_move_the_inversion(rokel_ves_a, monkeypatch):
    """The fitted model must be the same whether or not the batch was taken.

    Deliberately a comparison and not a pinned number. LAPACK is not bit
    reproducible across BLAS builds - the same reason the browser build's
    parity check compares within a tolerance rather than byte for byte - so
    the last digits of a fitted layer legitimately differ between machines
    and no absolute value holds everywhere. What holds on every machine is
    that batching changes nothing on that machine.
    """
    batched = invert_sounding(rokel_ves_a)
    monkeypatch.setattr(forward, "_batchable", lambda *args, **kwargs: False)
    one_at_a_time = invert_sounding(rokel_ves_a)

    assert np.array_equal(
        batched.model.resistivities, one_at_a_time.model.resistivities
    )
    assert np.array_equal(
        batched.model.thicknesses, one_at_a_time.model.thicknesses
    )
    assert np.array_equal(batched.rho_calc, one_at_a_time.rho_calc)
    assert batched.fit_error_percent == one_at_a_time.fit_error_percent
    assert batched.n_iterations == one_at_a_time.n_iterations
    # the uncertainty factors come off the same Jacobian
    assert np.array_equal(
        batched.rho_uncertainty_factor, one_at_a_time.rho_uncertainty_factor
    )
    assert np.array_equal(
        batched.h_uncertainty_factor, one_at_a_time.h_uncertainty_factor
    )


def test_the_rokel_fit_stays_the_model_the_samples_were_built_from(rokel_ves_a):
    """A loose pin on the fitted layers, to catch a change of substance.

    The tolerance is deliberate: cross-BLAS variation moves these by about
    1e-8, so anything tighter fails on somebody else's machine, and the
    kind of mistake worth catching here - a different layer count, a layer
    an order of magnitude out - is nowhere near that small.
    """
    result = invert_sounding(rokel_ves_a)
    # moved by the quadrature's new cut (from 13.3468506 and 1105.5107779,
    # 1637.7603910, 47.2797656 at 18 decay lengths of the thinnest layer)
    assert result.fit_error_percent == pytest.approx(13.3467649, rel=1e-6)
    assert list(result.model.resistivities) == pytest.approx(
        [1104.9280801, 1637.1106957, 47.2778001], rel=1e-6
    )
