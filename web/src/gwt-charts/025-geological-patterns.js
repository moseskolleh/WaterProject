
  /* ------------------------------------------------- geological symbols
   *
   * The marks of data/lithology_patterns.json as SVG patterns. The engine
   * holds the table (C.lithologyPattern) and says which symbol a description
   * gets (C.lithologySymbol); matplotlib lays the same marks in the reports.
   * One pattern element is made for each symbol, scale and origin a figure
   * uses, and every region of a rock is filled from the same one, so a rock
   * runs on across the joints of the log.
   */
  var patternSeq = 0;

  function patternNumber(v) { return String(Math.round(v * 100) / 100); }

  /* One mark as { how, width, d, box }, moved by (dx, dy). */
  function patternMark(mark, dx, dy) {
    var n = patternNumber;
    var i, xs = [], ys = [];
    if (mark[0] === 'line' || mark[0] === 'area') {
      var d = '';
      for (i = 2; i < mark.length; i += 2) {
        xs.push(mark[i] + dx);
        ys.push(mark[i + 1] + dy);
        d += (i === 2 ? 'M' : 'L') + n(mark[i] + dx) + ' ' + n(mark[i + 1] + dy);
      }
      return { how: mark[0] === 'line' ? 'stroke' : 'open', width: mark[1],
        d: mark[0] === 'line' ? d : d + 'Z',
        box: [Math.min.apply(null, xs), Math.min.apply(null, ys),
          Math.max.apply(null, xs), Math.max.apply(null, ys)] };
    }
    var dot = mark[0] === 'dot';
    var cx = mark[2] + dx, cy = mark[3] + dy;
    var rx = dot ? mark[1] : mark[4], ry = dot ? mark[1] : mark[5], turn = dot ? 0 : mark[6];
    var a = turn * Math.PI / 180;
    var ux = rx * Math.cos(a), uy = rx * Math.sin(a), reach = Math.max(rx, ry);
    var arc = 'a' + n(rx) + ' ' + n(ry) + ' ' + n(turn) + ' 1 0 ';
    return { how: dot || !mark[1] ? 'solid' : 'open', width: dot ? 0 : mark[1],
      d: 'M' + n(cx - ux) + ' ' + n(cy - uy) + arc + n(2 * ux) + ' ' + n(2 * uy) +
        arc + n(-2 * ux) + ' ' + n(-2 * uy) + 'Z',
      box: [cx - reach, cy - reach, cx + reach, cy + reach] };
  }

  /* The marks of a tile as path elements. SVG cuts a pattern off at the edge
   * of its tile, so a mark that crosses an edge is drawn again on the far
   * side, which is where the next tile continues it. */
  function patternMarks(spec) {
    var groups = {}, order = [];
    var w = spec.tile[0], h = spec.tile[1];
    spec.marks.forEach(function (mark) {
      [-w, 0, w].forEach(function (dx) {
        [-h, 0, h].forEach(function (dy) {
          var one = patternMark(mark, dx, dy), half = one.width / 2;
          if (one.box[2] + half <= 0 || one.box[0] - half >= w ||
              one.box[3] + half <= 0 || one.box[1] - half >= h) return;
          var key = one.how + one.width;
          if (!groups[key]) {
            groups[key] = { how: one.how, width: one.width, d: '' };
            order.push(groups[key]);
          }
          groups[key].d += one.d;
        });
      });
    });
    /* stones first and strokes last, so a line is never hidden by a pebble */
    var rank = { open: 0, solid: 1, stroke: 2 };
    order.sort(function (a, b) { return rank[a.how] - rank[b.how] || a.width - b.width; });
    return order.map(function (group) {
      return svgEl('path', {
        d: group.d,
        fill: group.how === 'stroke' ? 'none' : (group.how === 'solid' ? spec.ink : spec.light || 'none'),
        stroke: group.how === 'solid' ? null : spec.ink,
        'stroke-width': group.how === 'solid' ? null : group.width,
        'stroke-linecap': group.how === 'solid' ? null : 'round',
        'stroke-linejoin': group.how === 'solid' ? null : 'round',
      });
    });
  }

  /* The patterns of one figure: returns fills(key, scale, origin), which
   * gives the paint for a region and adds the pattern to `defs` the first
   * time it is asked for. */
  function patternFills(defs) {
    var made = {}, prefix = 'gwt-rock-' + (patternSeq += 1) + '-', count = 0;
    return function (key, scale, origin) {
      var s = scale || 1, at = origin || [0, 0];
      var name = [key, s, at[0], at[1]].join(' ');
      if (!made[name]) {
        var spec = C.lithologyPattern(key);
        made[name] = prefix + (count += 1);
        defs.appendChild(svgEl('pattern', {
          id: made[name], width: spec.tile[0], height: spec.tile[1], patternUnits: 'userSpaceOnUse',
          patternTransform: 'translate(' + patternNumber(at[0]) + ' ' + patternNumber(at[1]) + ') scale(' + s + ')',
        }, patternMarks(spec)));
      }
      return 'url(#' + made[name] + ')';
    };
  }

  /* The ground of a body of rock: one colour, or a shade that fades with
   * depth where the rock is a weathering profile. */
  function rockPaint(defs, symbol) {
    var shade = C.groundColours(symbol.rock, symbol.weathered);
    if (shade[0] === shade[1]) return shade[0];
    var id = 'gwt-shade-' + (patternSeq += 1);
    defs.appendChild(svgEl('linearGradient', { id: id, x1: 0, y1: 0, x2: 0, y2: 1 }, [
      svgEl('stop', { offset: '0', 'stop-color': shade[0] }),
      svgEl('stop', { offset: '1', 'stop-color': shade[1] }),
    ]));
    return 'url(#' + id + ')';
  }

  /* A stretch of the log drawn down a figure: each body of rock in its
   * symbol, what has happened to it laid over in one run however many rocks
   * it crosses, and a line at every change of rock.
   *
   * bands: C.drawnBands's. left, right: functions (y0, y1) that give the
   * edge as points down the page. fy: metres to pixels. options: scale of
   * the marks, origin of their grid, ink of the contacts. */
  function rockColumn(defs, fills, bands, left, right, fy, options) {
    var opts = options || {};
    var scale = opts.scale || 1, origin = opts.origin || [left(fy(0), fy(0) + 1)[0][0], fy(0)];
    var ink = opts.ink || '#1D2629';
    var group = svgEl('g');
    function outline(y0, y1) {
      return 'M' + left(y0, y1).concat(right(y0, y1).reverse()).map(function (q) {
        return patternNumber(q[0]) + ' ' + patternNumber(q[1]);
      }).join('L') + 'Z';
    }
    function add(d, key, at, size) {
      if (!C.lithologyPattern(key).marks.length) return;
      group.appendChild(svgEl('path', { d: d, fill: fills(key, size, at), 'data-pattern': key }));
    }
    /* the grounds first, each reaching a little under the next, so that no
     * light shows through at a joint */
    bands.forEach(function (band, i) {
      var y1 = fy(band.bottom_m) + (i + 1 < bands.length ? 0.6 : 0);
      group.appendChild(svgEl('path', { d: outline(fy(band.top_m), y1), fill: rockPaint(defs, band.symbol) }));
    });
    bands.forEach(function (band) {
      add(outline(fy(band.top_m), fy(band.bottom_m)), band.symbol.rock, origin, scale);
    });
    ['weathered', 'fractured'].forEach(function (state) {
      C.symbolRuns(bands, state).forEach(function (run) {
        var y0 = fy(run[0]);
        add(outline(y0, fy(run[1])), state, [left(y0, y0 + 1)[0][0] - 2 * scale, y0], scale * 0.9);
      });
    });
    bands.forEach(function (band, i) {
      if (!i || bands[i - 1].symbol.rock === band.symbol.rock) return;
      var y = fy(band.top_m);
      group.appendChild(svgEl('line', { x1: left(y, y + 1)[0][0], y1: y, x2: right(y, y + 1)[0][0], y2: y,
        stroke: ink, 'stroke-width': 0.9 }));
    });
    return group;
  }

  /* A straight edge for rockColumn. */
  function straightEdge(x) { return function (y0, y1) { return [[x, y0], [x, y1]]; }; }

  /* A square of a symbol for a key. */
  function rockSwatch(defs, fills, symbol, x, y, w, h, scale) {
    var paths = [svgEl('rect', { x: x, y: y, width: w, height: h,
      fill: symbol.rock ? C.lithologyPattern(symbol.rock).ground : '#FFFFFF' })];
    var key = symbol.rock || symbol.state;
    if (C.lithologyPattern(key).marks.length) {
      paths.push(svgEl('rect', { x: x, y: y, width: w, height: h, fill: fills(key, scale || 1, [x, y]) }));
    }
    paths.push(svgEl('rect', { x: x, y: y, width: w, height: h, fill: 'none', stroke: '#1D2629',
      'stroke-width': 0.7 }));
    return svgEl('g', null, paths);
  }

  /* The symbols in a set of bands, each once: the rocks in their order, then
   * what has happened to them. As [{ rock } or { state }, label]. */
  function symbolsUsed(bands) {
    var used = [];
    bands.forEach(function (band) {
      if (!used.some(function (one) { return one[0].rock === band.symbol.rock; })) {
        used.push([{ rock: band.symbol.rock }, C.lithologyPattern(band.symbol.rock).label]);
      }
    });
    ['weathered', 'fractured'].forEach(function (state) {
      if (bands.some(function (band) { return band.symbol[state]; })) {
        used.push([{ state: state }, C.lithologyPattern(state).label]);
      }
    });
    return used;
  }
