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
    return figures.estimate ? signedPrice(figures.estimate.price_usd) : null;
  }

  /** A price as it is signed. To the cent first: a contract is added up line
   * by line, and at half a dollar the last digits of that sum would round it to
   * another figure than the price it was awarded at.
   * @param {number} usd
   * @returns {string}
   */
  function signedPrice(usd) {
    return 'US$ ' + thousandsFixed(pyRound(pyRound(usd, 2), 0), 0);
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
   * held to its figure alone. The second text is null where there is nothing to
   * compare with, because what was signed is no longer in the project.
   * @param {Rec} record
   * @param {{recommended: string|null, detail?: string|null}} now toSign of its stage
   * @returns {[string, string|null]|null}
   */
  function superseded(record, now) {
    if (now.recommended !== record.recommended) return [record.recommended, now.recommended];
    if (!record.detail) return null;
    if (!now.detail) return [record.recommended, null];
    var before = record.detail.split('; '), after = now.detail.split('; ');
    var old = before.filter(function (/** @type {string} */ part) { return after.indexOf(part) < 0; });
    var fresh = after.filter(function (part) { return before.indexOf(part) < 0; });
    if (!old.length && !fresh.length) return null;
    var nothing = phrase('signoff.no_such_line');
    return [old.join('; ') || nothing, fresh.join('; ') || nothing];
  }

  /** The sentence beside a decision that is not of the figures there now, or
   * null while it stands.
   * @param {string} stage design, quality or costing
   * @param {Rec} record
   * @param {{recommended: string|null, detail?: string|null}} now toSign of the stage
   * @returns {string|null}
   */
  function outOfDate(stage, record, now) {
    var changed = superseded(record, now), label = phraseTable('signoff.stages')[stage];
    if (!changed) return null;
    return changed[1] === null ? phrase('signoff.figures_gone', { label: label })
      : phrase('signoff.superseded', { label: label, before: changed[0], now: changed[1] });
  }

  /** One signed stage as it is kept, or null where it is not a decision: a
   * signature needs its value, its name and its time. This app once signed a
   * decision without a name as "unsigned", and wrote "a pending yield" for the
   * design whose test gives no yield yet. The one is nobody's signature, and the
   * other is read in the words of today, or the design would read as changed.
   * This is clean_record in depth_spine/kept.py.
   * @param {string} stage design, quality or costing
   * @param {any} record
   * @returns {Rec|null}
   */
  function cleanDecision(stage, record) {
    if (!isRecord(record) || (record.status !== 'accepted' && record.status !== 'overridden')) return null;
    /** @type {Rec} */
    var out = { stage: stage, status: record.status, clean: record.clean === true };
    ['value', 'recommended', 'signatory', 'at', 'reason', 'detail'].forEach(function (field) {
      if (typeof record[field] === 'string' && record[field].trim()) out[field] = record[field];
    });
    var needed = ['value', 'recommended', 'signatory', 'at']
      .concat(record.status === 'overridden' ? ['reason'] : []);
    if (needed.some(function (field) { return !(field in out); }) ||
        out.signatory.trim() === 'unsigned') return null;
    if (stage === 'design') {
      ['value', 'recommended'].forEach(function (field) {
        if (out[field] === 'a pending yield') out[field] = phrase('signoff.yield_pending');
      });
    }
    return out;
  }

  /** The sentence beside a price that is not the one a contract was awarded
   * at, or was signed on another bill that comes to the same sum. Null where it
   * is the contract's; one without a bill, from an older file, is held to its
   * sum alone.
   * @param {Rec} record
   * @param {Rec} contract
   * @returns {string|null}
   */
  function notTheContracts(record, contract) {
    var label = phraseTable('signoff.stages').costing, price = signedPrice(contractSum(contract));
    if (record.value !== price) {
      return phrase('signoff.contract_differs', { label: label, value: record.value, contract: price });
    }
    var changed = superseded(record, { recommended: record.recommended,
      detail: contract.bill || record.detail });
    return changed && phrase('signoff.contract_bill_differs',
      { label: label, before: changed[0], now: changed[1] });
  }

  /** The price decision a payment certificate prints: the one kept with the
   * contract when it was awarded. A price can also be signed after the award.
   * So where there was no decision then, or it was not of this contract, the
   * one on the Depth Spine now is taken if it is of the contract's sum and bill.
   * @param {Rec|null|undefined} awarded
   * @param {Rec|null|undefined} present
   * @param {Rec} contract
   * @returns {Rec|null}
   */
  function contractDecision(awarded, present, contract) {
    return [awarded, present].filter(function (record) {
      return record && !notTheContracts(record, contract);
    })[0] || awarded || null;
  }

  /** The rows of a report's sign-off table, and the sentences under it. A
   * decision signed on other figures than the report's, or on figures that are
   * gone, is printed with a sentence saying so. The figure of a payment
   * certificate is its contract, which does not move with the estimate: the
   * price signed is held to its sum and its bill.
   * @param {string} report
   * @param {Rec|null} decisions the record of each signed stage
   * @param {Rec} figures as toSign takes them, or {contract} on a certificate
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
      var said = figures.contract ? notTheContracts(record, figures.contract)
        : outOfDate(stage, record, toSign(stage, figures));
      if (said) notes.push(said);
    });
    return { rows: rows, notes: notes };
  }

  Object.assign(C, {
    recommendation: recommendation, toSign: toSign, superseded: superseded,
    cleanDecision: cleanDecision, contractDecision: contractDecision,
    signOffLines: signOffLines,
  });

