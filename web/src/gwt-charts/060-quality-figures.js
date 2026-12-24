  /* =================================================== water quality figures */

  var SQ3 = Math.sqrt(3.0);

  /* The ions as a laboratory writes them, as ION_TEXT has them in
   * quality/diagrams.py. Carbonate is counted with bicarbonate throughout. */
  var ION_TEXT = {
    Ca: 'Ca²⁺', Mg: 'Mg²⁺', 'Na+K': 'Na⁺ + K⁺',
    Cl: 'Cl⁻', HCO3: 'HCO₃⁻ + CO₃²⁻', SO4: 'SO₄²⁻',
  };

  /* A water type as it is printed: Ca-HCO3 with its subscript. */
  function waterTypeText(facies) {
    return String(facies).replace('HCO3', 'HCO₃').replace('SO4', 'SO₄');
  }

  /* The gap between the two triangles, in lengths of a side. It sets where the
   * diamond sits, and holds the names of the two sides that face it, which
   * take PIPER_NAMES px however short the sides are: on a phone those names
   * stood on the diamond. C.piperPoints is given the same gap, so the three
   * plots stay one construction. */
  var PIPER_GAP = 0.34, PIPER_NAMES = 46;

  /* Where a water with these shares of the anions and the cations plots. The
   * four corners are the four water types: bottom sodium bicarbonate, left
   * calcium bicarbonate, right sodium chloride, top calcium chloride and
   * sulphate. */
  function piperDiamond(so4Cl, caMg, gap) {
    return [1 + gap / 2 + 0.5 * (so4Cl - caMg), SQ3 / 2 * (gap + so4Cl + caMg)];
  }

  /* Every graduated side: where it reads 0 and 100 percent, the direction its
   * grid lines leave the frame in (which is where a number has to stand for
   * the eye to take it down the right line), and its name with the arrow it
   * grows along. _piper_sides in quality/diagrams.py is the same table. */
  function piperSides(gap) {
    var up = SQ3 / 2, o = 1 + gap, i = ION_TEXT;
    var ca = [0, 0], nak = [1, 0], mg = [0.5, up];
    var hco3 = [o, 0], cl = [o + 1, 0], so4 = [o + 0.5, up];
    var left = piperDiamond(0, 1, gap), top = piperDiamond(1, 1, gap), right = piperDiamond(1, 0, gap);
    return [
      { zero: nak, full: ca, out: [0.5, -up], name: '← ' + i.Ca },
      { zero: ca, full: mg, out: [-1, 0], name: i.Mg + ' →' },
      { zero: mg, full: nak, out: [0.5, up], name: i['Na+K'] + ' →' },
      { zero: hco3, full: cl, out: [-0.5, -up], name: i.Cl + ' →' },
      { zero: so4, full: hco3, out: [-0.5, up], name: '← ' + i.HCO3 },
      { zero: cl, full: so4, out: [1, 0], name: '← ' + i.SO4 },
      { zero: left, full: top, out: [-0.5, up], name: i.SO4 + ' + ' + i.Cl + ' →' },
      { zero: right, full: top, out: [0.5, up], name: '← ' + i.Ca + ' + ' + i.Mg },
    ];
  }

  /* The quarters of the diamond and the water type each holds. */
  var PIPER_FIELDS = [
    [0.25, 0.75, 'Ca-Mg-HCO₃'], [0.75, 0.25, 'Na-Cl'],
    [0.75, 0.75, 'Ca-Mg-Cl-SO₄'], [0.25, 0.25, 'Na-HCO₃'],
  ];

  /* Whether the line from `a` to `b` passes through the box about (x, y). */
  function passesBox(a, b, x, y, halfWidth, halfHeight) {
    var enter = 0, leave = 1;
    return [[a[0], b[0], x, halfWidth], [a[1], b[1], y, halfHeight]].every(function (way) {
      var along = way[1] - way[0], near = way[2] - way[3] - way[0], far = way[2] + way[3] - way[0];
      if (Math.abs(along) < 1e-9) return near < 0 && far > 0;
      enter = Math.max(enter, Math.min(near / along, far / along));
      leave = Math.min(leave, Math.max(near / along, far / along));
      return enter < leave;
    });
  }

  /* Where the name of a field is written about `c`, the middle of its
   * quarter, and whether on one line or two, `size` px being the side of a
   * triangle: the nearest place to the middle that is clear of every sample,
   * then in the inner half of its quarter, so that nobody reads it as the name
   * of the next one, then clear of the `lines` drawn over the diamond, or of
   * as many as can be, a line that touches the margin of the name counting for
   * half. It is never on a side of the diamond, where the numbers
   * stand: on a phone "Ca-Mg-Cl-SO₄" ran from the 40 of one side to the 40 of
   * the other. _field_name in quality/diagrams.py. */
  function fieldName(name, c, middle, size, samples, lines) {
    var best = null;
    [name, name.replace('Mg-', 'Mg-\n')].forEach(function (words, broken) {
      var rows = words.split('\n');
      var halfWidth = (Math.max.apply(null, rows.map(function (row) { return textWidth(row, 11); })) / 2 + 2) / size;
      var halfHeight = 6 * rows.length / size;
      for (var across = -10; across <= 10; across++) {
        for (var rise = -16; rise <= 16; rise++) {
          var x = c[0] + across / 50, y = c[1] + rise / 50;
          /* the diamond is 1 wide and the root of 3 high, a quarter half that */
          var out = Math.abs(across) / 50 / 0.25 + Math.abs(rise) / 50 / (SQ3 / 4);
          if (out > 1 || (Math.abs(x - middle[0]) + halfWidth) / 0.5 +
              (Math.abs(y - middle[1]) + halfHeight) / (SQ3 / 2) > 1) continue;
          var cost = Math.hypot(across, rise) / 50 + broken / 50 + (out > 0.5 ? 5 : 0);
          samples.forEach(function (pt) {
            if (passesBox(pt, pt, x, y, halfWidth + 7 / size, halfHeight + 7 / size)) cost += 10;
          });
          lines.forEach(function (line) {
            [0, 2 / size].forEach(function (margin) {
              if (passesBox(line[0], line[1], x, y, halfWidth - margin, halfHeight - margin)) cost += 0.5;
            });
          });
          if (!best || cost < best.cost - 1e-9) best = { rows: rows, x: x, y: y, cost: cost };
        }
      }
    });
    return best || { rows: [], x: c[0], y: c[1] };
  }

  function piper(samples, options) {
    var opts = options || {};
    var p = palette();
    var width = opts.width || (opts.size ? Math.max(opts.size * (2 + PIPER_GAP), opts.size * 2 + PIPER_NAMES) + 92 :
      figureWidth(560));
    var size = opts.size || Math.min((width - 92) / (2 + PIPER_GAP), (width - 92 - PIPER_NAMES) / 2);
    var gap = Math.max(PIPER_GAP, PIPER_NAMES / size);
    var ox = (width - size * (2 + gap)) / 2;
    var titleH = opts.title === null ? 10 : 34;

    /* what is plotted, and the key that names it, before the figure's height
     * is settled */
    var kinds = ['circle', 'square', 'triangle', 'diamond'];
    var plotted = [];
    (samples || []).forEach(function (sample, i) {
      var pts = C.piperPoints(sample, { size: 1.0, gap: gap });
      if (!pts) return;
      var facies = C.faciesOf(sample);
      plotted.push({
        points: pts, kind: kinds[i % kinds.length], colour: p.cat[i % 3],
        label: (sample.sample_id || (sample.site && sample.site.community) ||
          ('sample ' + (i + 1))) + (facies ? ': ' + waterTypeText(facies.facies) + ' type' : ''),
      });
    });
    var layout = keyLayout(plotted, width - 24, 2);
    /* the construction is measured, not guessed: the figure is exactly as
     * tall as the diamond's apex, the names under the triangles and the key */
    var oy = titleH + 14 + SQ3 * (1 + gap / 2) * size;
    var under = oy + 62;
    var height = opts.height || (under + layout.height + 6);

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS,
      'font-family': FONT, role: 'img', 'aria-label': 'Piper diagram',
    });
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: p.surface }));
    if (opts.title !== null) {
      svg.appendChild(svgEl('text', {
        x: 16, y: 20, 'font-size': 13, 'font-weight': 620, fill: p.ink,
        text: opts.title || 'Piper diagram',
      }));
    }
    /* the letters stand on the lines, which stop short of them, and under the
     * three frames, which are whole */
    var grid = svgEl('g', { 'aria-hidden': 'true' }), frames = svgEl('g', {});
    var letters = svgEl('g', { stroke: p.surface, 'stroke-width': 3, 'stroke-linejoin': 'round', 'paint-order': 'stroke' });
    [grid, letters, frames].forEach(function (layer) { svg.appendChild(layer); });
    function at(pt) { return [ox + pt[0] * size, oy - pt[1] * size]; }
    function diamond(so4Cl, caMg) { return piperDiamond(so4Cl, caMg, gap); }
    function text(pt, words, attrs) {
      var q = at(pt);
      letters.appendChild(svgEl('text', Object.assign({ x: q[0], y: q[1], 'text-anchor': 'middle',
        'dominant-baseline': 'central', text: words }, attrs)));
    }

    /* ---- the two triangles and the diamond, ruled every 20 percent */
    var up = SQ3 / 2, o = 1 + gap;
    function rule(a, b, attrs) {
      grid.appendChild(polyline([at(a), at(b)], attrs || { stroke: p.grid, 'stroke-width': 0.9 }));
    }
    /* how the point of a sample in the diamond comes from the two under it */
    function way(a, b, colour) {
      rule(a, b, { stroke: colour, 'stroke-width': 1, 'stroke-dasharray': '2 3', 'stroke-opacity': 0.8, 'data-way': '' });
    }
    function outline(corners, name) {
      frames.appendChild(polyline(corners.concat([corners[0]]).map(at),
        { stroke: p.neutral, 'stroke-width': 1.3, 'data-outline': name }));
    }
    [0, o].forEach(function (x0) {
      [0.2, 0.4, 0.6, 0.8].forEach(function (f) {
        rule([x0 + f, 0], [x0 + 0.5 + 0.5 * f, up * (1 - f)]);
        rule([x0 + 1 - f, 0], [x0 + 0.5 - 0.5 * f, up * (1 - f)]);
        rule([x0 + 0.5 * f, up * f], [x0 + 1 - 0.5 * f, up * f]);
      });
      outline([[x0, 0], [x0 + 1, 0], [x0 + 0.5, up]], 'triangle');
    });
    [0.2, 0.4, 0.5, 0.6, 0.8].forEach(function (f) {
      var attrs = f === 0.5
        ? { stroke: p.muted, 'stroke-width': 1, 'stroke-dasharray': '4 3', 'data-way': '' } : null;
      rule(diamond(f, 0), diamond(f, 1), attrs);
      rule(diamond(0, f), diamond(1, f), attrs);
    });
    outline([diamond(0, 0), diamond(1, 0), diamond(1, 1), diamond(0, 1)], 'diamond');

    var points = plotted.map(function (s) {
      return [s.points.cation, s.points.diamond, s.points.anion].map(function (pt) { return [pt.x, pt.y]; });
    });
    var ways = [];
    /* while there are few enough of them to follow */
    if (plotted.length <= 3) {
      points.forEach(function (pts, i) {
        ways.push([pts[0], pts[1]], [pts[1], pts[2]]);
        way(pts[0], pts[1], plotted[i].colour);
        way(pts[1], pts[2], plotted[i].colour);
      });
    }

    piperSides(gap).forEach(function (side) {
      var dx = side.full[0] - side.zero[0], dy = side.full[1] - side.zero[1];
      [0.2, 0.4, 0.6, 0.8].forEach(function (f) {
        /* a number stands a little farther off where the mark of a sample on
         * the side would touch it: the water of the sea is at the 20 of the
         * calcium and magnesium */
        var spots = [9.5, 15].map(function (off) {
          return [side.zero[0] + f * dx + side.out[0] * off / size, side.zero[1] + f * dy + side.out[1] * off / size];
        });
        var touched = side.out[1] !== 0 && points.some(function (pts) {
          return pts.some(function (pt) {
            return passesBox(pt, pt, spots[0][0], spots[0][1], 13 / size, 11 / size);
          });
        });
        text(spots[touched ? 1 : 0], String(Math.round(f * 100)), {
          'font-size': 11, fill: p.muted,
          'text-anchor': side.out[0] === -1 ? 'end' : side.out[0] === 1 ? 'start' : 'middle',
        });
      });
      /* the name runs along the side, outside its numbers */
      var nx = dy, ny = -dx;
      if (nx * side.out[0] + ny * side.out[1] < 0) { nx = -nx; ny = -ny; }
      var spot = [side.zero[0] + dx / 2 + nx * 30 / size, side.zero[1] + dy / 2 + ny * 30 / size];
      var angle = Math.atan2(dy, dx) * 180 / Math.PI;
      var q = at(spot), turn = -(((angle + 270) % 180) - 90);
      text(spot, side.name, { 'font-size': 12, fill: p.ink,
        transform: 'rotate(' + turn.toFixed(1) + ' ' + q[0].toFixed(2) + ' ' + q[1].toFixed(2) + ')' });
    });
    [[0.5, 'Cations (% of meq/L)'], [o + 0.5, 'Anions (% of meq/L)']].forEach(function (t) {
      text([t[0], -49 / size], t[1], { 'font-size': 11, 'font-weight': 600, fill: p.inkSoft });
    });

    /* ---- the water types, lightly named where no sample stands on them */
    var inside = points.map(function (pts) { return pts[1]; });
    var lines = ways.concat([[diamond(0.5, 0), diamond(0.5, 1)], [diamond(0, 0.5), diamond(1, 0.5)]]);
    PIPER_FIELDS.forEach(function (field) {
      var name = fieldName(field[2], diamond(field[0], field[1]), diamond(0.5, 0.5), size, inside, lines);
      name.rows.forEach(function (row, i) {
        text([name.x, name.y + ((name.rows.length - 1) / 2 - i) * 12 / size], row, { 'font-size': 11, fill: p.muted,
          'data-field': '' });
      });
    });

    /* ---- the samples */
    plotted.forEach(function (s, i) {
      points[i].forEach(function (pt) {
        var q = at(pt), mark = marker(q[0], q[1], s.kind, s.colour, p.surface, 5);
        mark.setAttribute('data-sample', '');
        svg.appendChild(mark);
      });
    });

    var key = svgEl('g', { 'data-key': '1' });
    var left = Math.max(12, (width - layout.width) / 2);
    layout.cells.forEach(function (cell) {
      keyMark(key, left + cell.x, under + cell.y + 8, cell.entry, p);
      cell.lines.forEach(function (line, i) {
        key.appendChild(svgEl('text', { x: left + cell.x + KEY.mark + KEY.gap,
          y: under + cell.y + 12 + i * KEY.line, 'font-size': KEY.size, fill: p.inkSoft, text: line }));
      });
    });
    svg.appendChild(key);
    return svg;
  }

  /* Stiff diagram, as plot_stiff draws it: the ions and their milliequivalents
   * stand in the margins, where neither can fall on the outline they
   * describe, and both sides count up from the middle. */
  function stiff(sample, options) {
    var opts = options || {};
    var rows = C.stiffRows(sample);
    if (!rows) return null;
    var width = opts.width || figureWidth(480);
    /* a sample's name can be any length: the diagram stands lower by the
     * lines its title needs */
    var title = wrapText(opts.title || ('Stiff diagram - ' + (sample.sample_id ||
      (sample.site && sample.site.community) || 'sample')), width - 32, TITLE_SIZE * TITLE_BOLD_WIDTH);
    var titleH = (title.length - 1) * 16, height = (opts.height || 262) + titleH;
    var p = palette();
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS,
      'font-family': FONT, role: 'img', 'aria-label': 'Stiff diagram',
    });
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: p.surface }));

    var span = Math.max(
      Math.max.apply(null, rows.map(function (r) { return r.left; })),
      Math.max.apply(null, rows.map(function (r) { return r.right; })), 0.5) * 1.12;
    var x0 = 82, x1 = width - 116;
    var cx = (x0 + x1) / 2, top = 40 + titleH, base = height - 50;
    var rowH = (base - top) / 2.9;
    function fx(meq) { return cx + meq / span * (x1 - x0) / 2; }
    function fy(i) { return top + rowH * (0.45 + i); }

    /* axis ticks so the polygon can be read as numbers, not just a shape */
    linTicks([-span, span], 5).forEach(function (v) {
      svg.appendChild(svgEl('line', { x1: fx(v), y1: top, x2: fx(v), y2: base,
        stroke: p.grid, 'stroke-width': 1 }));
      svg.appendChild(svgEl('text', { x: fx(v), y: base + 16, 'text-anchor': 'middle',
        'font-size': 11, fill: p.muted, text: C.formatG(Math.abs(v)) }));
    });
    rows.forEach(function (r, i) {
      svg.appendChild(svgEl('line', { x1: x0, y1: fy(i), x2: x1, y2: fy(i),
        stroke: p.grid, 'stroke-width': 1 }));
    });
    svg.appendChild(svgEl('rect', { x: x0, y: top, width: x1 - x0, height: base - top,
      fill: 'none', stroke: p.axis, 'stroke-width': 1 }));

    var poly = rows.map(function (r, i) { return [fx(-r.left), fy(i)]; })
      .concat(rows.map(function (r, i) {
        return [fx(rows[rows.length - 1 - i].right), fy(rows.length - 1 - i)];
      }));
    svg.appendChild(svgEl('path', {
      d: poly.map(function (pt, i) {
        return (i ? 'L' : 'M') + pt[0].toFixed(1) + ' ' + pt[1].toFixed(1);
      }).join(' ') + ' Z',
      fill: p.accent, 'fill-opacity': 0.22, stroke: p.accent, 'stroke-width': 1.8,
      'stroke-linejoin': 'round',
    }));
    svg.appendChild(svgEl('line', { x1: cx, y1: top, x2: cx, y2: base,
      stroke: p.neutral, 'stroke-width': 1.2 }));

    rows.forEach(function (r, i) {
      [[fx(-r.left), x0 - 10, 'end', r.leftLabel, r.left],
        [fx(r.right), x1 + 10, 'start', r.rightLabel, r.right]].forEach(function (side) {
        svg.appendChild(marker(side[0], fy(i), 'circle', p.accent, p.surface, 3.6));
        svg.appendChild(svgEl('text', { x: side[1], y: fy(i) - 3, 'text-anchor': side[2],
          'font-size': 11.5, fill: p.ink, text: ION_TEXT[side[3]] || side[3] }));
        /* the numbers themselves, so the figure does not rely on the eye */
        svg.appendChild(svgEl('text', { x: side[1], y: fy(i) + 12, 'text-anchor': side[2],
          'font-size': 11, fill: p.inkSoft, text: C.pyFixed(side[4], 2) }));
      });
    });

    svg.appendChild(svgEl('text', { x: cx - 14, y: height - 12, 'text-anchor': 'end',
      'font-size': 11.5, fill: p.inkSoft, text: '← Cations (meq/L)' }));
    svg.appendChild(svgEl('text', { x: cx + 14, y: height - 12,
      'font-size': 11.5, fill: p.inkSoft, text: 'Anions (meq/L) →' }));
    title.forEach(function (line, i) {
      svg.appendChild(svgEl('text', { x: 16, y: 22 + i * 16, 'font-size': TITLE_SIZE, 'font-weight': 600,
        fill: p.ink, text: line }));
    });
    return svg;
  }
