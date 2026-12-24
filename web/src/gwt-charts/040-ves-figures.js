
  /* ============================================================ VES figures */

  /* Sounding curve, as plot_sounding_curve draws it in the Python: the field
   * readings in a marker for each MN, the curve they were spliced into, the
   * response of the fitted model and a thinned set of the models that fit.
   * `options.sounding` is the field sheet; without it the readings the
   * inversion was given are drawn as they are. */
  var SEGMENT_MARKERS = ['circle', 'square', 'triangle', 'diamond', 'down', 'star'];

  function vesCurve(result, options) {
    var opts = options || {}, p = palette();
    var ab2 = result.ab2, obs = result.rho_obs, calc = result.rho_calc || [];
    var wenner = String(result.array_type || '').indexOf('wenner') === 0;
    /* the fan: the responses of a thinned set of the models that fit (the
     * range of models, PLAN.md step 3.1), at the same spacings */
    var fan = opts.fan || [];
    var field = opts.sounding || { ab2: ab2, rho_app: obs };
    var segments = C.soundingSegments(field);
    var key = segments.map(function (idx, k) {
      var mn = field.mn ? field.mn[idx[0]] : null;
      return {
        label: typeof mn === 'number' && isFinite(mn) ? 'Readings, MN = ' + C.fmtNum(mn) + ' m'
          : 'Field readings',
        kind: SEGMENT_MARKERS[k % SEGMENT_MARKERS.length], hollow: true, colour: p.accent,
      };
    });
    if (segments.length > 1) {
      key.push({ label: 'Spliced curve', kind: 'line', colour: p.accent, weight: 1.2 });
    }
    if (fan.length) {
      key.push({ label: 'Models that fit', kind: 'line', colour: p.muted, weight: 1.2 });
    }
    if (calc.length) {
      key.push({
        label: 'Fitted model, ' + result.model.n_layers + ' layers' +
          (result.fit_error_percent === null || result.fit_error_percent === undefined ? ''
            : ' (fit error ' + C.pyFixed(result.fit_error_percent, 1) + '%)'),
        kind: 'line', colour: p.secondary,
      });
    }
    var values = obs.concat(field.rho_app, calc);
    fan.forEach(function (curve) { values = values.concat(curve); });
    var f = keyedFrame({
      width: opts.width || figureWidth(660, 560), height: opts.height || 400,
      title: opts.title || ('Sounding curve - ' + (result.model.sounding_id || 'VES')),
      xLabel: (wenner ? 'a' : 'AB/2') + ' (m, log scale)',
      yLabel: 'Apparent resistivity (Ω·m, log scale)',
      xLog: true, yLog: true,
      xDomain: padDomain(ab2.concat(field.ab2), true, 0.05), yDomain: padDomain(values, true),
      key: key, keyColumns: 3,
    });

    function curveOf(rho, attrs) {
      f.plot.appendChild(polyline(rho.map(function (v, i) {
        return [f.fx(ab2[i]), f.fy(v)];
      }), attrs));
    }
    fan.forEach(function (curve) {
      curveOf(curve, { stroke: p.muted, 'stroke-width': 1, 'stroke-opacity': 0.35 });
    });
    if (segments.length > 1) curveOf(obs, { stroke: p.accent, 'stroke-width': 1.1 });
    if (calc.length) curveOf(calc, { stroke: p.secondary, 'stroke-width': 2 });
    var points = [];
    segments.forEach(function (idx, k) {
      idx.forEach(function (i) {
        var x = field.ab2[i], y = field.rho_app[i];
        if (!(x > 0) || !(y > 0)) return;
        f.plot.appendChild(marker(f.fx(x), f.fy(y), SEGMENT_MARKERS[k % SEGMENT_MARKERS.length],
          p.surface, p.accent, 3.8));
        points.push({ px: f.fx(x), py: f.fy(y), x: x, y: y });
      });
    });

    if (opts.hover !== false) {
      addHover(f, [{ label: 'Measured', points: points }], {
        format: function (pt) {
          return (wenner ? 'a ' : 'AB/2 ') + S.sig(pt.x, 3) + ' m · ' + S.sig(pt.y, 4) + ' Ω·m';
        },
      });
    }
    return f.svg;
  }

  /* Where each layer's resistivity is written beside the model's line:
   * _figure_places in ves/plots.py, the same places in the same order.
   *
   * `steps` are the layers as [x, top, foot] in a panel of `room` (its width
   * and height), `widths` how wide each figure is and `size` how high. A
   * figure stands beside its own layer, to the right of the line or to the
   * left, as near the layer's middle as it can be clear of the line, of the
   * frame and of whatever is written already; the half-space's stands just
   * under its top. `notes` are the words written on a level of the panel, as
   * [width, middles], and are placed first. Returns [left edge, middle, tie]
   * for each figure and then each note, the tie being the line to its layer of
   * one that had to be moved off it, or null where something has no clear
   * place. */
  function figurePlaces(steps, widths, size, room, notes) {
    var width = room[0], height = room[1], taken = [];
    var line = steps.map(function (s) { return [s[0], s[1], s[0], s[2]]; });
    steps.slice(1).forEach(function (b, k) {
      var a = steps[k];
      line.push([Math.min(a[0], b[0]), a[2], Math.max(a[0], b[0]), a[2]]);
    });
    function clear(x, y, wide) {
      var x0 = x, y0 = y - size / 2, x1 = x + wide, y1 = y + size / 2;
      if (x0 < 2.5 || y0 < 0.5 || x1 > width - 2.5 || y1 > height - 1.0) return false;
      return !line.concat(taken).some(function (o) {
        return o[0] < x1 + 1.5 && o[2] > x0 - 1.5 && o[1] < y1 + 0.8 && o[3] > y0 - 0.8;
      });
    }
    function take(x, y, wide) { taken.push([x, y - size / 2, x + wide, y + size / 2]); }

    var said = [];
    for (var n = 0; n < notes.length; n++) {
      var wide = notes[n][0], spot = null;
      notes[n][1].forEach(function (y) {
        [width - 4.0 - wide, 4.0].forEach(function (x) {
          if (!spot && clear(x, y, wide)) spot = [x, y, []];
        });
      });
      if (!spot) return null;
      take(spot[0], spot[1], wide);
      said.push(spot);
    }

    function options(k) {
      var x = steps[k][0], top = steps[k][1], foot = steps[k][2], found = [];
      var want = k === steps.length - 1 ? top + 0.08 * height : (top + foot) / 2;
      var reach = Math.floor((foot - top) / 2 + 3 * size);
      function weigh(y) {
        /* a figure that has left its layer is tied to it by a line */
        var off = y + size / 2 < top + Math.min(2.0, foot - top) ||
          y - size / 2 > foot - Math.min(2.0, foot - top);
        [false, true].forEach(function (left) {
          var at = left ? x - 4.0 - widths[k] : x + 4.0;
          if (clear(at, y, widths[k])) {
            found.push([Math.abs(y - want) / size + (left ? 0.5 : 0) + (off ? 3.0 : 0), at, y, off]);
          }
        });
      }
      for (var step = 0; step <= reach; step++) {
        weigh(want - step);
        if (step) weigh(want + step);
      }
      return found.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; });
    }

    /* the layer with the fewest places to go is given one first */
    var places = [];
    var order = steps.map(function (s, k) { return [options(k).length, k]; })
      .sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    for (var i = 0; i < order.length; i++) {
      var k = order[i][1], best = options(k)[0];
      if (!best) return null;
      take(best[1], best[2], widths[k]);
      var at = steps[k][0], near = best[1] > at ? best[1] : best[1] + widths[k];
      places[k] = [best[1], best[2],
        best[3] ? [[at, (steps[k][1] + steps[k][2]) / 2], [near, best[2]]] : []];
    }
    return places.concat(said);
  }

  /* figurePlaces, on a panel widened until everything has a place: how much
   * paper to add beyond the model at the left and at the right, the panel
   * keeping its size, and the places. A model of many thin layers can leave
   * no clear place beside any of them; its figures then stand in a column
   * beyond the line, each tied to its layer. _panel_places in ves/plots.py. */
  function panelPlaces(steps, widths, size, room, notes) {
    var width = room[0];
    for (var extra = 0; extra < Math.floor(width * 0.6); extra += 5) {
      var sides = [[0, extra], [extra, 0], [extra / 2, extra / 2]];
      for (var i = 0; i < sides.length; i++) {
        var left = sides[i][0], right = sides[i][1], share = (width - left - right) / width;
        var places = figurePlaces(steps.map(function (s) {
          return [left + s[0] * share, s[1], s[2]];
        }), widths, size, room, notes);
        if (places) return { left: left, right: right, places: places };
      }
    }
    var beyondBy = Math.max.apply(null, widths) + 14.0, shrink = (width - beyondBy) / width;
    var beyond = Math.max.apply(null, steps.map(function (s) { return s[0]; })) * shrink + 4.0;
    var middles = steps.map(function (s, k) {
      return k === steps.length - 1 ? s[1] + 0.08 * room[1] : (s[1] + s[2]) / 2;
    });
    var column = C.stackBlocks(middles, steps.map(function () { return size; }), 0.5, 1.0, room[1] - 1.0);
    return { left: 0, right: beyondBy, places: steps.map(function (s, k) {
      return [beyond + 6.0, column[k], [[s[0] * shrink, middles[k]], [beyond, middles[k]], [beyond + 5.0, column[k]]]];
    }).concat(notes.map(function (n) { return [4.0, n[1][0], []]; })) };
  }

  /* The layered model as a depth staircase, drawn beside the curve. Given
   * the `interpretation` of the model, a column beside the staircase shows the
   * ground each layer is read as, in the symbols of the borehole drawing, and
   * the key names them. Without one there is no column: the resistivities
   * alone name no rock. */
  function layeredModel(model, options) {
    var opts = options || {};
    var rho = model.resistivities, h = model.thicknesses;
    var bottom = h.reduce(function (a, v) { return a + v; }, 0);
    var maxDepth = opts.maxDepth || Math.max(bottom * 1.35, bottom + 8, 20);
    /* the fan: a thinned set of the models that fit (the range of models,
     * PLAN.md step 3.1), as [resistivities, thicknesses], drawn grey under
     * the best fit as ves/plots.py draws them on its model panel */
    var fan = opts.fan || [];
    var fanRho = [];
    fan.forEach(function (m) { fanRho = fanRho.concat(m[0]); });
    var tops = model.depths_top || [], symbols = C.layerSymbols(model, opts.interpretation), ground = [];
    (symbols || []).forEach(function (symbol, i) {
      if (i && !(tops[i] < maxDepth)) return;
      ground.push({ top_m: Number(tops[i]), bottom_m: Math.min(i + 1 < tops.length ? tops[i + 1] : maxDepth, maxDepth),
        symbol: symbol });
    });
    var width = opts.width || (ground.length ? 360 : 340);
    var layout = keyLayout(groundEntries(ground.map(function (layer) { return C.symbolLabel(layer.symbol); })
      .filter(function (label, i, all) { return all.indexOf(label) === i; }),
    ground.map(function (layer) { return layer.symbol; })), width - 24);
    var footer = ground.length ? layout.height + 12 : 0;
    var height = (opts.height || 430) + footer;
    var margin = { top: 30, right: ground.length ? 54 : 22, bottom: 56 + footer, left: 56 };
    var plotW = width - margin.left - margin.right, plotH = height - margin.top - margin.bottom;
    var band = opts.drillBand && opts.drillBand[1] >= opts.drillBand[0]
      ? opts.drillBand.map(function (d) { return Math.min(d, maxDepth); }) : null;

    /* The resistivity of a layer is written against that layer, clear of the
     * line, of the frame and of everything else written on the panel: that of
     * a resistive layer used to run across the frame, and that of a thin one
     * across the line. What is written is given its place before the panel is
     * drawn, because the axis is run on where nothing else makes room. */
    var domain = padDomain(rho.concat(fanRho), true, 0.12).map(function (v) { return Math.log(v) / Math.LN10; });
    if (domain[1] - domain[0] < 0.7) {
      /* layers of nearly one resistivity: an axis of a few ohm-metres drew
       * them far apart, with no round number to be labelled at */
      var centre = (domain[0] + domain[1]) / 2;
      domain = [centre - 0.35, centre + 0.35];
    }
    var perDecade = plotW / (domain[1] - domain[0]);
    var SIZE = 10.5, NOTE = 10, LETTER = 1.12;
    var steps = [], figures = [], depth = 0;
    rho.forEach(function (r, i) {
      var top = depth;
      depth = i < h.length ? depth + h[i] : maxDepth;
      /* a layer below the frame has no step on the panel to write beside */
      if (i && top >= maxDepth) return;
      steps.push([(Math.log(r) / Math.LN10 - domain[0]) * perDecade, top / maxDepth * plotH,
        Math.min(depth, maxDepth) / maxDepth * plotH]);
      figures.push(C.fmtNum(r, 4) + ' \u03A9\u00B7m');
    });
    var notes = [];
    function note(words, colour, middles) {
      notes.push({ words: words, colour: colour, at: [textWidth(words, NOTE) * LETTER, middles] });
    }
    if (band) {
      note('drilling depth, P10 to P90', 'inkSoft', [band[0] / maxDepth * plotH - 7, band[1] / maxDepth * plotH + 8]);
    }
    var marked = opts.investigationDepth !== null && opts.investigationDepth !== undefined &&
      Number(opts.investigationDepth) < maxDepth;
    if (marked) {
      var level = Number(opts.investigationDepth) / maxDepth * plotH;
      note('depth of investigation', 'critical', [level - 7.5, level + 8]);
    }
    var set = panelPlaces(steps, figures.map(function (t) { return textWidth(t, SIZE) * LETTER; }), SIZE * 1.2,
      [plotW, plotH], notes.map(function (n) { return n.at; }));
    var inner = (plotW - set.left - set.right) / (domain[1] - domain[0]);
    var xDomain = [Math.pow(10, domain[0] - set.left / inner), Math.pow(10, domain[1] + set.right / inner)];
    /* the decades alone where there are many, unless that leaves one number */
    var ticks = logAxisTicks(xDomain, 12, 2);
    var decades = ticks.filter(function (t) {
      var power = Math.log(t.value) / Math.LN10;
      return Math.abs(power - Math.round(power)) < 1e-9;
    });
    var f = frame({
      width: width, height: height, margin: margin, footer: footer,
      title: opts.title || 'Layered model',
      xLabel: 'Resistivity (\u03A9\u00B7m)', yLabel: 'Depth (m)',
      xLog: true, yDown: true, xDomain: xDomain, yDomain: [0, maxDepth],
      xTicks: ticks.length > 4 && decades.length > 1 ? decades : ticks,
    });
    var p = f.palette;

    /* the drilling depth's band (PLAN.md step 3.6): the P10 to P90 of the
     * depth each model that fits would be drilled to, shaded across the
     * panel, as ves/plots.py shades it */
    if (band) {
      f.plot.appendChild(svgEl('rect', {
        x: f.margin.left, y: f.fy(band[0]), width: f.plotW,
        height: Math.max(f.fy(band[1]) - f.fy(band[0]), 1.5),
        fill: p.accent, 'fill-opacity': 0.14,
      }));
    }
    fan.forEach(function (m) {
      var fanPts = [], z = 0;
      m[0].forEach(function (r, i) {
        var below = i < m[1].length ? z + m[1][i] : maxDepth;
        fanPts.push([f.fx(r), f.fy(Math.min(z, maxDepth))]);
        fanPts.push([f.fx(r), f.fy(Math.min(below, maxDepth))]);
        z = below;
      });
      f.plot.appendChild(polyline(fanPts, { stroke: p.muted, 'stroke-width': 1,
        'stroke-opacity': 0.35 }));
    });

    var pts = [];
    depth = 0;
    rho.forEach(function (r, i) {
      var top = depth;
      depth = i < h.length ? depth + h[i] : maxDepth;
      pts.push([f.fx(r), f.fy(Math.min(top, maxDepth))]);
      pts.push([f.fx(r), f.fy(Math.min(depth, maxDepth))]);
      if (i < h.length && depth < maxDepth) {
        f.plot.appendChild(svgEl('line', {
          x1: f.margin.left, y1: f.fy(depth), x2: f.margin.left + f.plotW, y2: f.fy(depth),
          stroke: p.axis, 'stroke-width': 1, 'stroke-dasharray': '4 3',
        }));
      }
    });
    f.plot.appendChild(polyline(pts, { stroke: p.secondary, 'stroke-width': 2.2, 'data-model': '' }));
    if (marked) markInvestigationDepth(f, opts.investigationDepth, maxDepth, false);
    set.places.forEach(function (place, k) {
      var text = figures[k], colour = p.inkSoft, size = SIZE;
      if (k >= figures.length) {
        text = notes[k - figures.length].words;
        colour = p[notes[k - figures.length].colour];
        size = NOTE;
      }
      if (place[2].length) {
        f.plot.appendChild(polyline(place[2].map(function (at) {
          return [f.margin.left + at[0], f.margin.top + at[1]];
        }), { stroke: p.muted, 'stroke-width': 0.8 }));
      }
      f.plot.appendChild(svgEl('text', {
        x: f.margin.left + place[0], y: f.margin.top + place[1] + size * 0.36,
        'font-size': size, fill: colour, stroke: p.surface,
        'stroke-width': 2.4, 'stroke-linejoin': 'round', 'paint-order': 'stroke', text: text,
      }));
    });
    if (ground.length) groundBeside(f, ground, layout);
    return f.svg;
  }

  /* The ground the layers of the model are read as, right of its panel,
   * fading where it goes on, with its key under the figure. */
  function groundBeside(f, ground, layout) {
    var x0 = f.margin.left + f.plotW + 14, x1 = x0 + 28, y0 = f.margin.top;
    var defs = svgEl('defs');
    f.svg.insertBefore(defs, f.svg.firstChild);
    var fills = patternFills(defs);
    f.svg.appendChild(svgEl('text', { x: (x0 + x1) / 2, y: 20, 'text-anchor': 'middle', 'font-size': 10.5,
      fill: f.palette.inkSoft, text: C.phrase('ves.column_heading') }));
    f.svg.appendChild(groundColumn(f, defs, fills, ground, x0, x1));
    ground.slice(1).forEach(function (layer) {
      f.svg.appendChild(svgEl('line', { x1: x0, y1: f.fy(layer.top_m), x2: x1, y2: f.fy(layer.top_m),
        stroke: GROUND_INK, 'stroke-width': 1 }));
    });
    [x0, x1].forEach(function (x) {
      f.svg.appendChild(svgEl('line', { x1: x, y1: y0, x2: x, y2: y0 + f.plotH, stroke: GROUND_INK,
        'stroke-width': 0.9 }));
    });
    f.svg.appendChild(fadeOut(f, defs, x0 - 1, x1 + 1));
    f.svg.appendChild(svgEl('line', { x1: x0 - 2, y1: y0, x2: x1 + 2, y2: y0, stroke: SOIL,
      'stroke-width': 1.7 * PT }));
    groundKey(f, defs, fills, layout, Math.max(12, Math.min(f.margin.left, f.width - 12 - layout.width)),
      f.height - layout.height + 6);
  }

  /* ves/plots.py _mark_investigation_depth: a dashed line at the depth of
   * investigation, where a figure of one sounding's model runs past it to
   * keep the deepest fitted interface on it. `words` false leaves its name to
   * the caller. */
  function markInvestigationDepth(f, depth, depthMax, words) {
    if (depth === null || depth === undefined || !(Number(depth) < depthMax)) return;
    var y = f.fy(Number(depth));
    f.plot.appendChild(svgEl('line', {
      x1: f.margin.left, y1: y, x2: f.margin.left + f.plotW, y2: y,
      stroke: f.palette.critical, 'stroke-width': 1.2, 'stroke-dasharray': '5 3',
    }));
    if (words === false) return;
    f.plot.appendChild(svgEl('text', {
      x: f.margin.left + f.plotW - 4, y: y - 3, 'text-anchor': 'end',
      'font-size': 9, fill: f.palette.critical, stroke: f.palette.surface,
      'stroke-width': 2.4, 'paint-order': 'stroke', text: 'depth of investigation',
    }));
  }
