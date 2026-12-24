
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
