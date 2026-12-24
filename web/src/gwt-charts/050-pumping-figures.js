  /* ====================================================== pumping test figures
   *
   * hydraulics/plots.py draws the same figures for the Python's reports, and
   * the two are laid out alike: drawdown downwards, the key under the axes,
   * a fitted line that stops at the edge of the plot, and a hatched band
   * where the sheet puts a water level no hole can hold.
   */

  /* A colour per step, as STEP_COLOURS has them: never one that could be
   * taken for the recovery's. Its readings have a mark for each turn of the
   * colours, or the seventh step looks like the first. A square is the
   * recovery's. */
  function stepColour(p, k) {
    return p.cat[[0, 2, 6, 3, 5, 4][k % 6]];
  }
  function stepMark(k) {
    return ['circle', 'triangle', 'diamond'][Math.floor(k / 6) % 3];
  }

  function levelNumbers(values) {
    return (values || []).filter(function (v) { return typeof v === 'number' && isFinite(v); });
  }

  /* The intake and the hole bottom, so a level past either is seen to be: as
   * depths, or as drawdown below static when `offset` is the static level.
   * The pump setting is named as the test's, not as a recommendation. */
  function depthReferences(test, offset, p) {
    var refs = [];
    if (test.pump_setting_m) {
      refs.push({ y: test.pump_setting_m - offset, dash: '2 3', colour: p.neutral, weight: 1.3,
        label: 'Test pump intake ' + C.pyFixed(test.pump_setting_m, 0) + ' m' });
    }
    if (test.borehole_depth_m) {
      refs.push({ y: test.borehole_depth_m - offset, dash: '7 3 2 3', weight: 1.4,
        colour: relativeLuminance(p.surface) < 0.5 ? '#C6A377' : '#7A5C3A',
        label: 'Borehole bottom ' + C.pyFixed(test.borehole_depth_m, 0) + ' m' });
    }
    return refs;
  }

  /* Where no water level can stand, when a reading is there: under the bottom
   * of the hole, or above the static level, which is a negative drawdown.
   * The readings are still drawn as they were recorded, over a band the key
   * names, so the figure says which of them the sheet's checks doubt. */
  function impossibleBands(test, levels, offset, p) {
    var swl = test.static_water_level_m, bottom = test.borehole_depth_m, bands = [];
    if (bottom && Math.max.apply(null, levels) > bottom - offset) {
      bands.push({ from: bottom - offset, to: Infinity, kind: 'band', colour: p.critical,
        label: 'Below the bottom of the hole' });
    }
    if (swl !== null && swl !== undefined && Math.min.apply(null, levels) < swl - offset - 0.01) {
      bands.push({ from: -Infinity, to: swl - offset, kind: 'band', lean: 'back',
        colour: p.critical, label: 'Above the static water level (negative drawdown)' });
    }
    return bands;
  }

  function drawBands(f, bands) {
    bands.forEach(function (band) {
      var top = band.from === -Infinity ? f.margin.top : f.fy(band.from);
      var base = band.to === Infinity ? f.margin.top + f.plotH : f.fy(band.to);
      f.plot.appendChild(svgEl('rect', { x: f.margin.left, y: top, width: f.plotW,
        height: Math.max(0, base - top), fill: band.colour, 'fill-opacity': 0.07 }));
      f.plot.appendChild(hatching(f.margin.left, top, f.plotW, Math.max(0, base - top),
        band.lean, band.colour));
    });
  }

  /* What is said under a figure of the water level: that the sheet gave no
   * reading to draw, and what its own checks say of levels that cannot be
   * right, the first sentence of each, as the page and the report print it. */
  function levelNotes(test) {
    var said = (test.steps || []).length ? [] : [C.phrase('pumping.no_readings_drawn')];
    C.LEVEL_FLAGS.forEach(function (code) {
      (test.flags || []).forEach(function (flag) {
        if (flag.code !== code) return;
        var first = /^([\s\S]*?\.)\s+[A-Z]/.exec(flag.message);
        said.push(first ? first[1] : flag.message);
      });
    });
    return said;
  }

  function levelDomain(levels, others) {
    var all = levels.concat(others);
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    var pad = 0.06 * ((hi - lo) || 1);
    return [lo - pad, hi + pad];
  }

  /* One series of readings: the line, its markers, and its points for the hover. */
  function drawSeries(f, xs, ys, kind, colour) {
    var pts = [];
    xs.forEach(function (x, i) {
      if (typeof ys[i] === 'number' && isFinite(ys[i])) {
        pts.push({ px: f.fx(x), py: f.fy(ys[i]), x: x, y: ys[i] });
      }
    });
    f.plot.appendChild(polyline(pts.map(function (pt) { return [pt.px, pt.py]; }),
      { stroke: colour, 'stroke-width': 1.8 }));
    pts.forEach(function (pt) {
      /* a thin ring: readings a minute apart would white each other out */
      var mark = marker(pt.px, pt.py, kind, colour, f.palette.surface, kind === 'square' ? 2.6 : 2.9);
      mark.setAttribute('stroke-width', 0.6);
      f.plot.appendChild(mark);
    });
    return pts;
  }

  function levelRule(f, line) {
    f.plot.appendChild(svgEl('line', {
      x1: f.margin.left, y1: f.fy(line.y), x2: f.margin.left + f.plotW, y2: f.fy(line.y),
      stroke: line.colour, 'stroke-width': line.weight, 'stroke-dasharray': line.dash,
    }));
  }

  function testOverview(test, analysis, options) {
    var opts = options || {}, p = palette();
    var swl = test.static_water_level_m;
    var steps = test.steps || [];
    /* each step on the test's clock, so steps timed from their own start
     * are drawn one after another rather than stacked on the same hour */
    var offsets = C.stepOffsetsMin(steps);
    var allT = [], allWl = [];
    steps.forEach(function (s, i) {
      allT = allT.concat(s.time_min.map(function (t) { return t + offsets[i]; }));
      allWl = allWl.concat(levelNumbers(s.water_level_m));
    });
    var duration = test.pumping_duration_min || (allT.length ? Math.max.apply(null, allT) : 0);
    var recShift = (test.recovery_time_min || []).map(function (t) { return duration + t; });
    var recWl = test.recovery_level_m || [];
    var levels = allWl.concat(levelNumbers(recWl));

    var lines = depthReferences(test, 0, p);
    if (swl !== null && swl !== undefined) {
      lines.unshift({ y: swl, dash: '6 4', colour: p.inkSoft, weight: 1.4,
        label: 'Static water level ' + C.pyFixed(swl, 2) + ' m' });
    }
    var bands = levels.length ? impossibleBands(test, levels, 0, p) : [];
    var key = steps.map(function (step, i) {
      return {
        label: (steps.length > 1 ? step.label : 'Pumping phase') + (step.discharge_m3_per_h
          ? ' (' + C.formatG(step.discharge_m3_per_h) + ' m³/h)' : ' (Q pending)'),
        kind: stepMark(i), line: true, colour: steps.length > 1 ? stepColour(p, i) : p.accent,
      };
    });
    var colours = key.map(function (k) { return k.colour; });
    if (recShift.length) {
      key.push({ label: 'Recovery', kind: 'square', line: true, colour: p.secondary });
    }
    lines.forEach(function (line) {
      key.push({ label: line.label, kind: 'line', dash: line.dash, colour: line.colour,
        weight: line.weight });
    });

    var f = keyedFrame({
      width: opts.width || figureWidth(740, 620), height: opts.height || 360,
      title: opts.title || 'Pumping test overview',
      /* a recovery whose pumping could not be read counts from the stop */
      xLabel: 'Time since pumping ' + (recShift.length && !steps.length ? 'stopped' : 'started') + ' (min)',
      yLabel: 'Water level (m below datum)',
      yDown: true,
      xDomain: [0, Math.max.apply(null, [1].concat(allT, recShift)) * 1.02],
      yDomain: levelDomain(levels.length ? levels : [0, 1],
        lines.map(function (line) { return line.y; })),
      key: key.concat(bands), notes: levelNotes(test), keyColumns: 3,
    });
    drawBands(f, bands);
    lines.forEach(function (line) { levelRule(f, line); });
    var series = steps.map(function (step, i) {
      return { label: step.label, points: drawSeries(f,
        step.time_min.map(function (t) { return t + offsets[i]; }),
        step.water_level_m, stepMark(i), colours[i]) };
    });
    if (recShift.length) {
      series.push({ label: 'Recovery',
        points: drawSeries(f, recShift, recWl, 'square', p.secondary) });
    }
    if (opts.hover !== false) {
      addHover(f, series, {
        format: function (pt) {
          return 't = ' + S.sig(pt.x, 4) + ' min · level ' + pt.y.toFixed(2) + ' m';
        },
      });
    }
    return f.svg;
  }

  /* The drawdown of every step on the test's clock: the panel plot_step_test
   * draws in the Python, and all there is to draw while the discharges are
   * missing. Null when the sheet is not a step test. */
  function stepDrawdownPlot(test, options) {
    var opts = options || {}, p = palette();
    var steps = (test && test.steps) || [];
    if (!steps.length || String(test.test_type || '').indexOf('step') !== 0) return null;
    var known = test.static_water_level_m !== null && test.static_water_level_m !== undefined;
    var swl = known ? test.static_water_level_m : 0;
    var offsets = C.stepOffsetsMin(steps);
    var drawdowns = steps.map(function (s) {
      return s.water_level_m.map(function (v) {
        return typeof v === 'number' && isFinite(v) ? v - swl : null;
      });
    });
    var levels = levelNumbers([].concat.apply([], drawdowns));
    if (!levels.length) return null;
    var lines = depthReferences(test, swl, p);
    var bands = impossibleBands(test, levels, swl, p);
    var ends = steps.map(function (s, i) { return Math.max.apply(null, s.time_min) + offsets[i]; });
    var f = keyedFrame({
      width: opts.width || figureWidth(560), height: opts.height || 330,
      title: opts.title || 'Drawdown of each step',
      xLabel: 'Time since test start (min)',
      yLabel: known ? 'Drawdown below static (m)' : 'Water level (m)', yDown: true,
      xDomain: [0, Math.max.apply(null, [1].concat(ends)) * 1.02],
      yDomain: levelDomain(levels, lines.map(function (line) { return line.y; })
        .concat(known ? [0] : [])),
      key: steps.map(function (step, i) {
        return {
          label: step.label + (step.discharge_m3_per_h ? ', Q = ' +
            C.pyFixed(step.discharge_m3_per_h, 1) + ' m³/h' : ', Q pending'),
          kind: stepMark(i), line: true, colour: stepColour(p, i),
        };
      }).concat(lines.map(function (line) {
        return { label: line.label, kind: 'line', dash: line.dash, colour: line.colour,
          weight: line.weight };
      }), bands),
      notes: levelNotes(test), keyColumns: 3,
    });
    drawBands(f, bands);
    lines.forEach(function (line) { levelRule(f, line); });
    var series = steps.map(function (step, i) {
      return { label: step.label, points: drawSeries(f,
        step.time_min.map(function (t) { return t + offsets[i]; }), drawdowns[i],
        stepMark(i), stepColour(p, i)) };
    });
    if (opts.hover !== false) {
      addHover(f, series, {
        format: function (pt) {
          return 't = ' + S.sig(pt.x, 4) + ' min · s = ' + pt.y.toFixed(2) + ' m';
        },
      });
    }
    return f.svg;
  }

  /* The words a fitted straight line is named with in the key. */
  function fittedLineLabel(fit) {
    return 'Fitted line: ' + C.pyFixed(fit.slope_m_per_log_cycle, 2) + ' m per log cycle, T = ' +
      C.fmtNum(fit.transmissivity_m2_per_day) + ' m²/day, r² = ' + C.pyFixed(fit.r_squared, 3);
  }

  function cooperJacob(analysis, options) {
    var opts = options || {}, p = palette();
    var cj = analysis.cooper_jacob;
    if (!cj) return null;
    var test = analysis.test, swl = test.static_water_level_m;
    var step = test.steps[0];
    var t = [], s = [];
    step.time_min.forEach(function (v, i) {
      if (v > 0) { t.push(v); s.push(step.water_level_m[i] - swl); }
    });
    var inWindow = t.map(function (x) {
      return x >= cj.fit_window_min[0] && x <= cj.fit_window_min[1];
    });
    var any = inWindow.indexOf(true) >= 0, every = inWindow.indexOf(false) < 0;

    /* The line is drawn from where it meets zero drawdown, the t0 the
     * storativity is read from. An intercept decades before the first
     * reading would squeeze the readings into a corner of their own plot. */
    var first = Math.min.apply(null, t);
    var xd = padDomain([Math.min(first, Math.max(cj.intercept_t0_min, first / 5)),
      Math.max.apply(null, t)], true, 0.05);
    var deepest = Math.max(Math.max.apply(null, s), 0) || 1;
    var key = [];
    if (any) key.push({ label: 'Drawdown, in the fitted window', kind: 'circle', colour: p.accent });
    if (!every) {
      key.push({ label: any ? 'Drawdown, not fitted' : 'Drawdown', kind: 'hollow',
        colour: p.accent });
    }
    key.push({ label: fittedLineLabel(cj), kind: 'line', colour: p.secondary });
    var f = keyedFrame({
      width: opts.width || figureWidth(560), height: opts.height || 330,
      title: opts.title || 'Cooper-Jacob straight line fit',
      xLabel: 'Time since pumping started (min, log scale)', yLabel: 'Drawdown (m)',
      xLog: true, yDown: true, xDomain: xd,
      yDomain: [Math.min(Math.min.apply(null, s), 0) - 0.04 * deepest, deepest * 1.08],
      key: key, keyColumns: 2,
    });

    /* the fitted window, shaded, so the reader sees which points drove it */
    f.plot.appendChild(svgEl('rect', {
      x: f.fx(cj.fit_window_min[0]), y: f.margin.top,
      width: Math.max(0, f.fx(cj.fit_window_min[1]) - f.fx(cj.fit_window_min[0])),
      height: f.plotH, fill: p.accent, 'fill-opacity': 0.08,
    }));
    /* The line goes through the middle of the readings it was fitted to, where
     * a least squares line passes, and is not set down from t0: 20 m of
     * drawdown that grows by 5 cm a log cycle puts t0 at 10^-400 minutes,
     * which no number here can hold, and that line was not drawn. */
    var fitted = t.map(function (x, i) { return [Math.log(x) / Math.LN10, s[i]]; })
      .filter(function (at, i) { return inWindow[i] && isFinite(at[1]); });
    var middle = [0, 1].map(function (k) {
      return fitted.reduce(function (sum, at) { return sum + at[k]; }, 0) / fitted.length;
    });
    function lineAt(x) {
      return [f.fx(x), f.fy(middle[1] + cj.slope_m_per_log_cycle * (Math.log(x) / Math.LN10 - middle[0]))];
    }
    clippedLine(f, lineAt(Math.max(cj.intercept_t0_min, xd[0])), lineAt(xd[1]),
      { stroke: p.secondary, 'stroke-width': 2 });

    var pts = [];
    t.forEach(function (x, i) {
      if (typeof s[i] !== 'number' || !isFinite(s[i])) return;
      var px = f.fx(x), py = f.fy(s[i]);
      f.plot.appendChild(inWindow[i] ? marker(px, py, 'circle', p.accent, p.surface, 4.2)
        : marker(px, py, 'circle', p.surface, p.accent, 3.6));
      pts.push({ px: px, py: py, x: x, y: s[i] });
    });
    if (opts.hover !== false) {
      addHover(f, [{ label: 'Drawdown', points: pts }], {
        format: function (pt) {
          return 't = ' + S.sig(pt.x, 4) + ' min · s = ' + pt.y.toFixed(2) + ' m';
        },
      });
    }
    return f.svg;
  }

  /* The diagnostic plot (hydraulics/plots.py plot_diagnostic): drawdown and
   * its Bourdet derivative on log-log axes, the regimes the derivative's
   * slope names shaded and labelled, and guides of slope 1 and 1/2 from the
   * first derivative point. Null when the analysis drew no derivative. */
  var REGIME_LABELS = {
    wellbore_storage: 'casing storage', storage_ending: 'end of storage',
    radial_flow: 'radial flow', linear_flow: 'linear flow',
    recharge_boundary: 'recharge boundary', no_flow_boundary: 'no-flow boundary',
    closed_boundary: 'closed boundary',
  };

  /* Which row each regime's name is written on, so that no two meet. */
  function regimeRows(regimes, xDomain, plotW) {
    var perDecade = plotW / Math.log(xDomain[1] / xDomain[0]), ends = [];
    return regimes.map(function (r) {
      var middle = Math.log(Math.sqrt(r.start_min * r.end_min) / xDomain[0]) * perDecade;
      var half = textWidth(REGIME_LABELS[r.key] || r.key, 10.5) / 2 + 4;
      var row = 0;
      while (row < ends.length && middle - half <= ends[row]) row += 1;
      ends[row] = middle + half;
      return row;
    });
  }

  function diagnosticPlot(analysis, options) {
    var opts = options || {}, p = palette();
    var d = analysis.diagnostic;
    if (!d) return null;
    var t = d.time_min, s = d.drawdown_m;
    var dt = [], dd = [];
    d.derivative_time_min.forEach(function (x, i) {
      if (d.derivative_m[i] > 0) { dt.push(x); dd.push(d.derivative_m[i]); }
    });
    var width = opts.width || figureWidth(560), height = opts.height || 350;
    var xd = padDomain(t, true, 0.05), yd = padDomain(s.concat(dd), true, 0.06);
    /* the names of the regimes have a strip of their own above the readings */
    var rows = regimeRows(d.regimes, xd, width - 84);
    var strip = (rows.length ? Math.max.apply(null, rows) + 1 : 0) * 15 / (height - 80);
    yd[1] = yd[0] * Math.pow(yd[1] / yd[0], 1 / (1 - strip));
    var key = [{ label: 'Drawdown s', kind: 'hollow', colour: p.accent }];
    if (dt.length) {
      key.push({ label: 'Derivative ds/d ln t (L = ' + C.formatG(d.l_log10) + ' log cycle)',
        kind: 'triangle', colour: p.secondary });
      key.push({ label: 'Slopes 1 and 1/2', kind: 'line', colour: p.muted, dash: '2 3', weight: 1.4 });
    }
    var f = keyedFrame({
      width: width, height: height,
      title: opts.title || 'Diagnostic plot (Bourdet derivative)',
      xLabel: 'Time since pumping started (min, log scale)',
      yLabel: 'Drawdown and derivative (m, log scale)',
      xLog: true, yLog: true, xDomain: xd, yDomain: yd, key: key,
    });

    d.regimes.forEach(function (r, k) {
      var x0 = f.fx(r.start_min), x1 = f.fx(r.end_min);
      f.plot.insertBefore(svgEl('rect', {
        x: x0, y: f.margin.top, width: Math.max(0, x1 - x0), height: f.plotH,
        fill: p.accent, 'fill-opacity': k % 2 ? 0.12 : 0.07,
      }), f.plot.firstChild);
      f.plot.appendChild(svgEl('text', {
        x: (x0 + x1) / 2, y: f.margin.top + 12 + rows[k] * 15, 'text-anchor': 'middle',
        'font-size': 10.5, fill: p.inkSoft, text: REGIME_LABELS[r.key] || r.key,
      }));
    });

    if (dt.length) {
      /* slope guides through the first derivative point */
      var x0g = dt[0], y0g = dd[0];
      var x1g = Math.max(Math.min(x0g * 10, t[t.length - 1]), x0g * 1.5);
      [1, 0.5].forEach(function (slope) {
        clippedLine(f, [f.fx(x0g), f.fy(y0g)],
          [f.fx(x1g), f.fy(y0g * Math.pow(x1g / x0g, slope))],
          { stroke: p.muted, 'stroke-width': 1.2, 'stroke-dasharray': '2 3' });
      });
    }

    var pts = [], dpts = [];
    t.forEach(function (x, i) {
      if (!(x > 0) || !(s[i] > 0)) return;
      var px = f.fx(x), py = f.fy(s[i]);
      f.plot.appendChild(marker(px, py, 'circle', p.surface, p.accent, 3.6));
      pts.push({ px: px, py: py, x: x, y: s[i] });
    });
    dt.forEach(function (x, i) {
      var px = f.fx(x), py = f.fy(dd[i]);
      f.plot.appendChild(marker(px, py, 'triangle', p.secondary, p.surface, 4));
      dpts.push({ px: px, py: py, x: x, y: dd[i] });
    });

    if (opts.hover !== false) {
      addHover(f, [{ label: 'Drawdown', points: pts }, { label: 'Derivative', points: dpts }], {
        format: function (pt) {
          return 't = ' + S.sig(pt.x, 4) + ' min · ' + S.sig(pt.y, 3) + ' m';
        },
      });
    }
    return f.svg;
  }

  /* Residual drawdown against t/t', which falls to 1 as the recovery
   * completes: the last readings are on the left, and the line is drawn from
   * t/t' = 1, where theory puts it at zero, never short of it. */
  function recoveryPlot(analysis, options) {
    var opts = options || {}, p = palette();
    var rec = analysis.recovery;
    if (!rec) return null;
    var test = analysis.test, swl = test.static_water_level_m;
    var tp = test.recovery_time_min || [], levels = test.recovery_level_m || [];
    /* t/t' is formed with the pumping time the fit used: the pumped duration
     * of a constant test, or the equivalent time after a step test */
    var pumpingTime = rec.pumping_time_min || test.pumping_duration_min;
    var ratio = [], residual = [];
    tp.forEach(function (v, i) {
      if (v > 0 && typeof levels[i] === 'number' && isFinite(levels[i])) {
        ratio.push((pumpingTime + v) / v);
        residual.push(levels[i] - swl);
      }
    });
    var values = [0, rec.intercept_m].concat(residual);
    var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
    var pad = 0.07 * ((hi - lo) || 1);
    var bands = lo < -0.01 ? [{ from: -Infinity, to: 0, kind: 'band', lean: 'back',
      colour: p.critical, label: 'Above the static water level (negative drawdown)' }] : [];
    var xd = padDomain(ratio.concat([1]), true, 0.05);

    var f = keyedFrame({
      width: opts.width || figureWidth(560), height: opts.height || 330,
      title: opts.title || 'Theis recovery',
      xLabel: "t / t' (log scale)" + (rec.equivalent_time
        ? '; t = equivalent pumping time ' + C.pyFixed(pumpingTime, 0) + ' min' : ''),
      yLabel: 'Residual drawdown (m)',
      xLog: true, yDown: true, xDomain: xd, yDomain: [lo - pad, hi + pad],
      key: [
        { label: 'Residual drawdown', kind: 'hollow', colour: p.accent },
        { label: fittedLineLabel(rec), kind: 'line', colour: p.secondary },
        { label: "Line at t/t' = 1: " + C.pyFixed(rec.intercept_m, 1) + ' m (theory: 0)',
          kind: 'diamond', colour: p.secondary },
      ].concat(bands), keyColumns: 2,
    });
    drawBands(f, bands);
    f.plot.appendChild(svgEl('line', {
      x1: f.fx(1), y1: f.margin.top, x2: f.fx(1), y2: f.margin.top + f.plotH,
      stroke: p.neutral, 'stroke-width': 1, 'stroke-dasharray': '2 3',
    }));
    clippedLine(f, lineAt(1), lineAt(xd[1]), { stroke: p.secondary, 'stroke-width': 2 });
    function lineAt(x) {
      return [f.fx(x), f.fy(rec.slope_m_per_log_cycle * Math.log(x) / Math.LN10 + rec.intercept_m)];
    }

    var pts = [];
    ratio.forEach(function (x, i) {
      var px = f.fx(x), py = f.fy(residual[i]);
      f.plot.appendChild(marker(px, py, 'circle', p.surface, p.accent, 3.6));
      pts.push({ px: px, py: py, x: x, y: residual[i] });
    });
    f.plot.appendChild(marker(f.fx(1), f.fy(rec.intercept_m), 'diamond',
      p.secondary, p.surface, 4.6));
    pts.push({ px: f.fx(1), py: f.fy(rec.intercept_m), x: 1, y: rec.intercept_m });
    if (opts.hover !== false) {
      addHover(f, [{ label: 'Recovery', points: pts }], {
        format: function (pt) {
          return "t/t' = " + S.sig(pt.x, 4) + " · s' = " + pt.y.toFixed(2) + ' m';
        },
      });
    }
    return f.svg;
  }

  /* Hantush-Bierschenk: s/Q against Q, whose slope is the well loss and whose
   * intercept is the aquifer loss. */
  function stepTestPlot(analysis, options) {
    var opts = options || {}, p = palette();
    var st = analysis.step_test;
    if (!st) return null;
    var q = st.steps.map(function (s) { return s.discharge_m3_per_h * 24.0; });
    var sq = st.steps.map(function (s) { return s.sw_over_q_day_per_m2; });
    var qEnd = Math.max.apply(null, q) * 1.15;
    var lineEnd = st.aquifer_loss_B + st.well_loss_C * qEnd;

    /* a line through two points is exact by construction, and the figure
     * says so rather than letting an r² of 1.000 stand as a result */
    var f = keyedFrame({
      width: opts.width || figureWidth(560), height: opts.height || 330,
      title: opts.title || ('Step drawdown analysis (Hantush-Bierschenk' +
        (st.two_point ? ', two points' : '') + ')'),
      subtitle: 'B = ' + C.fmtNum(st.aquifer_loss_B) + ' day/m² · C = ' +
        C.fmtNum(st.well_loss_C) + ' day²/m⁵' +
        (st.two_point ? ' · two points, exact by construction'
          : ' · r² = ' + C.pyFixed(st.r_squared, 3)),
      xLabel: 'Discharge Q (m³/day)', yLabel: 'Specific drawdown s/Q (day/m²)',
      xDomain: [0, qEnd],
      yDomain: [0, Math.max(Math.max.apply(null, sq), lineEnd) * 1.12],
      key: [
        { label: 'Measured steps', kind: 'circle', colour: p.accent },
        { label: 's/Q = B + C·Q', kind: 'line', colour: p.secondary },
      ],
    });
    var line = [[f.fx(0), f.fy(st.aquifer_loss_B)], [f.fx(qEnd), f.fy(lineEnd)]];
    clippedLine(f, line[0], line[1], { stroke: p.secondary, 'stroke-width': 2, 'data-model': '' });

    var marks = q.map(function (x, i) { return [f.fx(x), f.fy(sq[i])]; });
    marks.forEach(function (m) { f.plot.appendChild(marker(m[0], m[1], 'circle', p.accent, p.surface, 5)); });
    var steps = st.steps.map(function (s) { return 'step ' + s.step; });
    var forms = [steps.map(function (name) { return [name]; }),
      st.steps.map(function (s) { return [String(s.step)]; })];
    /* a refit with a coefficient pinned at zero has no efficiency to name */
    if (!st.fit_note) {
      var part = st.steps.map(function (s) { return C.pyFixed(s.efficiency_percent, 0) + '% efficient'; });
      forms.unshift(steps.map(function (name, i) { return [name + ', ' + part[i]]; }),
        steps.map(function (name, i) { return [name, part[i]]; }));
    }
    stepNames(f, marks, line, forms).forEach(function (name) {
      name.lines.forEach(function (text, i) {
        f.plot.appendChild(svgEl('text', { x: name.x, y: name.y + 13 * i, 'text-anchor': name.anchor,
          'font-size': 10.5, fill: p.inkSoft, text: text }));
      });
    });
    return f.svg;
  }

  /* Where the names of the steps stand beside their marks. A borehole that
   * loses little has its steps on a level line, where their names ran into one
   * another, and the line ran through the name of a step that is off it. A
   * name goes to the first place that is inside the frame, clear of the line
   * and of the names before it, and nearer to its own mark than to any other:
   * at a corner of the mark, or slid along under or over it. `forms` has the
   * names at their longest first, each as its lines, and the first form that
   * finds every step a place is taken. In the last of them a step without a
   * place goes unnamed: its name would read as that of another mark.
   * _name_steps in hydraulics/plots.py. */
  function stepNames(f, marks, line, forms) {
    var left = f.margin.left, top = f.margin.top, names = [], placed = false;
    var slope = (line[1][1] - line[0][1]) / (line[1][0] - line[0][0]);
    /* how far a name is slid to the left, in eighths, and under its mark or
     * over it. The line rises to the right, so to the right below the mark is
     * clear of it, and to the left above. */
    var spots = [[0, 1], [8, -1], [0, -1], [8, 1]];
    [4, 3, 5, 2, 6, 1, 7].forEach(function (k) { spots.push([k, 1], [k, -1]); });
    function apart(box, m) {
      return Math.hypot(Math.max(box[0] - m[0], m[0] - box[2], 0), Math.max(box[1] - m[1], m[1] - box[3], 0));
    }
    function clear(box, i, taken) {
      var ends = [box[0], box[2]].map(function (at) { return line[0][1] + (at - line[0][0]) * slope; });
      var near = 1.1 * apart(box, marks[i]), wider = [box[0] - 8, box[1] - 1, box[2] + 8, box[3] + 1];
      return box[0] >= left + 2 && box[1] >= top + 1 && box[2] <= left + f.plotW - 2 && box[3] <= top + f.plotH - 1 &&
        (Math.min(ends[0], ends[1]) > box[3] + 1 || Math.max(ends[0], ends[1]) < box[1] - 1) &&
        marks.every(function (other, j) { return j === i || apart(box, other) > near; }) &&
        !taken.some(function (other) { return boxesMeet(other, wider); });
    }
    function place(lines, i, taken) {
      var widths = lines.map(function (text) { return textWidth(text, 10.5); });
      var wide = Math.max.apply(null, widths), m = marks[i];
      for (var s = 0; s < spots.length; s++) {
        var slid = spots[s][0], corner = slid % 8 === 0;
        /* the side of a corner's name that is at the mark is even, the middle of another's */
        var x = m[0] + 8 - slid / 8 * (wide + 16), part = corner ? slid / 8 : 0.5;
        var y = spots[s][1] > 0 ? m[1] + (corner ? 15 : 18) : m[1] - (corner ? 9 : 11) - 13 * (lines.length - 1);
        var boxes = widths.map(function (w, n) {
          return [x + part * (wide - w), y + 13 * n - 8, x + part * (wide - w) + w, y + 13 * n + 2];
        });
        if (boxes.every(function (box) { return clear(box, i, taken); })) {
          return { lines: lines, boxes: boxes, x: x + part * wide, y: y, anchor: corner ? (slid ? 'end' : 'start') : 'middle' };
        }
      }
      return null;
    }
    for (var n = 0; n < forms.length && !placed; n++) {
      var taken = [];
      names = [];
      for (var i = 0; i < marks.length; i++) {
        var name = place(forms[n][i], i, taken);
        if (!name) continue;
        names.push(name);
        taken = taken.concat(name.boxes);
      }
      placed = names.length === marks.length;
    }
    return names;
  }
