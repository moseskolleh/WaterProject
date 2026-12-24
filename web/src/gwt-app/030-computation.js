
  /* ------------------------------------------------------------- computation */

  function config() {
    /* the calibration set in force, refused unless a named person adopted
     * it, as a project file's own settings are not */
    var held = store.get('calibration');
    return C.withConfig(held ? Object.assign({}, store.get('config'), { calibration: held })
      : store.get('config'));
  }

  /* Rebuild every derived result from the stored sources. Called after any
   * upload, any manual entry and on load, so what a page shows and what a
   * report contains are always the same computation.
   *
   * The work is done in the engine worker and the page stays live while it
   * runs, so two recomputes can overlap - a discharge typed while a sample is
   * still loading. The newest wins. An older one's requests are cancelled
   * and it commits nothing, and until the newest commits, the page keeps
   * the last complete set of results rather than half of two. An older one is
   * done when the newest is: whoever asked for it goes on to speak of the
   * results, and a sample was called loaded before anything was read of it. */
  function recompute() {
    var seq = ++recomputeSeq;
    newestRecompute = (async function () {
      recomputeState.running += 1;
      try {
        await recomputeInner(seq);
      } finally {
        recomputeState.running -= 1;
        recomputeState.generation += 1;
      }
      /* an error of the newest one is told to whoever asked for that one */
      if (seq !== recomputeSeq) await newestRecompute.catch(function () {});
    }());
    return newestRecompute;
  }

  var recomputeState = { running: 0, generation: 0 };
  var recomputeSeq = 0;
  /** @type {Promise<void>} */
  var newestRecompute = Promise.resolve();

  /* The order the sheets were always read in, which is the order their
   * notices are shown in. */
  var SOURCE_ROLES = ['ves', 'drilling', 'pumping', 'quality'];
  var SOURCE_LABELS = { ves: 'VES sheet', drilling: 'Drilling log',
    pumping: 'Pumping sheet', quality: 'Water quality sheet' };

  async function recomputeInner(seq) {
    var sources = store.get('sources') || {};
    var cfg = config();
    var notices = [];

    /* Whatever an older recompute is still computing is for sources this one
     * is about to replace. A running inversion is left alone until this one
     * has read the soundings: if they are the ones it is inverting, it
     * carries on (adoptInversions). */
    engine.cancel(['recompute', 'analysePumping']);

    /* Reading a workbook or a Word sheet needs DOMParser, which a worker does
     * not have, so the page reads the sheets and the worker derives the rest
     * from what was read. */
    var input = { config: cfg, sources: {},
      manualDischarges: store.get('pumping.manualDischarges') || {} };
    for (var r = 0; r < SOURCE_ROLES.length; r++) {
      var role = SOURCE_ROLES[r], source = sources[role];
      if (!source) continue;
      try {
        var bytes = S.base64ToBytes(source.b64);
        /* the crew is handed a Word field sheet as often as the workbook;
         * refusing it is how readings get retyped, and retyping is where the
         * transcription errors come from */
        input.sources[role] = role === 'pumping' && /\.docx$/i.test(source.name || '')
          ? { name: source.name, test: await C.readPumpingDocx(bytes, source.name) }
          : { name: source.name, sheets: await S.readXlsx(bytes) };
      } catch (e) {
        notices.push([role, SOURCE_LABELS[role] + ': ' + e.message, 'error']);
      }
      if (seq !== recomputeSeq) return;
    }

    var next;
    try {
      next = await engine.recompute(input);
    } catch (e2) {
      if (engine.isCancelled(e2)) return;
      throw e2;
    }
    if (seq !== recomputeSeq) return;
    if (takeSheets(next)) {
      await recomputeInner(seq);
      return;
    }

    next.analysis = null;
    next.analysisNote = null;
    if (next.test) {
      var outcome = await analyseTest(next.test, cfg);
      if (seq !== recomputeSeq) return;
      next.test = outcome.test;
      next.analysis = outcome.analysis;
      next.analysisNote = outcome.note;
      if (outcome.error) {
        notices.push(['pumping', 'Pumping sheet: ' + outcome.error.message, 'error']);
      }
    }

    derived.soundings = next.soundings;
    if (next.skippedVesSheets) derived.skippedVesSheets = next.skippedVesSheets;
    var inverting = adoptInversions(cfg);
    derived.log = next.log;
    takeHole();
    derived.test = next.test;
    takeTest();
    derived.analysis = next.analysis;
    derived.analysisNote = next.analysisNote;
    derived.sample = next.sample;
    derived.assessment = next.assessment;
    notices = notices.concat(next.notices);
    SOURCE_ROLES.forEach(function (role) {
      notices.forEach(function (n) { if (n[0] === role) S.toast(n[1], n[2]); });
    });

    takeSite();
    adoptSiteMetadata();
    /* the top of the page names the project by them */
    renderChrome();
    rebuildDesign();
    rebuildCosting();
    takeRecords();
    /* the soundings the cache could not answer, inverted without holding up
     * the page, which is drawn again once they are in */
    if (inverting) inverting().then(refresh);
  }

  var ANALYSIS_STOPPED = 'the analysis was stopped before it finished.';

  /* The pumping analysis, shown in the work bar while it runs. Resolves to
   * the test and its analysis, or to the test with no analysis and a note
   * saying why: stopped, or the error the analysis gave (also returned, so
   * it can be announced). Never rejects. */
  async function analyseTest(test, cfg) {
    var job = workBegin('pumping', 'Analysing the pumping test');
    try {
      var analysis = await engine.analysePumping(test, cfg, {
        onProgress: function (fraction, stage) { workProgress(job, fraction, stage); },
      });
      /* the analysis holds its own copy of the test; that copy is the test */
      return { test: analysis.test, analysis: analysis, note: null, error: null };
    } catch (e) {
      var stopped = engine.isCancelled(e);
      return { test: test, analysis: null, note: stopped ? ANALYSIS_STOPPED : e.message,
        error: stopped ? null : e };
    } finally {
      workEnd(job);
    }
  }

  /* Analyse the loaded test again without re-reading any sheet: the Pumping
   * test page's answer to an analysis that was stopped. */
  async function reanalyseTest() {
    var seq = recomputeSeq, test = derived.test;
    if (!test) return;
    engine.cancel('analysePumping');
    var outcome = await analyseTest(test, config());
    /* a recompute since has replaced the test this analysed */
    if (seq !== recomputeSeq || derived.test !== test) return;
    derived.test = outcome.test;
    derived.analysis = outcome.analysis;
    derived.analysisNote = outcome.note;
    if (outcome.error) S.toast('Pumping sheet: ' + outcome.error.message, 'error');
    rebuildDesign();
    rebuildCosting();
  }

  function filled(value) { return value !== '' && value !== null && value !== undefined; }

  /* The first sheet that carries a header block seeds the project metadata,
   * and later sheets only fill blanks - a typo in one sheet must not overwrite
   * a value the analyst has already corrected.
   *
   * Once a second hole has been in hand, a test or a sample in its box may be
   * the first one's. It then fills a blank only where it names this hole. */
  function adoptSiteMetadata() {
    var site = Object.assign({}, store.get('site')), held = store.get('siteOf') || {};
    var several = severalHoles();
    var sheets = [derived.log, derived.test, derived.sample].concat(derived.soundings || [])
      .filter(function (sheet) {
        return sheet && sheet.site && (!several || sheet === derived.log || sameHole(sheet, held.log));
      });
    var changed = false;
    sheets.forEach(function (sheet) {
      Object.keys(site).forEach(function (key) {
        if (!filled(site[key]) && filled(sheet.site[key])) { site[key] = sheet.site[key]; changed = true; }
      });
    });
    if (changed) store.set('site', site);
    if (!derived.log || store.get('hole') !== held.hole) return;
    /* What the sheets of this hole say, to tell from it later what was typed.
     * It is kept as they say it, whatever stands in the box now, so that a
     * project opened again is the one that was saved. */
    var given = {};
    Object.keys(site).forEach(function (key) {
      var said = sheets.map(function (sheet) { return sheet.site[key]; }).filter(filled);
      if (said.length) given[key] = said;
    });
    store.set('siteOf', Object.assign({ others: {} }, held, { given: given }));
  }

  function severalHoles() {
    return Object.keys((store.get('siteOf') || {}).others || {}).length > 0;
  }

  /* The site details of a sheet that names another hole than the one in hand,
   * or null. With one hole they are the project's, however it is spelt. */
  function placeOfAnother(sheet) {
    return severalHoles() && derived.log && sheet && sheet.site && sheet.site.community &&
      !sameHole(sheet, derived.log) ? Object.assign({}, blankState().site, sheet.site) : null;
  }

  /* The pumping test and the water sample go with the hole they name, before
   * anything is worked out from what was `read`: a second borehole's reports
   * gave the first one's yield, water level and verdict on its water as its
   * own. A sheet that does not name the last hole, by community and reference,
   * stays in its box. The first hole gets its own back with its log, into a
   * box that is empty. True where a box changed. */
  function takeSheets(read) {
    var held = store.get('siteOf') || {}, log = read.log;
    if (!log || !held.log || C.holeKey(log) === C.holeKey({ site: {} }) || sameHole(held.log, log)) return false;
    var name = function (hole) {
      return S.normaliseKey(hole.borehole_ref) + ' ' + S.normaliseKey((hole.site || {}).community);
    };
    var sources = Object.assign({}, store.get('sources')), away = Object.assign({}, held.sheets);
    var left = {}, own = away[name(log)] || {}, back = {}, moved = false;
    [['pumping', read.test], ['quality', read.sample]].forEach(function (pair) {
      var role = pair[0], sheet = pair[1];
      if (sources[role] && sheet && sameHole(sheet, held.log)) {
        left[role] = sources[role];
        delete sources[role];
        moved = true;
      }
      if (!sources[role] && own[role]) {
        sources[role] = own[role];
        moved = true;
      } else if (own[role]) back[role] = own[role];
    });
    if (!moved) return false;
    if (Object.keys(left).length) away[name(held.log)] = Object.assign({}, away[name(held.log)], left);
    if (Object.keys(back).length) away[name(log)] = back; else delete away[name(log)];
    store.set('siteOf', Object.assign({}, held, { sheets: away }));
    store.set('sources', sources);
    if (Object.keys(left).length) {
      S.toast((left.pumping && left.quality ? 'The pumping test and the water sample are'
        : left.pumping ? 'The pumping test is' : 'The water sample is') + ' of ' + held.log.borehole_ref +
        ' at ' + held.log.site.community + ', and will be back with its drilling log.', 'warn');
    }
    return true;
  }

  /* By name: one community and one reference, both written. */
  function sameHole(a, b) {
    var ref = S.normaliseKey(a.borehole_ref);
    return !!ref && ref === S.normaliseKey(b.borehole_ref) &&
      S.normaliseKey((a.site || {}).community) === S.normaliseKey((b.site || {}).community);
  }

  /* The site details that are one hole's own, and those it shares with its
   * village. The others say whose project it is. */
  var OF_THE_HOLE = ['easting', 'northing', 'utm_zone', 'elevation_m', 'date'];
  var OF_THE_VILLAGE = ['community', 'chiefdom', 'district'];
  /* What else is typed or photographed at one hole: the supervisor's answers
   * with their evidence, the photographs in its reports, the details of its
   * handover and the swing of its water table. */
  var AT_THE_HOLE = ['supervision', 'photos', 'handover', 'seasonal'];

  /* The site details go with the hole, as its design does (takeHole): under
   * another hole's log the reports went on naming the last one's village and
   * mapping its position. What the last hole's sheets gave goes, and what was
   * typed of where it is; what was typed of the project stays where the new
   * log says nothing of it. So do the names of those who had its reports
   * issued with something outstanding: they stand for that hole. And so does
   * what was typed and photographed at it (takeTyped). The last hole gets its
   * own back with its log. A log that is taken out, or a file with
   * nothing of a hole in it, changes nothing here, and the same hole's log
   * corrected leaves what was typed. */
  function takeSite() {
    var log = derived.log, hole = store.get('hole');
    if (!log || !hole || hole === C.holeKey({ site: {} })) return;
    var held = store.get('siteOf') || {}, others = Object.assign({}, held.others);
    if (held.hole && held.hole !== hole) {
      var site = store.get('site'), given = held.given || {}, blank = blankState().site;
      var corrected = sameHole(held.log, log), waived = store.get('overrides') || {}, last = {};
      AT_THE_HOLE.forEach(function (key) { last[key] = store.get(key); });
      if (!corrected) others[held.hole] = Object.assign({ site: site, overrides: waived }, last);
      var known = keyAmong(others, log);
      var own = Object.prototype.hasOwnProperty.call(others, known) ? others[known] : {};
      delete others[known];
      var next = own.site || Object.assign({}, site);
      var says = log.site || {}, village = S.normaliseKey(site.community) === S.normaliseKey(says.community);
      if (!own.site) Object.keys(site).forEach(function (key) {
        var typed = filled(site[key]) && (given[key] || []).indexOf(site[key]) < 0;
        var stays = corrected ? typed
          : OF_THE_VILLAGE.indexOf(key) >= 0 ? village && (typed || !filled(says[key]))
            : OF_THE_HOLE.indexOf(key) < 0 && typed && !filled(says[key]);
        if (!stays) next[key] = blank[key] === undefined ? null : blank[key];
      });
      store.set('site', next);
      if (!corrected) {
        /* the survey is of no one hole */
        waived = Object.assign({}, waived);
        C.BOREHOLE_KINDS.forEach(function (kind) { if (kind !== 'geophysical') delete waived[kind]; });
        store.set('overrides', Object.assign({}, own.overrides, waived));
        var away = Object.keys(site).some(function (key) {
          return filled(site[key]) && site[key] !== next[key] && site[key] !== blank[key] &&
            (given[key] || []).indexOf(site[key]) < 0;
        });
        /* out of sight, and not lost */
        if (takeTyped(own, last, village) || away) {
          S.toast('What was typed and photographed for the last borehole (' + held.hole.split('; ').join(', ') +
            ') is put away, and will be back with its drilling log.', 'warn');
        }
      }
    }
    store.set('siteOf', { hole: hole, others: others, given: held.given || {}, sheets: held.sheets || {},
      log: { borehole_ref: log.borehole_ref, site: { community: (log.site || {}).community } } });
  }

  /* Whether anything is typed, ticked or photographed in what is kept so. */
  function anyTyped(value) {
    if (!value || typeof value !== 'object') return filled(value) && value !== false;
    return Object.keys(value).some(function (key) { return anyTyped(value[key]); });
  }

  /* What was typed or photographed at the hole now in hand, or nothing yet.
   * The next hole's handover report named the last one's committee, and its
   * supervision record had the last one's answers and photographs. A committee
   * is its village's, and stays for another hole there. The photographs of the
   * survey are of no one hole, and the identifier on the plate goes with the
   * asset record (takeRecords). True where something of the last hole went. */
  function takeTyped(own, last, village) {
    var blank = blankState(), handover = last.handover || {};
    return AT_THE_HOLE.filter(function (key) {
      var next = Object.assign({}, own[key] || blank[key]);
      if (key === 'handover') {
        if (!own.handover && village) {
          next.committee = handover.committee || [];
          next.language = handover.language || '';
        }
        next.assetId = handover.assetId || '';
      }
      if (key === 'photos' && (last.photos || {}).geophysical) next.geophysical = last.photos.geophysical;
      store.set(key, next);
      return Object.keys(last[key] || {}).some(function (part) {
        return last[key][part] !== next[part] && anyTyped(last[key][part]);
      });
    }).length > 0;
  }

  /* The key the things of the log's hole are kept under: its own, or that of
   * another version of its log, which gives the same community and the same
   * reference. This is key_among in depth_spine/kept.py. */
  function keyAmong(kept, log) {
    var hole = C.holeKey(log), community = (log.site || {}).community, start;
    if (Object.prototype.hasOwnProperty.call(kept, hole) || !community || !log.borehole_ref) return hole;
    start = (community + '; ' + log.borehole_ref + '; ').toLowerCase();
    return Object.keys(kept).filter(function (key) {
      return (key + '; ').toLowerCase().indexOf(start) === 0;
    })[0] || hole;
  }

  /* The one pump intake depth every document prints (C.pumpIntakeDepth):
   * the deeper of the yield recommendation's and the seasonal projection's,
   * as [depth, why]. The design was fed the yield's depth alone, so the
   * drawing and the completion report gave one depth and the pumping report,
   * built with the seasonal projection, another (hydraulics-6). */
  function recommendedIntake() {
    if (!derived.analysis || !derived.analysis.yield_recommendation) return [null, ''];
    return C.pumpIntakeDepth(derived.analysis, currentSeasonal(derived.analysis));
  }

  function rebuildDesign() {
    derived.design = null;
    /* why there is none, in the engine's words, for the pages that ask */
    derived.designNote = '';
    var cfg = config();
    var interp = bestInterpretation();
    var swl = derived.test ? derived.test.static_water_level_m : null;
    var custom = store.get('design') || {};
    /* a depth that is typed is the depth, 0 included: the box went on showing
     * 0 while the hole was designed at the log's 70 m */
    var totalDepth = S.isNum(custom.totalDepth) ? custom.totalDepth
      : (derived.log && derived.log.total_depth_m) || (interp && interp.max_drilling_depth_m);
    if (!S.isNum(totalDepth)) return;
    var rec = derived.analysis ? derived.analysis.yield_recommendation : null;
    var advised = recommendedIntake()[0], intake = S.isNum(custom.pumpIntake) ? custom.pumpIntake : advised;
    try {
      derived.design = C.designBorehole({
        log: derived.log, interpretation: interp,
        staticWaterLevelM: swl === undefined ? null : swl,
        pumpIntakeM: intake,
        pumpIntakeBy: intake !== advised ? 'analyst'
          : (rec && advised !== rec.pump_installation_depth_m ? 'seasonal' : ''),
        /* the shallowest intake the test supports, whoever chose the depth:
         * the design moves an intake up out of a screen only as far as that */
        pumpIntakeFloorM: rec
          ? C.pumpIntakeFloor(rec, cfg.pumping.pump_submergence_min_m) : null,
        rules: cfg.design, totalDepthM: totalDepth,
        screensM: custom.screens && custom.screens.length ? custom.screens : null,
        /* the rising main follows the Water quality page's sample */
        quality: derived.assessment || null,
      });
    } catch (e) {
      derived.designNote = e.message;
      S.toast('Borehole design: ' + e.message, 'warn');
    }
  }

  /* The analyst changes the design: its depth, its intake or its screens. The
   * drawing and the bill follow, and the signatures on the design and on the
   * price go: a signature has to belong to the numbers that were in front of
   * the person at the time. */
  function setDesign(change) {
    store.set('design', Object.assign({}, store.get('design'), change));
    var ledger = Object.assign({}, spineLedger());
    delete ledger.design; delete ledger.costing;
    store.set('spine.ledger', ledger);
    rebuildDesign(); rebuildCosting();
  }

  /* Make the hole of the log just read the one in hand. What the analyst set
   * for the last one (the depth, the intake and the screens, the signatures,
   * the overburden typed for its price) is put away under that hole's key,
   * and what was set for this one comes back if it was in hand before. Every
   * way a log can come or go (the file box and its Remove, the drilling
   * co-pilot, a project, the session restored) is read by a recompute, which
   * calls this: one hole's screens and signatures never pass to another's
   * log, and a wrong file destroys nothing. What was typed before there was
   * a log is a plan's, and gives way to the log in the same way. */
  function takeHole() {
    var hole = C.holeKey(derived.log), last = store.get('hole', null);
    if (hole === last) return;
    store.set('hole', hole);
    /* null in a session or a project file from before this was recorded:
     * what is set there belongs to the log that came with it */
    if (last === null) return;
    var holes = Object.assign({}, store.get('holes'));
    holes[last] = { design: store.get('design'), ledger: spineLedger(),
      overburden_m: store.get('costing.overburden_m') };
    var own = Object.prototype.hasOwnProperty.call(holes, hole) ? holes[hole] : {};
    delete holes[hole];
    store.set('holes', holes);
    store.set('design', Object.assign(blankState().design, own.design));
    store.set('spine.ledger', own.ledger || {});
    store.set('costing.overburden_m', S.isNum(own.overburden_m) ? own.overburden_m : null);
  }

  /* The discharges typed on the Pumping test page are kept by the test they
   * were typed for (C.testKey), so that another borehole's sheet is analysed at
   * its own. A project from before that has them by step alone: they are those
   * of the test it came with. */
  function takeTest() {
    var typed = store.get('pumping.manualDischarges') || {}, held = {}, loose = {};
    Object.keys(typed).forEach(function (key) {
      (typed[key] && typeof typed[key] === 'object' ? held : loose)[key] = typed[key];
    });
    if (!derived.test || !Object.keys(loose).length) return;
    held[C.testKey(derived.test)] = loose;
    store.set('pumping.manualDischarges', held);
  }

  function typeDischarge(test, step, value) {
    var typed = Object.assign({}, store.get('pumping.manualDischarges')), key = C.testKey(test);
    var own = Object.assign({}, typed[key]);
    own[step] = value;
    typed[key] = own;
    store.set('pumping.manualDischarges', typed);
  }

  /* The rate catalogue with the analyst's edits applied. Used by the Costing
   * page and by the Depth Spine, which signs off the number it shows. */
  function costingRates() {
    var overrides = store.get('costing.rateOverrides') || {};
    return C.loadRates().map(function (rate) {
      var override = overrides[rate.code];
      /* an edited rate keeps its relative spread, so the cost distribution
       * is drawn around the rate typed; nobody is paid for work done to them */
      return override === undefined || override === null || override === '' || Number(override) < 0
        ? rate : C.rateWithLikely(rate, Number(override));
    });
  }

  /* The least each box of the Costing page can hold, as on the desktop app's
   * page, and those that count whole things. */
  var COST_LEAST = { mobilisation_km: 0, wq_samples: 0, handpumps: 0, overheads: 0, margin: 0,
    contingency: 0, vat: 0, programme_n: 1, success_rate: 1, inter_site_km: 0 };
  var COST_COUNTS = ['wq_samples', 'handpumps', 'programme_n'];

  /* What the Costing page's boxes hold, for every page that prices the hole.
   * A box that was emptied counts as none of it, and an exchange or a success
   * rate as the toolkit's own. An empty box was no number at all: the bill had
   * no handpump where the Depth Spine, whose price is the one signed, had one,
   * and a bill with no figure for its overheads could be neither signed nor
   * awarded. Half a borehole stopped the page the same way, and a number below
   * none took money off the price. */
  function costingTyped() {
    var costing = Object.assign({}, store.get('costing')), start = blankState().costing;
    if (!S.isNum(costing.success_rate)) costing.success_rate = start.success_rate;
    Object.keys(COST_LEAST).forEach(function (key) {
      var value = S.isNum(costing[key]) ? costing[key] : 0;
      costing[key] = Math.max(COST_COUNTS.indexOf(key) < 0 ? value : Math.round(value), COST_LEAST[key]);
    });
    costing.success_rate = Math.min(costing.success_rate, 100);
    if (!(costing.exchange > 0)) costing.exchange = start.exchange;
    return costing;
  }

  function costingOptions() {
    var costing = costingTyped();
    return {
      overheadsPercent: costing.overheads, marginPercent: costing.margin,
      contingencyPercent: costing.contingency, vatPercent: costing.vat,
      exchangeRate: costing.exchange,
    };
  }

  /* the least and the greatest depth a borehole is priced for with no design */
  var COST_DEPTH_M = [1, C.MAX_TOTAL_DEPTH_M];

  function rebuildCosting() {
    derived.estimate = null; derived.programme = null;
    derived.costInputs = null; derived.costRates = null;
    derived.costNote = '';
    var costing = costingTyped();
    var inputs;
    if (derived.design) {
      inputs = C.inputsFromDesign(derived.design, {
        mobilisationDistanceKm: costing.mobilisation_km,
        overburdenM: overburdenFromData(),
      });
    } else if (S.isNum(costing.total_depth_m)) {
      if (costing.total_depth_m < COST_DEPTH_M[0] || costing.total_depth_m > COST_DEPTH_M[1]) {
        derived.costNote = C.phrase('costing.depth_outside',
          { depth: costing.total_depth_m, low: COST_DEPTH_M[0], high: COST_DEPTH_M[1] });
        return;
      }
      /* no drawing yet: the diameters and the seal come from the rules the
       * Settings page holds, not from the engine's own defaults */
      var rules = config().design;
      /* with no drawing the rising main still follows the water, priced
       * over the whole depth (the estimate says so) since no intake is drawn */
      var choice = C.risingMainChoice(derived.assessment || null, rules);
      inputs = C.costingInputs({
        total_depth_m: costing.total_depth_m,
        overburden_m: costing.overburden_m > 0 ? costing.overburden_m : null,
        mobilisation_distance_km: costing.mobilisation_km,
        borehole_diameter_in: rules.borehole_diameter_in,
        casing_diameter_in: rules.casing_diameter_in,
        sanitary_seal_m: rules.sanitary_seal_depth_m,
        rising_main_material: choice.upgraded ? choice.material : '',
      });
    } else {
      return;
    }
    inputs.wq_samples = costing.wq_samples;
    inputs.handpumps = costing.handpumps;

    var rates = costingRates();
    try {
      derived.estimate = C.estimateBoreholeCost(inputs, rates, costingOptions());
      /* what the cost distribution samples from, beside the estimate */
      derived.costInputs = inputs; derived.costRates = rates;
      if (costing.programme_n > 1) {
        derived.programme = C.estimateProgrammeCost(inputs, costing.programme_n,
          Object.assign({
            rates: rates, successRatePercent: costing.success_rate,
            interSiteDistanceKm: costing.inter_site_km,
          }, costingOptions()));
      }
    } catch (e) {
      S.toast('Cost estimate: ' + e.message, 'warn');
    }
  }

  /* The overburden the cost model wants, and the sentence saying where it
   * came from: the engine's overburdenBasis over this project's log and its
   * first-ranked sounding, as the Streamlit app asks it. */
  function overburdenFromBasis() {
    return C.overburdenBasis(derived.log || null, bestInterpretation(),
      derived.design ? derived.design.total_depth_m : null);
  }

  /* The thickness typed on the Costing page, else what the project's data
   * gives; null leaves it to the rule of thumb. */
  function overburdenFromData() {
    var typed = store.get('costing.overburden_m');
    if (typed > 0) return typed;
    var basis = overburdenFromBasis();
    return basis ? basis.depth : null;
  }

  function bestInterpretation() {
    if (!derived.interpretations || !derived.interpretations.length) return null;
    var ranked = derived.interpretations.slice().sort(function (a, b) {
      return (a.rank || 99) - (b.rank || 99);
    });
    return ranked[0];
  }
