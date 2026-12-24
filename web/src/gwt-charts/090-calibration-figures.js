
  /* --- the calibration report's two figures (PLAN.md step 5.2) ------------
   * calibration_plots.py's twins: the depth to basement found against the
   * depth the best fit gave, from C.depthScores, and the reliability
   * diagram, from C.oddsScores. */

  /* a point's place: the depth predicted (the best fit's, else the band's
   * P50, which the figure draws hollow), the depth found or, short of
   * basement, the total depth */
  function calibrationWhere(point) {
    var band = point.band;
    var fallback = point.predicted === null;
    var x = !fallback ? point.predicted : (band ? band[1] : null);
    if (point.found !== null) return { x: x, y: point.found, short: false, fallback: fallback };
    return { x: x, y: point.total_depth_m, short: true, fallback: fallback };
  }

  /* a triangle pointing down: basement lies deeper than the mark */
  function downMark(x, y, colour, ring) {
    var r = 5;
    return svgEl('path', {
      d: 'M' + (x - r * 1.1) + ' ' + (y - r * 0.8) + 'L' + (x + r * 1.1) + ' ' + (y - r * 0.8) +
        'L' + x + ' ' + (y + r * 1.2) + 'Z',
      fill: colour, stroke: ring, 'stroke-width': 1.6, 'stroke-linejoin': 'round',
    });
  }

  function depthCalibration(depth, options) {
    var opts = options || {};
    var drawn = [];
    depth.points.forEach(function (point) {
      var at = calibrationWhere(point);
      if (at.x !== null && at.y !== null) {
        drawn.push({ point: point, x: at.x, y: at.y, short: at.short, fallback: at.fallback });
      }
    });
    var values = [1.0];
    drawn.forEach(function (d) {
      values.push(d.x, d.y);
      if (d.point.band) values.push(d.point.band[0], d.point.band[2]);
    });
    var top = Math.max.apply(null, values) * 1.08;
    var p = palette();
    var kinds = { inside: [p.accent, 'Inside the band'], outside: [p.secondary, 'Outside the band'],
      unjudged: [p.neutral, 'Not judged'] };
    drawn.forEach(function (d) {
      var check = d.point.check;
      d.kind = check === 'inside' ? 'inside'
        : (check === 'shallower' || check === 'deeper' ? 'outside' : 'unjudged');
    });
    function any(test) { return drawn.some(test); }
    /** @type {Array<{kind: string, colour: string, label: string, dash?: string}>} */
    var entries = [{ kind: 'line', colour: p.neutral, dash: '5 4', label: 'Found where predicted' }];
    ['inside', 'outside', 'unjudged'].forEach(function (kind) {
      if (any(function (d) { return d.kind === kind; })) {
        entries.push({ kind: 'circle', colour: kinds[kind][0], label: kinds[kind][1] });
      }
    });
    if (any(function (d) { return d.short; })) {
      entries.push({ kind: 'down', colour: p.neutral, label: 'Stopped short of basement, at its total depth' });
    }
    if (any(function (d) { return d.fallback; })) {
      entries.push({ kind: 'hollow', colour: p.neutral, label: 'No best fit: at the band\'s P50' });
    }
    var f = keyedFrame({
      width: opts.width || figureWidth(640), height: opts.height || 420,
      margin: { top: 34, right: 26, bottom: 52, left: 66 },
      xDomain: [0, top], yDomain: [0, top], yDown: true,
      title: opts.title === undefined ? 'Depth to basement, predicted and found' : opts.title,
      xLabel: 'Depth to basement predicted by the best fit (m)',
      yLabel: 'Depth to basement found (m)', key: entries, keyColumns: 3,
    });
    f.plot.appendChild(svgEl('line', { x1: f.fx(0), y1: f.fy(0), x2: f.fx(top), y2: f.fy(top),
      stroke: p.neutral, 'stroke-width': 1, 'stroke-dasharray': '5 4' }));
    drawn.forEach(function (d) {
      var colour = kinds[d.kind][0];
      var px = f.fx(d.x), py = f.fy(d.y);
      if (d.point.band) {
        f.plot.appendChild(svgEl('line', { x1: f.fx(d.point.band[0]), y1: py, x2: f.fx(d.point.band[2]),
          y2: py, stroke: colour, 'stroke-width': 1.4, 'stroke-opacity': 0.7 }));
      }
      /* hollow where the depth predicted is the band's P50, not a best fit's */
      var fill = d.fallback ? p.surface : colour, ring = d.fallback ? colour : p.surface;
      f.plot.appendChild(d.short ? downMark(px, py, fill, ring) : marker(px, py, 'circle', fill, ring, 4.5));
    });
    return f.svg;
  }

  function reliabilityDiagram(odds, options) {
    var opts = options || {};
    var p = palette();
    var f = keyedFrame({
      width: opts.width || figureWidth(640), height: opts.height || 420,
      margin: { top: 34, right: 26, bottom: 52, left: 66 },
      xDomain: [0, 100], yDomain: [0, 100],
      key: [{ kind: 'line', colour: p.neutral, dash: '5 4', label: 'Calibrated' },
        { kind: 'circle', colour: p.accent, line: true, label: 'Forecasts, by band of chance' }],
      xTicks: [0, 20, 40, 60, 80, 100], yTicks: [0, 20, 40, 60, 80, 100],
      title: opts.title === undefined ? 'Reliability of the chance of success' : opts.title,
      xLabel: 'Mean chance forecast (%)', yLabel: 'Boreholes that succeeded (%)',
    });
    odds.bins.slice(1).forEach(function (b) {
      var x = f.fx(100 * b.low);
      f.plot.appendChild(svgEl('line', { x1: x, y1: f.fy(0), x2: x, y2: f.fy(100), stroke: p.grid,
        'stroke-width': 1 }));
    });
    f.plot.appendChild(svgEl('line', { x1: f.fx(0), y1: f.fy(0), x2: f.fx(100), y2: f.fy(100),
      stroke: p.neutral, 'stroke-width': 1, 'stroke-dasharray': '5 4' }));
    var shown = odds.bins.filter(function (b) { return b.n; });
    var pts = shown.map(function (b) { return [f.fx(100 * b.mean_p), f.fy(100 * b.observed)]; });
    if (pts.length > 1) f.plot.appendChild(polyline(pts, { stroke: p.accent, 'stroke-width': 2 }));
    shown.forEach(function (b, i) {
      f.plot.appendChild(marker(pts[i][0], pts[i][1], 'circle', p.accent, p.surface, 4.5));
    });
    shown.forEach(function (b, i) {
      /* below and to the right, or at the foot of the axes above and to the
       * left: clear of a line that rises from band to band */
      var low = b.observed <= 0.08;
      f.plot.appendChild(svgEl('text', { x: pts[i][0] + (low ? -7 : 7), y: pts[i][1] + (low ? -7 : 15),
        'text-anchor': low ? 'end' : 'start', 'font-size': 11, fill: p.inkSoft, stroke: p.surface, 'stroke-width': 3, 'paint-order': 'stroke',
        text: String(b.n) }));
    });
    return f.svg;
  }

  /* How the line of a group is broken once the colours have been used, one
   * pattern for each turn of them: a ninth contractor was drawn exactly as the
   * first. _DASHES in survival_plots.py, which counts in widths of the line. */
  var SURVIVAL_DASHES = [undefined, '6 3', '2 2.4', '8 2.4 2 2.4'];

  /* How long boreholes keep working (PLAN.md step 7.4): for each group
   * judged, the share still working as a step from 100 percent at
   * commissioning, its 95 percent band shaded behind it from the first
   * failure on, and a tick where a borehole was censored at the last report
   * of it working. survival_plots.py plot_survival's twin; groups too few
   * to judge are not drawn. */
  function survivalCurves(groups, options) {
    var opts = options || {};
    var perYear = C.DAYS_PER_YEAR;
    var shown = groups.filter(function (g) { return g.judged; });
    var right = 1.0;
    shown.forEach(function (g) { right = Math.max(right, g.last_days / perYear); });
    var p = palette();
    var colours = [p.accent, p.secondary].concat(p.cat.slice(2));
    function dashOf(i) { return SURVIVAL_DASHES[Math.floor(i / colours.length) % SURVIVAL_DASHES.length]; }
    /** @type {Array<{kind: string, colour: string, label: string, dash?: string}>} */
    var entries = shown.map(function (g, i) {
      return { kind: 'line', colour: colours[i % colours.length], dash: dashOf(i),
        label: C.phrase('survival.legend', { label: g.label, n: g.n }) };
    });
    if (shown.some(function (g) { return g.steps.some(function (s) { return s.censored; }); })) {
      entries.push({ kind: 'tick', colour: p.neutral, label: C.phrase('survival.legend_censored') });
    }
    var f = keyedFrame({
      width: opts.width || figureWidth(720, 620), height: opts.height || 380, key: entries,
      margin: { top: 34, right: 26, bottom: 52, left: 66 },
      xDomain: [0, right * 1.04], yDomain: [0, 102], yTicks: [0, 20, 40, 60, 80, 100],
      title: opts.title || C.phrase('survival.figure_all'),
      xLabel: C.phrase('survival.axis_x'), yLabel: C.phrase('survival.axis_y'),
    });
    shown.forEach(function (g, i) {
      var colour = colours[i % colours.length];
      var steps = g.steps;
      steps.forEach(function (s, k) {
        if (s.lower === null) return;
        var x0 = f.fx(s.days / perYear);
        var x1 = k + 1 < steps.length ? f.fx(steps[k + 1].days / perYear) : x0;
        if (!(x1 > x0)) return;
        f.plot.appendChild(svgEl('rect', {
          x: x0, y: f.fy(100 * s.upper), width: x1 - x0,
          height: Math.max(f.fy(100 * s.lower) - f.fy(100 * s.upper), 0.5),
          fill: colour, 'fill-opacity': 0.15,
        }));
      });
      var d = 'M' + f.fx(0).toFixed(2) + ' ' + f.fy(100).toFixed(2);
      steps.forEach(function (s) {
        d += 'H' + f.fx(s.days / perYear).toFixed(2) + 'V' + f.fy(100 * s.survival).toFixed(2);
      });
      f.plot.appendChild(svgEl('path', { d: d, fill: 'none', stroke: colour, 'stroke-width': 2,
        'stroke-dasharray': dashOf(i), 'stroke-linejoin': 'round' }));
      steps.forEach(function (s) {
        var px = f.fx(s.days / perYear), py = f.fy(100 * s.survival);
        if (!s.censored) return;
        f.plot.appendChild(svgEl('line', { x1: px, y1: py - 5, x2: px, y2: py + 5,
          stroke: colour, 'stroke-width': 1.6 }));
      });
    });
    return f.svg;
  }

  /* A 2px surface gap between adjacent fills keeps segments countable. */
  function roundedBar(x, y, w, h, r) {
    var rad = Math.min(r, w, h / 2);
    return 'M' + x + ' ' + y +
      'H' + (x + w - rad) + 'a' + rad + ' ' + rad + ' 0 0 1 ' + rad + ' ' + rad +
      'V' + (y + h - rad) + 'a' + rad + ' ' + rad + ' 0 0 1 ' + (-rad) + ' ' + rad +
      'H' + x + 'Z';
  }

  /** The activities of a borehole package on one rig: each with the week it
   * starts, from 1, and the weeks it takes. costing/plots.py
   * _programme_rows, rule for rule.
   * @returns {[string, number, number][]} */
  function programmeRows(programme) {
    var perWell = programme.well_estimate.inputs.crew_days || 6.0;
    var drilling = Math.max(1, Math.ceil(programme.n_attempted * perWell / 6.0));
    var siting = Math.max(1, Math.ceil(programme.n_attempted / 10.0));
    var start = 1 + siting;
    return [
      ['Mobilisation', 1, 1],
      ['Borehole siting', 2, siting],
      ['Drilling, lining and development', start, drilling],
      ['Pumping tests and water quality', start + 1, drilling],
      ['Platform casting', start + 2, drilling],
      ['Pump installation', start + drilling, 2],
      ['Demobilisation', start + drilling + 1, 1],
    ];
  }

  /* The weeks a programme is numbered at: every one where they fit, else the
   * first and then every second, fourth, fifth and so on. */
  function weekTicks(total, most) {
    var step = [1, 2, 4, 5, 10, 13, 26, 52].find(function (n) { return total / n <= most; }) || 52;
    var ticks = [1];
    for (var week = step; week <= total; week += step) if (week > 1) ticks.push(week);
    return ticks;
  }

  /* An indicative programme of works for a borehole package on one rig, in
   * the layout of the RWSN supervision guide's example: mobilisation,
   * siting, a drilling front moving through the communities, then testing,
   * platforms, pump installation and demobilisation. plot_programme_gantt's
   * twin. */
  function programmeGantt(programme, options) {
    var opts = options || {};
    var p = palette();
    var rows = programmeRows(programme);
    var weeks = rows.reduce(function (most, row) { return Math.max(most, row[1] + row[2] - 1); }, 1);
    var width = opts.width || figureWidth(720, 620);
    var labelW = width < 560 ? 132 : 208, right = 18, rowH = 26;
    var lines = rows.map(function (row) { return wrapText(row[0], labelW - 22, 11.5); });
    var n = programme.n_attempted, wells = programme.n_successful;
    var note = wrapText(n + (n === 1 ? ' attempt' : ' attempts') + ' for ' + wells + ' successful ' +
      (wells === 1 ? 'borehole' : 'boreholes') + ', one rig, about ' + weeks + ' weeks', width - 28, 11.5);
    var top = 34 + note.length * 15, base = top + rows.length * rowH + 8;
    var height = base + 44;
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS,
      'font-family': FONT, role: 'img', 'aria-label': 'Indicative programme of works',
    });
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: p.surface }));
    svg.appendChild(svgEl('text', {
      x: 14, y: 20, 'font-size': TITLE_SIZE, 'font-weight': 600, fill: p.ink,
      text: opts.title || 'Indicative programme of works',
    }));
    note.forEach(function (line, i) {
      svg.appendChild(svgEl('text', { x: 14, y: 37 + i * 15, 'font-size': 11.5, fill: p.inkSoft, text: line }));
    });

    /* week n is the column from n - 0.5 to n + 0.5, its number in the middle */
    function fx(week) { return labelW + (week - 0.5) / weeks * (width - labelW - right); }
    weekTicks(weeks, width < 560 ? 8 : 16).forEach(function (week) {
      svg.appendChild(svgEl('line', { x1: fx(week), y1: top, x2: fx(week), y2: base,
        stroke: p.grid, 'stroke-width': 1 }));
      svg.appendChild(svgEl('text', { x: fx(week), y: base + 16, 'text-anchor': 'middle',
        'font-size': 11, fill: p.muted, text: String(week) }));
    });
    rows.forEach(function (row, i) {
      var mid = top + 4 + rowH * (i + 0.5);
      lines[i].forEach(function (line, k) {
        svg.appendChild(svgEl('text', {
          x: labelW - 10, y: mid + 4 - (lines[i].length - 1) * 6 + k * 12, 'text-anchor': 'end',
          'font-size': 11.5, fill: p.inkSoft, text: line,
        }));
      });
      svg.appendChild(svgEl('path', {
        d: roundedBar(fx(row[1] - 0.5), mid - 8, fx(row[1] - 0.5 + row[2]) - fx(row[1] - 0.5), 16, 3),
        fill: i === 2 ? p.secondary : p.accent,
      }));
    });
    [[labelW, top, labelW, base], [labelW, base, width - right, base]].forEach(function (l) {
      svg.appendChild(svgEl('line', { x1: l[0], y1: l[1], x2: l[2], y2: l[3], stroke: p.axis,
        'stroke-width': 1 }));
    });
    svg.appendChild(svgEl('text', { x: (labelW + width - right) / 2, y: base + 36, 'text-anchor': 'middle',
      'font-size': 11.5, fill: p.inkSoft, text: 'Week' }));
    return svg;
  }
