
  /* ------------------------------------------------------------ colour bar */

  /* The colour bar, drawn as the thing it stands for.
   *
   * A banded fill gets a banded bar labelled at the contour levels
   * themselves, because that is what matplotlib's colorbar does for a
   * contourf and the numbers beside the browser's bar have to be the numbers
   * beside the report's. A continuous log scale gets a smooth ramp with
   * decade ticks. Returns the width it used, so the caller can put the axis
   * label beyond it.
   *
   * spec: {x, top, height, w, label, levels, colours, labels} for bands, or
   * {x, top, height, w, label, range, ramp} for a log ramp. A map has a bar of
   * its own, mapBar below.
   */
  function colourBar(f, spec) {
    var p = f.palette;
    var x = spec.x, w = spec.w === undefined ? 13 : spec.w;
    var top = spec.top, height = spec.height;
    var g = svgEl('g');
    var lo, hi, logScale = !spec.levels;
    if (logScale) { lo = Math.log(spec.range[0]); hi = Math.log(spec.range[1]); }
    else { lo = spec.levels[0]; hi = spec.levels[spec.levels.length - 1]; }
    var span = hi - lo;
    function barY(value) {
      var a = logScale ? Math.log(value) : value;
      return top + height * (span > 0 ? (hi - a) / span : 0);
    }

    var i;
    if (logScale) {
      /* a stack of thin bands rather than an SVG gradient: a gradient needs
       * an id, and two figures on one page with the same id paint each other */
      var steps = 64;
      for (i = 0; i < steps; i += 1) {
        var y0 = top + height * (1 - (i + 1) / steps);
        g.appendChild(svgEl('rect', {
          x: x, y: y0, width: w, height: height / steps + 0.5,
          fill: rampColour(spec.ramp || 'viridis', (i + 0.5) / steps),
        }));
      }
    } else {
      for (i = 0; i < spec.levels.length - 1; i += 1) {
        var yb = barY(spec.levels[i + 1]), yt = barY(spec.levels[i]);
        g.appendChild(svgEl('rect', {
          x: x, y: yb, width: w, height: Math.max(yt - yb, 0.5),
          fill: spec.colours[i],
        }));
      }
    }
    g.appendChild(svgEl('rect', {
      x: x, y: top, width: w, height: height, fill: 'none',
      stroke: p.axis, 'stroke-width': 0.8,
    }));

    var ticks = [];
    if (logScale) {
      logTicks(spec.range).forEach(function (value) {
        ticks.push({ value: value, label: tickLabel(value) });
      });
    } else {
      /* Every band bound is labelled unless they would print on top of one
       * another, in which case every second or third one is: a bar whose
       * numbers overlap is not a scale, and the end of the range always
       * carries a number. */
      var step = Math.max(1, Math.ceil(spec.levels.length * 11 / Math.max(height, 1)));
      for (i = 0; i < spec.levels.length; i += 1) {
        if (i % step !== 0 && i !== spec.levels.length - 1) continue;
        ticks.push({
          value: spec.levels[i],
          label: spec.labels ? spec.labels[i] : C.formatG(spec.levels[i]),
        });
      }
    }
    var widest = 0;
    ticks.forEach(function (tick) {
      var y = barY(tick.value);
      if (!isFinite(y)) return;
      g.appendChild(svgEl('line', {
        x1: x + w, y1: y, x2: x + w + 3, y2: y, stroke: p.axis, 'stroke-width': 0.8,
      }));
      g.appendChild(svgEl('text', {
        x: x + w + 6, y: y + 3.4, 'font-size': 9.5, fill: p.muted, text: tick.label,
      }));
      widest = Math.max(widest, textWidth(tick.label, 9.5));
    });

    var used = w + 6 + widest;
    if (spec.label) {
      var lx = x + used + 12;
      var ly = top + height / 2;
      g.appendChild(svgEl('text', {
        x: lx, y: ly, 'font-size': 10.5, fill: p.inkSoft, 'text-anchor': 'middle',
        transform: 'rotate(-90 ' + lx + ' ' + ly + ')', text: spec.label,
      }));
      used += 24;
    }
    f.svg.appendChild(g);
    return used;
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

  /* The horizontal axis label, and under it the note the Python prints below
   * the axes. frame() writes its xLabel on the last line of the figure, which
   * is where a note of two or three lines has to go, so a figure carrying
   * both places them here in the Python's order instead. */
  function axisLabelBelow(f, text) {
    if (!text) return;
    f.svg.appendChild(svgEl('text', {
      x: f.margin.left + f.plotW / 2, y: f.margin.top + f.plotH + 34,
      'text-anchor': 'middle', 'font-size': 11.5, fill: f.palette.inkSoft,
      text: text,
    }));
  }

  function noteBelow(f, lines, colour, size, leading) {
    lines.forEach(function (line, i) {
      f.svg.appendChild(svgEl('text', {
        x: f.margin.left + f.plotW / 2,
        y: f.margin.top + f.plotH + 46 + i * leading,
        'text-anchor': 'middle', 'font-size': size, fill: colour, text: line,
      }));
    });
  }
