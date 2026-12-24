  /* ================================================================ sign-off
   * groundwater/signoff.py. The decisions signed on the Depth Spine, as the
   * reports print them. The words are in data/text/signoff.yaml.
   */

  /** The stages whose decisions each report prints. */
  var REPORT_STAGES = {
    completion: ['design'],
    pumping: ['design'],
    quality: ['quality'],
    handover: ['design', 'quality'],
    costing: ['costing'],
    procurement: ['costing'],
  };

  /** What the toolkit recommends at a stage, in the words that are signed;
   * null where the figures of the stage are not there.
   * @param {string} stage design, quality or costing
   * @param {Rec} figures the analysis, the assessment and the estimate
   * @returns {string|null}
   */
  function recommendation(stage, figures) {
    if (stage === 'design') {
      var rec = figures.analysis ? figures.analysis.yield_recommendation : null;
      if (!rec || !isFiniteNum(rec.safe_yield_m3_per_h)) return phrase('signoff.yield_pending');
      return rec.yield_range_text || yieldRangeText(rec);
    }
    if (stage === 'quality') {
      return figures.assessment ? phraseTable('signoff.verdicts')[figures.assessment.verdict_state] : null;
    }
    return figures.estimate
      ? 'US$ ' + thousandsFixed(pyRound(figures.estimate.price_usd, 0), 0) : null;
  }

  /** The design a signature stands for, in the words it is kept in.
   * @param {Rec} design
   * @returns {string}
   */
  function signedDesignText(design) {
    var none = phrase('signoff.not_known');
    var fill = design.gravel_pack, grout = design.sanitary_seal;
    var sections = design.drilled_sections || [];
    return phrase('signoff.signed_design', {
      depth: design.total_depth_m,
      hole: sections.length > 1
        ? sections.map(function (/** @type {number[]} */ s) {
          return formatG(s[2]) + ' in to ' + formatG(s[1]) + ' m';
        }).join(', ') : formatG(design.borehole_diameter_in) + ' in',
      casing: design.casing_diameter_in, material: design.casing_material,
      screens: design.screens.map(function (/** @type {Rec} */ s) {
        return formatG(s.top_m) + '-' + formatG(s.bottom_m);
      }).join(', ') + ' m',
      slot: design.screen_slot_mm,
      fill: design.annular_fill === 'none' ? 'none'
        : design.annular_fill + ' (' + design.annular_fill_material + ') ' +
          formatG(fill[0]) + '-' + formatG(fill[1]) + ' m',
      grout: formatG(grout[0]) + '-' + formatG(grout[1]) + ' m',
      level: isFiniteNum(design.static_water_level_m)
        ? pyFixed(design.static_water_level_m, 2) + ' m' : none,
      intake: isFiniteNum(design.pump_intake_m) ? formatG(design.pump_intake_m) + ' m' : none,
      rising_main: design.rising_main ? design.rising_main.material : none,
    });
  }

  /** The bill of quantities a signed price stands for.
   * @param {Rec} estimate
   * @returns {string}
   */
  function signedBillText(estimate) {
    return estimate.items.map(function (/** @type {Rec} */ line) {
      return phrase('signoff.signed_line', { item: line.item, quantity: line.quantity,
        unit: line.unit, rate: line.unit_cost_usd });
    }).concat(phrase('signoff.signed_rates',
      { overheads: estimate.overheads_percent, margin: estimate.margin_percent })).join('; ');
  }

  /** What a person signs at a stage: the toolkit's recommendation, and the
   * detail it stands for. A verdict on the water has none: its words say all
   * that is signed.
   * @param {string} stage design, quality or costing
   * @param {Rec} figures the design, the analysis, the assessment and the estimate
   * @returns {{recommended: string|null, detail: string|null}}
   */
  function toSign(stage, figures) {
    var detail = null;
    if (stage === 'design' && figures.design) detail = signedDesignText(figures.design);
    else if (stage === 'costing' && figures.estimate) detail = signedBillText(figures.estimate);
    return { recommended: recommendation(stage, figures), detail: detail };
  }

  /** What was recommended when a decision was signed and what is now, or null
   * while the decision stands. A name put to one design is not a name put to
   * the next, although both give the same yield: so where the figure is the
   * same, the design or the bill behind it is compared, and the two texts are
   * the parts that differ. A decision without a detail, from an older file, is
   * held to its figure alone.
   * @param {Rec} record
   * @param {{recommended: string|null, detail?: string|null}} now toSign of its stage
   * @returns {[string, string]|null}
   */
  function superseded(record, now) {
    if (now.recommended !== record.recommended) return [record.recommended, String(now.recommended)];
    if (!record.detail || !now.detail) return null;
    var before = record.detail.split('; '), after = now.detail.split('; ');
    var old = before.filter(function (/** @type {string} */ part) { return after.indexOf(part) < 0; });
    var fresh = after.filter(function (part) { return before.indexOf(part) < 0; });
    if (!old.length && !fresh.length) return null;
    var nothing = phrase('signoff.no_such_line');
    return [old.join('; ') || nothing, fresh.join('; ') || nothing];
  }

  /** The rows of a report's sign-off table, and the sentences under it. A
   * decision signed on other figures than the report's is printed with a
   * sentence saying so.
   * @param {string} report
   * @param {Rec|null} decisions the record of each signed stage
   * @param {Rec} figures as toSign takes them
   * @returns {{rows: string[][], notes: string[]}}
   */
  function signOffLines(report, decisions, figures) {
    /** @type {string[][]} */
    var rows = [];
    /** @type {string[]} */
    var notes = [];
    (REPORT_STAGES[report] || []).forEach(function (/** @type {string} */ stage) {
      var record = (decisions || {})[stage];
      if (!record) return;
      var label = phraseTable('signoff.stages')[stage];
      var overridden = record.status === 'overridden';
      rows.push([label, overridden ? 'Overridden' : 'Accepted', record.value,
        record.signatory + '\n' + record.at + ' UTC']);
      if (overridden) {
        notes.push(phrase('signoff.overridden',
          { label: label, recommended: record.recommended, reason: record.reason }));
      }
      if (!record.clean) notes.push(phrase('signoff.flagged', { label: label }));
      var now = toSign(stage, figures), changed = superseded(record, now);
      if (now.recommended !== null && changed) {
        notes.push(phrase('signoff.superseded', { label: label, before: changed[0], now: changed[1] }));
      }
    });
    return { rows: rows, notes: notes };
  }

  Object.assign(C, {
    recommendation: recommendation, toSign: toSign, superseded: superseded,
    signOffLines: signOffLines,
  });

