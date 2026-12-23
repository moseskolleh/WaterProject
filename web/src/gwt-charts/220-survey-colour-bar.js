
  /* ------------------------------------------------------------ colour bar */

  /* The scale of resistivity beside a section: a ramp on a log scale, as tall
   * as the axes it belongs to. A map has a bar of its own, mapBar below.
   *
   * spec: {x, top, height, range, label}. `size` is that of its numbers,
   * 9.5 px by default. */
  function colourBar(f, spec) {
    var p = f.palette, x = spec.x, w = 13, top = spec.top, height = spec.height, size = spec.size || 9.5;
    var lo = Math.log(spec.range[0]), hi = Math.log(spec.range[1]), span = hi - lo;
    var g = svgEl('g');
    /* a stack of thin bands rather than an SVG gradient: a gradient needs an
     * id, and two figures on one page with the same id paint each other */
    var steps = 64;
    for (var i = 0; i < steps; i += 1) {
      g.appendChild(svgEl('rect', {
        x: x, y: top + height * (1 - (i + 1) / steps), width: w, height: height / steps + 0.5,
        fill: rampColour('viridis', (i + 0.5) / steps),
      }));
    }
    g.appendChild(svgEl('rect', {
      x: x, y: top, width: w, height: height, fill: 'none',
      stroke: p.axis, 'stroke-width': 0.8,
    }));

    var widest = 0;
    resistivityTicks(spec.range).forEach(function (tick) {
      var y = top + height * (span > 0 ? (hi - Math.log(tick.value)) / span : 0);
      if (!isFinite(y)) return;
      g.appendChild(svgEl('line', {
        x1: x + w, y1: y, x2: x + w + 3, y2: y, stroke: p.axis, 'stroke-width': 0.8,
      }));
      g.appendChild(svgEl('text', {
        x: x + w + 6, y: y + 3.4, 'font-size': size, fill: p.muted, text: tick.label,
      }));
      widest = Math.max(widest, textWidth(tick.label, size));
    });

    var lx = x + w + 6 + widest + size * 1.3, ly = top + height / 2;
    g.appendChild(svgEl('text', {
      x: lx, y: ly, 'font-size': 10.5, fill: p.inkSoft, 'text-anchor': 'middle',
      transform: 'rotate(-90 ' + lx + ' ' + ly + ')', text: spec.label,
    }));
    f.svg.appendChild(g);
  }

  /* The numbers on a scale of resistivity, written out: 10, 200 and 1,000.
   * plain_colour_bar in ves/plots.py. */
  function resistivityTicks(range) {
    var ticks = C.logTicks(range[0], range[1], 9);
    /* readings within one half of a decade: 1, 2 and 5 leave the bar bare */
    if (ticks.length < 3) ticks = linTicks(range, 5);
    return ticks.map(function (v) {
      return { value: v, label: v >= 1000 ? S.thousands(v, 0) : tickLabel(v) };
    });
  }

  /* The scale of resistivity lying under the axes, where a narrow figure has
   * no room for it at the side: 48 px high, its label under its numbers.
   * spec: {x, y, width, range, label}. */
  function colourBarAcross(f, spec) {
    var p = f.palette, steps = 64, step = spec.width / steps, size = NUMBER_SIZE;
    var lo = Math.log(spec.range[0]), span = Math.log(spec.range[1]) - lo;
    for (var i = 0; i < steps; i += 1) {
      f.svg.appendChild(svgEl('rect', { x: spec.x + i * step, y: spec.y, height: 10,
        width: i < steps - 1 ? step + 0.5 : step, fill: rampColour('viridis', (i + 0.5) / steps) }));
    }
    f.svg.appendChild(svgEl('rect', { x: spec.x, y: spec.y, width: spec.width, height: 10, fill: 'none',
      stroke: p.axis, 'stroke-width': 0.8 }));
    var free = 0;
    resistivityTicks(spec.range).forEach(function (tick) {
      var half = textWidth(tick.label, size) / 2;
      var at = spec.x + spec.width * (Math.log(tick.value) - lo) / span;
      f.svg.appendChild(svgEl('line', { x1: at, y1: spec.y + 10, x2: at, y2: spec.y + 13, stroke: p.axis,
        'stroke-width': 0.8 }));
      var x = Math.min(at, f.width - 3 - half);
      if (x - half < free) return;
      free = x + half + 6;
      f.svg.appendChild(svgEl('text', { x: x, y: spec.y + 23, 'text-anchor': 'middle', 'font-size': size,
        fill: p.muted, text: tick.label }));
    });
    f.svg.appendChild(svgEl('text', { x: spec.x + spec.width / 2, y: spec.y + 37, 'text-anchor': 'middle',
      'font-size': size, fill: p.inkSoft, text: spec.label }));
  }

  /* The bar of a map, in points: beside the frame and exactly as tall as it,
   * or `flat` under a panel. A bar taller than the map it belongs to, as one
   * sized by the page is beside an elongated survey, reads as a second figure.
   * `scale` is what mapBands or mapRamp gives. */
  function mapBar(host, spec) {
    var scale = spec.scale, flat = !!spec.flat, length = spec.length, thick = spec.thick;
    var levels = scale.levels, lo = levels[0], hi = levels[levels.length - 1];
    var bar = svgEl('g', { 'data-bar': scale.label,
      transform: 'translate(' + tenth(spec.x) + ' ' + tenth(spec.y) + ')' });
    host.appendChild(bar);
    function along(value) { return hi > lo ? (value - lo) / (hi - lo) * length : 0; }
    function shape(from, to, paint) {
      bar.appendChild(svgEl('rect', Object.assign(flat
        ? { x: tenth(from, 100), y: 0, width: tenth(to - from, 100), height: tenth(thick) }
        : { x: 0, y: tenth(length - to, 100), width: tenth(thick), height: tenth(to - from, 100) }, paint)));
    }
    scale.colours.forEach(function (colour, i) {
      /* each a hair longer than its band, so that no seam shows between two */
      shape(along(levels[i]), Math.min(along(levels[i + 1]) + 0.3, length), { fill: colour });
    });
    shape(0, length, { fill: 'none', stroke: MAP_COAST, 'stroke-width': 0.7 });
    var apart = flat ? 0 : 8.4, last = -Infinity;
    scale.ticks.forEach(function (tick) {
      var at = along(tick.value);
      if (at < last + apart || at > length + 0.01) return;
      last = at;
      var x = flat ? at : thick, y = flat ? thick : length - at;
      bar.appendChild(svgEl('line', { x1: tenth(x, 100), y1: tenth(y, 100), x2: tenth(flat ? x : x + 2.5, 100),
        y2: tenth(flat ? y + 2.5 : y, 100), stroke: MAP_INK_FAINT, 'stroke-width': 0.6 }));
      bar.appendChild(svgEl('text', { x: tenth(flat ? x : x + 4.5), y: tenth(flat ? y + 9 : y + 2.4),
        'text-anchor': flat ? 'middle' : null, 'font-size': flat ? 6.2 : 6.8, fill: MAP_INK_MUTED, text: tick.label }));
    });
    (spec.lines || [scale.label]).forEach(function (line, i) {
      var x = flat ? length / 2 : thick + 4.5 + scale.widest + 8.6 + i * 8.8, y = flat ? thick + 17.5 : length / 2;
      bar.appendChild(svgEl('text', { x: tenth(x), y: tenth(y), 'text-anchor': 'middle',
        'font-size': flat ? 7 : 7.4, fill: MAP_INK_MUTED, text: line,
        transform: flat ? null : 'rotate(-90 ' + tenth(x) + ' ' + tenth(y) + ')' }));
    });
  }

  /* What a bar this thick beside a map takes of the page's width, with its
   * label broken into `lines`. */
  function mapBarRoom(scale, lines, thick) {
    return 5.8 + thick + 4.5 + scale.widest + 3 + lines.length * 8.8 + 1;
  }

  function scaleOf(levels, colours, ticks, label) {
    return { levels: levels, colours: colours, ticks: ticks, label: label,
      widest: widestOf(ticks.map(function (tick) { return tick.label; }), 6.8) };
  }

  /* The scale of a surface in bands, numbered at the levels between them. */
  function mapBands(levels, colours, labels, label) {
    return scaleOf(levels, colours, levels.map(function (level, i) {
      return { value: level, label: labels ? labels[i] : C.formatG(level) };
    }), label);
  }

  /* The scale of a smooth ramp from `lo` to `hi`. */
  function mapRamp(name, lo, hi, label) {
    var levels = spread(lo, hi, 65);
    return scaleOf(levels, levels.slice(1).map(function (_, i) { return rampColour(name, (i + 0.5) / 64); }),
      linTicks([lo, hi], 5).filter(function (value) { return value >= lo && value <= hi; }).map(function (value) {
        /* a rounded zero can be the negative one, which would print as -0 */
        return { value: value, label: C.formatG(value || 0) };
      }), label);
  }

  /* The horizontal axis label. frame() writes its xLabel on the last line of
   * the figure, which is where the note and the key have to go, so a figure
   * carrying them places it here, close under its axis. */
  function axisLabelBelow(f, text) {
    if (!text) return;
    f.svg.appendChild(svgEl('text', {
      x: f.margin.left + f.plotW / 2, y: f.margin.top + f.plotH + 34,
      'text-anchor': 'middle', 'font-size': 11.5, fill: f.palette.inkSoft,
      text: text,
    }));
  }
