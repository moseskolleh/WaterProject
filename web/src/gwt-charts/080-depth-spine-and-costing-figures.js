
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
