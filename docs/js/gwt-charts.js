/* gwt-charts.js - every figure the toolkit draws, as inline SVG.
 *
 * No plotting library: the figures are small, specific and need to match the
 * matplotlib originals that go into the .docx reports, so they are drawn
 * directly. Each function returns an <svg> element that can be shown on the
 * page and rasterised to PNG for a report by toPng().
 *
 * Colour is taken from the stylesheet's tokens at draw time and written into
 * the SVG as literal values, so a figure exports correctly and a theme change
 * simply redraws. Field data is always the blue and a fitted model always the
 * orange, and the two are additionally separated by mark type, so the pair
 * never depends on hue alone.
 */
(function (global) {
  'use strict';

  /** @type {GWTNamespace} */
  var GWT = global.GWT || (global.GWT = {});
  var S = GWT.support;
  var C = GWT.core;
  var svgEl = S.svgEl, el = S.el;

  var NS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------ palette */

  /* A figure bound for a .docx is painted for paper, not for the screen it
   * was built on.
   *
   * Every chart takes its colours from the live CSS tokens at the moment it
   * is constructed, and the app's default theme is dark, so a client opening
   * a report got maps, sections and borehole drawings rasterised white on
   * black. The fallbacks below are the stylesheet's own light values, so a
   * chart built while this flag is set is a chart built for print, whatever
   * the reader of the app is looking at. Set it around the figure building,
   * not around the rasterising: the colours are already in the SVG by then.
   *
   * It is a count, not a switch. Each build turns it on and off again in its
   * own `finally`, and builds overlap - two report cards clicked one after
   * the other run at once - so a switch was turned off by whichever build
   * finished first while the other was still drawing, and that one's
   * remaining figures went into its document on the dark ground. The print
   * palette holds until the last build that asked for it is done. */
  var printDepth = 0;

  function usePrintPalette(on) {
    printDepth = on ? printDepth + 1 : Math.max(0, printDepth - 1);
  }

  function token(name, fallback) {
    if (printDepth > 0) return fallback;
    if (typeof getComputedStyle === 'undefined') return fallback;
    var value = getComputedStyle(document.documentElement)
      .getPropertyValue('--' + name);
    return (value || '').trim() || fallback;
  }

  /* The palette a map of boundaries is drawn with.
   *
   * Such a map is read against paper: its land, its sea and its unit
   * colours are light fills, the same on screen as in the report, and they
   * do not change with the theme. Drawn with the dark theme's ink and
   * surface round them, it was a light slab cut into a dark card, with its
   * place names in pale ink and a dark halo on a pale ground. So in the
   * dark theme the whole map is painted as the report paints it, with the
   * print palette, and the page lays it on the card as a sheet of paper
   * (svg.sheet-paper in gwt.css). In the light theme, and in a report, it
   * is the palette every other figure has. */
  function paperPalette() {
    var live = palette();
    if (printDepth > 0 || !(relativeLuminance(live.surface) < 0.5)) return live;
    printDepth += 1;
    try {
      return palette();
    } finally {
      printDepth -= 1;
    }
  }

  var CAT_FALLBACK = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100',
    '#e87ba4', '#008300', '#4a3aa7', '#e34948'];
  var SEQ_FALLBACK = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5',
    '#256abf', '#184f95', '#0d366b'];

  function palette() {
    return {
      surface: token('viz-surface', '#FFFFFF'),
      grid: token('viz-grid', '#e1e0d9'),
      axis: token('viz-axis', '#c3c2b7'),
      muted: token('viz-muted', '#898781'),
      ink: token('ink', '#152220'),
      inkSoft: token('ink-soft', '#4A5B56'),
      accent: token('accent', '#155D92'),
      accentSoft: token('accent-soft', '#86b6ef'),
      secondary: token('secondary', '#C15A2A'),
      neutral: token('neutral', '#4D4D4D'),
      /* The fallbacks are the stylesheet's own values, one per slot. A single
       * fallback for the whole family collapsed every series to one colour
       * anywhere the tokens could not be read - which is exactly where a
       * figure is rasterised for a report. */
      cat: CAT_FALLBACK.map(function (fallback, i) {
        return token('cat-' + (i + 1), fallback);
      }),
      seq: SEQ_FALLBACK.map(function (fallback, i) {
        return token('seq-' + (i + 1), fallback);
      }),
      good: token('status-good', '#0ca30c'),
      warning: token('status-warning', '#fab219'),
      serious: token('status-serious', '#ec835a'),
      critical: token('status-critical', '#d03b3b'),
    };
  }

  /* ------------------------------------------------------- text geometry
   *
   * There is no way to measure text before it is in the document, and the
   * figures are built detached so they can be rasterised without ever being
   * shown. These two functions are the estimate everything else lays out
   * against: they are deliberately a little generous, because a label with a
   * few spare pixels reads fine and a label three pixels too wide is clipped.
   */
  function textWidth(text, size) {
    var s = String(text === null || text === undefined ? '' : text);
    var w = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      /* i/l/j/t/f/r and punctuation are narrow; capitals, digits and m/w are
       * wide, and a per cent sign, a dash and an arrow the widest */
      if ('iljt.,:;\'`|!'.indexOf(s[i]) >= 0) w += 0.30;
      else if ('fr()[]{}/\\ '.indexOf(s[i]) >= 0) w += 0.38;
      else if ('%\u2014\u2192'.indexOf(s[i]) >= 0) w += 1;
      else if ('mwMW@'.indexOf(s[i]) >= 0) w += 0.90;
      else if (s[i] === '\u03A9') w += 0.75;
      else if (c >= 65 && c <= 90) w += 0.68;
      else if ((c >= 48 && c <= 57) || '+=<>\u00D7\u00B1'.indexOf(s[i]) >= 0) w += 0.65;
      else w += 0.545;
    }
    return w * (size || 10);
  }

  /* Break `text` into lines no wider than `maxWidth`. Words longer than the
   * line are broken rather than allowed to run past the edge. */
  function wrapText(text, maxWidth, size) {
    var words = String(text === null || text === undefined ? '' : text)
      .split(/\s+/).filter(Boolean);
    var lines = [], line = '';
    function flush() { if (line) { lines.push(line); line = ''; } }
    words.forEach(function (word) {
      var candidate = line ? line + ' ' + word : word;
      if (textWidth(candidate, size) <= maxWidth) { line = candidate; return; }
      flush();
      while (textWidth(word, size) > maxWidth && word.length > 1) {
        var cut = word.length;
        while (cut > 1 && textWidth(word.slice(0, cut) + '-', size) > maxWidth) cut -= 1;
        lines.push(word.slice(0, cut) + '-');
        word = word.slice(cut);
      }
      line = word;
    });
    flush();
    return lines.length ? lines : [''];
  }

  /* One line, shortened with an ellipsis only when it genuinely will not fit.
   * Nothing in these figures truncates mid-word without saying so. */
  function ellipsise(text, maxWidth, size) {
    var s = String(text === null || text === undefined ? '' : text);
    if (textWidth(s, size) <= maxWidth) return s;
    var cut = s.length;
    while (cut > 1 && textWidth(s.slice(0, cut) + '…', size) > maxWidth) cut -= 1;
    return s.slice(0, cut).replace(/[\s,;:.-]+$/, '') + '…';
  }

  /* Place labels against their anchors without letting any two collide, and
   * without letting any escape the drawing. Labels are sorted by anchor,
   * pushed down until they clear the one above, then pulled back up from the
   * bottom so the last one stays inside `yMax`. Returns {y, entry} pairs in
   * anchor order. This is the same algorithm the matplotlib drawing uses, so
   * the browser figure and the report figure lay their callouts out alike. */
  function stackLabels(entries, minGap, yMin, yMax) {
    var placed = entries.slice().sort(function (a, b) { return a.anchor - b.anchor; })
      .map(function (entry) { return { y: entry.anchor, entry: entry }; });
    var level = yMin;
    placed.forEach(function (item) {
      item.y = Math.max(item.y, level);
      level = item.y + minGap;
    });
    var limit = yMax;
    for (var i = placed.length - 1; i >= 0; i--) {
      if (placed[i].y > limit) placed[i].y = limit;
      limit = placed[i].y - minGap;
    }
    return placed;
  }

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

  /* --------------------------------------------------------------- frame */

  /* On the page a figure is set in the app's own face, the stylesheet's
   * --font, and it is laid out by the widths of that face. A picture for a
   * report and a figure saved as a file take the face with them. Where the
   * export cannot read it they go out in the machine's (EXPORT_FONT). */
  var FONT = '"Inter", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
  var EXPORT_FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

  /* A frame's title, and how much wider it is than textWidth() thinks.
   *
   * textWidth models the regular weight and a title is drawn at weight 600.
   * Measured against the browser over the titles these figures actually
   * carry, the semi-bold line runs a fifth to a quarter past the estimate, so
   * a title wrapped against the plain estimate still ran off the page. A
   * title measured at this multiple wraps early rather than late, which costs
   * a line of white space and never loses a word. */
  var TITLE_SIZE = 13;
  var TITLE_BOLD_WIDTH = 1.25;

  /* A plot frame with linear or logarithmic scales. Returns the <svg>, the
   * plotting group and the x/y mapping functions the callers draw into. */
  function frame(spec) {
    var p = palette();
    var width = spec.width || 720;
    var height = spec.height || 420;
    var margin = Object.assign({ top: 30, right: 22, bottom: 52, left: 66 },
      spec.margin || {});
    var plotW = width - margin.left - margin.right;
    var plotH = height - margin.top - margin.bottom;

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height,
      width: '100%', xmlns: NS, 'font-family': FONT,
      role: 'img', 'aria-label': spec.title || 'figure',
    });
    svg.appendChild(svgEl('rect', {
      x: 0, y: 0, width: width, height: height, fill: p.surface,
    }));

    var xLog = spec.xLog, yLog = spec.yLog;
    var xd = spec.xDomain, yd = spec.yDomain;
    function fx(v) {
      var a = xLog ? Math.log(v) : v;
      var lo = xLog ? Math.log(xd[0]) : xd[0], hi = xLog ? Math.log(xd[1]) : xd[1];
      return margin.left + (hi === lo ? 0 : (a - lo) / (hi - lo)) * plotW;
    }
    function fy(v) {
      var a = yLog ? Math.log(v) : v;
      var lo = yLog ? Math.log(yd[0]) : yd[0], hi = yLog ? Math.log(yd[1]) : yd[1];
      var t = hi === lo ? 0 : (a - lo) / (hi - lo);
      return spec.yDown ? margin.top + t * plotH : margin.top + (1 - t) * plotH;
    }

    var grid = svgEl('g', { 'aria-hidden': 'true' });
    svg.appendChild(grid);

    var xTicks = spec.xTicks || (xLog ? logAxisTicks(xd) : linTicks(xd, 6));
    var yTicks = spec.yTicks || (yLog ? logAxisTicks(yd) : linTicks(yd, 6));

    /* log paper is ruled at every whole step of the decade, lightly */
    if (spec.minorGrid) {
      if (xLog) {
        decadeSteps(xd).forEach(function (v) {
          grid.appendChild(svgEl('line', {
            x1: fx(v), y1: margin.top, x2: fx(v), y2: margin.top + plotH,
            stroke: p.grid, 'stroke-width': 0.7, 'stroke-opacity': 0.5,
          }));
        });
      }
      if (yLog) {
        decadeSteps(yd).forEach(function (v) {
          grid.appendChild(svgEl('line', {
            x1: margin.left, y1: fy(v), x2: margin.left + plotW, y2: fy(v),
            stroke: p.grid, 'stroke-width': 0.7, 'stroke-opacity': 0.5,
          }));
        });
      }
    }

    /* what a number stands for is written on it for the checks of
     * tests/webapp/figures.mjs */
    xTicks.forEach(function (t) {
      var value = t.value === undefined ? t : t.value, x = fx(value);
      if (!isFinite(x)) return;
      /* A figure whose fill carries the reading rules its own grid off: the
       * geoelectric section and the layer pseudo-section call ax.grid(False)
       * in the Python because a rule across a coloured layer column reads as
       * a layer boundary, and the one thing a section may not do is invent a
       * boundary. The tick numbers stay either way. */
      if (spec.grid !== false) {
        grid.appendChild(svgEl('line', {
          x1: x, y1: margin.top, x2: x, y2: margin.top + plotH,
          stroke: p.grid, 'stroke-width': 1,
        }));
      }
      /* a tick label centred on the last tick hangs off the right edge of the
       * viewBox; the outermost ones are anchored inwards instead */
      var label = tickLabel(t);
      var half = textWidth(label, 11) / 2;
      var anchor = 'middle';
      if (x + half > width - 3) anchor = 'end';
      else if (x - half < 3) anchor = 'start';
      grid.appendChild(svgEl('text', {
        x: anchor === 'end' ? Math.min(x + half, width - 3)
          : (anchor === 'start' ? Math.max(x - half, 3) : x),
        y: margin.top + plotH + 17, 'text-anchor': anchor,
        'font-size': 11, fill: p.muted, 'data-tick': 'x ' + value, text: label,
      }));
    });
    yTicks.forEach(function (t) {
      var value = t.value === undefined ? t : t.value, y = fy(value);
      if (!isFinite(y)) return;
      if (spec.grid !== false) {
        grid.appendChild(svgEl('line', {
          x1: margin.left, y1: y, x2: margin.left + plotW, y2: y,
          stroke: p.grid, 'stroke-width': 1,
        }));
      }
      grid.appendChild(svgEl('text', {
        x: margin.left - 8, y: y + 4, 'text-anchor': 'end',
        'font-size': 11, fill: p.muted, 'data-tick': 'y ' + value, text: tickLabel(t),
      }));
    });

    /* baseline and left axis only - a full box adds ink without meaning */
    svg.appendChild(svgEl('line', {
      x1: margin.left, y1: margin.top + plotH, x2: margin.left + plotW,
      y2: margin.top + plotH, stroke: p.axis, 'stroke-width': 1,
    }));
    svg.appendChild(svgEl('line', {
      x1: margin.left, y1: margin.top, x2: margin.left, y2: margin.top + plotH,
      stroke: p.axis, 'stroke-width': 1,
    }));

    if (spec.title) {
      /* A title wider than the figure is cut off at the edge of the viewBox,
       * and what is cut off is the end of the sentence. The geoelectric
       * section builds its title out of the survey and carries the caveat on
       * the tail of it - "(soundings up to 65 m off the line)" - so the
       * browser printed a section that claimed to be along a line and
       * silently dropped the words saying it was not. matplotlib grows the
       * figure until the whole title fits; a viewBox cannot grow, so a caller
       * whose title comes from the data passes titleWidth and the title wraps
       * onto as many lines as it needs. The caller leaves room for them: this
       * draws from y=18 down, into the top margin it was given. */
      var titleLines = spec.titleWidth
        ? wrapText(spec.title, spec.titleWidth, TITLE_SIZE * TITLE_BOLD_WIDTH)
        : [spec.title];
      titleLines.forEach(function (line, i) {
        svg.appendChild(svgEl('text', {
          x: margin.left, y: 18 + i * 16, 'font-size': TITLE_SIZE,
          'font-weight': 600, fill: p.ink, text: line,
        }));
      });
    }
    if (spec.xLabel) {
      svg.appendChild(svgEl('text', {
        x: margin.left + plotW / 2, y: height - (spec.footer || 0) - 10,
        'text-anchor': 'middle',
        'font-size': 11.5, fill: p.inkSoft, text: spec.xLabel,
      }));
    }
    if (spec.yLabel) {
      svg.appendChild(svgEl('text', {
        x: 14, y: margin.top + plotH / 2, 'font-size': 11.5, fill: p.inkSoft,
        'text-anchor': 'middle', transform: 'rotate(-90 14 ' +
          (margin.top + plotH / 2) + ')', text: spec.yLabel,
      }));
    }

    /* its place is written on it for the checks of tests/webapp/figures.mjs */
    var plot = svgEl('g', { 'data-plot': [margin.left, margin.top, plotW, plotH].join(' ') });
    svg.appendChild(plot);
    return {
      svg: svg, plot: plot, fx: fx, fy: fy, palette: p,
      width: width, height: height, margin: margin, plotW: plotW, plotH: plotH,
    };
  }

  /* The label of a tick, or its number to six figures, as Python's :g writes
   * one. Rounded to three decimals, 0, 0.0005, 0.001 and 0.0015 were labelled
   * 0, 0.001, 0.001 and 0.002. */
  function tickLabel(t) {
    if (t.label !== undefined) return t.label;
    var v = t.value === undefined ? t : t.value;
    if (v === 0) return '0';
    return Math.abs(v) >= 10000 ? C.plainNumber(v) : C.formatG(v);
  }

  function linTicks(domain, count) {
    var lo = domain[0], hi = domain[1];
    if (!(hi > lo)) return [lo];
    var raw = (hi - lo) / (count || 6);
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var norm = raw / mag;
    var step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    var ticks = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
      ticks.push(Math.round(v / step) * step);
    }
    return ticks;
  }

  /* An axis number written out in full, with the thousands marked: 0.1, 2.5
   * and 1,000, as plain_number writes them on the Python's axes. */
  function plainTick(v) {
    return { value: v, label: C.plainNumber(v) };
  }

  function plainLinTicks(domain, count) {
    return linTicks(domain, count).map(function (v) { return plainTick(v); });
  }

  /* The numbers of a log axis: 1, 2 and 5 in each decade, or round ones where
   * those are too few to read a scale from. rule_log_axis in plotting.py. */
  function logAxisTicks(domain, most, least) {
    return C.scaleTicks(Math.max(domain[0], 1e-12), domain[1], most, least).map(function (v) { return plainTick(v); });
  }

  /* Every whole step of each decade inside a domain: 2, 3, 4 ... 9, 20, 30. */
  function decadeSteps(domain) {
    var steps = [], lo = Math.max(domain[0], 1e-12);
    for (var e = Math.floor(Math.log(lo) / Math.LN10); Math.pow(10, e) <= domain[1]; e++) {
      for (var m = 1; m < 10; m++) {
        var v = m * Math.pow(10, e);
        if (v >= lo && v <= domain[1]) steps.push(v);
      }
    }
    return steps;
  }

  function padDomain(values, logScale, pad) {
    var xs = values.filter(function (v) {
      return typeof v === 'number' && isFinite(v) && (!logScale || v > 0);
    });
    if (!xs.length) return logScale ? [1, 10] : [0, 1];
    var lo = Math.min.apply(null, xs), hi = Math.max.apply(null, xs);
    var f = pad === undefined ? 0.06 : pad;
    if (logScale) {
      var span = Math.log(hi / lo) || Math.LN10;
      return [lo * Math.exp(-span * f), hi * Math.exp(span * f)];
    }
    if (hi === lo) { var d = Math.abs(hi) * 0.1 || 1; return [lo - d, hi + d]; }
    var range = hi - lo;
    return [lo - range * f, hi + range * f];
  }

  function polyline(points, attrs) {
    return svgEl('path', Object.assign({
      d: points.map(function (pt, i) {
        return (i ? 'L' : 'M') + pt[0].toFixed(2) + ' ' + pt[1].toFixed(2);
      }).join(' '),
      fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
    }, attrs));
  }

  /* Marks carry a 2px surface ring so overlapping points stay countable. */
  function marker(x, y, kind, colour, ring, size) {
    var r = size || 4.5;
    if (kind === 'square') {
      return svgEl('rect', {
        x: x - r, y: y - r, width: 2 * r, height: 2 * r, fill: colour,
        stroke: ring, 'stroke-width': 1.6, rx: 1,
      });
    }
    if (kind === 'triangle') {
      return svgEl('path', {
        d: 'M' + x + ' ' + (y - r * 1.2) + 'L' + (x + r * 1.1) + ' ' + (y + r * 0.8) +
           'L' + (x - r * 1.1) + ' ' + (y + r * 0.8) + 'Z',
        fill: colour, stroke: ring, 'stroke-width': 1.6, 'stroke-linejoin': 'round',
      });
    }
    if (kind === 'down') {
      return svgEl('path', {
        d: 'M' + x + ' ' + (y + r * 1.2) + 'L' + (x + r * 1.1) + ' ' + (y - r * 0.8) +
           'L' + (x - r * 1.1) + ' ' + (y - r * 0.8) + 'Z',
        fill: colour, stroke: ring, 'stroke-width': 1.6, 'stroke-linejoin': 'round',
      });
    }
    if (kind === 'diamond') {
      return svgEl('path', {
        d: 'M' + x + ' ' + (y - r * 1.25) + 'L' + (x + r * 1.15) + ' ' + y +
           'L' + x + ' ' + (y + r * 1.25) + 'L' + (x - r * 1.15) + ' ' + y + 'Z',
        fill: colour, stroke: ring, 'stroke-width': 1.6, 'stroke-linejoin': 'round',
      });
    }
    if (kind === 'star') {
      /* five points, outer radius r * 1.5, inner radius r * 0.6 */
      var d = '', k;
      for (k = 0; k < 10; k++) {
        var radius = (k % 2 === 0) ? r * 1.5 : r * 0.6;
        var angle = -Math.PI / 2 + k * Math.PI / 5;
        d += (k === 0 ? 'M' : 'L') + (x + radius * Math.cos(angle)).toFixed(2) + ' ' +
          (y + radius * Math.sin(angle)).toFixed(2);
      }
      return svgEl('path', {
        d: d + 'Z', fill: colour, stroke: ring, 'stroke-width': 1.6,
        'stroke-linejoin': 'round',
      });
    }
    return svgEl('circle', {
      cx: x, cy: y, r: r, fill: colour, stroke: ring, 'stroke-width': 1.6,
    });
  }

  /* ------------------------------------------- a figure with its key below
   *
   * A legend inside the axes is drawn over whatever is under it, and with a
   * full record there is no empty corner to put it in. These figures carry
   * the key under the axis label instead, where key_below puts it in the
   * Python, and the figure is made taller by what the key needs.
   */

  /* A figure is scaled to the card it sits in, so on a phone a figure drawn
   * 640 wide was shown at half its size and its 11 px numbers at 6. Where
   * the window is narrow the figure is drawn narrow, and its text keeps its
   * size. A figure for a report is drawn `paper` wide whatever the window:
   * at 15 cm on the page, 620 px puts 11 px lettering at 7.5 points. */
  function figureWidth(wide, paper) {
    if (printDepth > 0 || typeof window === 'undefined') return paper || wide;
    var room = window.innerWidth || wide;
    return room < 700 ? Math.max(380, Math.min(wide, room + 20)) : wide;
  }

  /* The mark, the gap after it and the gap between columns, in px. */
  var KEY = { mark: 24, gap: 7, column: 18, line: 14, size: 11 };

  /* The entries of a key in as many columns as `room` takes, up to `most`,
   * filled down each column as matplotlib fills its legends. An entry wider
   * than the figure wraps rather than running off it. */
  function keyLayout(entries, room, most) {
    if (!entries.length) return { cells: [], width: 0, height: 0 };
    var best = null;
    for (var n = Math.min(most || 4, entries.length); n >= 1 && !best; n--) {
      var rows = Math.ceil(entries.length / n), widths = [];
      entries.forEach(function (entry, i) {
        var col = Math.floor(i / rows);
        widths[col] = Math.max(widths[col] || 0,
          KEY.mark + KEY.gap + textWidth(entry.label, KEY.size) * 1.03);
      });
      var total = widths.reduce(function (a, w) { return a + w; }, 0) +
        KEY.column * (widths.length - 1);
      if (total <= room || n === 1) best = { rows: rows, widths: widths, total: total };
    }
    var lines = entries.map(function (entry) {
      return best.total <= room ? [entry.label]
        : wrapText(entry.label, room - KEY.mark - KEY.gap, KEY.size);
    });
    var tops = [], y = 0;
    for (var r = 0; r < best.rows; r++) {
      tops[r] = y;
      var tallest = 1;
      lines.forEach(function (l, i) { if (i % best.rows === r) tallest = Math.max(tallest, l.length); });
      y += tallest * KEY.line + 4;
    }
    return {
      width: Math.min(best.total, room), height: y,
      cells: entries.map(function (entry, i) {
        var col = Math.floor(i / best.rows);
        return {
          entry: entry, lines: lines[i], y: tops[i % best.rows],
          x: best.widths.slice(0, col).reduce(function (a, w) { return a + w + KEY.column; }, 0),
        };
      }),
    };
  }

  /* One mark of a key: a line, a marker, a marker on its line, or a hatched
   * swatch, as the thing it stands for is drawn. */
  function keyMark(g, x, y, entry, p) {
    var mid = x + KEY.mark / 2;
    if (entry.kind === 'band') {
      g.appendChild(svgEl('rect', {
        x: x, y: y - 6, width: KEY.mark, height: 11, fill: entry.colour, 'fill-opacity': 0.08,
        stroke: entry.colour, 'stroke-opacity': 0.4, 'stroke-width': 0.8,
      }));
      g.appendChild(hatching(x, y - 6, KEY.mark, 11, entry.lean, entry.colour, 5));
      return;
    }
    if (entry.kind === 'line' || entry.line) {
      g.appendChild(svgEl('line', {
        x1: x, y1: y, x2: x + KEY.mark, y2: y, stroke: entry.colour,
        'stroke-width': entry.weight || 2, 'stroke-dasharray': entry.dash || null,
      }));
    }
    if (entry.kind === 'line') return;
    if (entry.kind === 'tick') {
      g.appendChild(svgEl('line', { x1: mid, y1: y - 5, x2: mid, y2: y + 5, stroke: entry.colour,
        'stroke-width': 1.6 }));
      return;
    }
    if (entry.kind === 'shade') {
      g.appendChild(svgEl('rect', { x: x, y: y - 6, width: KEY.mark, height: 11, fill: entry.colour,
        'fill-opacity': 0.14 }));
      return;
    }
    if (entry.kind === 'hollow' || entry.hollow) {
      g.appendChild(marker(mid, y, entry.kind === 'hollow' ? 'circle' : entry.kind,
        p.surface, entry.colour, 3.6));
    } else {
      g.appendChild(marker(mid, y, entry.kind, entry.colour, p.surface, 3.8));
    }
  }

  /* Lines at 45 degrees over a rectangle and clipped to it, drawn as one
   * path rather than as a pattern fill, whose id every figure on the page
   * would have to keep apart. */
  function hatching(x, y, w, h, lean, colour, step) {
    var d = '', gap = step || 9;
    for (var c = gap / 2; c < w + h; c += gap) {
      var from = Math.max(0, c - h), to = Math.min(w, c);
      if (lean === 'back') {
        d += 'M' + (x + from).toFixed(1) + ' ' + (y + h - (c - from)).toFixed(1) +
          'L' + (x + to).toFixed(1) + ' ' + (y + h - (c - to)).toFixed(1);
      } else {
        d += 'M' + (x + from).toFixed(1) + ' ' + (y + c - from).toFixed(1) +
          'L' + (x + to).toFixed(1) + ' ' + (y + c - to).toFixed(1);
      }
    }
    return svgEl('path', { d: d || 'M0 0', fill: 'none', stroke: colour,
      'stroke-width': 0.9, 'stroke-opacity': 0.3 });
  }

  /* frame(), with the title and a line of results wrapped above the plot and
   * the key (`spec.key`) and any warnings (`spec.notes`) under the axes. The
   * height given is the figure's without them. */
  function keyedFrame(spec) {
    var width = spec.width || 640;
    var margin = Object.assign({ top: 30, right: 22, bottom: 50, left: 62 }, spec.margin || {});
    /* 0.0025 and 10,000 reached the label beside them, which ends at 17 px */
    var yTicks = spec.yTicks || (spec.yLog ? logAxisTicks(spec.yDomain) : linTicks(spec.yDomain, 6));
    margin.left = Math.max.apply(null, [margin.left].concat(yTicks.map(function (t) {
      return 30 + textWidth(tickLabel(t), 11);
    })));
    var room = width - margin.left - margin.right;
    var titleLines = wrapText(spec.title, room, TITLE_SIZE * TITLE_BOLD_WIDTH).length;
    var results = spec.subtitle ? wrapText(spec.subtitle, room, 11.5) : [];
    var above = (titleLines - 1) * 16 + results.length * 15;
    var layout = keyLayout(spec.key || [], width - 24, spec.keyColumns);
    var left = Math.max(12, Math.min(margin.left, width - 12 - layout.width));
    var notes = (spec.notes || []).reduce(function (lines, note) {
      return lines.concat(wrapText(note, width - left - 12, 11));
    }, []);
    var footer = layout.height + (notes.length ? notes.length * KEY.line + 5 : 0) + 8;
    var f = frame(Object.assign({}, spec, {
      width: width, height: (spec.height || 380) + above + footer, footer: footer,
      margin: Object.assign({}, margin, { top: margin.top + above, bottom: margin.bottom + footer }),
      titleWidth: room, minorGrid: true,
    }));
    results.forEach(function (line, i) {
      f.svg.appendChild(svgEl('text', { x: margin.left, y: 18 + titleLines * 16 + i * 15,
        'font-size': 11.5, fill: f.palette.inkSoft, text: line }));
    });
    var y = f.height - footer + 14;
    notes.forEach(function (line) {
      f.svg.appendChild(svgEl('text', { x: left, y: y, 'font-size': 11,
        fill: f.palette.critical, text: line }));
      y += KEY.line;
    });
    if (notes.length) y += 5;
    var g = svgEl('g', { 'data-key': '1' });
    layout.cells.forEach(function (cell) {
      keyMark(g, left + cell.x, y + cell.y - 4, cell.entry, f.palette);
      cell.lines.forEach(function (line, i) {
        g.appendChild(svgEl('text', { x: left + cell.x + KEY.mark + KEY.gap,
          y: y + cell.y + i * KEY.line, 'font-size': KEY.size, fill: f.palette.inkSoft, text: line }));
      });
    });
    f.svg.appendChild(g);
    return f;
  }

  /* The part of the segment from `a` to `b` (px pairs) inside the plot, or
   * null when none of it is: a fitted line has no end of its own, and drawn
   * from one edge of the axis to the other it ran through the title. */
  function clipSegment(f, a, b) {
    var from = 0, to = 1, dx = b[0] - a[0], dy = b[1] - a[1];
    var edges = [[-dx, a[0] - f.margin.left], [dx, f.margin.left + f.plotW - a[0]],
      [-dy, a[1] - f.margin.top], [dy, f.margin.top + f.plotH - a[1]]];
    for (var i = 0; i < 4; i++) {
      var rate = edges[i][0], room = edges[i][1];
      if (rate === 0) { if (room < 0) return null; continue; }
      if (rate < 0) from = Math.max(from, room / rate);
      else to = Math.min(to, room / rate);
    }
    if (from > to) return null;
    return [[a[0] + from * dx, a[1] + from * dy], [a[0] + to * dx, a[1] + to * dy]];
  }

  /* A line across the plot, clipped to it. */
  function clippedLine(f, a, b, attrs) {
    var cut = clipSegment(f, a, b);
    if (cut) f.plot.appendChild(polyline(cut, attrs));
  }

  /* Crosshair and tooltip. An SVG chart on a page is interactive by default;
   * only the static exports skip it. */
  function addHover(f, series, options) {
    var opts = options || {};
    var p = f.palette;
    var layer = svgEl('g', { 'pointer-events': 'none', opacity: 0 });
    var vline = svgEl('line', {
      y1: f.margin.top, y2: f.margin.top + f.plotH, stroke: p.axis,
      'stroke-width': 1, 'stroke-dasharray': '3 3',
    });
    var dot = svgEl('circle', { r: 5, fill: 'none', stroke: p.ink, 'stroke-width': 2 });
    var box = svgEl('rect', {
      rx: 4, fill: p.surface, stroke: p.axis, 'stroke-width': 1, 'fill-opacity': 0.97,
    });
    var text1 = svgEl('text', { 'font-size': 11.5, 'font-weight': 600, fill: p.ink });
    var text2 = svgEl('text', { 'font-size': 11, fill: p.inkSoft });
    layer.appendChild(vline); layer.appendChild(dot);
    layer.appendChild(box); layer.appendChild(text1); layer.appendChild(text2);
    f.svg.appendChild(layer);

    var hit = svgEl('rect', {
      x: f.margin.left, y: f.margin.top, width: f.plotW, height: f.plotH,
      fill: 'transparent',
    });
    f.svg.appendChild(hit);

    function move(event) {
      var pt = f.svg.createSVGPoint();
      pt.x = event.clientX; pt.y = event.clientY;
      var local = pt.matrixTransform(f.svg.getScreenCTM().inverse());
      var best = /** @type {{d: number, point: any, series: any}|null} */ (null);
      series.forEach(function (s) {
        s.points.forEach(function (point) {
          var d = Math.abs(point.px - local.x);
          if (!best || d < best.d) best = { d: d, point: point, series: s };
        });
      });
      if (!best || best.d > 40) { layer.setAttribute('opacity', 0); return; }
      layer.setAttribute('opacity', 1);
      vline.setAttribute('x1', best.point.px);
      vline.setAttribute('x2', best.point.px);
      dot.setAttribute('cx', best.point.px);
      dot.setAttribute('cy', best.point.py);
      text1.textContent = best.series.label;
      text2.textContent = (opts.format || defaultFormat)(best.point, best.series);
      var w = Math.max(text1.textContent.length, text2.textContent.length) * 6.3 + 18;
      var bx = Math.min(best.point.px + 12, f.margin.left + f.plotW - w);
      var by = Math.max(best.point.py - 38, f.margin.top + 2);
      box.setAttribute('x', bx); box.setAttribute('y', by);
      box.setAttribute('width', w); box.setAttribute('height', 36);
      text1.setAttribute('x', bx + 9); text1.setAttribute('y', by + 15);
      text2.setAttribute('x', bx + 9); text2.setAttribute('y', by + 29);
    }
    hit.addEventListener('mousemove', move);
    hit.addEventListener('mouseleave', function () { layer.setAttribute('opacity', 0); });
    /* the tooltip is decoration for export */
    layer.setAttribute('data-export', 'skip');
    hit.setAttribute('data-export', 'skip');
  }

  function defaultFormat(point) {
    return S.sig(point.x, 3) + ', ' + S.sig(point.y, 3);
  }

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
    var set = panelPlaces(steps, figures.map(function (t) { return textWidth(t, SIZE); }), SIZE * 1.2,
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
    f.plot.appendChild(reachLine(f, f.margin.left, f.margin.left + f.plotW, y));
    if (words === false) return;
    f.plot.appendChild(svgEl('text', {
      x: f.margin.left + f.plotW - 4, y: y - 3, 'text-anchor': 'end',
      'font-size': 9, fill: f.palette.critical, stroke: f.palette.surface,
      'stroke-width': 2.4, 'paint-order': 'stroke', text: 'depth of investigation',
    }));
  }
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

  /* =================================================== borehole design drawing */

  /* The class of a description and its colour, from the engine's table
   * (groundwater/design/lithology.py, C.lithologyClass): this file kept a
   * second one, and the same interval was "clay and saprolite" on the
   * drawing, "saprolite" in the report and "fresh basement" on the Depth
   * Spine. */
  function lithologyColour(description) {
    return C.lithologyClass(description).colour;
  }

  /* The borehole design sheet: the formation as the driller logged it, in
   * the usual geological symbols, the hole cut through it at the same depths
   * with the casing string, the annulus and the pump in it, the headworks on
   * the ground above, and a key of what is drawn.
   *
   * Where everything goes is worked out by the engine (C.designSheet, which
   * is groundwater/design/sheet.py step for step), as a list of shapes in
   * points. This only paints them, so the drawing on the page and the one in
   * the report are the same drawing. It is painted on paper, light in both
   * themes, as a drawing is printed.
   *
   * options: width (of the viewBox), title, header_pairs, pump_type,
   * pumping_level_m.
   */
  function boreholeDesign(design, log, options) {
    var opts = options || {};
    var p = paperPalette();
    var sheet = C.designSheet(design, log, {
      title: opts.title, header_pairs: opts.header_pairs, pump_type: opts.pump_type,
      pumping_level_m: opts.pumping_level_m, accent: p.accent,
    });
    var width = opts.width || 860;
    var scale = width / sheet.width;
    var height = Math.round(sheet.height * scale);
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS, 'font-family': FONT,
      class: SHEET_CLASS, role: 'img',
      'aria-label': (opts.title || (design.as_built ? 'As-built borehole record' : 'Borehole design')) + ': ' +
        C.formatG(design.total_depth_m) + ' m hole, ' + (design.screens || []).map(function (screen) {
        return 'screen ' + C.formatG(screen.top_m) + ' to ' + C.formatG(screen.bottom_m) + ' m';
      }).join(', '),
    });
    var defs = svgEl('defs');
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: '#FFFFFF' }));
    var page = svgEl('g', { transform: 'scale(' + (Math.round(scale * 1e5) / 1e5) + ')' });
    svg.appendChild(page);
    paintSheet(page, sheet, patternFills(defs));
    return svg;
  }

  /* The shapes of a sheet, in their order, as children of `page`. */
  function paintSheet(page, sheet, fills) {
    function outline(points, closed) {
      return 'M' + points.map(function (p) { return p[0] + ' ' + p[1]; }).join('L') + (closed ? 'Z' : '');
    }
    sheet.items.forEach(function (item) {
      if (item.shape === 'fill') {
        var d = outline(item.points, true);
        var spec = C.lithologyPattern(item.pattern);
        if (item.ground && spec.ground) page.appendChild(svgEl('path', { d: d, fill: spec.ground }));
        if (spec.marks.length) {
          page.appendChild(svgEl('path', { d: d, fill: fills(item.pattern, item.scale, item.origin),
            'data-role': item.role, 'data-pattern': item.pattern }));
        }
      } else if (item.shape === 'path') {
        page.appendChild(svgEl('path', {
          d: outline(item.points, item.closed), fill: item.fill || 'none', stroke: item.stroke,
          'stroke-width': item.stroke ? item.width : null, 'stroke-linejoin': item.stroke ? 'round' : null,
          'stroke-dasharray': item.dash ? item.dash.join(' ') : null, 'data-role': item.role,
        }));
      } else if (item.shape === 'circle') {
        page.appendChild(svgEl('circle', { cx: item.x, cy: item.y, r: item.r, fill: item.fill || 'none',
          stroke: item.stroke, 'stroke-width': item.stroke ? item.width : null }));
      } else {
        page.appendChild(svgEl('text', {
          x: item.x, y: item.y, 'font-size': item.size, fill: item.colour,
          'text-anchor': item.anchor === 'start' ? null : item.anchor,
          'font-weight': item.bold ? 700 : null, 'data-role': item.role, text: item.text,
        }));
      }
    });
  }

  /* ========================================================= costing figures */

  /* ------------------------------------------------------------ depth spine
   *
   * The whole borehole on one depth axis: the formation as it was logged, the
   * hole cut through it with its casing string, and the water levels, all
   * registered against the same ruler.
   *
   * There is one depth-to-pixel mapping and every column calls it, which is
   * what makes the alignment true rather than drawn - a screen that misses a
   * water strike cannot be rendered as though it hits one. The screened
   * intervals carry drag handles; everything else is evidence.
   *
   * The rock is filled with the symbols of the borehole design sheet and
   * every word stands in a column of its own beside what it names, with a
   * line to it. The words used to be written over the drawing, white on the
   * annulus and across the wall of the hole.
   */
  function depthSpine(view, options) {
    var opts = options || {};
    var p = palette();
    var section = view.section;
    var total = section.totalDepth;
    var width = 1000, height = opts.height || 760;
    /* the key is as many rows as it needs */
    var bands = (section.drawn || []).map(function (b) {
      return { top_m: b.top, bottom_m: Math.min(b.base, total), symbol: b };
    }).filter(function (b) { return b.bottom_m > b.top_m; });
    var key = symbolsUsed(bands);
    var keyRows = Math.ceil(key.length / 6);
    /* A level or an intake below the bottom of the hole has no place in the
     * column. It is written under it, and the key moves down to make room:
     * left out, it was a column that said "none recorded". */
    var levels = section.levels || {};
    var pumpedName = levels.stabilised ? 'pumping level ' : 'deepest level ';
    var deeper = [
      { at: levels.restLevel, says: 'at rest (SWL) ', places: 2, colour: p.accent },
      { at: levels.pumpingLevel, says: pumpedName, places: 2, colour: p.secondary },
      { at: levels.pumpIntake, says: 'pump intake ', colour: p.ink },
    ].filter(function (level) { return level.at > total; })
      .sort(function (a, b) { return a.at - b.at; });
    var deeperRoom = deeper.length * 14;
    var top = 78, bottom = height - 40 - keyRows * 20 - deeperRoom;
    var perMetre = (bottom - top) / total;
    function fy(d) { return top + Math.min(Math.max(d, 0), total) * perMetre; }

    /* An image's contents are hidden from assistive technology, and the
     * screen handles below are sliders the keyboard moves: the editable
     * spine is a group, so that they can be found. What data-edge names, a
     * screen or a handle of one, is what the page takes hold of. */
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS,
      'font-family': FONT, role: opts.readOnly ? 'img' : 'group',
      'aria-label': 'The borehole on one depth axis',
    });
    var defs = svgEl('defs');
    var fills = patternFills(defs);
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: p.surface }));

    var INK = '#1D2629', SIZE = 11.5;
    var rockX0 = 58, rockX1 = 142, wordsX = 154, wordsW = 158;
    var gutterX = 400, cx = 524, hole = 60, casing = 34, wall = 6, strip = 30;
    var inner = casing - wall;
    var callX = 646, callW = 156;
    var tankX0 = 826, tankX1 = 868, levelX = 882, levelW = 112;

    function add(tag, attrs) { var node = svgEl(tag, attrs); svg.appendChild(node); return node; }
    /* words, with the page's colour round them so that no line behind runs
     * through them */
    function words(x, y, text, colour, more) {
      return add('text', Object.assign({
        x: x, y: y, 'font-size': SIZE, fill: colour || p.ink, stroke: p.surface, 'stroke-width': 3,
        'stroke-linejoin': 'round', 'paint-order': 'stroke', 'pointer-events': 'none', text: text,
      }, more || {}));
    }
    function head(x, text, anchor) {
      words(x, 24, text, p.inkSoft, { 'font-weight': 600, 'text-anchor': anchor || 'start' });
    }
    head(16, 'Depth and formation');
    head(cx, 'Construction', 'middle');
    head(tankX0, 'Water levels');

    /* --- the shared ruler, carried faintly across every column --------- */
    var step = [1, 2, 5, 10, 20, 25, 50, 100].filter(function (s) { return s * perMetre >= 38; })[0] || 200;
    var minor = step / 5 * perMetre >= 6 ? step / 5 : step / 2;
    for (var d = 0; d <= total + 1e-9; d += step) {
      add('line', { x1: 50, y1: fy(d), x2: width - 10, y2: fy(d), stroke: p.grid, 'stroke-width': 0.7 });
      if (d === total || (total - d) * perMetre > 14) {
        words(36, fy(d) + 4, C.formatG(d), p.inkSoft, { 'text-anchor': 'end' });
      }
    }
    if (Math.abs(total / step - Math.round(total / step)) > 1e-9) {
      words(36, bottom + 4, C.formatG(total), p.ink, { 'text-anchor': 'end', 'font-weight': 600 });
    }
    for (var k = 0; k * minor < total - 1e-9; k++) {
      add('rect', { x: 42, y: fy(k * minor), width: 5, height: fy((k + 1) * minor) - fy(k * minor),
        fill: k % 2 ? p.surface : p.inkSoft, stroke: p.inkSoft, 'stroke-width': 0.7 });
    }
    words(47, top - 12, 'm', p.muted, { 'text-anchor': 'end' });

    /* --- the ground, and the casing standing out of it ------------------ */
    add('line', { x1: rockX0, y1: top, x2: gutterX + 16, y2: top, stroke: '#7A5B3A', 'stroke-width': 2.4 });
    add('line', { x1: cx + hole, y1: top, x2: cx + hole + strip, y2: top, stroke: '#7A5B3A', 'stroke-width': 2.4 });
    add('line', { x1: gutterX + 16, y1: top, x2: cx - hole, y2: top, stroke: '#7A5B3A', 'stroke-width': 2.4 });
    for (var g = rockX0 + 6; g < cx + hole + strip; g += 13) {
      if (Math.abs(g - cx) < hole + 4) continue;
      var tall = 5 + (g * 7 % 4);
      add('path', { d: 'M' + g + ' ' + (top - 1) + 'l-2.4 ' + -tall + 'M' + g + ' ' + (top - 1) + 'v' + (-tall - 1.4) +
        'M' + g + ' ' + (top - 1) + 'l2.6 ' + -tall, stroke: '#5F8040', 'stroke-width': 1, fill: 'none' });
    }

    /* --- the formation, from the driller's own words -------------------- */
    if (bands.length) {
      svg.appendChild(rockColumn(defs, fills, bands, straightEdge(rockX0), straightEdge(rockX1), fy,
        { scale: 1.55 }));
    } else {
      add('rect', { x: rockX0, y: top, width: rockX1 - rockX0, height: bottom - top, fill: '#E9E4D8' });
    }
    add('rect', { x: rockX0, y: top, width: rockX1 - rockX0, height: bottom - top, fill: 'none',
      stroke: p.neutral, 'stroke-width': 1 });
    var units = (section.lithology || []).filter(function (u) { return u.top < total; });
    var anchors = units.map(function (u) { return (fy(u.top) + fy(u.base)) / 2; });
    var said = C.fitBlocks(units.map(function (u) { return [[u.description || '', false]]; }),
      wordsW, 1.0, bottom - top, SIZE, 4);
    var lead = said.size * 1.17;
    var middles = C.stackBlocks(anchors, said.blocks.map(function (b) { return b.length * lead; }), 2.6, top + 2, bottom);
    units.forEach(function (unit, i) {
      if (i) add('line', { x1: rockX1, y1: fy(unit.top), x2: rockX1 + 5, y2: fy(unit.top), stroke: p.neutral });
      add('path', { d: 'M' + (rockX1 + 2) + ' ' + anchors[i] + 'L' + (wordsX - 3) + ' ' + middles[i], fill: 'none',
        stroke: p.axis, 'stroke-width': 0.8 });
      said.blocks[i].forEach(function (line, n) {
        words(wordsX, middles[i] - said.blocks[i].length * lead / 2 + said.size * 0.86 + n * lead, line[0], p.ink,
          { 'font-size': said.size });
      });
    });

    /* --- the ground the hole is cut through ----------------------------- */
    var unitScale = 1.6;
    function wallEdge(side) {
      return function (y0, y1) {
        return C.holeWall((cx + side * hole) / unitScale, side, y0 / unitScale, y1 / unitScale, top / unitScale)
          .map(function (q) { return [q[0] * unitScale, q[1] * unitScale]; });
      };
    }
    var wallLeft = wallEdge(-1), wallRight = wallEdge(1);
    function outline(points) {
      return 'M' + points.map(function (q) { return patternNumber(q[0]) + ' ' + patternNumber(q[1]); }).join('L');
    }
    if (bands.length) {
      svg.appendChild(rockColumn(defs, fills, bands, straightEdge(cx - hole - strip), wallLeft, fy, { scale: 1.55 }));
      svg.appendChild(rockColumn(defs, fills, bands, wallRight, straightEdge(cx + hole + strip), fy,
        { scale: 1.55, origin: [cx + hole, top] }));
    } else {
      add('path', { d: outline([[cx - hole - strip, top], [cx - hole - strip, bottom]]
        .concat(wallLeft(top, bottom).reverse())) + 'Z', fill: '#E9E4D8' });
      add('path', { d: outline([[cx + hole + strip, top], [cx + hole + strip, bottom]]
        .concat(wallRight(top, bottom).reverse())) + 'Z', fill: '#E9E4D8' });
    }

    /* --- the annulus, outside the casing only ---------------------------- */
    var calls = [];
    function depths(a, b) { return C.formatG(Math.round(a * 10) / 10) + '-' + C.formatG(Math.round(b * 10) / 10) + ' m'; }
    function annulus(band, pattern, label, share) {
      if (!band || band.length < 2 || band[1] <= band[0]) return;
      var y0 = fy(band[0]), y1 = fy(band[1]);
      [wallLeft(y0, y1).concat([[cx - casing, y1], [cx - casing, y0]]),
        wallRight(y0, y1).concat([[cx + casing, y1], [cx + casing, y0]])].forEach(function (region) {
        var path = outline(region) + 'Z';
        add('path', { d: path, fill: pattern ? C.lithologyPattern(pattern).ground : '#F3EFE6' });
        if (pattern) add('path', { d: path, fill: fills(pattern, 1.5, [cx, top]), 'data-pattern': pattern });
      });
      if (band[0] > 0) {
        [[cx - hole, cx - casing], [cx + casing, cx + hole]].forEach(function (x) {
          add('line', { x1: x[0], y1: y0, x2: x[1], y2: y0, stroke: INK, 'stroke-width': 0.8 });
        });
      }
      calls.push({ y: y0 + (y1 - y0) * share, x: cx + (casing + hole) / 2, colour: p.ink,
        lines: [[label + ' ' + depths(band[0], band[1]), false]] });
    }
    var annular = { 'none': [null, 'no gravel pack (formation)'],
      'formation stabiliser': ['stabiliser', 'formation stabiliser'] }[section.annularFill] ||
      ['gravel_pack', 'gravel pack'];
    annulus(section.sanitarySeal, 'grout', 'cement grout', 0.38);
    annulus(section.backfill, 'backfill', 'backfill', 0.5);
    annulus(section.gravelPack, annular[0], annular[1], 0.36);
    add('path', { d: outline(wallLeft(top, bottom).concat(wallRight(top, bottom).reverse())), fill: 'none',
      stroke: '#26343B', 'stroke-width': 1.6, 'stroke-linejoin': 'round' });

    /* --- the inside of the casing, with the water standing in it --------- */
    var rest = levels.restLevel !== undefined && levels.restLevel <= total ? levels.restLevel : null;
    var stick = 26;
    add('rect', { x: cx - inner, y: top - stick, width: inner * 2, height: bottom - top + stick, fill: '#FFFFFF' });
    if (rest !== null) {
      add('rect', { x: cx - inner, y: fy(rest), width: inner * 2, height: bottom - fy(rest), fill: '#CFE5F4' });
      add('line', { x1: cx - inner, y1: fy(rest), x2: cx + inner, y2: fy(rest), stroke: '#1F6FAE', 'stroke-width': 1.6 });
      levelMark(cx, fy(rest), '#1F6FAE', '#1F6FAE');
    }
    function levelMark(x, y, colour, fill) {
      add('path', { d: 'M' + x + ' ' + (y - 0.8) + 'l-5.2 -8.8h10.4Z', fill: fill, stroke: colour, 'stroke-width': 1.1 });
      add('path', { d: 'M' + (x - 3.6) + ' ' + (y + 3) + 'h7.2M' + (x - 1.8) + ' ' + (y + 5.6) + 'h3.6', stroke: colour,
        'stroke-width': 1.1, fill: 'none' });
    }

    /* --- the casing string: the only editable thing on the section ------- */
    function pipe(y0, y1, tint) {
      [cx - casing, cx + inner].forEach(function (x) {
        add('rect', { x: x, y: y0, width: wall, height: y1 - y0, fill: tint, stroke: '#37444A', 'stroke-width': 0.9 });
      });
    }
    pipe(top - stick, top, '#F4F6F6');
    add('rect', { x: cx - casing - 5, y: top - stick - 5, width: casing * 2 + 10, height: 7, rx: 1, fill: '#3B484E',
      stroke: INK, 'stroke-width': 0.7 });
    (section.segments || []).filter(function (s) { return s.kind !== 'screen'; }).forEach(function (seg) {
      pipe(fy(seg.top), fy(seg.base), seg.kind === 'sump' ? '#A9B4B9' : '#F4F6F6');
      if (seg.kind === 'sump') {
        calls.push({ y: (fy(seg.top) + fy(seg.base)) / 2, x: cx + casing - 2, colour: p.ink,
          lines: [['sump ' + depths(seg.top, seg.base), false]] });
      }
    });
    /* the live intervals, so the drawing keeps up with the pointer */
    var screens = opts.screens || (view.design.screens || []).map(function (s) {
      return { top: s.top, base: s.base };
    });
    screens.forEach(function (screen, index) {
      var y0 = fy(screen.top), y1 = Math.max(fy(screen.base), y0 + 1);
      add('rect', { x: cx - casing, y: y0, width: casing * 2, height: y1 - y0,
        fill: rest !== null && screen.base > rest ? '#CFE5F4' : '#FFFFFF' });
      pipe(y0, y1, '#BFD8EA');
      var n = Math.floor((y1 - y0 - 2) / 5);
      for (var j = 0; j < n; j++) {
        var ys = y0 + (y1 - y0 - (n - 1) * 5) / 2 + j * 5;
        add('line', { x1: cx - inner + 2, y1: ys, x2: cx + inner - 2, y2: ys, stroke: '#7FA6C2', 'stroke-width': 0.8 });
        add('path', { d: 'M' + (cx - casing) + ' ' + ys + 'h' + wall + 'M' + (cx + inner) + ' ' + ys + 'h' + wall,
          stroke: '#1F323E', 'stroke-width': 1.9 });
      }
      add('rect', { x: cx - casing, y: y0, width: casing * 2, height: y1 - y0, fill: 'transparent',
        'pointer-events': 'all', 'data-screen': index, 'data-edge': 'body',
        style: opts.readOnly ? '' : 'cursor:grab' });
      calls.push({ y: (y0 + y1) / 2, x: cx + casing - 2, colour: p.ink, lines: [
        ['screen ' + (index + 1) + ': ' + depths(screen.top, screen.base), false],
        [pyFixedText(screen.base - screen.top) + ' m of ' + C.formatG(section.slotMm) + ' mm slots', true]] });
    });
    if (rest !== null && screens.some(function (s) { return s.top < rest && s.base > rest; })) {
      /* a screen across the water level: the level is drawn over it */
      add('line', { x1: cx - inner, y1: fy(rest), x2: cx + inner, y2: fy(rest), stroke: '#1F6FAE', 'stroke-width': 1.6 });
      levelMark(cx, fy(rest), '#1F6FAE', '#1F6FAE');
    }
    add('path', { d: 'M' + (cx - casing) + ' ' + (bottom - 5) + 'h' + casing * 2 + 'v4l-4 3h' + (8 - casing * 2) + 'l-4 -3Z',
      fill: '#3B484E', stroke: INK, 'stroke-width': 0.7 });
    if (!opts.readOnly) {
      var limits = section.screenLimits;
      screens.forEach(function (screen, index) {
        /* each edge with how far it can go: to the end of the hole, or to
         * just short of the other one */
        [['top', screen.top, limits.top, screen.base - limits.minLength],
          ['base', screen.base, screen.top + limits.minLength, limits.base]].forEach(function (edge) {
          var y = fy(edge[1]);
          add('rect', {
            x: cx - casing - 9, y: y - 4.5, width: casing * 2 + 18, height: 9, rx: 4.5,
            fill: p.secondary, stroke: p.surface, 'stroke-width': 1,
            'data-screen': index, 'data-edge': edge[0], tabindex: 0, role: 'slider',
            'aria-label': (edge[0] === 'top' ? 'Top of screen ' : 'Base of screen ') + (index + 1) +
              ', metres below ground level',
            'aria-orientation': 'vertical', 'aria-valuenow': edge[1], 'aria-valuemin': edge[2],
            'aria-valuemax': edge[3], 'aria-valuetext': edge[1].toFixed(1) + ' metres',
            style: 'cursor:ns-resize',
          });
          add('path', { d: 'M' + (cx - 7) + ' ' + (y - 1.4) + 'h14M' + (cx - 7) + ' ' + (y + 1.4) + 'h14',
            stroke: p.surface, 'stroke-width': 1, 'pointer-events': 'none' });
        });
      });
    }

    /* --- the water strikes, on the left of the hole ---------------------- */
    var strikes = (section.waterStrikes || []).filter(function (s) { return s <= total; })
      .slice().sort(function (a, b) { return a - b; });
    C.stackBlocks(strikes.map(fy), strikes.map(function () { return SIZE * 2.34; }), 3, top + 2, bottom)
      .forEach(function (y, i) {
        var at = fy(strikes[i]), tip = cx - hole;
        var line = 'M' + (gutterX + 4) + ' ' + y + 'L' + (tip - strip - 2) + ' ' + at + 'H' + (tip - 8);
        add('path', { d: line, fill: 'none', stroke: '#FFFFFF', 'stroke-width': 4 });
        add('path', { d: line, fill: 'none', stroke: '#1467A8', 'stroke-width': 2 });
        add('path', { d: 'M' + (tip + 1) + ' ' + at + 'l-11 -5v10Z', fill: '#1467A8', stroke: '#FFFFFF', 'stroke-width': 0.8 });
        words(gutterX, y - 2.6, 'water strike', p.accent, { 'text-anchor': 'end' });
        words(gutterX, y + 10.8, C.formatG(strikes[i]) + ' m', p.accent, { 'text-anchor': 'end' });
      });

    /* --- what the hole holds, on the right -------------------------------- */
    calls.sort(function (a, b) { return a.y - b.y; });
    writeCalls(calls, callX, callW, cx + hole + strip + 5);
    function writeCalls(list, x, room, bend) {
      var fitted = C.fitBlocks(list.map(function (c) { return c.lines; }), room, 1.0, bottom - top, SIZE, 3);
      var leading = fitted.size * 1.17;
      C.stackBlocks(list.map(function (c) { return c.y; }), fitted.blocks.map(function (b) { return b.length * leading; }),
        5, top + 2, bottom).forEach(function (middle, i) {
        var call = list[i];
        var line = 'M' + call.x + ' ' + call.y + (bend ? 'H' + bend : '') + 'L' + (x - 5) + ' ' + middle;
        add('path', { d: line, fill: 'none', stroke: p.surface, 'stroke-width': 3 });
        add('path', { d: line, fill: 'none', stroke: p.inkSoft, 'stroke-width': 1 });
        add('circle', { cx: call.x, cy: call.y, r: 2.2, fill: p.inkSoft, stroke: p.surface, 'stroke-width': 0.8 });
        fitted.blocks[i].forEach(function (text, n) {
          words(x, middle - fitted.blocks[i].length * leading / 2 + fitted.size * 0.86 + n * leading, text[0],
            text[1] ? p.inkSoft : call.colour, { 'font-size': fitted.size });
        });
      });
    }

    /* --- the levels: at rest, the level the test reached, the intake ------ */
    var pumping = levels.pumpingLevel !== undefined && levels.pumpingLevel <= total ? levels.pumpingLevel : null;
    var mid = (tankX0 + tankX1) / 2;
    var levelCalls = [];
    add('rect', { x: tankX0, y: top, width: tankX1 - tankX0, height: bottom - top, fill: '#FFFFFF' });
    if (rest !== null) {
      add('rect', { x: tankX0, y: fy(rest), width: tankX1 - tankX0, height: bottom - fy(rest), fill: '#CFE5F4' });
      if (pumping !== null && pumping > rest) {
        /* what the test drew down */
        add('rect', { x: tankX0, y: fy(rest), width: tankX1 - tankX0, height: fy(pumping) - fy(rest), fill: '#E9F3FA' });
      }
    }
    if (levels.pumpIntake !== undefined && levels.pumpIntake <= total) {
      var at = fy(levels.pumpIntake);
      add('line', { x1: mid + 11, y1: top, x2: mid + 11, y2: at - 12, stroke: '#7C898F', 'stroke-width': 4 });
      add('rect', { x: mid + 5, y: at - 14, width: 12, height: 14, rx: 1.5, fill: '#C8A052', stroke: INK, 'stroke-width': 0.8 });
      add('path', { d: 'M' + (mid + 7) + ' ' + (at + 1.5) + 'h8', stroke: INK, 'stroke-width': 1.4 });
      levelCalls.push({ y: at, x: mid + 17, colour: p.ink,
        lines: [['pump intake ' + C.formatG(levels.pumpIntake) + ' m', false]] });
    }
    add('rect', { x: tankX0, y: top, width: tankX1 - tankX0, height: bottom - top, fill: 'none', stroke: p.neutral,
      'stroke-width': 1 });
    if (rest !== null) {
      add('line', { x1: tankX0, y1: fy(rest), x2: tankX1, y2: fy(rest), stroke: '#1F6FAE', 'stroke-width': 1.8 });
      levelMark(tankX0 + 12, fy(rest), '#1F6FAE', '#1F6FAE');
      levelCalls.push({ y: fy(rest), x: tankX1, colour: p.accent,
        lines: [['at rest (SWL) ' + pyFixedText(levels.restLevel, 2) + ' m', false]] });
    }
    if (pumping !== null) {
      add('line', { x1: tankX0, y1: fy(pumping), x2: tankX1, y2: fy(pumping), stroke: '#B4531D', 'stroke-width': 1.8,
        'stroke-dasharray': levels.stabilised ? null : '6 3' });
      levelMark(tankX0 + 12, fy(pumping), '#B4531D', '#FFFFFF');
      levelCalls.push({ y: fy(pumping), x: tankX1, colour: p.secondary, lines: [
        [pumpedName + pyFixedText(pumping, 2) + ' m', false],
        [levels.stabilised === false ? 'not stabilised when the test ended' : '', true]] });
      if (rest !== null && fy(pumping) - fy(rest) > 14) {
        var drawn = levels.maxDrawdown !== null && levels.maxDrawdown !== undefined
          ? levels.maxDrawdown : pumping - rest;
        add('path', { d: 'M' + (mid - 1) + ' ' + (fy(rest) + 2) + 'V' + (fy(pumping) - 3) + 'm-3.4 -6l3.4 6l3.4 -6',
          fill: 'none', stroke: '#B4531D', 'stroke-width': 1.4 });
        levelCalls.push({ y: (fy(rest) + fy(pumping)) / 2, x: mid - 1, colour: p.secondary,
          lines: [['drawdown ' + pyFixedText(drawn, 2) + ' m', false]] });
      }
    }
    levelCalls.forEach(function (call) { call.lines = call.lines.filter(function (l) { return l[0]; }); });
    levelCalls.sort(function (a, b) { return a.y - b.y; });
    writeCalls(levelCalls, levelX, levelW, null);
    if (!levelCalls.length && !deeper.length) {
      words(levelX, top + 14, 'none recorded', p.muted);
    }
    if (deeper.length) words(tankX0, bottom + 18, 'deeper than the hole:', p.inkSoft);
    deeper.forEach(function (level, i) {
      words(tankX0, bottom + 32 + i * 14, level.says +
        (level.places ? pyFixedText(level.at, level.places) : C.formatG(level.at)) + ' m', level.colour);
    });

    /* --- the depth drilled, and the key ----------------------------------- */
    words(cx, bottom + 18, 'drilled to ' + pyFixedText(total) + ' m', p.ink, { 'text-anchor': 'middle' });
    key.forEach(function (entry, i) {
      var x = rockX0 + (i % 6) * 154, y = bottom + 30 + deeperRoom + Math.floor(i / 6) * 20;
      svg.appendChild(rockSwatch(defs, fills, entry[0], x, y, 26, 13, 1.2));
      words(x + 33, y + 10.6, entry[1], p.inkSoft, { 'font-size': 11 });
    });

    svg.spineScale = {
      metresPerPixel: 1 / perMetre, depthAt: function (px) { return px / perMetre; },
    };
    return svg;
  }

  /* 12.0, and 9.44 with two places: a depth as the engine rounds it. */
  function pyFixedText(value, places) {
    return C.pyFixed(value, places === undefined ? 1 : places);
  }

  /* Every determinand as a multiple of its own binding limit, so one chart
   * carries determinands whose limits differ by four orders of magnitude. */
  function guidelineSpine(rows, options) {
    var opts = options || {};
    var p = palette();
    var judged = (rows || []).filter(function (r) {
      return r.ratio !== null && r.ratio !== undefined && isFinite(r.ratio);
    }).sort(function (a, b) { return b.ratio - a.ratio; });
    if (!judged.length) return null;

    var rowH = 20;
    var width = opts.width || 720;
    var height = 54 + judged.length * rowH;
    var left = 172, right = width - 58;
    var maxRatio = Math.max(2, Math.min(
      8, judged[0].ratio * 1.15));
    function fx(ratio) {
      return left + Math.min(ratio, maxRatio) / maxRatio * (right - left);
    }

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS,
      'font-family': FONT, role: 'img',
      'aria-label': 'Every determinand as a multiple of its binding limit',
    });
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: p.surface }));

    [0.5, 1, 2].concat(maxRatio > 4 ? [4] : []).forEach(function (tick) {
      if (tick > maxRatio) return;
      svg.appendChild(svgEl('line', {
        x1: fx(tick), y1: 32, x2: fx(tick), y2: height - 16,
        stroke: tick === 1 ? p.critical : p.grid,
        'stroke-width': tick === 1 ? 1.2 : 0.6,
        'stroke-dasharray': tick === 1 ? '' : '3 3',
      }));
      svg.appendChild(svgEl('text', {
        x: fx(tick), y: 26, 'text-anchor': 'middle', 'font-size': 9,
        fill: tick === 1 ? p.critical : p.muted,
        text: tick === 1 ? 'limit' : '×' + tick,
      }));
    });

    judged.forEach(function (row, i) {
      var y = 38 + i * rowH;
      svg.appendChild(svgEl('text', {
        x: left - 8, y: y + 10, 'text-anchor': 'end', 'font-size': 9.5, fill: p.ink,
        /* "Nitrate (as NO3)" and "Total hardness" both fit; the point is that
         * nothing is cut in the middle of a word without saying so */
        text: ellipsise(String(row.parameter), left - 20, 9.5),
      }));
      /* Coloured by status, not by the ratio alone: a national limit is law
       * rather than taste, and a row the toolkit could not grade is neither a
       * pass nor a failure - drawing it in the "good" colour would be the same
       * fail-open the verdict used to have. */
      var status = String(row.status || '');
      var bad = status === 'exceeds_health' || status === 'exceeds_national';
      var warn = status === 'exceeds_aesthetic';
      var ungraded = status === 'indeterminate' || status === 'not_measured' ||
        row.evaluable === false;
      var fill = bad ? p.critical : (warn ? p.warning : (ungraded ? p.muted : p.good));
      svg.appendChild(svgEl('rect', {
        x: left, y: y + 3, width: Math.max(1, fx(row.ratio) - left), height: 12,
        rx: 2, fill: fill, opacity: (bad || warn) ? 0.9 : 0.75,
      }));
      /* the value goes to the right of the bar, or inside its end when there
       * is no longer room to the right of it */
      var valueText = (row.value === null ? '—' : row.value) + ' ' + (row.unit || '');
      var valueW = textWidth(valueText, 9);
      var barEnd = fx(row.ratio);
      var outside = barEnd + 5 + valueW <= width - 8;
      svg.appendChild(svgEl('text', {
        x: outside ? barEnd + 5 : barEnd - 5, y: y + 13, 'font-size': 9,
        'text-anchor': outside ? 'start' : 'end',
        fill: outside ? p.inkSoft : '#FFFFFF',
        text: valueText,
      }));
    });
    svg.appendChild(svgEl('text', {
      x: 12, y: height - 4, 'font-size': 8.5, fill: p.muted,
      text: 'Bars past the limit line exceed the strictest applicable value.',
    }));
    return svg;
  }

  function costBreakdown(estimate, options) {
    var opts = options || {};
    var mode = opts.mode || 'stage';
    var data = mode === 'stage' ? estimate.by_stage() : estimate.by_category();
    var p = palette();
    var width = opts.width || figureWidth(540, 620);
    var barH = 26, gap = 14;
    var height = 62 + data.length * (barH + gap);
    var labelW = 160;
    var total = data.reduce(function (a, d) { return a + d[1]; }, 0);
    var maxV = Math.max.apply(null, data.map(function (d) { return d[1]; }));

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS,
      'font-family': FONT, role: 'img',
      'aria-label': 'Cost breakdown by ' + mode,
    });
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: p.surface }));
    svg.appendChild(svgEl('text', {
      x: 14, y: 22, 'font-size': 13, 'font-weight': 600, fill: p.ink,
      text: opts.title || ('Direct cost by ' + (mode === 'stage' ? 'construction stage'
        : 'resource category')),
    }));

    /* room for the widest amount, so the longest bar's label has somewhere to
     * go instead of being written past the right edge of the figure */
    var amounts = data.map(function (row) {
      return S.money(row[1], 0) + '  (' +
        (total ? (100 * row[1] / total).toFixed(0) : '0') + '%)';
    });
    var amountW = amounts.reduce(function (m, text) {
      return Math.max(m, textWidth(text, 11.5));
    }, 0);
    var plotW = width - labelW - amountW - 34;

    data.forEach(function (row, i) {
      var y = 42 + i * (barH + gap);
      var w = maxV > 0 ? (row[1] / maxV) * plotW : 0;
      /* the stage names run to "Development and completion", which written
       * out at this size is wider than the gutter it was written into */
      var label = mode === 'stage' ? row[0] : S.titleCase(row[0]);
      var lines = wrapText(label, labelW - 14, 11.5);
      if (lines.length > 2) {
        lines = [lines[0], ellipsise(lines.slice(1).join(' '), labelW - 14, 11.5)];
      }
      lines.forEach(function (line, k) {
        svg.appendChild(svgEl('text', {
          x: labelW - 10, y: y + barH / 2 + 4.5 - (lines.length - 1) * 6 + k * 12,
          'text-anchor': 'end', 'font-size': 11.5, fill: p.inkSoft, text: line,
        }));
      });
      /* rounded data end anchored to the baseline. One hue: the bars are a
       * ranking of one quantity, and giving each its own colour would say
       * they are different kinds of thing. */
      svg.appendChild(svgEl('path', {
        d: roundedBar(labelW, y, Math.max(w, 2), barH, 4),
        fill: p.accent,
      }));
      svg.appendChild(svgEl('text', {
        x: labelW + w + 10, y: y + barH / 2 + 4, 'font-size': 11.5, fill: p.ink,
        text: amounts[i],
      }));
    });
    svg.appendChild(svgEl('line', {
      x1: labelW, y1: 38, x2: labelW, y2: height - 14,
      stroke: p.axis, 'stroke-width': 1,
    }));
    return svg;
  }

  /* Where the labels over a set of upright lines go: for each, whether it
   * reads leftwards from its line, and how many rows up it stands. Every
   * label reads leftwards but the last, which reads rightwards, so two of
   * them meet only where one has no room at an edge of the plot and turns
   * inwards. Those are stacked, in the order that keeps each label clear of
   * the others' lines. costing/plots.py label_rows is the same rule. */
  function labelRows(spots, widths, left, right, gap) {
    var order = spots.map(function (_, i) { return i; })
      .sort(function (a, b) { return spots[a] - spots[b] || a - b; });
    if (!order.length) return [];
    var first = order[0], last = order[order.length - 1];
    var back = spots[first] - widths[first] >= left;
    var ahead = spots[last] + widths[last] <= right;
    var places = spots.map(function () { return { leftwards: back, row: 0 }; });
    places[last].leftwards = !ahead;
    if (ahead && !back) order.reverse();
    var placed = [];
    order.forEach(function (i) {
      var low = places[i].leftwards ? spots[i] - widths[i] : spots[i];
      var high = low + widths[i];
      placed.forEach(function (other) {
        if (low < other.high + gap && other.low < high + gap) {
          places[i].row = Math.max(places[i].row, other.row + 1);
        }
      });
      placed.push({ low: low, high: high, row: places[i].row });
    });
    return places;
  }

  /* The cost as a distribution (PLAN.md step 3.4): the share of the sampled
   * costs at or under each cost, from the distribution's curve (the cost at
   * every percent), with P50 and P80 read off it and the deterministic
   * figures in `marks` ([label, usd] pairs) drawn as lines across it. The
   * same figure as costing/plots.py plot_cost_distribution. A cumulative
   * curve rather than a histogram, because P50, P80 and how much of the
   * spread a budget covers are read straight off it. The marks are named
   * above the plot and P50 and P80 on their reading lines, where no line
   * runs through either. */
  function costDistribution(curve, marks, options) {
    var opts = options || {};
    var xs = curve.concat(marks.map(function (m) { return m[1]; }));
    var lo = Math.min.apply(null, xs), hi = Math.max.apply(null, xs);
    var pad = 0.04 * ((hi - lo) || Math.abs(hi) || 1);
    var domain = [lo - pad, hi + pad];
    var width = opts.width || figureWidth(720, 620), left = 66, right = width - 26;
    var names = marks.map(function (m) { return m[0] + ' ' + S.thousands(m[1], 0); });
    var places = labelRows(marks.map(function (m) {
      return left + (m[1] - domain[0]) / (domain[1] - domain[0]) * (right - left);
    }), names.map(function (name) { return textWidth(name, 11) + 5; }), left, right, 8);
    var rows = places.reduce(function (most, place) { return Math.max(most, place.row + 1); }, 0);
    var tones = palette();
    var f = keyedFrame({
      width: width, height: (opts.height || 330) + rows * 15,
      margin: { top: 32 + rows * 15, right: 26, bottom: 50, left: left },
      xDomain: domain, yDomain: [0, 100],
      xTicks: plainLinTicks(domain, width < 560 ? 4 : 6), yTicks: [0, 20, 40, 60, 80, 100],
      title: opts.title || '',
      xLabel: 'US$ (contract price with any VAT)', yLabel: 'Sampled at or under (%)',
      key: [{ kind: 'line', colour: tones.accent, label: 'Sampled costs' },
        { kind: 'shade', colour: tones.accent, label: 'P10 to P90 of the sample' }],
    });
    var p = f.palette;
    var steps = curve.length - 1;
    /* the P10 to P90 of the sample shaded behind the curve: the band the
     * cost's decision number quotes (PLAN.md step 3.6) */
    var tenth = Math.floor(steps / 10);
    f.plot.appendChild(svgEl('rect', {
      x: f.fx(curve[tenth]), y: f.fy(100),
      width: Math.max(f.fx(curve[steps - tenth]) - f.fx(curve[tenth]), 1),
      height: f.fy(0) - f.fy(100), fill: p.accent, 'fill-opacity': 0.12,
    }));
    marks.forEach(function (mark, i) {
      var x = f.fx(mark[1]), place = places[i], top = f.fy(100) - 12 - 15 * place.row;
      f.svg.appendChild(svgEl('line', { x1: x, y1: f.fy(0), x2: x, y2: top,
        stroke: p.secondary, 'stroke-width': 1.2,
        'stroke-dasharray': i ? '5 3' : null }));
      f.svg.appendChild(svgEl('text', {
        x: place.leftwards ? x - 5 : x + 5, y: top + 8,
        'text-anchor': place.leftwards ? 'end' : 'start', 'font-size': 11, fill: p.secondary,
        text: names[i],
      }));
    });
    var points = [50, 80].map(function (q) { return [curve[Math.round(q * steps / 100)], q]; });
    points.forEach(function (at) {
      f.plot.appendChild(svgEl('path', {
        d: 'M' + left + ' ' + f.fy(at[1]) + 'H' + f.fx(at[0]) + 'V' + f.fy(0),
        fill: 'none', stroke: p.neutral, 'stroke-width': 0.9, 'stroke-dasharray': '2 3',
      }));
    });
    f.plot.appendChild(polyline(curve.map(function (x, k) {
      return [f.fx(x), f.fy(100 * k / steps)];
    }), { stroke: p.accent, 'stroke-width': 2 }));
    points.forEach(function (at) {
      var end = f.fx(at[0]), name = 'P' + at[1] + ' ' + S.thousands(at[0], 0);
      f.plot.appendChild(marker(end, f.fy(at[1]), 'circle', p.accent, p.surface, 4));
      /* in the first stretch of the reading line that no mark cuts short */
      var stops = [left].concat(marks.map(function (m) { return f.fx(m[1]); })
        .filter(function (x) { return x > left && x < end; }), [end])
        .sort(function (a, b) { return a - b; });
      var spot = left;
      for (var i = 0; i + 1 < stops.length; i++) {
        if (stops[i + 1] - stops[i] >= textWidth(name, 11) + 10) { spot = stops[i]; break; }
      }
      f.plot.appendChild(svgEl('text', { x: spot + 5, y: f.fy(at[1]) - 4, 'font-size': 11,
        fill: p.inkSoft, stroke: p.surface, 'stroke-width': 3, 'paint-order': 'stroke', text: name }));
    });
    return f.svg;
  }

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

  /* ===================================================================== maps
   *
   * Every map stands on the same ground, drawn in 125-maps-basemap.js from the
   * layers and the style table the reports' maps are drawn from: the shore,
   * the rivers, the roads, the towns, the borders and the hills. On it each
   * carries a neatline, a graticule with its coordinates written on it, a
   * scale bar, a north arrow, a key and the credit for the data.
   *
   * The furniture is not decoration. A map of a district with no scale on it
   * cannot be used to judge whether the next village is 3 km away or 30, and
   * a map with no coordinates on it cannot be checked against a GPS. These
   * figures go into reports that someone has to act on.
   *
   * The key, the notes and the credits stand under the frame. Drawn inside,
   * they covered whatever happened to be in that corner, and there is no
   * corner of a national map that is reliably empty.
   */

  /* The Python engine holds the same in groundwater/mapping/cartography.py,
   * as SEA, NOT_MAPPED, FOREIGN_LAND and LAND; change one and change the
   * other. The sea and a hole in the source layer are kept apart on purpose:
   * they are different things, and painting both the same tint is how a
   * coverage gap along the Bullom shore reads as ocean. */
  var MAP_SEA = '#D9E6EF';
  var MAP_NOT_MAPPED = '#EDEBE7';
  var MAP_FOREIGN_LAND = '#E0DDD7';
  var MAP_LAND = '#FBFAF8';
  /* INK, INK_MUTED, INK_FAINT, COAST and SITE there: the type, the frame, and
   * the one red that says where the site is. */
  var MAP_INK = '#1A1A1A';
  var MAP_INK_MUTED = '#5A5A5A';
  var MAP_INK_FAINT = '#8C8C8C';
  var MAP_COAST = '#33414D';
  var MAP_SITE = '#B3261E';

  /* A muted geological palette, keyed by the bundled USGS unit code. The
   * Python engine reads the same table in groundwater/mapping/cartography.py
   * as GEOLOGY_COLOURS; change one and change the other, or a report figure
   * and the screen figure of the same site come out different colours and a
   * reader holding both cannot line them up.
   *
   * The colours carried in the data are the USGS sheet's own - pure blue,
   * magenta, red - and three saturated hues fighting each other is what made
   * these read as a school atlas. The aquifer layer keeps its source colours,
   * because there the colour IS the classification.
   *
   * Each tint is at least 0.05 of relative luminance from every other and
   * from the sea, the paper and the not-mapped tone, so the units stay apart
   * in greyscale. The Bullom Group was 0.77 against a sea of 0.78 and
   * vanished into the Atlantic on a photocopy, which is how most of these
   * reports are actually read in the field. */
  var GEOLOGY_COLOURS = {
    pCm: '#CDBAC6', Pi: '#B7715C', Mi: '#CC9A86',
    O: '#9DB9A3', S: '#BCCDB6', Qe: '#E6D5A6', H2O: '#6F9BBF',
  };

  /* sRGB relative luminance, 0 (black) to 1 (white): what a photocopy keeps.
   * The same arithmetic as relative_luminance in the Python engine, so the
   * separation above can be held to the same figure on either side. */
  function relativeLuminance(colour) {
    var hex = String(colour).replace('#', '');
    var lin = [0, 2, 4].map(function (i) {
      var c = parseInt(hex.substr(i, 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  function unitColour(props, spec) {
    if (spec && spec.sourceColours) return props.color || paperPalette().neutral;
    return GEOLOGY_COLOURS[props.glg] || props.color || paperPalette().neutral;
  }

  /* Youngest first, oldest last, and the things that are not rocks after
   * both: the order a map key is read in, and _ERA_ORDER in the Python
   * engine. Anything the list does not name ranks after all of it. */
  var ERA_ORDER = ['Cenozoic', 'Mesozoic', 'Paleozoic', 'Precambrian',
    'Non-geological'];

  /* The era and the source code one key entry is ranked by. The geology
   * layer carries them as `era` and `glg`; the aquifer layer carries the
   * same two as `geology` and `code`, which is where load_hydrogeology reads
   * them from in the Python engine. Sorting the key alphabetically by label
   * instead put "Surface water" between two aquifer classes on the national
   * aquifer map, where the Python key ends on it. */
  function eraRank(props) {
    var found = ERA_ORDER.indexOf(props.era || props.geology || '');
    return found < 0 ? 99 : found;
  }

  function unitCode(props) {
    return String(props.glg || props.code || '');
  }

  /* Which crosswalk region a district belongs to, what the ground is for one
   * USGS class there, and which district a polygon lies in. They live in the
   * engine, gwt-core.js, because the geophysical report's geology paragraph
   * reads them too: the key on the map and the paragraph beside it name one
   * polygon one way, and the parity suite holds the paragraph to the
   * Python's. */
  var regionOf = C.lithologyRegionOf;
  var lithologyFor = C.lithologyFor;
  var unitDistrict = C.unitDistrict;

  /* The name to put in a map key: the formation first, then its own code,
   * then the USGS code the polygon was actually drawn from. The last is not
   * decoration - a 1:600,000 name sitting on a 1:5,000,000 line invites the
   * reader to trust the line at 1:600,000. Matches Lithology.legend_label.
   *
   * `district` is where the polygon is, which the caller works out; the
   * site's own district is only the fallback for a polygon that could not
   * be placed. */
  function unitLabel(props, spec, district) {
    var source = String(props.unit || 'unclassified');
    if (!spec || !spec.nameLithology) return source;
    /* A class the crosswalk has nothing to say about keeps the source's own
     * wording, and on these maps it keeps the code beside it - label_with_code
     * in the Python engine, which the unit maps that name lithology pass and
     * the aquifer map does not. Dropping the code left a key entry reading
     * "Holocene" where the Python one reads "Holocene (Qe)", with nothing on
     * the figure tying the colour back to the layer it was drawn from. */
    var fallback = props.glg ? source + ' (' + props.glg + ')' : source;
    var rock = lithologyFor(props.glg,
      district === undefined ? spec.district : district);
    if (!rock || !rock.formation_name) return fallback;
    var codes = [];
    if (rock.formation_code) codes.push(rock.formation_code.replace(/;/g, ', '));
    if (props.glg) codes.push('USGS ' + props.glg);
    return rock.formation_name +
      (codes.length ? ' (' + codes.join('; ') + ')' : '');
  }

  /* One line a figure carries about a class whose source age is wrong. The
   * age is not quietly rewritten: both are shown and the note says which is
   * which, because correcting somebody else's dataset in silence leaves a
   * reader unable to tell what they are looking at. */
  function lithologyNote(props, spec, district) {
    if (!spec || !spec.nameLithology) return '';
    var rock = lithologyFor(props.glg,
      district === undefined ? spec.district : district);
    if (!rock || String(rock.usgs_era_wrong).toLowerCase() !== 'yes') return '';
    return 'The source layer dates this polygon as ' + props.unit + '; it is ' +
      'the ' + rock.formation_name + ', ' + rock.era_actual + '. The boundary ' +
      'is the 1:5,000,000 one either way.';
  }

  /* ------------------------------------------------------------- furniture */

  /* Coarsest first, in minutes: _GRATICULE_MINUTES in the Python engine. The
   * grid is labelled in degrees and minutes, so its lines stand on whole or
   * tenth minutes. A step of 0.02 degrees is 1.2 minutes, and one of 0.005 put
   * the label up to 90 metres from its line. */
  var GRATICULE_MINUTES = [300, 120, 60, 30, 20, 15, 10, 5, 3, 2, 1, 0.5, 0.3, 0.2, 0.1];

  /* The interval that gives three to six lines across a span. A coordinate
   * is about a tenth of the frame wide at the size it is written, and six is
   * the most that stay apart. */
  function graticuleStep(span) {
    var steps = GRATICULE_MINUTES.filter(function (minutes) { return minutes / 60 <= span / 3.5; });
    return (steps[0] || 0.1) / 60;
  }

  /* The ticks of one axis: every round multiple of the step that falls
   * inside the frame, and nothing beyond it. A tick placed past the limit
   * made the Python engine grow its axes to include it, which put a white
   * strip on the national maps and moved every local window off its site;
   * here the frame cannot grow, so the tick would simply be drawn outside
   * the neatline, over the labels of the other axis. */
  function graticuleTicks(lo, hi, step) {
    var eps = step * 1e-6;
    var ticks = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step / 2; v += step) {
      if (v >= lo - eps && v <= hi + eps) ticks.push(v);
    }
    return ticks;
  }

  /* A coordinate as degrees and minutes, the way a map writes them.
   *
   * -13.5 is how a spreadsheet writes a longitude. A map writes 13 degrees
   * 30 minutes West, and a hydrogeologist reading a GPS in the field is
   * reading degrees and minutes. Written as a decimal to one place the ticks
   * of a 0.05 degree graticule came out as "13.3°W" twice running, two lines
   * three minutes apart carrying the same label. _dms in the Python engine. */
  function degreeLabel(value, axis) {
    var hemi = axis === 'lat' ? (value < 0 ? 'S' : 'N') : (value < 0 ? 'W' : 'E');
    var v = Math.abs(value);
    var deg = Math.floor(v);
    var minutes = (v - deg) * 60;
    /* 12.99999 is sixty minutes past twelve, which is thirteen degrees, not
     * "12°60'". Floating point put a tick just short of 13 W and the
     * graticule on every map of the Western Area was labelled 12°60'W. */
    if (minutes >= 59.95) { deg += 1; minutes = 0; }
    if (minutes < 0.05) return deg + '°' + hemi;
    var whole = C.pyRound(minutes, 0);
    if (Math.abs(minutes - whole) < 0.05) {
      return deg + '°' + (whole < 10 ? '0' + whole : String(whole)) + '′' + hemi;
    }
    var text = C.pyFixed(minutes, 1);
    return deg + '°' + (text.length < 4 ? '0' + text : text) + '′' + hemi;
  }

  /* ============================================================ the ground
   *
   * What lies under every map of Sierra Leone: the sea and the shore, the
   * rivers and roads, the towns, the borders and the shape of the hills. It
   * is drawn from the layers in gwt-geo.js with the colours, widths and
   * levels of detail of map_style.json, the same files and the same table
   * groundwater/mapping/basemap.py draws the reports' maps from. The design is
   * argued there; what is said here is what the browser does differently.
   *
   * Every measure is in points on a printed page, as in the table. A map is
   * drawn in a group scaled so that one unit is one point. Names are placed
   * with y counted up from the frame's lower left, as the Python counts it,
   * and turned over only when they are drawn.
   */
  var KM_PER_DEGREE = 111.32;
  var RADIAN = Math.PI / 180;

  /* One counter for every clip path these files make, because an id that
   * repeats on a page makes two figures share one shape. */
  var clipSeq = 0;

  function mapTable() { return (GWT.data || {}).mapStyle; }

  /* ----------------------------------------------------------- the layers */

  /* A line or an outline as one flat array, lon, lat, lon, lat, and the box
   * it lies in. There are 180,000 points in the ground, and an array for
   * each of them costs more than the points do. */
  function groundLine(at) {
    var west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (var i = 0; i < at.length; i += 2) {
      if (at[i] < west) west = at[i];
      if (at[i] > east) east = at[i];
      if (at[i + 1] < south) south = at[i + 1];
      if (at[i + 1] > north) north = at[i + 1];
    }
    return { at: at, box: [west, south, east, north] };
  }

  function lineOf(points) {
    var at = new Float64Array(points.length * 2);
    points.forEach(function (point, i) {
      at[2 * i] = point[0];
      at[2 * i + 1] = point[1];
    });
    return groundLine(at);
  }

  /* Whole numbers, a position and then the step to each point after it. The
   * steps are added up before they are multiplied, as the Python adds them,
   * so both engines hold the same coordinate to the last bit. */
  function unsteppedLine(steps, scale) {
    var at = new Float64Array(steps.length), x = 0, y = 0;
    for (var i = 0; i < steps.length; i += 2) {
      x += steps[i];
      y += steps[i + 1];
      at[i] = x * scale;
      at[i + 1] = y * scale;
    }
    return groundLine(at);
  }

  function lineKm(line) {
    var at = line.at, sum = 0, total = 0, i;
    for (i = 1; i < at.length; i += 2) sum += at[i];
    var kx = KM_PER_DEGREE * Math.cos(sum / (at.length / 2) * RADIAN);
    for (i = 2; i < at.length; i += 2) {
      total += Math.hypot((at[i] - at[i - 2]) * kx, (at[i + 1] - at[i - 1]) * KM_PER_DEGREE);
    }
    return total;
  }

  /* Every ring of a GeoJSON polygon, holes too, kept with the geometry it was
   * made from: the same districts are drawn on every map of a page. */
  var ringsHeld = new WeakMap();
  function ringLines(geometry) {
    if (!geometry) return [];
    var held = ringsHeld.get(geometry);
    if (!held) {
      var parts = geometry.type === 'MultiPolygon' ? geometry.coordinates
        : geometry.type === 'Polygon' ? [geometry.coordinates] : [];
      held = [];
      parts.forEach(function (rings) {
        rings.forEach(function (ring) { held.push(lineOf(ring)); });
      });
      ringsHeld.set(geometry, held);
    }
    return held;
  }

  /* The outer rings alone, where a hole cannot change the answer. */
  function outerLines(geometry) {
    if (!geometry) return [];
    if (geometry.type === 'Polygon') return geometry.coordinates.slice(0, 1).map(lineOf);
    return geometry.type === 'MultiPolygon'
      ? geometry.coordinates.map(function (rings) { return lineOf(rings[0]); }) : [];
  }

  /* The bundled ground, unpacked the first time a map asks for it. Null while
   * gwt-geo.js is not on the page: such a map is drawn without a ground. */
  var groundHeld = null;
  function theGround() {
    if (groundHeld) return groundHeld;
    if (!(GWT.data || {}).geo || !mapTable()) return null;
    var geo = C.geoLayers();
    if (!geo || !geo.basemap || !geo.borderLines) return null;
    var raw = geo.basemap;
    function lines(rows) {
      return rows.map(function (row) { return unsteppedLine(row, raw.scale); });
    }
    function areas(layer, level) {
      return layer.features.filter(function (feature) {
        return !level || feature.properties.level === level;
      }).map(function (feature) {
        return { name: feature.properties.name, rings: outerLines(feature.geometry) };
      });
    }
    var roads = {}, borders = {};
    raw.roads.forEach(function (row) { roads[row.kind] = lines(row.lines); });
    geo.borderLines.features.forEach(function (feature) {
      borders[feature.properties.kind] = feature.geometry.coordinates.map(lineOf);
    });
    groundHeld = {
      window: raw.window,
      land: lines(raw.land), abroad: lines(raw.abroad), water: lines(raw.water),
      /* where the outline of the land runs over the mouth of a wide river: the
       * place in `land`, the first and the last point, the place in `water` */
      mouths: raw.mouths,
      rivers: raw.rivers.map(function (row) {
        var parts = lines(row.lines);
        return { name: row.name, lines: parts,
          km: parts.reduce(function (sum, part) { return sum + lineKm(part); }, 0) };
      }),
      roads: roads, borders: borders, peaks: raw.peaks,
      places: raw.places.map(function (row) {
        /* rank: 0 a national capital, 1 a district town, 2 a town, 3 a village */
        return { name: row[0], rank: row[1], home: !!row[2], lon: row[3], lat: row[4] };
      }),
      country: areas(geo.adminBoundaries, 'ADM0')[0].rings,
      districts: areas(geo.adminBoundaries, 'ADM2'),
      chiefdoms: areas(geo.chiefdomBoundaries),
    };
    return groundHeld;
  }

  function boxesMeet(a, b) {
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  }

  function boxJoined(a, b) {
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  }

  function boxOfLines(lines) {
    return lines.reduce(function (box, line) { return boxJoined(box, line.box); },
      [Infinity, Infinity, -Infinity, -Infinity]);
  }

  /* Whether the bundled ground reaches all of a map. Beyond it nothing is
   * known, and drawing nothing would draw the sea. */
  function groundCovers(box) {
    var ground = theGround();
    if (!ground) return false;
    var w = ground.window;
    return w[0] <= box[0] && w[1] <= box[1] && box[2] <= w[2] && box[3] <= w[3];
  }

  /* Whether a position is on a map of this ground. */
  function inBox(box, lon, lat) {
    return box[0] <= lon && lon <= box[2] && box[1] <= lat && lat <= box[3];
  }

  /* Whether the bundled ground reaches a position. Off it nothing is known,
   * and a map of the area round it would be of made-up ground: a zone typed
   * wrongly puts a site there. */
  function onKnownGround(lon, lat) {
    var ground = theGround();
    return !ground || inBox(ground.window, lon, lat);
  }

  /* The country's own extent, with a margin of the ground around it. */
  function countryBox() {
    var ground = theGround();
    if (!ground) return [-13.53, 6.74, -10.05, 10.18];
    var box = boxOfLines(ground.country);
    return [box[0] - 0.22, box[1] - 0.18, box[2] + 0.22, box[3] + 0.18];
  }

  /* The ground a local map covers, `radiusKm` either side of a point and as
   * far up and down unless `tallKm` says otherwise. No wider than the ground
   * that is known: a window of 400 km round Freetown asks for sea that nobody
   * has mapped here, and would show the edge of the data as a coast. */
  function windowBox(lon, lat, radiusKm, tallKm) {
    var dLat = (tallKm || radiusKm) / KM_PER_DEGREE;
    var dLon = radiusKm / (KM_PER_DEGREE * Math.max(Math.cos(lat * RADIAN), 1e-6));
    var box = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
    var ground = theGround();
    if (!ground || !boxesMeet(box, ground.window)) return box;
    var w = ground.window;
    return [Math.max(box[0], w[0]), Math.max(box[1], w[1]),
      Math.min(box[2], w[2]), Math.min(box[3], w[3])];
  }

  function boxWidthKm(box) {
    return (box[2] - box[0]) * KM_PER_DEGREE * Math.cos((box[1] + box[3]) / 2 * RADIAN);
  }

  /* A map this many kilometres across or wider is drawn over the roads, the
   * rivers and the shore. They are placed to about 40 m: on a narrower map
   * that is a road drawn through the wrong peg. */
  var GROUND_FROM_KM = 1.5;

  /* Whether the ground of the region belongs on a map of a box: it is known
   * all over it, and the map is wide enough for it. */
  function groundShown(box) {
    return groundCovers(box) && boxWidthKm(box) >= GROUND_FROM_KM;
  }

  /* What a map this many kilometres across shows. */
  function detailFor(widthKm) {
    var levels = mapTable().detail;
    return levels.filter(function (level) { return widthKm >= level.from_km; })[0] ||
      levels[levels.length - 1];
  }

  /* Whether a part of any of these lines lies inside the window. Asked of the
   * segments and not of the points: a straight road crosses a small window
   * with no point of its own in it. */
  function drawnIn(lines, box) {
    return lines.some(function (line) {
      if (!boxesMeet(line.box, box)) return false;
      var at = line.at;
      for (var i = 2; i < at.length; i += 2) {
        var ax = at[i - 2], ay = at[i - 1], bx = at[i], by = at[i + 1];
        if (Math.min(ax, bx) >= box[2] || Math.max(ax, bx) <= box[0] ||
            Math.min(ay, by) >= box[3] || Math.max(ay, by) <= box[1]) continue;
        /* it crosses the window when the corners are not all on one side of it */
        var sides = [[box[0], box[1]], [box[0], box[3]], [box[2], box[1]], [box[2], box[3]]].map(function (corner) {
          return (bx - ax) * (corner[1] - ay) - (by - ay) * (corner[0] - ax);
        });
        if (Math.min.apply(null, sides) < 0 && Math.max.apply(null, sides) > 0) return true;
      }
      return false;
    });
  }

  /* Whether a map of this ground has a road on it at its scale. */
  function roadsShown(box) {
    var drawn = detailFor(boxWidthKm(box)).roads;
    return Object.keys(drawn).some(function (kind) {
      return drawn[kind] && drawnIn(theGround().roads[kind], box);
    });
  }

  /* Whether it has a town or a village on it to name. */
  function placesIn(box) {
    var rank = detailFor(boxWidthKm(box)).place_rank;
    return theGround().places.some(function (place) {
      return place.rank <= rank && (place.home || place.rank <= 1) &&
        place.lon > box[0] && place.lon < box[2] && place.lat > box[1] && place.lat < box[3];
    });
  }

  /* The rivers a map of this detail draws: those long enough for it, and the
   * ones without a name only on a map close in. */
  function riversShown(detail) {
    return theGround().rivers.filter(function (river) {
      return river.km >= detail.shortest_river_km && (river.name || detail.unnamed_rivers);
    });
  }

  /* The rivers and lakes a map of this detail draws as wide as they are. */
  function wideWater(detail) {
    return theGround().water.filter(function (line) { return isWide(line, detail); });
  }

  function isWide(line, detail) {
    return Math.max(line.box[2] - line.box[0], line.box[3] - line.box[1]) >= detail.smallest_water_km / KM_PER_DEGREE;
  }

  /* The shore a map of this detail draws: the outlines of the land, open at the
   * mouth of each river it draws as wide as it is. A line from one bank to the
   * other was a dam across the estuary. */
  function shoreLines(detail) {
    var held = theGround(), shore = [];
    held.land.forEach(function (line, place) {
      var at = 0;
      function shoreTo(last) {
        if (last > at) shore.push(groundLine(line.at.slice(2 * at, 2 * last + 2)));
      }
      held.mouths.forEach(function (mouth) {
        if (mouth[0] !== place || !isWide(held.water[mouth[3]], detail)) return;
        shoreTo(mouth[1]);
        at = mouth[2];
      });
      shoreTo(line.at.length / 2 - 1);
    });
    return shore;
  }

  /* Whether the outlines hold a position, clear of the holes in them. */
  function filledAt(lines, lon, lat) {
    return lines.reduce(function (on, line) { return insideLine(lon, lat, line) ? !on : on; }, false);
  }

  /* Whether a window has any of the ground these outlines hold, or with
   * `outside` any that they do not. It has both where an outline crosses it. */
  function areaIn(lines, box, outside) {
    return drawnIn(lines, box) ||
      filledAt(lines, (box[0] + box[2]) / 2, (box[1] + box[3]) / 2) !== Boolean(outside);
  }

  /* Whether a part of a river is on a map of this detail as a line. The lines
   * are drawn under the sea and the wide water, so where the map has a wide
   * river from one side to the other it shows the water and no line. Asked
   * every hundredth of the window along each line. */
  function riverLineShown(detail, box) {
    var land = theGround().land, water = wideWater(detail);
    var step = Math.max(box[2] - box[0], box[3] - box[1]) / 100;
    return riversShown(detail).some(function (river) {
      return river.lines.some(function (line) {
        var at = line.at;
        if (!boxesMeet(line.box, box)) return false;
        for (var i = 2; i < at.length; i += 2) {
          var ax = at[i - 2], ay = at[i - 1], dx = at[i] - ax, dy = at[i + 1] - ay;
          if (Math.min(ax, at[i]) >= box[2] || Math.max(ax, at[i]) <= box[0] ||
              Math.min(ay, at[i + 1]) >= box[3] || Math.max(ay, at[i + 1]) <= box[1]) continue;
          var pieces = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / step));
          for (var k = 0; k < pieces; k++) {
            var lon = ax + dx * (k + 0.5) / pieces, lat = ay + dy * (k + 0.5) / pieces;
            if (lon > box[0] && lon < box[2] && lat > box[1] && lat < box[3] &&
                filledAt(land, lon, lat) && !filledAt(water, lon, lat)) return true;
          }
        }
        return false;
      });
    });
  }

  /* How much of its strength the shading keeps on a map this wide. The
   * picture's cells are over 100 m on the ground: on a narrow map they are
   * blots, not hills, so the shading goes as the map closes in. */
  function reliefFades(widthKm) {
    var fades = mapTable().relief.fades_km;
    return Math.min(Math.max((widthKm - fades[0]) / (fades[1] - fades[0]), 0), 1);
  }

  function insideLine(lon, lat, line) {
    var b = line.box, at = line.at, inside = false;
    if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
    for (var i = 0, j = at.length - 2; i < at.length; j = i, i += 2) {
      if ((at[i + 1] > lat) !== (at[j + 1] > lat) &&
          lon < (at[j] - at[i]) * (lat - at[i + 1]) / (at[j + 1] - at[i + 1]) + at[i]) {
        inside = !inside;
      }
    }
    return inside;
  }

  function insideAny(lon, lat, lines) {
    for (var i = 0; i < lines.length; i++) if (insideLine(lon, lat, lines[i])) return true;
    return false;
  }

  /* Which points of a grid lie on these outlines, ground in a hole left out.
   * Worked out a row at a time from where the outlines cross it, which over
   * the whole country is some fifty times quicker than asking point by point. */
  function gridOn(lines, xs, ys) {
    var on = new Uint8Array(xs.length * ys.length);
    ys.forEach(function (y, row) {
      var cuts = [];
      lines.forEach(function (line) {
        var at = line.at;
        if (y < line.box[1] || y > line.box[3]) return;
        for (var i = 0, j = at.length - 2; i < at.length; j = i, i += 2) {
          if ((at[i + 1] > y) !== (at[j + 1] > y)) {
            cuts.push((at[j] - at[i]) * (y - at[i + 1]) / (at[j + 1] - at[i + 1]) + at[i]);
          }
        }
      });
      cuts.sort(function (a, b) { return a - b; });
      var passed = 0;
      xs.forEach(function (x, column) {
        while (passed < cuts.length && cuts[passed] <= x) passed += 1;
        on[row * xs.length + column] = passed % 2;
      });
    });
    return on;
  }

  /* Twice the area an outline encloses, unsigned, in square degrees. */
  function lineArea(line) {
    var at = line.at, sum = 0;
    for (var i = 2; i < at.length; i += 2) sum += at[i - 2] * at[i + 1] - at[i] * at[i - 1];
    return Math.abs(sum);
  }

  function largestLine(lines) {
    return lines.reduce(function (best, line) {
      return !best || lineArea(line) > lineArea(best) ? line : best;
    }, null);
  }

  /* An outline cut to a box, by Sutherland and Hodgman: one pass a side. What
   * is cut runs on along the box's edge, which lies outside the frame. */
  function clippedRing(at, box) {
    for (var side = 0; side < 4; side++) {
      var axis = side % 2, limit = box[side], keepsLess = side > 1, out = [];
      for (var i = 0, j = at.length - 2; i < at.length; j = i, i += 2) {
        var a = at[j + axis], b = at[i + axis];
        var before = keepsLess ? a <= limit : a >= limit, now = keepsLess ? b <= limit : b >= limit;
        if (before !== now) {
          var t = (limit - a) / (b - a);
          out.push(at[j] + (at[i] - at[j]) * t, at[j + 1] + (at[i + 1] - at[j + 1]) * t);
        }
        if (now) out.push(at[i], at[i + 1]);
      }
      if (out.length < 6) return [];
      at = out;
    }
    return at;
  }

  /* ----------------------------------------------------------- the relief
   *
   * Two pictures made from the SRTM heights: the light and shade of the
   * hills, and a wash of colour by height. They are decoded once, and each
   * map takes from them the part under its frame, at no more dots than it is
   * printed with. Decoding a picture takes the browser a moment, so a map
   * drawn before it is done has its relief put in when it is, and what
   * exports a figure waits for that (mapReady).
   */
  var reliefPictures = null, reliefAsked = null;

  function loadRelief() {
    if (reliefAsked) return reliefAsked;
    var relief = (((GWT.data || {}).geo || {}).relief) || {};
    function decoded(b64) {
      return new Promise(function (resolve) {
        if (!b64 || typeof Image === 'undefined') { resolve(null); return; }
        var image = new Image();
        image.onload = function () { resolve(image); };
        image.onerror = function () { resolve(null); };
        image.src = 'data:image/jpeg;base64,' + b64;
      });
    }
    reliefAsked = Promise.all([decoded(relief.shade), decoded(relief.tint)]).then(function (made) {
      reliefPictures = { shade: made[0], tint: made[1] };
      return reliefPictures;
    });
    return reliefAsked;
  }

  /* The part of a relief picture under a box, as a PNG and the ground it
   * covers. The page draws its maps again at every keystroke, so the last few
   * are kept. */
  var reliefCrops = [];
  function reliefCrop(which, box, across, strength) {
    var name = [which, box, across, strength].join('/');
    var held = reliefCrops.filter(function (crop) { return crop.name === name; })[0];
    if (held) return held;
    var picture = (reliefPictures || {})[which];
    if (!picture || !picture.width) return null;
    var w = GWT.data.geo.basemap.relief.window;
    var dx = (w[2] - w[0]) / picture.width, dy = (w[3] - w[1]) / picture.height;
    var c0 = Math.max(Math.floor((box[0] - w[0]) / dx) - 2, 0);
    var c1 = Math.min(Math.floor((box[2] - w[0]) / dx) + 3, picture.width);
    var r0 = Math.max(Math.floor((w[3] - box[3]) / dy) - 2, 0);
    var r1 = Math.min(Math.floor((w[3] - box[1]) / dy) + 3, picture.height);
    if (c1 - c0 < 2 || r1 - r0 < 2) return null;
    var shrink = Math.min(1, across / (c1 - c0));
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round((c1 - c0) * shrink));
    canvas.height = Math.max(2, Math.round((r1 - r0) * shrink));
    var href;
    try {
      var pen = canvas.getContext('2d', { willReadFrequently: which === 'shade' });
      pen.imageSmoothingQuality = 'high';
      pen.drawImage(picture, c0, r0, c1 - c0, r1 - r0, 0, 0, canvas.width, canvas.height);
      if (which === 'shade') shadeOver(pen, canvas.width, canvas.height, strength);
      href = canvas.toDataURL('image/png');
    } catch (e) {
      /* a browser that will not hand a canvas back draws the map without */
      return null;
    }
    var crop = { name: name, href: href,
      box: [w[0] + c0 * dx, w[3] - r1 * dy, w[0] + c1 * dx, w[3] - r0 * dy] };
    reliefCrops = [crop].concat(reliefCrops).slice(0, 12);
    return crop;
  }

  /* The grey of the shade picture as light and shadow laid over what is
   * beneath it. `contrast` above one holds the faint slopes back: over level
   * ground they are the noise of the radar. A large picture keeps thirty-two
   * depths of shade, which the eye cannot tell from all of them and which
   * makes the PNG a third of the size. */
  function shadeOver(pen, wide, high, strength) {
    var image = pen.getImageData(0, 0, wide, high), px = image.data;
    var contrast = mapTable().relief.contrast, tones = new Uint8Array(256);
    var step = wide * high > 250000 ? 255 * strength / 32 : 1;
    for (var g = 0; g < 256; g++) {
      var deep = Math.pow(Math.abs((g - 128) / 127), contrast) * (g > 128 ? 0.75 : 1) * strength;
      tones[g] = Math.min(255, Math.round(Math.round(255 * deep / step) * step));
    }
    for (var i = 0; i < px.length; i += 4) {
      var grey = px[i], lit = grey > 128;
      px[i] = lit ? 255 : 41;
      px[i + 1] = lit ? 255 : 36;
      px[i + 2] = lit ? 255 : 51;
      px[i + 3] = tones[grey];
    }
    pen.putImageData(image, 0, 0);
  }

  /* What a figure is still waiting for, by the figure: a promise that settles
   * when nothing more will be drawn on it. */
  var mapWaits = new WeakMap();
  function mapReady(svg) { return mapWaits.get(svg) || Promise.resolve(); }

  /* --------------------------------------------------------- type and names */

  var typePen = null, typeWidths = {};

  /* How wide a line of type is, in points. */
  function typeWidth(text, size, weight, slant) {
    var key = (weight || '') + (slant || '') + text;
    if (typeWidths[key] === undefined) {
      if (typePen === null && typeof document !== 'undefined') {
        typePen = document.createElement('canvas').getContext('2d') || false;
      }
      if (!typePen) return textWidth(text, size) * (weight === 'bold' ? 1.12 : 1);
      typePen.font = (slant === 'italic' ? 'italic ' : '') + (weight === 'bold' ? '700 ' : '400 ') + '100px ' + FONT;
      var wide = typePen.measureText(text).width / 100;
      /* measured before the page's face has arrived it is another face */
      if (document.fonts && document.fonts.status !== 'loaded') return wide * size;
      typeWidths[key] = wide;
    }
    return typeWidths[key] * size;
  }

  /* Text broken into lines no wider than `room` points. */
  function typeLines(text, room, size) {
    return rowsOf(String(text || '').split(/\s+/).filter(Boolean), size, null, room);
  }

  /* Words set in rows no wider than `room`, as many to a row as it holds. */
  function rowsOf(words, size, weight, room) {
    var rows = [];
    words.forEach(function (word) {
      var longer = rows.length ? rows[rows.length - 1] + ' ' + word : word;
      if (rows.length && typeWidth(longer, size, weight) <= room) rows[rows.length - 1] = longer;
      else rows.push(word);
    });
    return rows;
  }

  /* The most rows a name or a title is broken into. An ellipsis says that the
   * rest of a longer one is left out. */
  var MOST_ROWS = 5;

  /* The words of a line of type, one wider than `widest` cut in pieces, and no
   * more of them than the most rows can hold. */
  function wordsOf(text, size, weight, widest) {
    var words = [], length = 0;
    String(text || '').split(/\s+/).filter(Boolean).every(function (word) {
      var across = typeWidth(word, size, weight), letters = Array.from(word);
      var step = Math.ceil(letters.length / Math.max(1, Math.ceil(across / widest)));
      for (var i = 0; i < letters.length; i += step) words.push(letters.slice(i, i + step).join(''));
      length += across;
      return length <= MOST_ROWS * widest;
    });
    return words;
  }

  /* The fewest rows no wider than `room`, none much shorter than another. */
  function evenRows(words, size, weight, room) {
    var rows = rowsOf(words, size, weight, room);
    while (rows.length > 1 && room > 12) {
      room -= 4;
      var closer = rowsOf(words, size, weight, room);
      if (closer.length > rows.length) break;
      rows = closer;
    }
    if (rows.length > MOST_ROWS) {
      rows = rows.slice(0, MOST_ROWS);
      rows[MOST_ROWS - 1] += '\u2026';
    }
    return rows;
  }

  /* A marker's name on one row, or on the fewest that suit a map `wide` points
   * across. A name written right across a map hides what the map is of. One
   * wider than two fifths of the frame is broken over two rows or three, and
   * over more only where three would still be wider than the frame. */
  function nameRows(text, size, weight, wide) {
    var widest = wide - 12, words = wordsOf(text, size, weight, widest);
    var room = Math.min(Math.max(0.4 * wide, 90), widest);
    while (room < widest && rowsOf(words, size, weight, room).length > 3) room = Math.min(room + 4, widest);
    return evenRows(words, size, weight, room);
  }

  function widestOf(rows, size, weight, slant) {
    return rows.reduce(function (most, row) {
      return Math.max(most, typeWidth(row, size, weight, slant));
    }, 0);
  }

  /* `count` numbers evenly spaced from `a` to `b`, both included. */
  function spread(a, b, count) {
    var out = [];
    for (var i = 0; i < count; i++) out.push(a + (b - a) * i / (count - 1));
    return out;
  }

  /* A name is told to be its own marker's when it is this much nearer to it, in
   * points, than to any other. */
  var TOLD_APART = 1;
  /* How far an area's name keeps from the markers, in points, where it can. */
  var AREA_OFF = 20;
  /* A leader is drawn to a marker only where no other lies this near its
   * middle: of two markers nearly on one spot nobody can say which it ends at. */
  var LEADER_TELLS = 5;
  /* How far off its marker a name with a leader is tried, in points from the
   * marker's edge, and in which directions. */
  var LEADER_REACHES = [10, 17, 26, 38, 52, 70];
  var LEADER_TURNS = [30, -30, 150, -150, 0, 180, 60, -60, 120, -120, 90, -90];
  /* A plate this near the middle of a marker, in points, covers part of it. */
  var MARKER_REACH = 7;
  /* A town's dot by its rank, in points across. */
  var TOWN_DOTS = [4.6, 3.6, 2.8, 1.9];

  /* The lower left of a name on each side of its marker, the best first. */
  function placesBeside(x, y, w, h, gap) {
    var d = gap * 0.72;
    return [[x + gap, y - h * 0.42], [x + d, y + d * 0.7], [x + d, y - h - d * 0.5],
      [x - gap - w, y - h * 0.42], [x - w - d, y + d * 0.7], [x - w - d, y - h - d * 0.5],
      [x - w / 2, y + gap], [x - w / 2, y - h - gap]];
  }

  /* How far a spot lies from the nearest side of a box. */
  function offBox(box, x, y) {
    return Math.hypot(Math.max(box[0] - x, 0, x - box[2]), Math.max(box[1] - y, 0, y - box[3]));
  }

  /* Whether a name in this box is as near to another marker as to its own. */
  function goesAstray(box, x, y, middles) {
    var own = offBox(box, x, y) + TOLD_APART;
    return middles.some(function (at) { return offBox(box, at[0], at[1]) < own; });
  }

  /* The ground two boxes share. */
  function sharedGround(a, b) {
    var w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    return w > 0 && h > 0 ? w * h : 0;
  }

  /* The shortest line from a marker's edge to a name's box: its two ends. */
  function leaderTo(box, x, y, radius) {
    var ex = Math.min(Math.max(x, box[0]), box[2]), ey = Math.min(Math.max(y, box[1]), box[3]);
    var far = Math.hypot(ex - x, ey - y), start = far > 0 ? Math.min(1, (radius + 0.5) / far) : 1;
    return [x + (ex - x) * start, y + (ey - y) * start, ex, ey];
  }

  /* Whether a line, [x0, y0, x1, y1], runs through a box. */
  function lineMeets(line, box) {
    var enters = 0, leaves = 1;
    [0, 1].forEach(function (axis) {
      var run = line[axis + 2] - line[axis] || 1e-12;
      var one = (box[axis] - line[axis]) / run, two = (box[axis + 2] - line[axis]) / run;
      enters = Math.max(enters, Math.min(one, two));
      leaves = Math.min(leaves, Math.max(one, two));
    });
    return enters <= leaves;
  }

  /* The ground a thin line covers, as small boxes end to end. */
  function boxesAlong(line) {
    var steps = Math.max(2, Math.ceil(Math.hypot(line[2] - line[0], line[3] - line[1]) / 2));
    return spread(0, 1, steps).map(function (t) {
      var x = line[0] + (line[2] - line[0]) * t, y = line[1] + (line[3] - line[1]) * t;
      return [x - 1, y - 1, x + 1, y + 1];
    });
  }

  /* Where names go on one map, so that no two of them share the ground and
   * each is read as its own marker's: NameBoard in the Python engine, with its
   * costs. `taken` holds what a name may not touch: other names, their leaders,
   * the inset, the scale bar. `marks` holds the ground under each marker, which
   * it may not touch either, and may not stand nearer to than to its own.
   * `dots` are the lines it should keep off but may break. */
  function nameBoard(wide, high, toPoints) {
    var taken = [], marks = [], dots = {}, CELL = 16;
    /* the names with no leader, and how far each is from its own marker */
    var besideOwn = [];

    function take(x0, y0, x1, y1) { taken.push([x0, y0, x1, y1]); }

    /* A marker, and the ground under it. */
    function mark(x, y, radius) { marks.push([x - radius, y - radius, x + radius, y + radius]); }

    /* A line of the ground as it lies on the map, points closer than `apart`
     * left out. */
    function drawn(line, apart) {
      var at = line.at, out = [], last = null;
      for (var i = 0; i < at.length; i += 2) {
        var point = toPoints(at[i], at[i + 1]);
        if (last && i < at.length - 2 && Math.abs(point[0] - last[0]) < apart &&
            Math.abs(point[1] - last[1]) < apart) continue;
        out.push(point);
        last = point;
      }
      return out;
    }

    function avoid(line) {
      var points = drawn(line, 1.5);
      for (var i = 1; i < points.length; i++) {
        var a = points[i - 1], b = points[i];
        if (Math.max(a[0], b[0]) < 0 || Math.min(a[0], b[0]) > wide ||
            Math.max(a[1], b[1]) < 0 || Math.min(a[1], b[1]) > high) continue;
        var count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.5));
        for (var k = 0; k < count; k++) {
          var x = a[0] + (b[0] - a[0]) * k / count, y = a[1] + (b[1] - a[1]) * k / count;
          var cell = Math.floor(x / CELL) + ' ' + Math.floor(y / CELL);
          (dots[cell] = dots[cell] || []).push(x, y);
        }
      }
    }

    function fits(box, margin, among) {
      if (box[0] < 3 || box[1] < 3 || box[2] > wide - 3 || box[3] > high - 3) return false;
      return !(among || taken.concat(marks)).some(function (b) {
        return box[0] - margin < b[2] && box[2] + margin > b[0] &&
          box[1] - margin < b[3] && box[3] + margin > b[1];
      });
    }

    /* Whether a town's dot has room here: on no name and no plate, off the
     * other markers by `beside_` of their size, and not where it would take
     * another's name. */
    function dotFits(x, y, radius, beside_) {
      return fits([x - radius, y - radius, x + radius, y + radius], 0, taken) &&
        marks.every(function (b) {
          return Math.hypot((b[0] + b[2]) / 2 - x, (b[1] + b[3]) / 2 - y) >=
            (b[2] - b[0]) / 2 * (beside_ || 1) + radius;
        }) && besideOwn.every(function (name) { return offBox(name.box, x, y) >= name.own + TOLD_APART; });
    }

    /* All the ground that is taken but that of the marker here, and the middles
     * of the other markers. */
    function othersThan(x, y) {
      function isOther(b) {
        return Math.abs(b[0] + b[2] - 2 * x) + Math.abs(b[1] + b[3] - 2 * y) > 0.01;
      }
      var there = marks.filter(isOther);
      return { ground: taken.filter(isOther).concat(there),
        middles: there.map(function (b) { return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; }) };
    }

    function crossings(box) {
      var count = 0;
      for (var cx = Math.floor(box[0] / CELL); cx <= Math.floor(box[2] / CELL); cx++) {
        for (var cy = Math.floor(box[1] / CELL); cy <= Math.floor(box[3] / CELL); cy++) {
          var here = dots[cx + ' ' + cy] || [];
          for (var i = 0; i < here.length; i += 2) {
            if (here[i] > box[0] && here[i] < box[2] && here[i + 1] > box[1] &&
                here[i + 1] < box[3]) count += 1;
          }
        }
      }
      return count;
    }

    /* The lower left of a name beside a marker, or null for no room. The
     * marker's own ground does not keep its own name away. A place that is as
     * near to another marker is no room: the name would be read as that one's. */
    function beside(x, y, w, h, gap) {
      var others = othersThan(x, y), best = null, least = Infinity;
      placesBeside(x, y, w, h, gap).forEach(function (at, order) {
        var box = [at[0], at[1], at[0] + w, at[1] + h];
        if (!fits(box, 1, others.ground) || goesAstray(box, x, y, others.middles)) return;
        var cost = order * 0.8 + crossings(box) * 1.5;
        if (cost < least) { best = box; least = cost; }
      });
      if (best) takeName(best, null, x, y);
      return best;
    }

    /* The ground of a name and of its leader. */
    function takeLeader(box, line) { [box].concat(boxesAlong(line)).forEach(function (b) { taken.push(b); }); }

    /* The ground of a marker's name, and of its leader where it has one. */
    function takeName(box, line, x, y) {
      if (line) { takeLeader(box, line); return; }
      taken.push(box);
      besideOwn.push({ box: box, own: offBox(box, x, y) });
    }

    /* What takes everything placed from now on off the board again. */
    function held() {
      var rows = [taken, marks, besideOwn], counts = rows.map(function (row) { return row.length; });
      return function () { rows.forEach(function (row, i) { row.length = counts[i]; }); };
    }

    /* How much ground a ring covers on this map, in square points. */
    function groundOf(line) {
      return lineArea(lineOf(drawn(line, 0))) / 2;
    }

    /* The lower left of a name a little way off a marker, ring by ring. On a
     * phone's map the rings are closer in: a leader a third of the map long
     * leads nowhere. */
    function placesOff(x, y, w, h, radius) {
      return LEADER_REACHES.map(function (off) {
        var reach = radius + Math.max(off * Math.min(1, wide / 400), 8);
        /* the leader meets the name at its nearest corner, or at the middle of
         * its nearest side */
        return LEADER_TURNS.map(function (turn) {
          var dx = reach * Math.cos(turn * RADIAN), dy = reach * Math.sin(turn * RADIAN);
          return [x + dx - w * (dx > 1 ? 0 : dx < -1 ? 1 : 0.5), y + dy - h * (dy > 1 ? 0 : dy < -1 ? 1 : 0.5)];
        });
      });
    }

    /* A name a little way off its marker and the leader that ties the two,
     * { box, line }, or null for no room. The leader runs over no name, no
     * plate and no other marker. */
    function withLeader(x, y, w, h, radius) {
      var others = othersThan(x, y);
      /** @type {any} */
      var found = null;
      if (others.middles.some(function (at) { return Math.hypot(at[0] - x, at[1] - y) < LEADER_TELLS; })) return null;
      placesOff(x, y, w, h, radius).some(function (ring) {
        var least = Infinity;
        ring.forEach(function (at, order) {
          var box = [at[0], at[1], at[0] + w, at[1] + h];
          if (!fits(box, 1)) return;
          var line = leaderTo(box, x, y, radius);
          var cost = order * 0.8 + crossings(box) * 1.5 + (goesAstray(box, x, y, others.middles) ? 4 : 0);
          if (cost < least && !others.ground.some(function (b) { return lineMeets(line, b); })) {
            found = { box: box, line: line };
            least = cost;
          }
        });
        return !!found;
      });
      if (found) takeName(found.box, found.line, x, y);
      return found;
    }

    /* Where a name that has to be written covers least, on a map with no room
     * for it: inside the frame and off its own marker, with a leader where it
     * is not beside it or another marker is as near. */
    function leastCovering(x, y, w, h, gap, radius) {
      var others = othersThan(x, y), own = [x - radius, y - radius, x + radius, y + radius];
      var near = placesBeside(x, y, w, h, gap), least = Infinity;
      /** @type {any} */
      var found = null;
      [].concat.apply(near, placesOff(x, y, w, h, radius)).forEach(function (at, order) {
        var px = Math.min(Math.max(at[0], 3), Math.max(wide - 3 - w, 3));
        var py = Math.min(Math.max(at[1], 3), Math.max(high - 3 - h, 3));
        var box = [px, py, px + w, py + h], line = null;
        if (sharedGround(box, own) > 0) return;
        var cost = others.ground.reduce(function (sum, b) { return sum + sharedGround(box, b); }, 0) * 4 + order * 0.01;
        if (order >= near.length || goesAstray(box, x, y, others.middles)) {
          line = leaderTo(box, x, y, radius);
          cost += Math.hypot(line[2] - line[0], line[3] - line[1]) * 0.2 +
            others.ground.filter(function (b) { return lineMeets(line, b); }).length * 3 +
            /* one too short to see says nothing */
            (order < near.length ? 40 : 0);
        }
        if (cost < least) { found = { box: box, line: line }; least = cost; }
      });
      if (found) takeName(found.box, found.line, x, y);
      return found;
    }

    /* The middle of a name on an area: well inside it, clear of its edge. The
     * middle itself is on the area. A name with most of its letters there and
     * its middle over the border was read as the neighbour's. */
    function inside(lines, w, h, need) {
      var parts = lines.map(function (line) { return drawn(line, 1.2); });
      var every = [].concat.apply([], parts);
      var xs = every.map(function (at) { return at[0]; }), ys = every.map(function (at) { return at[1]; });
      function least(values) { return values.reduce(function (a, b) { return Math.min(a, b); }, Infinity); }
      function most(values) { return values.reduce(function (a, b) { return Math.max(a, b); }, -Infinity); }
      var x0 = Math.max(least(xs), w / 2 + 3), x1 = Math.min(most(xs), wide - w / 2 - 3);
      var y0 = Math.max(least(ys), h / 2 + 3), y1 = Math.min(most(ys), high - h / 2 - 3);
      if (x1 < x0 || y1 < y0) return null;
      var shapes = parts.map(function (part) { return lineOf(part); });
      var some = every.filter(function (_, i) { return i % Math.max(1, Math.floor(every.length / 400)) === 0; });
      var spots = [];
      spread(y0, y1, 17).forEach(function (cy) {
        spread(x0, x1, 17).forEach(function (cx) {
          /* how much of the name's own box lies on the area */
          var held = 0;
          [-0.48, -0.24, 0, 0.24, 0.48].forEach(function (fx) {
            if (insideAny(cx + fx * w, cy - 0.4 * h, shapes)) held += 0.1;
            if (insideAny(cx + fx * w, cy + 0.4 * h, shapes)) held += 0.1;
          });
          if (held < need - 1e-9 || !insideAny(cx, cy, shapes)) return;
          /* and how far its middle is from the edge */
          var edge = Infinity;
          some.forEach(function (at) {
            edge = Math.min(edge, (cx - at[0]) * (cx - at[0]) + (cy - at[1]) * (cy - at[1]));
          });
          spots.push({ x: cx, y: cy, score: held * 60 + Math.min(Math.sqrt(edge), 60) * 0.55 });
        });
      });
      spots.sort(function (a, b) { return b.score - a.score; });
      /* beside a marker only where the area has no other room for it: the name of
       * the district beside a site's star was read as the site's */
      var found = null;
      [AREA_OFF, 1].some(function (off) {
        return spots.some(function (spot) {
          var box = [spot.x - w / 2, spot.y - h / 2, spot.x + w / 2, spot.y + h / 2];
          if (!fits(box, 1) || !fits(box, off, marks)) return false;
          take(box[0], box[1], box[2], box[3]);
          found = [spot.x, spot.y];
          return true;
        });
      });
      return found;
    }

    /* The middle and the angle of a name that follows a line, or null: a
     * stretch as long as the name, straight enough to be read along, with the
     * name set just above it. The line's meanders are smoothed out first: a
     * name follows the river, not each of its bends. */
    function along(line, w, h) {
      var raw = drawn(line, 0.5), far = distances(raw);
      if (raw.length < 2 || far[far.length - 1] < w) return null;
      var course = [];
      for (var at = 0; at < far[far.length - 1]; at += 2) course.push(pointAt(raw, far, at));
      var reach = Math.max(1, Math.min(Math.floor(course.length / 6), Math.floor(h * 1.6)));
      var sums = [[0, 0]];
      course.forEach(function (point, i) {
        sums.push([sums[i][0] + point[0], sums[i][1] + point[1]]);
      });
      var smooth = course.map(function (_, i) {
        var low = Math.max(i - reach, 0), top = Math.min(i + reach + 1, course.length);
        return [(sums[top][0] - sums[low][0]) / (top - low), (sums[top][1] - sums[low][1]) / (top - low)];
      });
      far = distances(smooth);
      var length = far[far.length - 1], best = null, leastCost = Infinity;
      if (length < w * 1.1) return null;
      for (var start = 0; start < length - w; start += Math.max(w * 0.35, 6)) {
        var nine = spread(start, start + w, 9).map(pointOnCourse);
        if (nine.some(outOfFrame)) continue;
        var dx = nine[8][0] - nine[0][0], dy = nine[8][1] - nine[0][1], chord = Math.hypot(dx, dy);
        if (chord < 0.86 * w) continue;
        var angle = Math.atan2(dy, dx);
        if (angle > Math.PI / 2) angle -= Math.PI; else if (angle < -Math.PI / 2) angle += Math.PI;
        var cos = Math.cos(angle), sin = Math.sin(angle);
        var mx = mean(nine, 0), my = mean(nine, 1), rise = 0;
        /* above the highest the line itself rises off the chord */
        for (var i = 0; i < raw.length; i++) {
          var tx = raw[i][0] - mx, ty = raw[i][1] - my, off = ty * cos - tx * sin;
          if (off > rise && off < h * 2.5 && Math.abs(tx * cos + ty * sin) < w / 2) rise = off;
        }
        mx -= sin * (rise + 1.6 + h / 2);
        my += cos * (rise + 1.6 + h / 2);
        var boxes = spread(-w / 2, w / 2, Math.max(3, Math.floor(w / h) + 1)).map(boxAlong(mx, my, cos, sin, h));
        if (!boxes.every(clearByHalf)) continue;
        var cost = (1 - chord / w) * 60 + Math.abs(angle) * 4 + rise;
        boxes.forEach(function (box) { cost += crossings(box) * 0.6; });
        if (cost < leastCost) { best = { x: mx, y: my, angle: angle, boxes: boxes }; leastCost = cost; }
      }
      if (best) best.boxes.forEach(function (box) { take(box[0], box[1], box[2], box[3]); });
      return best;

      function pointOnCourse(d) { return pointAt(smooth, far, d); }
    }

    function outOfFrame(point) {
      return point[0] < 4 || point[0] > wide - 4 || point[1] < 4 || point[1] > high - 4;
    }
    function clearByHalf(box) { return fits(box, 0.5); }
    function boxAlong(mx, my, cos, sin, h) {
      return function (d) {
        return [mx + cos * d - h * 0.55, my + sin * d - h * 0.55,
          mx + cos * d + h * 0.55, my + sin * d + h * 0.55];
      };
    }

    return { wide: wide, high: high, taken: taken, marks: marks, take: take, mark: mark, avoid: avoid, fits: fits,
      dotFits: dotFits, takeLeader: takeLeader, withLeader: withLeader, leastCovering: leastCovering,
      crossings: crossings, beside: beside, inside: inside, along: along, groundOf: groundOf, held: held };
  }

  function mean(points, k) {
    return points.reduce(function (sum, point) { return sum + point[k]; }, 0) / points.length;
  }

  /* How far along a line each of its points is. */
  function distances(points) {
    var far = [0];
    for (var i = 1; i < points.length; i++) {
      far.push(far[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    return far;
  }

  function pointAt(points, far, d) {
    var low = 0, top = far.length - 1;
    while (top - low > 1) {
      var half = (low + top) >> 1;
      if (far[half] <= d) low = half; else top = half;
    }
    var gap = far[top] - far[low], t = gap > 0 ? Math.min(1, Math.max(0, (d - far[low]) / gap)) : 0;
    return [points[low][0] + (points[top][0] - points[low][0]) * t,
      points[low][1] + (points[top][1] - points[low][1]) * t];
  }

  /* ------------------------------------------------------------ the frame */

  /* The shapes of the table's markers, `size` points across as matplotlib
   * draws them, with the white edge that lifts them off the ground. */
  function mapMarker(x, y, shape, size, fill, edge, edgeWidth) {
    var r = size / 2, d = '', paint = { fill: fill, stroke: edge || 'none', 'stroke-width': edgeWidth || 0,
      'stroke-linejoin': 'miter' };
    if (shape === '*') {
      for (var k = 0; k < 10; k++) {
        var reach = k % 2 ? r * 0.381966 : r, turn = k * Math.PI / 5;
        d += (k ? 'L' : 'M') + tenth(x + reach * Math.sin(turn), 100) + ' ' + tenth(y - reach * Math.cos(turn), 100);
      }
    } else if (shape === '^') {
      d = 'M' + tenth(x, 100) + ' ' + tenth(y - r, 100) + 'l' + r + ' ' + size + 'h' + -size;
    } else if (shape === 's') {
      d = 'M' + tenth(x - r, 100) + ' ' + tenth(y - r, 100) + 'h' + size + 'v' + size + 'h' + -size;
    } else if (shape === 'D') {
      var half = size * Math.SQRT1_2;
      d = 'M' + tenth(x, 100) + ' ' + tenth(y - half, 100) + 'l' + half + ' ' + half + 'l' + -half + ' ' + half +
        'l' + -half + ' ' + -half;
    } else {
      return svgEl('circle', Object.assign({ cx: tenth(x, 100), cy: tenth(y, 100),
        r: shape === '.' ? r / 2 : r }, paint));
    }
    return svgEl('path', Object.assign({ d: d + 'Z' }, paint));
  }

  function tenth(value, parts) {
    var p = parts || 10;
    return Math.round(value * p) / p;
  }

  /* The marker a kind of thing has on every map: [shape, colour, size]. */
  function markerStyle(kind) {
    var known = mapTable().markers;
    return known[kind] || known.other;
  }

  /* The map inside one frame: MapSheet in the Python engine, without its
   * page. `spec`: `host`, a group whose units are points and whose origin is
   * the frame's upper left corner; `page`, the page of mapPage or reportPage
   * it lies on; `wide` and `high`, the frame in points;
   * `box`, the ground it shows, in degrees; for a map in a UTM zone's metres
   * `zone` and `extent`, the frame's limits in them; `right`, the points of
   * page to the right of the frame; and `plain`, for a map that carries nothing
   * of the region. */
  function mapFrame(spec) {
    var box = spec.box, wide = spec.wide, high = spec.high, zone = spec.zone || null;
    var extent = spec.extent || box;
    var table = mapTable(), colours = table.colours, sizes = Object.assign({}, table.type);
    Object.keys(sizes).forEach(function (kind) { sizes[kind] = nameSize(spec.page, sizes[kind]); });
    var dots = TOWN_DOTS.map(function (dot) { return tenth(dot * spec.page.names, 100); });
    var widthKm = zone ? (extent[2] - extent[0]) / 1000 : boxWidthKm(box);
    var detail = detailFor(widthKm);
    var ground = !spec.plain && groundCovers(box) ? theGround() : null;
    var kx = wide / (extent[2] - extent[0]), ky = high / (extent[3] - extent[1]);
    var waits = [], cornersTaken = [];
    /* the towns whose dot has its ground already, and those with a name */
    var townsKept = [], townsNamed = [];
    /* whether names are only being tried on the board: see onTrial */
    var trying = false;
    /* whether anything on the map is the boundaries': a border, the name of a
     * district or a chiefdom, or the thumbnail of the country */
    var bounded = false;

    /* longitude and latitude to points from the frame's lower left */
    function toPoints(lon, lat) {
      if (!zone) return [(lon - extent[0]) * kx, (lat - extent[1]) * ky];
      var at = C.geographicToUtm(lat, lon, zone);
      return [(at.easting - extent[0]) * kx, (at.northing - extent[1]) * ky];
    }
    var board = nameBoard(wide, high, toPoints);

    /* Whether a spot of the frame, in points from its lower left, lies on the
     * land, on the country or across its border: read from a grid of about
     * three points, which is enough for a name to keep off a shore by. */
    var masks = {}, columns = Math.max(2, Math.round(wide / 3)), rows = Math.max(2, Math.round(high / 3));
    function lies(on, x, y) {
      if (!masks[on]) {
        masks[on] = gridOn(ground[on], spread(box[0], box[2], columns), spread(box[1], box[3], rows));
      }
      var column = Math.round(x / wide * (columns - 1)), row = Math.round(y / high * (rows - 1));
      return column >= 0 && row >= 0 && column < columns && row < rows &&
        masks[on][row * columns + column] === 1;
    }

    /* a little more than the frame shows: what a line is cut to */
    var over = [(box[2] - box[0]) * 0.05 + 0.0005, (box[3] - box[1]) * 0.05 + 0.0005];
    var near = [box[0] - over[0], box[1] - over[1], box[2] + over[0], box[3] + over[1]];

    clipSeq += 1;
    var clipId = 'gwt-map-' + clipSeq;
    spec.host.appendChild(svgEl('clipPath', { id: clipId }, [
      svgEl('rect', { x: 0, y: 0, width: tenth(wide), height: tenth(high) })]));
    var held = svgEl('g', { 'clip-path': 'url(#' + clipId + ')' });
    spec.host.appendChild(held);
    /* from the ground up; only the data answers the pointer */
    var layer = {};
    ['ground', 'data', 'grid', 'over', 'marks', 'names'].forEach(function (name) {
      layer[name] = svgEl('g', name === 'data' ? null : { 'pointer-events': 'none' });
      held.appendChild(layer[name]);
    });
    layer.top = svgEl('g', { 'pointer-events': 'none' });
    spec.host.appendChild(layer.top);

    /* --- lines and outlines --- */

    /* Part of a line as path data. A point within a third of a point of the
     * last one drawn is left out: it is a tenth of a millimetre on paper, and
     * the country's rivers have sixty thousand of them. */
    function trace(at, from, to, closed) {
      var d = '', lastX = 0, lastY = 0;
      for (var i = from; i < to; i += 2) {
        var x, y;
        if (zone) {
          var point = toPoints(at[i], at[i + 1]);
          x = point[0]; y = high - point[1];
        } else {
          x = (at[i] - extent[0]) * kx; y = high - (at[i + 1] - extent[1]) * ky;
        }
        if (i > from && i < to - 2 && Math.abs(x - lastX) < 0.35 && Math.abs(y - lastY) < 0.35) continue;
        d += (i > from ? 'L' : 'M') + Math.round(x * 10) / 10 + ' ' + Math.round(y * 10) / 10;
        lastX = x; lastY = y;
      }
      return closed ? d + 'Z' : d;
    }

    function within(b) {
      return b[0] >= near[0] && b[1] >= near[1] && b[2] <= near[2] && b[3] <= near[3];
    }

    function areaPath(lines) {
      var d = '';
      lines.forEach(function (line) {
        if (!boxesMeet(line.box, near)) return;
        var at = within(line.box) ? line.at : clippedRing(line.at, near);
        if (at.length > 4) d += trace(at, 0, at.length, true);
      });
      return d;
    }

    function linePath(lines) {
      var d = '';
      lines.forEach(function (line) {
        if (!boxesMeet(line.box, near)) return;
        var at = line.at, last = at.length - 2, start = -1;
        if (within(line.box)) { d += trace(at, 0, at.length); return; }
        for (var i = 0; i < last; i += 2) {
          var seen = Math.min(at[i], at[i + 2]) <= near[2] && Math.max(at[i], at[i + 2]) >= near[0] &&
            Math.min(at[i + 1], at[i + 3]) <= near[3] && Math.max(at[i + 1], at[i + 3]) >= near[1];
          if (seen && start < 0) start = i;
          if (!seen && start >= 0) { d += trace(at, start, i + 2); start = -1; }
        }
        if (start >= 0) d += trace(at, start, at.length);
      });
      return d;
    }

    function fill(host, lines, paint) {
      var d = areaPath(lines);
      if (!d) return null;
      var path = svgEl('path', Object.assign({ d: d, 'fill-rule': 'evenodd' }, paint));
      host.appendChild(path);
      return path;
    }

    function stroke(host, lines, colour, width, paint) {
      var d = linePath(lines);
      if (!d) return;
      host.appendChild(svgEl('path', Object.assign({ d: d, fill: 'none', stroke: colour,
        'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, paint)));
    }

    /* A dash pattern is in points, as the table writes it. */
    function dashed(kind) {
      return { 'stroke-dasharray': table.dashes[kind].join(' '), 'stroke-linecap': 'butt' };
    }

    /* --- the ground --- */

    function relief(host, which, strength) {
      var picture = svgEl('image', { 'data-relief': which, preserveAspectRatio: 'none',
        opacity: which === 'tint' ? 0.75 : null });
      host.appendChild(picture);
      function put() {
        var crop = reliefCrop(which, near, spec.dots || 1000, strength);
        if (!crop) { picture.remove(); return; }
        var b = crop.box, nw = toPoints(b[0], b[3]), ne = toPoints(b[2], b[3]);
        var sw = toPoints(b[0], b[1]), se = toPoints(b[2], b[1]);
        /* The picture is square to the meridians and a UTM frame is not
         * quite: it is turned and sheared to fit its corners, which over a
         * survey is right to a few metres, and a cell of it is 165. */
        var across = [(ne[0] - nw[0] + se[0] - sw[0]) / 2, (nw[1] - ne[1] + sw[1] - se[1]) / 2];
        var down = [(sw[0] - nw[0] + se[0] - ne[0]) / 2, (nw[1] - sw[1] + ne[1] - se[1]) / 2];
        var midX = (nw[0] + ne[0] + sw[0] + se[0]) / 4, midY = high - (nw[1] + ne[1] + sw[1] + se[1]) / 4;
        picture.setAttribute('href', crop.href);
        if (zone) {
          picture.setAttribute('width', '100');
          picture.setAttribute('height', '100');
          picture.setAttribute('transform', 'matrix(' + [across[0] / 100, across[1] / 100, down[0] / 100,
            down[1] / 100, midX - across[0] / 2 - down[0] / 2, midY - across[1] / 2 - down[1] / 2].join(' ') + ')');
        } else {
          picture.setAttribute('x', String(tenth(midX - across[0] / 2, 100)));
          picture.setAttribute('y', String(tenth(midY - down[1] / 2, 100)));
          picture.setAttribute('width', String(tenth(across[0], 100)));
          picture.setAttribute('height', String(tenth(down[1], 100)));
        }
      }
      if (reliefPictures) put(); else waits.push(loadRelief().then(put));
    }

    /* The sea, the land on it and, on a reference map, the wash of colour. */
    function drawGround(options) {
      var land = (options || {}).land || MAP_LAND;
      layer.ground.appendChild(svgEl('rect', { x: 0, y: 0, width: tenth(wide), height: tenth(high),
        fill: ground ? MAP_SEA : land }));
      if (!ground) return;
      fill(layer.ground, ground.land, { fill: land, 'data-ground': 'land' });
      if ((options || {}).reliefColour) relief(layer.ground, 'tint');
    }

    /* What lies over the data: the ground across the border, the shading, the
     * water, the roads and the borders. `thematic` is a map whose colours are
     * its subject: the ground across the border is outside the data there, and
     * is painted out. `surface` is a survey's, which goes over the water, whose
     * edge is no better placed than the pegs are, and under the roads. */
    function reference(options) {
      var o = Object.assign({ borders: ['chiefdom', 'district'], roads: true, rivers: true }, options);
      var top = layer.over;
      if (!ground) {
        if (o.surface) top.appendChild(o.surface);
        return;
      }
      if (o.thematic) fill(top, ground.abroad, { fill: MAP_FOREIGN_LAND, 'data-ground': 'abroad' });
      var strength = o.relief === undefined
        ? table.relief[o.thematic ? 'thematic' : 'reference'] * reliefFades(widthKm) : o.relief;
      if (strength) relief(top, 'shade', strength);
      if (!o.thematic) {
        fill(top, ground.abroad, { fill: MAP_FOREIGN_LAND, 'fill-opacity': 0.45, 'data-ground': 'abroad' });
      }
      if (o.rivers) {
        /* under the sea and the wide water: a centre line stops at the shore */
        var named = [], unnamed = [];
        riversShown(detail).forEach(function (river) {
          (river.name ? named : unnamed).push.apply(river.name ? named : unnamed, river.lines);
        });
        stroke(top, unnamed, colours.river, detail.river_width * 0.6, { 'data-ground': 'stream' });
        stroke(top, named, colours.river, detail.river_width, { 'data-ground': 'river' });
      }
      /* the sea again, cut round the land, so that no fill and no shading
       * runs over the shore */
      top.appendChild(svgEl('path', {
        d: 'M-90-90H' + tenth(wide + 90) + 'V' + tenth(high + 90) + 'H-90Z' + areaPath(ground.land),
        'fill-rule': 'evenodd', fill: MAP_SEA, 'data-ground': 'sea' }));
      fill(top, wideWater(detail), { fill: colours.water, stroke: colours.river, 'stroke-width': 0.25,
        'data-ground': 'water' });
      if (o.surface) top.appendChild(o.surface);
      if (o.roads) {
        ['tertiary', 'secondary', 'primary', 'trunk'].forEach(function (kind) {
          var width = detail.roads[kind];
          if (!width) return;
          if (width >= 1) {
            stroke(top, ground.roads[kind], colours.road_case, width + 1, { 'stroke-opacity': 0.85 });
          }
          stroke(top, ground.roads[kind], colours[kind], width, { 'data-ground': kind });
          keepNamesOffRoad(kind, width);
        });
      }
      ['chiefdom', 'district'].forEach(function (kind) {
        if (o.borders.indexOf(kind) >= 0) drawBorder(top, kind);
      });
      bounded = bounded || ['border'].concat(o.borders).some(function (kind) {
        return drawnIn(ground.borders[kind], box);
      });
      stroke(top, ground.borders.border, colours.border_band, table.lines.border_band, { 'stroke-opacity': 0.35 });
      drawBorder(top, 'border');
      stroke(top, shoreLines(detail), colours.coast, table.lines.coast, { 'data-ground': 'coast' });
      keepNamesOff(['border'].concat(o.borders));
      ground.land.forEach(avoid);
    }

    /* The roads and the borders as lines alone, over a picture whose colours
     * are what the figure is about. The roads are all one grey, so that none
     * reads as a value or as a line the figure has found, and the shore and
     * the rivers are left to the figure: a terrain analysis has a sea and
     * streams of its own, and two sets of blue lines cannot be told apart. */
    function outline() {
      if (!ground) return;
      ['tertiary', 'secondary', 'primary', 'trunk'].forEach(function (kind) {
        var width = detail.roads[kind];
        if (!width) return;
        stroke(layer.over, ground.roads[kind], colours.road_case, width + 0.9, { 'stroke-opacity': 0.6 });
        stroke(layer.over, ground.roads[kind], colours.road_plain, width * 0.8, { 'data-ground': kind });
        keepNamesOffRoad(kind, width);
      });
      drawBorder(layer.over, 'district');
      drawBorder(layer.over, 'border');
      keepNamesOff(['district', 'border']);
    }

    function drawBorder(host, kind) {
      stroke(host, ground.borders[kind], colours[kind], table.lines[kind],
        Object.assign({ 'data-ground': kind + '-border' }, dashed(kind)));
    }

    function avoid(line) { if (boxesMeet(line.box, box)) board.avoid(line); }

    /* a name may cross a thin road and still be read, not a thick one */
    function keepNamesOffRoad(kind, width) { if (width >= 1) ground.roads[kind].forEach(avoid); }

    function keepNamesOff(kinds) {
      kinds.forEach(function (kind) { ground.borders[kind].forEach(avoid); });
    }

    /* --- the data --- */

    /* A GeoJSON area. With `title` it says its name under the pointer. */
    function area(geometry, paint, title) {
      var path = fill(layer.data, ringLines(geometry), paint);
      if (path && title) path.appendChild(svgEl('title', { text: title }));
      return path;
    }

    /* Outlines of the ground's own, filled as data. */
    function lines(rings, paint) { return fill(layer.data, rings, paint); }

    /* --- names --- */

    /* Type centred on a spot in points from the frame's lower left. */
    function write(x, y, rows, size, colour, options) {
      var o = options || {}, cy = high - y;
      var line = svgEl('text', { 'text-anchor': 'middle', 'font-size': size, fill: colour,
        'font-weight': o.weight === 'bold' ? 700 : null, 'font-style': o.slant || null,
        stroke: '#FFFFFF', 'stroke-width': o.halo || 1.9, 'stroke-opacity': 0.8,
        'stroke-linejoin': 'round', 'paint-order': 'stroke',
        'data-name': o.name || rows.join(' '), 'data-kind': o.kind || null,
        transform: o.angle ? 'rotate(' + tenth(-o.angle / RADIAN) + ' ' + tenth(x) + ' ' + tenth(cy) + ')' : null });
      rows.forEach(function (row, i) {
        var at = { x: tenth(x), y: tenth(cy + (i - (rows.length - 1) / 2) * size * 1.12 + size * 0.35) };
        if (rows.length === 1) {
          line.setAttribute('x', String(at.x));
          line.setAttribute('y', String(at.y));
          line.textContent = row;
        } else {
          line.appendChild(svgEl('tspan', { x: at.x, y: at.y, text: row }));
        }
      });
      (o.host || layer.names).appendChild(line);
    }

    /* A marker, and the ground under it kept clear of names. One with a title
     * answers the pointer, so that it says its name under it. */
    function marker_(lon, lat, shape, size, colour, options) {
      var at = toPoints(lon, lat), o = options || {}, across = tenth(size * spec.page.names, 100);
      var node = mapMarker(at[0], high - at[1], shape, across, colour, o.edge || '#FFFFFF', 1);
      if (o.title) {
        node.appendChild(svgEl('title', { text: o.title }));
        node.setAttribute('pointer-events', 'all');
      }
      if (o.kind) node.setAttribute('data-marker', o.kind);
      layer.marks.appendChild(node);
      keepClear(lon, lat, across / 2);
    }

    /* No name within `radius` points of a marker drawn here, and none that
     * would be read as this marker's when it is another's. */
    function keepClear(lon, lat, radius) {
      var at = toPoints(lon, lat);
      board.mark(at[0], at[1], radius);
    }

    /* A name beside its marker, or a little way off with a leader line. It is
     * left out where there is room for neither, and always where it could only
     * be read as another marker's. `must` writes it all the same, where it
     * covers least: the names of the site and of the recommended point are not
     * ones to leave out. With `leader` false it is beside the marker or
     * nowhere. */
    function markerName(lon, lat, text, size, colour, options) {
      var o = options || {}, gap = o.gap || 5, at = toPoints(lon, lat), x = at[0], y = at[1];
      var rows = nameRows(text, size, o.weight, wide);
      if (!rows.length || x < 0 || x > wide || y < 0 || y > high) return false;
      var w = widestOf(rows, size, o.weight) + 2, h = size * (1.05 + 1.12 * (rows.length - 1));
      var box = board.beside(x, y, w, h, gap), line = null;
      if (!box && (o.leader !== false || o.must)) {
        var here = board.marks.filter(function (b) {
          return Math.abs(b[0] + b[2] - 2 * x) + Math.abs(b[1] + b[3] - 2 * y) <= 0.01;
        });
        var radius = here.length ? Math.max.apply(null, here.map(function (b) { return (b[2] - b[0]) / 2; })) :
          Math.max(gap - 2.6, 1);
        var found = board.withLeader(x, y, w, h, radius) ||
          (o.must ? board.leastCovering(x, y, w, h, gap, radius) : null);
        if (found) { box = found.box; line = found.line; }
      }
      if (!box) return false;
      if (trying) return true;
      if (line) leader(line, colour, text);
      write(box[0] + w / 2, box[1] + h / 2, rows, size, colour, Object.assign({}, o, { name: text }));
      return true;
    }

    /* The thin line from a marker to a name that stands off it, edged in white
     * so that it can be followed over what it crosses. It lies under every
     * name. */
    function leader(line, colour, name) {
      var ends = { x1: tenth(line[0], 100), y1: tenth(high - line[1], 100),
        x2: tenth(line[2], 100), y2: tenth(high - line[3], 100) };
      layer.names.insertBefore(svgEl('g', { 'data-leader': name }, [
        svgEl('line', Object.assign({ stroke: '#FFFFFF', 'stroke-opacity': 0.8, 'stroke-width': 1.7 }, ends)),
        svgEl('line', Object.assign({ stroke: colour, 'stroke-width': 0.7 }, ends))]), layer.names.firstChild);
    }

    /* A name on an area, on one line or two, where it fits inside. */
    function areaName(lines, text, size, colour, options) {
      var o = options || {}, words = text.split(' '), forms = [[text]];
      if (words.length > 1) {
        var best = null;
        for (var i = 1; i < words.length; i++) {
          var pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
          if (!best || Math.abs(pair[0].length - pair[1].length) <
              Math.abs(best[0].length - best[1].length)) best = pair;
        }
        forms.push(best);
      }
      var shown = lines.filter(function (line) { return boxesMeet(line.box, box); });
      return shown.length > 0 && forms.some(function (rows) {
        var w = widestOf(rows, size, o.weight, o.slant) + 2, h = size * 1.12 * rows.length;
        var at = board.inside(shown, w, h, o.need || 0.6);
        if (at) write(at[0], at[1], rows, size, colour, o);
        bounded = bounded || !!at;
        return !!at;
      });
    }

    /* The towns to this rank on this map, largest first, and where. */
    function townsHere(rank) {
      return ground.places.filter(function (place) {
        return place.rank <= rank && (place.home || place.rank <= 1) && place.lon > box[0] && place.lon < box[2] &&
          place.lat > box[1] && place.lat < box[3];
      }).map(function (place) { return { place: place, at: toPoints(place.lon, place.lat) }; });
    }

    /* The ground of the capital's and the district headquarters' dots, before
     * any name is written. A reader finds a place by them. A town stands on one
     * spot, while the name of a site or of a district can go to any side of it.
     * One is left out only where the site's star, which fills about six tenths
     * of its ground, would hide it. */
    function keepHeadquarters() {
      if (!ground) return;
      townsHere(1).forEach(function (town) {
        var radius = dots[town.place.rank] / 2;
        if (!town.place.home || !board.dotFits(town.at[0], town.at[1], radius, 0.6)) return;
        board.mark(town.at[0], town.at[1], radius);
        townsKept.push(town.place);
      });
    }

    /* The towns and villages, largest first, as many as can be read. */
    function places(options) {
      if (!ground) return;
      var o = options || {}, most = o.most === undefined ? detail.places : o.most, shown = 0;
      townsHere(o.rank === undefined ? detail.place_rank : o.rank).forEach(function (town) {
        if (shown < most && nameTown(town)) shown += 1;
      });
    }

    /* One town, its dot and its name, if there is room for both. */
    function nameTown(town) {
      var place = town.place, at = town.at, dot = dots[place.rank], kept = townsKept.indexOf(place) >= 0;
      if (townsNamed.indexOf(place) >= 0) return true;
      if (!kept && !board.dotFits(at[0], at[1], dot / 2)) return false;
      var tone = !place.home ? colours.country_name : place.rank < 3 ? colours.town : colours.village;
      var size = [sizes.capital, sizes.city, sizes.town, sizes.village][place.rank];
      if (!markerName(place.lon, place.lat, place.name, size, tone,
        { weight: place.rank ? null : 'bold', gap: dot / 2 + 2.6, kind: 'place', leader: kept })) return false;
      if (!kept) board.mark(at[0], at[1], dot / 2);
      townsNamed.push(place);
      if (trying) return true;
      layer.marks.appendChild(mapMarker(at[0], high - at[1], place.rank ? 'o' : 's', dot,
        place.rank === 1 || place.rank === 2 ? '#FFFFFF' : tone, place.rank < 3 ? tone : null, 0.9));
      return true;
    }

    function riverNames(options) {
      if (!ground) return;
      var most = (options || {}).most || detail.river_names, size = sizes.river, shown = 0;
      ground.rivers.filter(function (river) { return river.name.length > 2; }).map(function (river) {
        return { river: river, shown: river.lines.reduce(function (sum, line) {
          return sum + lengthShown(line);
        }, 0) };
      }).filter(function (row) { return row.shown > 0; })
        .sort(function (a, b) { return b.shown - a.shown; })
        .forEach(function (row) {
          if (shown >= most) return;
          var w = typeWidth(row.river.name, size, null, 'italic') + 3;
          var named = row.river.lines.filter(function (line) { return boxesMeet(line.box, box); })
            .sort(function (a, b) { return b.at.length - a.at.length; })
            .some(function (line) {
              var at = board.along(line, w, size);
              if (at) {
                write(at.x, at.y, [row.river.name], size, colours.river_name,
                  { slant: 'italic', angle: at.angle, halo: 1.6, kind: 'river' });
              }
              return !!at;
            });
          if (named) shown += 1;
        });
    }

    function lengthShown(line) {
      if (!boxesMeet(line.box, box)) return 0;
      var here = 0;
      for (var i = 0; i < line.at.length; i += 2) {
        if (line.at[i] > box[0] && line.at[i] < box[2] &&
            line.at[i + 1] > box[1] && line.at[i + 1] < box[3]) here += 1;
      }
      return here > 1 ? lineKm(line) * here / (line.at.length / 2) : 0;
    }

    /* The districts, the lit ones first and in the site's red, and the
     * headquarters' names. A district with little more ground than its name
     * covers is named beside it, and those and the headquarters come first: few
     * places will do for them. The other names have a whole district to stand
     * in. */
    function districtNames(home) {
      if (!ground) return;
      var lit = home || [], size = sizes.district, rows = ground.districts.map(function (district) {
        var isHome = lit.indexOf(district.name.toLowerCase()) >= 0, big = largestLine(district.rings);
        var colour = isHome ? MAP_SITE : colours.district_name;
        return { home: isHome, size: lineArea(big),
          small: board.groundOf(big) <= 3 * typeWidth(district.name, size, 'bold') * size * 1.12,
          inside: function () {
            return areaName(district.rings, district.name, size, colour,
              { weight: 'bold', need: 0.7, kind: 'district' });
          },
          beside: function () { return outsideName(district.rings, district.name, size, colour); } };
      });
      crowdedNames(rows.filter(function (row) { return row.small; })
        .sort(function (a, b) { return a.size - b.size; }).map(function (row) { return row.beside; }));
      rows.filter(function (row) { return !row.small; })
        .sort(function (a, b) { return a.home !== b.home ? (a.home ? -1 : 1) : b.size - a.size; })
        .forEach(function (row) { if (!row.inside()) row.beside(); });
    }

    /* The headquarters' names, and those of the `small` districts, given as what
     * names each, the smallest first. On the Freetown peninsula they all want
     * the same ground, and which of them find room turns on which goes first. So
     * a few orders are tried, and the one that leaves out least is drawn. A
     * headquarters weighs more than a district: a reader finds a place by it. */
    function crowdedNames(small) {
      var towns = townsHere(1).filter(function (town) { return townsKept.indexOf(town.place) >= 0; })
        .map(function (town) { return { weight: 2, name: function () { return nameTown(town); } }; });
      var areas = small.map(function (name) { return { weight: 1, name: name }; });
      var best = towns, least = Infinity;
      [towns.slice(0, 1).concat(areas, towns.slice(1)), areas.slice(0, 1).concat(towns, areas.slice(1)),
        towns.concat(areas)].some(function (order) {
        var lost = onTrial(function () {
          return order.reduce(function (sum, one) { return sum + (one.name() ? 0 : one.weight); }, 0);
        });
        if (lost < least) { best = order; least = lost; }
        return !lost;
      });
      best.forEach(function (one) { one.name(); });
    }

    /* What `place` returns. The names it places are tried on the board, and not
     * drawn. */
    function onTrial(place) {
      var back = board.held(), named = townsNamed.length;
      trying = true;
      var got = place();
      trying = false;
      townsNamed.length = named;
      back();
      return got;
    }

    /* The chiefdoms of a local map, largest first, each only where its name
     * has room on it. */
    function chiefdomNames() {
      if (!ground) return;
      ground.chiefdoms.filter(function (area_) {
        return area_.rings.some(function (ring) { return lineReachesBox(ring, box); });
      }).map(function (area_) {
        return { name: area_.name, rings: area_.rings, size: lineArea(largestLine(area_.rings)) };
      }).sort(function (a, b) { return b.size - a.size; }).forEach(function (area_) {
        areaName(area_.rings, C.chiefdomLabel(area_.name), sizes.chiefdom, colours.chiefdom_name,
          { slant: 'italic', need: 0.85, kind: 'chiefdom' });
      });
    }

    /* A name an area is too small for, set beside it with a leader. On ground
     * of the country it would say that ground is its own, so it stands at sea or
     * abroad, in two rows or in three, and its leader runs over no other name.
     * The leader starts in the middle of the area, or elsewhere on it where the
     * site's own marker or name stands in the way. */
    function outsideName(lines, text, size, colour) {
      var big = largestLine(lines), b = big.box, starts = [middleOf(big)];
      [0.5, 0.25, 0.75].forEach(function (u) {
        [0.5, 0.25, 0.75].forEach(function (v) {
          var at = [b[0] + (b[2] - b[0]) * u, b[1] + (b[3] - b[1]) * v];
          if (insideLine(at[0], at[1], big)) starts.push(at);
        });
      });
      var spots = starts.map(function (at) { return toPoints(at[0], at[1]); });
      /* the nearest place first, from whichever of these spots it is near: with
       * all the places round the middle tried before the next spot, a name
       * stood a quarter of the map away */
      return [16, 26, 38, 52, 68, 86, 106].some(function (far) {
        return spots.some(function (at) { return nameFrom(at, far * Math.min(1, wide / 400), text, size, colour); });
      });
    }

    /* The outside name whose leader starts at this spot, if one has room. The
     * leader is shorter on a phone's map: a third of the map long, it leads
     * nowhere. */
    function nameFrom(at, reach, text, size, colour) {
      if (!(at[0] > 6 && at[0] < wide - 6 && at[1] > 6 && at[1] < high - 6)) return false;
      var words = text.split(' ');
      var forms = words.length < 3 ? [[text]] : [[words.slice(0, -1).join(' '), words[words.length - 1]], words];
      return forms.some(function (rows) {
        var w = widestOf(rows, size, 'bold') + 2, h = size * 1.12 * rows.length;
        return [200, 180, 225, 160, 240, 255, 140, 20, 340, 45, 315, 90, 270].some(function (turn) {
          var cos = Math.cos(turn * RADIAN), sin = Math.sin(turn * RADIAN);
          var cx = at[0] + cos * (reach + w / 2 * Math.abs(cos)), cy = at[1] + sin * (reach + h / 2 * Math.abs(sin));
          cx = Math.min(Math.max(cx, 3.5 + w / 2), wide - 3.5 - w / 2);
          var spot = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
          if (!board.fits(spot, 1.5) || board.crossings(spot) > 3) return false;
          var claimed = spread(spot[0], spot[2], 5).some(function (x) {
            return spread(spot[1], spot[3], 3).some(function (y) { return lies('country', x, y); });
          });
          if (claimed) return false;
          var line = [at[0], at[1], Math.min(Math.max(at[0], spot[0]), spot[2]),
            Math.min(Math.max(at[1], spot[1]), spot[3])];
          if (Math.hypot(line[2] - at[0], line[3] - at[1]) < 8 ||
            board.taken.some(function (box_) { return lineMeets(line, box_); })) return false;
          board.takeLeader(spot, line);
          if (trying) return true;
          leader(line, colour, text);
          write(cx, cy, rows, size, colour, { weight: 'bold', name: text, kind: 'district' });
          bounded = true;
          return true;
        });
      });
    }

    /* Guinea, Liberia and the ocean, on the ground they name. The bundled
     * ground has one outline for the two neighbours. Their border lies between
     * Foya in Liberia, 8.36 north, and Nongoa in Guinea, 8.51 north, and falls
     * away to the south east of there: neither name is written near it. */
    function countryNames() {
      if (!ground) return;
      wideName('GUINEA', [-10.9, 10.2], function (lon, lat) { return lat > 8.6; });
      wideName('LIBERIA', [-10.2, 6.95], function (lon, lat) { return lat < (lon < -10 ? 8.3 : 8); });
      var sea = [], land = [];
      spread(0, high, 36).forEach(function (y) {
        spread(0, wide, 36).forEach(function (x) { (lies('land', x, y) ? land : sea).push({ at: [x, y] }); });
      });
      if (sea.length > 0.06 * 36 * 36) seaName(sea, land);
    }

    /* A country's name, letters apart, as near `target` as there is room on
     * the ground that `isIts` says is that country's. */
    function wideName(text, target, isIts) {
      var spaced = text.split('').join(' '), size = sizes.country, w = typeWidth(spaced, size, 'bold') + 4;
      var want = toPoints(target[0], target[1]), least = Infinity;
      /** @type {any} */
      var best = null;
      spread(0, high, 34).forEach(function (y) {
        spread(0, wide, 34).forEach(function (x) {
          var far = Math.hypot(x - want[0], y - want[1]);
          if (far >= least) return;
          var spot = [x - w / 2, y - size, x + w / 2, y + size];
          if (!board.fits(spot, 2)) return;
          far += board.crossings(spot) * 12;
          var lat = box[1] + y / high * (box[3] - box[1]);
          if (far >= least || !spread(x - w / 2, x + w / 2, 5).every(function (at) {
            return lies('abroad', at, y) && isIts(box[0] + at / wide * (box[2] - box[0]), lat);
          })) return;
          best = { at: [x, y], spot: spot };
          least = far;
        });
      });
      if (!best) return;
      board.take(best.spot[0], best.spot[1], best.spot[2], best.spot[3]);
      write(best.at[0], best.at[1], [spaced], size, colours.country_name,
        { weight: 'bold', name: text, kind: 'country' });
    }

    function seaName(sea, land) {
      var rows = ['Atlantic', 'Ocean'], size = sizes.sea;
      var w = typeWidth(rows[0], size, null, 'italic') + 6, h = size * 2.4;
      sea.forEach(function (spot) {
        spot.far = Infinity;
        land.forEach(function (other) {
          var dy = (spot.at[1] - other.at[1]) * 1.4, dx = spot.at[0] - other.at[0];
          spot.far = Math.min(spot.far, dx * dx + dy * dy);
        });
        spot.far = Math.sqrt(spot.far);
      });
      sea.sort(function (a, b) { return Math.min(b.far, 70) - Math.min(a.far, 70); });
      for (var i = 0; i < sea.length && sea[i].far >= w / 2; i++) {
        var at = sea[i].at, spot = [at[0] - w / 2, at[1] - h / 2, at[0] + w / 2, at[1] + h / 2];
        if (!board.fits(spot, 2) || !openSea(at)) continue;
        board.take(spot[0], spot[1], spot[2], spot[3]);
        write(at[0], at[1], rows, size, colours.sea_name, { slant: 'italic', halo: 1.2, kind: 'sea' });
        return;
      }
    }

    /* Whether a place at sea is the ocean and not an estuary. The coast faces
     * south-west, so from the ocean nothing but water lies that way. */
    function openSea(at) {
      var lon = box[0] + at[0] / wide * (box[2] - box[0]), lat = box[1] + at[1] / high * (box[3] - box[1]);
      return !spread(0, 0.7, 36).some(function (away) {
        return insideAny(lon - away, lat - away, ground.land);
      });
    }

    function peaks() {
      if (!ground) return;
      ground.peaks.forEach(function (peak) {
        var lon = peak[1], lat = peak[2];
        if (!(lon > box[0] && lon < box[2] && lat > box[1] && lat < box[3])) return;
        if (markerName(lon, lat, peak[0] + ' ' + S.thousands(Math.round(peak[3])) + ' m', LEAST_TYPE, colours.peak,
          { kind: 'peak' })) {
          var at = toPoints(lon, lat);
          layer.marks.appendChild(mapMarker(at[0], high - at[1], '^', 3.8, colours.peak));
          keepClear(lon, lat, 3);
        }
      });
    }

    /* --- the furniture --- */

    /* The lower left of a box this size in a corner of the map, or in the middle
     * of its lower or upper edge. */
    function plateAt(name, w, h) {
      return { name: name, x: /left/.test(name) ? 0 : /right/.test(name) ? wide - w : (wide - w) / 2,
        y: /lower/.test(name) ? 0 : high - h };
    }

    /* The corner where a box this size, in points, hides least, its lower left,
     * and how many markers it covers there. A marker under it is the worst
     * thing it can hide, then the room for a marker's name beside it, then
     * land: a corner of open sea is where a reader loses nothing. */
    function bestCorner(w, h, spots, among, gone) {
      var least = Infinity;
      /** @type {any} */
      var best = null;
      among.filter(function (name) { return gone.indexOf(name) < 0; }).forEach(function (name, order) {
        var place = plateAt(name, w, h), x = place.x, y = place.y;
        /* how far each marker is outside the box, in fractions of the map */
        var off = (spots || []).map(function (spot) {
          var at = toPoints(spot[0], spot[1]);
          return Math.max((x - at[0]) / wide, (at[0] - x - w) / wide, (y - at[1]) / high, (at[1] - y - h) / high);
        });
        var hidden = off.filter(function (far) { return far < 0.04; }).length;
        var under = (spots || []).filter(function (spot) {
          var at = toPoints(spot[0], spot[1]);
          return Math.max(x - at[0], at[0] - x - w, y - at[1], at[1] - y - h) < MARKER_REACH;
        }).length;
        var close = off.some(function (far) { return far < 0.2; });
        var land = 0;
        if (ground) {
          spread(x, x + w, 12).forEach(function (px) {
            spread(y, y + h, 12).forEach(function (py) { if (lies('land', px, py)) land += 1; });
          });
        }
        var cost = under * 1000 + hidden * 100 + (close ? 12 : 0) + land / 14.4 + order * 0.1;
        if (cost < least) { least = cost; best = { name: name, x: x, y: y, under: under }; }
      });
      return best || { name: among[0], x: 0, y: 0, under: 0 };
    }

    /* A corner that is taken from here on, and kept clear of names. */
    function reserve(at, w, h) {
      cornersTaken.push(at.name);
      board.take(at.x, at.y, at.x + w, at.y + h);
      return at;
    }

    /* The scale bar's plate and the arrow's: their size, and the corners each
     * may take, the usual one first. */
    function plates() {
      return [
        { w: scaleLength(widthKm) / widthKm * wide + 34, h: 23,
          among: ['lower left', 'lower right', 'upper left', 'upper right'] },
        { w: 22, h: 34, among: ['upper right', 'upper left', 'lower right', 'lower left'] }];
    }

    /* How many markers the bar and the arrow cover with these corners gone. */
    function platesCover(spots, gone) {
      return plates().reduce(function (covered, one) {
        var at = bestCorner(one.w, one.h, spots, one.among, gone);
        gone = gone.concat(at.name);
        return covered + at.under;
      }, 0);
    }

    function plate(at, w, h, name) {
      var group = svgEl('g', { 'data-furniture': name,
        transform: 'translate(' + tenth(at.x) + ' ' + tenth(high - at.y - h) + ')' });
      group.appendChild(svgEl('rect', { width: tenth(w), height: tenth(h), fill: '#FFFFFF', 'fill-opacity': 0.88 }));
      layer.top.appendChild(group);
      return group;
    }

    /* The scale bar and the arrow, each on the corner that hides least, on a
     * plate: a bar laid straight on a map with roads and rivers in it is one
     * more line among them. The bar is cut in four, so that a distance can be
     * counted off it. */
    function scaleAndNorth(spots) {
      var km = scaleLength(widthKm), bar = km / widthKm * wide, two = plates(), w = two[0].w, h = two[0].h;
      /* where a marker stands in every corner that is left, in the middle of the
       * lower or the upper edge, before it covers one */
      function placed(one) {
        var at = bestCorner(one.w, one.h, spots, one.among, cornersTaken);
        var edge = at.under ? bestCorner(one.w, one.h, spots, ['lower middle', 'upper middle'], cornersTaken) : at;
        return reserve(edge.under < at.under ? edge : at, one.w, one.h);
      }
      var group = plate(placed(two[0]), w, h, 'scale');
      var left = (w - bar) / 2 - bar * 0.02, foot = h * 0.76, thick = h * 0.17;
      for (var i = 0; i < 4; i++) {
        group.appendChild(svgEl('rect', { x: tenth(left + bar * i / 4, 100), y: tenth(foot - thick, 100),
          width: tenth(bar / 4, 100), height: tenth(thick, 100), fill: i % 2 ? '#FFFFFF' : MAP_INK,
          stroke: MAP_INK, 'stroke-width': 0.5 }));
      }
      var inMetres = km < 1, unit = inMetres ? 1000 : 1, half = C.formatG(km * unit / 2), whole = C.formatG(km * unit);
      var last = whole + (inMetres ? ' m' : ' km'), wideLast = typeWidth(last, 6.2);
      /* on a bar this short "25" and "50 km" would read as 2550 km: the number
       * alone stands over the end of the bar there, and its unit after it */
      var on = bar / 2 < (typeWidth(half, 6.2) + wideLast) / 2 + 4 ? (wideLast - typeWidth(whole, 6.2)) / 2 : 0;
      [[0, '0'], [bar / 2, half], [bar + on, last]].forEach(function (mark) {
        group.appendChild(svgEl('text', { x: tenth(left + mark[0]), y: tenth(foot - thick * 1.7),
          'text-anchor': 'middle', 'font-size': 6.2, fill: MAP_INK, text: mark[1] }));
      });

      var arrow = plate(placed(two[1]), 22, 34, 'north');
      var base = 34 * 0.88, tip = 34 * 0.32, notch = base - (base - tip) * 0.22;
      [1, -1].forEach(function (side) {
        arrow.appendChild(svgEl('path', { d: 'M11 ' + tenth(tip) + 'L' + tenth(11 + side * 5.28) + ' ' + tenth(base) +
          'L11 ' + tenth(notch) + 'Z', fill: side > 0 ? MAP_INK : '#FFFFFF', stroke: MAP_INK, 'stroke-width': 0.5,
          'stroke-linejoin': 'round' }));
      });
      arrow.appendChild(svgEl('text', { x: 11, y: 9.6, 'text-anchor': 'middle', 'font-size': 7.6,
        'font-weight': 700, fill: MAP_INK, text: 'N' }));
    }

    /* The corner where a thumbnail covers no marker, and leaves the bar and the
     * arrow a corner where they cover no more than without it; or null. */
    function insetCorner(w, h, spots) {
      var corners = ['lower right', 'upper left', 'lower left', 'upper right'];
      var without = platesCover(spots, cornersTaken);
      while (corners.length) {
        var at = bestCorner(w, h, spots, corners, cornersTaken);
        if (at.under) return null;
        if (platesCover(spots, cornersTaken.concat(at.name)) <= without) return at;
        corners.splice(corners.indexOf(at.name), 1);
      }
      return null;
    }

    /* A thumbnail of the country with this map's ground marked on it. It is
     * left out where it would cover a marker or push the scale bar or the arrow
     * onto one: a covered point is gone, and nothing on the map would say so.
     * So it is on a map of most of the country, which shows where it is. */
    function inset(spots) {
      if (!ground) return;
      var land = boxOfLines(ground.country);
      var shown = [Math.max(box[0], land[0]), Math.max(box[1], land[1]), Math.min(box[2], land[2]),
        Math.min(box[3], land[3])];
      if ((shown[2] - shown[0]) * (shown[3] - shown[1]) > 0.5 * (land[2] - land[0]) * (land[3] - land[1])) return;
      var w = wide * 0.27, type = nameSize(spec.page, 6.4);
      type = Math.min(type, type * (w - 6) / typeWidth('Sierra Leone', type, 'bold'));
      /* a degree of latitude on it, in points */
      var degree = w / ((land[2] - land[0] + 0.24) * Math.cos((land[1] + land[3]) / 2 * RADIAN));
      /* more room above, for the name of the country over its straight
       * northern border, and over this map's own ground where that reaches
       * past it; none past the ground that is known, which ends in Guinea and
       * was drawn there with a sea and a coast */
      var view = [land[0] - 0.12, land[1] - 0.12, land[2] + 0.12,
        Math.min(Math.max(land[3] + Math.max(0.42, (type + 3) / degree), box[3] + 0.4), ground.window[3])];
      var h = w * (view[3] - view[1]) / ((view[2] - view[0]) * Math.cos((view[1] + view[3]) / 2 * RADIAN));
      var at = insetCorner(w + 10, h + 10, spots);
      if (!at) return;
      bounded = true;
      reserve(at, w + 10, h + 10);
      var group = svgEl('g', { 'data-furniture': 'inset',
        transform: 'translate(' + tenth(at.x + 5) + ' ' + tenth(high - at.y - 5 - h) + ')' });
      layer.top.appendChild(group);
      clipSeq += 1;
      var id = 'gwt-map-' + clipSeq;
      group.appendChild(svgEl('clipPath', { id: id }, [
        svgEl('rect', { width: tenth(w), height: tenth(h) })]));
      var body = svgEl('g', { 'clip-path': 'url(#' + id + ')' });
      group.appendChild(body);
      body.appendChild(svgEl('rect', { width: tenth(w), height: tenth(h), fill: MAP_SEA }));
      var sx = w / (view[2] - view[0]), sy = h / (view[3] - view[1]);
      function small(lines, closed) {
        var d = '';
        lines.forEach(function (line) {
          var last = null;
          if (!boxesMeet(line.box, view)) return;
          for (var i = 0; i < line.at.length; i += 2) {
            var x = tenth((line.at[i] - view[0]) * sx), y = tenth((view[3] - line.at[i + 1]) * sy);
            if (last && i < line.at.length - 2 && Math.abs(x - last[0]) < 0.5 && Math.abs(y - last[1]) < 0.5) continue;
            d += (last ? 'L' : 'M') + x + ' ' + y;
            last = [x, y];
          }
          if (closed) d += 'Z';
        });
        return d;
      }
      var shore = small(ground.land.filter(function (line) {
        return Math.max(line.box[2] - line.box[0], line.box[3] - line.box[1]) > 0.05;
      }), true);
      body.appendChild(svgEl('path', { d: shore, fill: MAP_FOREIGN_LAND }));
      body.appendChild(svgEl('path', { d: small(ground.country, true), fill: '#FFFFFF', 'data-ground': 'country' }));
      body.appendChild(svgEl('path', { d: small(ground.borders.district), fill: 'none',
        stroke: colours.district, 'stroke-width': 0.35 }));
      body.appendChild(svgEl('path', { d: small(ground.borders.border), fill: 'none',
        stroke: colours.border, 'stroke-width': 0.8 }));
      body.appendChild(svgEl('path', { d: shore, fill: 'none', stroke: colours.coast, 'stroke-width': 0.5 }));
      if (Math.max(box[2] - box[0], box[3] - box[1]) > 0.24) {
        body.appendChild(svgEl('rect', { x: tenth((box[0] - view[0]) * sx), y: tenth((view[3] - box[3]) * sy),
          width: tenth((box[2] - box[0]) * sx), height: tenth((box[3] - box[1]) * sy),
          fill: MAP_SITE, 'fill-opacity': 0.13, stroke: MAP_SITE, 'stroke-width': 1.2, 'data-here': 'box' }));
      } else {
        body.appendChild(svgEl('circle', { cx: tenth(((box[0] + box[2]) / 2 - view[0]) * sx),
          cy: tenth((view[3] - (box[1] + box[3]) / 2) * sy), r: 2.5, fill: MAP_SITE, stroke: '#FFFFFF',
          'stroke-width': 0.9, 'data-here': 'dot' }));
      }
      body.appendChild(svgEl('text', { x: tenth(w / 2), y: tenth(h * 0.035 + type * 0.8), 'text-anchor': 'middle',
        'font-size': tenth(type), 'font-weight': 700, fill: MAP_INK, stroke: '#FFFFFF', 'stroke-width': 1.6,
        'paint-order': 'stroke', text: 'Sierra Leone' }));
      group.appendChild(svgEl('rect', { width: tenth(w), height: tenth(h), fill: 'none', stroke: '#7A7A7A',
        'stroke-width': 0.8 }));
    }

    /* The grid of whole minutes over the data and under the ground's own
     * lines, its numbers outside the frame, and the frame. The latitudes lie
     * on their side, as on a printed sheet, and give their margin to the map.
     * A panel half the page wide takes half as many (`few`), and so does any
     * map too narrow for its numbers to stand side by side. */
    function graticule(few) {
      var span = Math.max(extent[2] - extent[0], extent[3] - extent[1]);
      var step = graticuleStep(few ? span * 2 : span);
      if (!few && step * kx < 5 + widestOf(graticuleTicks(extent[0], extent[2], step).map(function (lon) {
        return degreeLabel(lon, 'lon');
      }), 6.4)) step = graticuleStep(span * 2);
      var lons = graticuleTicks(extent[0], extent[2], step), lats = graticuleTicks(extent[1], extent[3], step);
      /* two numbers that meet at the corner of the frame: one gives way, on
       * the side that has the more of them */
      var corner = lons.length && lats.length && (lons[0] - extent[0]) * kx < half(lons[0], 'lon') - 2 &&
        (lats[0] - extent[1]) * ky < half(lats[0], 'lat') - 2;
      lons.forEach(function (lon, i) {
        var x = tenth((lon - extent[0]) * kx, 100);
        gridLine({ x1: x, y1: 0, x2: x, y2: tenth(high, 100) },
          { x1: x, y1: tenth(high, 100), x2: x, y2: tenth(high + 3, 100) });
        if (!i && corner && lats.length <= lons.length) return;
        /* the last number is moved in from the edge of the page, or left out
         * where it would then run into the one before it */
        var at = spec.right === undefined ? x : Math.min(x, tenth(wide + spec.right - half(lon, 'lon') - 1, 100));
        var clear = !i || at - half(lon, 'lon') > (lons[i - 1] - extent[0]) * kx + half(lons[i - 1], 'lon') + 3;
        if (at === x || clear) gridLabel(degreeLabel(lon, 'lon'), at, high + 10, null);
      });
      lats.forEach(function (lat, i) {
        var y = tenth(high - (lat - extent[1]) * ky, 100);
        gridLine({ x1: 0, y1: y, x2: tenth(wide, 100), y2: y }, { x1: -3, y1: y, x2: 0, y2: y });
        if (i || !corner || lats.length <= lons.length) {
          gridLabel(degreeLabel(lat, 'lat'), -5, y, 'rotate(-90 -5 ' + y + ')');
        }
      });
      function half(at, axis) { return typeWidth(degreeLabel(at, axis), few ? 6 : 6.4) / 2; }
      function gridLine(across, tick) {
        layer.grid.appendChild(svgEl('line', Object.assign(across,
          { stroke: '#000000', 'stroke-opacity': 0.125, 'stroke-width': 0.5 })));
        layer.top.appendChild(svgEl('line', Object.assign(tick, { stroke: MAP_INK_FAINT, 'stroke-width': 0.6 })));
      }
      function gridLabel(text, x, y, turned) {
        layer.top.appendChild(svgEl('text', { x: x, y: tenth(y), 'text-anchor': 'middle',
          'font-size': few ? 6 : 6.4, fill: MAP_INK_MUTED, transform: turned,
          'data-graticule': turned ? 'lat' : 'lon', text: text }));
      }
    }

    function neatline() {
      layer.top.appendChild(svgEl('rect', { width: tenth(wide), height: tenth(high), fill: 'none',
        stroke: MAP_COAST, 'stroke-width': 0.9 }));
    }

    return {
      box: box, ground: ground, detail: detail, layer: layer, board: board, waits: waits, widthKm: widthKm,
      page: spec.page, bounded: function () { return bounded; },
      toPoints: toPoints, drawGround: drawGround, reference: reference, outline: outline, area: area, lines: lines,
      marker: marker_, markerName: markerName, write: write, places: places, riverNames: riverNames,
      keepHeadquarters: keepHeadquarters,
      districtNames: districtNames, chiefdomNames: chiefdomNames, countryNames: countryNames, peaks: peaks,
      scaleAndNorth: scaleAndNorth, inset: inset, graticule: graticule, neatline: neatline,
    };
  }

  /* A round bar length at roughly a quarter of the frame. */
  function scaleLength(widthKm) {
    var target = widthKm / 4;
    if (!(target > 0)) return 1;
    var power = Math.pow(10, Math.floor(Math.log10(target)));
    return power * ([5, 4, 2, 1].filter(function (times) { return power * times <= target; })[0] || 1);
  }

  /* The middle of an outline by its area, or the mean of its corners where
   * that lies outside it. */
  function middleOf(line) {
    var at = line.at, area = 0, x = 0, y = 0;
    for (var i = 2; i < at.length; i += 2) {
      var cross = at[i - 2] * at[i + 1] - at[i] * at[i - 1];
      area += cross;
      x += (at[i - 2] + at[i]) * cross;
      y += (at[i - 1] + at[i + 1]) * cross;
    }
    x /= 3 * area;
    y /= 3 * area;
    if (insideLine(x, y, line)) return [x, y];
    var sumX = 0, sumY = 0;
    for (var k = 0; k < at.length; k += 2) { sumX += at[k]; sumY += at[k + 1]; }
    return [sumX / (at.length / 2), sumY / (at.length / 2)];
  }

  /* --------------------------------------------------------------- the key */

  /* What a map of this window draws of the ground, for its key, the areas and
   * then the lines: key_for_ground in the Python engine. Asked with what the
   * map gives reference(), {thematic, roads, rivers}, or with `plain` for
   * outline(), whose roads are all of one grey and which draws no water. An
   * area or a line is keyed where a part of it is drawn in the window, and
   * nowhere else. The shore is the edge of the sea, and the key draws it
   * there. */
  function keyForGround(box, borders, options) {
    if (!groundCovers(box)) return [];
    var o = Object.assign({ thematic: false, roads: true, rivers: true, plain: false }, options);
    var ground = theGround(), table = mapTable(), detail = detailFor(boxWidthKm(box)), keys = [];
    if (o.thematic && areaIn(ground.abroad, box)) {
      keys.push({ label: C.phrase('maps.key_abroad'), kind: 'area', colour: MAP_FOREIGN_LAND });
    }
    if (!o.plain && areaIn(ground.land, box, true)) {
      keys.push({ label: C.phrase('maps.key_sea'), kind: 'area', colour: MAP_SEA, edge: table.colours.coast });
    }
    if (!o.plain && areaIn(wideWater(detail), box)) {
      keys.push({ label: C.phrase('maps.key_water'), kind: 'area', colour: table.colours.water,
        edge: table.colours.river });
    }
    if (o.plain && roadsShown(box)) {
      keys.push({ label: C.phrase('maps.key_road'), kind: 'line', colour: table.colours.road_plain, width: 1.3 });
    } else if (o.roads && !o.plain) {
      [['trunk', C.phrase('maps.key_trunk')], ['primary', C.phrase('maps.key_primary')],
        ['secondary', C.phrase('maps.key_secondary')], ['tertiary', C.phrase('maps.key_tertiary')]]
        .forEach(function (road) {
          if (detail.roads[road[0]] && drawnIn(ground.roads[road[0]], box)) {
            keys.push({ label: road[1], kind: 'line', colour: table.colours[road[0]],
              width: detail.roads[road[0]] + 0.3 });
          }
        });
    }
    if (o.rivers && !o.plain && riverLineShown(detail, box)) {
      keys.push({ label: C.phrase('maps.key_river'), kind: 'line', colour: table.colours.river,
        width: detail.river_width + 0.4 });
    }
    [['border', C.phrase('maps.key_border')], ['district', C.phrase('maps.key_district')],
      ['chiefdom', C.phrase('maps.key_chiefdom')]].forEach(function (border) {
      if ((border[0] === 'border' || borders.indexOf(border[0]) >= 0) &&
          drawnIn(ground.borders[border[0]], box)) {
        keys.push({ label: border[1], kind: 'line', colour: table.colours[border[0]],
          width: table.lines[border[0]] + 0.2, dashes: table.dashes[border[0]] });
      }
    });
    return keys;
  }

  /* Whose data a map of this window shows of the ground, a line to a source:
   * credits_for_ground in the Python engine. The boundaries where a border is
   * drawn in the window, and on a map that names districts or chiefdoms or has
   * the thumbnail of the country (`named`), whose sheet takes the line off again
   * where none found room. The relief unless the map has none of it
   * (`relief: false`): the wash of colour, or on a `thematic` map the shading
   * alone, which a narrow map is without. `plain` is for outline() with the
   * places over it, which show the roads and the places and nothing else of
   * the ground. */
  function creditsForGround(box, borders, options) {
    if (!groundCovers(box)) return [];
    var o = Object.assign({ named: false, thematic: false, relief: true, plain: false }, options);
    var bordered = ['border'].concat(borders).some(function (kind) { return drawnIn(theGround().borders[kind], box); });
    var credits = o.named || bordered ? [C.phrase('maps.credit_boundaries')] : [];
    if (!o.plain) credits.push(C.phrase('maps.credit_basemap'));
    else if (roadsShown(box) || placesIn(box)) credits.push(C.phrase('maps.credit_roads'));
    if (o.relief && !o.plain && (!o.thematic || reliefFades(boxWidthKm(box)))) {
      credits.push(C.phrase('maps.credit_relief'));
    }
    return credits;
  }

  var MAP_KEY = { size: 6.8, row: 11.2, line: 7.6, swatch: 17, gap: 14 };

  /* The entries in columns of one width, as many as the page holds, filled
   * down each column. Returned row by row, with the height they need. */
  function mapKeyRows(entries, room) {
    if (!entries.length) return { rows: [], columns: 0, high: 0 };
    var widest = widestOf(entries.map(function (entry) { return entry.label; }), MAP_KEY.size);
    var columns = Math.max(1, Math.min(4, entries.length,
      Math.floor(room / (widest + MAP_KEY.swatch + MAP_KEY.gap))));
    if (columns === 1 && entries.length > 2) columns = 2;  /* long names wrap */
    var deep = Math.ceil(entries.length / columns), rows = [], high = 3.6;
    for (var i = 0; i < deep; i++) {
      var row = entries.filter(function (_, k) { return k % deep === i; }).map(function (entry) {
        var label = entry.label.charAt(0).toUpperCase() + entry.label.slice(1);
        return { entry: entry, lines: typeLines(label, room / columns - MAP_KEY.swatch - MAP_KEY.gap, MAP_KEY.size) };
      });
      var tall = MAP_KEY.row + MAP_KEY.line * (Math.max.apply(null, row.map(function (cell) {
        return cell.lines.length;
      })) - 1);
      rows.push({ cells: row, high: tall });
      high += tall;
    }
    return { rows: rows, columns: columns, high: high };
  }

  function drawMapKey(host, key, x, y, room) {
    var step = room / key.columns;
    key.rows.forEach(function (row) {
      row.cells.forEach(function (cell, column) {
        keyEntry(host, cell.entry, cell.lines, x + column * step, y + MAP_KEY.row / 2, MAP_KEY.size);
      });
      y += row.high;
    });
  }

  /* One entry: its area, line or marker, and what it stands for. */
  function keyEntry(host, entry, lines, left, middle, size) {
    var group = svgEl('g', { 'data-key': entry.label });
    if (entry.kind === 'area') {
      group.appendChild(svgEl('rect', { x: tenth(left), y: tenth(middle - 3.25), width: MAP_KEY.swatch, height: 6.5,
        fill: entry.colour, stroke: entry.edge || '#7A7A7A', 'stroke-width': 0.5 }));
    } else if (entry.kind === 'line') {
      group.appendChild(svgEl('line', { x1: tenth(left), y1: tenth(middle), x2: tenth(left + MAP_KEY.swatch),
        y2: tenth(middle), stroke: entry.colour, 'stroke-width': entry.width, 'stroke-opacity': entry.opacity || null,
        'stroke-dasharray': entry.dashes ? entry.dashes.join(' ') : null }));
    } else {
      group.appendChild(mapMarker(left + MAP_KEY.swatch / 2, middle, entry.marker || 'o', entry.size || 6,
        entry.colour, entry.edge || '#FFFFFF', entry.edgeWidth || 0.8));
    }
    lines.forEach(function (line, i) {
      group.appendChild(svgEl('text', { x: tenth(left + MAP_KEY.swatch + 4.3),
        y: tenth(middle + size * 0.35 + i * MAP_KEY.line), 'font-size': size, fill: MAP_INK, text: line }));
    });
    host.appendChild(group);
  }

  /* The short key of a survey map or a terrain map, in the middle of the page:
   * up to four entries across, each column as wide as its longest, filled down
   * each column. Returned with the height it needs. */
  function centredKey(entries, room) {
    var SIZE = 7, ROW = 13, GAP = 15, columns = Math.min(entries.length, 4), widths = [], deep = 1, total = 0;
    for (; columns > 0; columns--) {
      deep = Math.ceil(entries.length / columns);
      widths = [];
      for (var i = 0; i < entries.length; i += deep) {
        widths.push(MAP_KEY.swatch + 4.3 + widestOf(entries.slice(i, i + deep).map(function (entry) {
          return entry.label;
        }), SIZE));
      }
      total = widths.reduce(function (sum, wide) { return sum + wide; }, GAP * (widths.length - 1));
      if (total <= room) break;
    }
    return {
      high: entries.length ? deep * ROW : 0,
      draw: function (host, middle, top) {
        var left = middle - total / 2;
        widths.forEach(function (wide, column) {
          entries.slice(column * deep, (column + 1) * deep).forEach(function (entry, row) {
            keyEntry(host, entry, [entry.label], left, top + (row + 0.5) * ROW, SIZE);
          });
          left += wide + GAP;
        });
      },
    };
  }

  /* -------------------------------------------------------------- the page */

  /* The credits: the smallest type there is on a map. */
  var LEAST_TYPE = 5.8;

  /* The page a map is laid out on: its width in points and in the units of
   * its SVG, and the size of the names and markers on it against those in a
   * report. There it is the 6.3 inches the figure is printed at. On a phone a
   * page that wide is shown at half its size and its names at a third of a
   * letter's height, so there it is a narrower page, with fewer names: so narrow
   * that the credits show 8 px high. The names and markers are smaller beside
   * the rest of it, though no name is under 8 px: at full size a map of the
   * country had no room there for the names of its districts. */
  function mapPage(width) {
    var page = reportPage(width);
    if (printDepth > 0 || typeof window === 'undefined' || (window.innerWidth || 1000) >= 700) return page;
    var narrow = figureWidth(640);
    return { units: narrow, points: narrow / 1.8, names: 1.5 / 1.8 };
  }

  /* The page of a report: 6.3 inches between its margins. */
  function reportPage(width) { return { units: width || 640, points: 6.3 * 72, names: 1 }; }

  /* The size of a name on a map of this page. */
  function nameSize(page, size) { return Math.max(LEAST_TYPE, size * page.names); }

  /* The sheet of paper a map is drawn on: light in the dark theme too, because
   * its colours are the data's. Draw on `.sheet`, whose units are points, and
   * give `.finish` the height that was used. */
  function mapPaper(page, title) {
    var p = paperPalette(), scale = page.units / page.points;
    var svg = svgEl('svg', {
      width: '100%', xmlns: NS, 'font-family': FONT, role: 'img', 'aria-label': title || 'map',
      /* for the page only: the export takes it off again */
      'class': SHEET_CLASS,
    });
    var paper = svgEl('rect', { width: page.units, fill: p.surface });
    svg.appendChild(paper);
    var sheet = svgEl('g', { transform: 'scale(' + tenth(scale, 1e4) + ')' });
    svg.appendChild(sheet);

    /* Lines of small type, the first of them `top` points down the page. */
    function small(lines, x, top, size, pitch, tone, options) {
      lines.forEach(function (line, i) {
        sheet.appendChild(svgEl('text', Object.assign({ x: tenth(x), y: tenth(top + size * 1.2 + i * pitch),
          'font-size': size, fill: tone, text: line }, options)));
      });
    }

    return {
      svg: svg, sheet: sheet, small: small,
      finish: function (high, waits) {
        var tall = Math.ceil(high * scale);
        svg.setAttribute('viewBox', '0 0 ' + page.units + ' ' + tall);
        paper.setAttribute('height', String(tall));
        if (waits && waits.length) mapWaits.set(svg, Promise.all(waits));
        return svg;
      },
    };
  }

  /* The sources of a map as one paragraph. */
  function creditLine(credits) {
    return credits.filter(Boolean).map(function (line) { return line.replace(/[. ]+$/, ''); }).join('. ');
  }

  /* One map on a page: its title over the frame, the key and the small print
   * under it, where they cover none of it. `spec`: `box`; `title`; `key` and
   * `keyTitle`; `notes` and `credits`, each a list; `width`, in the SVG's
   * units. Draw on `.frame`, then call `.finish()` for the <svg>. */
  function mapSheet(spec) {
    var page = mapPage(spec.width), box = spec.box, paper = mapPaper(page, spec.title), sheet = paper.sheet;
    var LEFT = 23, RIGHT = 5.8, BOTTOM = 17.3, EDGE = 7.2;
    var shape = (box[3] - box[1]) / ((box[2] - box[0]) * Math.cos((box[1] + box[3]) / 2 * RADIAN));
    /* a frame as wide as the page allows, shaped like the ground it shows */
    var wide = Math.min(page.points - LEFT - RIGHT, 460.8 / shape), high = wide * shape;
    var room = page.points - 2 * EDGE, title = titleRows(spec.title, room), TOP = 24.5 + title.more;
    var notes = typeLines((spec.notes || []).filter(Boolean).join('  '), room, 6.4);
    var key = mapKeyRows(spec.key || [], room), keyTitle = key.rows.length ? spec.keyTitle : '';
    var keyTop = TOP + high + BOTTOM, noteTop = keyTop + key.high + (keyTitle ? 11.5 : 0);
    var creditTop = noteTop + (notes.length ? notes.length * 8.8 + 3.6 : 0);

    mapTitle(paper, title, page.points / 2);
    var slack = (page.points - LEFT - RIGHT - wide) / 2;
    var host = svgEl('g', { 'data-frame': tenth(wide) + ' ' + tenth(high), 'data-box': box.join(' '),
      transform: 'translate(' + tenth(LEFT + slack) + ' ' + tenth(TOP) + ')' });
    sheet.appendChild(host);
    var frame_ = mapFrame({ page: page, host: host, box: box, wide: wide, high: high, right: RIGHT + slack });

    return {
      frame: frame_, svg: paper.svg,
      finish: function () {
        frame_.graticule();
        frame_.neatline();
        if (keyTitle) paper.small([keyTitle], EDGE, keyTop - 1.1, 7.2, 0, MAP_INK, { 'font-weight': 700 });
        drawMapKey(sheet, key, EDGE, keyTop + 1.4 + (keyTitle ? 11.5 : 0), room);
        paper.small(notes, EDGE, noteTop, 6.4, 8.8, MAP_INK_MUTED);
        /* a source is credited for what came to be on the map: the names and the
         * thumbnail find room, or do not, while it is drawn */
        var credit = typeLines(creditLine((spec.credits || []).filter(function (line) {
          return frame_.bounded() || line !== C.phrase('maps.credit_boundaries');
        })), room, LEAST_TYPE);
        paper.small(credit, EDGE, creditTop, LEAST_TYPE, 8.1, MAP_INK_FAINT);
        return paper.finish(creditTop + (credit.length ? credit.length * 8.1 + 3.6 : 0) + 2, frame_.waits);
      },
    };
  }

  /* A map's title: its rows, the size it is set in, and the room it needs over
   * the frame past that of one row. On one line while it can be read there, then
   * over as many as it needs, as large as those lines let it be. */
  function titleRows(title, room) {
    var SIZE = 11.5, LEAST = 9, text = String(title || ''), across = typeWidth(text, SIZE, 'bold');
    if (!text) return { rows: [], size: SIZE, more: 0 };
    if (across * LEAST / SIZE <= room) return { rows: [text], size: Math.min(SIZE, SIZE * room / across), more: 0 };
    var words = wordsOf(text, LEAST, 'bold', room), lines = rowsOf(words, LEAST, 'bold', room).length, size = SIZE;
    while (size > LEAST && (rowsOf(words, size, 'bold', room).length > lines || widestOf(words, size, 'bold') > room)) {
      size -= 0.5;
    }
    var rows = evenRows(words, size, 'bold', room);
    return { rows: rows, size: size, more: (rows.length - 1) * size * 1.2 };
  }

  /* A map's title, in the middle over its frame. */
  function mapTitle(paper, title, middle) {
    if (!title.rows.length) return;
    var text = svgEl('text', { x: tenth(middle), y: tenth(6.5 + title.size * 0.75), 'text-anchor': 'middle',
      'font-size': tenth(title.size, 100), 'font-weight': 700, fill: MAP_INK, 'data-title': 'map' });
    if (title.rows.length === 1) text.textContent = title.rows[0];
    else {
      title.rows.forEach(function (row, i) {
        text.appendChild(svgEl('tspan',
          { x: tenth(middle), y: tenth(6.5 + title.size * (0.75 + 1.2 * i)), text: row }));
      });
    }
    paper.sheet.appendChild(text);
  }

  /* ------------------------------------------------------------ choropleth */

  /* One colour for each area. `spec`: `features`; `value` and `name`, each a
   * function of a feature; `classes`, a fixed scale, the table the Python
   * engine reads too; `borders`, those drawn over the colours; `credits`, the
   * sources of the figures; `title` and `legendTitle`.
   *
   * The scale is fixed because it used to be five classes worked out from
   * whatever was on the map: the same chiefdom changed colour between the
   * district view and the chiefdom view, and neither key said what a colour
   * meant. Every class is in the key, the two that are not on the ramp too,
   * so that the darkest areas read as the worst case there is and not as the
   * top of what this map happens to span. */
  function choropleth(spec) {
    var features = spec.features || [], box = boxAround(features);
    var borders = spec.borders || ['chiefdom', 'district'];
    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title, keyTitle: spec.legendTitle,
      key: spec.classes.map(function (band) {
        return { label: band.label, kind: 'area', colour: band.colour };
      }).concat(keyForGround(box, borders, { thematic: true, roads: false, rivers: false })),
      credits: (spec.credits || []).concat(creditsForGround(box, borders, { named: true, relief: false })),
    });
    var map = sheet.frame;
    map.drawGround();
    features.forEach(function (feature) {
      var v = spec.value(feature), colour = serviceClass(v, spec.classes).colour;
      var said = spec.name(feature) + (v === null || v === undefined ? '' : ': ' + S.sig(v, 3));
      /* the edge is in the fill's own colour: two fills that share a border
       * otherwise leave a hairline of paper between them */
      map.area(feature.geometry, { fill: colour, stroke: colour, 'stroke-width': 0.3, 'aria-label': said }, said);
    });
    map.reference({ thematic: true, relief: 0, roads: false, rivers: false, borders: borders });
    map.scaleAndNorth();
    map.keepHeadquarters();
    map.districtNames();
    map.places({ rank: 1, most: 12 });
    map.countryNames();
    return sheet.finish();
  }

  /* The country, or the areas' own ground where they lie outside it. */
  function boxAround(features) {
    var country = countryBox(), box = boxOfLines([].concat.apply([], features.map(function (feature) {
      return ringLines(feature.geometry);
    })));
    if (!(box[2] > box[0]) || (country[0] <= box[0] && country[1] <= box[1] &&
        country[2] >= box[2] && country[3] >= box[3])) return country;
    var room = Math.max(box[2] - box[0], box[3] - box[1]) * 0.05;
    return [box[0] - room, box[1] - room, box[2] + room, box[3] + room];
  }

  /* The class a people-per-point figure falls in: service_class_of in the
   * Python engine. No figure at all and no working source at all are opposite
   * situations and take different classes: both were one grey, so the areas
   * most in need looked like the areas nothing is known about. */
  function serviceClass(value, classes) {
    var bands = classes.filter(function (band) { return band.kind === 'class'; });
    function ofKind(kind) { return classes.filter(function (band) { return band.kind === kind; })[0]; }
    if (typeof value !== 'number' || isNaN(value)) return ofKind('no_data') || bands[bands.length - 1];
    if (!isFinite(value)) return ofKind('no_source') || bands[bands.length - 1];
    return bands.filter(function (band) {
      var top = band.max_people_per_point;
      return top !== null && top !== undefined && top !== '' && value < Number(top);
    })[0] || bands[bands.length - 1];
  }

  /* ---------------------------------------------------------- thematic map */

  /* The two layers of units, and what is said of each: _plot_units_map and
   * its two callers in the Python engine, with their credits. Both layers are
   * published at 1:5,000,000. */
  var UNIT_MAPS = {
    geology: {
      layer: 'geology', word: 'Geological', keyTitle: 'Geological units (USGS)',
      credit: 'Geology: USGS Geologic Map of Africa (1:5M), public domain',
      sourceScale: 5000000, nameLithology: true,
    },
    aquifer: {
      layer: 'hydrogeology', word: 'Hydrogeological', keyTitle: 'Aquifer type and productivity (BGS)',
      credit: 'Hydrogeology: BGS Africa Groundwater Atlas (OR/21/063), CC BY-SA 4.0',
      sourceScale: 5000000,
      /* the BGS colours are the classification, so they stay */
      sourceColours: true,
      /* the publisher's own limit on its own data (OR/21/063, section 2.2),
       * quoted and not paraphrased: it is more use to a reader deciding what
       * to trust than any sentence this toolkit could write */
      publisherNote: 'Its publisher states these maps are "not suitable for providing ' +
        'detailed information on geology and hydrogeology at a sub-national (e.g. catchment) scale".',
    },
  };
  var LITHOLOGY_CREDIT = 'Lithology: Geology of Sierra Leone (Fileccia et al. 2017, MoWR/SALWACO, 1:600,000)';

  /* The districts whose ground the Rokel River Group belt runs under, as
   * the crosswalk's regions name them. The Python engine tests
   * region_of(district) against the same two. */
  var ROKEL_BELT_REGIONS = ['coastal plain', 'north and centre'];

  /* The geology or the aquifers, of the country or of the ground around a
   * site. `spec`: `kind`, 'geology' or 'aquifer'; `window`, an area window of
   * the engine ({lon, lat, radiusKm, label, exact}) or null for the country;
   * `site`, {lon, lat, label}, where the position is known; `district`, the
   * site's, for a polygon that lies in none; `title` in place of the usual.
   * Null for a window off the bundled ground.
   *
   * The key names the units that cover ground inside the window and inside the
   * country. Taken from the whole layer, a 10 km window over the Freetown
   * peninsula listed formations 200 km away, and Ordovician and Silurian rocks
   * that lie wholly in Guinea. What the layers call water is no unit: left
   * out, it shows as land they do not map, with the real river on it. */
  function thematicMap(spec) {
    var kind = UNIT_MAPS[spec.kind], window_ = spec.window || null;
    if (window_ && !onKnownGround(window_.lon, window_.lat)) return null;
    var units = ((C.geoLayers() || {})[kind.layer] || {}).features || [];
    var box = window_ ? windowBox(window_.lon, window_.lat, window_.radiusKm) : countryBox();
    var site = spec.site && isOn(box)(spec.site) ? spec.site : null;
    /* Each polygon carries the district it is in rather than the site's,
     * because the crosswalk that names the rock is a regional table: scoped
     * by the site, the same Freetown Complex polygon came out as the
     * Freetown Layered Complex on one map and as "Paleozoic Igneous", the
     * age the crosswalk itself calls wrong, on another 100 km away. */
    var inView = units.filter(function (unit) {
      return !C.isWaterUnit(unit.properties) && unitShows(unit.geometry, clearOfTheFrame(box));
    }).map(function (unit) {
      return { props: unit.properties || {}, geometry: unit.geometry,
        district: unitDistrict(unit.geometry) || spec.district };
    });

    var rows = [], notes = [];
    inView.forEach(function (unit) {
      var label = unitLabel(unit.props, kind, unit.district);
      if (!rows.some(function (row) { return row.key.label === label; })) {
        rows.push({ era: eraRank(unit.props), code: unitCode(unit.props),
          key: { label: label, kind: 'area', colour: unitColour(unit.props, kind) } });
      }
      var note = lithologyNote(unit.props, kind, unit.district);
      if (note && notes.indexOf(note) < 0) notes.push(note);
    });
    /* Ground the source draws nothing for is named in the key rather than
     * left as an unexplained tint, and the note says why there is one. */
    if (unmappedLandIn(box, inView)) {
      rows.push({ era: 100, code: '~',
        key: { label: C.phrase('maps.key_not_mapped'), kind: 'area', colour: MAP_NOT_MAPPED } });
      notes.push(C.phrase('maps.note_not_mapped'));
    }
    /* The Rokel River Group belt sits inside the USGS Precambrian polygon,
     * which the 1:5,000,000 map does not separate from the granite around
     * it. The aquifer map beside this one shows the belt as fracture flow in
     * indurated sediments, and a reader comparing the two figures was given
     * nothing to reconcile them with. */
    if (kind.nameLithology && ROKEL_BELT_REGIONS.indexOf(regionOf(spec.district)) >= 0 &&
        inView.some(function (unit) { return unit.props.glg === 'pCm'; })) {
      notes.push('The Precambrian polygon here spans both the Leonean ' +
        'granite-gneiss and the Rokel River Group belt (Port Loko, Kambia, ' +
        'Moyamba, Tonkolili), which the 1:5,000,000 map does not separate; ' +
        'the aquifer map shows the belt as fracture flow in indurated ' +
        'sediments.');
    }
    /* of the window that was drawn: without a position there is none, and the
     * national map is the scale the data was published at. A window with none
     * of the country in it has no unit on it, and says why. */
    notes.push(rows.length ? C.scaleCaveat(window_ ? window_.radiusKm : null, kind.sourceScale, kind.publisherNote)
      : window_ ? C.outsideCountrySentence(window_.lat, window_.lon) : '');
    var credits = rows.length ? [kind.credit] : [];
    if (kind.nameLithology && inView.some(function (unit) { return lithologyFor(unit.props.glg, unit.district); })) {
      credits.push(LITHOLOGY_CREDIT);
    }
    /* Era first and the source's own code after it: youngest at the top, the
     * basement under it, the non-geological classes last. The code is compared
     * as Python compares strings and not by the locale's collation. */
    rows.sort(function (a, b) {
      if (a.era !== b.era) return a.era - b.era;
      return a.code < b.code ? -1 : (a.code > b.code ? 1 : 0);
    });

    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title || unitMapTitle(kind, window_, spec.site),
      keyTitle: rows.length ? kind.keyTitle : '', notes: notes,
      key: rows.map(function (row) { return row.key; }).concat(keyForGround(box, ['district'], { thematic: true })),
      credits: credits.concat(creditsForGround(box, ['district'], { named: true, thematic: true })),
    });
    var map = sheet.frame, spots = site ? [spotOf(site)] : [];
    /* what is left showing in this tint is ground the source draws nothing for */
    map.drawGround({ land: MAP_NOT_MAPPED });
    inView.forEach(function (unit) {
      map.area(unit.geometry, { fill: unitColour(unit.props, kind), stroke: '#8A8A8A', 'stroke-width': 0.35 },
        unitLabel(unit.props, kind, unit.district));
    });
    map.reference({ thematic: true, borders: ['district'] });
    markSite(map, site);
    if (window_) map.inset(spots);
    map.scaleAndNorth(spots);
    map.keepHeadquarters();
    nameSite(map, site);
    map.districtNames();
    map.places({ most: Math.max(6, Math.floor(map.detail.places / 2)) });
    map.riverNames();
    map.countryNames();
    return sheet.finish();
  }

  function unitMapTitle(kind, window_, site) {
    if (window_) {
      return 'Local ' + kind.word.toLowerCase() + ' setting - ' + window_.label +
        (window_.exact ? '' : ' (no site position recorded)');
    }
    return kind.word + (site && site.label ? ' map - ' + site.label : ' map of Sierra Leone');
  }

  /* The site: one red star, on every map that has a position for it, and its
   * name beside it whether there is room or not. */
  function markSite(map, site) {
    if (site) map.marker(site.lon, site.lat, '*', 14, MAP_SITE, { title: site.label, kind: 'site' });
  }

  function nameSite(map, site) {
    if (!site) return;
    map.markerName(site.lon, site.lat, site.label || 'Site', nameSize(map.page, 8.6), MAP_SITE,
      { weight: 'bold', gap: 8 * map.page.names, must: true, kind: 'site' });
  }

  /* Does an outline reach into the window?
   *
   * The same three tests as _ring_in_box in the Python engine, and for the
   * same reason: two boxes can overlap while the shapes inside them do not
   * touch, and a key built on the boxes alone named a consolidated
   * sedimentary aquifer on a map of the Freetown peninsula because that
   * unit's box reaches across a country the polygon does not. So: a point of
   * the outline inside the window, a corner of the window inside the outline,
   * or an edge of one crossing an edge of the other. */
  function lineReachesBox(line, box) {
    if (!boxesMeet(line.box, box)) return false;
    var at = line.at, i;
    for (i = 0; i < at.length; i += 2) {
      if (at[i] >= box[0] && at[i] <= box[2] && at[i + 1] >= box[1] && at[i + 1] <= box[3]) return true;
    }
    if (insideLine(box[0], box[1], line) || insideLine(box[2], box[1], line) ||
        insideLine(box[2], box[3], line) || insideLine(box[0], box[3], line)) return true;
    var corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    function side(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
    for (i = 2; i < at.length; i += 2) {
      for (var k = 0; k < 4; k++) {
        var a = corners[k], b = corners[(k + 1) % 4];
        if (side(a[0], a[1], b[0], b[1], at[i - 2], at[i - 1]) * side(a[0], a[1], b[0], b[1], at[i], at[i + 1]) < 0 &&
            side(at[i - 2], at[i - 1], at[i], at[i + 1], a[0], a[1]) *
            side(at[i - 2], at[i - 1], at[i], at[i + 1], b[0], b[1]) < 0) return true;
      }
    }
    return false;
  }

  /* The points a side at which a map is asked for ground that is not mapped:
   * about a millimetre apart on the printed page. */
  var ASKED = 160;

  /* A window without the half millimetre at its edge that the line of the
   * frame is drawn over: what lies there alone is not on the map. */
  function clearOfTheFrame(box) {
    var across = (box[2] - box[0]) / ASKED / 2, up = (box[3] - box[1]) / ASKED / 2;
    return [box[0] + across, box[1] + up, box[2] - across, box[3] - up];
  }

  /* Does a unit cover any ground of Sierra Leone inside the window? The layers
   * are clipped to a rectangle and not to the border, and a unit in Guinea or
   * out at sea is painted out when the map is drawn: in the key it would send a
   * reader hunting for a colour that is not there. A point of the unit in the
   * country, a point of the border in the unit and in none of its holes, or a
   * corner of the window in both: _ring_meets_country in the Python engine. */
  function unitShows(geometry, box) {
    if (!outerLines(geometry).some(function (line) { return lineReachesBox(line, box); })) return false;
    var ground = theGround(), rings = ringLines(geometry);
    if (!ground) return true;
    function inCountry(lon, lat) { return insideAny(lon, lat, ground.country); }
    /* inside an odd number of its rings: in the unit, and in no hole */
    function inUnit(lon, lat) {
      return rings.filter(function (ring) { return insideLine(lon, lat, ring); }).length % 2 === 1;
    }
    return outlineMeets(rings, box, inCountry) || outlineMeets(ground.country, box, inUnit) ||
      [box[0], box[2]].some(function (lon) {
        return [box[1], box[3]].some(function (lat) { return inCountry(lon, lat) && inUnit(lon, lat); });
      });
  }

  /* Whether `test` holds at a point of these outlines inside the window, or
   * where one of them leaves it. */
  function outlineMeets(lines, box, test) {
    return lines.some(function (line) {
      if (!boxesMeet(line.box, box)) return false;
      var at = line.at;
      for (var i = 0; i < at.length; i += 2) {
        if (inBox(box, at[i], at[i + 1]) && test(at[i], at[i + 1])) return true;
        for (var side = 0; i && side < 4; side++) {
          var axis = side % 2, limit = box[side], from = at[i - 2 + axis], to = at[i + axis];
          if ((from < limit) === (to < limit)) continue;
          var share = (limit - from) / (to - from), other = 1 - axis;
          var across = at[i - 2 + other] + share * (at[i + other] - at[i - 2 + other]);
          if (across > box[other] && across < box[other + 2] &&
              (axis ? test(across, limit) : test(limit, across))) return true;
        }
      }
      return false;
    });
  }

  /* Is there ground in the window that the source draws no polygon for? The
   * layers stop short of the coast in places, the Bullom shore and the Sherbro
   * estuaries most of all, and leave strips open between two rocks. The same
   * grid of points as _unmapped_land_in_view in the Python engine, so that the
   * two agree on whether the entry is earned. */
  function unmappedLandIn(box, units) {
    var ground = theGround();
    if (!ground) return false;
    var seen = clearOfTheFrame(box);
    var xs = spread(seen[0], seen[2], ASKED), ys = spread(seen[1], seen[3], ASKED);
    var bare = gridOn(ground.country, xs, ys);
    units.forEach(function (unit) {
      gridOn(ringLines(unit.geometry), xs, ys).forEach(function (on, i) { if (on) bare[i] = 0; });
    });
    return bare.indexOf(1) >= 0;
  }

  /* ------------------------------------- the country, and points on the map */

  /* Points on the country, or on the ground they cover. `spec`: `points`, each
   * {lon, lat, label} with a `kind` of the marker table or a `shape`, `colour`
   * and `size` of its own; `site`, {lon, lat, label}, drawn as the red star;
   * `home`, {name, districts}, the districts to light, as C.homeDistrict gives
   * them; `fit: 'points'` to frame the map on the points and not on the
   * country; `key`, the entries for the points, and `credits`, their sources;
   * `named: true` to write the points' names where there is room; `title`. Null
   * for a map to be framed on points that are off the bundled ground. */
  function siteMap(spec) {
    var every = (spec.points || []).filter(isPlaced), placed = isPlaced(spec.site) ? spec.site : null;
    var local = spec.fit === 'points' && (every.length || placed);
    if (local && !(placed ? [placed] : every).some(function (at) { return onKnownGround(at.lon, at.lat); })) return null;
    var box = local ? pointsBox(every.concat(placed || [])) : countryBox();
    /* what is on the map is keyed, and what is not is said under it */
    var points = every.filter(isOn(box)), site = placed && isOn(box)(placed) ? placed : null, notes = [];
    var off = every.filter(function (point) { return points.indexOf(point) < 0; });
    var credits = points.length ? spec.credits || [] : [];
    if (off.length) {
      notes.push(C.phrase('maps.note_off_the_map', { names: off.map(function (point) {
        return point.label || 'site';
      }).join(', ') }));
    }
    if (local) {
      return localMap({ box: box, title: spec.title, width: spec.width, notes: notes, credits: credits,
        points: points, site: site, key: siteKey(site).concat(pointKeys(spec.key, points)), named: spec.named });
    }
    var home = spec.home || { name: '', districts: [] };
    /** @type {any[]} */
    var key = siteKey(site);
    /* a location map without the site says so, because a locator with no
     * locator on it is the kind of figure that gets signed off by mistake */
    if (placed && !site) {
      notes.push(C.outsideCountrySentence(placed.lat, placed.lon));
    } else if (spec.home && !placed) {
      key.push({ label: C.phrase('maps.key_no_position'), kind: 'point', marker: '*', size: 8,
        colour: '#FFFFFF', edge: '#8A8A8A' });
    }
    /* a district the map does not have lights no ground, and is not keyed */
    var lit = ((theGround() || {}).districts || []).filter(function (district) {
      return home.districts.indexOf(district.name.toLowerCase()) >= 0;
    });
    if (lit.length) {
      key.push({ label: home.name + (lit.length === 1 ? ' District' : ''), kind: 'area',
        colour: mapTable().colours.home, edge: mapTable().colours.district });
    }
    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title, notes: notes,
      key: key.concat(pointKeys(spec.key, points), keyForGround(box, ['district'])),
      credits: credits.concat(creditsForGround(box, ['district'], { named: true })),
    });
    var map = sheet.frame, spots = points.concat(site || []).map(spotOf);
    map.drawGround({ reliefColour: true });
    lit.forEach(function (district) {
      map.lines(district.rings, { fill: mapTable().colours.home, 'fill-opacity': 0.62, 'data-home': district.name });
    });
    map.reference({ borders: ['district'] });
    markPoints(map, points);
    markSite(map, site);
    map.scaleAndNorth(spots);
    map.keepHeadquarters();
    nameSite(map, site);
    if (spec.named) namePoints(map, points);
    map.districtNames(home.districts);
    map.peaks();
    map.places();
    map.riverNames();
    map.countryNames();
    return sheet.finish();
  }

  function isPlaced(point) {
    return !!point && isFinite(point.lon) && isFinite(point.lat) && point.lon !== null && point.lat !== null;
  }

  /* A test of whether a point is on a map of this box. */
  function isOn(box) {
    return function (point) { return inBox(box, point.lon, point.lat); };
  }

  function spotOf(point) { return [point.lon, point.lat]; }

  function siteKey(site) {
    return site ? [{ label: 'site', kind: 'point', marker: '*', size: 9, colour: MAP_SITE }] : [];
  }

  /* Of the entries for the points, those a point on the map has: a status
   * none of them is in is not in the key. */
  function pointKeys(entries, points) {
    return (entries || []).filter(function (entry) {
      return points.some(function (point) { return pointLook(point).colour === entry.colour; });
    });
  }

  /* What a point is drawn with: its kind's marker in the table both engines
   * read, or the look its caller gave it. */
  function pointLook(point) {
    var style = markerStyle(point.kind);
    return { shape: point.shape || style[0], colour: point.colour || style[1], size: point.size || style[2] };
  }

  /* The markers, the one the survey recommends drilling at over the others. */
  function markPoints(map, points) {
    function isPick(point) { return point.kind === 'recommended point'; }
    points.filter(function (point) { return !isPick(point); }).concat(points.filter(isPick))
      .forEach(function (point) {
        var look = pointLook(point);
        map.marker(point.lon, point.lat, look.shape, look.size, look.colour,
          { title: point.label, kind: point.kind || 'point' });
      });
  }

  /* The names of the points. The recommended one has its choice of place, and
   * is always named. */
  function namePoints(map, points) {
    points.slice().sort(function (a, b) {
      return Number(a.kind !== 'recommended point') - Number(b.kind !== 'recommended point');
    }).forEach(function (point) {
      if (!point.label) return;
      map.markerName(point.lon, point.lat, String(point.label), nameSize(map.page, 7.2), '#222222',
        { weight: 'bold', gap: Math.max(6, pointLook(point).size / 2 + 1.5) * map.page.names,
          must: point.kind === 'recommended point', kind: 'point' });
    });
  }

  /* The ground some points lie on, with a quarter to spare around them and
   * never less than five kilometres across. A scatter over half the country
   * is shown on the country. */
  function pointsBox(points) {
    var box = points.reduce(function (joined, point) {
      return boxJoined(joined, [point.lon, point.lat, point.lon, point.lat]);
    }, [Infinity, Infinity, -Infinity, -Infinity]);
    var lon = (box[0] + box[2]) / 2, lat = (box[1] + box[3]) / 2, cos = Math.cos(lat * RADIAN);
    var x = Math.max((box[2] - box[0]) / 2 * KM_PER_DEGREE * cos * 1.25 + 0.3, 2.5);
    var y = Math.max((box[3] - box[1]) / 2 * KM_PER_DEGREE * 1.25 + 0.3, x * 0.78);
    x = Math.max(x, y * 0.95);
    if (Math.max(x, y) > 80) return countryBox();
    return windowBox(lon, lat, x, y);
  }

  /* The ground around a site or a survey, with everything on it named that
   * there is room for: plot_study_area_map in the Python engine. */
  function localMap(spec) {
    var box = spec.box, points = spec.points, site = spec.site, borders = ['chiefdom', 'district'];
    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title, notes: spec.notes,
      key: spec.key.concat(keyForGround(box, borders)),
      credits: (spec.credits || []).concat(creditsForGround(box, borders, { named: true })),
    });
    var map = sheet.frame, spots = points.concat(site || []).map(spotOf);
    map.drawGround({ reliefColour: true });
    /* the chiefdom borders are the ones a community is found by */
    map.reference();
    /* the site last: forty water points around it would bury its star */
    markPoints(map, points);
    markSite(map, site);
    map.inset(spots);
    map.scaleAndNorth(spots);
    map.keepHeadquarters();
    nameSite(map, site);
    if (spec.named) namePoints(map, points);
    map.places({ most: 8, rank: 2 });
    map.chiefdomNames();
    map.peaks();
    map.riverNames();
    map.places();
    map.countryNames();
    var figure = sheet.finish();
    /* for the caption, which names the sources as the map does */
    if (!map.bounded()) figure.setAttribute('data-boundaries', 'none');
    return figure;
  }

  /* ------------------------------------------------------- study area map */

  /* A study-area map of a site with a fix spans this much either side of it
   * unless the overlay points need more: at 10 km the village, the
   * soundings and the recommended point are told apart, which at the old
   * fixed 40 km (an 80 km window) they never were. */
  var STUDY_AREA_RADIUS_KM = 10;
  var STUDY_AREA_CEILING_KM = 40;

  /* The half-width of the study-area map, from what has to fit on it.
   * study_area_radius_km in the Python engine, which the reports size their
   * window with; the ceiling is the local-window setting the caller asked
   * for, never the figure worked out here. */
  function studyAreaRadiusKm(centre, points, ceilingKm) {
    var ceiling = ceilingKm || STUDY_AREA_CEILING_KM;
    var lats = [], lons = [];
    function add(lat, lon) {
      if (lat === null || lat === undefined || lon === null || lon === undefined) return;
      lats.push(Number(lat)); lons.push(Number(lon));
    }
    if (centre) add(centre.lat, centre.lon);
    (points || []).forEach(function (point) { add(point.lat, point.lon); });
    if (lats.length < 2) return Math.min(STUDY_AREA_RADIUS_KM, ceiling);
    /* the map is centred on the site, so what has to fit is the farthest
     * point from it, not half the spread between the points */
    var cLat = centre ? Number(centre.lat) : 0, cLon = centre ? Number(centre.lon) : 0;
    if (!centre) {
      cLat = lats.reduce(function (a, b) { return a + b; }, 0) / lats.length;
      cLon = lons.reduce(function (a, b) { return a + b; }, 0) / lons.length;
    }
    var cos = Math.cos(cLat * Math.PI / 180);
    var farthest = 0;
    for (var i = 0; i < lats.length; i++) {
      farthest = Math.max(farthest, Math.sqrt(
        Math.pow((lats[i] - cLat) * 111.32, 2) +
        Math.pow((lons[i] - cLon) * 111.32 * cos, 2)));
    }
    /* the farthest point with a quarter of the frame to spare beyond it */
    return Math.min(Math.max(STUDY_AREA_RADIUS_KM, farthest * 1.25 + 1), ceiling);
  }

  /* The study area at a readable scale: the chiefdom borders around the
   * site, the survey points and any water points found nearby, with a
   * thumbnail of the country showing where in it this is, unless points lie in
   * every corner. `spec`: `window`, an area window of the engine; `points`, each
   * {lon, lat, label, kind}; `site`, {lon, lat, label}, drawn as the red star.
   * A sounding beyond its edge is named under the map, and in the figure's
   * `data-beyond` for the caption. Null for a window off the bundled ground:
   * there is nothing to draw it on. */
  function studyAreaMap(spec) {
    var window_ = spec.window, points = (spec.points || []).filter(isPlaced);
    if (!onKnownGround(window_.lon, window_.lat)) return null;
    var site = window_.exact && isPlaced(spec.site) ? spec.site : null;
    /* A site with a fix is mapped at the scale its own points need. The
     * window was hard-wired wide, so no report carried a map on which the
     * village, the soundings and the recommended point could be told
     * apart. An area window without a fix is already the size of the area
     * it is centred on and is left alone. */
    var radius = window_.exact ? studyAreaRadiusKm(window_, points,
      Math.min(window_.radiusKm, STUDY_AREA_CEILING_KM)) : window_.radiusKm;
    var box = windowBox(window_.lon, window_.lat, radius), kinds = [];
    /* only what the window holds: a key that names a sounding 20 km off the map
     * sends its reader looking for it */
    var beyond = points.filter(function (point) {
      /* the water points are the neighbours', and past the edge are not missed */
      return !isOn(box)(point) && point.label && point.kind !== 'water point';
    }).map(function (point) { return String(point.label); });
    points = points.filter(isOn(box));
    points.forEach(function (point) {
      if (kinds.indexOf(point.kind) < 0) kinds.push(point.kind);
    });
    var figure = localMap({
      box: box, width: spec.width, points: points, site: site, named: true,
      notes: beyond.length ? [C.phrase('maps.note_beyond_the_map', { names: beyond.join(', ') })] : [],
      credits: kinds.indexOf('water point') < 0 ? [] : [C.phrase('maps.credit_water_points')],
      title: 'Study area - ' + window_.label + (window_.exact ? '' : ' (no site position recorded)'),
      key: siteKey(site).concat(kinds.map(function (kind) {
        var look = pointLook({ kind: kind });
        return { label: kind, kind: 'point', marker: look.shape, colour: look.colour,
          size: look.shape === '*' || look.shape === '.' ? 9 : 6.5 };
      })),
    });
    if (beyond.length) figure.setAttribute('data-beyond', JSON.stringify(beyond));
    return figure;
  }

  /* =================================== survey sections and subsurface maps */

  /* The browser geophysical report drew no figure the survey itself produced:
   * no geoelectric section, no layer pseudo-section and none of the four
   * subsurface maps, while the Python engine drew every one of them
   * (ROADMAP webapp-parity-5). A client reading the browser's report of the
   * same survey got the text of a geophysical investigation with none of its
   * pictures. The geometry, the interpolation and the refusals are mirrored in
   * gwt-core.js; these are the figures drawn from them.
   *
   * Every one of these functions returns null where the engine handed back a
   * reason instead of geometry, and the report layer prints that reason. That
   * is the point of the pairing: a section drawn between two soundings 20 km
   * apart, or a surface interpolated through two points, is worse than no
   * figure at all, because a figure is read as a measurement.
   */

  /* config.py HouseStyle.figure_width_in. The Python figures are 6.3 in wide
   * and maps.py _figsize gives every map its height from the ground it covers,
   * so the browser figure is shaped like the report's rather than being a
   * fixed rectangle the same survey is squashed into. */
  var FIGURE_WIDTH_IN = 6.3;

  /* ------------------------------------------------------- ground on paper
   *
   * What the figures along the survey line are drawn with: the pegs of the
   * soundings and their names, the grass and soil of the surface, the earth
   * under it, the ground of a layer, the numbers on it and the key. They are
   * the helpers of ves/plots.py step for step, which measures in points; PT
   * is what a point comes to on a figure drawn 620 px wide for 15 cm of a
   * report. Places are in px from the top left corner of the plot, unless a
   * function is given its own. */
  var PT = 1.46;
  var NAME_SIZE = 12, NUMBER_SIZE = 10.5, NOTE_SIZE = 10.5;
  /* the room a number takes that runs up beside its column */
  var TURNED_ROOM = NUMBER_SIZE * 1.3 + 5 * PT;
  /* the ink and the ground colours of the borehole drawing */
  var GROUND_INK = '#1D2629', SOIL = '#7A5B3A', GRASS = '#5F8040', LEADER = '#5B676D';
  /* the earth under a ground line, where nothing says what the ground is */
  var EARTH = '#CDB694';
  /* how large the symbols are on a section, and how strongly the ground
   * between two soundings is drawn against the columns under them: it is a
   * reading of both, and a measurement of neither */
  var ROCK_SCALE = 0.85 * PT, BETWEEN = 0.32;
  /* the share of its depth over which a section's lowest layer fades into
   * the paper: the sounding ends there and the ground does not */
  var FADE = 0.1;
  var INFERRED = { stroke: GROUND_INK, 'stroke-width': 1.4, 'stroke-dasharray': '5.8 3.8', 'stroke-linecap': 'butt' };
  /* a contact that is left open is drawn this far out from its column, two
   * dashes, and ends in a question mark of this size; the numbers beside that
   * column stand further out by the room the two take, and clear of both */
  var OPEN = 15.4, MARK_SIZE = 8 * PT, OPEN_ROOM = 12 * PT;
  /* what a sounding does not resolve: a pale tint with a thin edge and no rock */
  var UNRESOLVED = '#E9E4D8', UNRESOLVED_EDGE = '#A9A493';

  /* Draw a figure on paper: light in both themes, as the borehole drawing
   * is, because it shows the rocks in the colours of a printed section. The
   * page frames it by its class. */
  function onPaper(draw) {
    var dark = relativeLuminance(palette().surface) < 0.5;
    if (dark) printDepth += 1;
    try {
      var svg = draw();
      if (svg) svg.setAttribute('class', SHEET_CLASS);
      return svg;
    } finally {
      if (dark) printDepth -= 1;
    }
  }

  function pathOf(points, closed) {
    return points.length ? 'M' + points.map(function (at) {
      return patternNumber(at[0]) + ' ' + patternNumber(at[1]);
    }).join('L') + (closed ? 'Z' : '') : 'M0 0';
  }

  function nameWidth(name) { return textWidth(name, NAME_SIZE) * TITLE_BOLD_WIDTH; }

  /* Where the names of the soundings are written, so that none meets
   * another: place_names. Each stands `over` its station, by default clear of
   * the peg, is kept between `left` and `right`, and moves up a line at a
   * time until it is clear of the names already placed. The places are the
   * middles of the names. */
  function placeNames(stations, widths, left, right, over) {
    var line = NAME_SIZE * 1.32, placed = [];
    stations.forEach(function (at, k) {
      var x = Math.min(Math.max(at[0], left + widths[k] / 2), right - widths[k] / 2);
      var y = at[1] - (over === undefined ? 13 * PT : over) - NAME_SIZE / 2;
      function meets(other) {
        return Math.abs(x - other[0]) < (widths[k] + other[2]) / 2 + NAME_SIZE * 0.6 &&
          Math.abs(y - other[1]) < line * 0.99;
      }
      while (placed.some(meets)) y -= line;
      placed.push([x, y, widths[k]]);
    });
    return placed;
  }

  /* How far the names of `places` rise over the plot, for the title to clear. */
  function riseOf(places) {
    return Math.max(0, NAME_SIZE * 0.6 - Math.min.apply(null, places.map(function (at) { return at[1]; })));
  }

  /* The painted peg a sounding is marked with, its foot in the ground at x, y. */
  var PEG = [[-2.2, -10.5], [2.2, -10.5], [2.2, 0.6], [0, 4.4], [-2.2, 0.6]];
  var PEG_HEAD = [[-2.2, -10.5], [2.2, -10.5], [2.2, -6.9], [-2.2, -6.9]];

  function stationPeg(x, y, scale) {
    function painted(points, colour) {
      return svgEl('path', { d: pathOf(points.map(function (at) {
        return [x + at[0] * scale, y + at[1] * scale];
      }), true), fill: colour, stroke: GROUND_INK, 'stroke-width': 0.8, 'stroke-linejoin': 'round' });
    }
    return svgEl('g', { 'data-peg': '' }, [painted(PEG, '#D8B374'), painted(PEG_HEAD, '#C23B2A')]);
  }

  /* The peg of each sounding, with its name over it. A name lifted over its
   * neighbour keeps a line to its own peg, which passes behind the names. */
  function markStations(f, stations, names, places) {
    var x0 = f.margin.left, y0 = f.margin.top;
    stations.forEach(function (at, k) {
      if (at[1] - places[k][1] <= 13 * PT + NAME_SIZE * 1.2) return;
      f.svg.appendChild(polyline([[x0 + at[0], y0 + at[1] - 10.5 * PT],
        [x0 + at[0], y0 + places[k][1] + NAME_SIZE * 0.6]], { stroke: LEADER, 'stroke-width': 0.8 }));
    });
    stations.forEach(function (at) { f.svg.appendChild(stationPeg(x0 + at[0], y0 + at[1], PT)); });
    places.forEach(function (at, k) { writeName(f, x0 + at[0], y0 + at[1], names[k]); });
  }

  function writeName(f, x, y, name) {
    f.svg.appendChild(svgEl('text', { x: x, y: y + NAME_SIZE * 0.36, 'text-anchor': 'middle',
      'font-size': NAME_SIZE, 'font-weight': 700, fill: f.palette.accent, stroke: f.palette.surface,
      'stroke-width': 3, 'stroke-linejoin': 'round', 'paint-order': 'stroke', 'data-station': '', text: name }));
  }

  /* How high a ground line stands at x. */
  function groundAt(surface, x) {
    return C.interp(x, surface.map(function (at) { return at[0]; }), surface.map(function (at) { return at[1]; }));
  }

  /* The ground line, `surface` in px of the figure, with its grass; none grows
   * from a to b of each of `taken`, where a peg stands or something is
   * written. draw_grass. */
  function grassedGround(f, surface, taken) {
    var first = surface[0][0], last = surface[surface.length - 1][0], blades = '';
    for (var k = 0; k <= Math.floor(Math.max(last - first - 4 * PT, 0) / (7 * PT)); k += 1) {
      var x = first + (3 + k * 7 + (k * 5 % 3) * 0.7) * PT;
      if (x > last - PT || taken.some(function (gap) { return gap[0] < x && x < gap[1]; })) continue;
      var y = groundAt(surface, x), tall = (2.8 + (k * 7 % 4) * 0.5) * PT;
      [-1.5, 0, 1.4].forEach(function (lean) {
        blades += pathOf([[x, y - 0.5 * PT], [x + lean * 0.45 * PT, y - tall * 0.6], [x + lean * PT, y - tall]]);
      });
    }
    f.svg.appendChild(svgEl('path', { d: pathOf(surface), fill: 'none', stroke: SOIL, 'stroke-width': 1.7 * PT,
      'stroke-linejoin': 'round', 'data-ground': '' }));
    if (blades) {
      f.svg.appendChild(svgEl('path', { d: blades, fill: 'none', stroke: GRASS, 'stroke-width': 0.6 * PT,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    }
  }

  /* Earth under a ground line, hatched as a survey drawing marks ground:
   * draw_earth. It fades to paper: what follows below is not known from the
   * surface, so no rock is named and no foot is drawn. */
  function earthUnder(f, surface) {
    var deep = 24 * PT, shades = 12, hachures = '';
    var floor = f.margin.top + f.plotH - 0.5, first = surface[0][0], last = surface[surface.length - 1][0];
    function lowered(by) { return surface.map(function (at) { return [at[0], Math.min(at[1] + by, floor)]; }); }
    f.plot.appendChild(svgEl('path', { d: pathOf(surface.concat([[last, floor], [first, floor]]), true),
      fill: f.palette.surface }));
    for (var n = 0; n < shades; n += 1) {
      f.plot.appendChild(svgEl('path', {
        d: pathOf(lowered(deep * n / shades).concat(lowered(deep * (n + 1) / shades + 0.6).reverse()), true),
        fill: C.mixColours(EARTH, '#FFFFFF', n / (shades - 1)),
      }));
    }
    for (var k = 0; k <= Math.floor((last - first) / (5 * PT)); k += 1) {
      var x = first + (2 + k * 5) * PT;
      if (k % 4 === 3 || x - 3.6 * PT < first || x > last) continue;
      var y = groundAt(surface, x);
      if (y + 7 * PT < floor) hachures += pathOf([[x, y + 1.6 * PT], [x - 3.6 * PT, y + 7 * PT]]);
    }
    f.plot.appendChild(svgEl('path', { d: hachures || 'M0 0', fill: 'none', stroke: SOIL, 'stroke-width': 0.7 * PT,
      'stroke-linecap': 'round' }));
  }

  /* The ground a sounding is read as, down a figure: the symbols of the
   * borehole drawing, layers of one ground being one body of it whatever
   * their resistivities, with a line at every boundary of the model.
   * `layers` are [{top_m, bottom_m, symbol}]. */
  function groundColumn(f, defs, fills, layers, x0, x1) {
    var bodies = [];
    layers.forEach(function (layer) {
      var last = bodies[bodies.length - 1];
      if (last && C.symbolLabel(last.symbol) === C.symbolLabel(layer.symbol)) last.bottom_m = layer.bottom_m;
      else bodies.push({ top_m: layer.top_m, bottom_m: layer.bottom_m, symbol: layer.symbol });
    });
    var column = rockColumn(defs, fills, bodies, straightEdge(x0), straightEdge(x1), f.fy,
      { scale: ROCK_SCALE, ink: GROUND_INK });
    column.setAttribute('data-column', layers.map(function (layer) { return C.symbolLabel(layer.symbol); }).join('; '));
    return column;
  }

  /* The ground going on below the figure: it fades into the paper, with no
   * edge. */
  function fadeOut(f, defs, x0, x1) {
    var id = 'gwt-fade-' + (patternSeq += 1);
    defs.appendChild(svgEl('linearGradient', { id: id, x1: 0, y1: 0, x2: 0, y2: 1 }, [
      svgEl('stop', { offset: '0', 'stop-color': f.palette.surface, 'stop-opacity': 0 }),
      svgEl('stop', { offset: '1', 'stop-color': f.palette.surface, 'stop-opacity': 1 }),
    ]));
    return svgEl('rect', { x: x0, y: f.margin.top + f.plotH * (1 - FADE), width: x1 - x0,
      height: f.plotH * FADE + 0.5, fill: 'url(#' + id + ')', 'data-fade': '' });
  }

  /* The dashed line at the depth of investigation, on every figure of a
   * sounding. */
  function reachLine(f, x0, x1, y) {
    return svgEl('line', { x1: x0, y1: y, x2: x1, y2: y, stroke: f.palette.critical, 'stroke-width': 1.2,
      'stroke-dasharray': '5 3' });
  }

  /* The question mark a contact ends in, on a small plate of paper. */
  function openMark(f, x, y) {
    var wide = MARK_SIZE * 0.72;
    return svgEl('g', { 'data-open': '' }, [
      svgEl('rect', { x: x - wide / 2, y: y - MARK_SIZE * 0.5, width: wide, height: MARK_SIZE, rx: 2,
        fill: f.palette.surface, 'fill-opacity': 0.88 }),
      svgEl('text', { x: x, y: y + MARK_SIZE * 0.36, 'text-anchor': 'middle', 'font-size': MARK_SIZE,
        'font-weight': 700, fill: GROUND_INK, text: '?' }),
    ]);
  }

  /* The marks of a key of the ground, for the entries of `key` (the words of
   * C.sectionGround's): the ground each names, as it is drawn on the figure,
   * the dashed line of an inferred contact, one left open, or the end of what
   * a sounding resolves. */
  function groundEntries(key, symbols) {
    return key.map(function (label) {
      return { label: label, symbol: symbols.filter(function (symbol) { return C.symbolLabel(symbol) === label; })[0],
        open: label === C.phrase('ves.open_contact'), unresolved: label === C.phrase('ves.not_resolved') };
    });
  }

  /* A key of the ground, laid out by keyLayout, its first line at y. */
  function groundKey(f, defs, fills, layout, left, y) {
    var g = svgEl('g', { 'data-key': '1' });
    layout.cells.forEach(function (cell) {
      var x = left + cell.x, middle = y + cell.y - 4, entry = cell.entry;
      if (entry.symbol) {
        g.appendChild(rockColumn(defs, fills, [{ top_m: 0, bottom_m: 14, symbol: entry.symbol }], straightEdge(x),
          straightEdge(x + KEY.mark), function (z) { return middle - 7 + z; }, { scale: ROCK_SCALE }));
        g.appendChild(svgEl('rect', { x: x, y: middle - 7, width: KEY.mark, height: 14, fill: 'none',
          stroke: GROUND_INK, 'stroke-width': 0.7 }));
      } else if (entry.peg) {
        g.appendChild(stationPeg(x + KEY.mark / 2, middle + 3.4, 0.72 * PT));
      } else if (entry.unresolved) {
        g.appendChild(svgEl('rect', { x: x + 2, y: middle - 3, width: KEY.mark - 4, height: 10, fill: UNRESOLVED,
          stroke: UNRESOLVED_EDGE, 'stroke-width': 0.7 }));
        g.appendChild(reachLine(f, x, x + KEY.mark, middle - 3));
      } else if (entry.open) {
        g.appendChild(svgEl('line', Object.assign({ x1: x, y1: middle, x2: x + OPEN, y2: middle }, INFERRED)));
        g.appendChild(openMark(f, x + OPEN + MARK_SIZE * 0.45, middle));
      } else {
        g.appendChild(svgEl('line', Object.assign({ x1: x, y1: middle, x2: x + KEY.mark, y2: middle }, INFERRED)));
      }
      cell.lines.forEach(function (line, i) {
        g.appendChild(svgEl('text', { x: x + KEY.mark + KEY.gap, y: y + cell.y + i * KEY.line, 'font-size': KEY.size,
          fill: f.palette.inkSoft, text: line }));
      });
    });
    f.svg.appendChild(g);
  }

  /* The frame of a figure along the survey line. The names of its stations
   * rise `rise` px over the plot, with the title over them; under the axis
   * come the resistivity scale, where a narrow figure has no room for it at
   * the side, then the note and the key. */
  function lineFrame(spec) {
    var room = spec.width - 24, titleWidth = spec.width - spec.left - 12;
    var titleLines = wrapText(spec.title, titleWidth, TITLE_SIZE * TITLE_BOLD_WIDTH).length;
    var notes = spec.note ? wrapText(spec.note, room, NOTE_SIZE * 1.04) : [];
    var layout = keyLayout(spec.key || [], room);
    var under = 42 + (spec.narrow ? 48 : 0);
    var noteAt = under + 14, keyAt = under + (notes.length ? notes.length * 14 + 6 : 0) + 18;
    var f = frame({
      width: spec.width, title: spec.title, titleWidth: titleWidth,
      height: 23 + (titleLines - 1) * 16 + spec.rise + spec.plotH + keyAt + layout.height - 8,
      margin: { top: 23 + (titleLines - 1) * 16 + spec.rise, right: spec.right, left: spec.left,
        bottom: keyAt + layout.height - 8 },
      yLabel: spec.yLabel, yDown: spec.yDown, grid: spec.grid,
      xDomain: spec.xDomain, yDomain: spec.yDomain, xTicks: spec.xTicks, yTicks: spec.yTicks,
    });
    var foot = f.margin.top + f.plotH;
    axisLabelBelow(f, spec.xLabel);
    if (spec.scale) {
      if (spec.narrow) {
        colourBarAcross(f, { x: f.margin.left, y: foot + 46, width: f.plotW, range: spec.scale.range,
          label: spec.scale.label });
      } else {
        colourBar(f, { x: f.margin.left + f.plotW + 14, top: f.margin.top, height: f.plotH, size: NUMBER_SIZE,
          range: spec.scale.range, label: spec.scale.label });
      }
    }
    notes.forEach(function (line, i) {
      f.svg.appendChild(svgEl('text', { x: spec.width / 2, y: foot + noteAt + i * 14, 'text-anchor': 'middle',
        'font-size': NOTE_SIZE, fill: f.palette[spec.noteColour || 'critical'], 'data-note': '', text: line }));
    });
    return { f: f, key: function (defs, fills) {
      groundKey(f, defs, fills, layout, Math.max(12, Math.min(spec.left, spec.width - 12 - layout.width)),
        foot + keyAt);
    } };
  }

  /* ---------------------------------------------------------- colour ramps */

  /* matplotlib's colour ramps, as the anchors they are interpolated from.
   *
   * The Python names a colormap per figure and the browser has to arrive at
   * the same picture: a depth-to-bedrock map whose deep ground is pale beside
   * a matplotlib one whose deep ground is dark are two different findings to
   * anybody holding both reports. These are not theme colours and must not
   * come from palette() - they are the data scale itself, the thing the
   * colour bar is drawn from - which is why they are written out here the way
   * PROTECTIVE_CLASSES and GEOLOGY_COLOURS are.
   *
   * YlOrBr and GnBu are ColorBrewer's nine-colour ramps and these are their
   * exact anchors; viridis is a 256-entry table sampled at seventeen points,
   * which holds it to under 5 of 255 on any channel. */
  var COLOUR_RAMPS = {
    viridis: {
      colours: ['#440154', '#48186A', '#472D7B', '#424086', '#3B528B',
        '#33638D', '#2C728E', '#26828E', '#21918C', '#1FA088', '#28AE80',
        '#3FBC73', '#5EC962', '#84D44B', '#ADDC30', '#D8E219', '#FDE725'],
    },
    YlOrBr: {
      colours: ['#FFFFE5', '#FFF7BC', '#FEE390', '#FEC34F', '#FE9829',
        '#EB6F14', '#CB4B02', '#983404', '#662506'],
    },
    GnBu: {
      colours: ['#F7FCF0', '#E0F3DB', '#CCEBC5', '#A7DDB5', '#7ACCC4',
        '#4DB2D3', '#2A8BBE', '#0867AB', '#084081'],
    },
    /* The ground by height, from the coastal plain to the hills: height_ramp
     * in groundwater/mapping/basemap.py, from the table both engines read. In
     * matplotlib's terrain, which it replaces, low ground is blue and reads as
     * water, and every hill stands under snow. */
    heights: { get colours() { return mapTable().heights; } },
    /* ColorBrewer's eleven-colour RdYlGn, which is matplotlib's own anchor
     * table for it. The suitability map is read as a traffic light - red is
     * a poor drilling target and green is a good one - so a browser ramp
     * that merely looked similar would put a peg the report calls moderate
     * in the green the reader takes for good. */
    RdYlGn: {
      colours: ['#A50026', '#D73027', '#F46D43', '#FDAE61', '#FEE08B',
        '#FFFFBF', '#D9EF8B', '#A6D96A', '#66BD63', '#1A9850', '#006837'],
    },
    /* ColorBrewer's eleven-colour BrBG, matplotlib's anchors. The curvature
     * maps draw it reversed, as BrBG_r: brown where the ground is convex or
     * spreads water, blue-green where it is concave or gathers it. */
    BrBG: {
      colours: ['#543005', '#8C510A', '#BF812D', '#DFC27D', '#F6E8C3',
        '#F5F5F5', '#C7EAE5', '#80CDC1', '#35978F', '#01665E', '#003C30'],
    },
    /* matplotlib's gray, for hillshade: entry i is grey level i */
    gray: { colours: ['#000000', '#FFFFFF'] },
  };

  function hexChannels(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || '').trim());
    if (!m) return [0, 0, 0];
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  }

  function mixHex(a, b, f) {
    var ca = hexChannels(a), cb = hexChannels(b), out = '#', i, v;
    for (i = 0; i < 3; i += 1) {
      v = Math.round(ca[i] + (cb[i] - ca[i]) * f);
      v = Math.max(0, Math.min(255, v));
      out += (v < 16 ? '0' : '') + v.toString(16).toUpperCase();
    }
    return out;
  }

  /* The ramp `name` at position `t`, clamped to its ends the way matplotlib
   * clamps a Normalize: a value under vmin takes the first colour on the bar
   * rather than dropping out of the figure. A name ending in _r is the ramp
   * reversed, as matplotlib names it. */
  function rampColour(name, t) {
    var reversed = !COLOUR_RAMPS[name] && /_r$/.test(name) && !!COLOUR_RAMPS[name.slice(0, -2)];
    var ramp = COLOUR_RAMPS[reversed ? name.slice(0, -2) : name] || COLOUR_RAMPS.viridis;
    var x = (typeof t === 'number' && isFinite(t)) ? Math.max(0, Math.min(1, t)) : 0;
    /* matplotlib does not interpolate its ramps continuously: it builds a
     * 256-entry lookup table and picks entry min(floor(t * 256), 255), which
     * stands for position i/255. Skipping that step put the browser up to 5
     * of 255 off matplotlib where a ramp is steep; mirroring it holds every
     * banded ramp here to one part in 255 of the Python's. A reversed ramp's
     * entry i is entry 255 - i of the ramp, not the ramp at 1 - t, which lands
     * one entry off wherever t * 256 is whole. */
    var entry = Math.min(Math.floor(x * 256), 255);
    if (reversed) entry = 255 - entry;
    /* the anchors are evenly spaced along the ramp */
    var cols = ramp.colours, last = cols.length - 1;
    var place = entry / 255 * last, low = Math.min(Math.floor(place), last - 1);
    return mixHex(cols[low], cols[low + 1], place - low);
  }

  /* ves/plots.py _rho_norm, applied: where one layer resistivity sits on the
   * log scale spanning the decades the drawn models occupy. The Python clamps
   * at the bottom of the scale - norm(max(rho, norm.vmin)) - so a layer under
   * the scale takes the darkest colour on the bar instead of a blank column. */
  function rhoRampColour(range, rho) {
    var lo = range[0], hi = range[1];
    var span = Math.log(hi) - Math.log(lo);
    var v = Math.max(Number(rho), lo);
    return rampColour('viridis', span > 0 ? (Math.log(v) - Math.log(lo)) / span : 0);
  }

  /* The white rule matplotlib draws along a layer boundary, along a contour
   * and around a reading. It is ink on a data-coloured fill rather than ink
   * on the page, so it is not a theme token: a token that followed the theme
   * would vanish into the dark end of the viridis ramp the moment the reader
   * switched to the dark theme, which is exactly where the boundary between a
   * 4 ohm-m clay and a 9 ohm-m clay has to stay visible. */
  var ON_RAMP_INK = '#FFFFFF';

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
        x: x + w + 6, y: y + 3.4, 'font-size': size, fill: p.muted, 'data-tick': 'scale ' + tick.value,
        text: tick.label,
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
    return logAxisTicks(range, 9);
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
        fill: p.muted, 'data-tick': 'scale ' + tick.value, text: tick.label }));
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

  /* ------------------------------------------------- the geoelectric section */

  /* How wide the strip of resistivity on the edge of a column is. */
  function stripWidth(x0, x1) { return Math.min(4.2 * PT, (x1 - x0) * 0.3); }

  function numberWidth(text) { return textWidth(text, NUMBER_SIZE); }

  /* The contacts left open beside each column, from the top down: those left
   * of it and those right of it. _open_contacts. */
  function openContacts(ground) {
    var beside = ground.columns.map(function () { return [[], []]; });
    ground.contacts.forEach(function (contact) {
      if (!contact.open) return;
      var right = contact.line[0][0] === 0;
      beside[right ? contact.gap : contact.gap + 1][right ? 1 : 0].push(contact.line);
    });
    return beside;
  }

  /* The side of each column its numbers may stand on, and the room there:
   * _number_sides. 1 is right of it, before the next column. -1 is left of
   * it: for the first column where the open end of the section has more room,
   * and for one with another peg close on its right, where the ground before
   * it has room for its numbers and those of the column over there, or at
   * least for numbers that run up it where the right has not even that.
   * `needs` is the room the numbers of each column take, and `open` the
   * contacts left open beside it, which take some of it. */
  function numberSides(width, edges, needs, open) {
    var sides = [];
    function taken(k, end) { return open[k][end].length ? OPEN_ROOM : 0; }
    var order = edges.map(function (edge, k) { return k; }).sort(function (a, b) { return edges[a][0] - edges[b][0]; });
    order.forEach(function (k, n) {
      var before = order[n - 1], after = order[n + 1];
      var right = (after === undefined ? width : edges[after][0] - taken(after, 0)) - edges[k][1] - taken(k, 1);
      var left = edges[k][0] - taken(k, 0);
      if (n) left -= edges[before][1] + taken(before, 1) + (sides[before][0] > 0 ? needs[before] : 0);
      var turn = n ? after !== undefined && ((right < needs[k] && needs[k] <= left) ||
        (right < TURNED_ROOM && TURNED_ROOM <= left)) : left > right;
      sides[k] = turn ? [-1, left] : [1, right];
    });
    return sides;
  }

  /* Where the resistivity of each layer of each column is written:
   * _number_spots in ves/plots.py.
   *
   * On its layer, where that has the room; else beside the column, with a
   * line to the layer (numberSides). The topmost layer is often thin:
   * where the pegs leave the room, the numbers of the thin ones stand over
   * the ground, all of them alike, and not on the contacts under it. Of the
   * rest, a number runs up its layer, or up beside it, and one with no room
   * at all is left out (null): the strip on the column's edge still gives
   * that resistivity.
   *
   * `edges` are the sides of the columns, `depth` turns a depth into px down
   * the plot and `room` is the plot's width and height. */
  function numberSpots(ground, edges, depth, room, unit) {
    var line = NUMBER_SIZE * 1.3, columns = ground.columns, open = openContacts(ground);
    var pegs = edges.map(function (edge) { return (edge[0] + edge[1]) / 2; });
    var sides = numberSides(room[0], edges, columns.map(function (layers) {
      return Math.max.apply(null, layers.map(function (layer) { return numberWidth(layer.text + unit); })) + 13 * PT;
    }), open);
    var rows = columns.map(function (layers, c) {
      var x0 = edges[c][0], x1 = edges[c][1], side = sides[c][0], gap = sides[c][1];
      var out = open[c][side > 0 ? 1 : 0].length ? OPEN_ROOM : 0;
      var sky = pegs.reduce(function (next, x) { return x > pegs[c] && x < next ? x : next; },
        Math.max(room[0], pegs[c]) + 24 * PT) - pegs[c];
      return layers.map(function (layer) {
        var text = layer.text + unit, wide = numberWidth(text);
        var inner = x0 + (layer.symbol ? stripWidth(x0, x1) : 0);
        var top = depth(layer.top_m), foot = depth(layer.bottom_m);
        return {
          text: text, x: (inner + x1) / 2, y: (top + foot) / 2, anchor: 'middle', up: false, tie: [], wide: wide,
          on: wide + 3 * PT <= x1 - inner && foot - top >= line,
          beside: wide + 13 * PT <= gap, over: wide + 9 * PT <= sky,
          upright: wide + 3 * PT <= foot - top && x1 - inner >= line, uprightBeside: TURNED_ROOM <= gap,
          edge: side > 0 ? x1 : x0, side: side, out: out, ink: layer.resolved ? GROUND_INK : LEADER,
        };
      });
    });
    var thin = rows.map(function (row) { return row[0]; }).filter(function (spot) { return !spot.on; });
    var over = thin.every(function (spot) { return spot.over; });
    var spots = [];
    rows.forEach(function (row, c) {
      var beside = [];
      row.forEach(function (spot, k) {
        if (spot.on) {
          spots.push(spot);
        } else if (over && k === 0) {
          var x = pegs[c] + 8 * PT;
          spots.push(Object.assign(spot, { x: pegs[c] + 5 * PT, y: -7 * PT, anchor: 'start',
            tie: [[x, -3 * PT], [x, spot.y]] }));
        } else if (spot.beside) {
          beside.push(spot);
          spots.push(Object.assign(spot, { x: spot.edge + (spot.out + 8 * PT) * spot.side, tall: line,
            reach: spot.out + 7 * PT, anchor: spot.side > 0 ? 'start' : 'end' }));
        } else if (spot.upright) {
          spots.push(Object.assign(spot, { up: true }));
        } else if (spot.uprightBeside) {
          beside.push(spot);
          spots.push(Object.assign(spot, { x: spot.edge + (spot.out + 4 * PT + line / 2) * spot.side, up: true,
            tall: spot.wide + 2 * PT, reach: spot.out + 3.4 * PT }));
        } else {
          spots.push(null);
        }
      });
      C.stackBlocks(beside.map(function (spot) { return spot.y; }), beside.map(function (spot) { return spot.tall; }),
        0, 0.6 * PT, room[1] - PT).forEach(function (y, k) {
        /* one that runs up is met level with its layer, as far as it reaches */
        var spot = beside[k], tall = spot.up ? spot.wide / 2 : 0;
        spot.tie = [[spot.edge, spot.y],
          [spot.edge + spot.reach * spot.side, Math.min(Math.max(spot.y, y - tall), y + tall)]];
        spot.y = y;
      });
    });
    return spots;
  }

  /* The ground a section covers, where that puts its columns and how its
   * numbers are written: _fit_section. The ground runs on a little past the
   * end columns, and further where the numbers beside them need it, but never
   * by more than two fifths of the figure, which is there to show the ground.
   * The unit is written with the numbers where that leaves them all room to
   * be read level; the colour bar has it too. */
  function fitSection(ground, positions, halfWidth, depth, room) {
    var first = Math.min.apply(null, positions) - halfWidth, last = Math.max.apply(null, positions) + halfWidth;
    var longest = 0, best = null;
    ground.columns.forEach(function (layers) {
      layers.forEach(function (layer) { longest = Math.max(longest, numberWidth(layer.text)); });
    });
    [' ohm-m', ''].forEach(function (unit) {
      var beside = longest + (unit ? numberWidth(unit) : 0) + 15 * PT;
      [[9 * PT, 9 * PT], [9 * PT, beside], [beside, 9 * PT], [beside, beside]].forEach(function (spare) {
        if (best && spare[0] + spare[1] > 0.4 * room[0]) return;
        var metres = (last - first) / (room[0] - spare[0] - spare[1]), from = first - spare[0] * metres;
        var edges = positions.map(function (x) {
          return [(x - halfWidth - from) / metres, (x + halfWidth - from) / metres];
        });
        var spots = numberSpots(ground, edges, depth, room, unit);
        var missing = spots.filter(function (spot) { return !spot; }).length;
        var turned = spots.filter(function (spot) { return spot && spot.up; }).length;
        if (!best || missing < best.missing || (missing === best.missing && turned < best.turned)) {
          best = { missing: missing, turned: turned, edges: edges, domain: [from, from + room[0] * metres],
            spots: spots.filter(Boolean) };
        }
      });
    });
    return best;
  }

  /* The ground between two neighbours, faintly: `sides` are its [x, top, foot]
   * from the one to the other. The shades of a weathered rock follow its dip. */
  function groundBetween(fills, symbol, sides) {
    var g = svgEl('g', { opacity: BETWEEN, 'data-between': C.symbolLabel(symbol) });
    function below(share) {
      return pathOf(sides.map(function (at) { return [at[0], at[1] + (at[2] - at[1]) * share]; })
        .concat(sides.map(function (at) { return [at[0], at[2]]; }).reverse()), true);
    }
    var shade = C.groundColours(symbol.rock, symbol.weathered);
    var tall = Math.max.apply(null, sides.map(function (at) { return at[2] - at[1]; }));
    var shades = shade[0] === shade[1] ? 1 : Math.max(2, Math.min(14, Math.floor(tall / (3 * PT))));
    for (var n = 0; n < shades; n += 1) {
      g.appendChild(svgEl('path', { d: below(n / shades),
        fill: C.mixColours(shade[0], shade[1], n / Math.max(shades - 1, 1)) }));
    }
    [symbol.rock, symbol.weathered ? 'weathered' : '', symbol.fractured ? 'fractured' : ''].forEach(function (key, k) {
      if (!key || !C.lithologyPattern(key).marks.length) return;
      g.appendChild(svgEl('path', { d: below(0), 'data-pattern': key,
        fill: fills(key, k ? ROCK_SCALE * 0.9 : ROCK_SCALE, [sides[0][0], sides[0][1]]) }));
    });
    return g;
  }

  /* The contacts of a section that nothing joins: the first of each, out from
   * its column, with a question mark at its end. `edges` are the sides of the
   * columns, in px of the figure. */
  function drawOpenContacts(f, ground, edges) {
    openContacts(ground).forEach(function (sides, k) {
      sides.forEach(function (lines, end) {
        if (!lines.length) return;
        var x = edges[k][end], side = end ? 1 : -1, half = (edges[k + side][1 - end] - x) * side / 2;
        /* as far as the mark clears one that may stand opposite */
        var out = Math.max(0, Math.min(OPEN, half - MARK_SIZE * 0.8));
        var ends = lines.map(function (line) {
          var here = f.fy(line[1 - end][1]), there = f.fy(line[end][1]);
          var y = here + (there - here) * (out ? out / half : 0);
          f.plot.appendChild(polyline([[x, here], [x + out * side, y]],
            Object.assign({ 'data-contact': 'open' }, INFERRED)));
          return y;
        });
        C.stackBlocks(ends, ends.map(function () { return MARK_SIZE * 0.9; }), 0, f.margin.top + 1.2 * PT,
          f.margin.top + f.plotH).forEach(function (y) {
          f.plot.appendChild(openMark(f, x + (out + MARK_SIZE * 0.45) * side, y));
        });
      });
    });
  }

  /* What a sounding was too short to see, under its column from xa to xb: no
   * rock, only where the model that was fitted has its boundaries. */
  function unresolvedGround(f, layers, xa, xb, floor) {
    var foot = f.margin.top + f.plotH;
    f.plot.appendChild(svgEl('rect', { x: xa, y: floor, width: xb - xa, height: foot - floor, fill: UNRESOLVED,
      'data-unresolved': '' }));
    [xa, xb].forEach(function (x) {
      f.plot.appendChild(svgEl('line', { x1: x, y1: floor, x2: x, y2: foot, stroke: UNRESOLVED_EDGE,
        'stroke-width': 0.8 }));
    });
    layers.forEach(function (layer) {
      if (layer.resolved) return;
      f.plot.appendChild(svgEl('line', { x1: xa, y1: f.fy(layer.top_m), x2: xb, y2: f.fy(layer.top_m),
        stroke: UNRESOLVED_EDGE, 'stroke-width': 0.9 }));
    });
  }

  /* ves/plots.py plot_geoelectric_section: the ground under each sounding, at
   * the chainage it was surveyed at. A column carries the symbols of the
   * borehole drawing, read from the words its layers are interpreted as, with
   * the resistivity they were read from written on them and as a coloured
   * strip down its edge; one that nobody interpreted is coloured by its
   * resistivity alone. It is ground down to the depth its own sounding
   * resolves, where a red dashed line crosses it, and a pale tint below.
   * Contacts are joined, closed or left open, and the ground between two
   * columns drawn, as the engine says (C.sectionGround), and the note says
   * where no contact is drawn and why.
   *
   * `section` is what C.geoelectricSectionGeometry returned; a section
   * carrying a reason is not drawn at all. */
  function geoelectricSection(section, options) {
    if (!section || section.reason) return null;
    var opts = options || {}, ground = section.ground, positions = section.positions_m || [];
    if (!ground || !positions.length || ground.columns.length !== positions.length) return null;
    var width = opts.width || figureWidth(760, 620);
    return onPaper(function () {
      var narrow = width < 520, left = 58, right = narrow ? 14 : 96;
      var room = [width - left - right, Math.max(230, Math.round(width * 0.38))];
      var depthMax = section.depth_max_m, labels = section.labels || [];
      function depth(z) { return z / depthMax * room[1]; }
      var fit = fitSection(ground, positions, section.half_width_m, depth, room);
      var stations = fit.edges.map(function (edge) { return [(edge[0] + edge[1]) / 2, 0]; });
      var places = placeNames(stations, labels.map(nameWidth), 12 - left, room[0] + Math.min(right - 6, 29));
      var symbols = [];
      ground.columns.forEach(function (layers) {
        layers.forEach(function (layer) { if (layer.symbol) symbols.push(layer.symbol); });
      });
      var range = section.rho_range;
      var line = lineFrame({
        width: width, plotH: room[1], left: left, right: right, narrow: narrow, rise: riseOf(places),
        title: opts.title || section.title, xLabel: section.x_label, yLabel: section.y_label, yDown: true, grid: false,
        xDomain: fit.domain, yDomain: [0, depthMax], scale: { range: range, label: section.cbar_label },
        note: section.note, key: groundEntries(ground.key, symbols),
      });
      var f = line.f, x0 = f.margin.left, y0 = f.margin.top;
      var defs = svgEl('defs');
      f.svg.insertBefore(defs, f.svg.firstChild);
      var fills = patternFills(defs);
      var edges = fit.edges.map(function (edge) { return [x0 + edge[0], x0 + edge[1]]; });
      function across(gap, share) { return edges[gap][1] + (edges[gap + 1][0] - edges[gap][1]) * share; }

      ground.fills.forEach(function (fill) {
        f.plot.appendChild(groundBetween(fills, fill.symbol, fill.sides.map(function (at) {
          return [across(fill.gap, at[0]), f.fy(at[1]), f.fy(at[2])];
        })));
      });
      ground.columns.forEach(function (layers, c) {
        var xa = edges[c][0], xb = edges[c][1], read = !!layers[0].symbol, floor = f.fy(ground.resolved_m[c]);
        var edge = read ? xa + stripWidth(xa, xb) : xb;
        var seen = layers.filter(function (layer) { return layer.resolved; });
        if (read) f.plot.appendChild(groundColumn(f, defs, fills, seen, xa, xb));
        seen.forEach(function (layer, i) {
          var ya = f.fy(layer.top_m), yb = f.fy(layer.bottom_m);
          /* the resistivity itself: a strip down the edge of the ground, or
           * the whole column where nobody has read any ground into it */
          f.plot.appendChild(svgEl('rect', { x: xa, y: ya, width: edge - xa, height: yb - ya,
            fill: rhoRampColour(range, layer.rho_ohm_m), 'data-resistivity': layer.text }));
          if (i) {
            f.plot.appendChild(svgEl('line', { x1: xa, y1: ya, x2: xb, y2: ya,
              stroke: read ? GROUND_INK : ON_RAMP_INK, 'stroke-width': 1 }));
          }
        });
        (read ? [xa, edge, xb] : [xa, xb]).forEach(function (x) {
          f.plot.appendChild(svgEl('line', { x1: x, y1: y0, x2: x, y2: floor, stroke: GROUND_INK,
            'stroke-width': 0.9 }));
        });
        if (ground.resolved_m[c] < depthMax) unresolvedGround(f, layers, xa, xb, floor);
        layers.forEach(function (layer) {
          var ya = f.fy(layer.top_m), says = !layer.resolved ? C.phrase('ves.not_resolved')
            : (read ? C.symbolLabel(layer.symbol) : '');
          f.plot.appendChild(svgEl('rect', { x: xa, y: ya, width: xb - xa, height: f.fy(layer.bottom_m) - ya,
            fill: 'transparent' }, [svgEl('title', { text: labels[c] + ': ' + layer.text + ' ohm-m, ' +
              C.formatG(layer.top_m) + '-' + C.formatG(layer.bottom_m) + ' m' + (says ? ', ' + says : '') })]));
        });
      });
      ground.contacts.forEach(function (contact) {
        if (contact.open) return;
        f.plot.appendChild(polyline(contact.line.map(function (at) {
          return [across(contact.gap, at[0]), f.fy(at[1])];
        }), Object.assign({ 'data-contact': '' }, INFERRED)));
      });
      drawOpenContacts(f, ground, edges);
      f.plot.appendChild(fadeOut(f, defs, x0 + 0.5, x0 + f.plotW));
      /* the axis again, which the last of the fade lies on */
      f.plot.appendChild(svgEl('line', { x1: x0, y1: y0 + f.plotH, x2: x0 + f.plotW, y2: y0 + f.plotH,
        stroke: f.palette.axis, 'stroke-width': 1 }));
      ground.resolved_m.forEach(function (resolved, c) {
        if (resolved < depthMax) {
          f.plot.appendChild(reachLine(f, edges[c][0] - 3 * PT, edges[c][1] + 3 * PT, f.fy(resolved)));
        }
      });

      grassedGround(f, [[x0, y0], [x0 + f.plotW, y0]], stations.map(function (at) {
        return [x0 + at[0] - 4.5 * PT, x0 + at[0] + 4.5 * PT];
      }).concat(fit.spots.filter(function (spot) { return spot.y < 0; }).map(function (spot) {
        return [x0 + spot.x - 2 * PT, x0 + spot.x + spot.wide + 2 * PT];
      })));
      markStations(f, stations, labels, places);
      fit.spots.forEach(function (spot) { writeNumber(f, spot); });
      line.key(defs, fills);
      return f.svg;
    });
  }

  /* A resistivity on a small plate of paper, so that no symbol runs through
   * it, with its line to the layer. */
  function writeNumber(f, spot) {
    var x = f.margin.left + spot.x, y = f.margin.top + spot.y, high = NUMBER_SIZE * 1.16;
    if (spot.tie.length) {
      f.svg.appendChild(polyline(spot.tie.map(function (at) {
        return [f.margin.left + at[0], f.margin.top + at[1]];
      }), { stroke: spot.ink, 'stroke-width': 0.8 }));
    }
    var from = spot.anchor === 'middle' ? -spot.wide / 2 : (spot.anchor === 'end' ? -spot.wide : 0);
    f.svg.appendChild(svgEl('g', { transform: 'translate(' + patternNumber(x) + ' ' + patternNumber(y) + ')' +
      (spot.up ? ' rotate(-90)' : ''), 'data-number': '' }, [
      svgEl('rect', { x: from - 1.5, y: -high / 2, width: spot.wide + 3, height: high, rx: 2,
        fill: f.palette.surface, 'fill-opacity': 0.88 }),
      svgEl('text', { x: 0, y: NUMBER_SIZE * 0.36, 'text-anchor': spot.anchor, 'font-size': NUMBER_SIZE,
        fill: spot.ink, text: spot.text }),
    ]));
  }

  /* ------------------------------------------------- the layer pseudo-section */

  /* ves/plots.py plot_model_pseudosection: one sounding's layer column to
   * scale, coloured on the same logarithmic resistivity bar the section uses.
   * The "pseudo-section showing apparent resistivity and layer thicknesses"
   * figure of the survey reports. The figure of a layer too thin to hold it
   * stands beside the column, with a line to it. */
  function modelPseudosection(model, options) {
    if (!model || !model.resistivities || !model.resistivities.length) return null;
    var opts = options || {};
    var tops = model.depths_top || [];
    /* given the depth of investigation, the column is drawn to the depth the
     * curve's model panel is drawn to, with the depth of investigation
     * dashed where the column runs past it: drawn to the depth of
     * investigation alone, a basement below it was left off the column */
    var depthMax;
    if (opts.depthMax !== undefined && opts.depthMax !== null) {
      depthMax = Number(opts.depthMax);
    } else if (opts.investigationDepth) {
      depthMax = C.modelDepthM(model, opts.investigationDepth);
    } else {
      depthMax = (tops.length > 1 ? Number(tops[tops.length - 1]) : 10) * 1.35 + 3;
    }
    var width = opts.width || 420;
    var height = opts.height || Math.round(width * 3.6 / (FIGURE_WIDTH_IN * 0.72));
    /* the name of a sounding can be any length */
    var title = opts.title || ((model.sounding_id || 'VES') + ' layer section'), titleWidth = width - 72;
    var above = (wrapText(title, titleWidth, TITLE_SIZE * TITLE_BOLD_WIDTH).length - 1) * 16;

    var f = frame({
      width: width, height: height + above,
      margin: { top: 30 + above, right: 108, bottom: 34, left: 60 },
      title: title, titleWidth: titleWidth,
      yLabel: 'Depth (m)', yDown: true, grid: false,
      xDomain: [0, 1], yDomain: [0, depthMax], xTicks: [],
    });
    var range = C.rhoColourRange([model]);

    /* a layer below the frame has no band to label */
    var bands = [];
    model.resistivities.forEach(function (rho, i) {
      var top = Number(tops[i]);
      if (i && !(top < depthMax)) return;
      var bottom = Math.min(i + 1 < tops.length ? Number(tops[i + 1]) : depthMax, depthMax);
      bands.push({ top: top, bottom: bottom, y: (f.fy(top) + f.fy(bottom)) / 2, colour: rhoRampColour(range, rho),
        text: C.fmtNum(rho, 4) + ' ohm-m', thin: bottom - top < 0.085 * depthMax });
    });
    /* a label with its plate on a thinner band covered the bands either side,
     * and at the top the title: the column gives up some of its width to the
     * ones outside */
    var thin = bands.filter(function (band) { return band.thin; });
    var x0 = f.margin.left, wide = f.plotW * (thin.length ? 0.6 : 1);
    bands.forEach(function (band, i) {
      var ya = f.fy(band.top), yb = f.fy(band.bottom);
      f.plot.appendChild(svgEl('rect', {
        x: x0, y: ya, width: wide, height: Math.max(yb - ya, 0), fill: band.colour,
      }, [svgEl('title', {
        text: band.text + ', ' + C.formatG(band.top) + '-' + C.formatG(band.bottom) + ' m',
      })]));
      if (i) {
        f.plot.appendChild(svgEl('line', { x1: x0, y1: ya, x2: x0 + wide, y2: ya,
          stroke: ON_RAMP_INK, 'stroke-width': 1.2 }));
      }
      if (band.thin) return;
      /* the resistivity is written on its own band, on a plate dark enough to
       * read against every colour on the ramp */
      var cx = x0 + wide / 2, tw = textWidth(band.text, 10.5);
      f.plot.appendChild(svgEl('rect', {
        x: cx - tw / 2 - 5, y: band.y - 9, width: tw + 10, height: 18, rx: 4,
        fill: '#000000', 'fill-opacity': 0.33,
      }));
      f.plot.appendChild(svgEl('text', {
        x: cx, y: band.y + 3.7, 'text-anchor': 'middle', 'font-size': 10.5,
        fill: ON_RAMP_INK, text: band.text,
      }));
    });
    if (thin.length) {
      /* the axis ends with the column, not under the figures beside it */
      f.plot.appendChild(svgEl('line', { x1: x0 + wide + 0.5, y1: f.margin.top + f.plotH, x2: x0 + f.plotW + 0.5,
        y2: f.margin.top + f.plotH, stroke: f.palette.surface, 'stroke-width': 2 }));
    }
    C.stackBlocks(thin.map(function (band) { return band.y - f.margin.top; }),
      thin.map(function () { return 0.06 * f.plotH; }), 0, 0, f.plotH).forEach(function (at, k) {
      var y = f.margin.top + at, edge = x0 + wide;
      f.plot.appendChild(polyline([[edge, thin[k].y], [edge + 0.035 * f.plotW, y], [edge + 0.05 * f.plotW, y]],
        { stroke: f.palette.muted, 'stroke-width': 1 }));
      f.plot.appendChild(svgEl('text', { x: edge + 0.06 * f.plotW, y: y + 3.7, 'font-size': 10.5,
        fill: f.palette.inkSoft, text: thin[k].text }));
    });
    markInvestigationDepth(f, opts.investigationDepth, depthMax);

    colourBar(f, {
      x: f.margin.left + f.plotW + 14, top: f.margin.top, height: f.plotH,
      range: range, label: 'Resistivity (ohm-m)',
    });
    return f.svg;
  }

  /* -------------------------------------- the apparent-resistivity section */

  /* Sutherland-Hodgman against a linear field: the part of a convex polygon
   * where the interpolated value is above (or below) `level`.
   *
   * A triangle's value varies linearly across it, so a level cuts it along a
   * straight line and each clip leaves a convex polygon. Two clips give the
   * band between two levels exactly, which is what tricontourf fills - not an
   * approximation of it. Vertices carry {x, y, value}. */
  function clipPolygonByValue(poly, keepAbove, level) {
    var out = [], i;
    for (i = 0; i < poly.length; i += 1) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      var inA = keepAbove ? a[2] >= level : a[2] <= level;
      var inB = keepAbove ? b[2] >= level : b[2] <= level;
      if (inA) out.push(a);
      if (inA !== inB && b[2] !== a[2]) {
        var t = (level - a[2]) / (b[2] - a[2]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, level]);
      }
    }
    return out;
  }

  /* mapping/subsurface.py apparent_resistivity_pseudosection: the readings
   * themselves laid out along the traverse, before any inversion has been
   * believed. The vertical axis is AB/2 - the electrode half-spacing - and is
   * labelled as such rather than converted to a depth, because the
   * pseudo-depth conversions vary with the very layering the figure is drawn
   * to reveal, and calling a measurement geometry a depth is how a
   * pseudo-section starts being read as a cross-section.
   *
   * `geometry` is what C.pseudosectionGeometry returned: the triangles it
   * hands over already have any pair of stations too far apart to correlate
   * left out, so no colour is drawn across ground nothing was measured on. */
  function apparentPseudosection(geometry, options) {
    if (!geometry || geometry.reason) return null;
    var opts = options || {};
    var xs = geometry.readings.x;
    var logY = geometry.readings.log_ab2;
    var rho = geometry.readings.rho;
    var levels = geometry.levels || [];
    var range = geometry.range || [1, 10];
    if (!xs.length || levels.length < 2) return null;

    var width = opts.width || figureWidth(760, 620);
    var narrow = width < 520, left = 62, right = narrow ? 14 : 96;
    var room = [width - left - right, Math.max(220, Math.round(width * 0.36))];
    /* Ground and spacings a little beyond the readings: the frame ran through
     * the end stations, and cut every dot on it in half. */
    var spare = 10 * PT, stations = geometry.stations_m || [];
    var first = Math.min.apply(null, stations), last = Math.max.apply(null, stations);
    var top = Math.min.apply(null, logY), foot = Math.max.apply(null, logY);
    var across = (last - first) / (room[0] - 2 * spare), down = Math.max(foot - top, 0.1) / (room[1] - 2 * spare);
    /* the names stand on the frame, clear of the readings and of each other,
     * with the title over them */
    var names = geometry.labels || [];
    var pegs = stations.map(function (x) { return [spare + (x - first) / across, 0]; });
    var places = placeNames(pegs, names.map(nameWidth), 12 - left, room[0] + Math.min(right - 6, 29), 3 * PT);
    var f = lineFrame({
      width: width, plotH: room[1], left: left, right: right, narrow: narrow, rise: riseOf(places),
      title: opts.title || geometry.title, xLabel: geometry.x_label, yLabel: geometry.y_label, yDown: true,
      xDomain: [first - spare * across, last + spare * across], yDomain: [top - spare * down, foot + spare * down],
      yTicks: (geometry.ticks || []).map(function (tick) { return { value: tick[0], label: tick[1] }; }),
      scale: { range: range, label: geometry.cbar_label }, note: geometry.note, noteColour: 'muted',
    }).f;
    var p = f.palette;
    var logLo = Math.log(range[0]), logHi = Math.log(range[1]);
    function colourFor(value) {
      return rampColour('viridis',
        logHi > logLo ? (Math.log(value) - logLo) / (logHi - logLo) : 0);
    }

    /* The banded fill between the readings. The two end bands are the ramp's
     * own ends rather than a midpoint, which is what extend="both" paints a
     * reading outside the level range: the colour says "off the scale", and a
     * midpoint colour would say it was an ordinary value. */
    /* One translucent group - `opacity`, which composites the group once, not
     * `fill-opacity`, which each child would apply on its own - so a piece
     * can be outlined in its own colour to close the anti-aliased seam
     * against its neighbour without the overlap printing as a darker line. */
    var fill = svgEl('g', { opacity: 0.85 });
    f.plot.appendChild(fill);
    function fillPiece(piece, colour) {
      if (piece.length < 3) return;
      /* A triangle with an edge lying exactly on a level - which is the
       * ordinary case here, because the outermost levels are the smallest and
       * largest readings themselves - clips to a polygon of no area. Drawing
       * it adds an invisible path per triangle per level and nothing else. */
      var twice = 0, j;
      for (j = 0; j < piece.length; j += 1) {
        var u = piece[j], w = piece[(j + 1) % piece.length];
        twice += u[0] * w[1] - w[0] * u[1];
      }
      if (Math.abs(twice) < 1e-12) return;
      var d = '', i;
      for (i = 0; i < piece.length; i += 1) {
        d += (i ? 'L' : 'M') + f.fx(piece[i][0]).toFixed(2) + ' ' +
          f.fy(piece[i][1]).toFixed(2);
      }
      fill.appendChild(svgEl('path', {
        d: d + 'Z', fill: colour, stroke: colour, 'stroke-width': 0.6,
        'stroke-linejoin': 'round',
      }));
    }
    (geometry.triangles || []).forEach(function (tri) {
      var poly = tri.map(function (idx) { return [xs[idx], logY[idx], rho[idx]]; });
      fillPiece(clipPolygonByValue(poly, false, levels[0]), rampColour('viridis', 0));
      var k;
      for (k = 0; k < levels.length - 1; k += 1) {
        /* A band takes the colour of the value halfway along it *on the
         * scale it is drawn on*, which here is logarithmic: contour.py's
         * _process_levels sets layers to sqrt(l[k]) * sqrt(l[k+1]) when the
         * norm is a LogNorm, not to the arithmetic mean. Taking the
         * arithmetic mean put every band up the ramp from the one matplotlib
         * paints - six parts in 255 on a four-decade section, which is more
         * than the whole error of the ramp table itself - and a pseudo-section
         * is read by matching a colour against the bar beside it. */
        fillPiece(
          clipPolygonByValue(clipPolygonByValue(poly, true, levels[k]),
            false, levels[k + 1]),
          colourFor(Math.sqrt(levels[k]) * Math.sqrt(levels[k + 1])));
      }
      fillPiece(clipPolygonByValue(poly, true, levels[levels.length - 1]),
        rampColour('viridis', 1));
    });

    /* and the readings themselves on top: the colour between two stations is
     * interpolation, the dots are where the instrument actually was */
    xs.forEach(function (x, i) {
      f.plot.appendChild(marker(f.fx(x), f.fy(logY[i]), 'circle',
        colourFor(rho[i]), ON_RAMP_INK, 3.6));
    });

    places.forEach(function (at, k) {
      if (at[1] >= -NAME_SIZE * 1.2) return;
      var x = f.margin.left + pegs[k][0];
      f.svg.appendChild(polyline([[x, f.margin.top], [x, f.margin.top + at[1] + NAME_SIZE * 0.6]],
        { stroke: p.muted, 'stroke-width': 0.8 }));
    });
    places.forEach(function (at, k) { writeName(f, f.margin.left + at[0], f.margin.top + at[1], names[k]); });
    return f.svg;
  }
  /* ------------------------------------------------------- maps of a survey */

  /* maps.py _format_grid's tick labels: plain metres, no thousands separator
   * and no offset, because a grid reference is copied off the axis onto a
   * field sheet and 793,500 is not what a GPS will accept. */
  function utmTickLabel(value) {
    return Math.abs(value - Math.round(value)) < 1e-6
      ? String(Math.round(value)) : C.formatG(value);
  }

  /* The surface as one filled outline to a band, its edges where the
   * interpolation crosses the level, as contourf draws them. Whole cells of
   * one band in a row are one rectangle; a cell the hull clip blanked is left
   * out, so that the ground shows through where nothing was measured.
   *
   * The opacity goes on the group, and each band has a hairline of its own
   * colour round it. Two shapes that only touch are each blended with the page
   * along the join, and a pale seam showed between every two of them. */
  function surfaceBands(grid, levels, colours, opacity, fx, fy) {
    var group = svgEl('g', { opacity: opacity, 'data-surface': 'bands' });
    var paths = colours.map(function () { return []; }), nx = grid.nx, z = grid.z;

    function bandOf(value) {
      for (var k = levels.length - 2; k > 0; k--) if (value >= levels[k]) return k;
      return 0;
    }
    function add(band, points) {
      if (points.length < 3) return;
      paths[band].push('M' + points.map(function (point) {
        return tenth(fx(point[0]), 100) + ' ' + tenth(fy(point[1]), 100);
      }).join('L') + 'Z');
    }
    /* the part of a cell on one side of a level */
    function cut(points, level, above) {
      var out = [];
      points.forEach(function (b, i) {
        var a = points[(i + points.length - 1) % points.length];
        var before = above ? a[2] >= level : a[2] <= level, now = above ? b[2] >= level : b[2] <= level;
        if (before !== now) {
          var t = (level - a[2]) / (b[2] - a[2]);
          out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, level]);
        }
        if (now) out.push(b);
      });
      return out;
    }

    for (var j = 0; j < grid.ny - 1; j++) {
      var run = -1, from = 0;
      for (var i = 0; i < nx; i++) {
        var corners = i === nx - 1 ? [] : [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(corner).filter(known);
        var bands = corners.map(function (at) { return bandOf(at[2]); });
        var low = Math.min.apply(null, bands), high = Math.max.apply(null, bands);
        var whole = corners.length === 4 && low === high ? low : -1;
        if (run >= 0 && whole !== run) {
          add(run, [[grid.x[from], grid.y[j]], [grid.x[i], grid.y[j]], [grid.x[i], grid.y[j + 1]],
            [grid.x[from], grid.y[j + 1]]]);
        }
        if (whole !== run) { run = whole; from = i; }
        if (whole >= 0 || corners.length < 3) continue;
        for (var band = low; band <= high; band++) {
          var part = band > low ? cut(corners, levels[band], true) : corners;
          add(band, band < high ? cut(part, levels[band + 1], false) : part);
        }
      }
    }
    paths.forEach(function (parts, band) {
      if (parts.length) {
        group.appendChild(svgEl('path', { d: parts.join(''), fill: colours[band], stroke: colours[band],
          'stroke-width': 0.3, 'stroke-linejoin': 'round' }));
      }
    });
    return group;

    function corner(at) { return [grid.x[at[0]], grid.y[at[1]], z[at[1] * nx + at[0]]]; }
    function known(at) { return at[2] !== null && at[2] !== undefined; }
  }

  /* The white contour lines matplotlib draws over the bands.
   *
   * ax.contour(levels=cs.levels, colors="white") is not decoration on these
   * maps: it is what makes a band boundary a line a reader can follow across
   * the sheet, and what a depth is read off. Marching squares over the same
   * grid, one path per level, with any cell the hull clip blanked left out -
   * a contour has to stop where the measurements do. */
  function contourLinePaths(grid, levels) {
    var paths = [], li;
    for (li = 0; li < levels.length; li += 1) paths.push([]);
    var nx = grid.nx, z = grid.z, j, i;
    for (j = 0; j < grid.ny - 1; j += 1) {
      for (i = 0; i < nx - 1; i += 1) {
        var bl = z[j * nx + i], br = z[j * nx + i + 1];
        var tl = z[(j + 1) * nx + i], tr = z[(j + 1) * nx + i + 1];
        if (bl === null || br === null || tl === null || tr === null) continue;
        var lo = Math.min(bl, br, tl, tr), hi = Math.max(bl, br, tl, tr);
        var x0 = grid.x[i], x1 = grid.x[i + 1];
        var y0 = grid.y[j], y1 = grid.y[j + 1];
        for (li = 0; li < levels.length; li += 1) {
          var level = levels[li];
          if (level <= lo || level > hi) continue;
          /* the four edge crossings, in the order bottom, right, top, left */
          var pts = [];
          if ((bl > level) !== (br > level)) {
            pts.push([x0 + (x1 - x0) * (level - bl) / (br - bl), y0]);
          } else { pts.push(null); }
          if ((br > level) !== (tr > level)) {
            pts.push([x1, y0 + (y1 - y0) * (level - br) / (tr - br)]);
          } else { pts.push(null); }
          if ((tl > level) !== (tr > level)) {
            pts.push([x0 + (x1 - x0) * (level - tl) / (tr - tl), y1]);
          } else { pts.push(null); }
          if ((bl > level) !== (tl > level)) {
            pts.push([x0, y0 + (y1 - y0) * (level - bl) / (tl - bl)]);
          } else { pts.push(null); }
          var present = [];
          var e;
          for (e = 0; e < 4; e += 1) if (pts[e]) present.push(e);
          if (present.length === 2) {
            paths[li].push([pts[present[0]], pts[present[1]]]);
          } else if (present.length === 4) {
            /* A saddle: the same four crossings join up two different ways
             * and the cell centre decides which, the way matplotlib's own
             * contour generator decides it. Pairing them the other way puts
             * a cross through the cell instead of two corners cut off. */
            var mean = (bl + br + tl + tr) / 4;
            if ((mean > level) === (bl > level)) {
              paths[li].push([pts[0], pts[1]]);
              paths[li].push([pts[2], pts[3]]);
            } else {
              paths[li].push([pts[0], pts[3]]);
              paths[li].push([pts[1], pts[2]]);
            }
          }
        }
      }
    }
    return paths;
  }

  /* What the maps of one survey share: _lay_out in groundwater/mapping/maps.py.
   *
   * The frame is the ground round the pegs, a metre east drawn as long as a
   * metre north, with the grid of the survey's own UTM zone along it. Under the
   * survey lies the ground of the region, where the map is wide enough to carry
   * it. The colour bar is exactly as tall as the map; the key, the notes and the
   * credits stand under the frame, where they cover none of it.
   *
   * `spec`: `title`; `zone`; `extent`, [x0, x1, y0, y1] in that zone's metres;
   * `surface`, {grid, levels, colours, opacity, lines}; `scale`, what mapBands
   * gives, for the bar; `pegs`, in the order their labels are placed, each
   * {easting, northing, name, shape, size, colour, edge, edgeWidth, lines,
   * shorter, alone, bold}; `key` and `keyTitle`; `notes`; and `width`.
   *
   * On a phone it is drawn on a narrower page, whose type can be read there,
   * unless the labels of a dense survey have no room on it: then on the
   * report's page (`page`), to be read by enlarging it.
   */
  function surveySheet(spec, page) {
    page = page || mapPage(spec.width);
    var LEFT = 33, TALLEST = 421, title = titleRows(spec.title, page.points - 14.4), TOP = 24.5 + title.more;
    var paper = mapPaper(page, spec.title), sheet = paper.sheet;
    var x0 = spec.extent[0], x1 = spec.extent[1], y0 = spec.extent[2], y1 = spec.extent[3];
    var shape = (y1 - y0) / Math.max(x1 - x0, 1e-9);
    var thick = 12.5, label = !spec.scale ? [] : typeLines(spec.scale.label,
      Math.max(64, Math.min(TALLEST, (page.points - LEFT - 62) * shape) - 6), 7.4);
    /* without a bar, room for half the number of an easting at the frame's edge */
    var beside = spec.scale ? mapBarRoom(spec.scale, label, thick) : 14;
    var wide = Math.min(page.points - LEFT - beside, TALLEST / shape), high = wide * shape;
    var scale = wide / (x1 - x0), left = LEFT + (page.points - LEFT - beside - wide) / 2;
    function fx(easting) { return (easting - x0) * scale; }
    function fy(northing) { return high - (northing - y0) * scale; }

    mapTitle(paper, title, page.points / 2);
    var host = svgEl('g', { 'data-frame': tenth(wide) + ' ' + tenth(high),
      transform: 'translate(' + tenth(left) + ' ' + tenth(TOP) + ')' });
    sheet.appendChild(host);

    var corners = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(function (at) {
      return C.utmToGeographic(at[0], at[1], spec.zone);
    });
    var box = corners.reduce(function (sum, at) { return boxJoined(sum, [at.lon, at.lat, at.lon, at.lat]); },
      [Infinity, Infinity, -Infinity, -Infinity]);
    var ground = groundShown(box);
    var frame_ = mapFrame({ page: page, host: host, box: box, wide: wide, high: high, zone: spec.zone,
      extent: [x0, y0, x1, y1], plain: !ground });
    frame_.drawGround({ reliefColour: true });
    frame_.reference({ borders: [], surface: spec.surface ? surveySurface(spec.surface, fx, fy) : null });
    utmGrid();
    var spots = spec.pegs.map(function (peg) {
      var at = C.utmToGeographic(peg.easting, peg.northing, spec.zone);
      var mark = mapMarker(fx(peg.easting), fy(peg.northing), peg.shape || 'o',
        tenth(peg.size * page.names, 100), peg.colour, peg.edge || MAP_INK, peg.edgeWidth || 1.2);
      mark.setAttribute('data-marker', 'peg');
      frame_.layer.marks.appendChild(mark);
      return [at.lon, at.lat];
    });
    frame_.scaleAndNorth(spots);
    frame_.neatline();
    var placed = placePegLabels(spec.pegs.map(function (peg) {
      return { at: [fx(peg.easting), high - fy(peg.northing)], reach: peg.size * page.names / 2 + 0.6,
        lines: peg.lines, shorter: peg.shorter, alone: peg.alone, bold: peg.bold };
    }), frame_.board, page);
    if (!placed.clear && page.points < reportPage().points) return surveySheet(spec, reportPage(spec.width));
    if (placed.names) host.setAttribute('data-labels', 'names');
    placed.labels.forEach(function (item, i) {
      if (item) drawPegLabel(frame_.layer.top, item, spec.pegs[i], high);
    });
    if (ground) {
      placed.labels.filter(Boolean).forEach(function (item) {
        frame_.board.take(item.box[0] - 2, item.box[1] - 2, item.box[2] + 2, item.box[3] + 2);
      });
      spec.pegs.forEach(function (peg) {
        frame_.board.mark(fx(peg.easting), high - fy(peg.northing), 9);
      });
      frame_.places({ most: 8 });
      frame_.riverNames({ most: 3 });
      frame_.countryNames();
    }
    if (spec.scale) {
      mapBar(host, { scale: spec.scale, x: wide + 5.8, y: 0, length: high, thick: thick, lines: label });
    }
    return paper.finish(smallPrint(TOP + high + 32), frame_.waits);

    /* Round numbers of metres, no more than their figures leave room for: a
     * seven-digit northing is half an inch long, and lies on its side. There is
     * none where the two axes meet, or the two run into each other. */
    function utmGrid() {
      function ticks(lo, hi, most) {
        return C.locatorTicks(lo, hi, most, [1, 2, 2.5, 5, 10], 2).filter(function (at) {
          return at > lo + 0.05 * (hi - lo) && at <= hi;
        });
      }
      function line(at) {
        frame_.layer.over.appendChild(svgEl('line', Object.assign(at,
          { stroke: '#000000', 'stroke-opacity': 0.125, 'stroke-width': 0.5 })));
      }
      function tick(at) {
        frame_.layer.top.appendChild(svgEl('line', Object.assign(at, { stroke: MAP_INK_FAINT, 'stroke-width': 0.6 })));
      }
      function type(text, x, y, size, onEnd) {
        frame_.layer.top.appendChild(svgEl('text', { x: tenth(x), y: tenth(y), 'text-anchor': 'middle',
          'font-size': size, fill: MAP_INK_MUTED, text: text,
          transform: onEnd ? 'rotate(-90 ' + tenth(x) + ' ' + tenth(y) + ')' : null }));
      }
      var names = C.mapAxisLabels(spec.zone);
      ticks(x0, x1, 5).forEach(function (at) {
        var x = tenth(fx(at), 100);
        line({ x1: x, y1: 0, x2: x, y2: tenth(high, 100) });
        tick({ x1: x, y1: tenth(high, 100), x2: x, y2: tenth(high + 3, 100) });
        type(utmTickLabel(at), x, high + 10.4, 7);
      });
      var last = Infinity;
      ticks(y0, y1, Math.min(5, Math.max(1, Math.floor(high / 43.2)))).forEach(function (at) {
        var y = tenth(fy(at), 100), text = utmTickLabel(at);
        line({ x1: 0, y1: y, x2: tenth(wide, 100), y2: y });
        tick({ x1: -3, y1: y, x2: 0, y2: y });
        /* on a map so low that two would run into one, the first alone */
        if (last - y < typeWidth(text, 7) + 4) return;
        type(text, -6, y, 7, true);
        last = y;
      });
      type(names.x, wide / 2, high + 21.5, 7.5);
      type(names.y, -17.5, high / 2, 7.5, true);
    }

    /* The key, the notes in red and the credits, from `top` down: returned is
     * where they end. */
    function smallPrint(top) {
      var middle = left + wide / 2, centred = { 'text-anchor': 'middle' };
      var key = centredKey((spec.key || []).concat(ground ? keyForGround(box, []) : []), page.points - 14.4);
      if (key.high) {
        if (spec.keyTitle) paper.small([spec.keyTitle], page.points / 2, top - 1, 7.2, 0, MAP_INK, centred);
        top += spec.keyTitle ? 12 : 0;
        key.draw(sheet, page.points / 2, top);
        top += key.high + 2;
      }
      (spec.notes || []).filter(Boolean).forEach(function (note) {
        var lines = typeLines(note, page.points - 60, 7);
        paper.small(lines, middle, top, 7, 9.6, '#B00020', Object.assign({ 'data-note': 'survey' }, centred));
        top += lines.length * 9.6 + 2;
      });
      var credit = !ground ? [] : typeLines(creditLine([C.phrase('maps.note_generalised')]
        .concat(creditsForGround(box, []))), page.points - 60, 5.8);
      paper.small(credit, page.points / 2, top, 5.8, 7.9, MAP_INK_FAINT, centred);
      return top + credit.length * 7.9 + 5;
    }
  }

  function surveySurface(surface, fx, fy) {
    var group = svgEl('g');
    group.appendChild(surfaceBands(surface.grid, surface.levels, surface.colours, surface.opacity, fx, fy));
    if (surface.lines) {
      contourLinePaths(surface.grid, surface.levels).forEach(function (segments) {
        if (!segments.length) return;
        group.appendChild(svgEl('path', { fill: 'none', stroke: ON_RAMP_INK, 'stroke-width': 0.5,
          d: segments.map(function (seg) {
            return 'M' + tenth(fx(seg[0][0]), 100) + ' ' + tenth(fy(seg[0][1]), 100) +
              'L' + tenth(fx(seg[1][0]), 100) + ' ' + tenth(fy(seg[1][1]), 100);
          }).join('') }));
      });
    }
    return group;
  }

  /* ----------------------------------------------------- the pegs' labels */

  /* Where a label may sit round its peg, as [dx, dy, radius] in points with dy
   * up (maps.py _LABEL_SLOTS), nearest first: the diagonals and the four
   * quarters of each ring, and every ten degrees after them. Before any of them
   * stands the place where every label is written, up and to the right of its
   * peg. */
  var LABEL_SLOTS = (function () {
    var slots = [[11, 6, 0]], angles = [30, 150, -30, -150, 90, -90, 0, 180];
    for (var a = -170; a < 180; a += 10) {
      if (angles.indexOf(a) < 0) angles.push(a);
    }
    for (var radius = 12; radius < 330; radius += 8) {
      angles.forEach(function (angle) {
        slots.push([radius * Math.cos(angle * RADIAN), 0.6 * radius * Math.sin(angle * RADIAN), radius]);
      });
    }
    return slots;
  }());
  /* past this distance from its peg, in points, a label has a leader line */
  var LEADER_FROM = 16;
  /* What a clear place costs over one a point nearer. A leader through a peg, a
   * label or another leader costs more than any distance. A place as near to
   * another peg as to the label's own costs a few rings, close by more than far
   * off: the label would be read as that peg's. */
  var LEADER_CROSSING = 1000, ASTRAY = [40, 12];
  /* And one that covers something more than any that does not, by its square
   * points. A label is still read with a few of its letters over a peg, but not
   * with four or more of them under another label. */
  var COVERING = 1e6, UNREAD = COVERING + 200;
  /* how often the labels a leader runs through are placed again */
  var LABEL_SWEEPS = 4;
  /* the size of a label in a report, and how far apart its lines are */
  var PEG_TYPE = 8, PEG_ROW = 1.2;

  /* maps.py _label_places. On a dense survey the labels, all written to the
   * right of their pegs, ran through each other and through the next pegs, and
   * the map named nobody. In the order given, each takes the place that costs
   * least of those inside the frame that cover no peg, no plate and no label.
   * The ones a leader runs through, or whose own leader runs through something,
   * are then placed again round the others while that costs less. Where nothing
   * is clear a label goes where it covers least. One moved off its peg, or as
   * near to another peg as to its own, is tied to its own by a leader line.
   *
   * A survey too dense for every label in full is placed again with the shorter
   * wording of each (`shorter`): the grade line, which the table above the map
   * carries for every point, gives way, except at the target. Where one still
   * cannot be read the names alone are written (`alone`), and only those there
   * is room for: labels on top of one another name nobody. On a phone's page
   * they are first placed in its smallest type, and then each with its name.
   *
   * `pegs`: {at, reach, lines, shorter, alone, bold}, the places in points from
   * the frame's lower left; so are the `labels` returned, null for one that is
   * left out, `clear` where none of them covers anything and `names` where they
   * are the names alone. */
  function placePegLabels(pegs, board, page) {
    /* a label against the neatline would lose its last letter's halo */
    var frame = [2, 2, board.wide - 2, board.high - 2];
    var solid = pegs.map(function (peg) {
      return [peg.at[0] - peg.reach, peg.at[1] - peg.reach, peg.at[0] + peg.reach, peg.at[1] + peg.reach];
    }).concat(board.taken);

    function sum(values) { return values.reduce(function (a, b) { return a + b; }, 0); }

    /* Every place of one label and what each costs whatever the other labels
     * do, the cheapest first. */
    function choicesOf(peg, text, size) {
      /* a long name is broken over rows as on the other maps: it ran out of the
       * frame on both sides */
      var lines = nameRows(text[0], size, 'bold', board.wide).concat(text.slice(1));
      var w = widestOf(lines, size, peg.bold ? 'bold' : null), h = lines.length * size * PEG_ROW;
      var x = peg.at[0], y = peg.at[1], others = [], own = [];
      /* two readings on one peg are told apart by their labels alone */
      pegs.forEach(function (other) {
        (Math.hypot(other.at[0] - x, other.at[1] - y) > 0.5 ? others : own).push(other.at);
      });
      function nearest(box, spots) {
        return spots.reduce(function (least, at) { return Math.min(least, offBox(box, at[0], at[1])); }, Infinity);
      }
      return LABEL_SLOTS.map(function (slot, order) {
        var dx = slot[0] * page.names, dy = slot[1] * page.names, far = Math.hypot(dx, dy);
        var out = Math.min(1, 9 * page.names / far);
        var anchor = dx > 1 ? 'start' : dx < -1 ? 'end' : 'middle';
        var from = x + dx - (anchor === 'start' ? 0 : anchor === 'end' ? w : w / 2);
        /* the first line's foot stands at `dy` where the label is written; in
         * any other place the label stands on it, hangs from it or is halved by it */
        var top = y + dy + (!order ? 0.875 * size : dy > 1 ? h : dy < -1 ? 0 : h / 2);
        var box = [from, top - h, from + w, top];
        var astray = nearest(box, others) < nearest(box, own) + TOLD_APART;
        var leads = order > 0 && far > LEADER_FROM || astray;
        /* a leader leaves its own peg nine points out */
        var line = [x + dx * out, y + dy * out, x + dx, y + dy];
        var covers = w * h - sharedGround(box, frame) + sum(solid.map(function (b) { return sharedGround(box, b); }));
        return { order: order, lines: lines, size: size, anchor: anchor, x: x + dx, top: top, box: box,
          leader: leads ? line : null, covers: covers < 1e-9 ? 0 : covers,
          cost: slot[2] + (astray ? ASTRAY[far > LEADER_FROM ? 1 : 0] : 0) + (!leads ? 0 : LEADER_CROSSING *
            solid.filter(function (b) { return lineMeets(line, b) && offBox(b, x, y) > 0; }).length) };
      }).sort(function (a, b) { return a.covers - b.covers || a.cost - b.cost || a.order - b.order; });
    }

    function place(wording, size) {
      /** @type {Array<any>} */
      var placed = pegs.map(function () { return null; }), sparing = wording === 'alone';
      var choices = pegs.map(function (peg) {
        return choicesOf(peg, wording === 'name' ? peg.lines.slice(0, 1) : peg[wording] || peg.lines, size);
      });

      /* what a place costs label k among the others as they stand */
      function costOf(at, k) {
        var covers = at.covers, crossed = 0;
        placed.forEach(function (other, j) {
          if (!other || j === k) return;
          /* two labels side by side need a space between them, as two words do */
          var room = [other.box[0] - 2.5, other.box[1], other.box[2] + 2.5, other.box[3]];
          covers += sharedGround(at.box, room);
          if (other.leader && lineMeets(other.leader, at.box)) crossed += 1;
          if (at.leader && lineMeets(at.leader, room)) crossed += 1;
          if (at.leader && other.leader && linesCut(at.leader, other.leader)) crossed += 1;
        });
        /* a crossed leader is untidy, overlapping words cannot be read */
        return covers > 1e-9 ? COVERING + covers : at.cost + LEADER_CROSSING * crossed;
      }
      function cheapest(k) {
        var least = Infinity, best = choices[k][0];
        choices[k].some(function (at) {
          if ((at.covers ? COVERING + at.covers : at.cost) >= least) return true;
          var cost = costOf(at, k);
          if (cost < least) { best = at; least = cost; }
          return false;
        });
        return best;
      }

      pegs.forEach(function (_, k) {
        var best = cheapest(k);
        placed[k] = sparing && k && costOf(best, k) >= COVERING ? null : best;
      });
      for (var sweep = 0, moved = true; sweep < LABEL_SWEEPS && moved; sweep++) {
        moved = false;
        for (var k = 0; k < pegs.length; k++) {
          if (!placed[k]) continue;
          var now = costOf(placed[k], k), other = now < LEADER_CROSSING ? placed[k] : cheapest(k);
          if (costOf(other, k) < now - 1e-9) { placed[k] = other; moved = true; }
        }
      }
      return { labels: placed, names: sparing || wording === 'name',
        dearest: Math.max.apply(null, placed.map(function (at, k) { return at ? costOf(at, k) : 0; })) };
    }

    var type = nameSize(page, PEG_TYPE), best = place('lines', type);
    if (best.dearest >= LEADER_CROSSING) best = place('shorter', type);
    if (page.names < 1) {
      ['shorter', 'name'].forEach(function (wording) {
        if (best.dearest >= COVERING) best = place(wording, LEAST_TYPE);
      });
    } else if (best.dearest >= UNREAD && pegs[0].alone) {
      best = place('alone', type);
    }
    return { labels: best.labels, clear: best.dearest < COVERING, names: best.names };
  }

  /* Whether two lines, each [x0, y0, x1, y1], cut each other. */
  function linesCut(a, b) {
    var ux = a[2] - a[0], uy = a[3] - a[1], vx = b[2] - b[0], vy = b[3] - b[1];
    var gx = b[0] - a[0], gy = b[1] - a[1], turn = ux * vy - uy * vx || 1e-12;
    var s = (gx * vy - gy * vx) / turn, t = (gx * uy - gy * ux) / turn;
    return s >= 0 && s <= 1 && t >= 0 && t <= 1;
  }

  function drawPegLabel(host, item, peg, high) {
    if (item.leader) {
      host.appendChild(svgEl('line', { x1: tenth(item.leader[0]), y1: tenth(high - item.leader[1]),
        x2: tenth(item.leader[2]), y2: tenth(high - item.leader[3]), stroke: '#555555', 'stroke-width': 0.6,
        'data-leader': peg.name }));
    }
    item.lines.forEach(function (line, i) {
      host.appendChild(svgEl('text', { x: tenth(item.x),
        y: tenth(high - item.top + (0.875 + i * PEG_ROW) * item.size), 'text-anchor': item.anchor,
        'font-size': tenth(item.size, 100), 'font-weight': peg.bold ? 700 : null, fill: MAP_INK,
        stroke: '#FFFFFF', 'stroke-width': 2.2, 'stroke-opacity': 0.9, 'stroke-linejoin': 'round',
        'paint-order': 'stroke', 'data-peg': peg.name, text: line }));
    });
  }

  /* ------------------------------------------------------- subsurface maps */

  /* One of the four subsurface maps of mapping/subsurface.py: depth to
   * bedrock, interpreted aquifer thickness, bedrock surface elevation and
   * aquifer protective capacity. `data` is one entry of C.subsurfaceMapSet, so
   * the grid, the levels, the class table, the station text and the note are
   * all the engine's; this draws them.
   *
   * The three continuous maps are a banded fill on their own colour ramp with
   * a bar beside them. Protective capacity is drawn in its standard classes
   * with a key instead, because the decision it informs is categorical and a
   * smooth ramp invites reading a difference between 0.68 and 0.71 siemens
   * that the method does not support. Every class is in the key: which ones a
   * survey found none of is part of what the map says.
   *
   * options: {width, zone} - the UTM zone goes on the axis, because two
   * eastings in different zones are not comparable numbers. */
  function subsurfaceMap(data, options) {
    if (!data || data.reason || !data.extent) return null;
    var opts = options || {}, levels = data.levels || [], drawn = !!data.grid && levels.length > 1;
    var last = levels[levels.length - 1];
    var colours = data.classed ? (data.classes || []).map(function (klass) { return klass[3]; })
      : levels.slice(1).map(function (level, k) {
        return rampColour(data.cmap, last > levels[0]
          ? ((level + levels[k]) / 2 - levels[0]) / (last - levels[0]) : 0.5);
      });
    return surveySheet({
      title: opts.title || data.title, width: opts.width, extent: data.extent,
      zone: opts.zone || C.inferZoneForSierraLeone(data.extent[0]),
      surface: drawn ? { grid: data.grid, levels: levels, colours: colours, opacity: data.classed ? 0.8 : 0.86,
        lines: !data.classed } : null,
      scale: drawn && !data.classed ? mapBands(levels, colours, data.level_labels, data.cbar_label) : null,
      /* the ring is the measurement, and the surface between two of them is an
       * interpolation: the map has to let a reader tell the two apart */
      pegs: (data.points || []).map(function (point) {
        return { easting: point.easting, northing: point.northing, name: point.label, bold: true,
          size: point.colour ? 11 : 7, colour: point.colour || '#FFFFFF', edge: point.colour ? '#222222' : MAP_INK,
          edgeWidth: point.colour ? 1.3 : 1.2,
          lines: String(point.text === undefined ? point.label : point.text).split('\n') };
      }),
      key: data.classed ? (data.legend || []).map(function (item) {
        return { label: item.label, kind: 'area', colour: item.colour, edge: '#222222' };
      }) : [],
      keyTitle: data.legend_title, notes: [data.note],
    });
  }

  /* All four maps in the order reporting/geophysical.py plans them, each
   * either an <svg> or null with the reason beside it, so the report layer can
   * write "<name>: <reason>" for the ones the survey cannot support without
   * losing the ones it can. */
  function subsurfaceMaps(interpretations, options) {
    return C.subsurfaceMapSet(interpretations, options).map(function (data) {
      return {
        key: data.key, name: data.name, title: data.title,
        reason: data.reason || null, data: data,
        svg: data.reason ? null : subsurfaceMap(data, options),
      };
    });
  }
  /* ------------------------------------------ the drill-target suitability map */

  /* maps.py suitability_map: the scored VES points on the ground they were
   * surveyed on, coloured by the confidence-weighted score. `data` is what
   * C.suitabilityMapData returned, so the pegs, the surface, the star, the
   * wording of the key and the tie note are all the engine's; this draws them.
   *
   * The figure exists so that somebody walks to one peg and not to the other,
   * which is why the recommended target is a star with its grid coordinates
   * beside it, and why a tie takes the star off both points and says under the
   * map why it is not there.
   *
   * The colours are ten steps, the same for the pegs, the surface and the bar,
   * and the bar stands beside two pegs as much as beside twenty: a colour with
   * no key is a guess.
   *
   * options: {width, zone, title} - the zone defaults to the one the engine
   * inferred, because a map that does not say which zone its metres are in
   * cannot be walked back to. */
  function suitabilityMap(data, options) {
    if (!data || data.reason || !data.extent) return null;
    var opts = options || {}, ramp = data.cmap || 'RdYlGn', levels = data.levels;
    var steps = levels.length - 1;
    /* the entry of the 256 that matplotlib's BoundaryNorm gives each step */
    var colours = levels.slice(1).map(function (_, k) {
      return rampColour(ramp, (Math.floor(k * 255 / (steps - 1)) + 0.5) / 256);
    });
    function valued(value) { return value !== null && value !== undefined; }
    function colourOf(value) {
      if (!valued(value)) return '#888888';
      var step = Math.floor((Number(value) - levels[0]) / (levels[steps] - levels[0]) * steps);
      return colours[Math.min(steps - 1, Math.max(0, step))];
    }
    var points = data.points || [];
    return surveySheet({
      title: opts.title || data.title, width: opts.width, extent: data.extent,
      zone: opts.zone || data.zone || C.inferZoneForSierraLeone(data.extent[0]),
      surface: data.grid ? { grid: data.grid, levels: levels, colours: colours, opacity: 0.75 } : null,
      scale: points.some(function (point) { return valued(point.value); })
        ? mapBands(levels, colours, null, data.cbar_label || 'Drilling suitability, confidence weighted (0-100)')
        : null,
      /* the target's label is placed first and then by rank, so the peg that
       * somebody walks to keeps the nearest place */
      pegs: points.slice().sort(function (a, b) {
        return Number(!!b.recommended) - Number(!!a.recommended) || (a.rank || 1e6) - (b.rank || 1e6);
      }).map(function (point) {
        var full = point.text === undefined ? point.label : point.text;
        return { easting: point.easting, northing: point.northing, name: point.label, bold: !!point.recommended,
          shape: point.recommended ? '*' : 'o', size: point.recommended ? 18 : 11, colour: colourOf(point.value),
          lines: String(full).split('\n'),
          shorter: String(point.compact_text === undefined ? full : point.compact_text).split('\n'),
          alone: point.recommended ? String(full).split('\n') : [point.label] };
      }),
      /* each entry is drawn as the peg it was taken from: a key in a colour that
       * no peg on the map carries says the colour means nothing */
      key: (data.legend || []).map(function (item) {
        var star = item.kind === 'star';
        return { label: item.label, kind: 'marker', marker: star ? '*' : 'o', size: star ? 13 : 8,
          colour: colourOf(item.value), edge: MAP_INK, edgeWidth: 1 };
      }),
      notes: [data.note, data.tie_note],
    });
  }

  /* --------------------------------------------------- the ground profile */

  /* mapping/subsurface.py ground_profile_along_traverse: the land surface
   * along the traverse, with grass on it, earth under it and a peg at each
   * station the crew levelled. `data` is what C.groundProfileData returned; a
   * survey that cannot support the figure returns null there and nothing is
   * drawn here, because reporting/geophysical.py omits this figure silently
   * rather than drawing a ground surface it did not measure.
   *
   * Between two stations the ground is drawn straight: the levels are
   * measured at the pegs and nothing was levelled between them. A gap wider
   * than the soundings reach starts a new run, and neither the line nor the
   * ground under it crosses it: a straight line there is a slope nobody
   * levelled. A station with no level is not drawn and the note counts it.
   */
  function groundProfile(data, options) {
    if (!data || data.reason) return null;
    var opts = options || {}, stations = data.stations || [], known = [];
    stations.forEach(function (station, k) {
      if (station.elevation_m !== null && station.elevation_m !== undefined) known.push(k);
    });
    if (known.length < 2) return null;
    var width = opts.width || figureWidth(680, 620);
    return onPaper(function () {
      var left = 58, right = 18, room = [width - left - right, Math.max(170, Math.round(width * 0.27))];
      var levels = known.map(function (k) { return stations[k].elevation_m; });
      var along = known.map(function (k) { return stations[k].chainage_m; });
      var low = Math.min.apply(null, levels), high = Math.max.apply(null, levels);
      var first = Math.min.apply(null, along), last = Math.max.apply(null, along);
      /* a metre of relief is not drawn as a hillside */
      var level = (low + high) / 2, relief = Math.max(high - low, 2.0);
      var across = (last - first) / (room[0] - 32 * PT), up = relief / (room[1] - 58 * PT);
      var xDomain = [first - 16 * PT * across, last + 16 * PT * across];
      var yDomain = [level - relief / 2 - 28 * PT * up, level + relief / 2 + 30 * PT * up];
      function at(k) {
        return [(stations[k].chainage_m - xDomain[0]) / across, (yDomain[1] - stations[k].elevation_m) / up];
      }
      var pegs = known.map(at);
      var grounds = (data.runs || [known]).map(function (run) {
        var points = run.map(at), end = points[points.length - 1];
        /* the peg stands on a little of its own ground at either end */
        return [[points[0][0] - 7 * PT, points[0][1]]].concat(points, [[end[0] + 7 * PT, end[1]]]);
      });
      /* a name clears the highest ground under the whole of it, where it is
       * written: at an end of the line that is not over its own peg */
      var names = known.map(function (k) { return stations[k].label || ''; }), widths = names.map(nameWidth);
      var ends = [3 * PT, room[0] + 6 * PT];
      var places = placeNames(pegs.map(function (peg, k) {
        var x = Math.min(Math.max(peg[0], ends[0] + widths[k] / 2), ends[1] - widths[k] / 2);
        var from = x - widths[k] / 2 - 3 * PT, to = x + widths[k] / 2 + 3 * PT, top = peg[1];
        grounds.forEach(function (ground) {
          var start = ground[0][0], stop = ground[ground.length - 1][0];
          ground.concat([from, to].filter(function (side) { return start <= side && side <= stop; })
            .map(function (side) { return [side, groundAt(ground, side)]; })).forEach(function (point) {
            if (point[0] >= from && point[0] <= to) top = Math.min(top, point[1]);
          });
        });
        return [x, top];
      }), widths, ends[0], ends[1]);
      var yTicks = linTicks(yDomain, 5);
      var line = lineFrame({
        width: width, plotH: room[1], left: left, right: right, rise: riseOf(places),
        title: opts.title || data.title, xLabel: data.x_label, yLabel: data.y_label, grid: false,
        xDomain: xDomain, yDomain: yDomain, yTicks: yTicks, note: data.note,
        key: [{ label: data.series_label, peg: true }],
      });
      var f = line.f, x0 = f.margin.left, y0 = f.margin.top;
      yTicks.forEach(function (tick) {
        f.plot.appendChild(svgEl('line', { x1: x0, y1: f.fy(tick), x2: x0 + f.plotW, y2: f.fy(tick),
          stroke: f.palette.grid, 'stroke-width': 1 }));
      });
      grounds.forEach(function (ground) {
        var surface = ground.map(function (point) { return [x0 + point[0], y0 + point[1]]; });
        earthUnder(f, surface);
        grassedGround(f, surface, pegs.map(function (peg) {
          return [x0 + peg[0] - 4.5 * PT, x0 + peg[0] + 4.5 * PT];
        }));
      });
      markStations(f, pegs, names, places);
      known.forEach(function (k, n) {
        f.svg.appendChild(svgEl('rect', { x: x0 + pegs[n][0] - 9, y: y0 + pegs[n][1] - 18, width: 18, height: 26,
          fill: 'transparent' }, [svgEl('title', { text: stations[k].label + ': ' +
            C.formatG(stations[k].elevation_m) + ' m at ' + C.formatG(stations[k].chainage_m) + ' m' })]));
      });
      line.key(null, null);
      return f.svg;
    });
  }

  /* ============================================================ terrain */

  /* The four figures of the terrain analysis (PLAN.md step 4.1): shaded
   * relief with the drainage lines, the wetness index, the two curvatures,
   * and the relief lit from each of the panel azimuths. terrain.py draws
   * the same four in the Python app. Each is drawn from what
   * C.terrainDisplayLayers gives - the layers cropped to the square shown
   * and thinned to at most 1024 cells a side, which is what the worker
   * hands the page - and from the parts, summary and captions the analysis
   * worked out, so the contour interval, the colour ranges, the lines and
   * the words on both apps' figures are the engine's.
   *
   * A layer this size is not drawn as SVG shapes: a million rectangles is a
   * figure nobody would wait for. rasterImage paints it into a canvas and
   * embeds the PNG in the SVG, which toPng rasterises with the rest and the
   * SVG download carries.
   *
   * figure() writes its caption in a <figcaption> outside the SVG, and the
   * PNG and SVG buttons export the SVG alone, so the credit the elevation
   * model's licence asks for and the line saying these are candidates, not
   * mapped features, are drawn inside every figure, where a downloaded copy
   * keeps them. */

  /* The fills of every terrain panel and the inks of its overlays: data
   * colours, not theme tokens, for the reason ON_RAMP_INK gives. Sea is one
   * pale blue whether it has a height or was taken from a missing tile, and
   * the second is hatched in a darker blue, because it has no height and a
   * reader should not take it for measured water. A void and a zero-filled
   * gap the analysis set aside are both a light grey: neither is ground. */
  var TERRAIN_SEA = 0xCFE3F2;
  var TERRAIN_SEA_HATCH = 0x9DBDD8;
  var TERRAIN_VOID = 0xE6E6E6;
  /* the tint over ground the fill raised by fill_note_m or more, at 0.25 */
  var TERRAIN_FILL_TINT = 0x7B5EA7;
  /* the drainage lines: a water blue that holds on every colour of the
   * height ramp, from its green to its brown */
  var TERRAIN_LINE = '#1F5C99';
  /* and of a stretch routed across a flat or a filled hollow */
  var TERRAIN_FLAT_OPACITY = 0.45;
  /* plot_topographic_map's contour ink */
  var TERRAIN_CONTOUR = '#5A3A1E';
  /* the lineament candidates (mapping/terrain.py _VALLEY_COLOUR and
   * _RIDGE_COLOUR): a valley blue and a ridge orange, drawn 1.6 wide over
   * the grey relief lightened 40% towards white; and the rose's petals at
   * 85% and the shares of the longest band its rings are drawn at */
  var LINEAMENT_VALLEY = '#1D4E89';
  var LINEAMENT_RIDGE = '#C15A2A';
  var LINEAMENT_WIDTH = 1.6;
  var LINEAMENT_GROUND = 0.4;
  var PETAL_OPACITY = 0.85;
  var ROSE_RINGS = [0.25, 0.5, 0.75, 1.0];

  /* A packed 0xRRGGBB colour moved `f` of the way to `to`, each channel
   * rounded as mixHex rounds. */
  function mixPacked(from, to, f) {
    var r = (from >> 16) & 255, g = (from >> 8) & 255, b = from & 255;
    r = Math.round(r + (((to >> 16) & 255) - r) * f);
    g = Math.round(g + (((to >> 8) & 255) - g) * f);
    b = Math.round(b + ((to & 255) - b) * f);
    return (r << 16) | (g << 8) | b;
  }

  /* A ramp's 256 entries as packed colours, worked out once per ramp: a
   * figure of a million cells cannot afford a string per cell. */
  var rampTables = {};
  function rampTable(name) {
    var table = rampTables[name];
    if (!table) {
      table = new Int32Array(256);
      for (var i = 0; i < 256; i++) {
        var c = hexChannels(rampColour(name, (i + 0.5) / 256));
        table[i] = (c[0] << 16) | (c[1] << 8) | c[2];
      }
      rampTables[name] = table;
    }
    return table;
  }

  /* The entry of a 256-entry table that `value` takes on the scale lo to
   * hi, as matplotlib's Normalize and lookup pick it: clamped to the ends,
   * min(floor(t * 256), 255), and entry 0 on a scale with no width. */
  function rampEntry(value, lo, hi) {
    var t = hi > lo ? (value - lo) / (hi - lo) : 0;
    t = t > 0 ? (t < 1 ? t : 1) : 0;
    var entry = Math.floor(t * 256);
    return entry > 255 ? 255 : entry;
  }

  /**
   * A grid of cells as an SVG <image>: an RGBA canvas filled north row
   * first, so that canvas row y is layer row rows - 1 - y of a layer held
   * south row first, encoded as a PNG and placed at {x, y, width, height}
   * with preserveAspectRatio none, so a cell takes the shape the frame
   * gives it. A cell whose value is NaN is left transparent; colourOf is
   * asked about every other cell and gives its colour as 0xRRGGBB, or -1 to
   * leave it transparent too. It is handed the cell's index in `layer` and
   * its pixel on the canvas as well as its value, for a colour that reads
   * other layers or draws a pattern. It needs a canvas, so it draws on the
   * page, never in the worker.
   * @param {ArrayLike<number>} layer the cells, south row first, row-major
   * @param {number} rows
   * @param {number} cols
   * @param {(value: number, k: number, x: number, y: number) => number} colourOf
   * @param {{x: number, y: number, width: number, height: number}} box where the image goes, in the
   *   SVG's own units
   * @returns {SVGElement}
   */
  function rasterImage(layer, rows, cols, colourOf, box) {
    var canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    var ctx = canvas.getContext('2d');
    var image = ctx.createImageData(cols, rows), px = image.data;
    for (var y = 0; y < rows; y++) {
      var k = (rows - 1 - y) * cols, at = 4 * y * cols;
      for (var x = 0; x < cols; x++, k++, at += 4) {
        var value = layer[k];
        if (value !== value) continue;
        var c = colourOf(value, k, x, y);
        if (!(c >= 0)) continue;
        px[at] = (c >> 16) & 255;
        px[at + 1] = (c >> 8) & 255;
        px[at + 2] = c & 255;
        px[at + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return svgEl('image', {
      href: canvas.toDataURL('image/png'), x: box.x, y: box.y,
      width: box.width, height: box.height, preserveAspectRatio: 'none',
    });
  }

  /* The colour a terrain panel gives a cell that is not land - sea, sea
   * taken from a missing tile, hatched where ((x + y) mod 6) < 2, or a gap
   * - and -2 for land, which each panel colours itself. */
  function terrainGround(display, k, x, y) {
    var cls = display.cls[k];
    if (cls === 1) return -2;
    if (cls === 2) return display.assumedSea[k] && (x + y) % 6 < 2 ? TERRAIN_SEA_HATCH : TERRAIN_SEA;
    return TERRAIN_VOID;
  }

  /* Where the display's cells are in longitude and latitude. Row r and
   * column c of the analysed grid are at lat(r) and lon(c), worked out from
   * the kept cells' centres and the stride between them. The square shown
   * runs from the outer edges of its first and last rows and columns,
   * which is the square the analysis cut the lines to. */
  function terrainGeometry(display) {
    var shown = display.shown, stride = display.stride;
    var lons = display.lons, lats = display.lats;
    var sx = lons.length > 1 ? (lons[lons.length - 1] - lons[0]) / ((lons.length - 1) * stride) : NaN;
    var sy = lats.length > 1 ? (lats[lats.length - 1] - lats[0]) / ((lats.length - 1) * stride) : NaN;
    /* a square one kept cell across has no spacing of its own to give */
    if (!(sx > 0)) sx = sy > 0 ? sy : 1 / 3600;
    if (!(sy > 0)) sy = sx;
    var r0 = shown[0], c0 = shown[2];
    var west = lons[0] - sx / 2, south = lats[0] - sy / 2;
    return {
      west: west, east: west + (shown[3] - c0) * sx, south: south, north: south + (shown[1] - r0) * sy,
      sx: sx, sy: sy, r0: r0, c0: c0,
      lon: function (c) { return lons[0] + (c - c0) * sx; },
      lat: function (r) { return lats[0] + (r - r0) * sy; },
    };
  }

  /* One layer of the display as a raster in a panel. Each kept cell is
   * the first of the `stride` cells each way it stands for, and is drawn
   * over all of them, from the south-west corner of the square shown; a
   * side the stride does not divide runs past the square by less than a
   * block, which the panel's clip cuts off. Drawn two or more points to a
   * cell it is drawn as blocks, as matplotlib's default interpolation
   * switches to nearest when it enlarges an image that much: a cell is a
   * measurement of its whole square, and blurring classes into each other
   * would draw sea and gaps that are not there. */
  function terrainRaster(panel, display, geo, colourOf, name) {
    var s = display.stride;
    var a = panel.project(geo.west, geo.south + display.rows * s * geo.sy);
    var b = panel.project(geo.west + display.cols * s * geo.sx, geo.south);
    var image = rasterImage(display.cls, display.rows, display.cols, colourOf,
      { x: a[0], y: a[1], width: b[0] - a[0], height: b[1] - a[1] });
    image.setAttribute('data-layer', name);
    if ((b[0] - a[0]) / display.cols >= 2) image.setAttribute('style', 'image-rendering:pixelated');
    panel.under.appendChild(image);
  }

  /** Contours of the land heights, by marching squares over the display's
   * heights thinned again to at most 300 cells a side, every `interval`
   * metres. Sea, assumed sea and gaps are left out, so a contour stops at
   * the coast and at a gap rather than running round a fill value.
   * @returns {Array<any>} their entry for the key, none where the map has none */
  function terrainContours(panel, display, geo, interval) {
    if (!(interval > 0)) return [];
    var step = Math.max(1, Math.ceil(Math.max(display.rows, display.cols) / 300));
    var nx = Math.ceil(display.cols / step), ny = Math.ceil(display.rows / step), s = display.stride;
    var xs = [], ys = [], zs = [], lo = Infinity, hi = -Infinity, i, j;
    for (i = 0; i < nx; i++) xs.push(panel.project(geo.lon(geo.c0 + i * step * s), geo.south)[0]);
    for (j = 0; j < ny; j++) ys.push(panel.project(geo.west, geo.lat(geo.r0 + j * step * s))[1]);
    for (j = 0; j < ny; j++) {
      for (i = 0; i < nx; i++) {
        var k = j * step * display.cols + i * step, v = display.z[k];
        if (display.cls[k] !== 1 || v !== v) {
          zs.push(null);
          continue;
        }
        zs.push(v);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!(hi >= lo)) return [];
    var levels = [], drawn = false;
    for (var n = Math.ceil(lo / interval); n * interval <= hi && levels.length < 400; n++) {
      levels.push(n * interval);
    }
    contourLinePaths({ nx: nx, ny: ny, x: xs, y: ys, z: zs }, levels).forEach(function (segments) {
      if (!segments.length) return;
      drawn = true;
      var d = '';
      segments.forEach(function (seg) {
        d += 'M' + seg[0][0].toFixed(1) + ' ' + seg[0][1].toFixed(1) +
          'L' + seg[1][0].toFixed(1) + ' ' + seg[1][1].toFixed(1);
      });
      panel.layer.appendChild(svgEl('path', {
        d: d, fill: 'none', stroke: TERRAIN_CONTOUR, 'stroke-width': 0.5, 'stroke-opacity': 0.7,
        'data-contour': 'true',
      }));
    });
    return !drawn ? [] : [{ kind: 'line', colour: TERRAIN_CONTOUR, width: 0.8, opacity: 0.7,
      label: C.phrase('maps.key_contour', { interval: interval }) }];
  }

  /* The drainage lines' parts, which the analysis cut to the square shown:
   * 0.6 pt wide at Strahler order 1 and half a point wider for each order
   * above, as the caption says; dashed where the part drains ground beyond
   * the analysed square or behind a gap (edge_contaminated), so its area
   * and order may be larger or smaller than drawn; and each stretch routed
   * across a flat or a filled hollow rather than by slope (stretch_flat)
   * at 45% opacity, the least certain stretches drawn the palest. Each run
   * of stretches routed alike is a path of its own, so a dashed run takes
   * up the pattern where the run before it left off, and a short run is not
   * drawn solid by starting it again. A run routed by slope ends square, so
   * its ends do not cover a flat-routed run beside it; a flat-routed run
   * keeps round ends, which fall on the darker run and fill the outside of
   * the corner between them. A part's vertices are [row, column] of the
   * analysed grid. */
  function terrainDrainage(panel, parts, geo) {
    (parts || []).forEach(function (part) {
      var width = 0.6 + 0.5 * (part.strahler - 1);
      var dash = part.edge_contaminated
        ? (2.6 * width + 1.4).toFixed(1) + ' ' + (1.6 * width + 0.9).toFixed(1) : null;
      var pts = (part.vertices || []).map(function (v) { return panel.project(geo.lon(v[1]), geo.lat(v[0])); });
      var along = 0;
      drainageRuns(part).forEach(function (run) {
        panel.layer.appendChild(polyline(pts.slice(run.start, run.stop + 1), {
          stroke: TERRAIN_LINE, 'stroke-width': width, 'stroke-opacity': run.flat ? TERRAIN_FLAT_OPACITY : null,
          'stroke-dasharray': dash, 'stroke-dashoffset': dash ? along.toFixed(2) : null,
          'stroke-linecap': dash || !run.flat ? 'butt' : 'round', 'data-link': part.id,
        }));
        for (var v = run.start; v < run.stop; v++) {
          along += Math.hypot(pts[v + 1][0] - pts[v][0], pts[v + 1][1] - pts[v][1]);
        }
      });
    });
  }

  /* The runs of a part's stretches that were routed alike: the numbers of each
   * run's first and last vertex, and whether it crosses a flat or a filled
   * hollow. */
  function drainageRuns(part) {
    var last = (part.vertices || []).length - 1, flat = part.stretch_flat || [], runs = [], start = 0;
    for (var v = 1; v <= last; v++) {
      if (v < last && !!flat[v] === !!flat[start]) continue;
      runs.push({ start: start, stop: v, flat: !!flat[start] });
      start = v;
    }
    return runs;
  }

  /** The key entries for the drainage lines in a map of `box`: those that
   * follow a slope, the paler ones across a flat or a filled hollow, and the
   * dashed ones, whose area is uncertain.
   * @returns {Array<any>} */
  function drainageKey(parts, geo, box) {
    var sloped = [], level = [], uncertain = [];
    (parts || []).forEach(function (part) {
      var points = (part.vertices || []).map(function (v) { return [geo.lon(v[1]), geo.lat(v[0])]; });
      drainageRuns(part).forEach(function (run) {
        var line = lineOf(points.slice(run.start, run.stop + 1));
        if (run.flat) level.push(line);
        if (part.edge_contaminated) uncertain.push(line);
        else if (!run.flat) sloped.push(line);
      });
    });
    return [{ lines: sloped, label: C.phrase('maps.key_drainage') },
      { lines: level, label: C.phrase('maps.key_drainage_flat'), opacity: TERRAIN_FLAT_OPACITY },
      { lines: uncertain, label: C.phrase('maps.key_drainage_uncertain'), dashes: [4.3, 2.7] }]
      .filter(function (look) { return drawnIn(look.lines, box); }).map(function (look) {
        return { kind: 'line', colour: TERRAIN_LINE, width: 1.1, dashes: look.dashes, opacity: look.opacity,
          label: look.label };
      });
  }

  /* What a tint over ground of many colours comes to: `add` is given each cell
   * that has it, and `key` is its entry in the average of their colours, where
   * the map has one. */
  function tintSum(label) {
    var sum = [0, 0, 0], count = 0;
    return {
      add: function (c) {
        sum[0] += (c >> 16) & 255;
        sum[1] += (c >> 8) & 255;
        sum[2] += c & 255;
        count += 1;
        return c;
      },
      key: function () {
        return !count ? [] : [{ kind: 'area', label: label, colour: '#' + sum.map(function (all) {
          return Math.round(all / count).toString(16).padStart(2, '0');
        }).join('') }];
      },
    };
  }

  /** The key entries for what terrainGround paints over the land.
   * @returns {Array<any>} */
  function paintedKey(display) {
    var sea = false, hatched = false, gap = false;
    display.cls.forEach(function (cls, k) {
      if (cls === 2) { sea = true; hatched = hatched || !!display.assumedSea[k]; } else if (cls !== 1) gap = true;
    });
    return (sea ? [{ kind: 'area', colour: packedHex(TERRAIN_SEA),
      label: hatched ? C.phrase('maps.key_taken_as_sea_hatched') : C.phrase('maps.key_taken_as_sea') }] : [])
      .concat(gap ? [{ kind: 'area', colour: packedHex(TERRAIN_VOID), label: C.phrase('maps.key_no_height') }] : []);
  }

  /* A packed 0xRRGGBB colour as CSS writes it. */
  function packedHex(c) { return '#' + c.toString(16).padStart(6, '0'); }

  /* One terrain figure, on the paper every map is drawn on and in the frame
   * they share: its title; its panels, two across, each a map of `box`, the
   * square shown unless the figure gives another; a bar beside a single map,
   * or under each of several; the key; and the credit and the caveat.
   *
   * Each panel is {name, title, colourOf, overlay, marks}: colourOf colours the
   * display's cells (rasterImage); overlay(panel, geo) draws over them and under
   * the roads, and marks(panel) over the roads. A figure of one map carries the
   * roads, the borders and up to ten names of the region, so that a reader can
   * find on the ground what it shows. Neither the mapped shore nor the mapped
   * rivers are on it: the sea and the drainage lines are the model's own, and
   * two of either would argue.
   *
   * `bar` is {range, ramp, label}, or null; `key` the entries of the key under
   * the map, read once the panels are drawn, to which the roads and the borders
   * are added where there is one, as a road is straight too; `credits` the
   * sources of the data drawn over the model's surface; and `caveat`, where
   * given, is drawn in place of the captions' figure_caveat. */
  function terrainFigure(display, opts, spec) {
    var LEFT = 23, EDGE = 7.2, APART = 8;
    var page = mapPage(opts.width), paper = mapPaper(page, spec.title), sheet = paper.sheet;
    var title = titleRows(spec.title, page.points - 2 * EDGE), TOP = 24.5 + title.more;
    var geo = terrainGeometry(display), box = spec.box || [geo.west, geo.south, geo.east, geo.north];
    var panels = spec.panels, several = panels.length > 1, known = !several && groundShown(box);
    /* on a phone, a map half as wide as the page would be under its scale bar */
    var columns = several && page.points > 300 ? 2 : 1;
    var bar = spec.bar ? mapRamp(spec.bar.ramp, spec.bar.range[0], spec.bar.range[1], spec.bar.label) : null;
    var beside = bar && !several ? mapBarRoom(bar, [bar.label], 11) : 6;
    var shape = (box[3] - box[1]) / ((box[2] - box[0]) * Math.cos((box[1] + box[3]) / 2 * RADIAN));
    var room = page.points - beside - columns * LEFT - (columns - 1) * APART;
    var wide = Math.min(room / columns, (several ? 250 : 390) / shape), high = wide * shape;
    var left = LEFT + (room - columns * wide) / 2, across = wide + LEFT + APART;
    var titled = panels.some(function (panel) { return !!panel.title; }) ? 14 : 0;
    var down = titled + high + (bar && several ? 48 : 17);

    mapTitle(paper, title, page.points / 2);
    panels.forEach(function (entry, i) {
      var x = left + (i % columns) * across, y = TOP + Math.floor(i / columns) * down + titled;
      if (entry.title) {
        sheet.appendChild(svgEl('text', { x: tenth(x + wide / 2), y: tenth(y - 4.6), 'text-anchor': 'middle',
          'font-size': 9, 'font-weight': 700, fill: MAP_INK, 'data-title': 'panel', text: entry.title }));
      }
      var host = svgEl('g', { 'data-frame': tenth(wide) + ' ' + tenth(high),
        transform: 'translate(' + tenth(x) + ' ' + tenth(y) + ')' });
      sheet.appendChild(host);
      /* as far as the edge of the page, or the latitudes of the map beside it */
      var right = ((i + 1) % columns ? x + across - 12 : page.points) - x - wide;
      var frame_ = mapFrame({ page: page, host: host, box: box, wide: wide, high: high, plain: !known, right: right });
      var panel = {
        under: frame_.layer.ground, layer: frame_.layer.data, over: frame_.layer.marks, page: page, wide: wide,
        project: function (lon, lat) {
          var at = frame_.toPoints(lon, lat);
          return [at[0], high - at[1]];
        },
        /* no name on a box of the map, given as it is drawn, y down */
        keepClear: function (x0, y0, x1, y1) { frame_.board.take(x0, high - y1, x1, high - y0); },
      };
      terrainRaster(panel, display, geo, entry.colourOf, entry.name);
      if (entry.overlay) entry.overlay(panel, geo);
      frame_.outline();
      if (entry.marks) entry.marks(panel);
      /* the site, where it falls in the square shown */
      var site = opts.site, spots = [];
      if (site && site.lon >= box[0] && site.lon <= box[2] && site.lat >= box[1] && site.lat <= box[3]) {
        frame_.marker(site.lon, site.lat, '*', 14, MAP_SITE, { title: site.label, kind: 'site' });
        spots.push([site.lon, site.lat]);
      }
      frame_.scaleAndNorth(spots);
      if (spots.length) nameSite(frame_, site);
      if (known) frame_.places({ most: 10 });
      frame_.graticule(several);
      frame_.neatline();
      if (bar) {
        mapBar(host, several ? { scale: bar, flat: true, x: wide * 0.05, y: high + 17, length: wide * 0.9, thick: 6 }
          : { scale: bar, x: wide + 5.8, y: 0, length: high, thick: 11 });
      }
    });

    var at = TOP + Math.ceil(panels.length / columns) * down;
    var key = centredKey((spec.key || []).concat(several ? [] : paintedKey(display),
      known ? keyForGround(box, ['district'], { plain: true }) : []), page.points - 2 * EDGE);
    if (key.high) {
      key.draw(sheet, page.points / 2, at + 3);
      at += key.high + 5;
    }
    /* the small print ends where the last map does */
    var end = left + (columns - 1) * across + wide, credit = opts.figureCredit || '';
    var sources = (spec.credits || []).concat(known ? creditsForGround(box, ['district'], { plain: true }) : []);
    if (sources.length) credit = creditLine([credit].concat(sources)) + '.';
    var caveat = spec.caveat !== undefined ? spec.caveat : opts.captions && opts.captions.figure_caveat;
    [[credit, MAP_INK_FAINT, { 'data-note': 'credit', 'font-style': 'italic' }],
      [caveat, MAP_INK_MUTED, { 'data-note': 'caveat' }]].forEach(function (note) {
      var lines = typeLines(note[0] || '', end - EDGE, 5.8);
      paper.small(lines, end, at, 5.8, 8.1, note[1], Object.assign({ 'text-anchor': 'end' }, note[2]));
      at += lines.length * 8.1 + 2;
    });
    return paper.finish(at + 5);
  }

  /**
   * What the four terrain figures take besides the display layers: only
   * what the analysis and the read worked out, never anything a figure
   * could work out for itself.
   * @typedef {Object} TerrainFigureOptions
   * @property {Array<Object>} [parts] the drainage lines' parts in the square shown, as
   *   C.drainageLinks gives them (terrainRelief draws them)
   * @property {Object} summary the analysis's summary: contour_interval (terrainRelief), twi_range
   *   (wetnessMap) and curvature_limit (curvatureMaps)
   * @property {Object<string, string>} captions what C.terrainCaptions gives: the title_ keys, the
   *   panel_ keys (hillshadeDirections) and figure_caveat, drawn inside every figure
   * @property {{lon: number, lat: number, label?: string}|null} [site] the site, starred where it
   *   falls in the square shown, with its label beside the star when it has one
   * @property {string|null} [figureCredit] the elevation model's credit line, as the read's
   *   figureCredit gives it, drawn inside every figure above the caveat, with those of the roads,
   *   the towns and the borders where a map shows them
   * @property {Object|null} [cfg] the configuration's terrain section; hillshadeDirections names its
   *   panels' layers by hillshade_panel_azimuths_deg
   * @property {Object|null} [lineaments] what C.lineamentCandidates gives (lineamentMap and
   *   lineamentRose), whose captions, C.lineamentCaptions's, are merged into `captions`
   * @property {{lons: ArrayLike<number>, lats: ArrayLike<number>}|null} [axes] the analysed grid's
   *   cell centres, which lineamentMap places the candidates' ends by (C.lineamentLonLat)
   * @property {Object|null} [plan] what C.surveyPlan gives (surveyPlanMap), whose captions,
   *   C.surveyPlanCaptions's, are merged into `captions` with the candidates'
   * @property {number} [width] the figure's width in the SVG's units, 640 by default; the maps take
   *   a phone's own
   */

  /**
   * The first terrain figure: shaded relief and the drainage lines, cropped
   * to the square shown. Land is the ramp of heights both engines read from
   * the map style table, over the land heights shown, blended 35% with the
   * multidirectional hillshade in grey, (1 - 0.35) heights(z) + 0.35
   * grey(multi); ground the fill raised is tinted at 0.25. Over it,
   * the contours at the summary's interval, and the drainage lines as
   * terrainDrainage draws them. Sea, hatched assumed sea and gaps as every
   * terrain panel draws them.
   * @param {Object|null} display what C.terrainDisplayLayers gives
   * @param {TerrainFigureOptions} opts
   * @returns {SVGElement|null} the figure, or null without a display
   */
  function terrainRelief(display, opts) {
    if (!display) return null;
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    var summary = o.summary || {}, captions = o.captions || {};
    var z = display.z, cls = display.cls, multi = display.hillshadeMulti, raised = display.raised;
    var lo = Infinity, hi = -Infinity;
    for (var k = 0; k < cls.length; k++) {
      if (cls[k] !== 1 || z[k] !== z[k]) continue;
      if (z[k] < lo) lo = z[k];
      if (z[k] > hi) hi = z[k];
    }
    /** @type {any[]} */
    var key = [];
    var land = rampTable('heights'), hollows = tintSum(C.phrase('maps.key_filled'));
    return terrainFigure(display, o, {
      title: captions.title_relief,
      key: key,
      panels: [{
        name: 'relief',
        colourOf: function (value, k, x, y) {
          var ground = terrainGround(display, k, x, y);
          if (ground !== -2) return ground;
          var c = land[rampEntry(z[k], lo, hi)], shade = multi[k];
          /* hillshade is NaN on the edge and beside a gap, where the
           * height is drawn unshaded, as matplotlib leaves a NaN out */
          if (shade === shade) c = mixPacked(c, rampEntry(shade, 0, 1) * 0x010101, 0.35);
          return raised[k] ? hollows.add(mixPacked(c, TERRAIN_FILL_TINT, 0.25)) : c;
        },
        overlay: function (panel, geo) {
          key.push.apply(key, terrainContours(panel, display, geo, summary.contour_interval)
            .concat(drainageKey(o.parts, geo, [geo.west, geo.south, geo.east, geo.north]), hollows.key()));
          terrainDrainage(panel, o.parts, geo);
        },
      }],
      bar: hi > lo ? { range: [lo, hi], ramp: 'heights', label: 'Ground elevation (m)' } : null,
    });
  }

  /**
   * The second terrain figure: the topographic wetness index on GnBu over
   * the summary's twi_range, cropped to the square shown. Cells flagged as
   * receiving water from beyond the analysed square or from behind a gap
   * are blended 35% with white, as the caption says, because their values
   * are uncertain. Where the index is NaN on land (the edge of the
   * analysis, beside a gap) the cell is left blank.
   * @param {Object|null} display what C.terrainDisplayLayers gives
   * @param {TerrainFigureOptions} opts
   * @returns {SVGElement|null} the figure, or null without a display
   */
  function wetnessMap(display, opts) {
    if (!display) return null;
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    var summary = o.summary || {}, captions = o.captions || {};
    var range = summary.twi_range || [NaN, NaN], lo = range[0], hi = range[1];
    var twi = display.twi, flag = display.flag, gnbu = rampTable('GnBu');
    /** @type {any[]} */
    var key = [];
    var lightened = tintSum(C.phrase('maps.key_lightened'));
    return terrainFigure(display, o, {
      title: captions.title_wetness,
      key: key,
      panels: [{
        name: 'wetness',
        colourOf: function (value, k, x, y) {
          var ground = terrainGround(display, k, x, y);
          if (ground !== -2) return ground;
          var v = twi[k];
          if (v !== v) return -1;
          var c = gnbu[rampEntry(v, lo, hi)];
          return flag[k] ? lightened.add(mixPacked(c, 0xFFFFFF, 0.35)) : c;
        },
        overlay: function () { key.push.apply(key, lightened.key()); },
      }],
      bar: hi > lo ? { range: [lo, hi], ramp: 'GnBu', label: 'Wetness index' } : null,
    });
  }

  /**
   * The third terrain figure: profile curvature (down the slope) and
   * tangential curvature (across it) side by side, per km, on BrBG
   * reversed over one symmetric limit, the summary's curvature_limit, so
   * that the two panels can be compared colour for colour: brown where the
   * ground is convex or spreads water, blue-green where it is concave or
   * gathers it. Ground flatter than the floor has no curvature and is left
   * blank, as the caption says.
   * @param {Object|null} display what C.terrainDisplayLayers gives
   * @param {TerrainFigureOptions} opts
   * @returns {SVGElement|null} the figure, or null without a display
   */
  function curvatureMaps(display, opts) {
    if (!display) return null;
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    var summary = o.summary || {}, captions = o.captions || {};
    var limit = Number(summary.curvature_limit) * 1000, scale = limit > 0 ? limit : 1;
    var brbg = rampTable('BrBG_r');
    function panel(name, title, layer) {
      return {
        name: name, title: title,
        colourOf: function (value, k, x, y) {
          var ground = terrainGround(display, k, x, y);
          if (ground !== -2) return ground;
          var v = layer[k];
          return v === v ? brbg[rampEntry(v * 1000, -scale, scale)] : -1;
        },
      };
    }
    return terrainFigure(display, o, {
      title: captions.title_curvature,
      panels: [panel('profile', 'Down the slope (profile)', display.profile),
        panel('tangential', 'Across the slope (tangential)', display.tangential)],
      bar: limit > 0 ? { range: [-limit, limit], ramp: 'BrBG_r', label: 'Curvature (per km)' } : null,
    });
  }

  /**
   * The fourth terrain figure: the relief lit from each panel azimuth in
   * turn (270, 315, 0 and 45 degrees by default, all from above), two
   * panels across, each titled with the engine's panel_ caption, in grey
   * from 0 (in shadow) to 1 (facing the light). A straight feature shows
   * most under light across it, which is what the panels are for.
   * @param {Object|null} display what C.terrainDisplayLayers gives
   * @param {TerrainFigureOptions} opts
   * @returns {SVGElement|null} the figure, or null without a display or panels
   */
  function hillshadeDirections(display, opts) {
    if (!display || !display.hillshades || !display.hillshades.length) return null;
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    var captions = o.captions || {}, grey = rampTable('gray');
    var azimuths = (o.cfg && o.cfg.hillshade_panel_azimuths_deg) || [];
    return terrainFigure(display, o, {
      title: captions.title_directions,
      panels: display.hillshades.map(function (layer, t) {
        return {
          name: 'hillshade-' + (azimuths[t] === undefined ? t : azimuths[t]),
          title: captions['panel_' + t] || '',
          colourOf: function (value, k, x, y) {
            var ground = terrainGround(display, k, x, y);
            if (ground !== -2) return ground;
            var v = layer[k];
            return v === v ? grey[rampEntry(v, 0, 1)] : -1;
          },
        };
      }),
      bar: null,
    });
  }

  /* What both lineament figures draw under their credit, as one paragraph:
   * that the candidates are inferred from terrain, then the caveat
   * (terrain._lineament_note). */
  function lineamentNote(captions) {
    return [captions.figure_note, captions.figure_caveat].filter(Boolean).join(' ');
  }

  /** The key entries for the candidates in a map of `box`, a valley's and a
   * ridge's.
   * @returns {Array<any>} */
  function lineamentKey(segments, box) {
    return [{ of: 'valley', colour: LINEAMENT_VALLEY, label: 'Straight valley' },
      { of: 'ridge', colour: LINEAMENT_RIDGE, label: 'Straight ridge' }].filter(function (kind) {
      return drawnIn(segments.filter(function (seg) { return seg.kind === kind.of; })
        .map(function (seg) { return lineOf([seg.a, seg.b]); }), box);
    }).map(function (kind) { return { kind: 'line', colour: kind.colour, width: 2, label: kind.label }; });
  }

  /* The candidates' ends in longitude and latitude, and their lines. */
  function lineamentSegments(result, axes) {
    return result.lineaments.map(function (item) {
      return { id: item.id, kind: item.kind, a: C.lineamentLonLat(result, axes.lons, axes.lats, item.start),
        b: C.lineamentLonLat(result, axes.lons, axes.lats, item.end) };
    });
  }

  function drawLineaments(panel, segments) {
    segments.forEach(function (seg) {
      var a = panel.project(seg.a[0], seg.a[1]), b = panel.project(seg.b[0], seg.b[1]);
      panel.layer.appendChild(svgEl('line', {
        x1: tenth(a[0], 100), y1: tenth(a[1], 100), x2: tenth(b[0], 100), y2: tenth(b[1], 100),
        'stroke-width': LINEAMENT_WIDTH, 'stroke-linecap': 'round',
        stroke: seg.kind === 'valley' ? LINEAMENT_VALLEY : LINEAMENT_RIDGE,
        'data-lineament': seg.id, 'data-kind': seg.kind,
      }));
    });
  }

  /**
   * The fifth terrain figure (PLAN.md step 4.2): the lineament candidates
   * over the relief of the square shown, as mapping/terrain.py's
   * plot_lineaments draws them. The land is the multidirectional hillshade
   * in grey, lightened 40% towards white; sea, hatched assumed sea and gaps
   * as every terrain panel draws them. Each candidate is a straight line
   * from its start to its end, placed by C.lineamentLonLat on the analysed
   * grid's cell centres, a valley blue and a ridge orange, keyed under the
   * map with the roads, which are straight too, and the borders. The note that
   * the candidates are inferred from terrain is drawn with the caveat under
   * the credit.
   * @param {Object|null} display what C.terrainDisplayLayers gives
   * @param {TerrainFigureOptions} opts with `lineaments` and `axes`
   * @returns {SVGElement|null} the figure, or null without a display or candidates' analysis
   */
  function lineamentMap(display, opts) {
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    if (!display || !o.lineaments || !o.axes) return null;
    var captions = o.captions || {}, grey = rampTable('gray'), multi = display.hillshadeMulti;
    var result = o.lineaments, axes = o.axes;
    var segments = lineamentSegments(result, axes), geo = terrainGeometry(display);
    return terrainFigure(display, o, {
      title: captions.title_lineaments,
      caveat: lineamentNote(captions),
      panels: [{
        name: 'lineaments',
        colourOf: function (value, k, x, y) {
          var ground = terrainGround(display, k, x, y);
          if (ground !== -2) return ground;
          var v = multi[k];
          return v === v ? mixPacked(grey[rampEntry(v, 0, 1)], 0xFFFFFF, LINEAMENT_GROUND) : -1;
        },
        overlay: function (panel) { drawLineaments(panel, segments); },
      }],
      key: lineamentKey(segments, [geo.west, geo.south, geo.east, geo.north]), bar: null,
    });
  }

  /* A ring's length: in km to a tenth below 10 km and whole above
   * (terrain._rose_label). */
  function roseLabel(metres) {
    var km = metres / 1000;
    return C.pyFixed(km, km < 10 ? 1 : 0) + ' km';
  }

  /**
   * The sixth terrain figure (PLAN.md step 4.2): the strikes of the
   * lineament candidates as two roses, valleys and ridges side by side, as
   * plot_lineament_rose draws them. Each 10-degree band is a petal drawn
   * twice, opposite itself, north up and bearings clockwise; a petal
   * reaches the square root of its band's length over the longest band's,
   * of either rose, so its area goes with the length and the two roses are
   * on one scale. The rings are at a quarter, a half, three quarters and
   * all of the longest band's length, named along the bearing 22.5°. Each
   * rose is headed with its count and length (rose_valleys, rose_ridges),
   * and the credit and the note are drawn under both.
   * @param {Object|null} result what C.lineamentCandidates gives
   * @param {TerrainFigureOptions} opts its captions merged with C.lineamentCaptions's
   * @returns {SVGElement|null} the figure, or null where there is no candidate to draw
   */
  function lineamentRose(result, opts) {
    if (!result) return null;
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    var captions = o.captions || {}, p = palette(), width = o.width || 680;
    var longest = Math.max.apply(null, result.roseValleyM.concat(result.roseRidgeM));
    if (!(longest > 0)) return null;
    var left = 54, right = 18, gap = 58;
    var side = (width - left - right - gap) / 2, radius = side / 2 - 26;
    var titleLines = captions.title_rose ? wrapText(captions.title_rose, width - left - 14,
      TITLE_SIZE * TITLE_BOLD_WIDTH) : [];
    var top = 14 + titleLines.length * 16 + 24;
    var notes = [], notesWidth = width - left - 14;
    if (o.figureCredit) {
      wrapText(o.figureCredit, notesWidth, 8.5).forEach(function (line) {
        notes.push({ text: line, fill: p.muted, note: 'credit' });
      });
    }
    var note = lineamentNote(captions);
    if (note) {
      wrapText(note, notesWidth, 8.5).forEach(function (line) {
        notes.push({ text: line, fill: p.inkSoft, note: 'caveat' });
      });
    }
    var notesTop = top + side + 10;
    var height = Math.ceil(notesTop + notes.length * 11 + 6);
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS, 'font-family': FONT,
      role: 'img', 'aria-label': captions.title_rose || 'Rose of strikes',
    });
    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: width, height: height, fill: p.surface }));
    titleLines.forEach(function (line, i) {
      svg.appendChild(svgEl('text', {
        x: left, y: 18 + i * 16, 'font-size': TITLE_SIZE, 'font-weight': 600, fill: p.ink, text: line,
      }));
    });
    var at = function (cx, cy, reach, degrees) {
      var a = degrees * Math.PI / 180;
      return [cx + reach * Math.sin(a), cy - reach * Math.cos(a)];
    };
    [['valley', result.roseValleyM, LINEAMENT_VALLEY, captions.rose_valleys],
      ['ridge', result.roseRidgeM, LINEAMENT_RIDGE, captions.rose_ridges]].forEach(function (rose, n) {
      var kind = rose[0], lengths = rose[1], colour = rose[2], heading = rose[3];
      var cx = left + n * (side + gap) + side / 2, cy = top + side / 2;
      if (heading) {
        svg.appendChild(svgEl('text', {
          x: cx, y: top - 8, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: p.inkSoft,
          text: heading,
        }));
      }
      var g = svgEl('g', { 'data-rose': kind });
      svg.appendChild(g);
      lengths.forEach(function (length, band) {
        if (!(length > 0)) return;
        var reach = Math.sqrt(length / longest) * radius;
        [band * 10, band * 10 + 180].forEach(function (start) {
          var a = at(cx, cy, reach, start), b = at(cx, cy, reach, start + 10);
          g.appendChild(svgEl('path', {
            d: 'M' + cx.toFixed(2) + ' ' + cy.toFixed(2) + 'L' + a[0].toFixed(2) + ' ' + a[1].toFixed(2) +
              'A' + reach.toFixed(2) + ' ' + reach.toFixed(2) + ' 0 0 1 ' + b[0].toFixed(2) + ' ' +
              b[1].toFixed(2) + 'Z',
            fill: colour, 'fill-opacity': PETAL_OPACITY, stroke: '#FFFFFF', 'stroke-width': 0.5,
            'data-petal': kind, 'data-band': band, 'data-from': start,
            'data-reach': (reach / radius).toFixed(6),
          }));
        });
      });
      /* the rings and the bearings over the petals, the rings named */
      ROSE_RINGS.forEach(function (share) {
        var reach = Math.sqrt(share) * radius;
        svg.appendChild(svgEl('circle', {
          cx: cx, cy: cy, r: reach, fill: 'none', stroke: p.muted,
          'stroke-width': share === 1 ? 1 : 0.4, 'stroke-opacity': share === 1 ? 0.9 : 0.6,
        }));
        var spot = at(cx, cy, reach, 22.5);
        svg.appendChild(svgEl('text', {
          x: spot[0] + 2, y: spot[1] - 2, 'font-size': 11, fill: p.inkSoft, stroke: p.surface,
          'stroke-width': 2.4, 'paint-order': 'stroke', 'data-ring': share, text: roseLabel(share * longest),
        }));
      });
      [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']].forEach(function (mark) {
        var a = at(cx, cy, radius, mark[0]), b = at(cx, cy, radius + 13, mark[0]);
        svg.appendChild(svgEl('line', {
          x1: cx, y1: cy, x2: a[0], y2: a[1], stroke: p.muted, 'stroke-width': 0.4, 'stroke-opacity': 0.6,
        }));
        svg.appendChild(svgEl('text', {
          x: b[0], y: b[1] + 4, 'text-anchor': 'middle', 'font-size': 10, fill: p.inkSoft, text: mark[1],
        }));
      });
    });
    notes.forEach(function (line, i) {
      svg.appendChild(svgEl('text', {
        x: left, y: notesTop + 8 + i * 11, 'font-size': 8.5, fill: line.fill,
        'data-note': line.note, text: line.text,
      }));
    });
    return svg;
  }

  /* The survey plan's figure (mapping/terrain.py plot_survey_plan): the
   * profiling lines in purple, apart from the candidates' blue and orange;
   * the separation rings thin, dashed and brown; the service radius dashed
   * in near-black; the mapped water points in a survey point's blue; and
   * the view's half side, in service radii. */
  var PLAN_LINE = '#5B2A86';
  var PLAN_RING = '#8A5A2B';
  var PLAN_RADIUS = '#333333';
  var PLAN_WATER = '#17527E';
  var PLAN_VIEW = 1.25;

  /* The display layers a figure of part of the square shown draws: rows
   * r0 to r1 and columns c0 to c1 of the analysed grid (half-open), cut to
   * the square shown, in whole display cells. terrainGeometry places it as
   * it places the whole. */
  function cropDisplay(display, r0, r1, c0, c1) {
    var s = display.stride, shown = display.shown;
    var y0 = Math.max(0, Math.floor((r0 - shown[0]) / s)), y1 = Math.min(display.rows, Math.ceil((r1 - shown[0]) / s));
    var x0 = Math.max(0, Math.floor((c0 - shown[2]) / s)), x1 = Math.min(display.cols, Math.ceil((c1 - shown[2]) / s));
    if (!(y1 > y0 && x1 > x0)) return null;
    var rows = y1 - y0, cols = x1 - x0;
    var pick = function (layer, Kind) {
      var out = new Kind(rows * cols);
      for (var y = 0; y < rows; y++) {
        for (var x = 0; x < cols; x++) out[y * cols + x] = layer[(y0 + y) * display.cols + x0 + x];
      }
      return out;
    };
    return {
      rows: rows, cols: cols, stride: s, lons: display.lons.slice(x0, x1), lats: display.lats.slice(y0, y1),
      shown: [shown[0] + y0 * s, Math.min(shown[1], shown[0] + y1 * s), shown[2] + x0 * s,
        Math.min(shown[3], shown[2] + x1 * s)],
      cls: pick(display.cls, Uint8Array), assumedSea: pick(display.assumedSea, Uint8Array),
      hillshadeMulti: pick(display.hillshadeMulti, Float32Array),
    };
  }

  /* a circle of d metres round [x, y] of the candidates' frame, in
   * longitude and latitude, closed, from the vertices the plan's GeoJSON
   * writes */
  function planRing(plan, axes, x, y, d) {
    var points = [];
    for (var k = 0; k <= 64; k++) {
      var sc = C.sinCosDeg(360 * (k % 64) / 64);
      points.push(C.lineamentLonLat(plan, axes.lons, axes.lats, [x + d * sc[0], y + d * sc[1]]));
    }
    return points;
  }

  /**
   * The seventh terrain figure (PLAN.md step 4.3): the survey plan round
   * the site, as mapping/terrain.py's plot_survey_plan draws it. The ground
   * is the lineament map's, the multidirectional hillshade in grey
   * lightened towards white, cut to a square a quarter wider than the
   * service radius each way, with the drainage lines as the relief draws
   * them and the candidates as the lineament map draws them. Over those:
   * the service radius, dashed; each mapped water point within reach with
   * its separation ring; each profiling line with a dot at each station
   * and its name at its start; and each proposed sounding as a numbered
   * ring, its spread dashed along its candidate's strike to the AB/2 it is
   * planned to. The note that the candidates are inferred from terrain and
   * the pegs are proposals is drawn with the caveat under the credit.
   * @param {Object|null} display what C.terrainDisplayLayers gives
   * @param {TerrainFigureOptions} opts with `plan`, `lineaments` and `axes`
   * @returns {SVGElement|null} the figure, or null without a display, a plan or a line
   */
  function surveyPlanMap(display, opts) {
    var o = /** @type {TerrainFigureOptions} */ (opts || {});
    var plan = o.plan, result = o.lineaments, axes = o.axes;
    if (!display || !plan || !plan.lines.length || !result || !axes) return null;
    var captions = o.captions || {}, grey = rampTable('gray');
    var dx = plan.frame[0], dy = plan.frame[1], sx = plan.site[0], sy = plan.site[1];
    var half = PLAN_VIEW * plan.radius_m;
    var r0 = Math.floor((sy - half) / dy), r1 = Math.ceil((sy + half) / dy) + 1;
    var c0 = Math.floor((sx - half) / dx), c1 = Math.ceil((sx + half) / dx) + 1;
    var crop = cropDisplay(display, r0, r1, c0, c1);
    if (!crop) return null;
    var multi = crop.hillshadeMulti, reach = Number(plan.ab2.max_ab2);
    var at = function (point) { return C.lineamentLonLat(plan, axes.lons, axes.lats, point); };
    var southWest = at([sx - half, sy - half]), northEast = at([sx + half, sy + half]);
    var parts = (o.parts || []).filter(function (part) {
      return part.vertices.some(function (v) { return v[0] >= r0 && v[0] < r1 && v[1] >= c0 && v[1] < c1; });
    });
    var segments = lineamentSegments(result, axes);
    var path = function (panel, points, attrs) {
      return polyline(points.map(function (p) { return panel.project(p[0], p[1]); }), attrs);
    };
    var box = [southWest[0], southWest[1], northEast[0], northEast[1]];
    var rings = plan.rings.map(function (ring) { return planRing(plan, axes, ring[0], ring[1], ring[3]); });
    var mapped = plan.rings.some(function (ring) {
      var spot = at([ring[0], ring[1]]);
      return inBox(box, spot[0], spot[1]);
    });
    /* a survey plan is for walking by, so its key has what this one shows and
     * nothing that only another would */
    var key = drainageKey(parts, terrainGeometry(crop), box).concat(lineamentKey(segments, box),
      { kind: 'line', colour: PLAN_LINE, width: 2, label: 'Profiling line' });
    if (plan.soundings.length) {
      key.push({ kind: 'marker', colour: '#FFFFFF', edge: PLAN_LINE, edgeWidth: 1.6, size: 8, label: 'Proposed sounding' },
        { kind: 'line', colour: PLAN_LINE, width: 0.8, dashes: [3, 2], opacity: 0.75, label: C.phrase('maps.key_spread') });
    }
    if (mapped) {
      key.push({ kind: 'marker', marker: 's', colour: PLAN_WATER, size: 4.5, label: C.phrase('maps.key_water_point') });
    }
    if (drawnIn(rings.map(lineOf), box)) {
      key.push({ kind: 'line', colour: PLAN_RING, width: 0.9, dashes: [2, 2], label: 'Separation ring' });
    }
    key.push({ kind: 'line', colour: PLAN_RADIUS, width: 1.2, dashes: [5, 3], label: 'Service radius' });
    return terrainFigure(crop, o, {
      title: captions.title_plan,
      caveat: [captions.plan_note, captions.figure_caveat].filter(Boolean).join(' '),
      box: box,
      credits: mapped ? [C.phrase('maps.credit_water_points')] : [],
      panels: [{
        name: 'plan',
        colourOf: function (value, k, x, y) {
          var ground = terrainGround(crop, k, x, y);
          if (ground !== -2) return ground;
          var v = multi[k];
          return v === v ? mixPacked(grey[rampEntry(v, 0, 1)], 0xFFFFFF, LINEAMENT_GROUND) : -1;
        },
        overlay: function (panel, geo) {
          terrainDrainage(panel, parts, geo);
          drawLineaments(panel, segments);
        },
        marks: function (panel) {
          var layer = panel.over;
          var place = function (point) {
            var spot = at(point);
            return panel.project(spot[0], spot[1]);
          };
          layer.appendChild(path(panel, planRing(plan, axes, sx, sy, plan.radius_m), {
            stroke: PLAN_RADIUS, 'stroke-width': 1.2, 'stroke-dasharray': '5 3', 'data-radius': plan.radius_m,
          }));
          plan.rings.forEach(function (ring, i) {
            layer.appendChild(path(panel, rings[i], {
              stroke: PLAN_RING, 'stroke-width': 0.9, 'stroke-dasharray': '2 2', 'data-ring': ring[2],
              'data-distance': ring[3],
            }));
            var q = place([ring[0], ring[1]]);
            layer.appendChild(mapMarker(q[0], q[1], 's', 4.5, PLAN_WATER, '#FFFFFF', 0.8));
          });
          plan.lines.forEach(function (line) {
            var points = [];
            for (var k = line.first; k <= line.last; k++) points.push(place(C.lineStation(line, k)));
            layer.appendChild(polyline([points[0], points[points.length - 1]], {
              stroke: PLAN_LINE, 'stroke-width': 2, 'stroke-linecap': 'butt', 'data-plan-line': line.id,
            }));
            points.forEach(function (pt) {
              layer.appendChild(svgEl('circle', { cx: tenth(pt[0], 100), cy: tenth(pt[1], 100), r: 0.9,
                fill: PLAN_LINE, 'data-station': line.id }));
            });
            var name = C.phrase('survey_plan.line_name', { line: line.id }), east = line.direction[0] >= 0;
            var size = nameSize(panel.page, 7), w = typeWidth(name, size, 'bold');
            var x = points[0][0] + (east ? -4 : 4), y = points[0][1];
            /* a line that starts by the edge of the map has its name over it */
            var in_ = east ? Math.max(x, w + 3) : Math.min(x, panel.wide - w - 3);
            if (in_ !== x) { x = in_; y -= 10; }
            layer.appendChild(svgEl('text', {
              x: tenth(x), y: tenth(y + 2.5), 'text-anchor': east ? 'end' : 'start',
              'font-size': tenth(size, 100), 'font-weight': 700, 'data-line-name': line.id, fill: PLAN_LINE,
              stroke: '#FFFFFF', 'stroke-width': 2.2, 'stroke-opacity': 0.9, 'paint-order': 'stroke', text: name,
            }));
            panel.keepClear(east ? x - w : x, y - 4, east ? x : x + w, y + 4);
          });
          plan.soundings.forEach(function (x) {
            var sc = C.sinCosDeg(x.spread_deg);
            layer.appendChild(polyline([place([x.point[0] - reach * sc[0], x.point[1] - reach * sc[1]]),
              place([x.point[0] + reach * sc[0], x.point[1] + reach * sc[1]])], {
              stroke: PLAN_LINE, 'stroke-width': 0.8, 'stroke-dasharray': '3 2', 'stroke-opacity': 0.75,
              'data-spread': x.id,
            }));
          });
          plan.soundings.forEach(function (x) {
            var q = place(x.point), peg = mapMarker(q[0], q[1], 'o', 10, '#FFFFFF', PLAN_LINE, 1.6);
            peg.setAttribute('data-sounding', x.id);
            peg.setAttribute('data-role', x.role);
            layer.appendChild(peg);
            layer.appendChild(svgEl('text', {
              x: tenth(q[0]), y: tenth(q[1] + 2.4), 'text-anchor': 'middle', 'font-size': 6.5, 'font-weight': 700,
              fill: PLAN_LINE, text: String(x.id),
            }));
            panel.keepClear(q[0] - 6, q[1] - 6, q[0] + 6, q[1] + 6);
          });
        },
      }],
      key: key, bar: null,
    });
  }

  /* ============================================================ export */

  /* The class that marks a map drawn as a sheet of paper, for the page. */
  var SHEET_CLASS = 'sheet-paper';

  /* A figure as it leaves the page, for a report or as a file: with the app's
   * `face` in it, and without the hover layer and the class the stylesheet
   * frames a map by, which are there for the page alone. */
  function exportCopy(svg, face) {
    var clone = svg.cloneNode(true);
    Array.prototype.slice.call(clone.querySelectorAll('[data-export="skip"]'))
      .forEach(function (node) { node.parentNode.removeChild(node); });
    if (clone.getAttribute('font-family') === FONT) {
      if (face) clone.insertBefore(svgEl('style', { text: face }), clone.firstChild);
      else clone.setAttribute('font-family', EXPORT_FONT);
    }
    if (clone.getAttribute('class') === SHEET_CLASS) clone.removeAttribute('class');
    return clone;
  }

  /* The app's face as a rule that a picture or a file can carry inside it.
   * Without it either was set in the machine's own face, which is up to a sixth
   * wider on some of them than the one the figures are laid out for: a name
   * crossed the frame and a note ran off the edge. Read once. Where it cannot
   * be read, as in a copy of the app opened from a folder, the machine's face
   * stands in. */
  var faceRule = null;
  function appFace() {
    if (!faceRule) {
      faceRule = fetch('fonts/inter-latin.woff2').then(function (response) {
        if (!response.ok) throw new Error('status ' + response.status);
        return response.arrayBuffer();
      }).then(function (bytes) {
        return '@font-face{font-family:"Inter";font-weight:400 600;src:url(data:font/woff2;base64,' +
          S.bytesToBase64(new Uint8Array(bytes)) + ') format("woff2")}';
      }).catch(function () { faceRule = null; return null; });
    }
    return faceRule;
  }

  /* A figure as the text of a file. What is typed on a form is on it, and may
   * hold a character that no SVG can. */
  function sourceOf(svg) { return S.xmlText(new XMLSerializer().serializeToString(svg)); }

  /* Each outlined name in two steps: its outline, then the letters over it. The
   * pages paint one text in that order (paint-order), and LibreOffice does not:
   * it drew the outline over the letters, so every name was a white blot. The
   * outline is a use of the text, so a name is in the file once, to be found
   * or changed there. */
  function outlinesApart(svg) {
    Array.prototype.forEach.call(svg.querySelectorAll('text[paint-order="stroke"]'), function (text, i) {
      if (!text.id) text.id = 'outlined-' + (i + 1);
      var outline = svgEl('use', { href: '#' + text.id });
      ['stroke', 'stroke-width', 'stroke-opacity', 'stroke-linejoin'].forEach(function (name) {
        if (text.hasAttribute(name)) outline.setAttribute(name, text.getAttribute(name));
        text.removeAttribute(name);
      });
      text.removeAttribute('paint-order');
      text.parentNode.insertBefore(outline, text);
    });
  }

  /* Rasterise an SVG to a PNG data URL for embedding in the .docx reports.
   * Elements marked data-export="skip" (the hover layer) are dropped first. A
   * map is waited for: the relief under it is a picture, and one that is still
   * being decoded would leave the exported map without it. */
  function toPng(svg, options) {
    return Promise.all([appFace(), mapReady(svg)]).then(function (ready) {
      return rasterised(svg, options, ready[0]);
    });
  }

  function rasterised(svg, options, face) {
    var opts = options || {};
    var scale = opts.scale || 2;
    var clone = exportCopy(svg, face);
    var viewBox = (clone.getAttribute('viewBox') || '0 0 720 420').split(/\s+/).map(Number);
    var w = viewBox[2], h = viewBox[3];
    clone.setAttribute('width', w);
    clone.setAttribute('height', h);
    clone.setAttribute('xmlns', NS);
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sourceOf(clone));

    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = opts.background || '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        pngOf(canvas, clone).then(function (dataUrl) {
          resolve({
            dataUrl: dataUrl,
            width: canvas.width, height: canvas.height,
            widthPx: w, heightPx: h,
          });
        });
      };
      img.onerror = function () { reject(new Error('Could not rasterise the figure.')); };
      img.src = url;
    });
  }

  /* The picture as a PNG: in few colours where the relief is in it. A browser
   * that cannot write one of those writes the full one. */
  async function pngOf(canvas, svg) {
    if (svg.querySelector('image[data-relief]') && typeof CompressionStream !== 'undefined') {
      try {
        var dots = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        var bytes = await indexedPng(inFewColours(dots, drawnColours(svg)), canvas.width, canvas.height);
        return 'data:image/png;base64,' + S.bytesToBase64(bytes);
      } catch (e) {
        console.warn('A map was saved in full colour: ' + e.message);
      }
    }
    return canvas.toDataURL('image/png');
  }

  /* Every colour a figure is drawn in, as numbers. */
  function drawnColours(svg) {
    var found = new Set();
    Array.prototype.forEach.call(svg.querySelectorAll('[fill], [stroke]'), function (node) {
      ['fill', 'stroke'].forEach(function (name) {
        var hex = /^#([0-9a-f]{6})$/i.exec(node.getAttribute(name) || '');
        if (hex) found.add(parseInt(hex[1], 16));
      });
    });
    return found;
  }

  /* A picture on a palette of 256, as basemap.py save_map makes one. The
   * shading gives a map thousands of tones, and as true colour it is two
   * megabytes in a report that holds five and is sent over a slow link. In 256
   * it is a third of that and looks the same, as long as the few colours that
   * mean something stay what they are: they cover too little ground to be
   * picked, and a red star would come out the brown of a road. So the colours
   * the figure is `drawn` in are kept, and stand only for themselves. The
   * common tones of the rest carry the shading, and the rare ones, each the
   * farthest from all before it, keep any dot from straying.
   *
   * `dots` is the picture, four bytes a dot. Tones are told apart in 64 steps
   * of red, green and blue. */
  function inFewColours(dots, drawn) {
    var CELLS = 262144, KEPT = 96, COMMON = 156, ALL = 256;
    var uses = new Map(), special = new Uint8Array(CELLS);
    var count = new Uint32Array(CELLS), sums = new Float64Array(CELLS * 3);
    var i, k;
    function cellOf(r, g, b) { return (r >> 2) << 12 | (g >> 2) << 6 | (b >> 2); }
    function add(cell, r, g, b, times) {
      count[cell] += times;
      sums[cell * 3] += r * times;
      sums[cell * 3 + 1] += g * times;
      sums[cell * 3 + 2] += b * times;
    }
    drawn.forEach(function (code) {
      uses.set(code, 0);
      special[cellOf(code >> 16, code >> 8 & 255, code & 255)] = 1;
    });
    for (i = 0; i < dots.length; i += 4) {
      var cell = cellOf(dots[i], dots[i + 1], dots[i + 2]);
      if (special[cell]) {
        var code = dots[i] << 16 | dots[i + 1] << 8 | dots[i + 2], seen = uses.get(code);
        if (seen !== undefined) { uses.set(code, seen + 1); continue; }
      }
      add(cell, dots[i], dots[i + 1], dots[i + 2], 1);
    }
    /* the ones that show, the most used first; any too many are tones again */
    var shown = Array.from(uses).filter(function (use) { return use[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1] || a[0] - b[0]; });
    shown.slice(KEPT).forEach(function (use) {
      var r = use[0] >> 16, g = use[0] >> 8 & 255, b = use[0] & 255;
      add(cellOf(r, g, b), r, g, b, use[1]);
    });
    var palette = shown.slice(0, KEPT).map(function (use) {
      return [use[0] >> 16, use[0] >> 8 & 255, use[0] & 255];
    });
    var kept = palette.length, ownPlace = new Map();
    shown.slice(0, KEPT).forEach(function (use, at) { ownPlace.set(use[0], at); });

    var cells = [];
    for (k = 0; k < CELLS; k += 1) if (count[k]) cells.push(k);
    var tones = cells.length, tone = new Float32Array(tones * 3);
    cells.forEach(function (cell, at) {
      for (var c = 0; c < 3; c += 1) tone[at * 3 + c] = sums[cell * 3 + c] / count[cell];
    });

    /* the common tones: all of them in one group, and the group that is widest
     * and most used cut in two at its middle dot, again and again */
    function group(list) {
      var low = [255, 255, 255], high = [0, 0, 0], all = 0, axis = 0, c;
      list.forEach(function (at) {
        all += count[cells[at]];
        for (c = 0; c < 3; c += 1) {
          low[c] = Math.min(low[c], tone[at * 3 + c]);
          high[c] = Math.max(high[c], tone[at * 3 + c]);
        }
      });
      for (c = 1; c < 3; c += 1) if (high[c] - low[c] > high[axis] - low[axis]) axis = c;
      return { list: list, axis: axis, all: all, rank: all * (high[axis] - low[axis]) };
    }
    var groups = tones ? [group(cells.map(function (cell, at) { return at; }))] : [];
    while (groups.length && groups.length < COMMON - kept) {
      var top = 0;
      for (k = 1; k < groups.length; k += 1) if (groups[k].rank > groups[top].rank) top = k;
      var cut = groups[top], before = 0, middle = 0;
      if (cut.rank <= 0) break;
      cut.list.sort(function (a, b) { return tone[a * 3 + cut.axis] - tone[b * 3 + cut.axis] || a - b; });
      while (middle < cut.list.length - 1 && before + count[cells[cut.list[middle]]] <= cut.all / 2) {
        before += count[cells[cut.list[middle]]];
        middle += 1;
      }
      middle = Math.max(1, middle);
      groups.splice(top, 1, group(cut.list.slice(0, middle)), group(cut.list.slice(middle)));
    }

    /* each tone on the nearest colour chosen, the kept ones aside */
    var nearest = new Float32Array(tones).fill(Infinity), place = new Uint8Array(tones);
    function choose(r, g, b) {
      var at = palette.length;
      palette.push([Math.round(r), Math.round(g), Math.round(b)]);
      for (var t = 0; t < tones; t += 1) {
        var dr = tone[t * 3] - r, dg = tone[t * 3 + 1] - g, db = tone[t * 3 + 2] - b;
        var apart = dr * dr + dg * dg + db * db;
        if (apart < nearest[t]) { nearest[t] = apart; place[t] = at; }
      }
    }
    groups.forEach(function (one) {
      var sum = [0, 0, 0];
      one.list.forEach(function (at) {
        for (var c = 0; c < 3; c += 1) sum[c] += sums[cells[at] * 3 + c];
      });
      choose(sum[0] / one.all, sum[1] / one.all, sum[2] / one.all);
    });
    while (tones && palette.length < ALL) {
      var far = 0;
      for (k = 1; k < tones; k += 1) if (nearest[k] > nearest[far]) far = k;
      if (nearest[far] < 4) break;
      choose(tone[far * 3], tone[far * 3 + 1], tone[far * 3 + 2]);
    }

    var placeOf = new Uint8Array(CELLS), index = new Uint8Array(dots.length / 4);
    cells.forEach(function (cell, at) { placeOf[cell] = place[at]; });
    for (i = 0, k = 0; i < dots.length; i += 4, k += 1) {
      var here = cellOf(dots[i], dots[i + 1], dots[i + 2]);
      var own = special[here] ? ownPlace.get(dots[i] << 16 | dots[i + 1] << 8 | dots[i + 2]) : undefined;
      index[k] = own === undefined ? placeOf[here] : own;
    }
    return { palette: palette, index: index };
  }

  /* The bytes of a PNG of `picture`, a palette and each dot's place in it. */
  async function indexedPng(picture, wide, high) {
    var rows = new Uint8Array((wide + 1) * high), colours = new Uint8Array(picture.palette.length * 3);
    /* a byte before each row says how it is written: as it is */
    for (var y = 0; y < high; y += 1) {
      rows.set(picture.index.subarray(y * wide, (y + 1) * wide), y * (wide + 1) + 1);
    }
    picture.palette.forEach(function (colour, at) { colours.set(colour, at * 3); });
    var packed = await new Response(new Blob([rows]).stream()
      .pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
    function chunk(name, body) {
      var bytes = new Uint8Array(body.length + 12), view = new DataView(bytes.buffer);
      view.setUint32(0, body.length);
      bytes.set(S.utf8(name), 4);
      bytes.set(body, 8);
      view.setUint32(body.length + 8, S.crc32(bytes.subarray(4, body.length + 8)));
      return bytes;
    }
    /* eight bits a dot, each a place in the palette */
    var head = new Uint8Array(13), size = new DataView(head.buffer);
    size.setUint32(0, wide);
    size.setUint32(4, high);
    head.set([8, 3, 0, 0, 0], 8);
    return S.concatBytes([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
      chunk('PLTE', colours), chunk('IDAT', new Uint8Array(packed)), chunk('IEND', new Uint8Array(0))]);
  }

  function download(svg, filename) {
    return Promise.all([appFace(), mapReady(svg)]).then(function (ready) {
      var clone = exportCopy(svg, ready[0]);
      clone.setAttribute('xmlns', NS);
      outlinesApart(clone);
      S.download(filename, sourceOf(clone), 'image/svg+xml;charset=utf-8');
    });
  }

  /* A figure block: the SVG, a numbered caption, and the buttons that export
   * it or show the numbers as a table. */
  function figure(svg, caption, options) {
    var opts = options || {};
    if (!svg) return null;
    var actions = el('div.figure-actions', [
      opts.table ? S.button('Table', function () {
        S.modal(caption || 'Figure data', opts.table());
      }, { variant: 'quiet' }) : null,
      S.button('PNG', function () {
        /* the rasteriser can fail - an unloadable font, a tainted canvas -
         * and with no handler the button simply did nothing */
        toPng(svg, { scale: 2 }).then(function (png) {
          return fetch(png.dataUrl).then(function (r) { return r.blob(); })
            .then(function (blob) {
              S.download((opts.filename || S.slug(caption || 'figure')) + '.png', blob);
            });
        }).catch(function (e) {
          S.toast('Could not export this figure as a PNG: ' + e.message, 'error');
        });
      }, { variant: 'quiet' }),
      S.button('SVG', function () {
        download(svg, (opts.filename || S.slug(caption || 'figure')) + '.svg');
      }, { variant: 'quiet' }),
    ]);
    var drawn = el('figure.figure', [
      svg,
      caption ? el('figcaption', [
        opts.number ? el('span.fig-no', 'Figure ' + opts.number) : null,
        el('span', caption),
        actions,
      ]) : el('figcaption', actions),
    ]);
    /* a map is a sheet, and its type is small enough for the width of a page */
    var box = svg.viewBox && svg.viewBox.baseVal;
    if (box && box.width && svg.getAttribute('class') !== SHEET_CLASS) {
      drawn.style.setProperty('--drawn', box.width + 'px');
    }
    return drawn;
  }

  GWT.charts = {
    palette: palette, mapPalette: paperPalette, keyedFrame: keyedFrame, figureWidth: figureWidth,
    marker: marker, polyline: polyline, padDomain: padDomain,
    vesCurve: vesCurve, layeredModel: layeredModel,
    /* The survey's own figures. Each takes what gwt-core.js mirrored out of
     * the Python and returns null where the Python refused to draw, so the
     * report prints the engine's reason instead of an empty frame. */
    geoelectricSection: geoelectricSection,
    modelPseudosection: modelPseudosection,
    apparentPseudosection: apparentPseudosection,
    subsurfaceMap: subsurfaceMap, subsurfaceMaps: subsurfaceMaps,
    suitabilityMap: suitabilityMap, groundProfile: groundProfile,
    /* The terrain analysis's four figures (PLAN.md step 4.1), each drawn
     * from C.terrainDisplayLayers, and the raster they are painted with. */
    terrainRelief: terrainRelief, wetnessMap: wetnessMap, curvatureMaps: curvatureMaps,
    hillshadeDirections: hillshadeDirections, rasterImage: rasterImage,
    /* and the lineament candidates' two (PLAN.md step 4.2), and the survey
     * plan laid across them (step 4.3) */
    lineamentMap: lineamentMap, lineamentRose: lineamentRose, surveyPlanMap: surveyPlanMap,
    rampColour: rampColour, colourRamps: COLOUR_RAMPS, colourBar: colourBar,
    testOverview: testOverview, cooperJacob: cooperJacob,
    recovery: recoveryPlot, stepTest: stepTestPlot, stepDrawdown: stepDrawdownPlot,
    diagnostic: diagnosticPlot,
    piper: piper, stiff: stiff, boreholeDesign: boreholeDesign,
    lithologyColour: lithologyColour,
    depthSpine: depthSpine, guidelineSpine: guidelineSpine,
    costBreakdown: costBreakdown, programmeGantt: programmeGantt,
    costDistribution: costDistribution,
    /* the calibration report's two (PLAN.md step 5.2) */
    depthCalibration: depthCalibration, reliabilityDiagram: reliabilityDiagram,
    /* the time to the first failure (PLAN.md step 7.4) */
    survivalCurves: survivalCurves,
    choropleth: choropleth, siteMap: siteMap, thematicMap: thematicMap,
    studyAreaMap: studyAreaMap, studyAreaRadiusKm: studyAreaRadiusKm,
    /* settles when a map's relief has been put into it */
    mapReady: mapReady,
    relativeLuminance: relativeLuminance,
    geologyColours: GEOLOGY_COLOURS, mapTones: {
      sea: MAP_SEA, land: MAP_LAND, foreignLand: MAP_FOREIGN_LAND, notMapped: MAP_NOT_MAPPED,
    },
    usePrintPalette: usePrintPalette,
    graticuleStep: graticuleStep,
    textWidth: textWidth, wrapText: wrapText, ellipsise: ellipsise,
    stackLabels: stackLabels,
    toPng: toPng, downloadSvg: download, figure: figure,
  };
}(typeof window !== 'undefined' ? window : globalThis));
