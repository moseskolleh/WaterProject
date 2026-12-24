
  /* ------------------------------------------------- the geoelectric section */

  /* How wide the strip of resistivity on the edge of a column is. */
  function stripWidth(x0, x1) { return Math.min(4.2 * PT, (x1 - x0) * 0.3); }

  /* Digits run wider than textWidth allows them. */
  function numberWidth(text) { return textWidth(text, NUMBER_SIZE) * 1.12; }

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
