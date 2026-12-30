/* Compare the browser engine against reference values produced by the Python
 * toolkit. Regenerate the references with tests/webapp/make_reference.py.
 */
import { withPage } from './harness.mjs';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const REF = fileURLToPath(new URL('reference.json', import.meta.url));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}

function close(a, b, tol = 1e-6) {
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
}

const reference = JSON.parse(await readFile(REF, 'utf8'));

/* Committed fixture files the page fetches, served by the harness at these
 * paths for the life of the run (its overlay): they live under tests/, not
 * docs/, and reference.json carries only what Python made of them. */
const FIXTURES = {
  '/__fixtures/zlib_streams.json': {
    body: await readFile(new URL('fixtures/zlib_streams.json', import.meta.url)),
    type: 'application/json',
  },
};
/* every committed GeoTIFF fixture, at /__fixtures/dem/<name> */
const DEM_NAMES = (await readdir(new URL('fixtures/dem/', import.meta.url)))
  .filter((name) => name.endsWith('.tif')).sort();
for (const name of DEM_NAMES) {
  FIXTURES['/__fixtures/dem/' + name] = {
    body: await readFile(new URL('fixtures/dem/' + name, import.meta.url)), type: 'image/tiff',
  };
}

await withPage(async (page, base, consoleErrors) => {
  await page.goto(base + '/__engine.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.GWT && window.GWT.core && window.GWT.data &&
    window.GWT.docx);

  const parsed = await page.evaluate(async ([R_STREAMLIT_YAML, GATE_LOGS, WPDX_ROWS,
    SPINE_SETTINGS, SIGN_OFF]) => {
    const S = GWT.support, C = GWT.core, D = GWT.data;
    async function grids(b64) {
      return GWT.support.readXlsx(S.base64ToBytes(b64));
    }
    const out = {};

    const vesSheets = await grids(D.samples.rokel.files.ves.b64);
    out.ves = C.readVesSheets(vesSheets, 'rokel_ves.xlsx').map((s) => ({
      id: s.sounding_id, array: s.array_type,
      ab2: s.ab2, mn: s.mn.map((v) => (isFinite(v) ? v : null)), rho: s.rho_app,
      site: s.site, flags: s.flags.map((f) => [f.level, f.code, f.message]),
    }));

    const drillSheets = await grids(D.samples.dr_timbo.files.drilling.b64);
    const log = C.drillingFromGrid(drillSheets[0].rows, 'dr_timbo_drilling_log.xlsx');
    out.drilling = {
      ref: log.borehole_ref, total: log.total_depth_m, strikes: log.water_strikes_m,
      intervals: log.intervals.map((i) => [i.top_m, i.bottom_m, i.description]),
      site: log.site, flags: log.flags.map((f) => [f.level, f.code, f.message]),
    };

    const wqSheets = await grids(D.samples.dr_timbo.files.quality.b64);
    const sample = C.qualityFromGrid(wqSheets[0].rows, 'dr_timbo_water_quality.xlsx');
    out.quality = {
      id: sample.sample_id, ref: sample.borehole_ref, lab: sample.laboratory,
      results: sample.results.map((r) => [r.parameter, r.value, r.unit, r.below_detection, r.detection_limit]),
      flags: sample.flags.map((f) => [f.level, f.code, f.message]),
    };

    const ptSheets = await grids(D.samples.dr_timbo.files.pumping.b64);
    const test = C.pumpingFromGrid(ptSheets[0].rows, 'dr_timbo_constant_test.xlsx');
    out.pumping = {
      type: test.test_type, swl: test.static_water_level_m,
      depth: test.borehole_depth_m, pump: test.pump_setting_m,
      steps: test.steps.map((s) => ({ n: s.step_number, q: s.discharge_m3_per_h,
        t: s.time_min, wl: s.water_level_m, label: s.label })),
      rec_t: test.recovery_time_min, rec_wl: test.recovery_level_m,
      duration: test.pumping_duration_min,
      flags: test.flags.map((f) => [f.level, f.code, f.message]),
    };

    const stepSheets = await grids(D.samples.kuntolo.files.pumping.b64);
    const stepTest = C.pumpingFromGrid(stepSheets[0].rows, 'kuntolo_step_test.xlsx');
    out.step = {
      type: stepTest.test_type, swl: stepTest.static_water_level_m,
      nsteps: stepTest.steps.length,
      steps: stepTest.steps.map((s) => ({ n: s.step_number, q: s.discharge_m3_per_h,
        npoints: s.time_min.length, tmax: Math.max(...s.time_min) })),
      flags: stepTest.flags.map((f) => [f.level, f.code, f.message]),
    };

    // full analysis chains
    const analysis = C.analysePumpingTest(test);
    out.analysis = {
      T: analysis.transmissivity_m2_per_day,
      cj: analysis.cooper_jacob && analysis.cooper_jacob.transmissivity_m2_per_day,
      rec: analysis.recovery && analysis.recovery.transmissivity_m2_per_day,
      theis: analysis.theis && analysis.theis.transmissivity_m2_per_day,
      safe: analysis.yield_recommendation.safe_yield_m3_per_h,
      low: analysis.yield_recommendation.safe_yield_low_m3_per_h,
      high: analysis.yield_recommendation.safe_yield_high_m3_per_h,
      pump_depth: analysis.yield_recommendation.pump_installation_depth_m,
      range_text: analysis.yield_range_text,
      flags: analysis.flags.map((f) => [f.level, f.code]),
      // workstream 3: what the yield is worth, and why each method was or
      // was not adopted
      source: analysis.transmissivity_source,
      qualifies: C.adoptedFit(analysis).qualifies,
      disqualified: Object.keys(analysis.disqualified).sort(),
      casing_storage_min: analysis.casing_storage_min,
      u_check: analysis.cooper_jacob ? analysis.cooper_jacob.u_check : null,
      rec_intercept: analysis.recovery ? analysis.recovery.intercept_m : null,
      rec_intercept_fraction: analysis.recovery ? analysis.recovery.intercept_fraction : null,
      rec_pumping_time: analysis.recovery ? analysis.recovery.pumping_time_min : null,
      theis_S: analysis.theis ? analysis.theis.storativity : null,
      confidence: analysis.yield_recommendation.confidence,
      confidence_reasons: analysis.yield_recommendation.confidence_reasons.slice(),
      confidence_text: analysis.yield_recommendation.confidence_text,
      specific_capacity: analysis.yield_recommendation.specific_capacity_m3hr_per_m,
      specific_capacity_basis: analysis.yield_recommendation.specific_capacity_basis,
      pump_depth_basis: analysis.yield_recommendation.pump_depth_basis,
      deepest_level: analysis.yield_recommendation.deepest_pumping_level_m,
      basis: analysis.yield_recommendation.basis,
      type_text: C.testTypeText(test.test_type),
    };

    // The step test with the discharges an analyst would type in: the first
    // step ends above static and gets no drawdown fit, the recovery is read
    // against an equivalent time, and the two-step Hantush-Bierschenk line
    // says it is exact by construction.
    const stepQ = C.pumpingFromGrid(stepSheets[0].rows, 'kuntolo_step_test.xlsx');
    [1.5, 2.2, 3.0].forEach((q, i) => { stepQ.steps[i].discharge_m3_per_h = q; });
    const stepAnalysis = C.analysePumpingTest(stepQ);
    const stepRec = stepAnalysis.yield_recommendation;
    out.step_analysis = {
      T: stepAnalysis.transmissivity_m2_per_day,
      source: stepAnalysis.transmissivity_source,
      qualifies: C.adoptedFit(stepAnalysis).qualifies,
      cj: stepAnalysis.cooper_jacob ? stepAnalysis.cooper_jacob.transmissivity_m2_per_day : null,
      theis: stepAnalysis.theis ? stepAnalysis.theis.transmissivity_m2_per_day : null,
      rec: stepAnalysis.recovery ? stepAnalysis.recovery.transmissivity_m2_per_day : null,
      rec_pumping_time: stepAnalysis.recovery ? stepAnalysis.recovery.pumping_time_min : null,
      rec_equivalent: stepAnalysis.recovery ? stepAnalysis.recovery.equivalent_time : null,
      B: stepAnalysis.step_test ? stepAnalysis.step_test.aquifer_loss_B : null,
      C: stepAnalysis.step_test ? stepAnalysis.step_test.well_loss_C : null,
      two_point: stepAnalysis.step_test ? stepAnalysis.step_test.two_point : null,
      safe: stepRec.safe_yield_m3_per_h,
      pump_depth: stepRec.pump_installation_depth_m,
      confidence: stepRec.confidence,
      confidence_reasons: stepRec.confidence_reasons.slice(),
      pump_depth_basis: stepRec.pump_depth_basis,
      specific_capacity_basis: stepRec.specific_capacity_basis,
      flags: stepAnalysis.flags.map((f) => [f.level, f.code]),
      type_text: C.testTypeText(stepQ.test_type),
      step_numbers: stepAnalysis.step_test
        ? stepAnalysis.step_test.steps.map((s) => s.step) : null,
    };

    const assessed = C.assessSample(sample);
    out.assessed = {
      verdict: assessed.verdict,
      health: assessed.health_exceedances.map((r) => r.parameter),
      wqi: assessed.wqi && assessed.wqi.value,
      corros: assessed.corrosivity.classification,
      corros_verdict: assessed.corrosivity.verdict,
      corros_materials: assessed.corrosivity.materials_note,
      national: assessed.national_exceedances.map((r) => r.parameter),
      ionic: assessed.ionic && assessed.ionic.error_percent,
    };

    const design = C.designBorehole({
      log: log, staticWaterLevelM: test.static_water_level_m, pumpIntakeM: 52,
    });
    out.design = {
      depth: design.total_depth_m, screens: design.screens.map((s) => [s.top_m, s.bottom_m]),
      gravel: design.gravel_pack, screen_len: design.total_screen_length_m,
      // workstream 4: the log's own words decide the design
      backfill: design.backfill,
      annular_fill: design.annular_fill,
      annulus_mm: design.annulus_mm,
      bore_in: design.borehole_diameter_in,
      as_built: design.as_built,
      construction_note: design.construction_note,
      pump_intake: design.pump_intake_m,
      basis: design.design_basis.slice(),
      flags: design.flags.map((f) => [f.level, f.code]),
      summary_rows: C.designSummaryRows(design).map((r) => [r[0], r[1]]),
      gravel_interval: C.inputsFromDesign(design).gravel_interval_m,
      grout: log.grouting_depth_m,
      installed_screens: log.installed_screens_m.map((s) => [s[0], s[1]]),
      bands: C.lithologyBands(log.intervals).map((b) => [b.top_m, b.bottom_m, b.label]),
      // the seal the drawing shows is the seal the BoQ prices
      seal: design.sanitary_seal,
      cement_bags: C.inputsFromDesign(design).cement_bags,
    };

    const manual = C.resolveCostingInputs(C.costingInputs({ total_depth_m: 60.0, sanitary_seal_m: 30.0 }));
    out.costing_manual = {
      cement_bags: manual.inputs.cement_bags,
      seal_note: manual.assumptions.find((n) => n.indexOf('grout seal') >= 0),
    };

    // The cost summary table a contract is signed on, with and without VAT.
    const costInputs = C.resolveCostingInputs(
      C.costingInputs({ total_depth_m: 60.0 })).inputs;
    out.cost_summary = {
      no_vat: C.costSummaryRows(C.estimateBoreholeCost(costInputs)),
      vat: C.costSummaryRows(
        C.estimateBoreholeCost(costInputs, null, { vatPercent: 15.0 })),
    };

    // The real bytes a Streamlit save produces, parsed by the browser's own
    // YAML reader. Both apps advertise that they read each other's projects.
    let streamlitRead = null, streamlitError = null;
    try { streamlitRead = S.parseYaml(R_STREAMLIT_YAML); }
    catch (e) { streamlitError = String(e && e.message || e); }
    out.streamlit_project_file = {
      error: streamlitError,
      summary: streamlitRead ? streamlitRead.summary : null,
      keys: streamlitRead ? Object.keys(streamlitRead).sort() : null,
    };

    const items = C.loadChecklists();
    const migrated = {};
    const prefixed = C.migrateChecklistResponses({
      'procurement-01': 'chk_procurement-01', 'drilling-03': 'rmk_drilling-03',
      [items[10].item_id]: 'chk_' + items[10].item_id, 'nowhere-99': 'chk_nowhere-99',
    }, items);
    // the Python keys carry a widget prefix; the browser keys the item alone
    Object.keys(prefixed).forEach((k) => { migrated[prefixed[k].slice(0, 4) + k] = prefixed[k]; });
    out.checklists = {
      ids: items.map((i) => [i.item_id, i.legacy_id, i.checklist, i.section, i.critical,
        i.photo_required]),
      legacy: C.legacyItemIds(items),
      migrated: migrated,
    };

    const inverted = C.invertSounding(C.readVesSheets(vesSheets, '')[0]);
    out.inversion = {
      rho: inverted.model.resistivities, h: inverted.model.thicknesses,
      err: inverted.fit_error_percent,
    };

    // the Depth Spine payload: the workspace draws, this decides
    const spine = C.buildSpineView({
      name: 'Dr Timbo', log, analysis, assessment: assessed,
    });
    const spineEdited = C.buildSpineView({
      name: 'Dr Timbo', log, analysis, assessment: assessed,
    }, [[18.0, 30.0]]);
    out.spine = {
      total_depth: spine.section.totalDepth,
      domain: spine.section.domain,
      // the rock each row is logged as, and the bands the drawing draws
      lithology: spine.section.lithology.map((u) => [u.top, u.base, u.aquifer, u.class]),
      bands: spine.section.bands.map((b) => [b.top, b.base, b.class, b.colour]),
      strikes: spine.section.waterStrikes,
      segments: spine.section.segments.map((s) => [s.kind, s.top, s.base]),
      levels: spine.section.levels,
      screen_limits: spine.section.screenLimits,
      screens: spine.design.screens.map((s) => [s.top, s.base]),
      total_screen_m: spine.design.totalScreenM,
      screen_share: spine.design.screenShare,
      yield_safe: spine.design.yield.safeYieldM3PerH ?? null,
      yield_range: spine.design.yield.rangeText ?? null,
      yield_pump_depth: spine.design.yield.pumpDepthM ?? null,
      methods: (spine.design.yield.methods || []).map((m) => [m.label, m.transmissivity]),
      design_flags: spine.design.flags.map((f) => [f.level, f.code]),
      cost_direct: spine.costing.directCost,
      cost_total: spine.costing.totalCost,
      cost_price: spine.costing.price,
      cost_per_metre: spine.costing.costPerMetre,
      by_stage: spine.costing.byStage.map((r) => [r.label, r.amount, r.share]),
      quantity_basis: spine.costing.quantityBasis,
      quality_verdict: spine.quality.verdict,
      quality_health: spine.quality.healthExceedances,
      quality_aesthetic: spine.quality.aestheticExceedances,
      quality_ratios: spine.quality.rows.map(
        (r) => [r.parameter, r.ratio, r.limitName, r.limitKind]),
      piper_percent: spine.quality.piper.percent,
      edited_screens: spineEdited.design.screens.map((s) => [s.top, s.base]),
      edited_cost_direct: spineEdited.costing.directCost,
      edited: spineEdited.edited,
      sign_off: spine.signOff,
      verdict_choices: spine.quality.verdictChoices,
    };

    // what is signed there, and what each report prints of it
    const signed = SIGN_OFF.decisions;
    const signedFigures = { analysis, assessment: assessed, estimate: SIGN_OFF.estimate,
      design: C.designBorehole({ log, rules: C.defaultConfig().design }) };
    const signedLines = (report, decisions) => {
      const lines = C.signOffLines(report, decisions, signedFigures);
      return [lines.rows, lines.notes];
    };
    out.sign_off = {
      lines: Object.fromEntries(Object.keys(SIGN_OFF.lines)
        .map((report) => [report, signedLines(report, signed)])),
      nothing_signed: signedLines('handover', null),
      gone: Object.fromEntries(Object.keys(SIGN_OFF.gone).map((report) => {
        const lines = C.signOffLines(report, SIGN_OFF.of_other_parts, { analysis });
        return [report, [lines.rows, lines.notes]];
      })),
      to_sign: Object.fromEntries(Object.keys(SIGN_OFF.to_sign)
        .map((stage) => [stage, C.toSign(stage, signedFigures)])),
      other_parts: Object.fromEntries(Object.keys(SIGN_OFF.other_parts)
        .map((report) => [report, signedLines(report, SIGN_OFF.of_other_parts)])),
      verdicts: Object.fromEntries(Object.keys(SIGN_OFF.verdicts)
        .map((state) => [state, C.recommendation('quality', { assessment: { verdict_state: state } })])),
      no_figures: ['design', 'quality', 'costing'].map((stage) => C.recommendation(stage, {})),
      kept: SIGN_OFF.held.map(([stage, record]) => C.cleanDecision(stage, record)),
      certificate: SIGN_OFF.contract.kept_and_present.map(([kept, present]) => {
        const { sum_usd, bill } = SIGN_OFF.contract;
        const contract = { bill, lines: [{ quantity: 1, rate_usd: sum_usd }] };
        const lines = C.signOffLines('procurement',
          { costing: C.contractDecision(kept, present, contract) }, { contract });
        return [lines.rows, lines.notes];
      }),
    };

    // priced with the Costing page's settings, the ones the reference used
    const money = SPINE_SETTINGS;
    const spineCosted = C.buildSpineView({
      name: 'Dr Timbo', log, analysis, assessment: assessed,
      mobilisationDistanceKm: money.mobilisation_km,
      costing: {
        rates: C.loadRates().map((r) => (r.code === money.rate[0]
          ? C.rateWithLikely(r, money.rate[1]) : r)),
        overheadsPercent: money.overheads, marginPercent: money.margin,
        contingencyPercent: money.contingency, vatPercent: money.vat,
        exchangeRate: money.exchange, overburdenM: money.overburden,
        wqSamples: money.wq_samples, handpumps: money.handpumps,
        developmentHours: money.development_hours,
        testPumpingHours: money.test_pumping_hours,
      },
    });
    out.spine_costed = {
      money: Object.fromEntries(['directCost', 'overheads', 'totalCost', 'margin',
        'price', 'vat', 'costPerMetre', 'overheadsPercent', 'marginPercent',
        'contingencyPercent', 'vatPercent', 'exchangeRate']
        .map((key) => [key, spineCosted.costing[key]])),
      quantity_basis: spineCosted.costing.quantityBasis,
      items: spineCosted.costing.items.map((i) => [i.code, i.quantity, i.unitCost, i.amount]),
    };

    // the portfolio view, over the same summaries the reference uses
    const summaries = [
      { community: 'Rokel', district: 'Port Loko', easting: 235000.0,
        northing: 963000.0, status: 'sited' },
      { community: 'Dr. Timbo', district: 'Western Area Rural',
        easting: 778000.0, northing: 946000.0, utm_zone: 28,
        status: 'Completed - successful', total_depth_m: 45.0,
        safe_yield_m3_per_h: 2.34, water_verdict: 'pass',
        verdict_schema: 2, cost_per_meter_usd: 133.0 },
      { community: 'Kuntoloh', district: 'Western Area Rural',
        status: 'Completed - dry', total_depth_m: 52.0,
        water_verdict: 'aesthetic', cost_per_meter_usd: 151.0 },
    ];
    // the drill-target scorecard, over the real Rokel soundings
    const rokelSoundings = C.readVesSheets(vesSheets, 'rokel_ves.xlsx');
    const rokelInversions = rokelSoundings.map((s) => C.invertSounding(s));
    out.rokel_stops = rokelInversions.map((r) => [r.model.sounding_id, r.converged, r.stopped]);
    const rokelInterps = rokelSoundings.map((s, k) =>
      C.interpretModel(s, rokelInversions[k].model));
    out.siting = C.assessSiting(rokelInterps).map((r) => ({
      id: r.sounding_id, rank: r.rank, suitability: r.suitability,
      grade: r.grade, components: r.components, rationale: r.rationale,
    }));
    // the interpretation itself and the preference table printed from it
    out.interpretations = rokelInterps.map((i) => ({
      id: i.sounding_id, water_zones: i.water_zones,
      max_drilling_depth_m: i.max_drilling_depth_m,
      investigation_depth_m: i.investigation_depth_m,
      max_spacing_m: i.max_spacing_m,
      basement_not_resolved: i.basement_not_resolved,
      confidence: i.confidence, fit_quality: i.fit_quality,
      flags: i.flags.map((f) => [f.level, f.code, f.message]),
      narrative: i.narrative,
    }));
    out.preference = C.drillingPreferenceTable(rokelInterps);
    // the depth each figure of a Rokel model is drawn to, as its caption says
    out.rokel_drawn_depth = rokelInterps.map(
      (i) => C.drawnDepthText(i.model, i.investigation_depth_m));

    // The interpretation and report prose over the cases make_reference.py
    // builds as VES_CASES, VES_SHEETS and MODELS_TRIED_CASES: a zone past the
    // depth of investigation, one wholly below it, a margin cut back to it, a
    // dropped last reading, poorly resolved boundaries, resistive covers over
    // conductive ground, a 1 m zone on half metres, a sounding too short for
    // the vadose allowance, a near-tie, an exact tie, two sheets with one
    // sounding number, a Wenner sheet with an MN column, a resistance sheet
    // with rows K cannot convert, a resistivity headed as a resistance and a
    // repeat with no MN recorded. The inputs are written out twice on
    // purpose; they are the contract.
    const SPACINGS = [1, 2, 5, 10, 20, 40, 80];
    const caseInterp = (sid, rho, h, err, hFactor, ab2, rhoApp) => {
      const spacing = ab2 || SPACINGS;
      const extra = { fit_error_percent: err, sounding_id: sid };
      if (hFactor) extra.h_uncertainty_factor = hFactor;
      const sounding = { site: {}, sounding_id: sid, ab2: spacing,
        mn: spacing.map(() => NaN), rho_app: rhoApp || spacing.map(() => 100),
        array_type: 'schlumberger', flags: [] };
      return C.interpretModel(sounding, C.layeredModel(rho, h, extra));
    };
    const vesCases = [
      ['zone past doi', [1000, 100, 5000], [5, 60], 8.0, null, null, null],
      ['zone below doi', [1000, 1500, 100, 5000], [10, 40, 20], 6.0, null,
        [1, 2, 5, 10, 20, 40, 60], null],
      ['margin past doi', [1000, 100, 5000], [5, 33], 5.0, null, null, null],
      ['last reading dropped', [1000, 100], [8], 5.0, null, null,
        [300, 250, 200, 150, 120, 110, 0]],
      ['poorly resolved', [1100, 1600, 47], [1.0, 7.0], 13.3, [3.7, 1.4], null, null],
      ['two poorly resolved', [1100, 1600, 300, 47], [1, 2, 7], 5.0, [3.7, 2.5, 1.1],
        null, null],
      ['thin resistive at 2.5', [1000, 5000, 100], [2.5, 3], 5.0, null, null, null],
      ['cover over a water zone', [300, 5000, 60, 8000], [0.8, 2, 20], 2.0, null, null, null],
      ['cover over clay', [300, 5000, 10, 8000], [0.8, 2, 20], 2.0, null, null, null],
      ['cover over a conductive half-space', [1100, 5000, 47], [1.0, 7.0], 5.0, null, null,
        null],
      ['two covers', [300, 5000, 60, 4000, 60, 8000], [0.8, 2, 5, 2, 10], 2.0, null, null,
        null],
      ['basement over compact rock', [300, 5000, 1500, 8000], [0.8, 2, 20], 2.0, null, null,
        null],
      ['half-metre zone', [500, 100, 5000], [3.5, 1.0], 2.0, null, null, null],
      ['short sounding', [400, 90, 3000], [0.6, 8.0], 2.0, null, [1, 1.5, 2, 3, 4, 5], null],
    ];
    const cases = {};
    vesCases.forEach(([name, rho, h, err, hFactor, ab2, rhoApp]) => {
      const i = caseInterp(name, rho, h, err, hFactor, ab2, rhoApp);
      const suit = C.assessSiting([i])[0];
      cases[name] = {
        water_zones: i.water_zones, depth_to_basement_m: i.depth_to_basement_m,
        investigation_depth_m: i.investigation_depth_m,
        max_drilling_depth_m: i.max_drilling_depth_m,
        basement_not_resolved: i.basement_not_resolved,
        drilling_depth_capped: i.drilling_depth_capped,
        drilling_depth_text: C.drillingDepthText(i),
        flags: i.flags.map((f) => [f.level, f.code, f.message]),
        narrative: i.narrative, suitability: suit.suitability, rationale: suit.rationale,
      };
    });
    const ranking = (interps) => {
      const suit = C.assessSiting(interps);
      return {
        tie: C.rankingTie(suit), verdict: C.suitabilityVerdict(suit),
        preference: C.drillingPreferenceTable(interps).map((r) =>
          [r['VES Point'], r.Ranking, r['Possible Water Zones (m)']]),
      };
    };
    const vesSheet = (number, array, header, rows) => [
      ['VES FIELD DATA', null, null, null],
      ['Client', 'Ref Client', 'Community', 'Refville'],
      ['Project', 'Geophysical Survey', 'Sounding Number', number],
      ['District', 'Bo', 'Date', '1 Jan 2020'],
      ['Array', array, 'Instrument', 'ABEM'],
      [null, null, null, null],
      header,
    ].concat(rows.map((r, k) => [k + 1].concat(r)));
    const withMn = ['No.', 'AB/2 (m)', 'MN (m)', 'Apparent Resistivity (ohm-m)'];
    const sheets = C.readVesSheets([
      { name: 'W', rows: vesSheet('W 1', 'Wenner', withMn, [[1.5, 1, 300], [3, 1, 280],
        [6, 1, 200], [6, 4, 190], [15, 4, 120], [30, 4, 90]]) },
      { name: 'S3', rows: vesSheet('S 3', 'Schlumberger', withMn, [[10, 1, 400],
        [20, 1, 250], [40, 1, 150], [40, 4, 148], [40, 10, 78], [60, 10, 60]]) },
      { name: 'S3 copy', rows: vesSheet('S 3', 'Schlumberger', withMn, [[10, 1, 410],
        [20, 1, 260], [40, 1, 140], [60, 10, 70]]) },
      { name: 'R', rows: vesSheet('R 1', 'Schlumberger', ['No.', 'AB/2 (m)', 'MN (m)', 'R (ohm)'],
        [[0.3, 1, 12.5], [0.5, 1, 9.0], [2, 1, 4.1], [3, 1, 1.9], [5, 1, 0.62], [10, 1, 0.18],
          [15, 1, 0.09]]) },
      { name: 'R ohm-m', rows: vesSheet('R 2', 'Schlumberger',
        ['No.', 'AB/2 (m)', 'MN (m)', 'Apparent Resistance (Ωm)'],
        [[1, 0.5, 120], [2, 0.5, 95], [3, 0.5, 80], [5, 0.5, 70], [10, 2, 90]]) },
      { name: 'no MN', rows: vesSheet('N 1', 'Schlumberger',
        ['No.', 'AB/2 (m)', 'Apparent Resistivity (ohm-m)'],
        [[1, 120], [2, 95], [3, 80], [5, 70], [10, 90], [10, 120], [15, 110], [20, 140],
          [30, 190]]) },
    ], 'x.xlsx');
    /* the fitted readings and their errors, over make_reference.py's
     * READING_CASES: a zero at an MN overlap, a repeat with no MN recorded and
     * an MN overlap */
    const readingCases = [
      [[1, 2, 3, 5, 8, 10, 10, 15, 20, 30, 40, 40, 60, 80, 100],
        [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 4, 4, 4, 4, 4, 10, 10, 10, 10],
        [300, 250, 180, 120, 90, 85, 88, 80, 90, 120, 170, 0, 260, 330, 400]],
      [[1, 2, 3, 5, 10, 10, 15, 20, 30, 40, 40, 60], new Array(12).fill(NaN),
        [120, 95, 80, 70, 90, 120, 110, 140, 190, 230, 260, 300]],
      [[1, 2, 3, 5, 10, 10, 15, 20, 30, 40, 40, 60], [1, 1, 1, 1, 1, 4, 4, 4, 4, 4, 10, 10],
        [120, 95, 80, 70, 90, 120, 110, 140, 190, 230, 260, 300]],
    ].map(([ab2, mn, rho]) => {
      const s = { sounding_id: 'R', array_type: 'schlumberger', ab2, mn, rho_app: rho, flags: [] };
      const fitted = C.inversionReadings(s);
      const errors = C.readingErrors(s, fitted.ab2, 3.0);
      return { fitted_ab2: fitted.ab2, fitted_rho: fitted.rho, sigma: errors.sigma,
        spacings: errors.spacings };
    });
    const trialCase = (trials, err) => ({ trials, fit_error_percent: err,
      model: C.layeredModel([300, 100, 150], [3, 30]) });
    const withFactor = Object.assign({}, C.defaultConfig().ves,
      { depth_of_investigation_factor: 0.4 });
    out.ves_text = {
      cases,
      near_tie: ranking([caseInterp('VES 1', [1000, 100, 5000], [5, 20], 9.0),
        caseInterp('VES 2', [1000, 100, 5000], [5, 22], 9.0)]),
      equal: ranking([caseInterp('VES 2', [1000, 100, 5000], [5, 20], 9.0),
        caseInterp('VES 1', [1000, 100, 5000], [5, 20], 9.0)]),
      clear: ranking([caseInterp('VES 1', [300, 1500], [30], 5.0),
        caseInterp('VES 2', [1000, 100, 5000], [5, 20], 5.0)]),
      same_id: ranking([caseInterp('VES 1', [300, 1500], [30], 5.0),
        caseInterp('VES 1', [1000, 100, 5000], [5, 20], 5.0)]),
      rokel_verdict: C.suitabilityVerdict(C.assessSiting(rokelInterps)),
      models_tried: rokelInversions.map((inv) => C.modelsTriedText(inv)).concat([
        trialCase([[2, 4.2], [3, 0.01]], 0.01),
        trialCase([[2, 8.0], [3, 3.5], [4, 2.0]], 3.5),
        trialCase([[2, 15.4], [3, 8.0]], 8.0),
        trialCase([[2, 15.4], [3, 13.3], [4, 13.1]], 13.3),
      ].map((inv) => C.modelsTriedText(inv))),
      poorly_resolved: rokelInversions.map((inv) => C.poorlyResolvedText(inv.model)),
      doi_text: [
        C.depthOfInvestigationText('schlumberger', 80, 40),
        C.depthOfInvestigationText('wenner', 60, 30),
        C.depthOfInvestigationText('wenner', 60, 24, withFactor),
      ],
      sheets: sheets.map((s) => [s.sounding_id, s.array_type,
        s.flags.map((f) => [f.level, f.code, f.message])]),
      sheet_readings: sheets.map((s) => [s.ab2, s.rho_app]),
      readings: readingCases,
    };

    // a siting survey with no borehole yet: the design comes from the
    // interpretation alone, which is where the degenerate zone used to put
    // 48 m of screen in an 80 m hole
    const vesOnly = C.designBorehole({ interpretation: rokelInterps[0] });
    out.ves_only_design = {
      depth: vesOnly.total_depth_m,
      screens: vesOnly.screens.map((x) => [x.top_m, x.bottom_m]),
      screen_len: vesOnly.total_screen_length_m,
      basis: vesOnly.design_basis,
    };

    out.geo = [[8.4657, -13.2317], [8.7043, -11.4084], [7.9560, -11.7400]]
      .map(([lat, lon]) => {
        const utm = C.geographicToUtm(lat, lon);
        return { lat, lon, easting: utm.easting, northing: utm.northing, zone: utm.zone };
      });

    out.distance = [
      [[8.50, -12.01], [8.50, -11.99]],
      [[8.4657, -13.2317], [7.9647, -11.7383]],
      [[8.0, -12.0], [8.0, -12.0]],
    ].map(([a, b]) => ({
      a, b, metres: C.geodesicDistanceM(a[0], a[1], b[0], b[1]),
    }));

    out.statuses = {};
    ['Successful', 'Completed - dry', 'incomplete', 'not completed',
      'unproductive', 'non-productive', 'low productivity', 'in progress',
      'Sited', 'visited', 'qwerty'].forEach((raw) => {
      out.statuses[raw] = C.classifyStatus({ status: raw });
    });

    out.units = [
      [5.0, 'ug/L', 'mg/L'], [5.0, 'ppb', 'mg/L'], [0.5, 'g/L', 'mg/L'],
      [0.185, 'mS/cm', 'uS/cm'], [2.0, 'CFU/mL', 'CFU/100 mL'],
      [2.0, 'L/s', 'm3/h'], [120.0, 'L/min', 'm3/h'], [2.0, 'h', 'min'],
      [5.0, 'gpm', 'm3/h'], [5.0, 'squiggles', 'mg/L'], [5.0, 'mg/L', 'NTU'],
    ].map(([value, from, to]) => ({
      value, from, to, result: C.convertUnit(value, from, to),
    }));

    const panel = [
      { parameter: 'E. coli', value: 0.0, unit: 'CFU/100 mL' },
      { parameter: 'Arsenic', value: 0.001, unit: 'mg/L' },
      { parameter: 'Fluoride', value: 0.3, unit: 'mg/L' },
      { parameter: 'Nitrate (as NO3)', value: 5.0, unit: 'mg/L' },
    ];
    const wq = (...results) => ({ site: { community: 'Ref' }, results, flags: [] });
    const verdictCases = {
      empty: wq(),
      pass: wq(...panel, { parameter: 'pH', value: 7.2, unit: 'pH units' }),
      aesthetic: wq(...panel, { parameter: 'Iron', value: 0.5, unit: 'mg/L' }),
      // Aluminium used to be this case, on a WHO health value of 0.9 mg/L
      // that WHO does not set. Total coliforms above zero is the real one.
      national_fail: wq(...panel,
        { parameter: 'Total coliforms', value: 5.0, unit: 'CFU/100 mL' }),
      // a count the laboratory saw and did not put a number to, and a
      // ">100" inside its limit: both used to read as "not measured"
      unquantified_count: wq(...panel, { parameter: 'Total coliforms',
        value: null, unit: 'CFU/100 mL', greater_than: 0 }),
      greater_than_inside_limit: wq(...panel, { parameter: 'Sulfate',
        value: null, unit: 'mg/L', greater_than: 100 }),
      health_fail: wq(...panel, { parameter: 'Arsenic', value: 0.5, unit: 'mg/L' }),
      micrograms: wq(...panel, { parameter: 'Lead', value: 5.0, unit: 'ug/L' }),
      bad_unit: wq(...panel, { parameter: 'Iron', value: 0.1, unit: 'wibbles' }),
      shallow_dl: wq(...panel, { parameter: 'Cadmium', value: null, unit: 'mg/L',
        detection_limit: 0.05, below_detection: true }),
      unknown_parameter: wq(...panel,
        { parameter: 'Glyphosate', value: 0.4, unit: 'mg/L' }),
      // the charge balance cannot be computed, and used to say nothing
      no_ionic_balance: wq({ parameter: 'Calcium', value: 40.0, unit: 'mg/L' }),
      // a detection of a determinand the table does not know, which was
      // "not measured" and left the sample safe
      unknown_detected: wq(...panel, { parameter: 'Iron bacteria', value: null,
        unit: 'per 100 mL', greater_than: 0 }),
      // a faecal pathogen, by name: "Present" and a count fail on health,
      // nothing found is the requirement met, and a method that cannot see
      // one organism cannot show there are none; a plate count in CFU is not
      // a pathogen and stays an open question
      pathogen_present: wq(...panel, { parameter: 'Salmonella', value: null,
        unit: 'per 100 mL', greater_than: 0 }),
      pathogen_counted: wq(...panel, { parameter: 'Shigella spp.', value: 3.0,
        unit: 'CFU/100 mL' }),
      pathogen_absent: wq(...panel, { parameter: 'Vibrio cholerae', value: null,
        unit: '', below_detection: true },
        { parameter: 'Salmonella typhi', value: 0.0, unit: 'CFU/100 mL' }),
      pathogen_coarse_limit: wq(...panel, { parameter: 'Cryptosporidium oocysts',
        value: null, unit: 'oocysts/10 L', detection_limit: 10.0,
        below_detection: true }),
      plate_count: wq(...panel, { parameter: 'Heterotrophic plate count',
        value: 250.0, unit: 'CFU/mL' }),
      // a national failure beside a result that could not be graded: the
      // verdict used to say the WHO health values were met
      national_fail_unresolved: wq(
        { parameter: 'E. coli', value: 0.0, unit: 'CFU/100 mL' },
        { parameter: 'Arsenic', value: null, unit: 'mg/L', detection_limit: 0.05,
          below_detection: true },
        { parameter: 'Total coliforms', value: 12.0, unit: 'CFU/100 mL' }),
      // both ions reported as nitrogen, which skipped the combined rule
      nitrogen_basis_combined: wq(...panel.slice(0, 3),
        { parameter: 'Nitrate (as N)', value: 10.0, unit: 'mg/L' },
        { parameter: 'Nitrite (as N)', value: 0.8, unit: 'mg/L' }),
      // lower bounds, on the guideline's scale and through its hierarchy
      bound_in_micrograms: wq(...panel, { parameter: 'Lead', value: null,
        unit: 'ug/L', greater_than: 5.0 }),
      bound_acceptability: wq(...panel, { parameter: 'Iron', value: null,
        unit: 'mg/L', greater_than: 1.0 }),
      bound_stricter_open: wq(...panel, { parameter: 'Copper', value: null,
        unit: 'mg/L', greater_than: 1.5 }),
      bound_inclusive: wq(...panel.slice(0, 3), { parameter: 'Nitrate (as NO3)',
        value: null, unit: 'mg/L', greater_than: 50.0, greater_than_inclusive: true }),
      bound_exclusive: wq(...panel.slice(0, 3), { parameter: 'Nitrate (as NO3)',
        value: null, unit: 'mg/L', greater_than: 50.0 }),
      unreadable: wq(...panel, { parameter: 'Lead', value: null, unit: 'mg/L',
        unreadable: 'ND (see note)' }),
      // treatment advice by table name, and pH advice by direction
      advice_by_name: wq(...panel,
        { parameter: 'Faecal coliforms', value: 5.0, unit: 'CFU/100 mL' },
        { parameter: 'Sulphate', value: 400.0, unit: 'mg/L' },
        { parameter: 'pH', value: 9.2, unit: 'pH units' }),
      low_ph: wq(...panel, { parameter: 'pH', value: 5.9, unit: 'pH units' }),
      lead: wq(...panel, { parameter: 'Lead', value: 0.05, unit: 'mg/L' }),
      // a table whose national iron value names its specification
      confirmed_national: wq(...panel, { parameter: 'Iron', value: 1.2, unit: 'mg/L' }),
    };
    /* The standards table a case is assessed against, when it is not the
     * bundled one: the rows make_reference.py writes to a CSV. */
    const confirmedRow = (parameter, unit, health, aesthetic, national, category) => ({
      parameter, unit, who_health_gv: health, who_aesthetic: aesthetic,
      sl_standard: national, sl_source: 'SLSB 2021', category, note: '',
    });
    const standardsFor = {
      confirmed_national: [
        confirmedRow('E. coli', 'CFU/100 mL', '0', '', '0', 'microbiological'),
        confirmedRow('Arsenic', 'mg/L', '0.01', '', '0.01', 'metal'),
        confirmedRow('Fluoride', 'mg/L', '1.5', '', '1.5', 'inorganic'),
        confirmedRow('Nitrate (as NO3)', 'mg/L', '50', '', '50', 'inorganic'),
        confirmedRow('Iron', 'mg/L', '', '0.3', '0.3', 'metal'),
      ],
    };
    out.verdicts = {};
    Object.keys(verdictCases).forEach((name) => {
      const a = C.assessSample(verdictCases[name], standardsFor[name]);
      out.verdicts[name] = {
        state: a.verdict_state,
        statuses: a.rows.map((r) => r.status),
        reasons: a.rows.map((r) => r.reason),
        converted: a.rows.map((r) => r.value_in_guideline_unit),
        uncertainties: a.uncertainties,
        missing_essential: a.missing_essential,
        verdict: a.verdict,
        flags: a.flags.map((f) => [f.level, f.code, f.message]),
        remarks: a.rows.map((r) => r.remark),
        values: a.rows.map((r) => C.unquantifiedText(r)),
        provisional: a.rows.map((r) => r.sl_provisional),
        recommendations: GWT.docx.qualityRecommendations(a),
      };
    });

    // what the laboratory sheet reader makes of a qualified result cell
    const cells = [
      ['E. coli', 'CFU/100 mL', 'Present', 1], ['E. coli', 'CFU/100 mL', 'TNTC', 1],
      ['Nitrate (as NO3)', 'mg/L', '>50', 0.1], ['Arsenic', 'mg/L', 'Not analysed', 0.001],
      ['Arsenic', 'mg/L', 'N/A', 0.001], ['Arsenic', 'mg/L', '-', 0.001],
      ['Arsenic', 'mg/L', null, 0.001], ['Arsenic', 'mg/L', '<0.05', 0.001],
      ['Arsenic', 'mg/L', 'ND (<0.05)', 0.001], ['Nitrate (as NO3)', 'mg/L', '>50 mg/L', null],
      ['Nitrate (as NO3)', 'mg/L', '> 50mg/l', null], ['Nitrate (as NO3)', 'mg/L', '50+', null],
      ['Nitrate (as NO3)', 'mg/L', 'above 50', null], ['Nitrate (as NO3)', 'mg/L', '≥50', null],
      ['Nitrate (as NO3)', 'mg/L', '>=50', null], ['Arsenic', 'mg/L', 'ND (<0.05 mg/L)', null],
      ['Arsenic', 'mg/L', 'ND (DL 0.05)', null], ['Arsenic', 'mg/L', 'ND, <0.05', null],
      ['Arsenic', 'mg/L', 'ND at 0.05', null], ['E. coli', 'CFU/100 mL', 'Absent/100 mL', null],
      ['E. coli', 'CFU/100 mL', 'Present in 100 mL', null],
      ['Total coliforms', 'CFU/100 mL', 'TNTC (>300)', null],
      ['Arsenic', 'mg/L', 'ND (see note)', null], ['Lead', '', '<5 ug/L', null],
      ['Lead', 'mg/L', '<5 ug/L', null], ['Lead', 'mg/L', '<5 NTU', null],
      ['Arsenic', 'mg/L', '<LOD', null], ['Arsenic', 'mg/L', '<0,05', null],
      ['Arsenic', 'mg/L', 0.004, null], ['Arsenic', 'mg/L', '0.5 ND', null],
    ];
    out.quality_cells = C.qualityFromGrid([['WATER QUALITY LABORATORY RESULTS'],
      ['Community', 'Ref'], [], [], ['Parameter', 'Unit', 'Value', 'Detection limit']]
      .concat(cells), 'cells.xlsx').results.map((r) => [r.parameter, r.value, r.unit,
      r.detection_limit, r.below_detection, r.greater_than, r.greater_than_inclusive,
      r.unreadable]);

    // the facies sentence over every branch it has
    const ions = ['Calcium', 'Magnesium', 'Sodium', 'Potassium', 'Bicarbonate',
      'Chloride', 'Sulfate'];
    const mgPerMeq = [20.04, 12.15, 22.99, 39.10, 61.02, 35.45, 48.03];
    const faciesMeq = {
      ca_hco3: [3.0, 1.0, 0.5, 0.1, 3.5, 0.7, 0.4],
      na_hco3: [0.5, 0.3, 3.0, 0.2, 3.0, 0.6, 0.4],
      mixed_hco3: [1.6, 1.0, 1.3, 0.1, 2.5, 1.2, 0.3],
      na_cl: [0.5, 0.5, 4.0, 0.0, 0.7, 4.0, 0.3],
      ca_cl: [3.0, 0.5, 0.8, 0.1, 1.0, 3.0, 0.4],
      mixed_cl: [1.5, 1.2, 1.4, 0.0, 0.8, 3.0, 0.4],
      so4: [2.0, 1.0, 1.0, 0.0, 1.0, 0.5, 2.5],
      ca_mixed_anion: [3.0, 0.5, 0.5, 0.0, 1.5, 1.3, 1.2],
      mixed: [1.5, 1.2, 1.3, 0.0, 1.5, 1.3, 1.2],
    };
    out.facies = {};
    Object.keys(faciesMeq).forEach((name) => {
      out.facies[name] = C.faciesOf(wq(...ions.map((ion, i) => ({
        parameter: ion, value: C.pyRound(faciesMeq[name][i] * mgPerMeq[i], 3),
        unit: 'mg/L',
      })))).sentence;
    });

    // the corrosivity sentence names the pH to as many decimals as it needs
    out.corrosivity_ph = {};
    [6.46, 8.54, 6.25, 6.4999, 8.46].forEach((ph) => {
      out.corrosivity_ph[String(ph)] = C.assessCorrosivity(wq(
        { parameter: 'pH', value: ph }, { parameter: 'Calcium', value: 4.0 },
        { parameter: 'Alkalinity', value: 10.0 }, { parameter: 'TDS', value: 60.0 },
      )).verdict;
    });

    // a pH outside its range is past the limit line on either side of it
    out.spine_range_ratio = {};
    [5.9, 5.4, 6.5, 7.0, 8.5, 9.5, 0.0, -1.0].forEach((ph) => {
      out.spine_range_ratio[ph.toFixed(1)] = C.spineQuality(C.assessSample(wq(
        { parameter: 'pH', value: ph }))).rows
        .filter((row) => row.parameter === 'pH')[0].ratio;
    });

    out.spine_quality = C.spineQuality(C.assessSample(wq(
      { parameter: 'Arsenic', value: 5.0, unit: 'ug/L' },
      { parameter: 'Electrical conductivity', value: 3.0, unit: 'mS/cm' },
      { parameter: 'Nitrate (as NO3)', value: 0.1, unit: 'g/L' },
      { parameter: 'Iron', value: 0.1, unit: 'wibbles' },
      { parameter: 'E. coli', value: 0.0, unit: 'CFU/100 mL' },
    ))).rows.map((row) => ({
      parameter: row.parameter, value: row.value, unit: row.unit,
      valueInGuidelineUnit: row.valueInGuidelineUnit,
      guidelineUnit: row.guidelineUnit, status: row.status,
      evaluable: row.evaluable, limitMax: row.limitMax, ratio: row.ratio,
    }));

    // the certification gate, over a project missing one thing at a time
    const located = { community: "Dr. Timbo's", district: 'Western Area Rural',
      easting: 778000.0, northing: 946000.0, utm_zone: 28 };
    const fullProject = {
      site: located, drilling_log: log, pump_analysis: analysis,
      wq_assessment: assessed, borehole_design: design,
    };
    const gateCases = {
      full: [fullProject, {}],
      empty: [{}, {}],
      no_site: [Object.assign({}, fullProject, { site: { community: 'Nowhere' } }), {}],
      // a northing 500 km short: a position, but not one in the country
      off_country: [Object.assign({}, fullProject, { site: Object.assign({}, located,
        { northing: 446000.0 }) }), {}],
      no_quality: [Object.assign({}, fullProject, { wq_assessment: null }), {}],
      overridden: [Object.assign({}, fullProject, { wq_assessment: null }), {
        water_quality_panel: { reason: 'lab result awaited', by: 'M. K.' },
        water_quality_evaluable: { reason: 'lab result awaited', by: 'M. K.' },
      }],
      // The demonstration paths, which the two engines have to read the same
      // way: a bundled file whose readings were invented, and a bundled file
      // faithfully transcribed from a real survey. Both hold the report back;
      // only the first says nothing was measured.
      synthetic_source: [Object.assign({}, fullProject, {
        sources: { wq: { sample: 'dr_timbo/dr_timbo_water_quality.xlsx' } },
      }), {}],
      bundled_source: [Object.assign({}, fullProject, {
        sources: { ves: { name: 'rokel_ves.xlsx', b64: 'x',
          sample: 'rokel/rokel_ves.xlsx' } },
      }), {}],
      // A bundled file whose measurements are real but whose blank columns
      // were filled in illustratively. Not blocking - it is a stated
      // assumption, which is the other half of the gate's output.
      reconstructed_source: [Object.assign({}, fullProject, {
        sources: { log: { sample: 'dr_timbo/dr_timbo_drilling_log.xlsx' } },
      }), {}],
      // The same synthetic workbook opened off disk by a script, with no
      // picker marker on it. Invented readings are invented whoever opened
      // the file, so this still fails.
      synthetic_by_name: [Object.assign({}, fullProject, {
        sources: { wq: { name: 'dr_timbo_water_quality.xlsx' } },
      }), {}],
      // But a faithfully transcribed example opened the same way is not a
      // demonstration: a script publishing the Rokel survey under the Rokel
      // name is reporting exactly what it says it is.
      transcribed_by_name: [Object.assign({}, fullProject, {
        sources: { ves: { name: 'rokel_ves.xlsx' } },
      }), {}],
      // An upload of the analyst's own file is not a demonstration, however
      // it is named - the check must not fire on everything with a source.
      own_upload: [Object.assign({}, fullProject, {
        sources: { log: { name: 'kambia_drilling_log.xlsx', b64: 'x' } },
      }), {}],
      // The one case an override is for: publishing the worked example
      // itself, with the reason on the cover.
      demonstration_override: [Object.assign({}, fullProject, {
        sources: { wq: { sample: 'dr_timbo/dr_timbo_water_quality.xlsx' } },
      }), { field_data: { reason: 'published as a worked example', by: 'M. K.' } }],
      // a log in feet, converted; a log the reader set part of aside; and
      // degrees in the UTM boxes, which are no position
      feet_log: [Object.assign({}, fullProject, {
        drilling_log: C.drillingFromGrid(GATE_LOGS.feet, 'case.xlsx') }), {}],
      log_set_aside: [Object.assign({}, fullProject, {
        drilling_log: C.drillingFromGrid(GATE_LOGS.set_aside, 'case.xlsx') }), {}],
      degree_site: [Object.assign({}, fullProject, { site: { community: "Dr. Timbo's",
        district: 'Western Area Rural', easting: -13.2294, northing: 8.4831 } }), {}],
    };
    out.readiness = {};
    Object.keys(gateCases).forEach((name) => {
      const [state, over] = gateCases[name];
      out.readiness[name] = {};
      ['completion', 'handover', 'quality', 'pumping'].forEach((report) => {
        const r = C.assessReadiness(state, report, over);
        out.readiness[name][report] = {
          state: r.state, summary: r.summary,
          requirements: r.requirements.map((q) => [q.key, q.state, q.detail,
            q.override_reason, q.override_by]),
          assumptions: r.assumptions,
        };
      });
    });

    // The handover works list. Both engines build it from the same records
    // and it is what an interim payment is argued from, so the two have to
    // word it identically; nothing compared them until now.
    out.handover_works = {
      full: window.GWT.docx.handoverWorks({
        log: log, design: design, analysis: analysis, assessment: assessed,
        interpretations: [],
      }),
      sited: window.GWT.docx.handoverWorks({
        log: log, design: design, analysis: analysis, assessment: assessed,
        interpretations: [{ sounding_id: 'VES 1' }],
      }),
      bare: window.GWT.docx.handoverWorks({ log: {}, design: null }),
      no_depth: window.GWT.docx.handoverWorks({
        log: { drilling_method: 'Air rotary (DTH hammer)' }, design: null,
      }),
    };

    out.qr = [];
    ["SL-WAR-8FEEVKQ-T",
      "BOREHOLE SL-WAR-8FEEVKQ-T\nDr. Timbo's (Western Area Rural)\n" +
      "8.48310 N, 13.22940 W\n62.0 m deep, 1.85 m3/h",
      "Kailahun - 10\u00b0 12' 03\" N"].forEach((text) => {
      ['L', 'M', 'Q', 'H'].forEach((ecc) => {
        [null, 0, 5].forEach((mask) => {
          const code = C.qrEncode(text, { ecc, mask });
          out.qr.push({
            text, ecc, mask, version: code.version, size: code.size,
            chosen_mask: code.mask, penalty: C.qrPenalty(code.modules),
            rows: code.modules.map((row) => row.map((c) => (c ? '1' : '0')).join('')),
          });
        });
      });
    });
    out.qr_capacity = [];
    for (let v = 1; v <= C.QR_MAX_VERSION; v++) {
      ['L', 'M', 'Q', 'H'].forEach((ecc) => {
        out.qr_capacity.push({ version: v, ecc, bytes: C.qrCapacityBytes(v, ecc) });
      });
    }

    const sites = [
      { district: 'Western Area Rural', easting: 694912.0, northing: 938150.0, utm_zone: 28 },
      { district: 'Western Area Rural', easting: 694914.0, northing: 938147.0, utm_zone: 28 },
      { district: 'Bo', easting: 790500.0, northing: 875300.0, utm_zone: 28 },
      { district: 'Kailahun', easting: 280400.0, northing: 925600.0, utm_zone: 29 },
      { district: 'Nowhere At All', easting: 694912.0, northing: 938150.0, utm_zone: 28 },
    ];
    out.asset_ids = sites.map((s) => ({
      district: s.district, easting: s.easting, northing: s.northing,
      zone: s.utm_zone, id: C.mintAssetId(s),
    }));
    const timboId = C.mintAssetId(sites[0]);
    out.asset_id_parsing = [timboId, timboId.toLowerCase(),
      timboId.replace(/0/g, 'O'), timboId.replace(/1/g, 'L'), ' ' + timboId + ' ',
      timboId.slice(0, -1) + 'Z', timboId.replace(/-/g, ''),
      'SL-WAR-XXXXXXX-9', 'not an identifier', '',
      'SL-WAR-8FEEVKQ-T', 'sl-war-8feevkq-t', 'SL-BO-C4817SW-1',
      'SL-BO-P4817SW-1', 'SL-PL-8HE2QWG-3', 'SL-PL-8HE2QWG-G'].map((typed) => {
      const v = C.validateAssetId(typed);
      return { typed, parsed: C.parseAssetId(typed), ok: v.ok, reason: v.reason };
    });
    out.check_characters = ['00000000D07A0090', '00000000D07A009000000000',
      '188166C7342065419F3A0245', 'A12425GABC1234002', 'SL-WAR-8FEEVKQ',
      'SL-BO-C4817SW', 'SL-PL-8HE2QWG', 'SL-KAI-KDH2TCG', 'SL-XX-00000ZZ'].map((b) => ({
      body: b, iso: C.checkCharacter(b), legacy: C.legacyCheckCharacter(b),
      is_legacy: C.isLegacyAssetId(b + '-' + C.legacyCheckCharacter(b)),
    }));
    out.degree_boxes = [[-13.2294, 8.4831], [13.2294, 8.4831], [20.5, 5.25],
      [-180.0, 90.0], [0.0, 0.0], [694912.0, 938150.0], [181.0, 8.0]].map(([e, n]) => {
      const site = { district: 'Western Area Rural', easting: e, northing: n };
      let minted;
      try { minted = C.mintAssetId(site); } catch (err) { minted = 'refused: ' + err.message; }
      const gate = C.assessReadiness({ site: site, sources: {} }, 'placard', {});
      const located = gate.requirements.filter((q) => q.key === 'site_located')[0];
      return { easting: e, northing: n, note: C.degreesInUtmBoxes(e, n), minted: minted,
        site_located: [located.state, located.detail] };
    });
    const streams = [
      [{ when: '2020-01-10', kind: 'commissioned', by: 'M. Kolleh' },
        { when: '2023-04-02', kind: 'failure', note: 'rising main parted' }],
      [{ when: '2023-04-02', kind: 'failure', note: 'rising main parted' },
        { when: '2023-05-11', kind: 'repair', note: 'new seals', by: 'A. Bangura',
          photo: 'data:image/jpeg;base64,AAAA' },
        { when: 'not written down', kind: 'inspection' },
        { when: '2099-01-01', kind: 'restored' }],
    ];
    out.asset_events = C.mergeEvents(timboId, streams[0], streams[1]);
    const registryCases = {
      silent: [],
      commissioned: streams[0].slice(0, 1),
      broken: streams[0],
      repaired: streams[0].concat([{ when: '2023-05-11', kind: 'restored' }]),
      sampled: streams[0].slice(0, 1).concat([
        { when: '2023-03-01', kind: 'water_sample' },
        { when: '2024-05-20', kind: 'inspection' }]),
      decommissioned: streams[0].slice(0, 1).concat([
        { when: '2022-08-01', kind: 'decommissioned' }]),
      merged: streams[0].concat(streams[1]),
      rebroken: streams[0].slice(0, 1).concat([
        { when: '2024-01-10', kind: 'failure', by: 'M. Kolleh' },
        { when: '2024-05-20', kind: 'failure', note: 'still broken' }]),
      collapsed: streams[0].slice(0, 1).concat([
        { when: '2023-03-01', kind: 'decommissioned', note: 'backfilled' },
        { when: '2023-03-01', kind: 'failure', note: 'hole collapsed' }]),
      pulled: streams[0].slice(0, 1).concat([
        { when: '2023-03-01', kind: 'repair', note: 'pump pulled for reuse' },
        { when: '2023-03-01', kind: 'decommissioned', note: 'dry' }]),
      after_decommissioning: streams[0].slice(0, 1).concat([
        { when: '2022-08-01', kind: 'decommissioned' },
        { when: '2023-01-05', kind: 'repair', note: 'new seals' },
        { when: '2023-02-01', kind: 'restored' }]),
      recommissioned: streams[0].slice(0, 1).concat([
        { when: '2022-08-01', kind: 'decommissioned' },
        { when: '2023-01-05', kind: 'repair' },
        { when: '2023-06-01', kind: 'commissioned', by: 'A. Bangura' }]),
      decommissioned_twice: streams[0].slice(0, 1).concat([
        { when: '2022-08-01', kind: 'decommissioned', note: 'collapsed' },
        { when: '2023-01-05', kind: 'decommissioned', note: 'backfilled' }]),
      /* reports from the plate and by SMS (PLAN.md step 7.1) */
      reported: streams[0].concat([
        { when: '2023-05-01', kind: 'reported_working', by: 'SMS from +232' },
        { when: '2023-06-01', kind: 'failure' },
        { when: '2023-07-01', kind: 'reported_slow' },
        { when: '2023-08-01', kind: 'quality_complaint', photo: 'data:image/jpeg;base64,AAAA',
          photo_provenance: { format: 1, sha256: 'ab'.repeat(32) } }]),
    };
    const today = '2024-06-01';
    const assets = {};
    Object.keys(registryCases).forEach((name) => {
      assets[name] = {
        asset_id: timboId, community: "Dr. Timbo's",
        district: 'Western Area Rural', easting: 694912.0, northing: 938150.0,
        utm_zone: 28, total_depth_m: 62.0, safe_yield_m3_per_h: 1.85,
        pump_type: 'India Mark II', installed_by: 'WiNGiN',
        events: registryCases[name],
      };
    });
    out.asset_state = {};
    Object.keys(assets).forEach((name) => {
      const st = C.assetState(assets[name], today);
      out.asset_state[name] = {
        function: st.function, label: st.label, since: st.since,
        detail: st.detail, last_inspection: st.last_inspection,
        last_sample: st.last_sample, last_routine_inspection: st.last_routine_inspection,
        commissioned: st.commissioned,
        days_out_of_service: st.days_out_of_service,
        due: st.due.map((d) => ({ key: d.key, title: d.title, state: d.state,
          due_on: d.due_on, detail: d.detail, months: d.months, basis: d.basis })),
        undated_events: st.undated_events,
      };
    });
    out.asset_placard = C.placardLines(assets.commissioned,
      C.assetState(assets.commissioned, today));
    out.asset_qr_payload = C.qrPayload(assets.commissioned);
    out.asset_qr_link = C.qrPayload(assets.commissioned, 'https://water.example.org/toolkit/');
    out.registry_rows = C.registryRows(Object.keys(assets).map((k) => assets[k]), today);
    out.registry_stats = C.registryStats(Object.keys(assets).map((k) => assets[k]), today);
    out.asset_months = [['2023-08-31', 6], ['2023-12-31', 2], ['2020-02-29', 12],
      ['2023-01-31', 1], ['2023-03-30', 11], ['2024-02-29', 12], ['0024-08-31', 6]]
      .map(([from, months]) => ({ from, months, due: C.addMonths(from, months) }));

    out.seasonal_dates = ['10/05/2018', '25/04/2018', '04/25/2018', '2018-09-14',
      '14 Sept 2018', 'September 2018', 'during the rains', '05/2018', '',
      '31/13/2018', '2018/09/14'].map((text) => {
      const read = C.monthOf(text);
      return { text, month: read.month, note: read.note };
    });
    out.seasonal = {};
    [['august', 8, null], ['may', 5, null], ['september', 9, null],
      ['unknown', null, null], ['wide', 8, 4.5], ['zero', 8, 0.0]]
      .forEach(([label, month, band]) => {
        const r = C.seasonalYield(analysis, null,
          { month, annualRangeM: band });
        out.seasonal[label] = {
          month: r.month, season: r.season, month_note: r.month_note,
          annual_range_m: r.annual_range_m, range_source: r.range_source,
          pending_reason: r.pending_reason,
          design_yield_m3_per_h: r.design_yield_m3_per_h,
          pump_installation_depth_m: r.pump_installation_depth_m,
          dry_season_loss_percent: r.dry_season_loss_percent,
          summary: r.summary,
          scenarios: r.scenarios.map((s) => ({
            key: s.key, title: s.title, decline_m: s.decline_m,
            static_water_level_m: s.static_water_level_m,
            available_drawdown_m: s.available_drawdown_m,
            safe_yield_m3_per_h: s.safe_yield_m3_per_h,
            pump_installation_depth_m: s.pump_installation_depth_m,
            note: s.note,
          })),
        };
      });

    out.wpdx_fields = [['2019-04-02T00:00:00', '12'], ['02/04/2019', 'yes'],
      ['2019', '6 months'], ['', ''], ['not a date', 'seasonal'],
      ['1899-01-01', '14'], ['survey 2024 round 2', 'no']]
      .map(([date, months]) => {
        const [point] = C.parseWpdxRecords([{ lat_deg: 8, lon_deg: -13,
          report_date: date, months_year: months }]);
        return { date, year: point.report_year, months_text: months,
          months: point.months_per_year };
      });
    {
      /* the reader on rows both read alike: make_reference.py's
       * WPDX_READER_ROWS */
      const skipped = [];
      const read = C.parseWpdxRecords(WPDX_ROWS, skipped);
      out.wpdx_reader = {
        points: read.map((p) => [p.row_id, p.lat, p.lon, p.installed]),
        flags: skipped.map((f) => [f.level, f.code, f.message]),
      };
    }
    out.growth_rate = C.intercensalGrowthRate();
    const wp = (functional, year, months) => C.parseWpdxRecords([{
      lat_deg: 8, lon_deg: -13, status_clean: functional ? 'Functional' : 'Non-Functional',
      status_id: functional ? 'Yes' : 'No', water_source_clean: 'Borehole',
      water_tech_clean: 'Hand Pump',
      report_date: year === null ? '' : String(year),
      months_year: months === null ? '' : String(months),
    }])[0];
    const planningPopulation = {
      Bo: 575478.0, Kono: 506100.0, Pujehun: 346461.0, Falaba: 202566.0,
      'Western Area Urban': 1055964.0,
    };
    const planningPoints = {
      Bo: [wp(true, 2024, 12), wp(true, 2010, null), wp(false, 2024, 12)],
      Kono: [wp(true, null, null), wp(true, 2003, 6)],
      Pujehun: [wp(false, 2020, null)],
      'Western Area Urban': [wp(true, 2025, 12), wp(true, 2025, null),
        wp(true, 2019, 4)],
    };
    out.planning = {};
    [['census', 2015, null, null], ['today', 2026, null, null],
      ['slow', 2026, 0.015, null],
      ['districts', 2026, null, { 'Western Area Urban': 0.06, Pujehun: 0.01 }],
      ['before the surveys', 2018, null, null]]
      .forEach(([label, year, rate, rates]) => {
        const r = C.planningRows(planningPopulation, planningPoints,
          { asOfYear: year, rate, rates });
        out.planning[label] = {
          projection: r.projection,
          stats: C.planningStats(r.rows, r.projection),
          rows: r.rows,
        };
      });

    const procContract = (terms) => Object.assign({
      ref: 'WSD/2024/017', contractor: 'WiNGiN', client: 'District Council',
      date: '2024-02-01', retention_percent: 10, retention_cap_percent: 5,
      advance_percent: 0,
      lines: [
        { code: 'MOB', item: 'Mobilisation', unit: 'sum', quantity: 1, rate_usd: 3000 },
        { code: 'DRL-OB', item: 'Drilling, overburden', unit: 'm', quantity: 20, rate_usd: 45 },
        { code: 'DRL-RK', item: 'Drilling, rock', unit: 'm', quantity: 25, rate_usd: 80 },
        { code: 'CAS', item: 'uPVC casing', unit: 'm', quantity: 45, rate_usd: 22 },
      ],
    }, terms || {});
    const m = (code, quantity) => ({ code, quantity });
    const vo = (ref, code, delta, rate, reason, by, item, unit) => ({
      ref, date: '2024-03-04', code, quantity_delta: delta,
      rate_usd: rate === undefined ? null : rate, reason: reason || '',
      authorised_by: by || '', item: item || '', unit: unit || '',
    });
    const procCases = {
      clean: [procContract(), [m('MOB', 1)], [], 1, 0],
      overmeasured: [procContract(), [m('MOB', 1), m('DRL-RK', 42)], [], 1, 0],
      varied: [procContract(), [m('MOB', 1), m('DRL-RK', 42)],
        [vo('VO-1', 'DRL-RK', 17, null, 'deeper water', 'M. Kolleh')], 2, 1500],
      unsigned: [procContract(), [m('GRAVEL', 12)],
        [vo('VO-2', 'CAS', 5)], 1, 0],
      new_item: [procContract(), [m('GRAVEL', 12)],
        [vo('VO-3', 'GRAVEL', 12, null, 'gravel pack', 'M. K.', 'Gravel pack', 'm3')],
        1, 0],
      advance: [procContract({ advance_percent: 20, retention_percent: 5 }),
        [m('MOB', 1), m('DRL-OB', 20), m('DRL-RK', 25), m('CAS', 45)], [], 1, 0],
      overpaid: [procContract({ retention_percent: 0 }), [m('MOB', 1)], [], 2, 5000],
      negatives: [procContract(), [m('CAS', -10)], [], 3, -5],
      repriced: [procContract(), [m('MOB', 1), m('CAS', 45)],
        [vo('VO-4', 'CAS', 0, 26, 'supplier price', 'Engineer')], 1, 0],
      over_omitted: [procContract(), [m('CAS', 10)],
        [vo('VO-5', 'CAS', -60, null, 'redesign', 'Engineer')], 1, 0],
      duplicate: [{ ref: 'DUP', contractor: '', client: '', date: '',
        retention_percent: 10, retention_cap_percent: 5, advance_percent: 0,
        lines: [
          { code: 'CAS', item: 'uPVC casing 6 in', unit: 'm', quantity: 10, rate_usd: 22 },
          { code: 'CAS', item: 'uPVC casing 4 in', unit: 'm', quantity: 10, rate_usd: 22 },
        ] }, [m('CAS', 10)], [], 1, 0],
    };
    out.procurement = {};
    Object.keys(procCases).forEach((label) => {
      const [ct, ms, vs, no, prev] = procCases[label];
      const cert = C.certify(ct, ms, { number: no, date: '2024-04-01',
        variations: vs, previouslyCertifiedUsd: prev });
      out.procurement[label] = {
        certificate: cert,
        summary_rows: C.contractSummaryRows(ct, cert),
      };
    });

    out.rounding = [[0.15, 1], [14.05, 1], [2.675, 2], [0.5, 0], [1.5, 0],
      [2.5, 0], [-0.15, 1], [2.34, 2], [2.345, 2], [0.125, 2], [-2.5, 0],
      [45.05, 1], [150.5, 0]]
      .map(([value, digits]) => ({ value, digits, rounded: C.pyRound(value, digits) }));
    out.formatting = [1e6, 1e15, 999999.6, 1e5, 1e7, 1234567, 0.0001, 0.00001,
      2.93, 0.0, 0.005, 1e-7, 5e-324, 1e-323, 1e-321, 1e-320, 1e-319, 1e-318, 1.000004e-318, -1e-320,
      3e-321].map((value) => ({ value, text: C.formatG(value) }));

    out.portfolio = {
      rows: C.portfolioRows(summaries),
      points: C.portfolioPoints(summaries).map((p) => [p.label, p.lat, p.lon, p.status]),
      stats: C.portfolioStats(summaries),
      detail: C.portfolioSiteDetail(summaries[1]),
      one_pager: C.portfolioOnePager(summaries[1]),
    };
    return out;
  }, [reference.streamlit_project_file.yaml, reference.gate_logs, reference.wpdx_reader_rows,
    reference.spine_costed.settings, reference.sign_off]);

  // The designs and logs the borehole-design review found wanting, run from
  // the specs make_reference.py wrote, so both engines see the same input.
  const cases = await page.evaluate((specs) => {
    const C = GWT.core;
    const design = specs.design.map((spec) => {
      const log = {
        site: { community: 'Case' }, total_depth_m: spec.total, drilling_method: 'DTH',
        intervals: spec.intervals.map((r) => ({ top_m: r[0], bottom_m: r[1], description: r[2],
          bit_diameter_in: r.length > 3 ? r[3] : null })),
        water_strikes_m: spec.strikes || [],
        grouting_depth_m: spec.grout === undefined ? null : spec.grout,
        installed_screens_m: spec.installed || [],
      };
      const d = C.designBorehole({
        log, staticWaterLevelM: spec.swl === undefined ? null : spec.swl,
        pumpIntakeM: spec.pump === undefined ? null : spec.pump,
        pumpIntakeFloorM: spec.floor === undefined ? null : spec.floor,
        rules: Object.assign({}, C.defaultConfig().design, spec.rules || {}),
        screensM: spec.screens || null,
      });
      return {
        rows: C.designSummaryRows(d).map((r) => [r[0], r[1]]),
        signed: C.toSign('design', { design: d }).detail,
        basis: d.design_basis.slice(),
        flags: d.flags.map((f) => [f.level, f.code, f.message]),
        pump: d.pump_intake_m,
        cement: C.inputsFromDesign(d, {}).cement_bags,
        works: GWT.docx.handoverWorks({ log, design: d }),
      };
    });
    const drilling = specs.drilling.map((grid) => {
      const log = C.drillingFromGrid(grid, 'case.xlsx');
      return {
        strikes: log.water_strikes_m,
        grout: log.grouting_depth_m,
        total: log.total_depth_m,
        screens: log.installed_screens_m,
        intervals: log.intervals.map((iv) => [iv.top_m, iv.bottom_m, iv.description,
          iv.penetration_rate_m_per_min === undefined ? null : iv.penetration_rate_m_per_min,
          iv.bit_diameter_in === undefined ? null : iv.bit_diameter_in]),
        flags: log.flags.map((f) => [f.level, f.code, f.message]),
      };
    });
    return { design, drilling };
  }, {
    design: reference.design_cases.map((c) => c.spec),
    drilling: reference.drilling_cases.map((c) => c.grid),
  });

  const R = reference;
  R.design_cases.forEach((ref, i) => {
    for (const key of ['rows', 'signed', 'basis', 'flags', 'pump', 'cement', 'works']) {
      check(`design case ${i + 1}: ${key}`,
        JSON.stringify(cases.design[i][key]) === JSON.stringify(ref[key]),
        `js ${JSON.stringify(cases.design[i][key])}\n     py ${JSON.stringify(ref[key])}`);
    }
  });
  R.drilling_cases.forEach((ref, i) => {
    for (const key of ['strikes', 'grout', 'total', 'screens', 'intervals', 'flags']) {
      check(`drilling case ${i + 1}: ${key}`,
        JSON.stringify(cases.drilling[i][key]) === JSON.stringify(ref[key]),
        `js ${JSON.stringify(cases.drilling[i][key])}\n     py ${JSON.stringify(ref[key])}`);
    }
  });
  // --- the field kit (PLAN.md step 2.5): every word, number and sheet code
  // the printed sheets and cards carry, and the symbols the sheets print ---
  const kit = await page.evaluate((ref) => {
    const C = GWT.core;
    const plans = [];
    [0.4, 30, 62.5, 250, 400].forEach((depth) => {
      ref.cases.slice(0, 2).forEach((c) => {
        plans.push(C.vesSurveyPlan(depth, C.withConfig(c.config)));
      });
    });
    const content = ref.cases.map((c) =>
      C.fieldKitContent(c.site, c.boreholes, C.withConfig(c.config)));
    return {
      content,
      parsed: ref.codes.map((text) => C.parseFieldKitPayload(text)),
      payloads: ref.names.map((pair) => C.fieldKitPayload(pair[0], pair[1])),
      minutes: Object.fromEntries(Object.keys(ref.minutes)
        .map((k) => [k, C.readingMinutes(Number(k))])),
      plans,
      symbols: content[0].sheets.map((sheet) => C.qrEncode(sheet.payload, { ecc: 'H' })
        .modules.map((row) => row.map((m) => (m ? '1' : '0')).join(''))),
    };
  }, R.field_kit);
  /* the first place two values part, or null: numbers to parity's tolerance,
   * everything else exactly */
  function parted(a, b, path) {
    if (typeof a === 'number' && typeof b === 'number') {
      return close(a, b, 1e-9) ? null : `${path}: js ${a} vs py ${b}`;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return `${path}: js ${a.length} items vs py ${b.length}`;
      for (let i = 0; i < a.length; i++) {
        const d = parted(a[i], b[i], `${path}[${i}]`);
        if (d) return d;
      }
      return null;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const keys = Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).sort();
      for (const k of keys) {
        if (!(k in a) || !(k in b)) return `${path}.${k}: in one engine only`;
        const d = parted(a[k], b[k], `${path}.${k}`);
        if (d) return d;
      }
      return null;
    }
    return a === b ? null : `${path}: js ${JSON.stringify(a)} vs py ${JSON.stringify(b)}`;
  }
  R.field_kit.content.forEach((ref, i) => {
    for (const key of Object.keys(ref)) {
      const d = parted(kit.content[i][key], ref[key], key);
      check(`field kit case ${i + 1}: ${key}`, d === null, d);
    }
  });
  for (const key of ['parsed', 'payloads', 'minutes', 'plans', 'symbols']) {
    const d = parted(kit[key], R.field_kit[key], key);
    check(`field kit: ${key}`, d === null, d);
  }
  // --- the community handover sheet (PLAN.md step 9.1): every word and number
  // the page says, for nothing loaded, for the whole of it, and for each thing
  // that changes what it says; an address the registry refuses stops both ---
  const sheet = await page.evaluate((ref) => {
    const C = GWT.core;
    return {
      results: ref.cases.map((c) => {
        try {
          return C.communitySheetContent(c.site, {
            analysis: c.analysis || null, quality: c.quality || null,
            committee: c.committee || null, assetId: c.asset_id || '',
            hoursPerDay: c.hours_per_day === undefined ? null : c.hours_per_day,
            example: !!c.example,
            config: C.withConfig({ service: { report_url: c.report_url || '' } }),
            language: c.language || '', translations: c.translations,
          });
        } catch (e) {
          return { error: e.message };
        }
      }),
      rounded: ref.amounts.map((x) => C.roundDown(x)),
    };
  }, R.community_sheet);
  R.community_sheet.results.forEach((ref, i) => {
    for (const key of Object.keys(ref)) {
      const d = parted(sheet.results[i][key], ref[key], key);
      check(`community sheet case ${i + 1}: ${key}`, d === null, d);
    }
    const extra = Object.keys(sheet.results[i]).filter((key) => !(key in ref));
    check(`community sheet case ${i + 1}: nothing the reference lacks`, extra.length === 0,
      extra.join(', '));
  });
  {
    const d = parted(sheet.rounded, R.community_sheet.rounded, 'rounded');
    check('community sheet: amounts rounded down to two figures', d === null, d);
  }
  // --- other languages (PLAN.md step 9.2): on a catalogue and translations
  // made up for the purpose, every reason a translation is refused, which are
  // offered and in what order, and what a speaker says, sentence by sentence,
  // with what it had to say in English ---
  const tongues = await page.evaluate((ref) => {
    const C = GWT.core;
    return {
      problems: ref.codes.map((code) => C.translationProblems(code, ref.held, ref.english)),
      languages: C.textLanguages(ref.held, ref.english),
      spoken: ref.codes.map((code) => {
        let say;
        try {
          say = C.speaker(code, ref.held, ref.english);
        } catch (e) {
          return { refused: e.message };
        }
        const said = ref.script.map(([kind, id, values]) => {
          try {
            return kind === 'phrase' ? say.phrase(id, values)
              : kind === 'row' ? say.row(id, values) : say.phraseTable(id);
          } catch (e) {
            return { error: true };
          }
        });
        return { language: say.language, said, fell_back: say.fellBack };
      }),
      none: { languages: C.textLanguages({}, ref.english),
        problems: C.translationProblems('zz', {}, ref.english) },
      // this build carries no translation, so it offers none
      bundled: C.textLanguages().map((l) => l.code),
    };
  }, R.text_languages);
  R.text_languages.codes.forEach((code, i) => {
    let d = parted(tongues.problems[i], R.text_languages.problems[i], 'problems');
    check(`translation ${JSON.stringify(code)}: why it is refused, or that it is not`, d === null, d);
    d = parted(tongues.spoken[i], R.text_languages.spoken[i], 'spoken');
    check(`translation ${JSON.stringify(code)}: what a speaker of it says`, d === null, d);
  });
  for (const key of ['languages', 'none']) {
    const d = parted(tongues[key], R.text_languages[key], key);
    check(`translations: ${key === 'none' ? 'nothing held, nothing offered' : 'which are offered, by name'}`,
      d === null, d);
  }
  check('translations: the build offers exactly the ones the package bundles',
    JSON.stringify(tongues.bundled) === JSON.stringify(R.text_languages.bundled),
    JSON.stringify(tongues.bundled));
  // --- signed statements (PLAN.md step 8.2): the signature check, written out
  // by hand in each engine, on the standard's own signatures and on every way
  // a key or a signature can be malformed; what a strict reader of a
  // statement and of a members' file must and must not read; where a signer
  // stands; and statements signed by Web Crypto and committed ---
  const signing = await page.evaluate((ref) => {
    const C = GWT.core;
    const orNull = (make) => { try { return make(); } catch (e) { return null; } };
    return {
      can: C.canCheckSignatures(),
      verify: ref.verify.cases.map(([key, message, signature]) => C.verifyP256(key, message, signature)),
      are: ref.keys.cases.map((key) => C.isKey(key)),
      ids: ref.keys.cases.map((key) => C.keyId(key)),
      codes: ref.keys.code_cases.map((value) => C.keyCode(value)),
      written: ref.statements.values.map((value) => orNull(() => C.statementText(value))),
      read: ref.statements.texts.map((text) => C.readStatement(text)),
      // a padded statement: whether the writer writes it, and whether the
      // reader reads the same text made by hand (reference/signing.py padded_text)
      padded: ref.statements.padded.map(([letter, count]) => [
        orNull(() => C.statementText({ says: 'x', pad: letter.repeat(count) })) !== null,
        C.readStatement('{\n  "says": "x",\n  "pad": "' + letter.repeat(count) + '"\n}\n') !== null,
      ]),
      members: ref.members.values.map((value) => orNull(() => C.membersText(value))),
      memberCodes: ref.members.values.map((value) =>
        C.membersCode(orNull(() => C.membersText(value)))),
      membersRead: ref.members.texts.map((text) => C.readMembers(text)),
      textCodes: ref.members.texts.map((text) => C.membersCode(text)),
      paddedMembers: ref.members.padded.map(([letter, count]) => {
        const byHand = ref.members.texts[0].replace('Example Water Programme', letter.repeat(count));
        const value = Object.assign({}, JSON.parse(ref.members.texts[0]),
          { organisation: letter.repeat(count) });
        return [orNull(() => C.membersText(value)) !== null, C.readMembers(byHand) !== null,
          C.membersCode(byHand) !== ''];
      }),
      standing: ref.members.standing_cases.map(([members, key, day]) =>
        C.signerStanding(members, C.keyId(key), day)),
      checks: ref.checks.cases.map(([text, members]) => {
        const said = C.checkSigned(text, members);
        return { verdict: said.verdict, statement: said.statement, key: said.key, code: said.code,
          standing: said.standing, member: said.member, file_code: said.file_code, lines: said.lines };
      }),
      signedRead: ref.checks.cases.map(([text]) => C.readSigned(text)),
    };
  }, R.signing);
  check('signing: this browser can check a signature', signing.can === true);
  R.signing.verify.results.forEach((ref, i) => {
    check(`signing: signature case ${i + 1} is ${ref ? 'accepted' : 'refused'} by both`,
      signing.verify[i] === ref, JSON.stringify(R.signing.verify.cases[i]).slice(0, 120));
  });
  for (const [mine, theirs, what] of [
    [signing.are, R.signing.keys.are, 'whether it is a key'],
    [signing.ids, R.signing.keys.ids, 'a key\'s identifier'],
    [signing.codes, R.signing.keys.codes, 'a key\'s code'],
    [signing.written, R.signing.statements.written, 'a statement, written or refused'],
    [signing.read, R.signing.statements.read, 'a statement\'s text, read or refused'],
    [signing.padded, R.signing.statements.padded_read, 'the longest text read'],
    [signing.members, R.signing.members.written, 'a members\' file, written or refused'],
    [signing.memberCodes, R.signing.members.codes, 'a members\' file\'s code'],
    [signing.membersRead, R.signing.members.read, 'a members\' file\'s text, read or refused'],
    [signing.textCodes, R.signing.members.text_codes, 'the code of a members\' file, read or not'],
    [signing.paddedMembers, R.signing.members.padded_read, 'the longest members\' file'],
    [signing.standing, R.signing.members.standing, 'where a signer stands'],
    [signing.signedRead, R.signing.checks.read, 'a signed statement\'s file, read or refused'],
  ]) {
    theirs.forEach((ref, i) => {
      const d = parted(mine[i], ref, what);
      check(`signing: ${what}, case ${i + 1}`, d === null, d);
    });
  }
  R.signing.checks.results.forEach((ref, i) => {
    const d = parted(signing.checks[i], ref, 'check');
    check(`signing: a signed statement checked, ${R.signing.checks.names[i]} (${i + 1})`,
      d === null, d);
  });
  // --- the drilling co-pilot's airlift yield (PLAN.md step 2.3): the figure,
  // the sentence the sheets print for its basis, and its warnings; a reading
  // that gives no yield is refused by both ---
  const airlift = await page.evaluate((cases) => cases.map(([method, options]) => {
    try { return GWT.core.airliftYield(method, options); } catch (e) { return null; }
  }), R.airlift.cases);
  R.airlift.results.forEach((ref, i) => {
    const d = parted(airlift[i], ref, `airlift[${i}]`);
    check(`airlift case ${i + 1}: ${R.airlift.cases[i][0]}`, d === null, d);
  });
  // --- VES ---
  check('ves: sounding count', parsed.ves.length === R.ves.length,
    `js ${parsed.ves.length} vs py ${R.ves.length}`);
  parsed.ves.forEach((s, i) => {
    const w = R.ves[i];
    if (!w) return;
    check(`ves[${i}] ${s.id}: id`, s.id === w.id, `js ${s.id} vs py ${w.id}`);
    check(`ves[${i}] ${s.id}: readings`, s.ab2.length === w.ab2.length,
      `js ${s.ab2.length} vs py ${w.ab2.length}`);
    check(`ves[${i}] ${s.id}: ab2`, s.ab2.every((v, k) => close(v, w.ab2[k])),
      JSON.stringify(s.ab2) + ' vs ' + JSON.stringify(w.ab2));
    check(`ves[${i}] ${s.id}: rho`, s.rho.every((v, k) => close(v, w.rho[k])),
      JSON.stringify(s.rho) + ' vs ' + JSON.stringify(w.rho));
    check(`ves[${i}] ${s.id}: mn`, s.mn.every((v, k) => (v === null ? w.mn[k] === null : close(v, w.mn[k]))),
      JSON.stringify(s.mn) + ' vs ' + JSON.stringify(w.mn));
    check(`ves[${i}] ${s.id}: flags`, JSON.stringify(s.flags) === JSON.stringify(w.flags),
      JSON.stringify(s.flags) + '\n     vs ' + JSON.stringify(w.flags));
    check(`ves[${i}] ${s.id}: site`,
      s.site.community === w.site.community && s.site.client === w.site.client &&
      close(s.site.easting, w.site.easting) && close(s.site.northing, w.site.northing),
      JSON.stringify(s.site) + '\n     vs ' + JSON.stringify(w.site));
  });

  // --- drilling ---
  check('drilling: total depth', close(parsed.drilling.total, R.drilling.total),
    `js ${parsed.drilling.total} vs py ${R.drilling.total}`);
  check('drilling: strikes', JSON.stringify(parsed.drilling.strikes) === JSON.stringify(R.drilling.strikes),
    JSON.stringify(parsed.drilling.strikes) + ' vs ' + JSON.stringify(R.drilling.strikes));
  check('drilling: intervals', JSON.stringify(parsed.drilling.intervals) === JSON.stringify(R.drilling.intervals),
    JSON.stringify(parsed.drilling.intervals) + '\n     vs ' + JSON.stringify(R.drilling.intervals));
  check('drilling: flags', JSON.stringify(parsed.drilling.flags) === JSON.stringify(R.drilling.flags),
    JSON.stringify(parsed.drilling.flags) + '\n     vs ' + JSON.stringify(R.drilling.flags));

  // --- water quality ---
  check('quality: sample id', parsed.quality.id === R.quality.id,
    `js ${parsed.quality.id} vs py ${R.quality.id}`);
  check('quality: results', JSON.stringify(parsed.quality.results) === JSON.stringify(R.quality.results),
    JSON.stringify(parsed.quality.results) + '\n     vs ' + JSON.stringify(R.quality.results));

  // --- pumping ---
  check('pumping: type', parsed.pumping.type === R.pumping.type,
    `js ${parsed.pumping.type} vs py ${R.pumping.type}`);
  check('pumping: swl', close(parsed.pumping.swl, R.pumping.swl),
    `js ${parsed.pumping.swl} vs py ${R.pumping.swl}`);
  check('pumping: steps', JSON.stringify(parsed.pumping.steps) === JSON.stringify(R.pumping.steps),
    JSON.stringify(parsed.pumping.steps).slice(0, 400) + '\n     vs ' + JSON.stringify(R.pumping.steps).slice(0, 400));
  check('pumping: recovery times', JSON.stringify(parsed.pumping.rec_t) === JSON.stringify(R.pumping.rec_t),
    JSON.stringify(parsed.pumping.rec_t) + '\n     vs ' + JSON.stringify(R.pumping.rec_t));
  check('pumping: flags', JSON.stringify(parsed.pumping.flags) === JSON.stringify(R.pumping.flags),
    JSON.stringify(parsed.pumping.flags) + '\n     vs ' + JSON.stringify(R.pumping.flags));

  // --- step test ---
  check('step: type', parsed.step.type === R.step.type, `js ${parsed.step.type} vs py ${R.step.type}`);
  check('step: n steps', parsed.step.nsteps === R.step.nsteps, `js ${parsed.step.nsteps} vs py ${R.step.nsteps}`);
  check('step: steps', JSON.stringify(parsed.step.steps) === JSON.stringify(R.step.steps),
    JSON.stringify(parsed.step.steps) + '\n     vs ' + JSON.stringify(R.step.steps));
  check('step: flags', JSON.stringify(parsed.step.flags) === JSON.stringify(R.step.flags),
    JSON.stringify(parsed.step.flags) + '\n     vs ' + JSON.stringify(R.step.flags));

  // --- analyses ---
  ['T', 'cj', 'rec', 'theis', 'safe', 'low', 'high', 'pump_depth'].forEach((k) => {
    check(`analysis: ${k}`, close(parsed.analysis[k], R.analysis[k], 1e-4),
      `js ${parsed.analysis[k]} vs py ${R.analysis[k]}`);
  });
  check('analysis: range text', parsed.analysis.range_text === R.analysis.range_text,
    `js "${parsed.analysis.range_text}" vs py "${R.analysis.range_text}"`);
  // what the yield is worth, and why each method was or was not adopted:
  // numbers to tolerance, everything else word for word
  const sameValue = (js, py) => {
    if (typeof py === 'number' && typeof js === 'number') return close(js, py, 1e-4);
    if (Array.isArray(py) || (py && typeof py === 'object')) {
      return JSON.stringify(js) === JSON.stringify(py);
    }
    return js === py;
  };
  const describe = (v) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v));
  ['casing_storage_min', 'rec_intercept', 'rec_intercept_fraction', 'rec_pumping_time',
    'theis_S', 'specific_capacity', 'deepest_level', 'source', 'qualifies',
    'disqualified', 'u_check', 'confidence', 'confidence_reasons', 'confidence_text',
    'specific_capacity_basis', 'pump_depth_basis', 'basis', 'type_text', 'flags',
  ].forEach((k) => {
    check(`analysis: ${k}`, sameValue(parsed.analysis[k], R.analysis[k]),
      `js ${describe(parsed.analysis[k])}\n     py ${describe(R.analysis[k])}`);
  });
  ['T', 'source', 'qualifies', 'cj', 'theis', 'rec', 'rec_pumping_time', 'rec_equivalent',
    'B', 'C', 'two_point', 'safe', 'pump_depth', 'confidence', 'confidence_reasons',
    'pump_depth_basis', 'specific_capacity_basis', 'flags', 'type_text', 'step_numbers',
  ].forEach((k) => {
    check(`step analysis: ${k}`, sameValue(parsed.step_analysis[k], R.step_analysis[k]),
      `js ${describe(parsed.step_analysis[k])}\n     py ${describe(R.step_analysis[k])}`);
  });
  check('assessment: verdict', parsed.assessed.verdict === R.assessed.verdict,
    `js "${parsed.assessed.verdict}"\n     py "${R.assessed.verdict}"`);
  check('assessment: wqi', close(parsed.assessed.wqi, R.assessed.wqi),
    `js ${parsed.assessed.wqi} vs py ${R.assessed.wqi}`);
  check('assessment: corrosivity', parsed.assessed.corros === R.assessed.corros,
    `js ${parsed.assessed.corros} vs py ${R.assessed.corros}`);
  check('assessment: corrosivity verdict',
    parsed.assessed.corros_verdict === R.assessed.corros_verdict,
    `js "${parsed.assessed.corros_verdict}"\n     py "${R.assessed.corros_verdict}"`);
  check('assessment: corrosivity materials note',
    parsed.assessed.corros_materials === R.assessed.corros_materials,
    `js "${parsed.assessed.corros_materials}"\n     py "${R.assessed.corros_materials}"`);
  check('assessment: national exceedances',
    JSON.stringify(parsed.assessed.national) === JSON.stringify(R.assessed.national),
    `js ${JSON.stringify(parsed.assessed.national)} py ${JSON.stringify(R.assessed.national)}`);
  check('design: screens', JSON.stringify(parsed.design.screens) === JSON.stringify(R.design.screens),
    JSON.stringify(parsed.design.screens) + ' vs ' + JSON.stringify(R.design.screens));
  check('design: sanitary seal', JSON.stringify(parsed.design.seal) === JSON.stringify(R.design.seal),
    JSON.stringify(parsed.design.seal) + ' vs ' + JSON.stringify(R.design.seal));
  check('design: cement for the seal', close(parsed.design.cement_bags, R.design.cement_bags),
    `js ${parsed.design.cement_bags} vs py ${R.design.cement_bags}`);
  // workstream 4: the log's own words decide the design, and every document
  // follows it word for word
  for (const [key, label] of [
    ['depth', 'total depth'], ['screen_len', 'total screen length'],
    ['annulus_mm', 'annulus per side'], ['bore_in', 'bore diameter as logged'],
    ['pump_intake', 'pump intake moved into plain casing'],
    ['gravel_interval', 'gravel priced only where it can be placed'],
    ['grout', 'grout depth from the log'],
  ]) {
    check(`design: ${label}`, close(parsed.design[key], R.design[key]),
      `js ${parsed.design[key]} vs py ${R.design[key]}`);
  }
  for (const [key, label] of [
    ['annular_fill', 'annular fill'], ['as_built', 'as built'],
    ['construction_note', 'construction note'],
  ]) {
    check(`design: ${label}`, parsed.design[key] === R.design[key],
      `js ${JSON.stringify(parsed.design[key])}\n     py ${JSON.stringify(R.design[key])}`);
  }
  for (const [key, label] of [
    ['gravel', 'annular fill interval'], ['backfill', 'backfill'],
    ['basis', 'basis sentences, word for word'], ['flags', 'flags'],
    ['summary_rows', 'summary rows, word for word'],
    ['installed_screens', 'installed screens from the log'],
    ['bands', 'lithology bands'],
  ]) {
    check(`design: ${label}`,
      JSON.stringify(parsed.design[key]) === JSON.stringify(R.design[key]),
      `js ${JSON.stringify(parsed.design[key])}\n     py ${JSON.stringify(R.design[key])}`);
  }
  check('costing: a manual estimate prices the seal it is given',
    close(parsed.costing_manual.cement_bags, R.costing_manual.cement_bags) &&
      parsed.costing_manual.seal_note === R.costing_manual.seal_note,
    JSON.stringify(parsed.costing_manual) + ' vs ' + JSON.stringify(R.costing_manual));
  check('checklists: every item id, in order',
    JSON.stringify(parsed.checklists.ids) === JSON.stringify(R.checklists.ids),
    JSON.stringify(parsed.checklists.ids.slice(0, 3)) + ' vs ' + JSON.stringify(R.checklists.ids.slice(0, 3)));
  check('checklists: the positional-to-stable map',
    JSON.stringify(parsed.checklists.legacy) === JSON.stringify(R.checklists.legacy),
    JSON.stringify(parsed.checklists.legacy).slice(0, 200) + ' vs ' + JSON.stringify(R.checklists.legacy).slice(0, 200));
  check('checklists: an old answer lands on the same question',
    JSON.stringify(Object.keys(parsed.checklists.migrated).sort()) ===
      JSON.stringify(Object.keys(R.checklists.migrated).sort()),
    JSON.stringify(parsed.checklists.migrated) + ' vs ' + JSON.stringify(R.checklists.migrated));
  check('inversion: rho', parsed.inversion.rho.every((v, i) => close(v, R.inversion.rho[i], 1e-3)),
    JSON.stringify(parsed.inversion.rho) + '\n     vs ' + JSON.stringify(R.inversion.rho));
  check('inversion: h', parsed.inversion.h.every((v, i) => close(v, R.inversion.h[i], 1e-3)),
    JSON.stringify(parsed.inversion.h) + '\n     vs ' + JSON.stringify(R.inversion.h));
  check('inversion: fit error', close(parsed.inversion.err, R.inversion.err, 1e-4),
    `js ${parsed.inversion.err} vs py ${R.inversion.err}`);

  // --- Depth Spine ---
  const spineExact = ['lithology', 'bands', 'strikes', 'segments', 'screen_limits',
    'screens', 'methods', 'design_flags', 'by_stage', 'quantity_basis',
    'quality_verdict', 'quality_health', 'quality_aesthetic', 'quality_ratios',
    'piper_percent', 'yield_range', 'edited_screens', 'edited', 'levels',
    'sign_off', 'verdict_choices'];
  for (const key of spineExact) {
    check(`spine: ${key}`,
      JSON.stringify(parsed.spine[key]) === JSON.stringify(R.spine[key]),
      `js ${JSON.stringify(parsed.spine[key])}\n     py ${JSON.stringify(R.spine[key])}`);
  }
  for (const key of ['total_depth', 'domain', 'total_screen_m', 'screen_share',
    'yield_safe', 'yield_pump_depth', 'cost_direct', 'cost_total', 'cost_price',
    'cost_per_metre', 'edited_cost_direct']) {
    check(`spine: ${key}`, close(parsed.spine[key], R.spine[key], 1e-4),
      `js ${parsed.spine[key]} vs py ${R.spine[key]}`);
  }

  // --- Drill-target suitability ---
  check('siting: same points ranked the same way',
    JSON.stringify(parsed.siting.map((s) => [s.id, s.rank, s.grade])) ===
    JSON.stringify(R.siting.map((s) => [s.id, s.rank, s.grade])),
    JSON.stringify(parsed.siting.map((s) => [s.id, s.rank, s.grade])));
  parsed.siting.forEach((s, i) => {
    check(`siting[${i}] ${s.id}: suitability`,
      close(s.suitability, R.siting[i].suitability, 1e-6),
      `js ${s.suitability} vs py ${R.siting[i].suitability}`);
    // the resistivity-fit component is a geometric mean over the inverted
    // model, so it carries the same BLAS-dependent last digits the inversion
    // does; 1e-6 relative is the tolerance the reference file itself uses
    check(`siting[${i}] ${s.id}: components`,
      Object.keys(s.components).every(
        (k) => close(s.components[k], R.siting[i].components[k], 1e-6)),
      `${JSON.stringify(s.components)}\n     ${JSON.stringify(R.siting[i].components)}`);
    check(`siting[${i}] ${s.id}: rationale`, s.rationale === R.siting[i].rationale,
      `js ${s.rationale}\n     py ${R.siting[i].rationale}`);
  });

  // --- The interpretation and the preference table ---
  parsed.interpretations.forEach((s, i) => {
    const ref = R.interpretations[i];
    check(`interpretation[${i}] ${s.id}: zones, depths and flags`,
      JSON.stringify([s.water_zones, s.max_drilling_depth_m, s.investigation_depth_m,
        s.max_spacing_m, s.basement_not_resolved, s.fit_quality, s.flags]) ===
      JSON.stringify([ref.water_zones, ref.max_drilling_depth_m, ref.investigation_depth_m,
        ref.max_spacing_m, ref.basement_not_resolved, ref.fit_quality, ref.flags]),
      `js ${JSON.stringify([s.water_zones, s.max_drilling_depth_m, s.fit_quality, s.flags])}\n     ` +
      `py ${JSON.stringify([ref.water_zones, ref.max_drilling_depth_m, ref.fit_quality, ref.flags])}`);
    check(`interpretation[${i}] ${s.id}: confidence`,
      close(s.confidence, ref.confidence, 1e-6), `js ${s.confidence} vs py ${ref.confidence}`);
    check(`interpretation[${i}] ${s.id}: narrative`, s.narrative === ref.narrative,
      `js ${s.narrative}\n     py ${ref.narrative}`);
  });
  check('preference table: the same rows, word for word',
    JSON.stringify(parsed.preference) === JSON.stringify(R.preference),
    `js ${JSON.stringify(parsed.preference)}\n     py ${JSON.stringify(R.preference)}`);

  // --- Interpretation and report prose past the Rokel pair ---
  // A reference written before this section existed fails here by name
  // rather than stopping every check after it.
  check('ves text: the reference carries the section', !!R.ves_text,
    'regenerate tests/webapp/reference.json with make_reference.py');
  const VT = R.ves_text || { cases: {} };
  Object.keys(VT.cases).forEach((name) => {
    const js = parsed.ves_text.cases[name], py = VT.cases[name];
    ['water_zones', 'depth_to_basement_m', 'investigation_depth_m',
      'max_drilling_depth_m', 'basement_not_resolved', 'drilling_depth_capped',
      'drilling_depth_text', 'flags', 'narrative', 'rationale'].forEach((key) => {
      check(`ves case ${name}: ${key}`,
        JSON.stringify(js[key]) === JSON.stringify(py[key]),
        `js ${JSON.stringify(js[key])}\n     py ${JSON.stringify(py[key])}`);
    });
    check(`ves case ${name}: suitability`, close(js.suitability, py.suitability, 1e-6),
      `js ${js.suitability} vs py ${py.suitability}`);
  });
  ['near_tie', 'equal', 'clear', 'same_id'].filter((name) => VT[name]).forEach((name) => {
    ['tie', 'verdict', 'preference'].forEach((key) => {
      const js = parsed.ves_text[name][key], py = VT[name][key];
      check(`ranking ${name}: ${key}`, JSON.stringify(js) === JSON.stringify(py),
        `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
    });
  });
  ['rokel_verdict', 'models_tried', 'poorly_resolved', 'doi_text', 'sheets']
    .filter((key) => key in VT).forEach((key) => {
      const js = parsed.ves_text[key], py = VT[key];
      check(`ves text: ${key}, word for word`, JSON.stringify(js) === JSON.stringify(py),
        `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
    });
  // what the readers read off each sheet (a resistance times K, so to 1e-12),
  // and the readings the inversion fits with their errors: the spacings
  // exactly, a merged reading (a geometric mean) and an error to 1e-12
  const allClose = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
    a.every((v, i) => close(v, b[i], 1e-12));
  (VT.sheet_readings || []).forEach((py, i) => {
    const js = parsed.ves_text.sheet_readings[i];
    check(`ves sheet ${i}: the readings read`,
      JSON.stringify(js[0]) === JSON.stringify(py[0]) && allClose(js[1], py[1]),
      `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
  });
  check('ves text: the reference carries the fitted readings', !!VT.readings,
    'regenerate tests/webapp/reference.json with make_reference.py');
  (VT.readings || []).forEach((py, i) => {
    const js = parsed.ves_text.readings[i];
    check(`ves readings ${i}: the spacings fitted and those an overlap widens`,
      JSON.stringify([js.fitted_ab2, js.spacings]) === JSON.stringify([py.fitted_ab2, py.spacings]),
      `js ${JSON.stringify([js.fitted_ab2, js.spacings])}\n     ` +
      `py ${JSON.stringify([py.fitted_ab2, py.spacings])}`);
    check(`ves readings ${i}: the readings fitted and their errors`,
      allClose(js.fitted_rho, py.fitted_rho) && allClose(js.sigma, py.sigma),
      `js ${JSON.stringify([js.fitted_rho, js.sigma])}\n     ` +
      `py ${JSON.stringify([py.fitted_rho, py.sigma])}`);
  });

  // --- Geographic -> UTM ---
  parsed.geo.forEach((g, i) => {
    check(`geo[${i}]: easting/northing/zone`,
      close(g.easting, R.geo[i].easting, 1e-9) &&
      close(g.northing, R.geo[i].northing, 1e-9) && g.zone === R.geo[i].zone,
      `js ${g.easting}, ${g.northing}, ${g.zone} vs py ${R.geo[i].easting}, ` +
      `${R.geo[i].northing}, ${R.geo[i].zone}`);
  });

  // --- Ground distance ---
  // Both engines have to agree on the same ellipsoidal answer, not merely on
  // a close one: a haversine port against a Vincenty Python would be 2.6 m
  // out on the zone-crossing pair and 89 m out over Freetown to Bo.
  parsed.distance.forEach((d, i) => {
    check(`distance[${i}]: metres`, close(d.metres, R.distance[i].metres, 1e-9),
      `js ${d.metres} vs py ${R.distance[i].metres}`);
  });

  // --- Free-text borehole status ---
  check('statuses', JSON.stringify(parsed.statuses) === JSON.stringify(R.statuses),
    `js ${JSON.stringify(parsed.statuses)}\n     py ${JSON.stringify(R.statuses)}`);

  // --- Unit conversion ---
  parsed.units.forEach((u, i) => {
    const py = R.units[i].result;
    const same = (u.result === null || py === null)
      ? u.result === py : close(u.result, py, 1e-9);
    check(`units[${i}] ${u.value} ${u.from} -> ${u.to}`, same,
      `js ${u.result} vs py ${py}`);
  });

  // --- Water quality verdict ---
  Object.keys(R.verdicts).forEach((name) => {
    const js = parsed.verdicts[name], py = R.verdicts[name];
    check(`verdict ${name}: state`, js.state === py.state,
      `js ${js.state} vs py ${py.state}`);
    for (const key of ['statuses', 'reasons', 'uncertainties',
      'missing_essential', 'verdict', 'remarks', 'values', 'provisional',
      'recommendations']) {
      check(`verdict ${name}: ${key}`,
        JSON.stringify(js[key]) === JSON.stringify(py[key]),
        `js ${JSON.stringify(js[key])}\n     py ${JSON.stringify(py[key])}`);
    }
    check(`verdict ${name}: converted`,
      js.converted.length === py.converted.length &&
      js.converted.every((v, i) => (v === null || py.converted[i] === null)
        ? v === py.converted[i] : close(v, py.converted[i], 1e-9)),
      `js ${JSON.stringify(js.converted)}\n     py ${JSON.stringify(py.converted)}`);
  });

  // --- A qualified result cell, as the laboratory sheet reader reads it ---
  // A unit or a label in the cell, and a filled detection-limit column beside
  // a detection, turned bounds into measurements and detections into
  // absences; the two readers have to read every one of them the same way.
  check('quality cells: one row per cell',
    parsed.quality_cells.length === R.quality_cells.length,
    `js ${parsed.quality_cells.length} vs py ${R.quality_cells.length}`);
  R.quality_cells.forEach((py, i) => {
    const js = parsed.quality_cells[i];
    check(`quality cell ${i} ${py[0]}`, JSON.stringify(js) === JSON.stringify(py),
      `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
  });

  // --- The facies sentence, over every branch it has ---
  Object.keys(R.facies).forEach((name) => {
    check(`facies ${name}`, parsed.facies[name] === R.facies[name],
      `js "${parsed.facies[name]}"\n     py "${R.facies[name]}"`);
  });

  // --- The corrosivity sentence names a pH that is true of the range ---
  Object.keys(R.corrosivity_ph).forEach((ph) => {
    check(`corrosivity at pH ${ph}`,
      parsed.corrosivity_ph[ph] === R.corrosivity_ph[ph],
      `js "${parsed.corrosivity_ph[ph]}"\n     py "${R.corrosivity_ph[ph]}"`);
  });

  // --- The Depth Spine priced with the Costing page's settings ---
  // The Streamlit spine had no way to take them, so the price a named person
  // signed there was the catalogue's at the default percentages.
  Object.keys(R.spine_costed.money).forEach((key) => {
    check(`spine priced as the Costing page prices: ${key}`,
      close(parsed.spine_costed.money[key], R.spine_costed.money[key], 1e-9),
      `js ${parsed.spine_costed.money[key]} vs py ${R.spine_costed.money[key]}`);
  });
  check('spine priced as the Costing page prices: quantity basis',
    Object.keys(R.spine_costed.quantity_basis).every((k) =>
      close(parsed.spine_costed.quantity_basis[k], R.spine_costed.quantity_basis[k], 1e-9)),
    `js ${JSON.stringify(parsed.spine_costed.quantity_basis)}\n     ` +
    `py ${JSON.stringify(R.spine_costed.quantity_basis)}`);
  check('spine priced as the Costing page prices: every line of the bill',
    parsed.spine_costed.items.length === R.spine_costed.items.length &&
    R.spine_costed.items.every((row, i) => parsed.spine_costed.items[i][0] === row[0] &&
      row.slice(1).every((v, j) => close(parsed.spine_costed.items[i][j + 1], v, 1e-9))),
    `js ${JSON.stringify(parsed.spine_costed.items)}\n     ` +
    `py ${JSON.stringify(R.spine_costed.items)}`);

  // --- The guideline chart's ratio against a range ---
  Object.keys(R.spine_range_ratio).forEach((ph) => {
    const js = parsed.spine_range_ratio[(Number(ph)).toFixed(1)];
    const py = R.spine_range_ratio[ph];
    check(`spine ratio at pH ${ph}`,
      py === null ? js === null : close(js, py, 1e-9), `js ${js} vs py ${py}`);
  });

  // --- The Depth Spine's guideline chart, on non-guideline units ---
  // The limit is in the guideline's unit, so the value has to be too. The
  // bundled sample reports everything in the guideline unit, which is why
  // this needed its own case.
  parsed.spine_quality.forEach((row, i) => {
    const py = R.spine_quality[i];
    check(`spine_quality[${i}] ${row.parameter}: status/evaluable`,
      row.status === py.status && row.evaluable === py.evaluable,
      `js ${row.status}/${row.evaluable} vs py ${py.status}/${py.evaluable}`);
    check(`spine_quality[${i}] ${row.parameter}: converted value and ratio`,
      close(row.valueInGuidelineUnit, py.valueInGuidelineUnit, 1e-9) &&
      close(row.ratio, py.ratio, 1e-9) &&
      row.guidelineUnit === py.guidelineUnit,
      `js ${row.valueInGuidelineUnit} ${row.guidelineUnit} ratio ${row.ratio}` +
      ` vs py ${py.valueInGuidelineUnit} ${py.guidelineUnit} ratio ${py.ratio}`);
  });

  // --- The certification gate ---
  // A report is what a borehole is handed over on, so both engines have to
  // agree on what it can stand behind, down to the sentence they give the
  // analyst.
  // --- procurement ---
  Object.keys(R.procurement).forEach((label) => {
    const js = parsed.procurement[label].certificate;
    const py = R.procurement[label].certificate;
    check(`procurement ${label}: the money`,
      ['contract_sum_usd', 'variation_usd', 'revised_sum_usd', 'gross_usd',
        'percent_complete', 'retention_usd', 'advance_recovered_usd',
        'net_certified_usd', 'previously_certified_usd', 'due_now_usd',
        'overpaid_usd', 'overmeasure_usd'].every((k) => close(js[k], py[k])) &&
      js.summary === py.summary,
      JSON.stringify(js) + '\n     vs ' + JSON.stringify(py));
    check(`procurement ${label}: the problems, word for word`,
      JSON.stringify(js.problems) === JSON.stringify(py.problems),
      JSON.stringify(js.problems) + '\n     vs ' + JSON.stringify(py.problems));
    check(`procurement ${label}: every valued line`,
      js.lines.length === py.lines.length && js.lines.every((line, i) => {
        const w = py.lines[i];
        return line.code === w.code && line.item === w.item &&
          line.unit === w.unit && line.in_contract === w.in_contract &&
          JSON.stringify(line.variation_refs) === JSON.stringify(w.variation_refs) &&
          ['rate_usd', 'contract_quantity', 'variation_quantity',
            'authorised_quantity', 'measured_quantity', 'payable_quantity',
            'overmeasure_quantity', 'contract_amount_usd',
            'authorised_amount_usd', 'payable_amount_usd',
            'overmeasure_amount_usd', 'percent_complete']
            .every((k) => close(line[k], w[k]));
      }),
      JSON.stringify(js.lines) + '\n     vs ' + JSON.stringify(py.lines));
    check(`procurement ${label}: the head of the certificate`,
      JSON.stringify(parsed.procurement[label].summary_rows) ===
        JSON.stringify(R.procurement[label].summary_rows),
      JSON.stringify(parsed.procurement[label].summary_rows) + '\n     vs ' +
      JSON.stringify(R.procurement[label].summary_rows));
  });

  // --- coverage as a planning figure ---
  parsed.wpdx_fields.forEach((js, i) => {
    const py = R.wpdx_fields[i];
    check(`planning: reading ${JSON.stringify(js.date)} / ${JSON.stringify(js.months_text)}`,
      js.year === py.year && js.months === py.months,
      JSON.stringify(js) + ' vs ' + JSON.stringify(py));
  });
  check('water points: the reader sets aside the same positions and reads the same install years',
    JSON.stringify(parsed.wpdx_reader) === JSON.stringify(R.wpdx_reader),
    JSON.stringify(parsed.wpdx_reader) + '\n     vs ' + JSON.stringify(R.wpdx_reader));
  check('planning: the growth rate is derived the same way',
    close(parsed.growth_rate, R.growth_rate),
    `${parsed.growth_rate} vs ${R.growth_rate}`);
  Object.keys(R.planning).forEach((label) => {
    const js = parsed.planning[label], py = R.planning[label];
    check(`planning ${label}: the projection`,
      js.projection.base_year === py.projection.base_year &&
      js.projection.target_year === py.projection.target_year &&
      js.projection.uniform === py.projection.uniform &&
      close(js.projection.rate, py.projection.rate) &&
      close(js.projection.factor, py.projection.factor) &&
      js.projection.note === py.projection.note,
      JSON.stringify(js.projection) + '\n     vs ' + JSON.stringify(py.projection));
    check(`planning ${label}: the headline figures`,
      Object.keys(py.stats).every((k) => (
        typeof py.stats[k] === 'number'
          ? close(js.stats[k], py.stats[k])
          : JSON.stringify(js.stats[k]) === JSON.stringify(py.stats[k]))),
      JSON.stringify(js.stats) + '\n     vs ' + JSON.stringify(py.stats));
    check(`planning ${label}: every row`,
      js.rows.length === py.rows.length && js.rows.every((row, i) => {
        const w = py.rows[i];
        return row.name === w.name && row.rank === w.rank &&
          row.water_points === w.water_points &&
          row.functional_points === w.functional_points &&
          row.recent_functional_points === w.recent_functional_points &&
          close(row.population, w.population) &&
          close(row.people_per_point, w.people_per_point) &&
          close(row.people_per_recent_point, w.people_per_recent_point) &&
          close(row.staleness_gap_percent, w.staleness_gap_percent) &&
          row.freshness.state === w.freshness.state &&
          row.freshness.detail === w.freshness.detail &&
          close(row.freshness.median_age_years, w.freshness.median_age_years) &&
          row.seasonal.detail === w.seasonal.detail &&
          row.seasonal.is_established === w.seasonal.is_established &&
          close(row.seasonal.people_per_point_low, w.seasonal.people_per_point_low) &&
          close(row.seasonal.people_per_point_high, w.seasonal.people_per_point_high);
      }),
      JSON.stringify(js.rows) + '\n     vs ' + JSON.stringify(py.rows));
  });

  // --- the seasonal yield model ---
  parsed.seasonal_dates.forEach((js, i) => {
    const py = R.seasonal_dates[i];
    check(`seasonal: reading the date ${JSON.stringify(js.text)}`,
      js.month === py.month && js.note === py.note,
      JSON.stringify(js) + '\n     vs ' + JSON.stringify(py));
  });
  Object.keys(R.seasonal).forEach((label) => {
    const js = parsed.seasonal[label], py = R.seasonal[label];
    check(`seasonal ${label}: the headline figures`,
      js.month === py.month && js.season === py.season &&
      js.month_note === py.month_note && js.range_source === py.range_source &&
      close(js.annual_range_m, py.annual_range_m) &&
      close(js.design_yield_m3_per_h, py.design_yield_m3_per_h) &&
      close(js.pump_installation_depth_m, py.pump_installation_depth_m) &&
      close(js.dry_season_loss_percent, py.dry_season_loss_percent) &&
      js.summary === py.summary,
      JSON.stringify(js) + '\n     vs ' + JSON.stringify(py));
    check(`seasonal ${label}: every scenario`,
      js.scenarios.length === py.scenarios.length &&
      js.scenarios.every((s, i) => {
        const w = py.scenarios[i];
        return s.key === w.key && s.title === w.title && s.note === w.note &&
          close(s.decline_m, w.decline_m) &&
          close(s.static_water_level_m, w.static_water_level_m) &&
          close(s.available_drawdown_m, w.available_drawdown_m) &&
          close(s.safe_yield_m3_per_h, w.safe_yield_m3_per_h) &&
          close(s.pump_installation_depth_m, w.pump_installation_depth_m);
      }),
      JSON.stringify(js.scenarios) + '\n     vs ' + JSON.stringify(py.scenarios));
  });

  // --- the QR encoder ---
  // Module for module. A symbol that is wrong in the data region still looks
  // exactly like a QR symbol, so nothing short of every module is a check.
  check('qr: same number of symbols', parsed.qr.length === R.qr.length,
    `js ${parsed.qr.length} vs py ${R.qr.length}`);
  let qrMismatched = 0, qrFirst = '';
  parsed.qr.forEach((js, i) => {
    const py = R.qr[i];
    if (!py) return;
    if (js.version !== py.version || js.size !== py.size ||
        js.chosen_mask !== py.chosen_mask || js.penalty !== py.penalty ||
        js.rows.join('') !== py.rows.join('')) {
      qrMismatched += 1;
      if (!qrFirst) {
        const row = js.rows.findIndex((r, k) => r !== py.rows[k]);
        qrFirst = `${py.ecc}/${py.mask} v${py.version} vs v${js.version}, ` +
          `mask ${js.chosen_mask} vs ${py.chosen_mask}, ` +
          `penalty ${js.penalty} vs ${py.penalty}, first differing row ${row}`;
      }
    }
  });
  check('qr: every module of every symbol matches the toolkit',
    qrMismatched === 0, `${qrMismatched} symbol(s) differ; ${qrFirst}`);
  check('qr: the capacity table matches',
    JSON.stringify(parsed.qr_capacity) === JSON.stringify(R.qr_capacity),
    JSON.stringify(parsed.qr_capacity.filter((r, i) =>
      JSON.stringify(r) !== JSON.stringify(R.qr_capacity[i]))));

  // --- the asset registry ---
  check('registry: identifiers are minted the same way',
    JSON.stringify(parsed.asset_ids) === JSON.stringify(R.asset_ids),
    JSON.stringify(parsed.asset_ids) + '\n     vs ' + JSON.stringify(R.asset_ids));
  parsed.asset_id_parsing.forEach((js, i) => {
    const py = R.asset_id_parsing[i];
    check(`registry: reading ${JSON.stringify(js.typed)}`,
      js.parsed === py.parsed && js.ok === py.ok && js.reason === py.reason,
      JSON.stringify(js) + '\n     vs ' + JSON.stringify(py));
  });
  check('registry: merging two phones gives one history',
    JSON.stringify(parsed.asset_events) === JSON.stringify(R.asset_events),
    JSON.stringify(parsed.asset_events) + '\n     vs ' + JSON.stringify(R.asset_events));
  Object.keys(R.asset_state).forEach((name) => {
    check(`registry: state of the ${name} borehole`,
      JSON.stringify(parsed.asset_state[name]) === JSON.stringify(R.asset_state[name]),
      JSON.stringify(parsed.asset_state[name]) + '\n     vs ' +
      JSON.stringify(R.asset_state[name]));
  });
  check('registry: the placard says the same thing',
    JSON.stringify(parsed.asset_placard) === JSON.stringify(R.asset_placard),
    JSON.stringify(parsed.asset_placard) + '\n     vs ' + JSON.stringify(R.asset_placard));
  check('registry: the symbol carries the same text',
    parsed.asset_qr_payload === R.asset_qr_payload,
    JSON.stringify(parsed.asset_qr_payload) + '\n     vs ' +
    JSON.stringify(R.asset_qr_payload));
  check('registry: with a report address, the symbol is the same link',
    parsed.asset_qr_link === R.asset_qr_link && R.asset_qr_link.endsWith('#/report/' +
      R.asset_ids[0].id),
    JSON.stringify(parsed.asset_qr_link) + '\n     vs ' + JSON.stringify(R.asset_qr_link));
  check('registry: the table rows match',
    JSON.stringify(parsed.registry_rows) === JSON.stringify(R.registry_rows),
    JSON.stringify(parsed.registry_rows) + '\n     vs ' + JSON.stringify(R.registry_rows));
  check('registry: the headline counts match',
    Object.keys(R.registry_stats).every((k) => (
      typeof R.registry_stats[k] === 'number'
        ? close(parsed.registry_stats[k], R.registry_stats[k])
        : parsed.registry_stats[k] === R.registry_stats[k])),
    JSON.stringify(parsed.registry_stats) + '\n     vs ' +
    JSON.stringify(R.registry_stats));
  check('registry: a due date never drifts over a short month',
    JSON.stringify(parsed.asset_months) === JSON.stringify(R.asset_months),
    JSON.stringify(parsed.asset_months) + '\n     vs ' + JSON.stringify(R.asset_months));
  check('registry: the check character is ISO 7064 MOD 37,36, and the legacy one reads',
    JSON.stringify(parsed.check_characters) === JSON.stringify(R.check_characters),
    JSON.stringify(parsed.check_characters) + '\n     vs ' +
    JSON.stringify(R.check_characters));
  parsed.degree_boxes.forEach((js, i) => {
    const py = R.degree_boxes[i];
    check(`site: degrees in the UTM boxes (${js.easting}, ${js.northing}) refused alike`,
      JSON.stringify(js) === JSON.stringify(py),
      JSON.stringify(js) + '\n     vs ' + JSON.stringify(py));
  });

  check('a Streamlit .yaml project file is readable by the browser at all',
    parsed.streamlit_project_file.error === null,
    String(parsed.streamlit_project_file.error));
  check('a Streamlit .yaml project file reads back the same summary',
    JSON.stringify(parsed.streamlit_project_file.summary) ===
    JSON.stringify(R.streamlit_project_file.summary),
    `js ${JSON.stringify(parsed.streamlit_project_file.summary)}\n     py ${
      JSON.stringify(R.streamlit_project_file.summary)}`);

  Object.keys(R.cost_summary).forEach((name) => {
    check(`cost summary ${name}: the same rows, in the same words`,
      JSON.stringify(parsed.cost_summary[name]) ===
      JSON.stringify(R.cost_summary[name]),
      `js ${JSON.stringify(parsed.cost_summary[name])}\n     py ${
        JSON.stringify(R.cost_summary[name])}`);
  });

  Object.keys(R.handover_works).forEach((name) => {
    check(`handover works ${name}: the same bullets, in the same words`,
      JSON.stringify(parsed.handover_works[name]) ===
      JSON.stringify(R.handover_works[name]),
      `js ${JSON.stringify(parsed.handover_works[name])}\n     py ${
        JSON.stringify(R.handover_works[name])}`);
  });

  Object.keys(R.readiness).forEach((name) => {
    Object.keys(R.readiness[name]).forEach((report) => {
      const js = parsed.readiness[name][report], py = R.readiness[name][report];
      check(`readiness ${name}/${report}: state`, js.state === py.state,
        `js ${js.state} vs py ${py.state}`);
      check(`readiness ${name}/${report}: summary`, js.summary === py.summary,
        `js ${js.summary}\n     py ${py.summary}`);
      check(`readiness ${name}/${report}: requirements`,
        JSON.stringify(js.requirements) === JSON.stringify(py.requirements),
        `js ${JSON.stringify(js.requirements)}\n     py ${JSON.stringify(py.requirements)}`);
      check(`readiness ${name}/${report}: stated assumptions`,
        JSON.stringify(js.assumptions) === JSON.stringify(py.assumptions),
        `js ${JSON.stringify(js.assumptions)}\n     py ${JSON.stringify(py.assumptions)}`);
    });
  });

  // --- round() and %g, which the two languages get wrong differently ---
  parsed.rounding.forEach((r, i) => {
    check(`round(${r.value}, ${r.digits})`, close(r.rounded, R.rounding[i].rounded, 1e-12),
      `js ${r.rounded} vs py ${R.rounding[i].rounded}`);
  });
  parsed.formatting.forEach((f, i) => {
    check(`%g of ${f.value}`, f.text === R.formatting[i].text,
      `js ${f.text} vs py ${R.formatting[i].text}`);
  });

  // --- Portfolio ---
  for (const key of ['rows', 'stats', 'detail', 'one_pager']) {
    check(`portfolio: ${key}`,
      JSON.stringify(parsed.portfolio[key]) === JSON.stringify(R.portfolio[key]),
      `js ${JSON.stringify(parsed.portfolio[key])}\n     py ${JSON.stringify(R.portfolio[key])}`);
  }
  check('portfolio: points',
    parsed.portfolio.points.length === R.portfolio.points.length &&
    parsed.portfolio.points.every((p, i) => p[0] === R.portfolio.points[i][0] &&
      close(p[1], R.portfolio.points[i][1], 1e-9) &&
      close(p[2], R.portfolio.points[i][2], 1e-9) &&
      p[3] === R.portfolio.points[i][3]),
    `js ${JSON.stringify(parsed.portfolio.points)}\n     py ${JSON.stringify(R.portfolio.points)}`);

  // --- Portfolio, over hand-edited summaries: a number written as text is
  // read as Python's float() reads it, and anything else is a blank cell,
  // never NaN in the table, the site detail or the brief
  {
    const PEd = R.portfolio_edited;
    const edited = await page.evaluate((summaries) => {
      const C = GWT.core;
      return { rows: C.portfolioRows(summaries),
        points: C.portfolioPoints(summaries).map((p) => [p.label, p.lat, p.lon, p.status]),
        stats: C.portfolioStats(summaries), details: summaries.map((s) => C.portfolioSiteDetail(s)),
        one_pagers: summaries.map((s) => C.portfolioOnePager(s)) };
    }, PEd.summaries);
    for (const key of ['rows', 'stats', 'details', 'one_pagers']) {
      check(`portfolio, hand-edited summaries: ${key}`,
        JSON.stringify(edited[key]) === JSON.stringify(PEd[key]),
        `js ${JSON.stringify(edited[key])}\n     py ${JSON.stringify(PEd[key])}`);
    }
    check('portfolio, hand-edited summaries: points',
      edited.points.length === PEd.points.length &&
      edited.points.every((p, i) => p[0] === PEd.points[i][0] && close(p[1], PEd.points[i][1], 1e-9) &&
        close(p[2], PEd.points[i][2], 1e-9) && p[3] === PEd.points[i][3]),
      `js ${JSON.stringify(edited.points)}\n     py ${JSON.stringify(PEd.points)}`);
  }

  // --- The unruled PDF field sheet ---
  // Both readers find this table from word positions rather than from ruling
  // lines, which is the case where the two implementations could most easily
  // drift apart. They read the same bytes, carried in the reference file.
  const pdf = await page.evaluate(async (b64) => {
    try {
      const doc = await GWT.core.extractPdfText(
        GWT.support.base64ToBytes(b64), 'ves_sheet.pdf');
      return {
        kind: doc.document_kind,
        header: doc.header.map((f) => [f.name, f.value]),
        tables: doc.tables.map((t) => ({ columns: t.columns, rows: t.rows })),
        uncertain: doc.uncertain_cells.length,
      };
    } catch (e) { return { error: e.message }; }
  }, R.pdf_sheet.b64);

  check('pdf sheet: the same document kind',
    pdf.kind === R.pdf_sheet.kind, `js ${pdf.kind || pdf.error} py ${R.pdf_sheet.kind}`);
  check('pdf sheet: the same header fields',
    JSON.stringify(pdf.header) === JSON.stringify(R.pdf_sheet.header),
    `js ${JSON.stringify(pdf.header)}\n     py ${JSON.stringify(R.pdf_sheet.header)}`);
  check('pdf sheet: the same table, found without ruling lines',
    JSON.stringify(pdf.tables) === JSON.stringify(R.pdf_sheet.tables),
    `js ${JSON.stringify(pdf.tables)}\n     py ${JSON.stringify(R.pdf_sheet.tables)}`);
  check('pdf sheet: the same cells held back for review',
    pdf.uncertain === R.pdf_sheet.uncertain,
    `js ${pdf.uncertain} py ${R.pdf_sheet.uncertain}`);

  // --- Reading field sheets: the cases each engine got wrong ---
  // The grader on cells a scanner misreads, the VES template filled from
  // tables headed the ways field sheets head them and read back, the replies
  // an AI transcription can end with, and two PDFs: a sheet with a caption
  // above its headings, a note under its readings and three misread cells,
  // and one with no text layer. The template is the browser's own blank
  // (gwt-app.js TEMPLATE_SPECS.ves, which smoke.mjs fills on the page).
  const RX = R.extraction;
  const extraction = await page.evaluate(async (RX) => {
    const C = GWT.core, S = GWT.support;
    const blank = [['SCHLUMBERGER ARRAY VES FIELD DATA'],
      ['Client', '', 'Community', ''], ['Project', '', 'Sounding Number', 'VES 1'],
      ['District', '', 'Chiefdom', ''],
      ['GPS Coordinate East', '', 'GPS Coordinate North', ''],
      ['Elevation', '', 'Date', ''], ['Field Supervisor', '', 'Instrument', ''], [],
      ['No.', 'AB/2 (m)', 'MN (m)', 'Apparent Resistivity (ohm-m)'],
      [1, 1.5, 0.5, ''], [2, 2, 0.5, '']];
    const out = { cells: [], fills: {}, replies: {}, pdfs: {} };
    RX.cells.forEach((row) => {
      const graded = C.cellConfidence(row[0], 'Apparent Resistivity (ohm-m)');
      out.cells.push([row[0], graded[0], graded[1], C.isWholeNumber(row[0])]);
    });
    Object.keys(RX.payloads).forEach((name) => {
      const doc = C.extractionDocumentFrom(RX.payloads[name], 'scan.jpg');
      const entry = { review: C.reviewItems(doc) };
      out.fills[name] = entry;
      if (!doc.tables.length) return;
      try {
        const grid = C.fillVesTemplateSheets(doc, blank)
          .map((r) => r.map((c) => (c && typeof c === 'object' ? c.v : c)));
        const s = C.readVesSheets([{ name: 'VES 1', rows: grid }], 'filled.xlsx')[0];
        Object.assign(entry, {
          ab2: s.ab2, mn: s.mn.map((v) => (isFinite(v) ? v : null)), rho: s.rho_app,
          flags: s.flags.map((f) => f.code), id: s.sounding_id,
          community: s.site.community, instrument: s.instrument || '',
          array: s.array_type,
        });
      } catch (e) {
        entry.refused = e.message;
      }
    });
    Object.keys(RX.replies_in).forEach((name) => {
      const [stop, content] = RX.replies_in[name];
      try {
        out.replies[name] = { kind: C.replyPayload({ stop_reason: stop, content }).document_kind };
      } catch (e) {
        out.replies[name] = { error: e.message };
      }
    });
    for (const name of Object.keys(RX.pdfs)) {
      try {
        const doc = await C.extractPdfText(S.base64ToBytes(RX.pdfs[name].b64), name + '.pdf');
        out.pdfs[name] = {
          tables: doc.tables.map((t) => ({ columns: t.columns, rows: t.rows })),
          uncertain: doc.uncertain_cells.map((c) => [c.table_index, c.row, c.column, c.reason]),
          review: C.reviewItems(doc),
        };
      } catch (e) {
        out.pdfs[name] = { error: e.message };
      }
    }
    return out;
  }, RX);

  check('extraction: the grader on every cell',
    JSON.stringify(extraction.cells) === JSON.stringify(RX.cells),
    `js ${JSON.stringify(extraction.cells)}\n     py ${JSON.stringify(RX.cells)}`);
  const sameNumbers = (a, b) => Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && b.every((v, i) => (v === null ? a[i] === null : close(a[i], v, 1e-9)));
  Object.keys(RX.fills).forEach((name) => {
    const js = extraction.fills[name], py = RX.fills[name];
    check(`extraction ${name}: the review items`,
      JSON.stringify(js.review) === JSON.stringify(py.review),
      `js ${JSON.stringify(js.review)}\n     py ${JSON.stringify(py.review)}`);
    if (!('refused' in py) && !('ab2' in py)) return;
    if ('refused' in py) {
      check(`extraction ${name}: the template is refused, in the same words`,
        js.refused === py.refused, `js ${js.refused || 'filled'}\n     py ${py.refused}`);
      return;
    }
    check(`extraction ${name}: the filled template reads back the same readings`,
      !js.refused && sameNumbers(js.ab2, py.ab2) && sameNumbers(js.mn, py.mn) &&
      sameNumbers(js.rho, py.rho),
      `js ${js.refused || JSON.stringify([js.ab2, js.mn, js.rho])}\n     ` +
      `py ${JSON.stringify([py.ab2, py.mn, py.rho])}`);
    check(`extraction ${name}: the same sounding, array and flags`,
      JSON.stringify([js.flags, js.id, js.community, js.instrument, js.array]) ===
      JSON.stringify([py.flags, py.id, py.community, py.instrument, py.array]),
      `js ${JSON.stringify([js.flags, js.id, js.community, js.instrument, js.array])}\n     ` +
      `py ${JSON.stringify([py.flags, py.id, py.community, py.instrument, py.array])}`);
  });
  Object.keys(RX.replies).forEach((name) => {
    check(`extraction reply ${name}: the same outcome, in the same words`,
      JSON.stringify(extraction.replies[name]) === JSON.stringify(RX.replies[name]),
      `js ${JSON.stringify(extraction.replies[name])}\n     py ${JSON.stringify(RX.replies[name])}`);
  });
  Object.keys(RX.pdfs).forEach((name) => {
    const { b64, ...py } = RX.pdfs[name];
    check(`extraction pdf ${name}: the same tables, cells held back and review`,
      JSON.stringify(extraction.pdfs[name]) === JSON.stringify(py),
      `js ${JSON.stringify(extraction.pdfs[name])}\n     py ${JSON.stringify(py)}`);
  });

  // --- time cells ---
  // A cell Excel formats as a clock reaches the readers as a clock, and the
  // first number in it was read as the minutes: 01:30 was minute 1.
  const timeCells = await page.evaluate((cases) => cases.map((c) => {
    const read = GWT.core.readTime(c.cell, [c.header]);
    return { cell: c.cell, header: c.header, format: GWT.core.clockFormat([c.header]),
      value: read.quantity.value, status: read.quantity.status,
      unit: read.quantity.unit_text, written: read.clock };
  }), R.time_cells);
  R.time_cells.forEach((py, i) => {
    const js = timeCells[i];
    check(`time cell ${JSON.stringify(py.cell)} under ${py.header}`,
      close(js.value, py.value, 1e-12) && js.status === py.status &&
        js.unit === py.unit && js.written === py.written && js.format === py.format,
      `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
  });

  // --- water quality units and bases, and clocks read as quantities ---
  // A unit after a measured value or in the result header, nitrate and
  // nitrite as nitrogen, calcium and magnesium as CaCO3, a count per 100 mL
  // written with a space, a determinand with no limit in a unit that cannot
  // be read: the rows are Python's, read and assessed by both engines.
  const QU = R.quality_units;
  const qualityUnits = await page.evaluate((ref) => {
    const C = GWT.core;
    const result = (row) => Object.assign({ parameter: row[0], value: row[1], unit: row[2],
      detection_limit: null, below_detection: false, method: '', greater_than: null,
      greater_than_inclusive: false, unreadable: '' }, row[3] || {});
    const summary = (a) => ({
      state: a.verdict_state,
      statuses: a.rows.map((r) => r.status),
      reasons: a.rows.map((r) => r.reason),
      remarks: a.rows.map((r) => r.remark),
      converted: a.rows.map((r) => r.value_in_guideline_unit),
      guidelines: a.rows.map((r) => r.who_health),
      uncertainties: a.uncertainties,
      flags: a.flags.map((f) => [f.level, f.code, f.message]),
      ionic: a.ionic ? { error: a.ionic.error_percent, cations: a.ionic.cations_meq,
        anions: a.ionic.anions_meq } : null,
      hazard: a.health_risk ? { index: a.health_risk.hazard_index,
        quotients: a.health_risk.hazard_quotients } : null,
      wqi: a.wqi ? { value: a.wqi.value, rating: a.wqi.rating, n: a.wqi.n_parameters,
        top: a.wqi.top_contributors } : null,
      corrosivity: { lsi: a.corrosivity.lsi, rsi: a.corrosivity.rsi,
        classification: a.corrosivity.classification,
        assumptions: a.corrosivity.assumptions },
      verdict: a.verdict,
      recommendations: GWT.docx.qualityRecommendations(a),
    });
    const cases = {};
    Object.keys(ref.cases).forEach((name) => {
      cases[name] = summary(C.assessSample({ results: ref.cases[name].rows.map(result),
        flags: [] }));
    });
    return {
      cases,
      sheets: ref.sheets.map((sheet) => {
        const s = C.qualityFromGrid(sheet.grid, 'sheet.xlsx');
        return Object.assign({ results: s.results.map((r) => [r.parameter, r.value, r.unit,
          r.detection_limit, r.below_detection, r.greater_than, r.greater_than_inclusive,
          r.unreadable]) }, summary(C.assessSample(s)));
      }),
      quantities: ref.quantities.map((q) => {
        const read = C.readQuantity(q.cell, [q.header], 'time');
        return { value: read.value, status: read.status, unit: read.unit_text };
      }),
      units: ref.units.map((u) => {
        const unit = C.parseUnit(u[0]);
        return unit ? [unit.canonical, unit.dimension, unit.factor, unit.offset, unit.basis]
          : null;
      }),
      names: ref.names.map((n) => C.normaliseParameter(n[0])),
      cells: ref.cells.map((c) => {
        const read = C.readQualityCell(c[0], c[1] === null ? undefined : c[1]);
        return [read.kind, read.number, read.unit];
      }),
    };
  }, QU);
  /* numbers to 1e-12 relative, everything else exactly */
  function sameDeep(a, b) {
    if (typeof a === 'number' && typeof b === 'number') return close(a, b, 1e-12);
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((v, i) => sameDeep(v, b[i]));
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameDeep(a[k], b[k]));
    }
    return a === b;
  }
  const QUALITY_KEYS = ['state', 'statuses', 'reasons', 'remarks', 'converted', 'guidelines',
    'uncertainties', 'flags', 'ionic', 'hazard', 'wqi', 'corrosivity', 'verdict',
    'recommendations'];
  Object.keys(QU.cases).forEach((name) => {
    QUALITY_KEYS.forEach((key) => {
      const js = qualityUnits.cases[name][key], py = QU.cases[name][key];
      check(`quality units ${name}: ${key}`, sameDeep(js, py),
        `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
    });
  });
  QU.sheets.forEach((sheet, i) => {
    ['results'].concat(QUALITY_KEYS).forEach((key) => {
      const js = qualityUnits.sheets[i][key], py = sheet[key];
      check(`quality units sheet ${i + 1}: ${key}`, sameDeep(js, py),
        `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
    });
  });
  QU.quantities.forEach((py, i) => {
    const js = qualityUnits.quantities[i];
    check(`quantity ${JSON.stringify(py.cell)} under ${py.header}`,
      sameDeep(js, { value: py.value, status: py.status, unit: py.unit }),
      `js ${JSON.stringify(js)}\n     py ${JSON.stringify(py)}`);
  });
  QU.units.forEach((py, i) => {
    check(`unit spelling ${JSON.stringify(py[0])}`, sameDeep(qualityUnits.units[i], py[1]),
      `js ${JSON.stringify(qualityUnits.units[i])}\n     py ${JSON.stringify(py[1])}`);
  });
  QU.names.forEach((py, i) => {
    check(`parameter name ${JSON.stringify(py[0])}`, qualityUnits.names[i] === py[1],
      `js ${qualityUnits.names[i]} vs py ${py[1]}`);
  });
  QU.cells.forEach((py, i) => {
    check(`result cell ${JSON.stringify(py[0])} in a row of ${py[1]}`,
      sameDeep(qualityUnits.cells[i], py.slice(2)),
      `js ${JSON.stringify(qualityUnits.cells[i])}\n     py ${JSON.stringify(py.slice(2))}`);
  });

  // --- pumping sheets at the edges ---
  // The two sample sheets are the ordinary case. These are the same sheets
  // with the cells rewritten that each hydraulics defect turned on: a rejected
  // recovery beside fits that are all disqualified, a level below the pump, a
  // hole too shallow for the intake, hourly blocks read every few minutes,
  // step times that restart, short steps inside casing storage. The grid is
  // Python's, so both engines read the same cells.
  const edgeCases = await page.evaluate((grids) => {
    const C = GWT.core;
    const out = {};
    Object.keys(grids).forEach((name) => {
      try {
        const test = C.pumpingFromGrid(JSON.parse(grids[name]), name + '.xlsx');
        const a = C.analysePumpingTest(test);
        const rec = a.yield_recommendation;
        out[name] = {
          steps: test.steps.map((s) => [s.step_number, s.discharge_m3_per_h,
            s.time_min.length, Math.min(...s.time_min), Math.max(...s.time_min)]),
          duration: test.pumping_duration_min,
          offsets: C.stepOffsetsMin(test.steps),
          source: a.transmissivity_source,
          qualifies: C.adoptedFit(a).qualifies,
          disqualified: Object.keys(a.disqualified).sort(),
          invalid: Object.keys(a.invalid_fits || {}).sort(),
          T: a.transmissivity_m2_per_day,
          safe: rec.safe_yield_m3_per_h,
          range_text: a.yield_range_text,
          pump_depth: rec.pump_installation_depth_m,
          confidence: rec.confidence,
          confidence_reasons: rec.confidence_reasons.slice(),
          pending_reason: rec.pending_reason,
          pump_depth_basis: rec.pump_depth_basis,
          envelope_basis: rec.envelope_basis,
          rec_pumping_time: a.recovery ? a.recovery.pumping_time_min : null,
          step_numbers: a.step_test ? a.step_test.steps.map((s) => s.step) : null,
          flags: a.flags.map((f) => [f.level, f.code, f.message]),
          // what the audit of the reader and the analysis moved: clock
          // times, the step length, the recovery's blocks and clock, the
          // stabilised level, the sheet's casing and the yield's root
          step_length: test.step_length_min,
          recovery: test.recovery_time_min ? [test.recovery_time_min.length,
            Math.min(...test.recovery_time_min), Math.max(...test.recovery_time_min)] : null,
          residual_end: a.recovery ? a.recovery.residual_at_end_m : null,
          stabilised: a.stabilised_level_m,
          casing_in: a.casing_diameter_in,
          riser_in: a.riser_diameter_in,
          casing_min: a.casing_storage_min,
          long_term: rec.long_term_yield_m3_per_h,
        };
      } catch (e) { out[name] = { error: String(e && e.message || e) }; }
    });
    return out;
  }, Object.fromEntries(Object.entries(R.pumping_cases).map(([k, v]) => [k, v.grid])));
  const sameCase = (js, py) => {
    if (typeof py === 'number' && typeof js === 'number') return close(js, py, 1e-4);
    return JSON.stringify(js) === JSON.stringify(py);
  };
  Object.keys(R.pumping_cases).forEach((name) => {
    const py = R.pumping_cases[name], js = edgeCases[name] || {};
    if (js.error) { check(`pumping case ${name}: runs`, false, js.error); return; }
    Object.keys(py).filter((k) => k !== 'grid').forEach((k) => {
      check(`pumping case ${name}: ${k}`, sameCase(js[k], py[k]),
        `js ${JSON.stringify(js[k])}\n     py ${JSON.stringify(py[k])}`);
    });
  });

  // --- quantities both engines carried but nothing held them to ---
  // Eight groups were collected into the reference and read out of the
  // browser and then never compared, so a divergence in any of them passed
  // every run. A number worth computing twice is worth checking once.
  // The reference is what Python asserts, so a browser object may legitimately
  // carry keys Python never records (the site's country, its UTM zone). Compare
  // the JS value projected onto the Python shape: every field Python states has
  // to match, and a field it does not state is not a divergence.
  const onto = (js, py) => {
    if (Array.isArray(py)) {
      return Array.isArray(js) ? py.map((v, i) => onto(js[i], v)) : js;
    }
    if (py && typeof py === 'object') {
      if (!js || typeof js !== 'object') return js;
      const out = {};
      Object.keys(py).forEach((k) => { out[k] = onto(js[k], py[k]); });
      return out;
    }
    return js;
  };
  const deep = (name, a, b) => check(name, JSON.stringify(onto(a, b)) === JSON.stringify(b),
    `js ${JSON.stringify(onto(a, b)).slice(0, 500)}\n     py ${JSON.stringify(b).slice(0, 500)}`);

  deep('drilling: site fields', parsed.drilling.site, R.drilling.site);
  check('pumping: duration', close(parsed.pumping.duration, R.pumping.duration),
    `js ${parsed.pumping.duration} vs py ${R.pumping.duration}`);
  deep('pumping: recovery levels', parsed.pumping.rec_wl, R.pumping.rec_wl);
  deep('spine: levels', parsed.spine.levels, R.spine.levels);
  deep('spine: piper percentages', parsed.spine.piper_percent, R.spine.piper_percent);
  deep('spine: quantity basis', parsed.spine.quantity_basis, R.spine.quantity_basis);
  for (const key of ['lines', 'nothing_signed', 'gone', 'to_sign', 'other_parts', 'verdicts', 'no_figures',
    'kept', 'certificate']) {
    deep(`sign-off: ${key}`, parsed.sign_off[key], R.sign_off[key]);
  }
  deep('portfolio: statistics', parsed.portfolio.stats, R.portfolio.stats);
  deep('planning: census statistics', parsed.planning.census, R.planning.census);

  deep('VES-only design: from the interpretation alone',
    parsed.ves_only_design, R.ves_only_design);

  // --- where a report is set ---
  // The area each report maps, the sentence placing the site, the district
  // the locator lights and the geology paragraph were all worked out in the
  // page with rules of the browser's own, and none of them was held here: a
  // chiefdom window half as wide again as the Python's, no map at all for
  // "Western Area", and "crystalline basement" written over the Bullom sands
  // all passed every run.
  const regional = await page.evaluate((RR) => {
    const C = GWT.core;
    const windowOf = (w) => (w ? [w.lon, w.lat, w.radiusKm, w.label, w.exact] : null);
    const homeOf = (h) => [h.name, h.districts.slice().sort()];
    return {
      windows: RR.windows.map((c) => {
        const site = { community: 'T', chiefdom: c.chiefdom, district: c.district };
        const covered = C.chiefdomsNamed(c.chiefdom, c.district);
        return { window: windowOf(C.areaWindow(site, null)),
          note: C.areaMapNote(site, null), home: homeOf(C.homeDistrict(site, null)),
          names: [covered, covered.map(C.chiefdomLabel)] };
      }),
      positions: RR.positions.map((c) => {
        const site = { community: 'T', chiefdom: '', district: c.district };
        const at = { lat: c.lat, lon: c.lon };
        return { window: windowOf(C.areaWindow(site, at)), note: C.areaMapNote(site, at),
          home: homeOf(C.homeDistrict(site, at)), geology: C.geologyParagraph(site, at),
          prospects: C.groundProspects(at) };
      }),
      unplaced_geology: RR.unplaced_geology.map(
        (c) => C.geologyParagraph({ district: c.district }, null)),
      caveats: RR.caveats.map((c) => C.scaleCaveat(c.radius_km, 5000000, c.note)),
      utm_zones: RR.utm_zones.map((c) => C.parseUtmZone(c.value)),
    };
  }, R.regional);
  const sameWindow = (a, b) => (a === null || b === null ? a === b
    : close(a[0], b[0], 1e-9) && close(a[1], b[1], 1e-9) && close(a[2], b[2], 1e-9) &&
      a[3] === b[3] && a[4] === b[4]);
  const windowMisses = R.regional.windows.filter(
    (c, i) => !sameWindow(regional.windows[i].window, c.window));
  check(`regional: every chiefdom and district window (${R.regional.windows.length})`,
    windowMisses.length === 0,
    windowMisses.slice(0, 5).map((c) => JSON.stringify([c.chiefdom, c.district, c.window,
      regional.windows[R.regional.windows.indexOf(c)].window])).join('\n     '));
  const nameMisses = R.regional.windows.filter((c, i) =>
    JSON.stringify(regional.windows[i].names) !== JSON.stringify([c.covered, c.labels]));
  check('regional: the chiefdoms of today a written name covers',
    nameMisses.length === 0,
    nameMisses.slice(0, 5).map((c) => JSON.stringify([c.chiefdom, c.district, c.covered, c.labels]) +
      ' vs ' + JSON.stringify(regional.windows[R.regional.windows.indexOf(c)].names)).join('\n     '));
  const noteMisses = R.regional.windows.filter((c, i) => regional.windows[i].note !== c.note);
  check('regional: the sentence placing a site with no position',
    noteMisses.length === 0,
    noteMisses.slice(0, 3).map((c) => c.note + '\n     vs ' +
      regional.windows[R.regional.windows.indexOf(c)].note).join('\n     '));
  const homeMisses = R.regional.windows.filter((c, i) =>
    JSON.stringify(regional.windows[i].home) !== JSON.stringify(c.home));
  check('regional: the district a locator lights, without a position',
    homeMisses.length === 0,
    homeMisses.slice(0, 3).map((c) => JSON.stringify(c.home) + ' vs ' + JSON.stringify(
      regional.windows[R.regional.windows.indexOf(c)].home)).join('\n     '));
  R.regional.positions.forEach((c, i) => {
    const js = regional.positions[i];
    const label = `regional: a site at ${c.lat.toFixed(4)}, ${c.lon.toFixed(4)} (${c.district})`;
    check(`${label}: window and note`,
      sameWindow(js.window, c.window) && js.note === c.note,
      JSON.stringify([js.window, js.note]) + '\n     vs ' + JSON.stringify([c.window, c.note]));
    check(`${label}: the district its locator lights`,
      JSON.stringify(js.home) === JSON.stringify(c.home),
      JSON.stringify(js.home) + ' vs ' + JSON.stringify(c.home));
    check(`${label}: the geology paragraph`, js.geology === c.geology,
      js.geology + '\n     vs ' + c.geology);
    check(`${label}: where the water is looked for`, js.prospects === c.prospects,
      js.prospects + '\n     vs ' + c.prospects);
  });
  // a report's table takes its shape from what is in it
  const tables = await page.evaluate((T) => ({
    widths: T.widths.map((c) => window.GWT.docx.columnWidths(c.rows, c.header, c.size, c.wanted)),
    kept: T.kept.map((c) => c.rows.map((_, i) => window.GWT.docx.keepsWithNextRow(i, c.count))),
  }), R.report_tables);
  R.report_tables.widths.forEach((c, i) => {
    check(`report tables: the columns of table ${i + 1}`,
      JSON.stringify(tables.widths[i]) === JSON.stringify(c.widths),
      JSON.stringify(tables.widths[i]) + ' vs ' + JSON.stringify(c.widths));
  });
  R.report_tables.kept.forEach((c, i) => {
    check(`report tables: the rows held together in a table of ${c.count}`,
      JSON.stringify(tables.kept[i]) === JSON.stringify(c.rows),
      JSON.stringify(tables.kept[i]) + ' vs ' + JSON.stringify(c.rows));
  });
  R.regional.unplaced_geology.forEach((c, i) => {
    check(`regional: the geology paragraph with no position (${JSON.stringify(c.district)})`,
      regional.unplaced_geology[i] === c.geology,
      regional.unplaced_geology[i] + '\n     vs ' + c.geology);
  });
  R.regional.caveats.forEach((c, i) => {
    check(`regional: the scale caveat for a ${c.radius_km} km radius`,
      regional.caveats[i] === c.text, regional.caveats[i] + '\n     vs ' + c.text);
  });
  check('regional: the UTM zone a cell states',
    R.regional.utm_zones.every((c, i) => regional.utm_zones[i] === c.zone),
    JSON.stringify(regional.utm_zones) + '\n     vs ' +
    JSON.stringify(R.regional.utm_zones.map((c) => c.zone)));

  // --- the survey's own figures ---
  // The maps and sections are drawn by different code in each engine, but
  // what they claim is decided once and held here: which point is starred and
  // why none is, the tie on the project's own margin, which figures are
  // refused and in what words, the chainages and the zone everything is drawn
  // in, the depth a model is drawn to, and the captions. Nothing compared any
  // of it, and the browser's suitability map, section and ground profile had
  // drifted from the package's without a failing check.
  const SF = R.survey_figures;
  const survey = await page.evaluate(({ inputs, ab2, logTicks }) => {
    const C = GWT.core;
    function build(stations, arrayType) {
      const soundings = [], interps = [];
      stations.forEach(([sid, e, n, z, rho, h]) => {
        const sounding = {
          sounding_id: sid, ab2: ab2.slice(), mn: ab2.map(() => 0.5),
          rho_app: ab2.map((v, k) => 100.0 + 10.0 * k),
          array_type: arrayType || 'schlumberger',
          site: { easting: e, northing: n, elevation_m: z, utm_zone: null,
            community: 'Kuntolo', district: 'Bombali' },
        };
        const model = C.layeredModel(rho, h, { sounding_id: sid, fit_error_percent: 0.5 });
        soundings.push(sounding);
        interps.push(C.interpretModel(sounding, model));
      });
      return { soundings, interps };
    }
    function suitability(interps, tiePoints) {
      const ves = Object.assign({}, C.defaultConfig().ves,
        { ranking_tie_points: tiePoints || 3.0 });
      const results = C.assessSiting(interps, ves);
      const tie = C.rankingTie(results, ves.ranking_tie_points) !== '';
      const ranking = results.map((r) => r.sounding_id);
      const data = C.suitabilityMapData(interps, { results, ves, zone: null });
      const state = data ? data.state : C.suitabilityMapState([], tie, ranking);
      const marked = interps.filter((i) => i.site_easting !== null &&
        i.site_easting !== undefined).map((i) => i.sounding_id);
      return {
        state,
        caption: data ? data.caption : null,
        note: data ? data.tie_note : C.suitabilityMapNote(state),
        labels: data ? data.points.map((p) => p.text) : [],
        compact_labels: data ? data.points.map((p) => p.compact_text) : [],
        eastings: data ? data.points.map((p) => p.easting) : [],
        zone: data ? data.zone : C.surveyZone(interps),
        study_area: C.studyAreaCaption('Kuntolo', marked, ranking[0],
          ranking.slice(0, 2), tie),
      };
    }
    function maps(interps) {
      const zone = C.surveyZone(interps) || 28;
      const out = {};
      C.SUBSURFACE_MAP_SPECS.forEach((spec) => {
        const d = C.subsurfaceMapData(interps, spec.key, { zone, gridN: 40 });
        const entry = { reason: d.reason || null };
        if (!d.reason) {
          entry.caption = d.caption;
          entry.minimum = d.points.map((p) => !!p.minimum);
          if (spec.key !== 'protective_capacity') entry.labels = d.points.map((p) => p.text);
        }
        out[spec.key] = entry;
      });
      return out;
    }
    function traverse(interps) {
      const profile = C.traverseProfile(interps);
      if (profile.reason) return { reason: profile.reason };
      const section = C.geoelectricSectionGeometry(interps, {});
      return {
        reason: null, labels: profile.labels, chainage_m: profile.chainage_m,
        indices: profile.indices, length_m: profile.length_m,
        bearing_deg: profile.bearing_deg, bearing_text: C.bearingText(profile.bearing_deg),
        // the model each column is drawn with, where the section is drawn
        layer2_rho: section.reason
          ? profile.indices.map((k) => interps[k].model.resistivities[1])
          : section.models.map((m) => m.resistivities[1]),
      };
    }
    function ground(interps) {
      const g = C.groundProfileData(interps);
      if (g === null) return { reason: null, silent: true };
      if (g.reason) return { reason: g.reason };
      return { reason: null, caption: g.caption, chainage_m: g.chainage_m,
        open_gaps: g.open_gaps, runs: g.runs, note: g.note };
    }
    // what the section shows of the ground: the symbol of every layer, the
    // contacts joined between the columns, what is filled in, and the key
    function section(interps) {
      const g = C.geoelectricSectionGeometry(interps, {});
      return g.reason ? { reason: g.reason } : Object.assign({}, g, { reason: null });
    }
    const out = { cases: {} };
    Object.keys(inputs).forEach((name) => {
      const { interps } = build(inputs[name]);
      const entry = {
        suitability: suitability(interps),
        traverse: traverse(interps),
        ground: ground(interps),
        section: section(interps),
        maps: maps(interps),
        model_depth: interps.map((i) => C.modelDepthM(i.model, i.investigation_depth_m)),
        drawn_depth: interps.map((i) => C.drawnDepthText(i.model, i.investigation_depth_m)),
      };
      if (name === 'margin') entry.suitability_margin5 = suitability(interps, 5.0);
      out.cases[name] = entry;
    });
    const wenner = build(inputs.collinear, 'wenner');
    const spacing = C.spacingName(wenner.soundings);
    const pseudo = C.pseudosectionGeometry(wenner.soundings,
      C.traverseProfile(wenner.interps));
    out.wenner = {
      spacing, note: C.spacingNote(spacing),
      caption: C.pseudosectionCaption(spacing, C.traverseProfile(wenner.interps)),
      y_label: pseudo.y_label, first_note: pseudo.notes[0],
      ticks: pseudo.ticks.map((t) => t[1]),
    };
    out.log_ticks = logTicks.map(([low, high, most]) => [low, high, most, C.logTicks(low, high, most)]);
    return out;
  }, { inputs: SF.inputs, ab2: SF.ab2, logTicks: SF.log_ticks });

  // numbers within a relative tolerance, everything else exactly
  const approx = (a, b) => {
    if (typeof b === 'number' && typeof a === 'number') return close(a, b, 1e-6);
    if (Array.isArray(b)) {
      return Array.isArray(a) && a.length === b.length && b.every((v, i) => approx(a[i], v));
    }
    if (b && typeof b === 'object') {
      return !!a && typeof a === 'object' && Object.keys(b).every((k) => approx(a[k], b[k]));
    }
    return a === b;
  };
  const same = (name, a, b) => check(name, approx(a, b),
    `js ${JSON.stringify(a).slice(0, 700)}\n     py ${JSON.stringify(b).slice(0, 700)}`);
  Object.keys(SF.cases).forEach((name) => {
    const js = survey.cases[name], py = SF.cases[name];
    same(`survey ${name}: suitability map state and caption`, js.suitability, py.suitability);
    if (py.suitability_margin5) {
      same(`survey ${name}: the tie on the project's own margin`,
        js.suitability_margin5, py.suitability_margin5);
    }
    same(`survey ${name}: traverse`, js.traverse, py.traverse);
    same(`survey ${name}: ground profile`, js.ground, py.ground);
    same(`survey ${name}: the ground of the section`, js.section, py.section);
    same(`survey ${name}: subsurface maps`, js.maps, py.maps);
    same(`survey ${name}: depth each model is drawn to`,
      [js.model_depth, js.drawn_depth], [py.model_depth, py.drawn_depth]);
  });
  same('survey wenner: the spacing is a', {
    spacing: survey.wenner.spacing, note: survey.wenner.note,
    caption: survey.wenner.caption, ticks: survey.wenner.ticks,
  }, SF.wenner);
  same('survey: the numbers a log axis is labelled at', survey.log_ticks, SF.log_ticks);
  check('survey wenner: the pseudo-section axis and note name a',
    survey.wenner.y_label === SF.wenner.spacing + ' (m)' &&
    survey.wenner.first_note === SF.wenner.note,
    JSON.stringify(survey.wenner));
  same('survey rokel: depth each model is drawn to', parsed.rokel_drawn_depth,
    SF.rokel_drawn_depth);

  // --- the range of models (PLAN.md step 3.1) ---
  // The generator, its step and the Latin hypercube are integer and exactly
  // rounded arithmetic in both engines, so they are compared to the bit. A
  // short run of the sampler on each Rokel sounding takes the same accept
  // decision at every step, and its numbers agree to 1e-4 relative (6e-6 was
  // the largest difference measured): the chains start from the two
  // engines' own inversions, which agree to parity's model tolerance, not to
  // the bit, and every forward call carries the difference along. A run at
  // the default settings is compared on its percentiles within 2 percent,
  // its share of unresolved basement within 2 points and its drilling depth
  // within one rounding step: over thousands of steps, a uniform landing
  // within a last bit of an acceptance probability would send the chains
  // different ways, after which only their statistics agree. On this
  // machine the default run, too, took the same decision at every step.
  const VR = R.ves_range;
  const ranges = await page.evaluate(async (VR) => {
    const C = GWT.core, D = GWT.data;
    const sheets = await GWT.support.readXlsx(GWT.support.base64ToBytes(D.samples.rokel.files.ves.b64));
    const soundings = C.readVesSheets(sheets, 'rokel_ves.xlsx');
    const inversions = soundings.map((s) => C.invertSounding(s));
    const streams = {};
    Object.keys(VR.streams).forEach((key) => {
      const [seed, stream] = key.split('/').map(Number);
      const rng = C.rangeStream(seed, stream);
      streams[key] = VR.streams[key].map(() => rng.next());
    });
    const sym = C.rangeStream(2, 3);
    const short = C.withConfig({ ves_range: VR.short_settings });
    const asText = (r) => Object.assign(r, { text: C.modelRangeText(r),
      caption: C.modelRangeCaption(r) });
    return {
      streams,
      symmetric: VR.symmetric.map(() => sym.symmetric()),
      lhs: C.latinHypercube(C.rangeStream(1, 0), 6, [0.0, -1.0, 2.0], [1.0, 3.0, 2.5]),
      short: soundings.map((s, i) => asText(C.sampleModelRange(s, inversions[i], short))),
      synthetic: VR.synthetic.map((c) => {
        const s = { sounding_id: c.id, array_type: c.array, ab2: c.ab2,
          mn: c.ab2.map(() => NaN), rho_app: c.rho, flags: [] };
        return asText(C.sampleModelRange(s, C.invertSounding(s), short));
      }),
      default: soundings.map((s, i) => C.sampleModelRange(s, inversions[i], C.defaultConfig())),
      text_cases: VR.text_cases.map((c) => [C.modelRangeText(c.range),
        C.modelRangeCaption(c.range), C.modelRangeRows(c.range),
        C.modelRangeTableCaption(c.range)]),
    };
  }, VR);
  check('range: the generator gives the same words',
    JSON.stringify(ranges.streams) === JSON.stringify(VR.streams),
    `js ${JSON.stringify(ranges.streams)}\n     py ${JSON.stringify(VR.streams)}`);
  check('range: the same steps, to the bit',
    ranges.symmetric.every((v, i) => v === VR.symmetric[i]),
    `js ${ranges.symmetric}\n     py ${VR.symmetric}`);
  check('range: the same Latin hypercube, to the bit',
    JSON.stringify(ranges.lhs) === JSON.stringify(VR.lhs),
    `js ${JSON.stringify(ranges.lhs)}\n     py ${JSON.stringify(VR.lhs)}`);
  // numbers within rtol, everything else exactly
  const within = (rtol) => {
    const walk = (a, b) => {
      if (typeof b === 'number' && typeof a === 'number') return close(a, b, rtol);
      if (Array.isArray(b)) {
        return Array.isArray(a) && a.length === b.length && b.every((v, i) => walk(a[i], v));
      }
      if (b && typeof b === 'object') {
        return !!a && typeof a === 'object' &&
          Object.keys(b).every((k) => walk(a[k], b[k]));
      }
      return a === b;
    };
    return walk;
  };
  VR.short.concat(VR.synthetic.map((c) => c.range)).forEach((py, i) => {
    const js = ranges.short.concat(ranges.synthetic)[i];
    const name = `range ${py.sounding_id}, short run`;
    check(`${name}: the same accept decisions`,
      JSON.stringify(js.accepted) === JSON.stringify(py.accepted),
      `js ${js.accepted} vs py ${py.accepted}`);
    ['text', 'caption'].forEach((key) => {
      check(`${name}: ${key}, word for word`, JSON.stringify(js[key]) === JSON.stringify(py[key]),
        `js ${JSON.stringify(js[key])}\n     py ${JSON.stringify(py[key])}`);
    });
    const { text, caption, ...numbers } = py;
    check(`${name}: every number to 1e-4`, within(1e-4)(js, numbers),
      `js ${JSON.stringify(js).slice(0, 700)}\n     py ${JSON.stringify(numbers).slice(0, 700)}`);
  });
  VR.text_cases.forEach((c, i) => {
    const js = ranges.text_cases[i];
    check(`range sentences, case ${i}: word for word`,
      JSON.stringify(js) === JSON.stringify([c.text, c.caption, c.rows, c.table_caption]),
      `js ${JSON.stringify(js)}\n     py ${JSON.stringify([c.text, c.caption, c.rows,
        c.table_caption])}`);
  });
  VR.default.forEach((py, i) => {
    const js = ranges.default[i];
    const name = `range ${py.sounding_id}, default settings`;
    const bands = (r) => [r.basement_m, r.weathered_m].concat(r.resistivity, r.interface_m);
    check(`${name}: the percentiles within 2 percent`,
      within(2e-2)(bands(js), bands(py)),
      `js ${JSON.stringify(bands(js))}\n     py ${JSON.stringify(bands(py))}`);
    check(`${name}: unresolved basement within 2 points`,
      Math.abs(js.basement_unresolved - py.basement_unresolved) <= 0.02,
      `js ${js.basement_unresolved} vs py ${py.basement_unresolved}`);
    check(`${name}: the drilling depths the costing draws from within 2 percent`,
      within(2e-2)(js.drilling_depth_quantiles_m, py.drilling_depth_quantiles_m),
      `js ${js.drilling_depth_quantiles_m}\n     py ${py.drilling_depth_quantiles_m}`);
    check(`${name}: drilling depth within one rounding step`,
      Math.abs(js.drilling_depth_m - py.drilling_depth_m) <= 5.0 &&
      js.drilling_depth_capped === py.drilling_depth_capped,
      `js ${js.drilling_depth_m} ${js.drilling_depth_capped} vs py ${py.drilling_depth_m} ` +
      `${py.drilling_depth_capped}`);
    check(`${name}: the same sample count, chains and starts`,
      js.n_samples === py.n_samples && js.chains === py.chains && js.starts === py.starts &&
      js.n_layers === py.n_layers, JSON.stringify([js.n_samples, js.chains, js.starts]));
  });

  // --- photo evidence (PLAN.md step 2.4) ---
  // The same bytes give the same provenance record, field for field and to
  // the last bit of each coordinate, and the same words on a report; and the
  // supervision gate says the same of the same photographs.
  const PE = R.photo_evidence;
  const photos = await page.evaluate((PE) => {
    const C = GWT.core, S = GWT.support;
    const out = { cases: {}, no_record: C.describePhotoProvenance(null), gate: {},
      hand_edited: PE.hand_edited.map((c) => C.describePhotoProvenance(c.record)) };
    Object.keys(PE.cases).forEach((name) => {
      const c = PE.cases[name];
      const record = C.photoProvenance(S.base64ToBytes(c.b64),
        Object.assign({ attached_at: PE.attached_at }, c.options));
      out.cases[name] = { record: record, shown: C.describePhotoProvenance(record) };
    });
    Object.keys(PE.gate_states).forEach((name) => {
      out.gate[name] = C.assessReadiness(PE.gate_states[name], 'supervision', {})
        .requirements.map((q) => [q.key, q.state, q.detail]);
    });
    return out;
  }, PE);
  const canonical = (value) => JSON.stringify(value, (key, x) =>
    (x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
  Object.keys(PE.cases).forEach((name) => {
    check(`photo provenance ${name}: the same record`,
      canonical(photos.cases[name].record) === canonical(PE.cases[name].record),
      `js ${canonical(photos.cases[name].record)}\n     py ${canonical(PE.cases[name].record)}`);
    check(`photo provenance ${name}: the same words on a report`,
      canonical(photos.cases[name].shown) === canonical(PE.cases[name].shown),
      `js ${canonical(photos.cases[name].shown)}\n     py ${canonical(PE.cases[name].shown)}`);
  });
  {
    const failed = PE.hand_edited.map((c, i) => (canonical(photos.hand_edited[i]) === canonical(c.shown) ? ''
      : `[${i}] js ${canonical(photos.hand_edited[i])}\n     py ${canonical(c.shown)}`)).filter(Boolean);
    check(`photo provenance: hand-edited records, a position printed only when it reads (${PE.hand_edited.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
  }
  // --- whole numbers too large for a float, in a hand-edited project file:
  // Python's YAML reads 400 digits as a whole number float() cannot hold,
  // the browser's as Infinity, and both leave each field blank - a
  // photograph's position and accuracy, a summary's numbers, a ledger's and
  // a works record's - where Python raised OverflowError
  {
    const TL = R.too_large;
    const got = await page.evaluate((TL) => {
      const C = GWT.core, S = GWT.support;
      const file = S.parseYaml(TL.yaml);
      return { photos: file.photos.map((r) => C.describePhotoProvenance(r)),
        rows: C.portfolioRows(file.summaries),
        points: C.portfolioPoints(file.summaries).map((p) => [p.label, p.lat, p.lon, p.status]),
        stats: C.portfolioStats(file.summaries),
        details: file.summaries.map((s) => C.portfolioSiteDetail(s)),
        one_pagers: file.summaries.map((s) => C.portfolioOnePager(s)),
        ledger: C.cleanLedger(file.ledger), works: C.cleanWorks(file.works),
        sets: TL.sets.map((c) => {
          try { C.cleanSet(S.parseYaml(c.yaml)); return 'read'; } catch (e) { return String(e && e.message || e); }
        }) };
    }, TL);
    check(`whole numbers too large for a float: a calibration set file refused in the same words (${TL.sets.length})`,
      TL.sets.every((c, i) => got.sets[i] === c.refused),
      TL.sets.map((c, i) => `[${i}] js ${got.sets[i]} vs py ${c.refused}`).join('\n     '));
    for (const key of ['photos', 'rows', 'stats', 'details', 'one_pagers', 'ledger', 'works']) {
      check(`whole numbers too large for a float, blank rather than raised: ${key}`,
        canonical(got[key]) === canonical(TL[key]),
        `js ${canonical(got[key]).slice(0, 600)}\n     py ${canonical(TL[key]).slice(0, 600)}`);
    }
    check('whole numbers too large for a float, blank rather than raised: points',
      got.points.length === TL.points.length &&
      got.points.every((p, i) => p[0] === TL.points[i][0] && close(p[1], TL.points[i][1], 1e-9) &&
        close(p[2], TL.points[i][2], 1e-9) && p[3] === TL.points[i][3]),
      `js ${JSON.stringify(got.points)}\n     py ${JSON.stringify(TL.points)}`);
  }
  check('photo provenance: a photograph without a record is said to have none',
    canonical(photos.no_record) === canonical(PE.no_record),
    `js ${canonical(photos.no_record)}\n     py ${canonical(PE.no_record)}`);
  Object.keys(PE.gate).forEach((name) => {
    check(`photo evidence gate ${name}: the same requirements and words`,
      JSON.stringify(photos.gate[name]) === JSON.stringify(PE.gate[name]),
      `js ${JSON.stringify(photos.gate[name]).slice(0, 600)}\n     py ${JSON.stringify(PE.gate[name]).slice(0, 600)}`);
  });

  // --- the pumping test's spread, derivative and large-diameter fit (PLAN.md
  // step 3.2). The generator's stream and the Bessel functions are held to
  // the last digits, and everything else to 1e-6, except the
  // Papadopulos-Cooper fit's own numbers on a sheet it fits badly: there its
  // valley floor is flat to within the Stehfest inversion's rounding, and the
  // two engines' optimisers stop up to 2.6e-4 apart in storativity (wide_band,
  // RMSE 1.76 m; 4e-5 in T) at the same misfit to 1e-10. Those are held to
  // 1e-3 relative, not absolute: alpha and S are a few thousandths, and an
  // absolute 1e-3 would pass them at any value. Where the fit is adopted it
  // agrees to 1e-6, and the band and yield resting on it are held there.
  const PS = R.pumping_spread;
  const spreadJs = await page.evaluate(([PS, edge]) => {
    const C = GWT.core;
    const out = { mulberry32: {}, regimes: {}, cases: {} };
    Object.keys(PS.mulberry32).forEach((seed) => {
      const rng = C.mulberry32(Number(seed));
      out.mulberry32[seed] = PS.mulberry32[seed].map(() => rng.nextFloat());
    });
    out.blocks = PS.blocks.map(([n]) => [n, C.blockLength(n)]);
    out.quantile = PS.quantile.q.map(([q]) => [q, C.quantileOf(PS.quantile.values, q)]);
    out.bessel = PS.bessel.map(([x]) => [x, C.besselK0e(x), C.besselK1e(x)]);
    out.well_function = PS.well_function.map(([u, a]) => [u, a, C.pcWellFunction(u, a)]);
    Object.keys(PS.regimes).forEach((name) => {
      const c = PS.regimes[name];
      const dg = C.diagnosePumping({ test: { static_water_level_m: 0, steps: [
        { time_min: c.t, water_level_m: c.s, discharge_m3_per_h: 2 }] } });
      out.regimes[name] = {
        regimes: dg.regimes.map((r) => [r.key, r.start_min, r.end_min, r.slope, r.n_points]),
        plateau: dg.plateau_transmissivity_m2_per_day,
      };
    });
    const bandOf = (boot) => (boot ? ['method', 'replicates', 'failed', 'block_length',
      'seed', 'n_points', 'p10', 'p50', 'p90', 'reason']
      .reduce((o, k) => { o[k] = boot[k]; return o; }, {}) : null);
    out.bands = {};
    Object.keys(PS.bands).forEach((name) => {
      out.bands[name] = bandOf(C.analysePumpingTest(C.pumpingFromGrid(
        JSON.parse(PS.bands[name].grid), name + '.xlsx')).spread.bootstrap);
    });
    out.line = PS.line.map((v) => {
      const line = C.theisLine(v.t, v.s, v.q, v.r);
      return line && !isFinite(line[0]) ? 'does not rise' : line;
    });
    Object.keys(PS.cases).forEach((name) => {
      const grid = JSON.parse(PS.cases[name].grid || edge[name]);
      const a = C.analysePumpingTest(C.pumpingFromGrid(grid, name + '.xlsx'));
      const th = a.theis, pc = a.papadopulos_cooper, sp = a.spread, dg = a.diagnostic;
      const rec = a.yield_recommendation;
      out.cases[name] = {
        source: a.transmissivity_source, T: a.transmissivity_m2_per_day,
        theis: th ? [th.transmissivity_m2_per_day, th.transmissivity_low_m2_per_day,
          th.transmissivity_high_m2_per_day] : null,
        pc: pc ? [pc.transmissivity_m2_per_day, pc.storativity, pc.alpha, pc.rmse_m,
          pc.transmissivity_low_m2_per_day, pc.transmissivity_high_m2_per_day] : null,
        pc_invalid: a.papadopulos_cooper_invalid,
        boot: bandOf(sp ? sp.bootstrap : null),
        spread: sp ? [sp.safe_yield_low_m3_per_h, sp.safe_yield_high_m3_per_h,
          sp.long_term_low_m3_per_h, sp.holds_at_dry_season, sp.pump_depth_low_m,
          sp.pump_depth_high_m] : null,
        diagnostic: dg ? { t: dg.derivative_time_min, d: dg.derivative_m, slopes: dg.slopes,
          regimes: dg.regimes.map((r) => [r.key, r.start_min, r.end_min, r.slope, r.n_points]),
          plateau: dg.plateau_transmissivity_m2_per_day } : null,
        safe: rec ? rec.safe_yield_m3_per_h : null,
        range_text: rec ? C.yieldRangeText(rec) : null,
        confidence: rec ? rec.confidence : null,
        text: C.spreadParagraphs(a).concat([C.diagnosticText(dg), C.papadopulosCooperText(a),
          C.sustainableSentence(rec, sp) || '']),
      };
    });
    return out;
  }, [PS, Object.fromEntries(Object.entries(R.pumping_cases).map(([k, v]) => [k, v.grid]))]);

  function spreadWithin(a, b, path, tol) {
    if (typeof a === 'number' && typeof b === 'number') {
      return close(a, b, tol) ? null : `${path}: js ${a} vs py ${b}`;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return `${path}: js ${a.length} items vs py ${b.length}`;
      for (let i = 0; i < a.length; i++) {
        const d = spreadWithin(a[i], b[i], `${path}[${i}]`, tol);
        if (d) return d;
      }
      return null;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const k of Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).sort()) {
        if (!(k in a) || !(k in b)) return `${path}.${k}: in one engine only`;
        const d = spreadWithin(a[k], b[k], `${path}.${k}`, tol);
        if (d) return d;
      }
      return null;
    }
    return a === b ? null : `${path}: js ${JSON.stringify(a)} vs py ${JSON.stringify(b)}`;
  }
  Object.keys(PS.mulberry32).forEach((seed) => {
    check(`mulberry32 seed ${seed}: the same 50 draws`,
      JSON.stringify(spreadJs.mulberry32[seed]) === JSON.stringify(PS.mulberry32[seed]),
      `js ${spreadJs.mulberry32[seed].slice(0, 3)} vs py ${PS.mulberry32[seed].slice(0, 3)}`);
  });
  for (const key of ['blocks', 'quantile', 'bessel', 'well_function']) {
    const ref = key === 'quantile' ? PS.quantile.q : PS[key];
    /* the well function sums twelve terms of alternating sign up to 7e6,
     * which carries a last-digit difference in exp or log to 1e-10 */
    const d = spreadWithin(spreadJs[key], ref, key, key === 'well_function' ? 1e-9 : 1e-12);
    check(`pumping spread: ${key}`, d === null, d);
  }
  Object.keys(PS.regimes).forEach((name) => {
    const d = spreadWithin(spreadJs.regimes[name],
      { regimes: PS.regimes[name].regimes, plateau: PS.regimes[name].plateau }, name, 1e-9);
    check(`flow regime of a synthetic ${name} curve`, d === null, d);
  });
  PS.line.forEach((v, i) => {
    const d = spreadWithin(spreadJs.line[i], v.line, v.name, 1e-11);
    check('the Theis curve as a straight line: ' + v.name, d === null, d);
  });
  /* three bands that turn on when the straight line is asked for a refit. Not
   * asked where the search stops on the straight part, the first one's P90 is
   * 2 percent high and the second one's 15; asked before the search, it
   * refuses refits that bend, and the third one's P10 is twice its size. */
  Object.keys(PS.bands).forEach((name) => {
    const d = spreadWithin(spreadJs.bands[name], PS.bands[name].boot, name, 1e-6);
    check('pumping spread, band of ' + name, d === null, d);
  });
  Object.keys(PS.cases).forEach((name) => {
    const js = spreadJs.cases[name], py = Object.assign({}, PS.cases[name]);
    delete py.grid;
    for (const key of Object.keys(py)) {
      let d;
      if (key === 'pc' && py.pc && js.pc) {
        const rel = py.source === 'papadopulos_cooper' ? 1e-6 : 1e-3;
        d = py.pc.length === js.pc.length ? null : `${name}.pc: lengths differ`;
        py.pc.forEach((v, i) => {
          const a = js.pc[i];
          const ok = (v === null || a === null) ? a === v : Math.abs(a - v) <= rel * Math.abs(v);
          if (!ok && !d) d = `${name}.pc[${i}]: js ${a} vs py ${v}`;
        });
      } else {
        d = spreadWithin(js[key], py[key], `${name}.${key}`, key === 'diagnostic' ? 1e-9 : 1e-6);
      }
      check(`pumping spread ${name}: ${key}`, d === null, d);
    }
  });

  // --- the forward model at high contrast, and the starting models ---
  // Under a thin resistive top layer the forward model is rho1 plus an
  // integral that cancels nearly all of it, so an error in the quadrature's
  // Bessel tables reaches the apparent resistivity multiplied by
  // rho1 / rho_a: the browser's former tables, good to 5e-9, were 3e-3 out
  // at 200,000 ohm-m over 3.2. Each forward model the inversion uses is held
  // to 1e-6 relative over the grid, without waiting for the fuzz suite to
  // draw such a case; the grid's thick conductive covers hold the J0 table's
  // panels below 1e-6, without which Wenner was 1.1e-3 out there, to
  // Python's. The starting models are arithmetic on the readings and
  // are held to 1e-12, on soundings whose first spacing was read twice.
  const VF = R.ves_forward;
  const forwardJs = await page.evaluate((VF) => {
    const C = GWT.core;
    return {
      models: VF.models.map((m) => ({
        schlumberger: Array.from(C.forwardSchlumberger(m.rho, m.h, VF.ab2)),
        finite_mn: Array.from(C.forwardSchlumbergerFiniteMn(m.rho, m.h, VF.ab2, VF.mn)),
        wenner: Array.from(C.forwardWenner(m.rho, m.h, VF.ab2)),
      })),
      starts: VF.starting_models.map((c) => C.startingModels(c.ab2, c.rho, c.n_layers)
        .map((start) => [start.rho0, start.h0])),
    };
  }, VF);
  const relGap = (a, b) => Math.abs(a - b) / Math.abs(b);
  for (const kind of ['schlumberger', 'finite_mn', 'wenner']) {
    for (const rho1 of Array.from(new Set(VF.models.map((m) => m.rho[0])))) {
      let worst = { gap: 0, where: '' };
      VF.models.forEach((m, i) => {
        if (m.rho[0] !== rho1) return;
        m[kind].forEach((py, k) => {
          const js = forwardJs.models[i][kind][k];
          const gap = typeof js === 'number' && isFinite(js) ? relGap(js, py) : Infinity;
          if (gap > worst.gap) {
            worst = { gap, where: `h ${m.h[0]} m over ${m.rho[1]} ohm-m, AB/2 ${VF.ab2[k]} m: ` +
              `js ${js} vs py ${py}` };
          }
        });
      });
      check(`forward model ${kind}, a top layer of ${rho1} ohm-m: within 1e-6`,
        worst.gap <= 1e-6, `${worst.gap.toExponential(2)} at ${worst.where}`);
    }
  }
  VF.starting_models.forEach((c, i) => {
    const js = forwardJs.starts[i];
    let d = js.length === c.starts.length ? null : `js ${js.length} starts vs py ${c.starts.length}`;
    c.starts.forEach((start, j) => start.forEach((values, part) => values.forEach((py, k) => {
      const v = js[j] && js[j][part] ? js[j][part][k] : undefined;
      if (!d && !(typeof v === 'number' && relGap(v, py) <= 1e-12)) {
        d = `start ${j} ${part ? 'h0' : 'rho0'}[${k}]: js ${v} vs py ${py}`;
      }
    })));
    check(`starting models, ${c.n_layers} layers, first spacing ${c.ab2[0]} m read twice: ` +
      'within 1e-12', d === null, d);
  });
  // interp to np.interp bit for bit: the edges (a repeated abscissa, one
  // point, NaN) and the interior, where only numpy's order of operations
  // gives numpy's last bit. null in the reference is NaN.
  const interpJs = await page.evaluate((cases) => cases.map((c) => c.x.map((x) =>
    GWT.core.interp(x === null ? NaN : x, c.xp, c.fp))), VF.interp);
  VF.interp.forEach((c, i) => {
    let d = null;
    c.value.forEach((py, k) => {
      const js = interpJs[i][k];
      const same = py === null ? Number.isNaN(js) : js === py;
      if (!d && !same) d = `x ${c.x[k]}: js ${js} vs py ${py}`;
    });
    check(`interp on ${c.xp.length} abscissae from ${c.xp[0]}, ${c.x.length} points: ` +
      'as np.interp', d === null, d);
  });

  // --- the Bessel functions and zeros the quadrature tables are built from ---
  // A zero gone astray barely moves the forward grid above (the panels still
  // integrate to nearly the same sum); it moves only where the quadrature
  // stops, which no fixed sounding need show. So the zeros are held to
  // jn_zeros to a few ulp, and J0 and J1 to scipy: to 1e-15 on [0, 30], and
  // beyond, where scipy 1.17 takes the asymptotic form at cos(x - pi/4) and
  // the port, as 1.18 does, at cos(x) and sin(x), to 2e-14. The former
  // rational approximations were 5e-9 out.
  const VB = R.ves_bessel;
  const besselJs = await page.evaluate((VB) => {
    const C = GWT.core, last = VB.zero_ranks[VB.zero_ranks.length - 1];
    const z0 = C.besselZeros(0, last), z1 = C.besselZeros(1, last);
    return {
      j0: VB.x.map((x) => C.besselJ0(x)), j1: VB.x.map((x) => C.besselJ1(x)),
      zeros0: VB.zero_ranks.map((r) => z0[r - 1]), zeros1: VB.zero_ranks.map((r) => z1[r - 1]),
    };
  }, VB);
  const besselSpans = [['on [0, 30]', (x) => x <= 30, 1e-15],
    [`from 30 to ${Math.round(VB.x[VB.x.length - 1])}`, (x) => x > 30, 2e-14]];
  for (const name of ['j0', 'j1']) {
    for (const [span, inRange, tol] of besselSpans) {
      let worst = { gap: 0, where: '' };
      VB.x.forEach((x, i) => {
        if (!inRange(x)) return;
        const js = besselJs[name][i], py = VB[name][i];
        const gap = typeof js === 'number' && isFinite(js) ? Math.abs(js - py) : Infinity;
        if (gap > worst.gap) worst = { gap, where: `x ${x}: js ${js} vs py ${py}` };
      });
      check(`Bessel ${name.toUpperCase()} ${span}: within ${tol}`, worst.gap <= tol,
        `${worst.gap.toExponential(2)} at ${worst.where}`);
    }
  }
  for (const order of [0, 1]) {
    let worst = { gap: 0, where: '' };
    VB.zero_ranks.forEach((rank, i) => {
      const js = besselJs[`zeros${order}`][i], py = VB[`zeros${order}`][i];
      const gap = typeof js === 'number' && isFinite(js) ? relGap(js, py) : Infinity;
      if (gap > worst.gap) worst = { gap, where: `zero ${rank}: js ${js} vs py ${py}` };
    });
    check(`Bessel J${order} zeros, ${VB.zero_ranks.length} of the first ` +
      `${VB.zero_ranks[VB.zero_ranks.length - 1]}: within 1e-15 relative`,
    worst.gap <= 1e-15, `${worst.gap.toExponential(2)} at ${worst.where}`);
  }

  // --- the inversion's limits, held alike ---
  // What an audit of the VES inversion found (make_reference.py says each):
  // a short sounding is fitted with no more layers than leave it a degree of
  // freedom, and a model it cannot determine is refused in the same words; a
  // fit counts its iterations up to the cap and no further, and its own cache
  // takes it back; a row at AB/2 = 0 is flagged and left out, and interp
  // survives log 0 as numpy's does; and each fit says why it stopped and
  // whether it converged by the stationarity test. Models to 1e-3, as the
  // Rokel inversion is held; layer counts, trials, flags, stops and labels
  // exactly.
  const RF = R.ves_fit;
  check('ves fit: the reference carries the section', !!RF,
    'regenerate tests/webapp/reference.json with make_reference.py');
  if (RF) {
    const fitJs = await page.evaluate((RF) => {
      const C = GWT.core, cfg = C.defaultConfig();
      const sounding = (ab2, rho, id) => ({ sounding_id: id || 'F', ab2: ab2,
        mn: ab2.map(() => NaN), rho_app: rho, array_type: 'schlumberger' });
      const fitDict = (r) => ({ layers: r.model.n_layers, trials: r.trials.map((t) => t[0]),
        rho: r.model.resistivities, h: r.model.thicknesses, err: r.fit_error_percent,
        rho_factor: r.rho_uncertainty_factor, h_factor: r.h_uncertainty_factor,
        converged: r.converged, stopped: r.stopped });
      const short = RF.short.map((c) => {
        const s = sounding(c.ab2, c.rho);
        let refused = null;
        try { C.invertSounding(s, { nLayers: c.asked }); } catch (e) { refused = String(e.message); }
        return { refused: refused, fit: fitDict(C.invertSounding(s)) };
      });
      const start = C.startingModels(RF.capped_ab2, RF.capped_rho, 2)[0];
      const capped = RF.capped.map((c) => {
        const r = C.invertModel(RF.capped_ab2, RF.capped_rho, start.rho0, start.h0,
          'schlumberger', cfg.ves.damping, c.cap);
        return { iterations: r.iterations, converged: r.converged, stopped: r.stopped,
          err: r.err, rho: r.rho, h: r.h };
      });
      /* a full inversion that runs to the cap, and the cache round trip it
       * failed when the count ran one past */
      const capSounding = { sounding_id: 'cap', ab2: [1, 2, 3, 3, 5, 8, 10, 15, 20, 30],
        mn: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        rho_app: [120, 110, 90, 95, 60, 40, 35, 30, 32, 40], array_type: 'schlumberger' };
      const atCap = C.invertSounding(capSounding, { config: cfg });
      const key = C.inversionCacheKey(capSounding, cfg);
      const entry = JSON.parse(JSON.stringify(C.inversionCacheEntry(key, capSounding, atCap)));
      const back = C.inversionFromCache(entry, key, capSounding, cfg);
      const zero = C.readVesSheets([{ name: 'Z', rows: RF.zero_rows }], 'x.xlsx')[0];
      const two = C.readVesSheets([{ name: 'Z', rows: RF.zeros_rows }], 'x.xlsx')[0];
      return {
        short: short, capped: capped,
        at_cap: { iterations: atCap.n_iterations, stopped: atCap.stopped,
          converged: atCap.converged,
          back: back && back.result ? { iterations: back.result.n_iterations,
            stopped: back.result.stopped, converged: back.result.converged,
            rho: back.result.model.resistivities } : null,
          rho: atCap.model.resistivities },
        zero_flags: zero.flags.map((f) => [f.level, f.code, f.message]),
        zero_ab2: zero.ab2, zero_fit: fitDict(C.invertSounding(zero)),
        zeros_flags: two.flags.map((f) => [f.level, f.code, f.message]),
        interp: RF.interp.x.map((x) => C.interp(Math.log(x), RF.interp.xp_raw.map(Math.log),
          RF.interp.fp.map(Math.log))),
        max_iterations: cfg.ves.max_iterations,
      };
    }, RF);
    const nums = (js, py, tol) => Array.isArray(js) && js.length === py.length &&
      py.every((v, i) => close(js[i], v, tol));
    const sameFit = (label, js, py) => {
      check(`${label}: layers and trials`, js.layers === py.layers &&
        JSON.stringify(js.trials) === JSON.stringify(py.trials),
        `js ${js.layers} ${JSON.stringify(js.trials)} vs py ${py.layers} ${JSON.stringify(py.trials)}`);
      if (js.layers !== py.layers) return;
      check(`${label}: model within 1e-3`, nums(js.rho, py.rho, 1e-3) && nums(js.h, py.h, 1e-3) &&
        close(js.err, py.err, 1e-3),
      `js ${JSON.stringify([js.rho, js.h, js.err])}\n     py ${JSON.stringify([py.rho, py.h, py.err])}`);
      check(`${label}: uncertainty factors within 1e-3`,
        nums(js.rho_factor, py.rho_factor, 1e-3) && nums(js.h_factor, py.h_factor, 1e-3),
        `js ${JSON.stringify([js.rho_factor, js.h_factor])}\n     py ` +
        JSON.stringify([py.rho_factor, py.h_factor]));
      check(`${label}: converged and stopped`, js.converged === py.converged &&
        js.stopped === py.stopped,
      `js ${js.converged} ${js.stopped} vs py ${py.converged} ${py.stopped}`);
    };
    RF.short.forEach((c, i) => {
      const js = fitJs.short[i];
      sameFit(`ves fit: ${c.ab2.length} readings`, js.fit, c.fit);
      check(`ves fit: ${c.ab2.length} readings, ${c.asked} layers refused in Python's words`,
        js.refused !== null && js.refused === c.refused, `js ${js.refused}\n     py ${c.refused}`);
    });
    RF.capped.forEach((c, i) => {
      const js = fitJs.capped[i];
      check(`ves fit: max_iterations ${c.cap}: ${c.iterations} counted, and why it stopped`,
        js.iterations === c.iterations && js.stopped === c.stopped &&
        js.converged === c.converged,
        `js ${js.iterations} ${js.stopped} ${js.converged} vs py ${c.iterations} ` +
        `${c.stopped} ${c.converged}`);
      /* A fit stopped after a few iterations is not at a minimum, so the
       * numerical Jacobian carries each platform's last-bit Math.exp/log
       * differences forward, multiplied at every step: about 3e-10 after
       * one iteration and 1.4e-6 after three, between Node 22's V8 and the
       * CI Chromium, while a newer Chromium happened to land inside 1e-6.
       * A different step path would differ by orders more than 1e-4. */
      check(`ves fit: max_iterations ${c.cap}: the model within 1e-4`,
        nums(js.rho, c.rho, 1e-4) && nums(js.h, c.h, 1e-4) && close(js.err, c.err, 1e-4),
        `js ${JSON.stringify([js.rho, js.h, js.err])}\n     py ${JSON.stringify([c.rho, c.h, c.err])}`);
    });
    const cap = fitJs.at_cap;
    check('ves fit: an inversion that runs to the cap counts the cap and no more',
      cap.stopped === 'iteration cap' && cap.iterations === fitJs.max_iterations,
      JSON.stringify(cap));
    check('ves fit: and its own cache takes it back',
      !!cap.back && cap.back.iterations === cap.iterations && cap.back.stopped === cap.stopped &&
      cap.back.converged === cap.converged &&
      JSON.stringify(cap.back.rho) === JSON.stringify(cap.rho), JSON.stringify(cap.back));
    check('ves fit: a row at AB/2 = 0 is read, flagged, word for word',
      JSON.stringify(fitJs.zero_flags) === JSON.stringify(RF.zero_flags) &&
      JSON.stringify(fitJs.zero_ab2) === JSON.stringify(RF.zero_ab2),
      `js ${JSON.stringify(fitJs.zero_flags)}\n     py ${JSON.stringify(RF.zero_flags)}`);
    sameFit('ves fit: the sheet with a row at AB/2 = 0', fitJs.zero_fit, RF.zero_fit);
    check('ves fit: two rows not above 0 are flagged in the plural, word for word',
      JSON.stringify(fitJs.zeros_flags) === JSON.stringify(RF.zeros_flags) &&
      RF.zeros_flags.some((f) => f[1] === 'nonpositive_spacing' && f[2].includes('2 readings')),
      `js ${JSON.stringify(fitJs.zeros_flags)}\n     py ${JSON.stringify(RF.zeros_flags)}`);
    check('ves fit: interp over log abscissae with log 0 among them, as np.interp',
      RF.interp.value.every((py, k) => (py === null ? Number.isNaN(fitJs.interp[k])
        : fitJs.interp[k] === py)),
      `js ${JSON.stringify(fitJs.interp)}\n     py ${JSON.stringify(RF.interp.value)}`);
    check('ves fit: the Rokel inversions stop alike and are labelled alike',
      JSON.stringify(parsed.rokel_stops) === JSON.stringify(RF.rokel_stops),
      `js ${JSON.stringify(parsed.rokel_stops)}\n     py ${JSON.stringify(RF.rokel_stops)}`);
  }

  // --- the chance of a working borehole (PLAN.md step 3.3) ---
  // The numerical pieces (the lognormal tail, the incomplete beta function
  // and its quantile) are written out alike in both engines and held to
  // 1e-9; every odds, band and factor to 1e-9; every sentence and every row
  // of the breakdown word for word. The ground under a point is looked up on
  // the same bundled maps, and the Rokel pair is read with Python's own short
  // ranges, placed by its own coordinates.
  const OD = R.odds;
  const oddsJs = await page.evaluate(async (OD) => {
    const C = GWT.core, D = GWT.data;
    const asInterp = (c) => ({ sounding_id: c.sounding_id, water_zones: c.water_zones,
      layers: c.layers.map((l) => ({ top_m: l.top_m,
        bottom_m: l.bottom_m === null ? Infinity : l.bottom_m, rho: l.rho,
        water_bearing: l.water_bearing })),
      fit_error_percent: c.fit_error_percent, site_easting: null, site_northing: null });
    const asDict = (o) => Object.assign({}, o, { text: C.oddsText(o),
      point_text: C.oddsPointText(o), basis_text: C.oddsBasisText(o), rows: C.oddsRows(o),
      short: C.oddsShort(o), caption: C.oddsTableCaption(o),
      programme_rate: C.programmeRate(o), programme_offer: C.programmeOffer(o) });
    const wider = C.withConfig({ odds: { success_yield_m3_per_h: 3.6 } });
    const productive = OD.cases.filter((c) => c.interp.sounding_id === 'productive' &&
      c.range && c.range.basement_unresolved < 0.1 && c.range.basement_m.p50 === 22.0)[0];
    const sheets = await GWT.support.readXlsx(GWT.support.base64ToBytes(D.samples.rokel.files.ves.b64));
    const soundings = C.readVesSheets(sheets, 'rokel_ves.xlsx');
    const interps = soundings.map((s) => C.interpretModel(s, C.invertSounding(s).model));
    return {
      lognormal: OD.lognormal.map(([q1, q3, t]) => C.lognormalShareAbove(q1, q3, t)),
      beta: OD.beta.map(([a, b, x]) => [C.regularisedBeta(a, b, x), C.betaQuantile(a, b, x)]),
      priors: OD.priors.map(([code, glg]) => C.priorFor(code, glg, 1.0)),
      cases: OD.cases.map((c) => asDict(C.successOdds(asInterp(c.interp), c.range,
        c.ground[0], c.ground[1], C.defaultConfig()))),
      wider: asDict(C.successOdds(Object.assign(asInterp(productive.interp),
        { sounding_id: 'wider' }), productive.range, 'B-L', 'pCm', wider)),
      low_yield: asDict(C.successOdds(Object.assign(asInterp(productive.interp),
        { sounding_id: 'low_yield' }), productive.range, 'U-M/H', 'Qe',
      C.withConfig({ odds: { success_yield_m3_per_h: OD.low_yield.rate } }))),
      ranked_index: C.assessSiting([Object.assign({}, interps[1],
        { sounding_id: interps[0].sounding_id }), interps[0]]).map((s) => s.index),
      ground: OD.ground.map(([lat, lon]) => C.groundAt({ lat: lat, lon: lon })),
      rokel: interps.map((interp, i) => {
        const site = soundings[i].site;
        const latlon = C.pointLatLon(interp, Number(site.utm_zone) || null,
          C.sitePosition(site));
        const ground = C.groundAt(latlon);
        return { latlon: latlon ? [latlon.lat, latlon.lon] : null, ground: ground,
          odds: asDict(C.successOdds(interp, OD.rokel_ranges[i], ground[0], ground[1],
            C.defaultConfig())) };
      }),
      header: C.oddsHeader(),
      refused: [0, -1, NaN].map((rate) => {
        try { C.priorFor('B-L', 'pCm', rate); return false; } catch (e) {
          return /above zero/.test(e.message);
        }
      }),
    };
  }, Object.assign({}, OD, { rokel_ranges: R.ves_range.short }));
  const oddsWithin = (a, b, path, rtol = 1e-9) => {
    if (typeof b === 'number' && typeof a === 'number') {
      return close(a, b, rtol) ? null : `${path}: js ${a} vs py ${b}`;
    }
    if (Array.isArray(b)) {
      if (!Array.isArray(a) || a.length !== b.length) return `${path}: lengths differ`;
      for (let i = 0; i < b.length; i++) {
        const d = oddsWithin(a[i], b[i], `${path}[${i}]`, rtol);
        if (d) return d;
      }
      return null;
    }
    if (b && typeof b === 'object') {
      if (!a || typeof a !== 'object') return `${path}: js ${JSON.stringify(a)}`;
      for (const k of Object.keys(b)) {
        const d = oddsWithin(a[k], b[k], `${path}.${k}`, rtol);
        if (d) return d;
      }
      return null;
    }
    return a === b ? null : `${path}: js ${JSON.stringify(a)} vs py ${JSON.stringify(b)}`;
  };
  check('odds: the lognormal share above a yield',
    oddsWithin(oddsJs.lognormal, OD.lognormal.map((r) => r[3]), 'lognormal') === null,
    oddsWithin(oddsJs.lognormal, OD.lognormal.map((r) => r[3]), 'lognormal'));
  check('odds: the incomplete beta function and its quantile',
    oddsWithin(oddsJs.beta, OD.beta.map((r) => [r[3], r[4]]), 'beta') === null,
    oddsWithin(oddsJs.beta, OD.beta.map((r) => [r[3], r[4]]), 'beta'));
  OD.priors.forEach(([code, glg, py], i) => {
    const d = oddsWithin(oddsJs.priors[i], py, `prior ${code}/${glg}`);
    check(`odds: the prior row and rate for ${code} on ${glg}`, d === null, d);
  });
  OD.cases.forEach((c, i) => {
    const name = `${c.interp.sounding_id} / ${c.range ? JSON.stringify(c.range) : 'no range'}` +
      ` / ${c.ground.join(' on ')}`;
    const d = oddsWithin(oddsJs.cases[i], c.odds, name);
    check(`odds ${i}: ${name}`, d === null, d);
  });
  {
    const d = oddsWithin(oddsJs.wider, OD.wider, 'wider');
    check('odds: success defined at 3.6 m3/h moves the prior', d === null, d);
  }
  {
    // a prior near 1, whose 90th percentile bisects to exactly 1: the band is
    // held inside (0, 1), where it was NaN carried through the odds
    const d = oddsWithin(oddsJs.low_yield, OD.low_yield.odds, 'low_yield');
    check(`odds: success at ${OD.low_yield.rate} m3/h on the coastal sands keeps its band`,
      d === null && Number.isFinite(oddsJs.low_yield.high) &&
      !oddsJs.low_yield.text.join(' ').includes('nan'), d || oddsJs.low_yield.text[0]);
  }
  // the suitability rows name their point by position, which the pages pair
  // the odds with: two points can share an id
  check('odds: each suitability row names its point by position',
    JSON.stringify(oddsJs.ranked_index) === JSON.stringify(OD.ranked_index),
    `js ${JSON.stringify(oddsJs.ranked_index)} vs py ${JSON.stringify(OD.ranked_index)}`);
  OD.ground.forEach(([lat, lon, py], i) => {
    check(`odds: the ground under ${lat}, ${lon}`,
      JSON.stringify(oddsJs.ground[i]) === JSON.stringify(py),
      `js ${JSON.stringify(oddsJs.ground[i])} vs py ${JSON.stringify(py)}`);
  });
  // the Rokel interpretations are each engine's own inversion, which agree
  // to parity's model tolerance (a few parts in 1e7 here), not to the bit
  OD.rokel.forEach((py, i) => {
    const d = oddsWithin(oddsJs.rokel[i], py, `rokel[${i}]`, 1e-6);
    check(`odds: Rokel ${py.odds.sounding_id}, placed by its coordinates`, d === null, d);
  });
  check('odds: a success yield of nothing is refused, as Python refuses it',
    oddsJs.refused.every(Boolean), JSON.stringify(oddsJs.refused));
  check('odds: the breakdown header', JSON.stringify(oddsJs.header) === JSON.stringify(OD.header),
    JSON.stringify(oddsJs.header));

  // The cost as a distribution (PLAN.md step 3.4). Every number is drawn
  // from the range of models' generator and worked out with sums, products,
  // quotients and square roots, which both engines round alike, so a short
  // run and a run at the default sample count are both held to the bit: a
  // tolerance, even 1e-9, let a VAT worked out in another order through on
  // the default run. The words and rows are compared word for word.
  const CR = R.cost_range;
  const costJs = await page.evaluate((CR) => {
    const C = GWT.core;
    const flat = (rates) => rates.map((r) => Object.assign({}, r,
      { min_usd: r.unit_cost_usd, max_usd: r.unit_cost_usd }));
    const ratesFor = (spec) => {
      let rates = C.loadRates();
      if (spec.flat) rates = flat(rates);
      const edits = new Map(spec.edits || []);
      return rates.map((r) => (edits.has(r.code) ? C.rateWithLikely(r, edits.get(r.code)) : r));
    };
    const depthFor = (spec) => (spec.depth ? CR.depth : null);
    const single = (spec, samples) => {
      const d = C.sampleCost(C.costingInputs(spec.inputs), ratesFor(spec),
        Object.assign({}, spec.pct || {}, { depth: depthFor(spec),
          successProbability: spec.p === undefined ? 1.0 : spec.p,
          oddsSource: spec.sid === undefined ? null : spec.sid, samples }));
      return { dist: d, text: C.costRangeText(d), rows: C.costRangeRows(d) };
    };
    const programme = (spec, samples) => {
      const d = C.sampleProgrammeCost(C.costingInputs(spec.inputs), spec.n,
        Object.assign({}, spec.pct || {}, { rates: ratesFor(spec),
          successRatePercent: spec.rate,
          interSiteDistanceKm: spec.km === undefined ? 15.0 : spec.km,
          depth: depthFor(spec), samples }));
      return { dist: d, text: C.programmeRangeText(d), rows: C.programmeRangeRows(d) };
    };
    const shortOf = (spec) => (spec.samples === undefined ? CR.short_samples : spec.samples);
    const cases = {}, programmes = {}, defaults = {};
    Object.keys(CR.cases).forEach((k) => { cases[k] = single(CR.cases[k].spec, shortOf(CR.cases[k].spec)); });
    Object.keys(CR.programmes).forEach((k) => {
      programmes[k] = programme(CR.programmes[k].spec, shortOf(CR.programmes[k].spec));
    });
    Object.keys(CR.default).forEach((k) => { defaults[k] = single(CR.cases[k].spec); });
    const programmeDefault = {};
    Object.keys(CR.programme_default).forEach((k) => {
      programmeDefault[k] = programme(CR.programmes[k].spec);
    });
    let refused = 0;
    [0, -0.1, 1.5].forEach((p) => {
      try { C.sampleCost(C.costingInputs({ total_depth_m: 30 }), null, { successProbability: p }); }
      catch (e) { refused += 1; }
    });
    return {
      rates: C.loadRates().map((r) => [r.code].concat(C.rateTriangle(r), [r.spread_group])),
      edits: CR.edits.map((e) => {
        const rate = C.loadRates().find((r) => r.code === e[0]);
        return [e[0], e[1], C.rateTriangle(C.rateWithLikely(rate, e[1]))];
      }),
      triangles: CR.triangles.map((t) => t.slice(0, 4).concat([C.triangleQuantile(t[0], t[1], t[2], t[3])])),
      failures: CR.failures.map((f) => {
        const table = C.failuresTable(f[0], f[1]);
        const running = table[1];
        return [f[0], f[1], table[0], running.length, running[running.length - 1],
          running[Math.floor(running.length / 2)]];
      }),
      depth_draws: CR.depth_draws.map((d) => [d[0], C.depthDraw(CR.depth, d[0])]),
      spreads: CR.rokel_ranges.map((r) => C.depthSpread(r, C.defaultConfig())),
      header: C.costRangeHeader(),
      cases, programmes, defaults, programmeDefault, refused,
    };
  }, Object.assign({}, CR, { rokel_ranges: R.ves_range.short }));
  // numbers to rtol (0 is to the bit), everything else exactly; the first
  // difference is named
  const costWithin = (a, b, path, rtol) => {
    if (typeof b === 'number') {
      const ok = typeof a === 'number' &&
        (rtol === 0 ? Object.is(a, b) : Math.abs(a - b) <= rtol * Math.max(1, Math.abs(b)));
      return ok ? null : `${path}: js ${a} vs py ${b}`;
    }
    if (Array.isArray(b)) {
      if (!Array.isArray(a) || a.length !== b.length) return `${path}: length`;
      for (let i = 0; i < b.length; i++) {
        const d = costWithin(a[i], b[i], `${path}[${i}]`, rtol);
        if (d) return d;
      }
      return null;
    }
    if (b && typeof b === 'object') {
      if (!a || typeof a !== 'object') return `${path}: missing`;
      for (const k of Object.keys(b)) {
        const d = costWithin(a[k], b[k], `${path}.${k}`, rtol);
        if (d) return d;
      }
      return null;
    }
    return a === b ? null : `${path}: js ${JSON.stringify(a)} vs py ${JSON.stringify(b)}`;
  };
  [['the catalogue\'s triangles and groups', costJs.rates, CR.rates],
    ['an edited rate keeps its relative spread', costJs.edits, CR.edits],
    ['the triangle\'s inverse', costJs.triangles, CR.triangles],
    ['the table of dry attempts', costJs.failures, CR.failures],
    ['a depth drawn between the quantiles', costJs.depth_draws, CR.depth_draws],
    ['the table header', costJs.header, CR.header],
  ].forEach(([name, js, py]) => {
    const d = costWithin(js, py, name, 0);
    check(`cost range: ${name}, to the bit`, d === null, d);
  });
  {
    const d = costWithin(costJs.spreads, CR.spreads, 'spreads', 1e-4);
    check('cost range: the depth each Rokel range hands the costing', d === null, d);
  }
  Object.keys(CR.cases).forEach((name) => {
    const d = costWithin(costJs.cases[name], CR.cases[name].short, name, 0);
    check(`cost range ${name}: a short run to the bit, every sentence word for word`,
      d === null, d);
  });
  Object.keys(CR.programmes).forEach((name) => {
    const d = costWithin(costJs.programmes[name], CR.programmes[name].short, name, 0);
    check(`cost range, programme ${name}: a short run to the bit`, d === null, d);
  });
  Object.keys(CR.default).forEach((name) => {
    const d = costWithin(costJs.defaults[name], CR.default[name], name, 0);
    check(`cost range ${name}: the default run to the bit`, d === null, d);
  });
  Object.keys(CR.programme_default).forEach((name) => {
    const d = costWithin(costJs.programmeDefault[name], CR.programme_default[name], name, 0);
    check(`cost range, programme ${name}: the default run to the bit`, d === null, d);
  });
  check('cost range: a chance of success outside (0, 1] is refused, as Python refuses it',
    costJs.refused === 3, `refused ${costJs.refused} of 3`);

  // The value of one more measurement (PLAN.md step 3.5). Both engines are
  // given the same odds, the odds section's own dicts, so this holds the
  // preposterior analysis alone: the even spread's bisection, the readings,
  // the decision before and after, the value and every sentence and row. The
  // spread goes through exp and pow, which the two engines' libraries may
  // round a last bit apart, so numbers are held to 1e-9 and words exactly.
  const VM = R.measurement;
  const valueJs = await page.evaluate((VM) => {
    const C = GWT.core;
    const asDict = (v) => Object.assign({}, v, { summary: C.measurementSummary(v),
      text: C.measurementText(v), basis: C.measurementBasis(v),
      reading_rows: C.measurementReadingRows(v),
      decision_header: C.measurementDecisionHeader(v),
      decision_rows: C.measurementDecisionRows(v),
      readings_caption: C.measurementReadingsCaption(v) });
    let refused = 0;
    [[1.0, 0.5, 5000, 2000], [0.5, 0.0, 5000, 2000], [0.5, 0.5, 5000, 0]].forEach((a) => {
      try { C.preposterior(a[0], a[1], a[2], a[3], []); } catch (e) { refused += 1; }
    });
    try { C.measurementCostUsd('borehole'); } catch (e) { refused += 1; }
    return {
      spreads: VM.spreads.map(([ratios]) => {
        const e = C.evenSpread(ratios);
        return [ratios, e === null ? null : [e.dry, e.wet]];
      }),
      preposterior: VM.preposterior.map(([p, q, c, d, classes]) =>
        [p, q, c, d, classes, C.preposterior(p, q, c, d, classes)]),
      surveys: VM.surveys.map((s) => ({ odds: s.odds, ranking: s.ranking,
        values: C.measurementValues(s.odds, s.ranking, VM.costs[0], VM.costs[1]).map(asDict) })),
      reading_header: C.measurementReadingHeader(),
      decision_caption: C.measurementDecisionCaption(),
      costs: [C.measurementCostUsd('sounding'), C.measurementCostUsd('profiling')],
      refused,
    };
  }, VM);
  {
    const d = oddsWithin(valueJs.spreads, VM.spreads, 'spreads');
    check(`measurement: the even spread of ${VM.spreads.length} sets of ratios, to 1e-9`,
      d === null, d);
  }
  {
    const d = oddsWithin(valueJs.preposterior, VM.preposterior, 'preposterior');
    check('measurement: the worked example, both sides, a tie, the extremes and no readings',
      d === null, d);
  }
  VM.surveys.forEach((s, i) => {
    const name = s.odds.map((o) => o.sounding_id).join(' against ') +
      (s.odds.length === 1 ? ' alone' : '') + ` (ranked ${s.ranking.join(', ')})`;
    const d = oddsWithin(valueJs.surveys[i], s, `survey ${i}`);
    check(`measurement ${i}: ${name}, every figure to 1e-9 and every sentence word for word`,
      d === null, d);
  });
  check('measurement: the readings header and the decision caption',
    JSON.stringify([valueJs.reading_header, valueJs.decision_caption]) ===
      JSON.stringify([VM.reading_header, VM.decision_caption]),
    JSON.stringify(valueJs.reading_header));
  check('measurement: impossible chances, costs and kinds are refused, as Python refuses them',
    valueJs.refused === 4, `refused ${valueJs.refused} of 4`);
  check('measurement: the costs of a sounding and a profiling line, from field.yaml',
    JSON.stringify(valueJs.costs) === JSON.stringify(VM.surveys[0].values.map((v) => v.cost_usd)),
    JSON.stringify(valueJs.costs));

  // Costing, siting and the value of a measurement: the cases an audit of
  // the two engines found, each run from the spec make_reference.py wrote.
  // The suitability fit on the water layer and not on what rounding a zone
  // adds; the tie on the gap as printed, and equal weighted scores ranked by
  // sounding id rather than by a last bit; two points at the same odds, and
  // a reading whose factor is exactly the threshold, kept on the chances in
  // both engines whatever the costs; the no water, no pay price on dry
  // attempts; and the cost and programme tables rounded half to even.
  // Numbers are held to 1e-9 (the even spread goes through exp and pow) and
  // every word and table cell exactly.
  const CS = R.costing_siting;
  const csJs = await page.evaluate((CS) => {
    const C = GWT.core;
    const asDict = (v) => Object.assign({}, v, { summary: C.measurementSummary(v),
      text: C.measurementText(v), basis: C.measurementBasis(v),
      reading_rows: C.measurementReadingRows(v),
      decision_header: C.measurementDecisionHeader(v),
      decision_rows: C.measurementDecisionRows(v),
      readings_caption: C.measurementReadingsCaption(v) });
    const suitRows = (results) => results.map((r) => [r.sounding_id, r.suitability, r.grade,
      r.confidence, r.rank, r.components.resistivity_fit, r.rationale]);
    const layered = CS.specs.water_layer.map(([sid, rho, thick]) =>
      C.interpretModel(null, C.layeredModel(rho, thick,
        { fit_error_percent: 3.0, sounding_id: sid })));
    const bare = CS.specs.last_bit.map(([sid, dtb, c]) => ({
      sounding_id: sid, water_zones: [], layers: [], aquifer_thickness_m: 0.0,
      depth_to_basement_m: dtb, confidence: c, site_easting: null, site_northing: null }));
    const lastBit = C.assessSiting(bare);
    const scored = (sid, s, c, rank) => ({ sounding_id: sid, suitability: s, grade: 'Good',
      components: { aquifer_thickness: 1.0, resistivity_fit: 1.0, overburden: 1.0,
        basal_fracture: 1.0 }, rationale: 'Driven by ' + sid + '.', rank: rank,
      confidence: c });
    const [completed, dry] = CS.specs.same_odds_costs[0];
    return {
      water_layer: {
        zones: layered.map((i) => i.water_zones),
        ranked: suitRows(C.assessSiting(layered)),
      },
      last_bit: { ranked: suitRows(lastBit), tie: C.rankingTie(lastBit),
        preference: C.rankInterpretations(bare).map((i) => i.sounding_id) },
      gaps: CS.specs.gaps.map(([[s1, c1], [s2, c2], within]) => {
        const pair = [scored('VES-1', s1, c1, 1), scored('VES-2', s2, c2, 2)];
        const points = pair.map((r, k) => ({ label: r.sounding_id, easting: 178000.0 + 50 * k,
          northing: 1000000.0, value: C.pyRound(r.suitability * r.confidence, 1),
          kind: 'Good', rank: r.rank }));
        return { tied: C.tiedLeaders(pair, within) !== null,
          tie: C.rankingTie(pair, within), verdict: C.suitabilityVerdict(pair, within),
          map_tie: C.suitabilityMapState(points).tie };
      }),
      same_odds: CS.same_odds.map((s) => ({ odds: s.odds,
        values: C.measurementValues(s.odds, [0, 1], completed, dry).map(asDict) })),
      threshold: CS.specs.same_odds_costs.map(([c, d]) =>
        C.measurementValues(CS.threshold_odds, [0, 1], c, d).map(asDict)),
      alternatives: C.measurementValues(CS.tied_alternatives, [0, 1, 2], 5000.0, 2000.0)
        .map(asDict),
      estimates: CS.specs.estimates.map(([depth, km, vat]) => {
        const e = C.estimateBoreholeCost(C.costingInputs({ total_depth_m: depth,
          mobilisation_distance_km: km }), null, { vatPercent: vat });
        return {
          dry_attempt_direct_usd: e.dry_attempt_direct_usd,
          dry_attempt_price_usd: e.dry_attempt_price_usd,
          price_with_vat_usd: e.price_with_vat_usd,
          per_successful: CS.specs.rates.map((r) => e.price_per_successful_well_usd(r)),
          per_successful_whole: CS.specs.rates.map((r) =>
            e.price_per_successful_well_usd(r, e.price_with_vat_usd)),
          summary_rows: C.costSummaryRows(e),
        };
      }),
      refused: (() => {
        const e = C.estimateBoreholeCost(C.costingInputs({ total_depth_m: 60.0 }));
        let n = 0;
        [[80.0, -1.0], [80.0, NaN], [80.0, Infinity], [80.0, '5'], [0.0, null]].forEach(([r, f]) => {
          try { e.price_per_successful_well_usd(r, f); } catch (err) { n += 1; }
        });
        return n;
      })(),
      programmes: CS.specs.programmes.map(([depth, km, wells, rate, vat]) => {
        const p = C.estimateProgrammeCost(C.costingInputs({ total_depth_m: depth,
          mobilisation_distance_km: km }), wells, { successRatePercent: rate, vatPercent: vat });
        return { dry_attempt_cost_usd: p.dry_attempt_cost_usd,
          transport_cost_usd: p.transport_cost_usd, summary_rows: C.programmeSummaryRows(p) };
      }),
    };
  }, CS);
  {
    let d = oddsWithin(csJs.water_layer, CS.water_layer, 'water_layer');
    check('siting: the resistivity fit reads the water layer, not the slices rounding a zone adds',
      d === null, d);
    d = oddsWithin(csJs.last_bit, CS.last_bit, 'last_bit');
    check('siting: equal weighted scores a last bit apart are ranked by sounding id, ' +
      'in the scorecard and the preference table', d === null, d);
    CS.gaps.forEach((ref, i) => {
      const [[s1, c1], [s2, c2], within] = CS.specs.gaps[i];
      const g = oddsWithin(csJs.gaps[i], ref, `gaps[${i}]`);
      check(`siting: ${s1} x ${c1} against ${s2} x ${c2} on a ${within}-point margin, ` +
        'tied or not on the gap as printed, in the text, verdict and map', g === null, g);
    });
    CS.same_odds.forEach((ref, i) => {
      const [code, glg, rho, err] = CS.specs.same_odds[i];
      const g = oddsWithin(csJs.same_odds[i], ref, `same_odds[${i}]`);
      check(`measurement: two points alike on ${code || 'no class'} / ${glg || 'no unit'} ` +
        `at ${rho} ohm-m and ${err}% keep the first-ranked point, every figure and sentence`,
        g === null, g);
    });
    CS.threshold.forEach((ref, i) => {
      const g = oddsWithin(csJs.threshold[i], ref, `threshold[${i}]`);
      check(`measurement: a reading at the threshold keeps the choice at costs ${
        CS.specs.same_odds_costs[i].map((x) => Math.round(x)).join(' and ')}`, g === null, g);
    });
    d = oddsWithin(csJs.alternatives, CS.alternatives, 'alternatives');
    check('measurement: alternatives at the same odds take the higher ranked', d === null, d);
    CS.estimates.forEach((ref, i) => {
      const [depth, km, vat] = CS.specs.estimates[i];
      const g = oddsWithin(csJs.estimates[i], ref, `estimates[${i}]`, 1e-12);
      check(`costing: ${depth} m, ${km} km, VAT ${vat}%: no water no pay on dry attempts, and ` +
        'the summary rows half to even', g === null, g);
    });
    check('costing: a failure priced below 0, as no number or as text, and a success rate ' +
      'of 0, are refused as Python refuses them', csJs.refused === CS.refused,
      `js refused ${csJs.refused}, py ${CS.refused}`);
    CS.programmes.forEach((ref, i) => {
      const [depth, km, wells, rate, vat] = CS.specs.programmes[i];
      const g = oddsWithin(csJs.programmes[i], ref, `programmes[${i}]`, 1e-12);
      check(`costing: a programme of ${wells} at ${rate}% (${depth} m, ${km} km, VAT ${vat}%), ` +
        'its summary rows half to even', g === null, g);
    });
  }

  // One way of reporting uncertainty (PLAN.md step 3.6). Both engines are
  // handed the same results - the drilling depth's quantiles, hand-built
  // pumping bands, the odds and cost sections' own dicts - and every decision
  // number is compared field by field and its line word for word, then the
  // numbers each report asks a decision on and the gate's requirement over
  // them.
  const DN = R.decisions;
  const decisionJs = await page.evaluate((DN) => {
    const C = GWT.core;
    const asDict = (d) => (d ? Object.assign({}, d, { text: C.decisionText(d) }) : null);
    return {
      format: DN.format.map((f) => C.decisionText(f.d)),
      depth: DN.depth.map((c) => asDict(C.depthDecision(c.interp, c.range, C.defaultConfig()))),
      pumping: DN.pumping.map((c) => [asDict(C.yieldDecision(c.analysis)),
        asDict(C.pumpDecision(c.analysis, c.depth, c.moved))]),
      odds: DN.odds.map((c) => asDict(C.oddsDecision(c.odds))),
      cost: DN.cost.map((c) => asDict(C.costDecision(c.dist, c.estimate))),
      numbers: DN.numbers.map((c) => C.decisionNumbers(c.state, c.report).map(asDict)),
      gate: DN.gate.map((c) => C.assessReadiness(c.state, c.report).requirements
        .filter((r) => r.key === 'decision_bands').map((r) => [r.state, r.detail])),
    };
  }, DN);
  const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check(`decisions: the one line, with a band and with none (${DN.format.length})`,
    sameJson(decisionJs.format, DN.format.map((f) => f.text)), JSON.stringify(decisionJs.format));
  DN.depth.forEach((c, i) => {
    check(`decisions: drilling depth at ${c.interp.sounding_id}, range ${c.case}`,
      sameJson(decisionJs.depth[i], c.d), JSON.stringify(decisionJs.depth[i]));
  });
  DN.pumping.forEach((c, i) => {
    check(`decisions: yield and pump intake, ${c.case}` +
      (c.moved ? `, intake at ${c.depth} m by the ${c.moved}` : ''),
    sameJson(decisionJs.pumping[i], [c.yield, c.pump]), JSON.stringify(decisionJs.pumping[i]));
  });
  DN.odds.forEach((c, i) => {
    check(`decisions: odds at ${c.odds.sounding_id} (${c.odds.status})`,
      sameJson(decisionJs.odds[i], c.d), JSON.stringify(decisionJs.odds[i]));
  });
  DN.cost.forEach((c, i) => {
    check(`decisions: cost ${i}, ${c.dist ? 'sampled' : (c.estimate ? 'the bill alone' : 'none')}`,
      sameJson(decisionJs.cost[i], c.d), JSON.stringify(decisionJs.cost[i]));
  });
  DN.numbers.forEach((c, i) => {
    check(`decisions: the numbers of the ${c.case} report`,
      sameJson(decisionJs.numbers[i], c.d), JSON.stringify(decisionJs.numbers[i]));
  });
  DN.gate.forEach((c, i) => {
    check(`decisions: the gate's decision bands, ${c.case}`,
      sameJson(decisionJs.gate[i], c.req), JSON.stringify(decisionJs.gate[i]));
  });

  // --- The browser's inflate (PLAN.md step 4.1) ---
  // A DEFLATE-compressed elevation model is decoded in the browser by
  // gwt-core.js's own inflate, because the worker's tasks are synchronous.
  // Each committed block (tests/webapp/fixtures/zlib_streams.json, served
  // through the harness's overlay rather than copied into reference.json)
  // has to get the Python reader's verdict under the bounded rule - read
  // only when the whole stream is valid and holds between the bytes the
  // block needs and one full block - and, where it is read, the same bytes.
  // Chromium's own DecompressionStream inflates every block that is read a
  // third way, given the stream without what a writer left after it.
  const INF = R.inflate;
  const inflateJs = await page.evaluate(async () => {
    const C = GWT.core, S = GWT.support;
    const streams = await (await fetch('/__fixtures/zlib_streams.json')).json();
    const out = [];
    for (const s of streams) {
      const bytes = S.base64ToBytes(s.b64);
      let mine, platform = null;
      try {
        const block = C.inflateZlib(bytes, s.expected, s.full);
        mine = { verdict: 'accepted', sha256: C.sha256Hex(block), length: block.length };
      } catch (e) {
        mine = { verdict: e && e.code ? e.code : 'threw ' + String(e), sha256: null, length: null };
      }
      if (mine.verdict === 'accepted') {
        try {
          const inflated = new Blob([bytes.subarray(0, bytes.length - s.junk)]).stream()
            .pipeThrough(new DecompressionStream('deflate'));
          const all = new Uint8Array(await new Response(inflated).arrayBuffer());
          platform = all.length >= s.expected && all.length <= s.full
            ? C.sha256Hex(all.subarray(0, s.expected)) : `${all.length} bytes`;
        } catch (e) {
          platform = 'refused: ' + String(e);
        }
      }
      out.push({ name: s.name, mine, platform });
    }
    return out;
  });
  check(`inflate: the page fetched the ${INF.length} committed blocks the reference describes`,
    inflateJs.length === INF.length && inflateJs.every((r, i) => r.name === INF[i].name),
    `${inflateJs.length} blocks`);
  INF.forEach((ref, i) => {
    const got = inflateJs[i] || { mine: null };
    check(`inflate: ${ref.name} - ${ref.verdict === 'accepted' ? `read, ${ref.length} bytes` : ref.verdict}`,
      sameJson(got.mine, { verdict: ref.verdict, sha256: ref.sha256, length: ref.length }),
      JSON.stringify(got.mine));
  });
  {
    const read = inflateJs.filter((r) => r.mine.verdict === 'accepted');
    const unlike = read.filter((r) => r.platform !== r.mine.sha256);
    check(`inflate: DecompressionStream gives the same bytes for all ${read.length} blocks read`,
      read.length > 0 && unlike.length === 0,
      unlike.map((r) => `${r.name}: ${r.platform}`).join('; '));
  }

  // --- GeoTIFF reader (PLAN.md step 4.1) ---
  // The browser reads an elevation model with its own GeoTIFF reader, the
  // twin of groundwater/geotiff.py, rule for rule. Every committed fixture
  // (tests/webapp/fixtures/dem, served through the harness's overlay rather
  // than copied into reference.json) is read here as the page reads one:
  // the ranges the layout asks for given the first 16 bytes; the layout,
  // field for field; a refusal's id and sentence, word for word; and the
  // read, held exactly - every value of a file of up to 8 x 8 cells and
  // otherwise a digest of them (float64 little-endian, NaN as one NaN, signs
  // of zero kept) and ten cells by Object.is, the reasons of the per-sample
  // rule under the elevation layer's bounds, and the axes by digest with
  // their ends and step. Nothing here has a tolerance: the readers' rules
  // are integer and IEEE operations both engines make alike.
  const GT = R.geotiff;
  const geotiffJs = await page.evaluate(async ({ names, bounds }) => {
    const C = GWT.core;
    /* a number as reference.json carries it: NaN as null, and the
     * infinities and -0 as strings, which JSON cannot hold */
    const number = (v) => (v !== v ? null : v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity'
      : Object.is(v, -0) ? '-0' : v);
    const compact = (values) => JSON.stringify(Array.prototype.map.call(values, number));
    const sha = (bytes) => C.sha256Hex(bytes);
    const digest = (values) => {
      const bytes = new Uint8Array(values.length * 8), view = new DataView(bytes.buffer);
      for (let i = 0; i < values.length; i++) {
        if (values[i] !== values[i]) {
          view.setUint32(8 * i, 0, true);
          view.setUint32(8 * i + 4, 0x7FF80000, true);
        } else {
          view.setFloat64(8 * i, values[i], true);
        }
      }
      return sha(bytes);
    };
    const FLOATS = ['x0', 'y0', 'sx', 'sy', 'nodata'];
    const out = [];
    for (const name of names) {
      const bytes = new Uint8Array(await (await fetch('/__fixtures/dem/' + name)).arrayBuffer());
      const entry = { name };
      try {
        const need = C.geotiffLayout(name, bytes.length, [[0, bytes.subarray(0, 16)]]);
        entry.need = Array.isArray(need) ? JSON.stringify(need) : 'layout';
      } catch (e) {
        entry.need = e && e.ident ? e.ident : 'threw ' + String(e);
      }
      let layout, read;
      try {
        layout = C.geotiffLayout(name, bytes.length, [[0, bytes]]);
        entry.layout = {};
        for (const [key, value] of Object.entries(layout)) {
          entry.layout[key] = FLOATS.includes(key) && value !== null ? number(value) : value;
        }
        read = C.readGeoTiff(bytes, name);
      } catch (e) {
        entry.refused = e && e.ident ? [e.ident, e.message] : ['threw', String(e)];
        out.push(entry);
        continue;
      }
      const reasons = new Uint8Array(layout.width * layout.height);
      const across = layout.tiled ? Math.ceil(layout.width / layout.blockWidth) : 1;
      for (const [index, offset, length, rows] of C.blockRanges(layout, 0, layout.height, 0, layout.width)) {
        const block = C.decodeTiffBlock(layout, index, bytes.subarray(offset, offset + length), rows, bounds);
        const top = Math.floor(index / across) * layout.blockHeight, left = (index % across) * layout.blockWidth;
        for (let r = 0; r < block.rows; r++) {
          for (let c = 0; c < block.cols; c++) {
            reasons[(top + r) * layout.width + left + c] = 48 + block.reasons[r * block.cols + c];
          }
        }
      }
      const z = read.z, n = z.length;
      if (n <= 64) {
        entry.values = compact(z);
        entry.reasons = String.fromCharCode.apply(null, Array.from(reasons));
      } else {
        const spots = [];
        for (let k = 0; k < 10; k++) spots.push(z[Math.floor(k * (n - 1) / 9)]);
        entry.values = { digest: digest(z), spots: compact(spots) };
        entry.reasons = sha(reasons);
      }
      entry.axes = { x: digest(read.x), y: digest(read.y), ends: compact([read.x[0], read.x[read.x.length - 1],
        layout.sx, read.y[0], read.y[read.y.length - 1], layout.sy]) };
      out.push(entry);
    }
    return out;
  }, { names: GT.files.map((f) => f.name), bounds: GT.bounds });
  check(`geotiff: every committed fixture (${DEM_NAMES.length}) is in the reference and was read by the page`,
    sameJson(DEM_NAMES, GT.files.map((f) => f.name)) && geotiffJs.length === GT.files.length,
    `on disk ${JSON.stringify(DEM_NAMES)}\n     reference ${JSON.stringify(GT.files.map((f) => f.name))}`);
  GT.files.forEach((ref, i) => {
    const got = geotiffJs[i] || {};
    check(`geotiff: ${ref.name} - the bytes asked for given its first 16`, got.need === ref.need,
      `js ${got.need}\n     py ${ref.need}`);
    if (ref.layout !== undefined) {
      const want = JSON.parse(ref.layout), keys = Object.keys(want).sort();
      const unlike = keys.filter((k) => !sameJson(got.layout && got.layout[k], want[k]));
      check(`geotiff: ${ref.name} - the layout`,
        got.layout !== undefined && sameJson(Object.keys(got.layout).sort(), keys) && unlike.length === 0,
        got.layout === undefined ? 'no layout' : unlike.map((k) =>
          `${k}: js ${JSON.stringify(got.layout[k])}, py ${JSON.stringify(want[k])}`).join('; ') ||
          `keys: js ${JSON.stringify(Object.keys(got.layout).sort())}`);
    }
    if (ref.refused !== undefined) {
      check(`geotiff: ${ref.name} - refused (${ref.refused[0]})`, sameJson(got.refused, ref.refused),
        `js ${JSON.stringify(got.refused)}\n     py ${JSON.stringify(ref.refused)}`);
      return;
    }
    // lists of numbers travel as compact JSON, compared number by number with
    // Object.is once parsed (NaN is null on both sides, the infinities and -0
    // strings), since Python writes 171.0 where JavaScript writes 171
    const sameNumbers = (a, b) => {
      if (typeof a !== 'string' || typeof b !== 'string') return false;
      const x = JSON.parse(a), y = JSON.parse(b);
      return x.length === y.length && x.every((v, k) => Object.is(v, y[k]));
    };
    const same = {
      values: (a, b) => (typeof b === 'string' ? sameNumbers(a, b)
        : !!a && a.digest === b.digest && sameNumbers(a.spots, b.spots)),
      reasons: (a, b) => a === b,
      axes: (a, b) => !!a && a.x === b.x && a.y === b.y && sameNumbers(a.ends, b.ends),
    };
    const parts = ['values', 'reasons', 'axes'].filter((k) => !same[k](got[k], ref[k]));
    check(`geotiff: ${ref.name} - its values, reasons and axes`, !got.refused && parts.length === 0,
      got.refused ? `js refused: ${JSON.stringify(got.refused)}` : parts.map((k) =>
        `${k}: js ${JSON.stringify(got[k])}, py ${JSON.stringify(ref[k])}`).join('\n     '));
  });

  // --- Elevation models (PLAN.md step 4.1) ---
  // The browser's elevation layer (C.elevationFile, C.terrainCredit,
  // C.fileNotes, C.windowCentre, C.planElevationWindow,
  // C.elevationBlockRanges, C.readElevationWindow), the twin of
  // groundwater/mapping/elevation.py, on the windows of ELEVATION_WINDOWS in
  // make_reference.py, each run as the page runs it: the files opened for
  // their layouts, the set credited, the window centred and planned, only
  // the ranges the plan names read, and the window read. The committed
  // fixtures come through the harness's overlay, a damaged header as a
  // fixture with a few bytes patched here; an .hgt tile is made here
  // by the integer arithmetic the reference made it with, for the ranges
  // the plan reads and no others. Held exactly: each file's source and
  // notes or its refusal; the label, credit, notice, surface note and sea
  // rule; the prompts; the plan (half sizes, offsets, missing tiles, edges,
  // every block, edge blocks included, and every read); the grid by a digest
  // that keeps signs of zero and ten cells by Object.is, the reason codes
  // and the assumed-sea mask cell by cell, the counts, coverage, read report
  // and credit line; and every refusal word for word. The degree sine and
  // cosine of 200 angles and the row metrics of three grids are held by
  // Object.is. Only a chiefdom's label point is held to 1e-9, as the
  // regional section holds it: Python sums the ring's shoelace terms with
  // numpy's pairwise sum and the browser in order, some tens of units in the
  // last place apart, and the window is planned on whole cells from it.
  const EW = R.elevation_window;
  const ewJs = await page.evaluate(async (EW) => {
    const C = GWT.core;
    const number = (v) => (v !== v ? null : v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity'
      : Object.is(v, -0) ? '-0' : v);
    const compact = (values) => JSON.stringify(Array.prototype.map.call(values, number));
    const digest = (values) => {
      const bytes = new Uint8Array(values.length * 8), view = new DataView(bytes.buffer);
      for (let i = 0; i < values.length; i++) {
        if (values[i] !== values[i]) {
          view.setUint32(8 * i, 0, true);
          view.setUint32(8 * i + 4, 0x7FF80000, true);
        } else {
          view.setFloat64(8 * i, values[i], true);
        }
      }
      return C.sha256Hex(bytes);
    };
    const codes = (u8) => {
      const digits = Array.prototype.join.call(u8, '');
      return digits.length <= 400 ? digits : C.sha256Hex(digits);
    };
    const f64 = (b64) => {
      const text = atob(b64), view = new DataView(new ArrayBuffer(text.length));
      for (let i = 0; i < text.length; i++) view.setUint8(i, text.charCodeAt(i));
      return Array.from({ length: text.length / 8 }, (_, i) => view.getFloat64(8 * i, true));
    };
    const refused = (e) => {
      if (e && e.ident) return ['refused', e.ident, e.message];
      throw e;
    };
    // an .hgt tile's bytes [offset, offset + length), big-endian int16
    // heights from each cell's place in the world, as _hgt_bytes makes them
    const hgtRange = (spec, offset, length) => {
      const [lon0, lat0, side, bump] = spec, step = side - 1;
      const out = new Uint8Array(length), view = new DataView(out.buffer);
      for (let p = 0; p < length; p += 2) {
        const s = (offset + p) / 2, j = Math.floor(s / side), i = s % side;
        let z = (17 * ((lon0 + 180) * step + i) + 29 * ((90 - lat0 - 1) * step + j)) % 400 + 10;
        if (bump && j === bump[0] && i === bump[1]) z += bump[2];
        view.setInt16(p, z, false);
      }
      return out;
    };
    const cases = [];
    for (const kase of EW.cases) {
      const sources = {}, names = [];
      for (const entry of kase.files) {
        const [source, name, patches] = typeof entry === 'string' ? [entry, entry, null] : entry;
        names.push(name);
        if (typeof source === 'string') {
          const bytes = new Uint8Array(await (await fetch('/__fixtures/dem/' + source)).arrayBuffer());
          // a damaged header made from a fixture: each patch [offset, hex]
          // overwrites its bytes, as make_reference.py patches them
          for (const [at, hex] of patches || []) {
            for (let k = 0; k < hex.length / 2; k++) bytes[at + k] = parseInt(hex.slice(2 * k, 2 * k + 2), 16);
          }
          sources[name] = { size: bytes.length, chunks: [[0, bytes]], at: (o, n) => bytes.subarray(o, o + n) };
        } else {
          sources[name] = { size: 2 * source[2] * source[2], chunks: [], at: (o, n) => hgtRange(source, o, n) };
        }
      }
      const answer = { files: [] }, files = [];
      try {
        for (const name of names) {
          try {
            const found = C.elevationFile(name, sources[name].size, sources[name].chunks);
            files.push(found);
            answer.files.push([found.sourceId, found.notes]);
          } catch (e) {
            answer.files.push(refused(e));
          }
        }
        if (files.length < names.length) {
          cases.push(answer);
          continue;
        }
        const declared = kase.declared || ['detect', ''];
        const credit = C.terrainCredit(files, declared);
        answer.credit = [credit.label, credit.credit, credit.notice, credit.surface, credit.seaClean];
        answer.prompts = files.map((f) => C.fileNotes(f, declared));
        const centre = kase.centre
          ? { lon: kase.centre[0], lat: kase.centre[1], label: kase.centre[2], exact: true, note: null }
          : C.windowCentre(kase.site || null, null, files);
        answer.centre = [number(centre.lon), number(centre.lat), centre.label, centre.exact, centre.note];
        const caps = {};
        if (kase.cap) caps.max_cells = kase.cap;
        if (kase.blocks) caps.max_blocks = kase.blocks;
        const config = kase.cap || kase.blocks ? { terrain: caps } : null;
        let plan;
        try {
          plan = C.planElevationWindow(files, centre, kase.radius, config, kase.margin, declared);
        } catch (e) {
          answer.plan = refused(e);
          cases.push(answer);
          continue;
        }
        answer.plan = {
          order: plan.files.map((f) => f.name), sources: plan.sources, offsets: plan.offsets,
          at: [plan.ci, plan.cj, plan.hx, plan.hy, plan.hxs, plan.hys, plan.width, plan.height, plan.tile],
          dx: number(plan.dx), dy: number(plan.dy),
          lons: [digest(plan.lons), number(plan.lons[0]), number(plan.lons[plan.lons.length - 1])],
          lats: [digest(plan.lats), number(plan.lats[0]), number(plan.lats[plan.lats.length - 1])],
          missing: plan.missing, edges: plan.edges.map((e) => [e.missing, e.file, e.row, e.column]),
          blocks: JSON.stringify(plan.blocks.map((b) => [b.file, b.index, b.offset, b.length, b.rows, b.window,
            b.edges])),
        };
        const reads = C.elevationBlockRanges(plan), blocks = new Array(plan.blocks.length);
        for (const r of reads) {
          const data = sources[r.name].at(r.offset, r.length);
          for (const b of r.blocks) {
            const block = plan.blocks[b];
            blocks[b] = data.subarray(block.offset - r.offset, block.offset - r.offset + block.length);
          }
        }
        try {
          const read = C.readElevationWindow(plan, blocks, config, null), z = read.grid.z, n = z.length;
          const spots = Array.from({ length: 10 }, (_, k) => z[Math.floor(k * (n - 1) / 9)]);
          answer.read = {
            z: [digest(z), spots.map(number)], reasons: codes(read.reasons), sea: codes(read.assumedSea),
            counts: [read.cells, read.voids, read.uncovered, read.implausible, read.assumed],
            coverage: number(read.coverage), shown: read.shown, notes: read.notes, prompts: read.prompts,
            figure: read.figureCredit, cell: read.grid.cellNote, source: read.grid.sourceId,
          };
          const g = read.grid;
          answer.credited = g.label === credit.label && g.credit === credit.credit && g.notice === credit.notice &&
            g.surface === credit.surface && g.seaClean === credit.seaClean && read.notice === credit.notice &&
            read.surface === credit.surface && g.assumedSea === read.assumedSea &&
            JSON.stringify(g.shown) === JSON.stringify(read.shown) && g.rows * g.cols === read.cells;
        } catch (e) {
          answer.read = refused(e);
        }
        answer.reads = reads.map((r) => [r.name, r.offset, r.length]);
      } catch (e) {
        answer.threw = String(e && e.stack || e);
      }
      cases.push(answer);
    }
    const angles = f64(EW.angles);
    const trig = angles.map((d) => C.sinCosDeg(d));
    const metrics = EW.metrics.map((m) => {
      const lons = JSON.parse(m.lons), lats = JSON.parse(m.lats), metric = C.rowMetric(lons, lats), rows = [];
      for (let r = 0; r < lats.length; r++) rows.push(metric.dx[r], metric.dy[r], metric.dg[r], metric.auRow[r]);
      return compact(rows);
    });
    return { cases, sin: trig.map((t) => number(t[0])), cos: trig.map((t) => number(t[1])), metrics };
  }, EW);
  // where two answers first differ: numbers by Object.is, the rest exactly
  const firstDifference = (a, b, path = '') => {
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return `${path}: ${a.length} items, expected ${b.length}`;
      for (let i = 0; i < a.length; i++) {
        const found = firstDifference(a[i], b[i], `${path}[${i}]`);
        if (found) return found;
      }
      return null;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
      for (const key of keys) {
        const found = firstDifference(a[key], b[key], `${path}.${key}`);
        if (found) return found;
      }
      return null;
    }
    return Object.is(a, b) ? null : `${path}: js ${JSON.stringify(a)}, py ${JSON.stringify(b)}`;
  };
  check(`elevation_window: the page ran every case (${EW.cases.length})`, ewJs.cases.length === EW.cases.length,
    `${ewJs.cases.length} answers`);
  EW.cases.forEach((kase, i) => {
    const got = ewJs.cases[i] || { threw: 'no answer' }, want = JSON.parse(kase.expect);
    if (kase.site && got.centre && want.centre) {
      const near = [0, 1].every((k) => Math.abs(got.centre[k] - want.centre[k]) <= 1e-9);
      check(`elevation_window: ${kase.case} - the area window's label point to 1e-9`, near,
        `js ${JSON.stringify(got.centre)}\n     py ${JSON.stringify(want.centre)}`);
      got.centre[0] = want.centre[0];
      got.centre[1] = want.centre[1];
    }
    const credited = got.credited;
    delete got.credited;
    const found = got.threw ? `threw ${got.threw}` : firstDifference(got, want);
    check(`elevation_window: ${kase.case}`, !found && (credited === undefined || credited === true),
      found || 'the read credits the set otherwise than terrainCredit');
  });
  const doubles = (b64) => {
    const bytes = Buffer.from(b64, 'base64');
    return Array.from({ length: bytes.length / 8 }, (_, i) => bytes.readDoubleLE(8 * i));
  };
  const angleCount = doubles(EW.angles).length, sinWant = doubles(EW.sin), cosWant = doubles(EW.cos);
  const unfold = (v) => (v === null ? NaN : v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity
    : v === '-0' ? -0 : v);
  const trigMisses = sinWant.map((s, i) => i).filter((i) =>
    !Object.is(unfold(ewJs.sin[i]), sinWant[i]) || !Object.is(unfold(ewJs.cos[i]), cosWant[i]));
  check(`elevation_window: the degree sine and cosine of ${angleCount} angles, to the bit`,
    angleCount === 200 && trigMisses.length === 0,
    trigMisses.slice(0, 5).map((i) => `#${i}: js ${ewJs.sin[i]}, ${ewJs.cos[i]}; py ${sinWant[i]}, ${cosWant[i]}`)
      .join('; '));
  EW.metrics.forEach((m, i) => {
    const got = JSON.parse(ewJs.metrics[i]), want = JSON.parse(m.rows);
    const misses = want.map((v, k) => k).filter((k) => !Object.is(got[k], want[k]));
    check(`elevation_window: the row metric of grid ${i + 1} (${JSON.parse(m.lats).length} rows), to the bit`,
      got.length === want.length && misses.length === 0,
      misses.slice(0, 4).map((k) => `[${k}] js ${got[k]}, py ${want[k]}`).join('; '));
  });

  // --- Terrain analysis (PLAN.md step 4.1) ---
  // The browser's whole analysis (C.analyseTerrain, C.terrainCore,
  // C.drainageLinks, C.drainageGeoJson, C.terrainCaptions), the twin of
  // groundwater/mapping/terrain_analysis.py, on the windows of spec 7.5,
  // each built here from the heights, lattice and settings reference.json
  // gives, as make_reference.py built it. T1-T3 are held cell by cell:
  // every layer of whole numbers (classes, directions, masks, counts and
  // areas) as text, every float layer by a digest that keeps signs of zero
  // and three cells by Object.is, the links and their parts field by field
  // (lengths by Object.is), the GeoJSON to the character, the summary, the
  // counts, and T1's captions and progress word for word. The degenerate
  // windows of T5 (a single row, which both refuse, 3 x 3, all flat, all
  // void, all sea, the infinities and the four signed-zero cases) are held
  // by short digests of the same answers, and so are T7's, which reach the
  // captions' rules: a share of sea under 1% and one short of 100%, a
  // zero-filled gap of one cell in the square shown, a margin measured
  // from the window, sea of unstated source in the margin alone, and a
  // share of the land raised by the fill under 1% and one short of 100%.
  // Each GeoJSON is told the figure credit line, the fill note, the sea
  // rule and the sea cells of its window, as an app tells it. T4, generated
  // here from C.rangeStream(41, 0) as Python generates it from Stream(41,
  // 0), is held
  // by digests, the first 20 links and parts, and the GeoJSON's SHA-256,
  // length and first 4,000 characters; T6, a plane whose one catchment
  // passes 2^32 units of area, by the area at its outlet and by its lines
  // traced again from a core put through structuredClone, as the worker
  // hands it to the page, which must equal those from the core itself and
  // Python's. Only the wetness index has a tolerance, 1e-12 relative (floor
  // 1): it is the one value that passes through a library's logarithm.
  // Measured, the worst gap is 1.2e-16 relative, one unit in the last place
  // (Math.log against numpy's log), and the run prints it each time.
  const TA = R.terrain;
  const taJs = await page.evaluate((TA) => {
    const C = GWT.core;
    /* numbers as reference.json carries them: NaN as null, the
     * infinities and -0 as strings, which JSON cannot hold */
    const number = (v) => (v !== v ? null : v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity'
      : Object.is(v, -0) ? '-0' : v);
    const unfold = (v) => (v === null ? NaN : v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity
      : v === '-0' ? -0 : v);
    /* float64 little-endian, every NaN the one NaN, signs of zero kept */
    const bytesOf = (values) => {
      const bytes = new Uint8Array(values.length * 8), view = new DataView(bytes.buffer);
      for (let i = 0; i < values.length; i++) {
        if (values[i] !== values[i]) {
          view.setUint32(8 * i, 0, true);
          view.setUint32(8 * i + 4, 0x7FF80000, true);
        } else {
          view.setFloat64(8 * i, values[i], true);
        }
      }
      return bytes;
    };
    const digest = (values) => C.sha256Hex(bytesOf(values));
    const short = (data) => C.sha256Hex(data).slice(0, 16);
    /* a number's float64 bits, big-endian, as 16 hex digits */
    const hex = (v) => {
      const view = new DataView(new ArrayBuffer(8));
      view.setFloat64(0, v);
      let out = '';
      for (let i = 0; i < 8; i++) out += (view.getUint8(i) + 256).toString(16).slice(1);
      return out;
    };
    const spots = (values, n = 3) =>
      Array.from({ length: n }, (_, k) => number(values[Math.floor(k * (values.length - 1) / (n - 1))]));
    /* classes and masks as digits, the rest as numbers joined by commas */
    const DIGITS = ['cls', 'flag', 'raised', 'flatRouted', 'stream'];
    const whole = (name, values) => Array.prototype.join.call(values, DIGITS.includes(name) ? '' : ',');
    /* links or parts as one line of JSON with each length by its bits, the
     * text reference/terrain.py's _ta_lines_digest hashes */
    const linesText = (list) => JSON.stringify(list.map((line) => ({ ...line, length_m: hex(line.length_m) })));
    const linesDigest = (list) => C.sha256Hex(linesText(list));
    const valuesOf = (list) => list.map((line) => Object.values(line));
    const keysOf = (list) => [...new Set(list.map((line) => JSON.stringify(Object.keys(line))))];
    const layersOf = (a) => {
      const core = a.core;
      const ints = { cls: core.cls, code: core.code, flag: core.flag, raised: core.raised,
        flatRouted: core.flatRouted, stream: a.stream, count: core.count, areaUnits: core.areaUnits };
      const floats = { filled: a.filled, fillDepth: a.fillDepth, p: a.p, q: a.q, tanb: a.tanb };
      a.hillshades.forEach((layer, j) => { floats['hillshade' + j] = layer; });
      Object.assign(floats, { hillshadeMulti: a.hillshadeMulti, twiArg: a.twiArg, profile: a.profile,
        tangential: a.tangential, dx: core.dx, dy: core.dy, dg: core.dg });
      return { ints, floats };
    };
    /* the window as reference/terrain.py's _ta_analysis builds it */
    const analyse = (kase, z) => {
      const lons = Float64Array.from({ length: kase.cols }, (_, j) => kase.lon0 + j * kase.step);
      const lats = Float64Array.from({ length: kase.rows }, (_, j) => kase.lat0 + j * kase.step);
      let assumedSea = null;
      if (kase.assumed) {
        assumedSea = new Uint8Array(kase.rows * kase.cols);
        for (const [r0, r1, c0, c1] of kase.assumed) {
          for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) assumedSea[r * kase.cols + c] = 1;
        }
      }
      const grid = { lons, lats, z, rows: kase.rows, cols: kase.cols, assumedSea, sourceId: kase.sourceId,
        seaClean: kase.seaClean, label: kase.label };
      const heard = [];
      const a = C.analyseTerrain(grid, { terrain: kase.settings },
        (fraction, label) => heard.push([fraction, label]), 'float64', kase.shown);
      return { a, heard, lons, lats };
    };
    /* the GeoJSON, told what reference/terrain.py's _ta_geojson tells it */
    const geojsonOf = (kase, run) => {
      const plan = kase.read ? kase.read.plan : null, a = run.a;
      let seaCells = 0;
      for (const v of a.core.cls) seaCells += v === 2 ? 1 : 0;
      return C.drainageGeoJson(C.terrainCore(a), a.parts, {
        label: kase.label, figure_credit: kase.figureCredit, notice: kase.notice, surface: TA.surface,
        area: kase.settings.drainage_area_km2, radius: plan ? plan.radiusKm : 0.3,
        margin: plan ? plan.marginKm : 0.05,
        centre: { lon: run.lons[Math.floor(kase.cols / 2)], lat: run.lats[Math.floor(kase.rows / 2)],
          label: kase.where },
        fill_note_m: a.settings.fill_note_m, sea_clean: kase.seaClean, sea_cells: seaCells,
        sea_level_m: a.settings.sea_level_m,
      });
    };
    const captionsOf = (kase, a) => Object.entries(C.terrainCaptions(a, kase.read, kase.where));
    const captionsText = (captions) => captions.map(([key, text]) => key + '\t' + text).join('\n');
    /* what every window holds beside its layers and lines, with the keys
     * the summary came in and those of the links and parts */
    const told = (a) => {
      const summary = Object.entries(a.summary).filter(([key]) => key !== 'twi_range');
      return {
        exact: { summary: summary.map(([, v]) => number(v)), scalars: [a.unresolved, a.kCells, a.floored, a.zeroFill],
          shown: Array.from(a.core.shown) },
        keys: { summary: summary.map(([key]) => key), links: keysOf(a.links), parts: keysOf(a.parts) },
      };
    };
    const wetness = (twi, a) => {
      const at = twi.at ? twi.at.split(',').map(Number) : [];
      return { values: at.map((i) => number(a.twi[i])), range: a.summary.twi_range.map(number) };
    };

    const small = (kase) => {
      let run;
      try {
        run = analyse(kase, Float64Array.from(JSON.parse(kase.z), unfold));
      } catch (e) {
        return { exact: { refused: String(e && e.message !== undefined ? e.message : e) } };
      }
      const a = run.a, { ints, floats } = layersOf(a), geojson = geojsonOf(kase, run);
      const captions = captionsOf(kase, a), seen = told(a), exact = {};
      if (kase.held !== 'digests') {
        exact.ints = Object.fromEntries(Object.entries(ints).map(([name, v]) => [name, whole(name, v)]));
        exact.floats = Object.fromEntries(Object.entries(floats).map(([name, v]) => [name, [digest(v), spots(v)]]));
        exact.links = valuesOf(a.links);
        exact.parts = valuesOf(a.parts);
        exact.captions = kase.held === 'words' ? captions : C.sha256Hex(captionsText(captions));
        if (kase.held === 'words') exact.heard = run.heard;
      } else {
        exact.ints = short(Object.entries(ints).map(([name, v]) => whole(name, v)).join('\n'));
        const all = Object.values(floats).map(bytesOf);
        const joined = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
        all.reduce((at, b) => { joined.set(b, at); return at + b.length; }, 0);
        exact.floats = short(joined);
        exact.links = [linesDigest(a.links).slice(0, 16), a.links.length];
        exact.parts = [linesDigest(a.parts).slice(0, 16), a.parts.length];
        exact.captions = C.sha256Hex(captionsText(captions)).slice(0, 16);
      }
      Object.assign(exact, seen.exact);
      return { exact, keys: seen.keys, wetness: wetness(kase.twi, a),
        geojson: kase.held === 'digests' ? [short(geojson), geojson.length] : geojson };
    };

    /* T4: the heights drawn as reference/terrain.py's _ta_generated_heights
     * draws them, from the range-of-models generator */
    const generated = (kase) => {
      const rows = kase.rows, cols = kase.cols, draw = C.rangeStream(kase.seed, kase.stream);
      const z = new Float64Array(rows * cols);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const left = c ? z[r * cols + c - 1] : 0.0, below = r ? z[(r - 1) * cols + c] : 0.0;
          const v = 0.5 * left + 0.5 * below + 0.02 * c + 0.03 * r + 3.0 * (draw.uniform() - 0.5);
          z[r * cols + c] = Math.floor(v * 10.0 + 0.5) / 10.0;
        }
      }
      for (let r = 0; r < rows; r++) {
        for (let c = kase.strip[0]; c < kase.strip[1]; c++) z[r * cols + c] = z[r * cols + c] - 30.0;
      }
      const [r0, r1, c0, c1] = kase.void;
      for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) z[r * cols + c] = NaN;
      const zDigest = [digest(z), spots(z)];
      const run = analyse(kase, z), a = run.a, { ints, floats } = layersOf(a), geojson = geojsonOf(kase, run);
      const layers = {};
      for (const [name, v] of Object.entries({ ...ints, ...floats })) layers[name] = digest(v);
      const seen = told(a);
      let count = 0, least = Infinity, most = -Infinity;
      for (const v of a.twi) {
        if (v - v !== 0) continue;
        count += 1;
        if (v < least) least = v;
        if (v > most) most = v;
      }
      return {
        exact: { z: zDigest, layers,
          links: [linesDigest(a.links), a.links.length, valuesOf(a.links.slice(0, 20))],
          parts: [linesDigest(a.parts), a.parts.length, valuesOf(a.parts.slice(0, 20))],
          geojson: [C.sha256Hex(geojson), geojson.length], captions: C.sha256Hex(captionsText(captionsOf(kase, a))),
          ...seen.exact },
        keys: seen.keys, head: geojson.slice(0, 4000),
        wetness: { ...wetness(kase.twi, a), count, min: number(least), max: number(most) },
      };
    };

    /* T6: the plane, its core cloned as a worker's reply is, and the lines
     * traced again from the clone alone at each threshold */
    const plane = (kase) => {
      const rows = kase.rows, cols = kase.cols, z = new Float64Array(rows * cols);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) z[r * cols + c] = 10.0 + 0.5 * (r + c);
      const a = analyse(kase, z).a, core = C.terrainCore(a), clone = structuredClone(core);
      const at = kase.areas.map((area) => {
        const page = C.drainageLinks(clone, area), direct = C.drainageLinks(core, area);
        const text = [linesText(page.links), linesText(page.parts)];
        return { got: [C.sha256Hex(text[0]), C.sha256Hex(text[1]), page.links.length, page.parts.length],
          same: text[0] === linesText(direct.links) && text[1] === linesText(direct.parts) };
      });
      const again = C.drainageLinks(clone, kase.settings.drainage_area_km2);
      return {
        corner: clone.areaUnits[0], count: clone.count[0], at,
        own: [linesDigest(a.links), linesDigest(a.parts), a.links.length, a.parts.length],
        again: linesText(again.links) === linesText(a.links) && linesText(again.parts) === linesText(a.parts),
      };
    };

    const tried = (f, kase) => {
      try {
        return f(kase);
      } catch (e) {
        return { threw: String(e && e.stack || e) };
      }
    };
    return { cases: TA.cases.map((kase) => tried(small, kase)), generated: tried(generated, TA.generated),
      plane: tried(plane, TA.plane) };
  }, TA);

  /* the wetness index, the one value held to a tolerance: 1e-12 relative,
   * floor 1, as every other parity check of a library's function is */
  let twiWorst = 0;
  const twiClose = (got, want) => {
    if (got === null || want === null) return got === want;
    const gap = Math.abs(got - want) / Math.max(1, Math.abs(want));
    twiWorst = Math.max(twiWorst, gap);
    return gap <= 1e-12;
  };
  const twiMisses = (got, want) => {
    const misses = [];
    if (!got || got.values.length !== want.values.length) return ['cells: ' + JSON.stringify(got && got.values)];
    got.values.forEach((v, k) => {
      if (!twiClose(v, want.values[k])) misses.push(`cell ${k}: js ${v}, py ${want.values[k]}`);
    });
    want.range.forEach((v, k) => {
      if (!twiClose(got.range[k], v)) misses.push(`range[${k}]: js ${got.range[k]}, py ${v}`);
    });
    for (const key of ['min', 'max']) {
      if (key in want && !twiClose(got[key], want[key])) misses.push(`${key}: js ${got[key]}, py ${want[key]}`);
    }
    if ('count' in want && got.count !== want.count) misses.push(`count: js ${got.count}, py ${want.count}`);
    return misses;
  };
  /* the keys the browser's summary, links and parts came in, against
   * Python's field order, which the values are compared in */
  const keysDiffer = (got) => {
    const want = { summary: JSON.stringify(TA.summary), links: JSON.stringify(TA.fields.links),
      parts: JSON.stringify(TA.fields.parts) };
    const out = [];
    if (JSON.stringify(got.summary) !== want.summary) out.push(`summary keys ${JSON.stringify(got.summary)}`);
    for (const kind of ['links', 'parts']) {
      if (got[kind].some((keys) => keys !== want[kind])) out.push(`${kind} keys ${got[kind].join(' | ')}`);
    }
    return out.join('; ');
  };
  const pick = (object, keys) =>
    Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));
  const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  /* where two texts first differ, and a little of each from there */
  const textDifference = (got, want) => {
    if (typeof got !== 'string') return `js ${JSON.stringify(got)}`;
    let at = 0;
    while (at < got.length && at < want.length && got[at] === want[at]) at += 1;
    return `${got.length} characters, expected ${want.length}; from character ${at}: ` +
      `js ${JSON.stringify(got.slice(at, at + 80))}, py ${JSON.stringify(want.slice(at, at + 80))}`;
  };

  check(`terrain: the page analysed every window (${TA.cases.length})`, taJs.cases.length === TA.cases.length,
    `${taJs.cases.length} answers`);
  TA.cases.forEach((kase, i) => {
    const got = taJs.cases[i] || { threw: 'no answer' }, want = JSON.parse(kase.expect);
    const name = `terrain: ${kase.case}`;
    if (got.threw) {
      check(name, false, `threw ${got.threw}`);
      return;
    }
    if ('refused' in want) {
      check(`${name} - refused`, got.exact.refused === want.refused,
        `js ${JSON.stringify(got.exact.refused)}\n     py ${JSON.stringify(want.refused)}`);
      return;
    }
    if (got.exact.refused !== undefined) {
      check(name, false, `the browser refused: ${got.exact.refused}`);
      return;
    }
    const groups = [
      ['the layers', ['ints', 'floats']],
      ['the drainage lines and their parts', ['links', 'parts']],
      ['the summary and counts', ['summary', 'scalars', 'shown']],
      [kase.held === 'words' ? 'the captions and progress, word for word' : 'the captions', ['captions', 'heard']],
    ];
    const keys = keysDiffer(got.keys);
    for (const [label, members] of groups) {
      const found = firstDifference(pick(got.exact, members), pick(want, members));
      const extra = label.startsWith('the drainage') || label.startsWith('the summary') ? keys : '';
      check(`${name} - ${label}`, !found && !extra, found || extra);
    }
    check(`${name} - the GeoJSON${kase.held === 'digests' ? ', by digest' : ', to the character'}`,
      sameJson(got.geojson, kase.geojson), kase.held === 'digests'
        ? `js ${JSON.stringify(got.geojson)}, py ${JSON.stringify(kase.geojson)}`
        : textDifference(got.geojson, kase.geojson));
    const misses = twiMisses(got.wetness, kase.twi);
    check(`${name} - the wetness index at ${counted(kase.twi.values.length, 'cell', 'cells')} and its ` +
      'range, to 1e-12', misses.length === 0, misses.slice(0, 4).join('; '));
  });

  {
    const kase = TA.generated, got = taJs.generated, want = JSON.parse(kase.expect), name = `terrain: ${kase.case}`;
    if (got.threw) {
      check(name, false, `threw ${got.threw}`);
    } else {
      const keys = keysDiffer(got.keys);
      const lines = `the ${counted(want.links[1], 'drainage line', 'drainage lines')} and ` +
        `${counted(want.parts[1], 'part', 'parts')}, the first 20 of each in full`;
      for (const [label, members] of [
        ['the heights drawn from C.rangeStream(41, 0)', ['z']],
        ['every layer, by digest', ['layers']],
        [lines, ['links', 'parts']],
        ['the summary, counts and captions', ['summary', 'scalars', 'shown', 'captions']],
      ]) {
        const found = firstDifference(pick(got.exact, members), pick(want, members));
        const extra = members.includes('links') || members.includes('summary') ? keys : '';
        check(`${name} - ${label}`, !found && !extra, found || extra);
      }
      check(`${name} - the GeoJSON's SHA-256 and length, and its first 4,000 characters`,
        sameJson(got.exact.geojson, want.geojson) && got.head === kase.geojson,
        `js ${JSON.stringify(got.exact.geojson)}, py ${JSON.stringify(want.geojson)}; ` +
          `the first 4,000: ${got.head === kase.geojson ? 'alike' : textDifference(got.head, kase.geojson)}`);
      const misses = twiMisses(got.wetness, kase.twi);
      check(`${name} - the wetness index: its count, least and greatest, ${kase.twi.values.length} cells and ` +
        'its range, to 1e-12', misses.length === 0, misses.slice(0, 4).join('; '));
    }
  }

  {
    const kase = TA.plane, got = taJs.plane, want = JSON.parse(kase.expect), name = `terrain: ${kase.case}`;
    if (got.threw) {
      check(name, false, `threw ${got.threw}`);
    } else {
      check(`${name} - the ${want.count} cells and ${want.corner} units of area at the outlet, past 2^32`,
        got.corner === want.corner && got.count === want.count && want.corner > 2 ** 32,
        `js ${got.count} cells, ${got.corner} units`);
      check(`${name} - the analysis's own lines, and the same traced again from the clone`,
        sameJson(got.own, want.own) && got.again,
        `js ${JSON.stringify(got.own)}, py ${JSON.stringify(want.own)}; again ${got.again}`);
      kase.areas.forEach((area, k) => {
        const mine = got.at[k] || { got: null, same: false };
        check(`${name} - at ${area} km², ${counted(want.at[k][2], 'line', 'lines')} and ` +
          `${counted(want.at[k][3], 'part', 'parts')} from the clone, as from the core and in Python`,
        sameJson(mine.got, want.at[k]) && mine.same,
        `js ${JSON.stringify(mine.got)}, py ${JSON.stringify(want.at[k])}; clone and core alike: ${mine.same}`);
      });
    }
  }
  console.log(`     terrain: the worst wetness-index gap is ${twiWorst.toExponential(2)} relative`);

  // --- Lineament candidates (PLAN.md step 4.2) ---
  // C.lineamentCandidates, C.lineamentCaptions and C.lineamentGeoJson, the
  // twins of groundwater/mapping/lineaments.py, on the terrain section's
  // small windows (T1-T3, T5 and T7) with the defaults and with settings
  // fine enough to find candidates a few cells long in them, each GeoJSON
  // by a short digest; on T5's window round a pit with settings both
  // refuse, word for word; and on L1 and L2, a window generated here from
  // C.rangeStream(43, 0) with five straight valleys and ridges cut into
  // it, as make_reference.py's lineament_heights generates it, with the
  // defaults and with every centreline cell kept, every GeoJSON to the
  // character. Everything is held exactly: the candidates field by field
  // (each number by Object.is), the summary, the roses, the frame, the
  // progress and the captions word for word.
  const LN = R.lineaments, SP = R.survey_plan;
  const lnJs = await page.evaluate(({ LN, TA, SP }) => {
    const C = GWT.core;
    const number = (v) => (v !== v ? null : v === Infinity ? 'Infinity' : v === -Infinity ? '-Infinity'
      : Object.is(v, -0) ? '-0' : v);
    const unfold = (v) => (v === null ? NaN : v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity
      : v === '-0' ? -0 : v);
    const bytesOf = (values) => {
      const bytes = new Uint8Array(values.length * 8), view = new DataView(bytes.buffer);
      for (let i = 0; i < values.length; i++) {
        if (values[i] !== values[i]) {
          view.setUint32(8 * i, 0, true);
          view.setUint32(8 * i + 4, 0x7FF80000, true);
        } else {
          view.setFloat64(8 * i, values[i], true);
        }
      }
      return bytes;
    };
    const spots = (values, n = 3) =>
      Array.from({ length: n }, (_, k) => number(values[Math.floor(k * (values.length - 1) / (n - 1))]));
    /* the window as reference/terrain.py's _ta_analysis builds it */
    const analyse = (kase, z) => {
      const lons = Float64Array.from({ length: kase.cols }, (_, j) => kase.lon0 + j * kase.step);
      const lats = Float64Array.from({ length: kase.rows }, (_, j) => kase.lat0 + j * kase.step);
      let assumedSea = null;
      if (kase.assumed) {
        assumedSea = new Uint8Array(kase.rows * kase.cols);
        for (const [r0, r1, c0, c1] of kase.assumed) {
          for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) assumedSea[r * kase.cols + c] = 1;
        }
      }
      const grid = { lons, lats, z, rows: kase.rows, cols: kase.cols, assumedSea, sourceId: kase.sourceId,
        seaClean: kase.seaClean, label: kase.label };
      return { a: C.analyseTerrain(grid, { terrain: kase.settings }, null, 'float64', kase.shown), lons, lats };
    };
    /* reference/lineaments.py's _ln_answer */
    const answer = (kase, run, settings) => {
      const heard = [];
      let result;
      try {
        result = C.lineamentCandidates(run.a, settings ? { terrain: { ...kase.settings, ...settings } } : null,
          (fraction, label) => heard.push([fraction, label]));
      } catch (e) {
        return { exact: { refused: String(e && e.message !== undefined ? e.message : e) } };
      }
      const plan = kase.read ? kase.read.plan : null;
      const geojson = C.lineamentGeoJson(result, run.lons, run.lats, {
        label: kase.label, figure_credit: kase.figureCredit, notice: kase.notice, surface: TA.surface,
        radius: plan ? plan.radiusKm : 0.3,
        centre: { lon: run.lons[Math.floor(kase.cols / 2)], lat: run.lats[Math.floor(kase.rows / 2)],
          label: kase.where },
      });
      return {
        exact: {
          lineaments: result.lineaments.map((l) => [l.id, l.kind, l.start.map(number), l.end.map(number),
            number(l.length_m), number(l.strike_deg), l.pieces, l.cells, l.cut]),
          summary: Object.values(result.summary).map(number),
          roses: [result.roseValleyM.map(number), result.roseRidgeM.map(number), Array.from(result.roseValleys),
            Array.from(result.roseRidges)],
          frame: result.frame.map(number), shown: Array.from(result.shown), heard,
          captions: Object.entries(C.lineamentCaptions(result, kase.where)),
        },
        keys: { summary: Object.keys(result.summary),
          fields: [...new Set(result.lineaments.map((l) => JSON.stringify(Object.keys(l))))] },
        geojson,
      };
    };
    const tried = (f) => {
      try {
        return f();
      } catch (e) {
        return { threw: String(e && e.stack || e) };
      }
    };
    const runs = new Map();
    const small = (kase) => {
      if (!runs.has(kase.index)) {
        const window = TA.cases[kase.index];
        runs.set(kase.index, analyse(window, Float64Array.from(JSON.parse(window.z), unfold)));
      }
      const got = answer(TA.cases[kase.index], runs.get(kase.index), kase.settings);
      if (got.geojson !== undefined) {
        got.geojson = [C.sha256Hex(got.geojson).slice(0, 16), got.geojson.length];
      }
      return got;
    };

    /* L1 and L2: the heights as make_reference.py's lineament_heights
     * makes them */
    const generated = () => {
      const g = LN.generated, rows = g.rows, cols = g.cols, draw = C.rangeStream(g.seed, g.stream);
      const z = new Float64Array(rows * cols);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const left = c ? z[r * cols + c - 1] : 0.0, below = r ? z[(r - 1) * cols + c] : 0.0;
          z[r * cols + c] = 0.5 * left + 0.5 * below + 4.0 * (draw.uniform() - 0.5);
        }
      }
      for (const [r0, c0, r1, c1, depth, width] of g.planted) {
        const er = r1 - r0, ec = c1 - c0, span = er * er + ec * ec;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            let t = ((r - r0) * er + (c - c0) * ec) / span;
            t = t < 0.0 ? 0.0 : t > 1.0 ? 1.0 : t;
            const pr = (r0 + t * er) - r, pc = (c0 + t * ec) - c;
            const d = Math.sqrt(pr * pr + pc * pc);
            if (d < width) z[r * cols + c] = z[r * cols + c] - depth * (1.0 - d / width);
          }
        }
      }
      const [s0, s1] = g.sea, [v0, v1, w0, w1] = g.void;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          let v = Math.floor((z[r * cols + c] + g.base) * 100.0 + 0.5) / 100.0;
          if (s0 <= c && c < s1) v = v - 150.0;
          if (v0 <= r && r < v1 && w0 <= c && c < w1) v = NaN;
          z[r * cols + c] = v;
        }
      }
      const window = { ...g, assumed: null };
      const run = analyse(window, z);
      /* the survey plans laid on it (PLAN.md step 4.3), as
       * reference/survey_plan.py's _sp_answer lays them */
      const lin = C.lineamentCandidates(run.a, null, null);
      const at = (p) => [g.lon0 + p[0] * g.step, g.lat0 + p[1] * g.step];
      const pair = (p) => p.map(number);
      const plan = (kase) => {
        const water = kase.water.map((w) => {
          const p = at(w);
          return { lon: p[0], lat: p[1], source: w[2], technology: w[3] };
        });
        let laid;
        try {
          laid = C.surveyPlan(lin, run.a.core, run.a.parts, at(kase.at), water,
            Object.assign({}, lin.settings, kase.settings), C.defaultConfig().ves, undefined,
            kase.searched === undefined ? null : kase.searched);
        } catch (e) {
          return { exact: { refused: String(e && e.message !== undefined ? e.message : e) } };
        }
        const geojson = C.surveyPlanGeoJson(laid, run.a.core.lons, run.a.core.lats, SP.meta);
        return {
          exact: {
            basis: laid.basis, site: pair(laid.site), near: laid.near, skipped: laid.skipped, reach: laid.reach,
            covered: laid.covered, water_points: laid.water_points,
            rings: laid.rings.map((r) => [number(r[0]), number(r[1]), r[2], number(r[3])]),
            lines: laid.lines.map((l) => [l.id, l.candidate, l.kind, number(l.strike_deg), number(l.bearing_deg),
              pair(l.origin), pair(l.direction), l.first, l.last, number(l.length_m), number(l.crossing_m),
              l.crosses.map((c) => [c[0], number(c[1])]), l.shortened]),
            soundings: laid.soundings.map((x) => [x.id, x.line, x.role, number(x.at_m), pair(x.point),
              number(x.moved_m), x.cleared, number(x.spread_deg)]),
            dropped: laid.dropped.map((d) => [d.line, d.role, number(d.at_m), d.reasons]),
            ab2: laid.ab2,
            captions: Object.entries(C.surveyPlanCaptions(laid, SP.meta.where)),
          },
          gpx: C.surveyPlanGpx(laid, run.a.core.lons, run.a.core.lats, SP.meta),
          geojson: [C.sha256Hex(geojson).slice(0, 16), geojson.length],
          /* what a desk study keeps of it (PLAN.md step 4.4), from the
           * captions merged as the terrain card merges them */
          desk: C.deskStudyTerrain(lin, laid, run.a.core.lons, run.a.core.lats,
            Object.assign({}, C.lineamentCaptions(lin, SP.meta.where), C.surveyPlanCaptions(laid, SP.meta.where)),
            SP.meta.label),
        };
      };
      return { z: [C.sha256Hex(bytesOf(z)), spots(z)], cases: g.cases.map((kase) => answer(window, run, kase.settings)),
        plans: SP.cases.map((kase) => tried(() => plan(kase))),
        refused: SP.refused.map((kase) => tried(() => plan(Object.assign({}, SP.cases[0],
          { settings: kase.settings, searched: kase.searched === undefined ? null : kase.searched })))) };
    };

    return {
      small: LN.small.map((kase) => tried(() => small(kase))),
      refused: LN.refused.map((kase) => tried(() => small(kase))),
      generated: tried(generated),
    };
  }, { LN, TA, SP });

  /* the keys the browser's summary and candidates came in, against
   * Python's order, which the values are compared in */
  const lnKeys = (got) => {
    const out = [];
    if (JSON.stringify(got.summary) !== JSON.stringify(LN.summary)) {
      out.push(`summary keys ${JSON.stringify(got.summary)}`);
    }
    if (got.fields.some((keys) => keys !== JSON.stringify(LN.fields))) out.push(`fields ${got.fields.join(' | ')}`);
    return out.join('; ');
  };
  const lnCheck = (name, got, want, geojson) => {
    if (got.threw) {
      check(name, false, `threw ${got.threw}`);
      return;
    }
    if (got.exact.refused !== undefined) {
      check(name, false, `the browser refused: ${got.exact.refused}`);
      return;
    }
    const keys = lnKeys(got.keys);
    const found = firstDifference(got.exact, want);
    check(`${name} - the candidates, summary, roses, progress and captions`, !found && !keys, found || keys);
    check(`${name} - the GeoJSON${typeof geojson === 'string' ? ', to the character' : ', by digest'}`,
      sameJson(got.geojson, geojson), typeof geojson === 'string'
        ? textDifference(got.geojson, geojson) : `js ${JSON.stringify(got.geojson)}, py ${JSON.stringify(geojson)}`);
  };
  const lnSettings = (settings) => (settings ? 'settings fine enough for a few cells' : 'the defaults');
  check(`lineaments: the page answered every small window (${LN.small.length})`,
    lnJs.small.length === LN.small.length, `${lnJs.small.length} answers`);
  LN.small.forEach((kase, i) => {
    lnCheck(`lineaments: ${TA.cases[kase.index].case}, ${lnSettings(kase.settings)}`,
      lnJs.small[i] || { threw: 'no answer' }, JSON.parse(kase.expect), kase.geojson);
  });
  LN.refused.forEach((kase, i) => {
    const got = lnJs.refused[i] || { threw: 'no answer' };
    const said = got.threw ? `threw ${got.threw}` : got.exact.refused;
    check(`lineaments: ${JSON.stringify(kase.settings)} refused in Python's words`, said === kase.refused,
      `js ${JSON.stringify(said)}\n     py ${JSON.stringify(kase.refused)}`);
  });
  {
    const g = LN.generated, got = lnJs.generated;
    if (got.threw) {
      check('lineaments: the generated window', false, `threw ${got.threw}`);
    } else {
      check('lineaments: the heights drawn from C.rangeStream(43, 0) with five lines cut in',
        sameJson(got.z, g.z), `js ${JSON.stringify(got.z)}, py ${JSON.stringify(g.z)}`);
      g.cases.forEach((kase, i) => {
        const want = JSON.parse(kase.expect);
        lnCheck(`lineaments: ${kase.case} (${counted(want.lineaments.length, 'candidate', 'candidates')})`,
          got.cases[i] || { threw: 'no answer' }, want, kase.geojson);
      });
      // --- The survey plan (PLAN.md step 4.3) ---
      // C.surveyPlan, C.surveyPlanCaptions, C.surveyPlanGpx and
      // C.surveyPlanGeoJson, the twins of groundwater/mapping/survey.py, on
      // L1's window and its candidates at the defaults, round six sites:
      // the plan field by field (each number by Object.is), its AB/2 series
      // and captions word for word, the GPX to the character and the
      // GeoJSON by digest; and settings both refuse, word for word.
      SP.cases.forEach((kase, i) => {
        const plan = (got.plans || [])[i] || { threw: 'no answer' };
        const name = `survey plan: ${kase.case}`;
        if (plan.threw || plan.exact.refused !== undefined) {
          check(name, false, plan.threw ? `threw ${plan.threw}` : `the browser refused: ${plan.exact.refused}`);
          return;
        }
        const found = firstDifference(plan.exact, JSON.parse(kase.expect));
        check(`${name} - the lines, soundings, reasons, AB/2 and captions`, !found, found);
        check(`${name} - the GPX, to the character`, plan.gpx === kase.gpx, textDifference(plan.gpx, kase.gpx));
        check(`${name} - the GeoJSON, by digest`, sameJson(plan.geojson, kase.geojson),
          `js ${JSON.stringify(plan.geojson)}, py ${JSON.stringify(kase.geojson)}`);
        const kept = firstDifference(plan.desk, JSON.parse(kase.desk));
        check(`${name} - what a desk study keeps of it`, !kept, kept);
      });
      SP.refused.forEach((kase, i) => {
        const plan = (got.refused || [])[i] || { threw: 'no answer' };
        const said = plan.threw ? `threw ${plan.threw}` : plan.exact.refused;
        const asked = kase.searched === undefined ? JSON.stringify(kase.settings)
          : `a lookup radius of ${kase.searched} m`;
        check(`survey plan: ${asked} refused in Python's words`, said === kase.refused,
          `js ${JSON.stringify(said)}\n     py ${JSON.stringify(kase.refused)}`);
      });
    }
  }

  // --- The desk study (PLAN.md step 4.4) ---
  // C.deskStudyContent, the twin of groundwater/desk_study.py's
  // desk_study_content, on each of make_reference.py's DESK_CASES: the
  // site's names, its position or none, the WPdx+ rows loaded, read by the
  // browser's own reader, the earlier projects' summaries, and the terrain
  // the browser itself kept of L1's plan above, held whole, word for word.
  {
    const DS = R.desk_study;
    const plans = (lnJs.generated && lnJs.generated.plans) || [];
    const terrains = plans.map((plan) => (plan && plan.desk) || null);
    const deskJs = await page.evaluate(({ DS, terrains }) => {
      const C = GWT.core;
      return DS.cases.map((kase) => {
        try {
          const points = kase.water === null ? null : C.parseWpdxRecords(kase.water);
          return { ok: C.deskStudyContent(kase.site, kase.where,
            kase.latlon ? { lat: kase.latlon[0], lon: kase.latlon[1] } : null,
            { waterPoints: points, searchRadiusM: kase.radius, portfolio: kase.portfolio,
              terrain: kase.plan === null ? null : terrains[kase.plan] }) };
        } catch (e) {
          return { threw: String(e && e.stack || e) };
        }
      });
    }, { DS, terrains });
    DS.cases.forEach((kase, i) => {
      const got = deskJs[i] || { threw: 'no answer' };
      if (got.threw) {
        check(`desk study: ${kase.case}`, false, `threw ${got.threw}`);
        return;
      }
      const found = firstDifference(got.ok, JSON.parse(kase.expect));
      check(`desk study: ${kase.case}`, !found, found);
    });
  }

  // --- The ledger of predictions and outcomes (PLAN.md step 5.1) ---
  // The twins of groundwater/ledger.py on make_reference.py's cases:
  // predictions over every kind of point and range, outcomes over every
  // kind of log and test, scenarios of recording, pairing and attaching run
  // step by step, hand-edited ledgers cleaned, the comparison's words,
  // pooling, point identifiers, the project file's schema and its
  // migration, all held whole; and the real Rokel survey, from the
  // browser's own inversions.
  {
    const LG = R.ledger;
    const ledgerJs = await page.evaluate(async ({ LG, short, rokelOdds }) => {
      const C = GWT.core, D = GWT.data;
      const cfg = C.defaultConfig();
      const wider = C.withConfig({ odds: { success_yield_m3_per_h: 3.6 } });
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.stack || e) }; }
      };
      const run = (ops) => {
        let held = C.emptyLedger();
        return ops.map((op) => {
          const conf = op.within === undefined || op.within === null ? cfg
            : C.withConfig({ ledger: { pair_within_m: op.within } });
          if (op.op === 'record') {
            const got = C.recordPredictions(held, op.predictions, op.on, op.known, '0.3.0');
            held = got.ledger;
            return { ledger: held, kept: got.kept };
          }
          if (op.op === 'choose') {
            const id = op.id === null || typeof op.id === 'string' ? op.id : held.entries[op.id].id;
            held = Object.assign({}, held, { drilled: id });
            return { ledger: C.cleanLedger(held) };
          }
          if (op.op === 'pair') return C.pairDrilled(held, op.outcome, conf);
          held = C.attachOutcome(held, op.outcome, conf);
          return { ledger: held };
        });
      };
      const sheets = await GWT.support.readXlsx(GWT.support.base64ToBytes(D.samples.rokel.files.ves.b64));
      const soundings = C.readVesSheets(sheets, 'rokel_ves.xlsx');
      const interps = soundings.map((s) => C.interpretModel(s, C.invertSounding(s).model));
      return {
        predictions: LG.predictions.map((p) => attempt(() => C.pointPrediction(LG.interps[p.interp],
          LG.ranges[p.range], p.odds ? LG.odds : null, cfg, '', p.parts ? LG.parts : null))),
        outcomes: LG.outcomes.map((o) => attempt(() => C.completionOutcome(LG.logs[o.log],
          LG.analyses[o.analysis], o.wider ? wider : cfg, o.contractor))),
        surveys: LG.surveys.map((v) => attempt(() => C.surveyPredictions(
          ['resolved', 'unresolved', 'dry'].map((k) => LG.interps[k]), [LG.ranges.band, null, null],
          [LG.odds, LG.odds, null], v.site, cfg, v.teams, v.siting))),
        scenarios: Object.fromEntries(Object.entries(LG.scenarios).map(([name, s]) =>
          [name, attempt(() => run(s.ops))])),
        texts: LG.texts.map((t) => attempt(() => {
          const prediction = LG.predictions[t.prediction].expect;
          const outcome = t.outcome < 0 ? null : LG.outcomes[t.outcome].expect;
          return { check: C.basementCheck(prediction, outcome), outcome_text: C.outcomeText(outcome),
            rows: C.entryRows({ prediction: prediction, outcome: outcome }) };
        })),
        dirty: LG.dirty.map((d) => attempt(() => C.cleanLedger(d.raw))),
        pool: attempt(() => {
          const pooled = C.poolLedgers(LG.pool.items);
          const table = C.ledgerRows(pooled), none = C.ledgerRows([]);
          return { pooled: pooled, counts: C.ledgerCounts(pooled), header: table.header,
            rows: table.rows, none: [none.header, none.rows], entry_header: C.entryHeader(),
            summary: C.ledgerSummary(pooled), summary_none: C.ledgerSummary([]) };
        }),
        pools: LG.pools.map((c) => attempt(() => {
          const pooled = C.poolLedgers(c.items);
          return { pooled: pooled, counts: C.ledgerCounts(pooled), summary: C.ledgerSummary(pooled) };
        })),
        ids: LG.ids.map((c) => attempt(() => C.pointId.apply(null, c.args))),
        schemas: LG.schemas.map((c) => attempt(() => ({ schema: C.payloadSchema(c.payload),
          migrated: C.migratePayload(c.payload) }))),
        rokel: attempt(() => C.surveyPredictions(interps, short, rokelOdds, soundings[0].site, cfg)),
        file: attempt(() => C.cleanLedger(GWT.support.parseYaml(LG.file.yaml).ledger)),
      };
    }, { LG, short: R.ves_range.short, rokelOdds: R.odds.rokel.map((r) => r.odds) });
    const held = (label, got, want) => {
      if (!got || got.threw) {
        check(label, false, got ? `threw ${got.threw}` : 'no answer');
        return;
      }
      const found = firstDifference(got.ok, want);
      check(label, !found, found);
    };
    const each = (label, gots, wants) => {
      const failed = wants.map((want, i) => {
        const got = gots[i];
        if (!got || got.threw) return `[${i}] threw ${got ? got.threw : 'no answer'}`;
        const found = firstDifference(got.ok, want, `[${i}]`);
        return found;
      }).filter(Boolean);
      check(`${label} (${wants.length})`, failed.length === 0, failed.slice(0, 3).join('\n     '));
    };
    each('ledger: each point\'s prediction', ledgerJs.predictions, LG.predictions.map((p) => p.expect));
    each('ledger: each borehole\'s outcome', ledgerJs.outcomes, LG.outcomes.map((o) => o.expect));
    each('ledger: a survey\'s points with their teams', ledgerJs.surveys, LG.surveys.map((v) => v.expect));
    Object.keys(LG.scenarios).forEach((name) => {
      held(`ledger: the "${name}" scenario, step by step`, ledgerJs.scenarios[name], LG.scenarios[name].expect);
    });
    each('ledger: the comparison\'s words', ledgerJs.texts, LG.texts.map((t) => ({ check: t.check,
      outcome_text: t.outcome_text, rows: t.rows })));
    each('ledger: hand-edited ledgers cleaned', ledgerJs.dirty, LG.dirty.map((d) => d.expect));
    held('ledger: pooled over files, counted and tabled', ledgerJs.pool, { pooled: LG.pool.pooled,
      counts: LG.pool.counts, header: LG.pool.header, rows: LG.pool.rows, none: LG.pool.none,
      entry_header: LG.pool.entry_header, summary: LG.pool.summary, summary_none: LG.pool.summary_none });
    each('ledger: copies of one project, two projects alike, two recorded on one day and ledgers with no ' +
      'identity, pooled in both orders',
      ledgerJs.pools,
      LG.pools.map((c) => ({ pooled: c.pooled, counts: c.counts, summary: c.summary })));
    each('ledger: point identifiers', ledgerJs.ids, LG.ids.map((c) => c.expect));
    each('project file: schema read and migrated', ledgerJs.schemas, LG.schemas.map((c) => ({
      schema: c.schema, migrated: c.migrated })));
    held('ledger: the Rokel survey\'s predictions from the browser\'s own inversions', ledgerJs.rokel, LG.rokel);
    held('ledger: read out of a Streamlit project file as Python reads it', ledgerJs.file, LG.file.expect);
  }

  // --- The calibration report (PLAN.md step 5.2) ---
  // The twins of groundwater/calibration.py on make_reference.py's pooled
  // portfolios, each under three settings: the band's verdict, the Brier
  // scores and reliability bins, the hit rates by geology, team and
  // contractor, and the report's content, all held whole; and the binomial
  // range the band's count is judged by.
  {
    const CB = R.calibration;
    const calJs = await page.evaluate(({ CB }) => {
      const C = GWT.core;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.stack || e) }; }
      };
      return {
        cases: CB.cases.map((c) => attempt(() => {
          const cfg = C.withConfig({ ledger: c.settings });
          const pooled = C.poolLedgers(CB.portfolios[c.portfolio]);
          return { depth: C.depthScores(pooled, cfg), odds: C.oddsScores(pooled, cfg),
            hits: { geology: C.hitRates(pooled, 'geology', cfg), team: C.hitRates(pooled, 'team', cfg),
              contractor: C.hitRates(pooled, 'contractor', cfg) },
            content: C.calibrationContent(pooled, c.issued, cfg) };
        })),
        ranges: CB.ranges.map((r) => attempt(() => C.binomialRange(r.n, r.p))),
      };
    }, { CB });
    const failed = CB.cases.map((c, i) => {
      const got = calJs.cases[i];
      if (!got || got.threw) return `[${c.portfolio}] threw ${got ? got.threw : 'no answer'}`;
      return firstDifference(got.ok, c.expect, `[${c.portfolio} ${JSON.stringify(c.settings)}]`);
    }).filter(Boolean);
    check(`calibration: the band, the odds, the hit rates and the report (${CB.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
    const wrong = CB.ranges.map((r, i) => {
      const got = calJs.ranges[i];
      if (!got || got.threw) return `[${r.n}, ${r.p}] threw ${got ? got.threw : 'no answer'}`;
      return firstDifference(got.ok, r.expect, `[${r.n}, ${r.p}]`);
    }).filter(Boolean);
    check(`calibration: the binomial range (${CB.ranges.length})`, wrong.length === 0, wrong.slice(0, 3).join('\n     '));
  }

  // --- Calibration sets (PLAN.md step 5.3) ---
  // The twins of groundwater/calibration_sets.py on make_reference.py's
  // pooled portfolios, each under three settings: the prior's rows, the
  // resistivity edges, the suitability weights and the set they make, held
  // whole; the set adopted and named; its file written byte for byte as
  // Python writes it and read back by the browser's YAML reader; hand-edited
  // files read or refused in the same words, and adoption refused.
  {
    const CS = R.calibration_sets;
    const setsJs = await page.evaluate(({ CS }) => {
      const C = GWT.core, S = GWT.support;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.message || e) }; }
      };
      return {
        cases: CS.cases.map((c) => attempt(() => {
          const cfg = C.withConfig(c.settings);
          const pooled = C.poolLedgers(CS.portfolios[c.portfolio]);
          const prior = C.fitPrior(pooled, cfg), edges = C.fitEdges(pooled, cfg);
          const weights = C.fitWeights(pooled, cfg);
          const fitted = C.fitSet(pooled, '2026-10-20', cfg);
          const adopted = C.adoptSet(fitted, '  A.\tKamara ', '2026-10-21', c.in_force ? CS.earlier : null);
          return { used: [prior.used, edges.used, weights.used], set: fitted, adopted: adopted,
            names: [C.setName(fitted), C.setName(adopted)], yaml: C.setYaml(adopted),
            back: C.cleanSet(S.parseYaml(c.expect.yaml)),
            rows: [prior.rows, edges.rows, weights.weights] };
        })),
        read: CS.hand.map((raw) => attempt(() => C.cleanSet(raw))),
        refusals: ['', ' \t ', null].map((who) => attempt(() => C.adoptSet(CS.cases[0].expect.set, who,
          '2026-10-21'))).concat([attempt(() => C.adoptSet(CS.cases[0].expect.adopted, 'B. Sesay', '2026-10-22'))]),
        defaults: { set: C.defaultSet(), name: C.setName(C.defaultSet()), yaml: C.setYaml(C.defaultSet()) },
      };
    }, { CS });
    const failed = CS.cases.map((c, i) => {
      const got = setsJs.cases[i];
      if (!got || got.threw) return `[${c.portfolio}] threw ${got ? got.threw : 'no answer'}`;
      const { back, rows, ...rest } = got.ok;
      return firstDifference(rest, c.expect, `[${c.portfolio} ${JSON.stringify(c.settings)}]`) ||
        firstDifference(rows, [c.expect.set.prior, c.expect.set.edges, c.expect.set.weights],
          `[${c.portfolio}] each fit alone`) ||
        firstDifference(back, c.expect.adopted, `[${c.portfolio}] read back`);
    }).filter(Boolean);
    check(`calibration sets: fitted, adopted, named, written and read back (${CS.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
    const misread = CS.read.map((want, i) => {
      const got = setsJs.read[i];
      if (want.threw) return got.threw === want.threw ? null : `[${i}] js ${JSON.stringify(got)} vs py ${want.threw}`;
      return got.threw ? `[${i}] threw ${got.threw}` : firstDifference(got.ok, want.ok, `[${i}]`);
    }).filter(Boolean);
    check(`calibration sets: hand-edited files read or refused (${CS.read.length})`, misread.length === 0,
      misread.slice(0, 3).join('\n     '));
    const refused = setsJs.refusals.map((got, i) => got.threw === CS.refusals[i] ? null
      : `[${i}] js ${JSON.stringify(got)} vs py ${CS.refusals[i]}`).filter(Boolean);
    check('calibration sets: adoption refused without a name or twice', refused.length === 0, refused.join('\n     '));
    const found = firstDifference(setsJs.defaults, { set: CS.default, name: CS.default_name, yaml: CS.default_yaml });
    check('calibration sets: the provisional default, its name and its file', !found, found);
  }

  // --- Pooling calibration sets (PLAN.md step 5.5) ---
  // poolSets on make_reference.py's sets of several organisations: each
  // pooled set held whole with its review, and its name and file once a
  // named person adopts it; every refusal in the same words; and each set's
  // fingerprint, a file of format 1 among them.
  {
    const CP = R.calibration_pooling;
    const poolJs = await page.evaluate(({ CP }) => {
      const C = GWT.core;
      const cases = CP.cases.map((c) => {
        try {
          const cfg = C.withConfig(c.settings);
          const pooled = C.poolSets(c.sets, '2026-10-28', cfg, c.labels);
          const adopted = C.adoptSet(pooled, ' C.\tConteh ', '2026-10-29', C.inForce(cfg), 'Salone Water Forum',
            'forum@example.org');
          return { ok: { set: pooled, review: C.setReview(pooled, cfg), name: C.setName(adopted),
            yaml: C.setYaml(adopted) } };
        } catch (e) {
          return { threw: String(e && e.message || e) };
        }
      });
      const prints = CP.fingerprints.map((p) => {
        try { return C.setFingerprint(p.set); } catch (e) { return 'threw ' + e.message; }
      });
      return { cases, prints };
    }, { CP });
    const failed = CP.cases.map((c, i) => {
      const got = poolJs.cases[i];
      if (c.expect.threw) {
        return got.threw === c.expect.threw ? null
          : `[${i}] js ${JSON.stringify(got).slice(0, 200)} vs py ${c.expect.threw}`;
      }
      if (got.threw) return `[${i}] threw ${got.threw}`;
      return firstDifference(got.ok, c.expect, `[${i}]`);
    }).filter(Boolean);
    check(`calibration pooling: sets of several organisations pooled, reviewed, named and written, or refused ` +
      `(${CP.cases.length})`, failed.length === 0, failed.slice(0, 3).join('\n     '));
    const prints = CP.fingerprints.map((p, i) => poolJs.prints[i] === p.fingerprint ? null
      : `[${i}] js ${poolJs.prints[i]} vs py ${p.fingerprint}`).filter(Boolean);
    check(`calibration pooling: each set's fingerprint (${CP.fingerprints.length})`, prints.length === 0,
      prints.join('\n     '));
  }

  // --- A calibration set in force (PLAN.md step 5.3, part b) ---
  // withConfig puts make_reference.py's sets in force, or refuses one nobody
  // adopted, in the words Python does: the odds at each kind of ground with
  // the set's fitted prior or the table's, their sentences and the basis
  // naming the set; each unit's edges, the soundings read by them and the
  // models interpreted with them; the suitability weights; and what the set
  // changes, all held whole.
  {
    const IF = R.calibration_in_force;
    const forceJs = await page.evaluate(({ IF }) => {
      const C = GWT.core;
      return IF.cases.map((c) => {
        let cfg;
        try {
          cfg = C.withConfig(Object.assign({}, c.settings, c.set ? { calibration: c.set } : {}));
        } catch (e) {
          return { ok: { refused: String(e && e.message || e) } };
        }
        try {
          const interps = IF.models.map((m, k) => C.interpretModel(null, C.layeredModel(m[0], m[1]),
            C.configForUnit(cfg, IF.units[k % IF.units.length])));
          return { ok: {
            weights: cfg.ves.suitability_weights, calibration: cfg.calibration || null,
            odds: IF.grounds.map((g) => {
              const o = C.priorOdds(g[0], g[1], cfg);
              return { odds: o, headline: C.oddsHeadline(o), prior: C.oddsPriorText(o), basis: C.oddsBasisText(o) };
            }),
            success: interps.map((interp, k) => {
              const g = IF.grounds[k % IF.grounds.length];
              const o = C.successOdds(interp, null, g[0], g[1], cfg);
              return { odds: o, text: C.oddsText(o) };
            }),
            units: IF.units.map((glg) => {
              const v = C.configForUnit(cfg, glg).ves;
              return [v.clay_max_rho, v.fresh_basement_min_rho];
            }),
            sounding: IF.positions.map((p) => C.configForSounding(cfg, { site: { easting: p[0], northing: p[1],
              utm_zone: p[2] } }).ves.fresh_basement_min_rho),
            interps: interps.map((i) => [i.depth_to_basement_m, i.layers.map((l) => l.unit)]),
            siting: C.assessSiting(interps, cfg.ves).map((s) => [s.index, s.suitability, s.rank]),
            changes: C.setChanges(C.inForce(cfg)),
          } };
        } catch (e) {
          return { threw: String(e && e.stack || e) };
        }
      });
    }, { IF });
    // numbers to 1e-9 relative (the odds' lognormal and Beta percentiles
    // take logarithms, which the engines need not round alike), keys and
    // everything else exactly
    const apart = (a, b, path) => {
      if (typeof a === 'number' && typeof b === 'number') {
        return close(a, b, 1e-9) ? null : `${path}: js ${a} vs py ${b}`;
      }
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return `${path}: js ${a.length} items vs py ${b.length}`;
        for (let i = 0; i < a.length; i++) {
          const d = apart(a[i], b[i], `${path}[${i}]`);
          if (d) return d;
        }
        return null;
      }
      if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const k of Array.from(new Set(Object.keys(a).concat(Object.keys(b)))).sort()) {
          if (!(k in a) || !(k in b)) return `${path}.${k}: in one engine only`;
          const d = apart(a[k], b[k], `${path}.${k}`);
          if (d) return d;
        }
        return null;
      }
      return a === b ? null : `${path}: js ${JSON.stringify(a)} vs py ${JSON.stringify(b)}`;
    };
    const failed = IF.cases.map((c, i) => {
      const got = forceJs[i];
      if (!got || got.threw) return `[${c.name}] threw ${got ? got.threw : 'no answer'}`;
      return apart(got.ok, c.expect, `[${c.name}]`);
    }).filter(Boolean);
    check(`calibration in force: the odds, the edges, the weights and the words (${IF.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
  }

  // --- Contractor scorecards (PLAN.md step 6.3) ---
  // The twins of groundwater/scorecards.py on make_reference.py's drawn
  // portfolios, each under one of four settings: the works record made from
  // each project and read back clean, the boreholes pooled with the ledgers
  // of files saved before the record, the scorecards and the report's
  // content, all held whole; hand-edited records; dates as logs write them;
  // Dr Timbo's own log as the browser reads the workbook, and its borehole
  // saved before and after its ledger had an identity, paired with no point;
  // and a Streamlit project file's record, through the browser's YAML reader.
  {
    const SR = R.scorecards;
    const scJs = await page.evaluate(async ({ SR }) => {
      const C = GWT.core, S = GWT.support, D = GWT.data;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.stack || e) }; }
      };
      const sheets = await GWT.support.readXlsx(S.base64ToBytes(D.samples.dr_timbo.files.drilling.b64));
      const timboLog = C.drillingFromGrid(sheets[0].rows, 'dr_timbo_drilling_log.xlsx');
      return {
        cases: SR.cases.map((c) => attempt(() => {
          const cfg = C.withConfig({ ledger: c.settings });
          const records = c.projects.map((p) => C.worksRecord(p.site, p.log, p.analysis, p.ledger, p.answers,
            p.metres, p.procurement, cfg));
          const files = c.projects.map((p, i) => [p.label, p.on_file ? records[i] : null, p.ledger_file]);
          const boreholes = C.scorecardBoreholes(files);
          const clean = records.map((w) => C.cleanWorks(w));
          return { records: records, boreholes: boreholes, cards: C.contractorScorecards(boreholes, cfg),
            content: C.scorecardContent(files, c.issued, cfg), clean: clean };
        })),
        hand: SR.hand.map((h) => attempt(() => C.cleanWorks(h.raw))),
        days: SR.days.map((d) => attempt(() => C.writtenDay(d.text))),
        timbo: attempt(() => {
          const t = SR.timbo.inputs;
          const record = C.worksRecord(t.site, timboLog, null, null, t.answers, t.metres, t.procurement);
          return { record: record, content: C.scorecardContent([['Dr Timbo', record, null]], '2026-10-29') };
        }),
        unpaired: attempt(() => {
          const t = SR.timbo.inputs;
          const records = SR.unpaired.ledgers.map((ledger) => C.worksRecord(t.site, timboLog, null, ledger));
          return { records: records, boreholes: C.scorecardBoreholes(records.map((record, k) =>
            ['save ' + (k + 1), record, SR.unpaired.ledgers[k]])) };
        }),
        file: attempt(() => C.cleanWorks(S.parseYaml(SR.file.yaml).works)),
      };
    }, { SR });
    const failed = SR.cases.map((c, i) => {
      const got = scJs.cases[i];
      if (!got || got.threw) return `[${i}] threw ${got ? got.threw : 'no answer'}`;
      const { clean, ...made } = got.ok;
      // and each record reads back as it was made
      return firstDifference(made, c.expect, `[${i} ${JSON.stringify(c.settings)}]`) ||
        firstDifference(clean, c.expect.records, `[${i}] read back`);
    }).filter(Boolean);
    check(`scorecards: works records, boreholes, scorecards and the report (${SR.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
    const each = (label, gots, wants) => {
      const wrong = wants.map((want, i) => {
        const got = gots[i];
        if (!got || got.threw) return `[${i}] threw ${got ? got.threw : 'no answer'}`;
        return firstDifference(got.ok, want.expect, `[${i}]`);
      }).filter(Boolean);
      check(`${label} (${wants.length})`, wrong.length === 0, wrong.slice(0, 3).join('\n     '));
    };
    each('scorecards: hand-edited works records cleaned', scJs.hand, SR.hand);
    each('scorecards: dates as a drilling log writes them', scJs.days, SR.days);
    const timbo = scJs.timbo.ok ? firstDifference(scJs.timbo.ok, { record: SR.timbo.record,
      content: SR.timbo.content }) : `threw ${scJs.timbo.threw}`;
    check('scorecards: Dr Timbo\'s log, as the browser reads the workbook', !timbo, timbo);
    const unpaired = scJs.unpaired.ok ? firstDifference(scJs.unpaired.ok, { records: SR.unpaired.records,
      boreholes: SR.unpaired.boreholes }) : `threw ${scJs.unpaired.threw}`;
    check('scorecards: a borehole paired with no point, saved before and after its ledger had an identity, ' +
      'counted once', !unpaired, unpaired);
    const file = scJs.file.ok !== undefined ? firstDifference(scJs.file.ok, SR.file.expect)
      : `threw ${scJs.file.threw}`;
    check('scorecards: read out of a Streamlit project file as Python reads it', !file, file);
  }

  // --- Where to drill next, within a budget (PLAN.md step 6.1) ---
  // The twins of groundwater/allocation.py on make_reference.py's cases: the
  // ground of every district and chiefdom as the grid reads it on the bundled
  // layers; small choices on given ground (the exact choice), areas alike in
  // all but their names both ways, the ranking's own areas at budgets that
  // buy nothing, a few boreholes and many (the greedy choice), access costs,
  // a calibration set in force and other settings, held whole: the figures,
  // the table and the sentences through the CSV, which carries both. Every
  // cost is to the cent, so only the expected attempts, which divide by the
  // odds, are held to 1e-9. And the refusals.
  {
    const AR = R.allocation;
    const alJs = await page.evaluate(({ AR }) => {
      const C = GWT.core;
      const grounds = {};
      for (const level of C.ALLOCATION_LEVELS) grounds[level] = C.areaGrounds(level);
      const cases = AR.cases.map((c) => {
        try {
          const cfg = C.withConfig(Object.assign({ allocation: c.allocation },
            c.set ? { calibration: c.set } : {}));
          const a = C.allocate(c.rows, c.budget, c.cost, { level: c.level, access: c.access, config: cfg,
            grounds: c.grounds || undefined });
          return { ok: {
            summary: {
              method: a.method, items: a.items, boreholes: a.boreholes, areas: a.areas, cost: a.cost_usd,
              left: a.left_usd, people: a.people, attempts: a.attempts, bound: a.bound, least: a.least_ratio,
              marginal: a.marginal,
              candidates: a.candidates.map((x) => [x.id, x.district, x.unserved, x.boreholes, x.chosen,
                x.people, x.reason, x.cost_usd, x.access_usd]),
            },
            header: C.allocationHeader(a), csv: C.allocationCsv(a),
          } };
        } catch (e) {
          return { threw: String(e && e.message || e) };
        }
      });
      return { grounds, cases };
    }, { AR });
    const grounds = firstDifference(alJs.grounds, AR.grounds, 'grounds');
    check(`allocation: the ground of every district and chiefdom (${Object.keys(AR.grounds.district).length}` +
      ` and ${Object.keys(AR.grounds.chiefdom).length})`, !grounds, grounds);
    const failed = AR.cases.map((c, i) => {
      const got = alJs.cases[i];
      if (!got) return `[${c.name}] no answer`;
      if (c.expect.refused !== undefined) {
        return got.threw ? null : `[${c.name}] chose where Python refused: ${c.expect.refused}`;
      }
      if (got.threw) return `[${c.name}] threw ${got.threw}`;
      const { attempts, ...summary } = got.ok.summary;
      const { attempts: want, ...expected } = c.expect.summary;
      if (!close(attempts, want, 1e-9)) return `[${c.name}] attempts: js ${attempts} vs py ${want}`;
      return firstDifference({ summary, header: got.ok.header, csv: got.ok.csv },
        { summary: expected, header: c.expect.header, csv: c.expect.csv }, `[${c.name}]`);
    }).filter(Boolean);
    const methods = new Set(AR.cases.filter((c) => c.expect.summary).map((c) => c.expect.summary.method));
    check(`allocation: the boreholes chosen, the table and the words (${AR.cases.length}, ` +
      `${[...methods].sort().join(' and ')})`, failed.length === 0 && methods.size === 2,
    failed.slice(0, 3).join('\n     '));
  }

  // --- Sanitary inspection (PLAN.md step 7.5) ---
  // The twins of groundwater/sanitary.py on make_reference.py's cases: the
  // form, its bands, the grades and the matrix as the bundle carries them;
  // forms scored and laid out; counts graded; and the latest inspection read
  // with a sample's E. coli count into one statement, with the events as the
  // registry merges them, all held whole.
  {
    const SN = R.sanitary;
    const sanJs = await page.evaluate(({ SN }) => {
      const C = GWT.core;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.stack || e) }; }
      };
      return {
        tables: GWT.data.sanitary, questions: C.formQuestions(),
        cases: SN.cases.map((c) => attempt(() => {
          const assessment = c.sample ? C.assessSample(c.sample) : null;
          return { risk: C.sanitaryRisk({ asset_id: SN.asset_id, events: c.events }, c.today, assessment),
            merged: C.mergeEvents(SN.asset_id, c.events) };
        })),
        // today written as neither engine reads a day throws in both
        todays: SN.todays.map((c) => {
          const got = attempt(() => C.sanitaryRisk({ asset_id: SN.asset_id, events: c.events }, c.today,
            C.assessSample(c.sample)));
          return got.threw && /today's date/.test(got.threw) ? { ok: { throws: true } }
            : (got.ok ? { ok: { risk: got.ok } } : got);
        }),
        days: SN.days.map((d) => attempt(() => ({ day: C.dayToIso(C.isoDay(d.text)) }))),
        trims: SN.trims.map((t) => attempt(() => ({ trim: C.trimField(t.text),
          answers: C.cleanAnswers(t.text), score: C.scoreAnswers(t.text) }))),
        trimmed: (() => {
          const out = [];
          for (let c = 0; c < 0x10000; c++) {
            if (C.trimField(String.fromCharCode(c) + 'x') === 'x') out.push(c);
          }
          return out;
        })(),
        forms: SN.forms.map((f) => attempt(() => ({ score: C.scoreAnswers(f.answers),
          rows: C.formRows(f.answers) }))),
        grades: SN.grades.map((g) => attempt(() => ({ grade: C.ecoliGrade(g.count),
          above: C.ecoliGradesAbove(g.count, false), above_inclusive: C.ecoliGradesAbove(g.count, true) }))),
      };
    }, { SN });
    const same = firstDifference({ tables: sanJs.tables, questions: sanJs.questions },
      { tables: SN.tables, questions: SN.questions });
    check('sanitary: the form, the bands, the grades and the matrix', !same, same);
    const held = (label, got, list) => {
      const failed = list.map((c, i) => {
        const g = got[i];
        if (!g || g.threw) return `[${c.name || i}] threw ${g ? g.threw : 'no answer'}`;
        return firstDifference(g.ok, c.expect, `[${c.name || i}]`);
      }).filter(Boolean);
      check(`${label} (${list.length})`, failed.length === 0, failed.slice(0, 3).join('\n     '));
    };
    held('sanitary: forms scored and laid out', sanJs.forms, SN.forms);
    held('sanitary: counts graded', sanJs.grades, SN.grades);
    held('sanitary: the risk statement and the merged events', sanJs.cases, SN.cases);
    held('sanitary: today read only as YYYY-MM-DD', sanJs.todays, SN.todays);
    held('sanitary: days read alike (isoDay and iso_date)', sanJs.days, SN.days);
    held('sanitary: ends of a field and of the answers trimmed alike', sanJs.trims, SN.trims);
    const trimmedApart = firstDifference(sanJs.trimmed, SN.trimmed);
    check(`sanitary: the characters a field's ends are trimmed of (${SN.trimmed.length})`,
      !trimmedApart, trimmedApart);
    const twice = sanJs.cases.concat(sanJs.todays).map((g, i) => g && g.ok && g.ok.risk
      && g.ok.risk.statement.includes('..') ? `[${i}] ${g.ok.risk.statement}` : null)
      .filter(Boolean);
    check('sanitary: no statement ends a sentence twice', twice.length === 0,
      twice.slice(0, 2).join('\n     '));
  }

  // --- The rising main at design time (PLAN.md step 7.2) ---
  // The twin of groundwater/design/materials.py on make_reference.py's cases:
  // what the design specifies for the rising main and how often it is
  // inspected, over every state the water can be in and every rule set, from
  // the assessment and from the bare sample; and the bill of quantities each
  // design gives, all held whole.
  {
    const RM = R.rising_main;
    const rmJs = await page.evaluate(({ RM }) => {
      const C = GWT.core;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.stack || e) }; }
      };
      const rules = (over) => Object.assign({}, C.defaultConfig().design, over || {});
      const quality = (raw, bare) => (raw === null || raw === undefined ? null
        : (bare ? raw : C.assessSample(raw)));
      return {
        choices: RM.choices.map((c) => attempt(() =>
          C.risingMainChoice(quality(c.sample, c.bare), rules(c.rules)))),
        bills: RM.bills.map((b) => attempt(() => {
          const spec = b.spec;
          const log = {
            site: { community: 'Case' }, total_depth_m: spec.total, drilling_method: 'DTH',
            intervals: spec.intervals.map((r) => ({ top_m: r[0], bottom_m: r[1], description: r[2] })),
            water_strikes_m: [], grouting_depth_m: null, installed_screens_m: [],
          };
          const d = C.designBorehole({
            log, staticWaterLevelM: 8.0, pumpIntakeM: spec.pump === undefined ? null : spec.pump,
            rules: rules(spec.rules), screensM: spec.screens || null,
            quality: quality(spec.raw, false),
          });
          const inputs = C.inputsFromDesign(d, { mobilisationDistanceKm: 50.0 });
          inputs.handpumps = spec.handpumps === undefined ? 1 : spec.handpumps;
          const rates = C.loadRates().filter((r) => r.code !== spec.drop);
          const estimate = C.estimateBoreholeCost(inputs, rates);
          return {
            rising_main: d.rising_main, material: inputs.rising_main_material,
            length: inputs.rising_main_m, boq: estimate.boq_rows(),
            flags: estimate.flags.map((f) => [f.level, f.code, f.message]),
            assumptions: estimate.assumptions, direct: estimate.direct_cost_usd,
          };
        })),
        // rules saved before the rising main settings existed take the defaults
        fallback: attempt(() => C.risingMainChoice(null, { casing_material: 'uPVC' })),
        plain: attempt(() => C.risingMainChoice(null, C.defaultConfig().design)),
      };
    }, { RM });
    const held = (label, got, list) => {
      const failed = list.map((c, i) => {
        const g = got[i];
        if (!g || g.threw) return `[${c.name || (c.spec && c.spec.name) || i}] threw ${g ? g.threw : 'no answer'}`;
        return firstDifference(g.ok, c.expect, `[${c.name || (c.spec && c.spec.name) || i}]`);
      }).filter(Boolean);
      check(`${label} (${list.length})`, failed.length === 0, failed.slice(0, 3).join('\n     '));
    };
    held('rising main: the material, the interval and the statement', rmJs.choices, RM.choices);
    held('rising main: the design, its quantities and the bill', rmJs.bills, RM.bills);
    const fallback = rmJs.fallback.ok && rmJs.plain.ok
      ? firstDifference(rmJs.fallback.ok, rmJs.plain.ok) : String(rmJs.fallback.threw || rmJs.plain.threw);
    check('rising main: rules without the settings take the defaults', !fallback, fallback);
    const states = new Set(rmJs.choices.map((g) => g.ok && g.ok.chemistry));
    check('rising main: every state of the water is among the cases',
      ['aggressive', 'not_aggressive', 'incomplete', 'none'].every((k) => states.has(k)),
      JSON.stringify([...states]));
  }

  // --- Service rounds (PLAN.md step 7.3) ---
  // The twins of groundwater/rounds.py on make_reference.py's cases: the area
  // mechanics read from their lines, what is due at each borehole of the
  // register on the day, the rounds by mechanic in the order of the walk with
  // the legs between the stops, their words and the round sheet's parts, and
  // each record's state with the routine inspection among its visits, all
  // held whole.
  {
    const RS = R.rounds;
    const rsJs = await page.evaluate(({ RS }) => {
      const C = GWT.core;
      return RS.cases.map((c) => {
        try {
          const plan = Object.assign(C.serviceSchedule(), c.schedule || {});
          const parsed = C.parseAreaMechanics(c.mechanics);
          const result = C.serviceRounds(c.assets, c.as_of, plan, parsed.entries, c.report_url);
          const states = c.assets.map((raw) => {
            const asset = C.assetFromDict(raw);
            if (!asset) return null;
            const st = C.assetState(asset, c.as_of, plan);
            delete st.overdue;
            delete st.is_working;
            return st;
          });
          return { ok: {
            parsed, result, words: C.roundsText(result),
            rounds: result.rounds.map((one) => Object.assign(
              { text: C.roundText(one), rows: C.roundRows(one) },
              c.sheets ? { sheets: one.stops.map((stop) => C.stopSheet(stop)) } : {})),
            states,
          } };
        } catch (e) {
          return { threw: String(e && e.stack || e) };
        }
      });
    }, { RS });
    const failed = RS.cases.map((c, i) => {
      const g = rsJs[i];
      if (!g || g.threw) return `[${c.name}] threw ${g ? g.threw : 'no answer'}`;
      return firstDifference(g.ok, c.expect, `[${c.name}]`);
    }).filter(Boolean);
    check(`rounds: what is due, by mechanic, in order, and the sheet (${RS.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
    const stops = RS.cases.flatMap((c) => c.expect.result.rounds.flatMap((r) => r.stops));
    const reached = ['asset', 'chiefdom', 'none'].every((k) => stops.some((s) => s.mechanic_from === k)) &&
      ['overdue', 'due', 'unknown'].every((k) => stops.some((s) => s.due.some((d) => d.state === k))) &&
      stops.some((s) => !s.placed) && stops.some((s) => s.due.some((d) => d.key === 'routine_inspection'));
    check('rounds: the cases reach every mechanic, every state and a stop with no position', reached);
  }

  // --- How long boreholes keep working (PLAN.md step 7.4) ---
  // The twins of groundwater/survival.py on make_reference.py's cases: each
  // borehole's time from commissioning to its first failure or censoring,
  // the Kaplan-Meier estimate with its band, median and numbers at risk over
  // the register and by pump type, contractor and water chemistry, the
  // log-rank comparison, the words and the tables, all held whole. The
  // shares are rounded to four decimals and the p-value to six where the
  // engines report them, so the two engines' logarithms need not agree to
  // the last bit.
  {
    const SR = R.survival;
    const srJs = await page.evaluate(({ SR }) => {
      const C = GWT.core;
      return SR.cases.map((c) => {
        try {
          const cfg = C.withConfig({ survival: c.settings || {} });
          const result = C.survivalAnalysis(c.assets, c.as_of, cfg);
          const groups = [result.overall].concat(result.groupings.flatMap((g) => g.groups));
          return { ok: {
            result, words: C.survivalText(result), header: C.survivalHeader(),
            rows: [C.survivalRows([result.overall])]
              .concat(result.groupings.map((g) => C.survivalRows(g.groups))),
            at_risk: [C.atRiskHeader(result), C.atRiskRows(groups)],
          } };
        } catch (e) {
          return { threw: String(e && e.stack || e) };
        }
      });
    }, { SR });
    const failed = SR.cases.map((c, i) => {
      const g = srJs[i];
      if (!g || g.threw) return `[${c.name}] threw ${g ? g.threw : 'no answer'}`;
      return firstDifference(g.ok, c.expect, `[${c.name}]`);
    }).filter(Boolean);
    check(`survival: time to first failure, by group, compared, in words (${SR.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
    const results = SR.cases.map((c) => c.expect.result);
    const ends = new Set(results.flatMap((r) => r.boreholes.map((b) => b.ends)));
    const reasons = new Set(results.flatMap((r) => r.groupings.map((g) => g.comparison.reason)));
    const groups = results.flatMap((r) => r.groupings.flatMap((g) => g.groups));
    const reached = ['failure', 'repair', 'restored', 'decommissioned', 'report', 'commissioning',
      'no_commissioning'].every((k) => ends.has(k)) &&
      [null, 'fewer_than_two', 'no_failures', 'one_at_risk', 'singular']
        .every((k) => reasons.has(k)) &&
      results.some((r) => r.groupings.some((g) => g.comparison.reason === null &&
        g.comparison.not_at_risk.length)) &&
      groups.some((g) => g.judged) && groups.some((g) => !g.judged) &&
      groups.some((g) => g.steps.some((s) => s.survival === 0));
    check('survival: the cases reach every ending, every comparison, a group left out of the ' +
      'test and a curve closing on nought', reached);
  }

  // --- Reports from the plate and by SMS (PLAN.md step 7.1) ---
  // The twins of groundwater/fault_reports.py on make_reference.py's cases:
  // files of SMS lines and a gateway's messages read, reports from the page
  // made, the lot merged into a register, written to a file of reports and
  // read back, and the import's table and summary, all held whole; and the
  // report addresses a plate may carry, checked.
  {
    const FRR = R.fault_reports;
    const frJs = await page.evaluate(({ FRR }) => {
      const C = GWT.core;
      const cases = FRR.cases.map((c) => {
        try {
          const lines = C.readSmsLines(c.text, c.received_on);
          const messages = C.receiveMessages(c.messages, c.received_on);
          const made = c.page.map((a) => C.reportRecord(...a));
          const every = lines.concat(messages, made);
          const file = C.reportsFile(every);
          return { ok: {
            lines, messages, page: made, merged: C.mergeReports(c.assets, every), file,
            back: C.readReportsFile(JSON.parse(JSON.stringify(file))),
            rows: C.reportRows(every), summary: C.importSummary(every),
          } };
        } catch (e) {
          return { threw: String(e && e.stack || e) };
        }
      });
      return { cases, header: C.reportHeader(), smsFormat: C.smsFormat(),
        urls: FRR.urls.map((u) => ({ url: u.url, reason: C.checkReportUrl(u.url) })),
        links: FRR.urls.slice(0, 4).map((u) => C.reportLink(FRR.cases[0].assets[0].asset_id,
          u.url)) };
    }, { FRR });
    const failed = FRR.cases.map((c, i) => {
      const g = frJs.cases[i];
      if (!g || g.threw) return `[${c.name}] threw ${g ? g.threw : 'no answer'}`;
      return firstDifference(g.ok, c.expect, `[${c.name}]`);
    }).filter(Boolean);
    check(`fault reports: SMS, the page and a file of reports, merged and tabled (${FRR.cases.length})`,
      failed.length === 0, failed.slice(0, 3).join('\n     '));
    check('fault reports: the table\'s header and the words of the import',
      JSON.stringify(frJs.header) === JSON.stringify(FRR.header) &&
      frJs.smsFormat === FRR.sms_format,
      JSON.stringify([frJs.header, frJs.smsFormat]));
    check(`fault reports: report addresses checked alike (${FRR.urls.length})`,
      firstDifference(frJs.urls, FRR.urls) === null &&
      firstDifference(frJs.links, FRR.links) === null,
      String(firstDifference(frJs.urls, FRR.urls) || firstDifference(frJs.links, FRR.links)));
    const all = FRR.cases.flatMap((c) => c.expect.lines.concat(c.expect.messages, c.expect.page));
    const reasons = all.filter((r) => r.status === 'refused').map((r) => r.reason);
    /* each refusal by the words it begins with */
    const refusals = ['Not a report', 'There is no identifier', 'There is no word', 'FIXED is not',
      'Choose what', 'The message carries no day', 'The day received', 'The line carries two days',
      'The day of the report', 'The report has no day', 'No identifier was entered',
      'The check character does not match'];
    const missing = refusals.filter((w) => !reasons.some((r) => r.startsWith(w)));
    const reached = missing.length === 0 &&
      all.some((r) => r.status === 'accepted' && r.photo_provenance) &&
      FRR.cases.some((c) => c.expect.merged.added) && FRR.cases.some((c) => c.expect.merged.already) &&
      FRR.cases.some((c) => c.expect.merged.unmatched.length) &&
      FRR.urls.some((u) => u.reason) && FRR.urls.some((u) => u.url && !u.reason);
    check('fault reports: the cases reach every refusal, a photograph, a merge, a repeat and a ' +
      'report for no borehole held', reached, 'not reached: ' + missing.join('; '));
  }

  // --- Documents that can be verified (PLAN.md step 8.1) ---
  // The twins of groundwater/verification.py on make_reference.py's cases:
  // codes from digests and from what is typed, the facts a manifest records,
  // the manifest written, read and sealed into a package, packages read rule
  // by rule (a python-docx report and the field kit Chromium wrote among
  // them) with the four answers given of each, issue records kept, read out
  // of either app's project file and looked up, and the documents an asset
  // record keeps, all held whole.
  {
    const VR = R.verification;
    const vrJs = await page.evaluate(({ VR }) => {
      const C = GWT.core, S = GWT.support;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.message || e) }; }
      };
      const facts = (a) => C.manifestFacts(a.kind, a.title, a.issued_on, a.engine, a.calibration,
        a.readiness, a.evidence);
      const bytes = (b64) => S.base64ToBytes(b64);
      const sealed = attempt(() => {
        const out = C.sealPackage(VR.seal.entries, VR.seal.facts,
          (code) => ({ 'word/footer1.xml': 'Document ' + code + ' - page' }));
        const parts = {};
        Object.keys(out.entries).forEach((name) => { parts[name] = new TextDecoder().decode(out.entries[name]); });
        return { code: out.code, sha256: out.sha256, manifest: out.manifest, record: out.record, parts };
      });
      return {
        codes: VR.codes.map((c) => C.documentCode(c[0])),
        qrPng: VR.qr_png.map((c) => C.sha256Hex(C.qrPng(C.qrEncode(c[0], { ecc: 'H' })))),
        parse: VR.parse.map((c) => C.parseDocumentCode(c[0])),
        readiness: VR.readiness.map((c) => C.readinessFacts(c[0])),
        calibration: C.calibrationFacts(null),
        manifests: VR.manifests.map((m) => attempt(() => {
          const f = facts(m.args);
          const digest = C.codeDigest(f, VR.parts);
          const code = C.documentCode(digest);
          return { facts: f, digest, code, xml: C.manifestXml(f, code, VR.parts, VR.carriers) };
        })),
        refusals: VR.refusals.map((r) => attempt(() => facts(r.args))),
        read: VR.read.map((c) => C.readManifest(c[0])),
        seal: sealed,
        sealXml: attempt(() => C.sealPackage(Object.assign({}, VR.seal.entries, {
          '[Content_Types].xml': '<Types xmlns="t"><Default Extension="xml" ContentType="application/xml"/></Types>',
        }), VR.seal.facts).manifest),
        packages: VR.packages.map((p) => attempt(() => {
          const data = bytes(p.b64);
          const read = C.readPackage(data);
          let parts = null;
          if (read) {
            parts = {};
            Object.keys(read).forEach((name) => { parts[name] = C.sha256Hex(read[name]); });
          }
          const reports = {};
          Object.keys(p.reports).forEach((key) => {
            reports[key] = { records: p.reports[key].records,
              report: C.verifyDocument(data, p.reports[key].records) };
          });
          return { parts, record: C.documentRecord(data), reports };
        })),
        records: { clean: C.cleanIssueRecords(VR.records.raw), borehole: C.boreholeRecords(VR.records.raw),
          not_a_list: C.cleanIssueRecords({ a: 1 }) },
        payloads: VR.payloads.map((c) => C.issueRecordsOf(c[0])),
        lookups: VR.lookups.map((c) => C.lookupCode(c.text, c.records)),
        assets: {
          stored: VR.assets.stored.map((c) => (C.assetFromDict(c[0]) || {}).documents || []),
          draft: (C.assetFromProject({ site: VR.assets.draft.site, issued: VR.assets.draft.issued }) || {})
            .documents || [],
        },
      };
    }, { VR });
    const same = (label, got, want) => {
      const found = firstDifference(got, want, label);
      check(`verification: ${label}`, !found, found);
    };
    same('codes from digests', vrJs.codes, VR.codes.map((c) => c[1]));
    same('the cover\'s symbol, the same PNG byte for byte', vrJs.qrPng, VR.qr_png.map((c) => c[1]));
    same('codes read from what is typed', vrJs.parse, VR.parse.map((c) => c[1]));
    same('the readiness a manifest records', vrJs.readiness, VR.readiness.map((c) => c[1]));
    same('the calibration set in force, named', vrJs.calibration, VR.calibration);
    same('facts, code digest, code and manifest', vrJs.manifests,
      VR.manifests.map((m) => ({ ok: { facts: m.facts, digest: m.digest, code: m.code, xml: m.xml } })));
    same('facts refused, with the same sentence', vrJs.refusals, VR.refusals.map((r) => ({ threw: r.error })));
    same('manifests read back, or refused', vrJs.read, VR.read.map((c) => c[1]));
    same('a package sealed', vrJs.seal, { ok: { code: VR.seal.code, sha256: VR.seal.sha256,
      manifest: VR.seal.manifest, record: VR.seal.record, parts: VR.seal.parts } });
    same('a package that types .xml already, sealed', vrJs.sealXml, { ok: VR.seal_xml });
    VR.packages.forEach((p, i) => {
      same(`the package "${p.name}": read, recorded and answered`, vrJs.packages[i],
        { ok: { parts: p.parts, record: p.record, reports: p.reports } });
    });
    const verdicts = new Set(VR.packages.flatMap((p) => Object.values(p.reports).map((r) => r.report.verdict)));
    check('verification: the packages reach every verdict', [
      'verified', 'unconfirmed', 'changed', 'not_issued', 'altered_manifest', 'damaged_manifest',
      'no_manifest', 'unreadable'].every((v) => verdicts.has(v)), JSON.stringify([...verdicts]));
    same('issue records kept', vrJs.records, { clean: VR.records.clean, borehole: VR.records.borehole,
      not_a_list: VR.records.not_a_list });
    same('issue records read from either app\'s project file', vrJs.payloads, VR.payloads.map((c) => c[1]));
    same('codes looked up', vrJs.lookups, VR.lookups.map((c) => c.result));
    same('the documents an asset record keeps, stored and drafted', vrJs.assets,
      { stored: VR.assets.stored.map((c) => c[1]), draft: VR.assets.draft.documents });
  }

  // --- One evidence bundle for each borehole (PLAN.md step 8.3) ---
  // The twins of groundwater/bundle.py on make_reference.py's cases: names
  // as a bundle holds them, the readiness of documents taken together, the
  // notes and the README; bundles built byte for byte, and refused; the
  // figures taken out of a document; manifest.json read back or refused; and
  // a bundle changed in each way that matters (changed here as the reference
  // changed it, with C.storedZip) checked with and without issue records.
  {
    const BD = R.bundle;
    const fixtures = {};
    R.verification.packages.forEach((p) => {
      if (p.name === 'python-docx' || p.name === "the browser's") fixtures[p.name] = p.b64;
    });
    const bdJs = await page.evaluate(({ BD, fixtures }) => {
      const C = GWT.core, S = GWT.support;
      const attempt = (fn) => {
        try { return { ok: fn() }; } catch (e) { return { threw: String(e && e.message || e) }; }
      };
      const resolve = (spec) => S.base64ToBytes(spec.doc !== undefined ? BD.documents[spec.doc]
        : spec.fixture !== undefined ? fixtures[spec.fixture] : spec.b64);
      const filesOf = (list) => list.flatMap((f) => (f.figures_of
        ? C.documentFigures(f.figures_of.name, resolve(f.figures_of))
        : [{ folder: f.folder, name: f.name, data: resolve(f), what: f.what || '' }]));
      const build = (kase) => C.buildEvidenceBundle(kase.title, filesOf(kase.files), {
        borehole: kase.options.borehole || '', madeOn: kase.options.made_on, engine: kase.options.engine,
        calibration: kase.options.calibration, records: kase.options.records });
      const clone = (v) => JSON.parse(JSON.stringify(v));
      // reference/bundle.py's _bd_edited, _bd_manifest_text and _bd_apply
      const edited = (facts, edits) => {
        const out = clone(facts);
        edits.forEach((edit) => {
          const path = edit[1];
          let holder = out;
          path.slice(0, -1).forEach((key) => { holder = holder[key]; });
          const last = path[path.length - 1];
          if (edit[0] === 'set') holder[last] = clone(edit[2]);
          else if (edit[0] === 'append') holder[last].push(clone(edit[2]));
          else if (edit[0] === 'insert') holder[last].splice(edit[2], 0, clone(edit[3]));
          else if (edit[0] === 'reverse') holder[last].reverse();
          else if (edit[0] === 'drop') holder[last] = holder[last].filter((x) => x.path.indexOf(edit[2]) !== 0);
          else throw new Error(edit[0]);
        });
        return out;
      };
      const manifestText = (text, facts, recipe) => {
        if ('text' in recipe) return recipe.text;
        if ('nest' in recipe) return '['.repeat(recipe.nest) + ']'.repeat(recipe.nest);
        if ('edits' in recipe || 'dump' in recipe) {
          let e = edited(facts, recipe.edits || []);
          const dump = recipe.dump || {};
          if (dump.order) {
            const ordered = {};
            dump.order.forEach((key) => { ordered[key] = e[key]; });
            e = ordered;
          }
          text = JSON.stringify(e, null, dump.indent === undefined ? 2 : dump.indent) + '\n';
          if (dump.ascii) {
            text = text.replace(/[\u0080-￿]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
          }
        }
        if (recipe.replace) {
          const at = text.indexOf(recipe.replace[0]);
          text = text.slice(0, at) + recipe.replace[1] + text.slice(at + recipe.replace[0].length);
        }
        if (recipe.cut) text = text.slice(0, -recipe.cut);
        if (recipe.wrap) text = recipe.wrap[0] + text + recipe.wrap[1];
        if (recipe.crlf) text = text.split('\n').join('\r\n');
        return text;
      };
      const byCodePoint = (a, b) => {
        const x = Array.from(a, (ch) => ch.codePointAt(0)), y = Array.from(b, (ch) => ch.codePointAt(0));
        for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
        return x.length - y.length;
      };
      const apply = (base, recipe) => {
        if (recipe.raw !== undefined && recipe.raw !== null) return S.base64ToBytes(recipe.raw);
        const parts = Object.assign(Object.create(null), C.readPackage(base));
        let text = new TextDecoder().decode(parts['manifest.json']);
        const facts = C.readBundleManifest(text);
        (recipe.drop || []).forEach((path) => { delete parts[path]; });
        Object.keys(recipe.set || {}).forEach((path) => {
          const value = recipe.set[path];
          parts[path] = S.base64ToBytes(typeof value === 'string' ? value : BD.documents[value.doc]);
        });
        if (recipe.manifest) {
          if (recipe.manifest.in_line) {
            const changed = clone(facts);
            changed.files.forEach((entry) => {
              if (recipe.manifest.in_line.indexOf(entry.path) >= 0) {
                entry.sha256 = C.sha256Hex(parts[entry.path]);
                entry.bytes = parts[entry.path].length;
              }
            });
            text = manifestText(text, changed, { edits: recipe.manifest.edits });
          } else {
            text = manifestText(text, facts, recipe.manifest);
          }
          parts['manifest.json'] = new TextEncoder().encode(text);
        }
        return C.storedZip(Object.keys(parts).sort(byCodePoint).map((name) => [name, parts[name]]));
      };
      const answered = (report, records) => {
        const rest = Object.assign({}, report);
        delete rest.facts;
        return { records, facts: report.facts !== null, report: rest };
      };
      const smallFacts = C.readBundleManifest(BD.read_base);
      const base = build(BD.builds[0]).bytes;
      const fixtureBundle = build(BD.builds[BD.builds.length - 1]).bytes;
      const fixtureRecords = BD.builds[BD.builds.length - 1].options.records;
      return {
        names: BD.names.map((c) => C.bundleName(c[0])),
        readiness: BD.readiness.map((c) => C.bundleReadiness(c[0])),
        notes: Object.fromEntries(C.BUNDLE_FOLDERS.map((folder) => [folder, C.bundleNote(folder)])),
        readmes: [C.bundleReadme(smallFacts), attempt(() => C.bundleReadme(build(BD.builds[2]).facts)).ok],
        figures: BD.figures.map((f) => C.documentFigures(f.name, resolve(f.spec)).map((x) => ({
          folder: x.folder, name: x.name, sha256: C.sha256Hex(x.data), what: x.what }))),
        builds: BD.builds.map((kase) => attempt(() => {
          const out = build(kase);
          return { sha256: out.sha256, manifest: out.manifest, bytes_sha256: C.sha256Hex(out.bytes),
            size: out.bytes.length };
        })),
        refusals: BD.refusals.map((kase) => attempt(() => build(kase).sha256)),
        read: BD.read.map((c) => C.readBundleManifest(manifestText(BD.read_base, smallFacts, c[0]))),
        checks: BD.checks.map((kase) => attempt(() => {
          const data = kase.recipe.doc !== undefined ? S.base64ToBytes(BD.documents[kase.recipe.doc])
            : apply(base, kase.recipe);
          const reports = {};
          Object.keys(kase.reports).forEach((key) => {
            reports[key] = answered(C.verifyEvidenceBundle(data, kase.reports[key].records),
              kase.reports[key].records);
          });
          return { sha256: C.sha256Hex(data), reports };
        })),
        fixtureCheck: {
          none: answered(C.verifyEvidenceBundle(fixtureBundle, null), null).report,
          theirs: answered(C.verifyEvidenceBundle(fixtureBundle, fixtureRecords), null).report,
        },
      };
    }, { BD, fixtures });
    const same = (label, got, want) => {
      const found = firstDifference(got, want, label);
      check(`bundle: ${label}`, !found, found);
    };
    same('names as a bundle holds them', bdJs.names, BD.names.map((c) => c[1]));
    same('the readiness of documents taken together', bdJs.readiness, BD.readiness.map((c) => c[1]));
    same('the notes an empty folder carries', bdJs.notes, BD.notes);
    same('the README, with a title and with none', bdJs.readmes, BD.readmes);
    same('figures taken out of a document', bdJs.figures, BD.figures.map((f) => f.figures));
    BD.builds.forEach((kase, i) => {
      same(`the bundle "${kase.name}", byte for byte`, bdJs.builds[i], { ok: kase.result });
    });
    same('bundles refused, with the same sentence', bdJs.refusals, BD.refusals.map((r) => ({ threw: r.error })));
    same('manifest.json read back, or refused', bdJs.read, BD.read.map((c) => c[1]));
    BD.checks.forEach((kase, i) => {
      same(`the bundle "${kase.recipe.name}": changed alike and answered`, bdJs.checks[i],
        { ok: { sha256: kase.sha256, reports: kase.reports } });
    });
    same('the bundle of the committed documents, answered', bdJs.fixtureCheck, BD.fixture_check);
    const verdicts = new Set(BD.checks.flatMap((c) => Object.values(c.reports).map((r) => r.report.verdict))
      .concat(Object.values(BD.fixture_check).map((r) => r.verdict)));
    check('bundle: the cases reach every verdict', ['verified', 'unconfirmed', 'changed', 'not_issued',
      'damaged_manifest', 'no_manifest', 'unreadable'].every((v) => verdicts.has(v)), JSON.stringify([...verdicts]));
    const confirmations = new Set(BD.checks.concat([{ reports: { x: { report: BD.fixture_check.theirs } } }])
      .flatMap((c) => Object.values(c.reports).flatMap((r) => r.report.files.map((f) => f.confirmed))));
    check('bundle: the cases reach every confirmation', ['issue_record', 'document', 'toolkit', 'none']
      .every((v) => confirmations.has(v)), JSON.stringify([...confirmations]));
  }

  check('no console errors', consoleErrors.length === 0, consoleErrors.join('\n     '));
}, { overlay: FIXTURES });

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
