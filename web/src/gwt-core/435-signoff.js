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

  /** The rows of a report's sign-off table, and the sentences under it. A
   * decision signed on other figures than the report's is printed with a
   * sentence saying so.
   * @param {string} report
   * @param {Rec|null} decisions the record of each signed stage
   * @param {Rec} figures as recommendation takes them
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
      var now = recommendation(stage, figures);
      if (now !== null && now !== record.recommended) {
        notes.push(phrase('signoff.superseded', { label: label, before: record.recommended, now: now }));
      }
    });
    return { rows: rows, notes: notes };
  }

  Object.assign(C, { recommendation: recommendation, signOffLines: signOffLines });

