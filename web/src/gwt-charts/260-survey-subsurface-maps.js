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
