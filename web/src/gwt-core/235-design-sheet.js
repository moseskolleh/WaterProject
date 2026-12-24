
  /* ==================================================== geological symbols
   * groundwater/design/patterns.py. The symbols every log, section and
   * borehole drawing is filled with: one table for both engines and the
   * Depth Spine, data/lithology_patterns.json, which says how it is written.
   * gwt-charts.js turns a pattern into an SVG one. */

  /** The shared table, as the build emits it.
   * @returns {Rec}
   */
  function patternTable() {
    var table = (GWT.data || {}).patterns;
    if (!table) throw new Error('The geological symbols are not loaded: gwt-data.js holds them.');
    return table;
  }

  /** The pattern of that name: its label, colours, tile and marks.
   * @param {string} key
   * @returns {Rec}
   */
  function lithologyPattern(key) {
    var row = patternTable().patterns[key];
    if (!row) throw new Error('There is no geological symbol called ' + key + '.');
    return row;
  }

  /** The colour `share` of the way from `a` to `b`.
   * @param {string} a
   * @param {string} b
   * @param {number} share
   * @returns {string}
   */
  function mixColours(a, b, share) {
    var out = '#';
    for (var i = 1; i < 7; i += 2) {
      var x = parseInt(a.slice(i, i + 2), 16), y = parseInt(b.slice(i, i + 2), 16);
      var hex = Math.floor(x + (y - x) * share + 0.5).toString(16).toUpperCase();
      out += hex.length < 2 ? '0' + hex : hex;
    }
    return out;
  }

  /** The colours of a body of rock at its top and at its foot. A weathering
   * profile is most altered at the top, so saprolite fades towards the
   * colour of rock with depth, and weathered rock is stained at its top and
   * nearly clean at its foot. Every other rock is one colour.
   * @param {string} rock
   * @param {boolean} [weathered]
   * @returns {[string, string]}
   */
  function groundColours(rock, weathered) {
    var spec = lithologyPattern(rock);
    var ground = spec.ground || '#FFFFFF';
    if (spec.fresh) return [ground, spec.fresh];
    var stain = lithologyPattern('weathered').stain;
    if (weathered && stain) return [mixColours(ground, stain, 0.7), mixColours(ground, stain, 0.15)];
    return [ground, ground];
  }

  /* ================================================ the borehole design sheet
   * groundwater/design/sheet.py, step for step: the sheet as a flat list of
   * shapes in points from the top left corner, which gwt-charts.js paints as
   * SVG and the Python paints with matplotlib. The two drawings used to be
   * laid out apart and had drifted: other colours, other words, other things
   * in the key. tests/test_design_sheet.py compares the two lists.
   *
   *   fill    points, pattern, scale, origin, ground
   *   path    points, closed, fill, stroke, width, dash
   *   circle  x, y, r, fill, stroke, width
   *   text    x, y (baseline), text, size, colour, anchor, bold
   *
   * and on each a role, which says what is drawn. Depth is to scale. Widths
   * and the headworks are not: a 5 inch casing in a 70 m hole would be a
   * hairline.
   */
  var SHEET_WIDTH = 453.6, SHEET_HEIGHT = 648.0;
  /* how much wider than sheetTextWidth bold type runs */
  var SHEET_BOLD = 1.25;

  var SHEET_INK = '#1D2629', SHEET_SOFT = '#46525A', SHEET_MUTED = '#66727A';
  var SHEET_FRAME = '#36444A', SHEET_RULE = '#C3CACC';
  var SHEET_COLOURS = {
    casing: '#F4F6F6', casing_edge: '#37444A', screen: '#BFD8EA', slot: '#1F323E',
    sump: '#A9B4B9', cap: '#3B484E', water: '#CFE5F4', water_line: '#1F6FAE',
    strike: '#1467A8', pumping: '#B4531D', steel: '#C9D1D4', steel_dark: '#7C898F',
    rod: '#37444A', cylinder: '#C8A052', pump_body: '#5E6C73', void: '#F3EFE6',
    unlogged: '#E9E4D8', soil: '#7A5B3A', grass: '#5F8040', leader: '#5B676D',
    warning: '#A3271F',
  };

  /* How far the wall of the hole wanders from the bit's own diameter, in
   * points, one step after another down the hole. */
  var SHEET_WALL = [0.0, 0.6, -0.4, 0.9, 0.2, -0.7, 0.5, -0.2, 0.8, -0.6, 0.1, 0.7, -0.8, 0.3, -0.1, 0.6];
  var SHEET_WALL_STEP = 5.0;

  /* What lies in the annulus below the seal: its symbol and its name. */
  var ANNULAR_FILLS = {
    'gravel pack': ['gravel_pack', 'gravel pack'],
    'formation stabiliser': ['stabiliser', 'formation stabiliser'],
    'none': [null, 'no gravel pack (formation)'],
  };

  /* What a recorded pump is, from the words and the makes it is known by. */
  var NO_PUMP_RE = new RegExp('^\\s*(?:none|nil|no|n/?a)\\s*(?:$|[,;(])|^\\s*none\\b|\\bno\\s+pump' +
    '|\\bnot\\s+(?:yet\\s+)?(?:installed|fitted)|\\bwithout\\s+(?:a\\s+)?pump|\\bcapped\\b');
  var HAND_PUMP_RE = new RegExp('hand\\s*-?\\s*pump|india\\s*mark|\\bmark\\s*(?:ii|iii|2|3)\\b|afridev' +
    '|vergnet|\\bu3m\\b|kardia|volanta|blue\\s*pump|\\brope\\s+pump|\\bfoot\\s*-?\\s*pump');
  var SURFACE_RE = /\bsurface\b|\bsuction\b|\bjet\b/;
  var SUBMERSIBLE_RE = new RegExp('submers|\\bsolar|electric|\\bmotor|\\bpv\\b|lorentz|grundfos' +
    '|sq\\s*-?\\s*flex|franklin|pedrollo|dayliff');

  /** Whether the pump on record is driven by a motor, in the hole or beside
   * it: what the care of it follows (sheet.is_motor_pump).
   * @param {string|null} [pumpType]
   * @returns {boolean}
   */
  function isMotorPump(pumpType) {
    var words = String(pumpType || '').toLowerCase();
    if (HAND_PUMP_RE.test(words)) return false;
    return SUBMERSIBLE_RE.test(words) || SURFACE_RE.test(words);
  }

  /** 'handpump', 'submersible' or '' for a capped wellhead. The pump somebody
   * recorded is drawn where one is recorded, and a name that says neither
   * kind is not drawn as a guess: the casing has a cap on it and the name
   * beside it. Every name the rules did not know used to be drawn as a
   * handpump, "None installed, capped" with it. Where nothing is recorded, a
   * design that carries a handpump line's rising main is for a handpump, and
   * one that carries none is capped.
   * @param {Design} design
   * @param {string} [pumpType]
   * @returns {string}
   */
  function pumpKind(design, pumpType) {
    var words = String(pumpType || '').toLowerCase();
    if (words.trim()) {
      if (NO_PUMP_RE.test(words)) return '';
      if (HAND_PUMP_RE.test(words)) return 'handpump';
      return SUBMERSIBLE_RE.test(words) && !SURFACE_RE.test(words) ? 'submersible' : '';
    }
    return design.rising_main ? 'handpump' : '';
  }

  /* ---------------------------------------------------------- the text */

  /* The text with one space between its words. */
  function sheetWords(text) { return String(text || '').split(/\s+/).filter(Boolean).join(' '); }

  /* Roughly how wide the text is set, a little generously. */
  function sheetTextWidth(text, size) {
    var s = String(text), width = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if ('iljt.,:;\'`|!'.indexOf(ch) >= 0) width += 0.30;
      else if ('fr()[]{}/\\ '.indexOf(ch) >= 0) width += 0.38;
      else if ('mwMW@'.indexOf(ch) >= 0) width += 0.90;
      else if (ch >= 'A' && ch <= 'Z') width += 0.68;
      else width += 0.545;
    }
    return width * size;
  }

  /* The text in lines no wider than maxWidth; a long word is broken, and a
   * unit is never left alone at the start of a line. */
  function sheetWrap(text, maxWidth, size) {
    var lines = [], line = '';
    var tied = sheetWords(text).replace(/~/g, '-')
      .replace(/(\d) (?=(?:m|mm|in)\b)/g, '$1~');
    tied.split(' ').forEach(function (word) {
      var candidate = line ? line + ' ' + word : word;
      if (sheetTextWidth(candidate, size) <= maxWidth) { line = candidate; return; }
      if (line) lines.push(line);
      while (sheetTextWidth(word, size) > maxWidth && word.length > 1) {
        var cut = word.length;
        while (cut > 1 && sheetTextWidth(word.slice(0, cut) + '-', size) > maxWidth) cut -= 1;
        lines.push(word.slice(0, cut) + '-');
        word = word.slice(cut);
      }
      line = word;
    });
    if (line) lines.push(line);
    return lines.length ? lines.map(function (entry) { return entry.replace(/~/g, ' '); }) : [''];
  }

  /* The first lines, the last with an ellipsis if some are left out. */
  function sheetShorten(lines, count, maxWidth, size) {
    if (lines.length <= count) return lines;
    var last = lines[count - 1];
    while (last && sheetTextWidth(last + '…', size) > maxWidth) last = last.slice(0, -1);
    return lines.slice(0, count - 1).concat([last.replace(/[ ,;:.-]+$/, '') + '…']);
  }

  /** Where to centre blocks of text so that none meets another: each is
   * pushed down until it clears the one above, then the lot is pulled back
   * up from the bottom.
   * @param {number[]} anchors in order down the page
   * @param {number[]} heights
   * @param {number} pad
   * @param {number} yMin
   * @param {number} yMax
   * @returns {number[]}
   */
  function sheetStack(anchors, heights, pad, yMin, yMax) {
    var centres = [], level = yMin;
    anchors.forEach(function (anchor, i) {
      var centre = Math.max(anchor, level + heights[i] / 2);
      centres.push(centre);
      level = centre + heights[i] / 2 + pad;
    });
    var limit = yMax;
    for (var i = centres.length - 1; i >= 0; i--) {
      centres[i] = Math.min(centres[i], limit - heights[i] / 2);
      limit = centres[i] - heights[i] / 2 - pad;
    }
    return centres;
  }

  /* The smallest round step whose labels stand `least` points apart. */
  function sheetStep(span, points, least) {
    var steps = [1, 2, 5, 10, 20, 25, 50, 100, 200];
    for (var i = 0; i < steps.length; i++) {
      if (points / span * steps[i] >= least) return steps[i];
    }
    return 500;
  }

  /** Blocks of wrapped lines that fit `room`, and the size they are set in.
   * An entry is a list of [text, soft]. Where they are too many the type is
   * made smaller, and only then are lines left out, which an ellipsis says.
   * @param {Array<Array<[string, boolean]>>} entries
   * @param {number} maxWidth
   * @param {number} face how much wider than the estimate the typeface runs
   * @param {number} room
   * @param {number} size
   * @param {number} most how many lines a text may take
   * @returns {{blocks: Array<Array<[string, boolean]>>, size: number, whole: boolean}}
   * whole: whether every word of every entry is there
   */
  function sheetBlocks(entries, maxWidth, face, room, size, most) {
    /** @type {Array<Array<[string, boolean]>>} */
    var blocks = [];
    var factors = [1.0, 0.95, 0.9, 0.85, 0.8];
    var whole = true;
    function block(entry, setIn, keep) {
      /** @type {Array<[string, boolean]>} */
      var out = [];
      entry.forEach(function (part) {
        var lines = sheetWrap(part[0], maxWidth, setIn * face);
        whole = whole && lines.length <= keep;
        sheetShorten(lines, keep, maxWidth, setIn * face)
          .forEach(function (line) { out.push([line, part[1]]); });
      });
      return out;
    }
    for (var keep = most; keep > 0; keep--) {
      for (var f = 0; f < factors.length; f++) {
        var setIn = size * factors[f];
        var lines = 0;
        blocks = [];
        whole = true;
        for (var i = 0; i < entries.length; i++) {
          blocks.push(block(entries[i], setIn, keep));
          lines += blocks[i].length;
        }
        if (lines * setIn * 1.17 + 2.6 * Math.max(blocks.length - 1, 0) <= room) {
          return { blocks: blocks, size: setIn, whole: whole };
        }
      }
    }
    return { blocks: blocks, size: size * 0.8, whole: false };
  }

  /* -------------------------------------------------------- the shapes */

  function sheetPoint(value) { return pyRound(Number(value), 2); }
  function sheetPoints(points) {
    return points.map(function (p) { return [sheetPoint(p[0]), sheetPoint(p[1])]; });
  }
  function sheetBox(x0, y0, x1, y1) { return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; }

  /* The list being drawn, with a short way to add each shape. */
  function sheetShapes() {
    var s = {
      /** @type {Rec[]} */
      items: [],
      /* where the grid of the patterns starts: ground level, once it is known */
      origin: [0, 0],
      fill: function (role, points, name, scale, origin, ground) {
        var at = origin || s.origin;
        s.items.push({ shape: 'fill', role: role, points: sheetPoints(points), pattern: name,
          scale: scale || 1, origin: [sheetPoint(at[0]), sheetPoint(at[1])], ground: ground !== false });
      },
      path: function (role, points, paint) {
        s.items.push({ shape: 'path', role: role, points: sheetPoints(points),
          closed: !!paint.closed, fill: paint.fill || null, stroke: paint.stroke || null,
          width: paint.width || 0.6, dash: paint.dash || null });
      },
      box: function (role, x0, y0, x1, y1, fill, stroke, width) {
        s.path(role, sheetBox(x0, y0, x1, y1),
          { closed: true, fill: fill, stroke: stroke, width: width || 0.6 });
      },
      circle: function (role, x, y, r, fill, stroke, width) {
        s.items.push({ shape: 'circle', role: role, x: sheetPoint(x), y: sheetPoint(y), r: sheetPoint(r),
          fill: fill || null, stroke: stroke || null, width: width || 0.5 });
      },
      text: function (role, x, y, text, size, colour, anchor, bold) {
        s.items.push({ shape: 'text', role: role, x: sheetPoint(x), y: sheetPoint(y), text: text,
          size: sheetPoint(size), colour: colour || SHEET_INK, anchor: anchor || 'start', bold: !!bold });
      },
    };
    return s;
  }

  /** The wall of the hole from y0 to y1, as rough as a drilled one. `side` is
   * -1 for the left wall and 1 for the right. The roughness hangs on the
   * depth, so two fills that meet share one wall.
   * @param {number} x
   * @param {number} side
   * @param {number} y0
   * @param {number} y1
   * @param {number} ground
   * @returns {number[][]}
   */
  function sheetWall(x, side, y0, y1, ground) {
    var n = SHEET_WALL.length;
    function out(k) {
      var index = side < 0 ? k : k * 7 + 3;
      return x + side * SHEET_WALL[((index % n) + n) % n];
    }
    function at(y) {
      var t = (y - ground) / SHEET_WALL_STEP;
      var k = Math.floor(t);
      return out(k) + (out(k + 1) - out(k)) * (t - k);
    }
    var points = [[at(y0), y0]];
    var k = Math.floor((y0 - ground) / SHEET_WALL_STEP) + 1;
    while (ground + k * SHEET_WALL_STEP < y1 - 1e-6) {
      if (ground + k * SHEET_WALL_STEP > y0 + 1e-6) points.push([out(k), ground + k * SHEET_WALL_STEP]);
      k += 1;
    }
    points.push([at(y1), y1]);
    return points;
  }

  function sheetReversed(points) { return points.slice().reverse(); }

  /* --------------------------------------------------------- the sheet */

  /** The borehole design sheet as { width, height, ground, items }.
   * `pumping_level_m` is the water level the pumping test reached, drawn only
   * where a test says so. `face` is how much wider than sheetTextWidth the
   * page's typeface runs.
   * @param {Design} design
   * @param {DrillingLog|null} [log]
   * @param {{title?: string, header_pairs?: Array<[string, *]>, pump_type?: string,
   *   pumping_level_m?: number|null, accent?: string, face?: number}} [options]
   * @returns {{width: number, height: number, ground: number, items: Rec[]}}
   */
  function designSheet(design, log, options) {
    var opts = options || {};
    var accent = opts.accent || '#155D92', face = opts.face || 1.0;
    var pumpingLevel = opts.pumping_level_m === undefined ? null : opts.pumping_level_m;
    var s = sheetShapes();
    var width = SHEET_WIDTH, height = SHEET_HEIGHT;
    var depth = Number(design.total_depth_m);
    var stickup = Number(design.stickup_m || 0);
    var intervals = ((log && log.intervals) || []).slice()
      .sort(function (a, b) { return a.top_m - b.top_m; });
    var logged = intervals.length > 0;
    var bands = drawnBands(intervals).filter(function (b) { return b.top_m < depth; });
    var gaps = logged ? sheetGaps(intervals, depth) : [];
    var pump = pumpKind(design, opts.pump_type);
    var intake = design.pump_intake_m === undefined ? null : design.pump_intake_m;
    if (intake !== null && !(intake > 0 && intake <= depth)) intake = null;
    var swl = design.static_water_level_m === undefined ? null : design.static_water_level_m;
    if (swl !== null && swl >= depth) swl = null;
    var strikes = (design.water_strikes_m || []).filter(function (w) { return w >= 0 && w <= depth; });
    var annular = ANNULAR_FILLS[design.annular_fill] || ANNULAR_FILLS['gravel pack'];
    var fillPattern = annular[0], fillName = annular[1];
    /* the hole as drilled, and how far down it the casing goes: a string is
     * not drawn in a hole it does not fit into */
    var casingIn = Number(design.casing_diameter_in);
    var sections = (design.drilled_sections || []).filter(function (row) { return row[0] < depth; });
    if (!sections.length) sections = [[0.0, depth, Number(design.borehole_diameter_in)]];
    var narrow = sections.filter(function (row) { return row[2] <= casingIn; })[0] || null;
    var stringFootM = narrow ? narrow[0] : depth;
    var segments = (design.segments || []).slice().sort(function (a, b) { return a.top_m - b.top_m; })
      .filter(function (seg) { return seg.top_m < stringFootM; })
      .map(function (seg) {
        return { top_m: seg.top_m, bottom_m: Math.min(seg.bottom_m, stringFootM), kind: seg.kind };
      });
    var K = SHEET_COLOURS;

    /* the columns: with a log the formation has its own, and without one the
     * hole and its labels take the room */
    var rulerX = 31, rockX0 = 0, rockX1 = 0, wordsX0 = 0, wordsX1 = 0;
    var gutterX = 116, centre = 197, hole = 40, strip = 34, callX = 296;
    if (logged) {
      rockX0 = 37; rockX1 = 81; wordsX0 = 87; wordsX1 = 165;
      gutterX = 205; centre = 263; hole = 32; strip = 19; callX = 325;
    }
    var casing = hole * 0.55, wall = 4.2;
    var inner = casing - wall;
    /* a narrower hole keeps its share of the annulus, and enough of one to
     * see what is in it */
    var widest = Math.max.apply(null, sections.map(function (row) { return row[2]; }));
    function halfOf(size) {
      if (size <= casingIn) return casing * size / casingIn;
      return size === widest ? hole
        : casing + Math.max(7.0, (hole - casing) * (size - casingIn) / (widest - casingIn));
    }
    function halfAt(d) {
      for (var i = 0; i < sections.length; i++) if (d < sections[i][1]) return halfOf(sections[i][2]);
      return halfOf(sections[sections.length - 1][2]);
    }
    var callWidth = width - 9.0 - callX;

    /* ------------------------------------------------- the title block */
    var heading = opts.title || (design.as_built ? 'As-built borehole record' : 'Borehole design');
    var room = width - 24.0;
    var size = 11.5;
    while (size > 8.0 && sheetTextWidth(heading, size * face * SHEET_BOLD) > room) size -= 0.25;
    var y = 8.0;
    sheetWrap(heading, room, size * face * SHEET_BOLD).forEach(function (line) {
      y += size * 1.12;
      s.text('title', 12.0, y, line, size, accent, 'start', true);
    });
    var ruleY = y + 5.5;
    s.path('frame', [[4, ruleY], [width - 4, ruleY]], { stroke: SHEET_FRAME, width: 0.8 });

    var pairs = (opts.header_pairs || []).map(function (pair) {
      return [String(pair[0]), pair[1] === null || pair[1] === undefined ? '' : String(pair[1])];
    }).filter(function (pair) { return pair[1].trim(); });
    var drilled = sections.length === 1 ? formatG(sections[0][2]) + '"'
      : sections.map(function (row) { return formatG(row[2]) + '" to ' + formatG(row[1]) + ' m'; }).join(', ');
    pairs.push(['Construction', drilled + ' hole, ' + formatG(casingIn) + '" ' + design.casing_material]);
    /* what the drawing is: unless the log records the screens as installed, it
     * says on its own face that it is a design, and whose the screens are */
    pairs.push(['Drawing', design.as_built ? 'as built'
      : (design.placed_by === 'analyst' ? 'design, ' + phrase('design.by_analyst')
        : (logged ? 'design generated from the log' : 'design, before drilling'))]);
    var cellX = [12.0, 12.0 + (centre - 78.0) / 2];
    var cellW = (centre - 78.0) / 2 - 6.0;
    y = ruleY + 4.0;
    for (var i = 0; i < pairs.length; i += 2) {
      var tallest = 0;
      for (var column = 0; column < 2 && i + column < pairs.length; column++) {
        var value = sheetWrap(pairs[i + column][1], cellW, 7.0 * face);
        s.text('heading', cellX[column], y + 6.0, pairs[i + column][0], 6.3, SHEET_MUTED);
        for (var n = 0; n < value.length; n++) {
          s.text('heading', cellX[column], y + 14.4 + 8.2 * n, value[n], 7.0);
        }
        tallest = Math.max(tallest, value.length);
      }
      y += 10.0 + 8.2 * tallest;
    }
    if (!logged) {
      sheetWrap('No drilling log: the ground is not drawn.', 2 * cellW + 6.0, 6.6 * face)
        .forEach(function (line) {
          s.text('heading', 12.0, y + 8.0, line, 6.6, SHEET_MUTED);
          y += 8.0;
        });
    }
    var headworks = pump === 'handpump' ? 76.0 : (pump === 'submersible' ? 52.0 : 40.0);
    var ground = Math.max(y + 24.0, ruleY + headworks);

    /* ----------------------------------------------------------- the key */
    var fills = [design.sanitary_seal, design.backfill, design.gravel_pack].map(function (span) {
      var base = Math.min(span[1], stringFootM);
      return [span[0], Math.max(base, span[0])];
    });
    var key = sheetKey(fills, bands, segments, fillPattern, fillName, swl, strikes, pump ? intake : null, pump,
      pumpingLevel, gaps.length > 0);
    var columns = 3;
    var rows = Math.ceil(key.length / columns);
    var rowH = 11.4, foot = 9.5;
    var keyTop = height - 5.0 - foot - rows * rowH - 13.0;
    var bottom = keyTop - 29.0;
    if (bottom - ground < 230.0) {
      /* a long header or a long key makes the page longer, never the hole
       * too short to read */
      var extra = 230.0 - (bottom - ground);
      height += extra;
      keyTop += extra;
      bottom += extra;
    }
    var perM = (bottom - ground) / depth;
    s.origin = [0.0, ground];

    function fy(d) { return ground + Math.min(Math.max(d, 0.0), depth) * perM; }

    /* --------------------------------------------------- the depth ruler */
    var major = sheetStep(depth, bottom - ground, 26.0);
    var minor = perM * major / 5 >= 4.5 ? major / 5 : major / 2;
    s.text('heading', rulerX + 1.5, ground - 13.0, 'Depth', 6.6, SHEET_SOFT, 'end', true);
    s.text('heading', rulerX + 1.5, ground - 5.5, '(m)', 6.6, SHEET_SOFT, 'end', true);
    var k = 0;
    while (k * minor < depth - 1e-9) {
      s.box('ruler', rulerX - 2.6, fy(k * minor), rulerX, fy(Math.min((k + 1) * minor, depth)),
        k % 2 === 0 ? SHEET_INK : '#FFFFFF', SHEET_INK, 0.4);
      k += 1;
    }
    k = 0;
    while (k * major <= depth + 1e-9) {
      var mark = k * major;
      if (mark === depth || (depth - mark) * perM > 8.0) {
        s.path('ruler', [[rulerX - 5.0, fy(mark)], [rulerX - 2.6, fy(mark)]], { stroke: SHEET_INK, width: 0.6 });
        s.text('depth', rulerX - 6.5, fy(mark) + 2.4, formatG(mark), 6.8, SHEET_INK, 'end');
      }
      k += 1;
    }
    if (Math.abs(depth / major - Math.round(depth / major)) > 1e-9) {
      s.path('ruler', [[rulerX - 5.0, bottom], [rulerX - 2.6, bottom]], { stroke: SHEET_INK, width: 0.6 });
      s.text('depth', rulerX - 6.5, bottom + 2.4, formatG(depth), 6.8, SHEET_INK, 'end', true);
    }

    /* ---------------------------------------------- the formation column */

    /* The bands between two edges, each edge a function of a depth range. */
    function rock(role, xLeft, xRight) {
      function region(y0, y1) { return xLeft(y0, y1).concat(sheetReversed(xRight(y0, y1))); }
      /* the grounds first, each reaching a little under the next, so that no
       * light shows through at a joint */
      bands.forEach(function (band) {
        var y0 = fy(band.top_m), y1 = fy(band.bottom_m);
        var shade = groundColours(band.symbol.rock, band.symbol.weathered);
        var shades = shade[0] === shade[1] ? 1
          : Math.max(2, Math.min(14, Math.trunc((y1 - y0) / 3)));
        for (var n = 0; n < shades; n++) {
          s.path(role, region(y0 + (y1 - y0) * n / shades, Math.min(y1 + 0.4, bottom)), { closed: true,
            fill: mixColours(shade[0], shade[1], n / Math.max(shades - 1, 1)) });
        }
      });
      bands.forEach(function (band) {
        if (fy(band.bottom_m) > fy(band.top_m)) {
          s.fill(role, region(fy(band.top_m), fy(band.bottom_m)), band.symbol.rock, 1, null, false);
        }
      });
      /* what has happened to the rock runs on across a change of rock */
      ['weathered', 'fractured'].forEach(function (state) {
        sheetRuns(bands, state).forEach(function (run) {
          var y0 = fy(run[0]), y1 = fy(run[1]);
          if (y1 > y0) {
            s.fill(role, region(y0, y1), state, 0.9, [xLeft(y0, y1)[0][0] - 2.0, y0], false);
          }
        });
      });
      for (var i = 1; i < bands.length; i++) {
        if (bands[i - 1].symbol.rock !== bands[i].symbol.rock && bands[i].top_m > 0 && bands[i].top_m < depth) {
          var yb = fy(bands[i].top_m);
          s.path('contact', [[xLeft(yb, yb + 1)[0][0], yb], [xRight(yb, yb + 1)[0][0], yb]],
            { stroke: SHEET_INK, width: 0.55 });
        }
      }
    }

    function edge(x) { return function (y0, y1) { return [[x, y0], [x, y1]]; }; }

    if (logged) {
      s.text('heading', rockX0, ground - 5.5, 'Formation, in the driller\'s words', 6.6, SHEET_SOFT, 'start', true);
      gaps.forEach(function (gap) { s.box('unlogged', rockX0, fy(gap[0]), rockX1, fy(gap[1]), K.unlogged); });
      rock('formation', edge(rockX0), edge(rockX1));
      s.box('formation_edge', rockX0, ground, rockX1, bottom, null, SHEET_INK, 0.7);
      /* a log of one row a metre says one thing many times: the words stand
       * once, against the metres they are true of */
      var beds = sheetWordRows(intervals, gaps, depth);
      beds.slice(1).forEach(function (bed) {
        if (bed.top > 0) {
          s.path('joint', [[rockX1, fy(bed.top)], [rockX1 + 3.0, fy(bed.top)]], { stroke: SHEET_INK, width: 0.5 });
        }
      });
      var wordsRoom = bottom + 4.0 - ground;
      var fitted = function (rows) {
        return sheetBlocks(rows.map(function (bed) { return [[bed.words, bed.soft]]; }), wordsX1 - wordsX0, face,
          wordsRoom, 6.8, 4);
      };
      var words = fitted(beds);
      /* where the words of every bed do not fit, those of some are written
       * whole: the first words of every bed said the same of all of them */
      var most = Math.trunc((wordsRoom + 2.6) / (2 * 6.8 * 0.85 * 1.17 + 2.6));
      if (!words.whole && beds.length > most) {
        s.text('note', rockX0, bottom + 13.0, 'The words of ' + most + ' of the ' + beds.length +
          ' beds logged are written.', 6.3, SHEET_MUTED);
        beds = sheetSpreadRows(beds, most, depth);
        words = fitted(beds);
      }
      var anchors = beds.map(function (bed) { return (fy(bed.top) + fy(bed.base)) / 2; });
      var lead = words.size * 1.16;
      var centres = sheetStack(anchors, words.blocks.map(function (b) { return b.length * lead; }),
        1.6, ground, bottom + 4.0);
      words.blocks.forEach(function (block, i) {
        s.path('leader', [[rockX1 + 0.8, anchors[i]], [wordsX0 - 1.5, centres[i]]], { stroke: SHEET_RULE, width: 0.5 });
        var first = centres[i] - block.length * lead / 2 + words.size * 0.86;
        block.forEach(function (line, n) {
          s.text('log', wordsX0, first + n * lead, line[0], words.size, line[1] ? SHEET_MUTED : SHEET_INK);
        });
      });
    }

    /* ---------------------------------------- the ground beside the hole */
    var leftX = centre - hole, rightX = centre + hole;

    /* The wall over a stretch of the page, stepped where the bit changed. */
    function wallLine(side, y0, y1) {
      /** @type {number[][]} */
      var points = [];
      sections.forEach(function (row, i) {
        var a = i === 0 ? y0 : Math.max(y0, fy(row[0]));
        var b = i === sections.length - 1 ? y1 : Math.min(y1, fy(row[1]));
        if (b > a) points = points.concat(sheetWall(centre + side * halfOf(row[2]), side, a, b, ground));
      });
      return points;
    }
    function wallLeft(y0, y1) { return wallLine(-1, y0, y1); }
    function wallRight(y0, y1) { return wallLine(1, y0, y1); }

    if (gaps.length || !bands.length) {
      s.path('ground', [[leftX - strip, ground], [leftX - strip, bottom]]
        .concat(sheetReversed(wallLeft(ground, bottom))), { closed: true, fill: K.unlogged });
      s.path('ground', [[rightX + strip, ground], [rightX + strip, bottom]]
        .concat(sheetReversed(wallRight(ground, bottom))), { closed: true, fill: K.unlogged });
    }
    rock('ground', edge(leftX - strip), wallLeft);
    rock('ground', wallRight, edge(rightX + strip));

    /* ------------------------------------------------------- the annulus
     * from the wall of the hole to the outside of the casing on either side,
     * and nowhere else: cement was once hatched across the inside */
    [['grout', 'grout', fills[0]], ['backfill', 'backfill', fills[1]],
      [fillPattern || 'open_annulus', fillPattern, fills[2]]].forEach(function (row) {
      var role = row[0], name = row[1], top = row[2][0];
      var y0 = fy(top), y1 = fy(row[2][1]);
      if (y1 - y0 < 0.05) return;
      [wallLeft(y0, y1).concat([[centre - casing, y1], [centre - casing, y0]]),
        wallRight(y0, y1).concat([[centre + casing, y1], [centre + casing, y0]])].forEach(function (region) {
        if (name) s.fill(role, region, name);
        else s.path(role, region, { closed: true, fill: K.void });
      });
      if (top > 0) {
        [[wallLeft(y0, y0 + 1)[0][0], centre - casing],
          [centre + casing, wallRight(y0, y0 + 1)[0][0]]].forEach(function (x) {
          s.path('annulus_joint', [[x[0], y0], [x[1], y0]], { stroke: SHEET_INK, width: 0.5 });
        });
      }
    });
    s.path('hole', wallLeft(ground, bottom).concat(sheetReversed(wallRight(ground, bottom))),
      { stroke: SHEET_INK, width: 1.0 });

    /* -------------------------------------------- the inside of the casing */
    var stringFoot = fy(stringFootM);
    if (stringFoot > ground) {
      s.box('casing_inside', centre - inner, ground, centre + inner, stringFoot, '#FFFFFF');
    }
    if (swl !== null && fy(swl) < stringFoot) {
      s.box('water', centre - inner, fy(swl), centre + inner, stringFoot, K.water);
    }
    if (narrow) {
      /* below the string the hole stands open, and the water fills it */
      var wet = swl === null ? bottom : Math.max(stringFoot, fy(swl));
      [['open_hole', stringFoot, wet, '#FFFFFF'], ['open_water', wet, bottom, K.water]].forEach(function (row) {
        var y0 = /** @type {number} */ (row[1]), y1 = /** @type {number} */ (row[2]);
        if (y1 - y0 > 0.05) {
          s.path(row[0], wallLeft(y0, y1).concat(sheetReversed(wallRight(y0, y1))), { closed: true, fill: row[3] });
        }
      });
    }
    if (swl !== null && swl >= 0) {
      var reach = fy(swl) < stringFoot ? inner : halfAt(swl) - 1.0;
      s.path('water_level', [[centre - reach, fy(swl)], [centre + reach, fy(swl)]],
        { stroke: K.water_line, width: 0.9 });
    }

    /* ---------------------------------------------------- the casing string */
    segments.forEach(function (seg) {
      var y0 = fy(seg.top_m), y1 = fy(seg.bottom_m);
      if (y1 - y0 < 0.05) return;
      var tint = seg.kind === 'screen' ? K.screen : (seg.kind === 'sump' ? K.sump : K.casing);
      var walls = [centre - casing, centre + inner];
      walls.forEach(function (x0) {
        s.box(seg.kind !== 'plain' ? seg.kind : 'casing', x0, y0, x0 + wall, y1, tint, K.casing_edge, 0.6);
      });
      if (seg.kind !== 'screen') return;
      var pitch = Math.min(3.1, (y1 - y0) / 3);
      var n = Math.trunc((y1 - y0 - 1.2) / pitch);
      for (var j = 0; j < n; j++) {
        var ys = y0 + (y1 - y0 - (n - 1) * pitch) / 2 + j * pitch;
        s.path('slot', [[centre - inner + 1.2, ys], [centre + inner - 1.2, ys]], { stroke: '#7FA6C2', width: 0.45 });
        s.path('slot', [[walls[0], ys], [walls[0] + wall, ys]], { stroke: K.slot, width: 1.15 });
        s.path('slot', [[walls[1], ys], [walls[1] + wall, ys]], { stroke: K.slot, width: 1.15 });
      }
    });
    if (!narrow) {
      s.path('end_cap', [[centre - casing, bottom - 3.2], [centre + casing, bottom - 3.2],
        [centre + casing, bottom - 0.6], [centre + casing - 3, bottom + 0.6],
        [centre - casing + 3, bottom + 0.6], [centre - casing, bottom - 0.6]],
      { closed: true, fill: K.cap, stroke: K.casing_edge, width: 0.5 });
    }

    /* --------------------------- the headworks, then the main through them */
    var plinth = sheetApron(s, centre, ground, hole, casing, wall, inner, strip, pump,
      rockX0 || gutterX - 40.0, logged, swl !== null && swl < 0);
    if (intake !== null && pump) {
      sheetPumpLine(s, centre, plinth, fy(intake), pump, bottom);
    } else if (intake !== null) {
      /* no pump is drawn where none is in, or where the record does not say
       * which kind: the depth the design recommends is marked instead */
      s.path('intake', [[centre - inner, fy(intake)], [centre + inner, fy(intake)]],
        { stroke: K.pumping, width: 0.9, dash: [1.2, 1.4] });
    }
    if (pump === 'handpump') sheetHandpump(s, centre, plinth);
    else sheetWellCap(s, centre, plinth, casing, pump);

    /* ----------------------------------- the levels and strikes, on the left */
    var levels = [];
    if (swl !== null && swl < 0) {
      /* the water stands in the casing above the ground, or runs out of it */
      levels.push({ at: ground, lines: ['SWL ' + pyFixed(-swl, 2) + ' m', 'above ground'], colour: K.water_line,
        kind: 'artesian', half: hole });
    } else if (swl !== null) {
      levels.push({ at: fy(swl), lines: ['SWL ' + pyFixed(swl, 2) + ' m'], colour: K.water_line, kind: 'swl',
        half: hole });
    }
    if (pumpingLevel !== null && pumpingLevel > 0 && pumpingLevel < depth) {
      levels.push({ at: fy(pumpingLevel), lines: ['pumping level', pyFixed(pumpingLevel, 2) + ' m'],
        colour: K.pumping, kind: 'pumping', half: hole });
    }
    strikes.forEach(function (strike) {
      levels.push({ at: fy(strike), lines: ['water strike', formatG(strike) + ' m'], colour: K.strike,
        kind: 'strike', half: halfAt(strike) });
    });
    levels.sort(function (a, b) { return a.at - b.at; });
    /* they start under the drain, whose outline went through a level near the
     * ground */
    var levelCentres = sheetStack(levels.map(function (l) { return l.at; }),
      levels.map(function (l) { return l.lines.length * 7.4; }), 2.0, ground + 6.0, bottom);
    levels.forEach(function (level, i) {
      var middle = levelCentres[i], at = level.at;
      var tail = gutterX + 1.5, elbow = leftX - strip - 1.0;
      if (level.kind === 'strike') {
        var wallX = centre - level.half;
        var arrow = [[tail, middle], [elbow, at], [wallX - 4.5, at]];
        s.path('strike', arrow, { stroke: '#FFFFFF', width: 2.2 });
        s.path('strike', arrow, { stroke: level.colour, width: 1.1 });
        s.path('strike', [[wallX + 0.6, at], [wallX - 6.0, at - 2.7], [wallX - 6.0, at + 2.7]],
          { closed: true, fill: level.colour, stroke: '#FFFFFF', width: 0.4 });
      } else if (level.kind !== 'artesian') {
        var line = [[tail, middle], [elbow, at], [centre - inner, at]];
        s.path(level.kind, line, { stroke: '#FFFFFF', width: 1.8 });
        s.path(level.kind, line, { stroke: level.colour, width: 0.8, dash: [3.0, 1.8] });
        if (level.kind === 'pumping') {
          s.path(level.kind, [[centre - inner, at], [centre + inner, at]],
            { stroke: level.colour, width: 0.9, dash: [3.0, 1.8] });
        }
        sheetLevelMark(s, level.kind, centre - inner + 4.9, at, level.colour);
      }
      level.lines.forEach(function (text, n) {
        s.text('level', gutterX, middle - level.lines.length * 3.7 + 5.8 + n * 7.4, text, 6.5, level.colour, 'end');
      });
    });

    /* ------------------------------------------- the callouts, on the right */
    var calls = sheetCallouts(design, fills, segments, sections, narrow, fillName, intake, pump, opts.pump_type,
      ground, fy, halfAt, centre, casing, hole, strip, stickup, depth);
    var topLimit = ruleY + 5.0;
    var named = sheetBlocks(calls.map(function (c) { return c.lines; }), callWidth, face,
      bottom + 3.0 - topLimit, 6.9, 3);
    var callLead = named.size * 1.17;
    var middles = sheetStack(calls.map(function (c) { return c.y; }),
      named.blocks.map(function (b) { return b.length * callLead; }), 2.6, topLimit, bottom + 3.0);
    calls.forEach(function (call, i) {
      var block = named.blocks[i], middle = middles[i];
      var line = [[call.x, call.y], [Math.max(rightX + strip + 2.0, call.x + 1.0), call.y], [callX - 2.5, middle]];
      s.path('leader', line, { stroke: '#FFFFFF', width: 1.7 });
      s.path('leader', line, { stroke: K.leader, width: 0.55 });
      s.circle('leader', call.x, call.y, 1.05, K.leader, '#FFFFFF', 0.4);
      var first = middle - block.length * callLead / 2 + named.size * 0.86;
      block.forEach(function (part, n) {
        s.text('label', callX, first + n * callLead, part[0], named.size, part[1] ? SHEET_MUTED : call.colour);
      });
    });

    /* ------------------------------------------------ the diameters, below */
    var lowest = sections[sections.length - 1];
    /** @type {Array<[number, string]>} */
    var dimensions = segments.length ? [[casing, formatG(casingIn) + '" ' + design.casing_material + ' casing']] : [];
    dimensions.push([halfOf(lowest[2]), formatG(lowest[2]) + '" hole' +
      (sections.length > 1 ? ' from ' + formatG(lowest[0]) + ' m' : '')]);
    dimensions.forEach(function (pair, row) {
      var half = /** @type {number} */ (pair[0]);
      var yd = bottom + 9.0 + row * 9.5;
      [-1, 1].forEach(function (side) {
        var x = centre + side * half;
        s.path('dimension', [[x, bottom + 2.4], [x, yd + 2.4]], { stroke: SHEET_SOFT, width: 0.4 });
        s.path('dimension', [[x, yd], [x - side * 4.0, yd - 1.5], [x - side * 4.0, yd + 1.5]],
          { closed: true, fill: SHEET_SOFT });
      });
      s.path('dimension', [[centre - half + 3.0, yd], [centre + half - 3.0, yd]], { stroke: SHEET_SOFT, width: 0.5 });
      s.text('dimension', centre + hole + 6.0, yd + 2.3, pair[1], 6.6, SHEET_SOFT);
    });

    /* ----------------------------------------------------------- the key */
    s.path('frame', [[4, keyTop], [width - 4, keyTop]], { stroke: SHEET_FRAME, width: 0.8 });
    s.text('key', 12.0, keyTop + 9.5, 'Key', 7.0, SHEET_INK, 'start', true);
    var columnW = (width - 20.0) / columns;
    key.forEach(function (entry, i) {
      var x = 12.0 + Math.floor(i / rows) * columnW;
      var yk = keyTop + 14.0 + (i % rows) * rowH;
      sheetSwatch(s, entry[1], entry[2], x, yk, 17.0, 8.4);
      s.text('key', x + 21.5, yk + 6.6, entry[0], 6.6, SHEET_SOFT);
    });
    s.text('note', 12.0, height - 8.0,
      'Depths are metres below ground level, to scale. Widths and headworks are not to scale.',
      6.3, SHEET_MUTED);
    s.box('frame', 4.0, 4.0, width - 4.0, height - 4.0, null, SHEET_FRAME, 1.0);
    return { width: sheetPoint(width), height: sheetPoint(height), ground: sheetPoint(ground), items: s.items };
  }

  /* ------------------------------------------------------- parts of it */

  /* The depths of the hole that no row of the log covers. */
  function sheetGaps(intervals, depth) {
    /** @type {number[][]} */
    var gaps = [];
    var reached = 0.0;
    intervals.forEach(function (iv) {
      if (Math.min(iv.top_m, depth) - reached > 0.05) gaps.push([reached, Math.min(iv.top_m, depth)]);
      reached = Math.max(reached, iv.bottom_m);
    });
    if (depth - reached > 0.05) gaps.push([reached, depth]);
    return gaps;
  }

  /* What is written beside the column. Neighbouring rows with the same words
   * are one, and a stretch with no row says so. */
  function sheetWordRows(intervals, gaps, depth) {
    /** @type {Array<{top: number, base: number, words: string, soft: boolean}>} */
    var rows = [];
    intervals.filter(function (iv) { return iv.top_m < depth; }).map(function (iv) {
      return { top: iv.top_m, base: iv.bottom_m, words: sheetWords(iv.description), soft: false };
    }).concat(gaps.map(function (gap) {
      return { top: gap[0], base: gap[1], words: 'not logged', soft: true };
    })).sort(function (a, b) { return a.top - b.top; }).forEach(function (row) {
      var last = rows[rows.length - 1];
      if (last && last.words.toLowerCase() === row.words.toLowerCase() && Math.abs(last.base - row.top) < 1e-9) {
        last.base = row.base;
        last.soft = row.soft;
      } else rows.push(row);
    });
    return rows;
  }

  /* `most` of the rows, spread down the hole: where a page has no room for
   * every row, words at even steps say more than the first ones do. The
   * thickest of the others take what room is left. */
  function sheetSpreadRows(rows, most, depth) {
    /** @type {Object<string, boolean>} */
    var kept = {};
    var count = 0, i;
    function keep(index) {
      if (!kept[index]) { kept[index] = true; count += 1; }
    }
    for (var k = 0; k < most; k++) {
      var at = depth * (k + 0.5) / most;
      for (i = 0; i < rows.length; i++) {
        if (rows[i].top <= at && at < rows[i].base) { keep(i); break; }
      }
    }
    var order = rows.map(function (_, index) { return index; }).sort(function (a, b) {
      return (rows[a].top - rows[a].base) - (rows[b].top - rows[b].base) || a - b;
    });
    for (i = 0; i < order.length && count < most; i++) keep(order[i]);
    return rows.filter(function (_, index) { return kept[index]; });
  }

  /** The depths over which the rock is in a state, whatever the rock.
   * @param {Array<{top_m: number, bottom_m: number, symbol: Rec}>} bands
   * @param {string} state weathered or fractured
   * @returns {number[][]}
   */
  function sheetRuns(bands, state) {
    /** @type {number[][]} */
    var runs = [];
    bands.forEach(function (band) {
      if (!band.symbol[state]) return;
      var last = runs[runs.length - 1];
      if (last && Math.abs(last[1] - band.top_m) < 1e-9) last[1] = band.bottom_m;
      else runs.push([band.top_m, band.bottom_m]);
    });
    return runs;
  }

  /* The water level sign: a triangle standing on its point, lines below. */
  function sheetLevelMark(s, role, x, y, colour) {
    s.path(role, [[x, y - 0.4], [x - 3.2, y - 5.6], [x + 3.2, y - 5.6]],
      { closed: true, fill: role === 'pumping' ? '#FFFFFF' : colour, stroke: colour, width: 0.7 });
    s.path(role, [[x - 2.1, y + 1.9], [x + 2.1, y + 1.9]], { stroke: colour, width: 0.7 });
    s.path(role, [[x - 1.0, y + 3.5], [x + 1.0, y + 3.5]], { stroke: colour, width: 0.7 });
  }

  /* The rising main from the headworks at `top` down to the pump at `y`. */
  function sheetPumpLine(s, x, top, y, pump, bottom) {
    var K = SHEET_COLOURS;
    if (pump === 'submersible') {
      var bodyTop = y - 13.0, bodyBase = Math.min(y + 13.0, bottom - 4.5);
      s.box('rising_main', x - 2.6, top, x + 2.6, bodyTop, K.steel, K.steel_dark, 0.6);
      s.path('cable', [[x + 4.4, top], [x + 4.4, bodyTop + 3.0]], { stroke: K.rod, width: 0.8 });
      s.box('pump', x - 5.6, bodyTop, x + 5.6, bodyBase, K.pump_body, SHEET_INK, 0.6);
      s.box('pump', x - 3.6, bodyTop - 3.0, x + 3.6, bodyTop, K.steel_dark, SHEET_INK, 0.5);
      s.box('pump', x - 5.6, y - 2.4, x + 5.6, y + 2.4, K.steel, SHEET_INK, 0.5);
      [-1.2, 0.0, 1.2].forEach(function (dy) {
        s.path('pump', [[x - 4.4, y + dy], [x + 4.4, y + dy]], { stroke: SHEET_INK, width: 0.45 });
      });
      return;
    }
    var cylinder = y - 17.0;
    s.box('rising_main', x - 2.8, top, x + 2.8, cylinder, K.steel, K.steel_dark, 0.6);
    s.path('rod', [[x, top], [x, cylinder + 6.0]], { stroke: K.rod, width: 0.9 });
    s.box('pump', x - 5.0, cylinder, x + 5.0, y - 3.6, K.cylinder, SHEET_INK, 0.6);
    s.path('rod', [[x, cylinder], [x, cylinder + 6.0]], { stroke: K.rod, width: 0.9 });
    s.box('pump', x - 3.8, cylinder + 5.4, x + 3.8, cylinder + 8.0, K.rod);
    s.box('pump', x - 6.0, cylinder - 1.4, x + 6.0, cylinder + 0.8, K.pump_body, SHEET_INK, 0.4);
    s.box('pump', x - 6.0, y - 4.6, x + 6.0, y - 2.8, K.pump_body, SHEET_INK, 0.4);
    s.box('pump', x - 3.4, y - 2.8, x + 3.4, y + 1.2, K.steel, SHEET_INK, 0.45);
    [-1.7, 0.0, 1.7].forEach(function (dx) {
      s.path('pump', [[x + dx, y - 2.2], [x + dx, y + 0.7]], { stroke: SHEET_INK, width: 0.45 });
    });
  }

  /* The ground, the apron and its drain, and the casing standing in the
   * plinth. Returns where the pump or the cap goes on. */
  function sheetApron(s, x, g, hole, casing, wall, inner, strip, pump, grassFrom, logged, artesian) {
    var K = SHEET_COLOURS;
    var half = hole + strip + 7.0;
    var left = x - half, right = x + half;
    /* the soil line, with grass where the ground is not covered */
    var spans = [[grassFrom, left - 24.0]];
    if (logged) spans.push([right, right + 2.0]);
    spans.forEach(function (span) {
      var a = span[0], b = span[1];
      if (b - a < 4.0) return;
      s.path('ground_line', [[a, g], [b, g]], { stroke: K.soil, width: 1.4 });
      var n = Math.trunc((b - a) / 7.0);
      for (var k = 0; k < n; k++) {
        var gx = a + 3.0 + k * 7.0 + (k * 5 % 3) * 0.7;
        var tall = 2.6 + (k * 7 % 4) * 0.45;
        [-1.5, 0.0, 1.4].forEach(function (dx) {
          s.path('grass', [[gx, g - 0.5], [gx + dx * 0.45, g - tall * 0.6], [gx + dx, g - tall]],
            { stroke: K.grass, width: 0.55 });
        });
      }
    });
    /* the drain, falling away from the slab */
    var drain = [[left + 0.5, g - 2.4], [left - 3.0, g - 1.6], [left - 3.6, g + 1.2], [left - 20.0, g + 1.9],
      [left - 20.6, g - 0.9], [left - 23.4, g - 0.9], [left - 23.0, g + 4.6], [left + 0.5, g + 3.4]];
    s.fill('apron', drain, 'concrete', 0.6);
    s.path('apron', drain, { closed: true, stroke: SHEET_FRAME, width: 0.5 });
    /* the slab: a raised rim, and a fall from the plinth to the drain */
    var slab = [[left, g + 3.4], [left, g - 3.0], [x - 27.0, g - 5.6], [x + 27.0, g - 5.6], [right - 3.6, g - 4.2],
      [right - 3.6, g - 6.6], [right, g - 6.6], [right, g + 3.4]];
    s.fill('apron', slab, 'concrete', 0.6);
    s.path('apron', slab, { closed: true, stroke: SHEET_FRAME, width: 0.7 });
    /* the casing comes up through the plinth */
    var hand = pump === 'handpump';
    var plinthTop = hand ? g - 18.0 : g - 11.0;
    var plinth = [[x - 28.0, g - 5.6], [x - 24.0, plinthTop], [x + 24.0, plinthTop], [x + 28.0, g - 5.6]];
    s.fill('plinth', plinth, 'concrete', 0.6);
    s.path('plinth', plinth, { closed: true, stroke: SHEET_FRAME, width: 0.7 });
    var casingTop = hand ? plinthTop + 3.0 : plinthTop - 9.0;
    s.box('casing_inside', x - inner, casingTop, x + inner, g, artesian ? K.water : '#FFFFFF');
    [x - casing, x + inner].forEach(function (x0) {
      s.box('casing', x0, casingTop, x0 + wall, g, K.casing, K.casing_edge, 0.6);
    });
    return hand ? plinthTop : casingTop;
  }

  /* A casing closed with a cap, and the main leaving it where a pump is in. */
  function sheetWellCap(s, x, cap, casing, pump) {
    var K = SHEET_COLOURS;
    s.box('well_cap', x - casing - 2.6, cap - 3.0, x + casing + 2.6, cap + 1.2, K.cap, SHEET_INK, 0.5);
    if (pump !== 'submersible') return;
    /* the main turns over the cap and leaves through a gate valve */
    s.path('rising_main', [[x - 2.6, cap - 3.0], [x - 2.6, cap - 12.0], [x - 1.0, cap - 14.8], [x + 2.0, cap - 16.0],
      [x + 40.0, cap - 16.0], [x + 40.0, cap - 10.8], [x + 4.2, cap - 10.8], [x + 2.6, cap - 9.2],
      [x + 2.6, cap - 3.0]], { closed: true, fill: K.steel, stroke: K.rod, width: 0.6 });
    s.path('valve', [[x + 18.0, cap - 17.6], [x + 28.0, cap - 9.2], [x + 28.0, cap - 17.6], [x + 18.0, cap - 9.2]],
      { closed: true, fill: K.steel_dark, stroke: SHEET_INK, width: 0.5 });
    s.path('valve', [[x + 23.0, cap - 13.4], [x + 23.0, cap - 21.0]], { stroke: SHEET_INK, width: 0.9 });
    s.path('valve', [[x + 18.6, cap - 21.0], [x + 27.4, cap - 21.0]], { stroke: SHEET_INK, width: 1.4 });
    s.path('cable', [[x + 4.4, cap - 3.0], [x + 7.0, cap - 6.6], [x + 14.0, cap - 7.2]], { stroke: K.rod, width: 0.8 });
  }

  /* A deep-well handpump: stand, water tank with its spout, head, handle. */
  function sheetHandpump(s, x, base) {
    var light = SHEET_COLOURS.steel, dark = SHEET_COLOURS.steel_dark;
    var ink = SHEET_INK;
    s.box('handpump', x - 15.0, base - 2.0, x + 15.0, base, dark, ink, 0.5);
    [-1, 1].forEach(function (side) {
      s.path('handpump', [[x + side * 6.0, base - 9.5], [x + side * 12.0, base - 2.0], [x + side * 6.0, base - 2.0]],
        { closed: true, fill: dark, stroke: ink, width: 0.45 });
      s.circle('handpump', x + side * 12.8, base - 2.6, 0.8, ink);
    });
    s.box('handpump', x - 6.0, base - 11.5, x + 6.0, base - 2.0, light, ink, 0.6);
    s.box('handpump', x - 9.0, base - 13.4, x + 9.0, base - 11.5, dark, ink, 0.5);
    /* the spout, turned down over the bucket */
    s.path('handpump', [[x - 7.0, base - 21.6], [x - 17.0, base - 21.6], [x - 20.4, base - 20.6],
      [x - 22.6, base - 18.0], [x - 23.0, base - 13.0], [x - 19.4, base - 13.0], [x - 19.0, base - 16.4],
      [x - 17.6, base - 17.8], [x - 15.6, base - 18.2], [x - 7.0, base - 18.2]],
    { closed: true, fill: light, stroke: ink, width: 0.6 });
    s.box('handpump', x - 7.6, base - 25.4, x + 7.6, base - 13.4, light, ink, 0.6);
    s.box('handpump', x - 9.6, base - 27.2, x + 9.6, base - 25.4, dark, ink, 0.5);
    /* the handle runs through the head on its axle and ends in a grip */
    s.path('handpump', [[x - 4.0, base - 38.4], [x + 10.0, base - 36.8], [x + 56.0, base - 27.0],
      [x + 55.4, base - 24.4], [x + 9.4, base - 33.4], [x - 4.0, base - 35.0]],
    { closed: true, fill: dark, stroke: ink, width: 0.5 });
    s.path('handpump', [[x + 56.6, base - 30.0], [x + 54.8, base - 21.4]], { stroke: ink, width: 2.4 });
    s.path('handpump', [[x - 8.2, base - 27.2], [x - 8.2, base - 41.4], [x - 5.6, base - 44.4], [x + 7.0, base - 44.4],
      [x + 9.6, base - 41.4], [x + 9.6, base - 27.2]], { closed: true, fill: light, stroke: ink, width: 0.7 });
    s.path('handpump', [[x - 5.6, base - 41.0], [x + 4.4, base - 41.0], [x + 4.4, base - 30.0], [x - 5.6, base - 30.0]],
      { closed: true, stroke: dark, width: 0.6 });
    s.circle('handpump', x + 7.0, base - 35.0, 1.7, dark, ink, 0.5);
  }

  /* What is written on the right, each with the point it names. */
  function sheetCallouts(design, fills, segments, sections, narrow, fillName, intake, pump, pumpType, ground, fy,
    halfAt, x, casing, hole, strip, stickup, depth) {
    var calls = [];
    function add(y, at, lines, colour) {
      calls.push({ y: y, x: at, lines: lines.filter(function (l) { return l[0]; }),
        colour: colour || SHEET_INK, order: calls.length });
    }
    function span(top, base) { return formatG(top) + '-' + formatG(base) + ' m'; }

    function gap(d) { return x + (casing + halfAt(d)) / 2; }

    var named = sheetWords(pumpType);
    if (pump === 'handpump') {
      add(ground - 57.0, x + 9.0, [['handpump', false],
        [named.toLowerCase().replace(/[\s-]/g, '') !== 'handpump' ? named : '', true]]);
    } else if (pump === 'submersible') {
      add(ground - 33.4, x + 38.0, [['rising main to the tank', false]]);
    } else if (named) {
      add(ground - 21.6, x + casing, [['casing capped', false], ['pump on record: ' + named, true]]);
    }
    if (stickup > 0) {
      add(ground - (pump === 'handpump' ? 12.0 : 17.0), x + casing - 1.6,
        [['casing stick-up ' + formatG(stickup) + ' m', false]]);
    }
    add(ground - 3.0, x + hole + strip - 4.0, [['concrete apron, drained', false]]);
    var seal = fills[0], back = fills[1], pack = fills[2];
    if (seal[1] > seal[0]) {
      /* above the middle, where the casing inside it is named */
      var inSeal = seal[0] + 0.38 * (seal[1] - seal[0]);
      add(fy(inSeal), gap(inSeal), [['cement grout 0-' + formatG(seal[1]) + ' m', false]]);
    }
    /* the fill can reach the seal, which left "backfill 20-20 m" on the
     * drawing */
    if (back[1] > back[0]) {
      add((fy(back[0]) + fy(back[1])) / 2, gap((back[0] + back[1]) / 2),
        [['backfill ' + span(back[0], back[1]), false]]);
    }
    if (pack[1] > pack[0]) {
      var inPack = sheetClearOfScreens(pack, segments);
      add(fy(inPack), gap(inPack),
        [[fillName + ' ' + span(pack[0], Math.min(pack[1], depth)), false],
          [design.annular_fill !== 'none' ? design.annular_fill_material : '', true]]);
    }
    sections.slice(1).forEach(function (below, i) {
      var base = sections[i][1];
      add(fy(base), x + Math.min(halfAt(base - 1e-6), halfAt(base)) + 1.2,
        [[formatG(sections[i][2]) + '" hole to ' + formatG(base) + ' m, ' + formatG(below[2]) + '" below', false]]);
    });
    if (narrow) {
      add((fy(narrow[0]) + fy(depth)) / 2, x, [['the ' + formatG(design.casing_diameter_in) +
        '" casing does not go into the ' + formatG(narrow[2]) + '" hole: the string designed here is not drawn',
      false]], SHEET_COLOURS.warning);
    }
    segments.forEach(function (seg) {
      var middle = (fy(seg.top_m) + fy(seg.bottom_m)) / 2;
      if (seg.kind === 'screen') {
        add(middle, x + casing - 1.6, [['screen ' + span(seg.top_m, seg.bottom_m), false],
          [design.screen_slot_mm ? formatG(design.screen_slot_mm) + ' mm slots' : '', true]]);
      } else if (seg.kind === 'sump') {
        add(middle, x + casing - 1.6, [['sump (sediment trap) ' + span(seg.top_m, seg.bottom_m) +
          ', bottom plug at ' + formatG(depth) + ' m', false]]);
      } else {
        add(middle, x + casing - 1.6, [['plain casing ' + span(seg.top_m, seg.bottom_m), false]]);
      }
    });
    if (!narrow && !segments.some(function (seg) { return seg.kind === 'sump'; })) {
      add(fy(depth) - 1.4, x + casing - 1.6, [['bottom plug at ' + formatG(depth) + ' m', false]]);
    }
    if (intake !== null) {
      /* the intake is the recommended one or the analyst's: an as-built record
       * carries the screens the crew set, but no record of a pump */
      add(fy(intake), x + 3.4, [[design.pump_intake_by === 'analyst'
        ? phrase('design.intake_analyst', { intake: formatG(intake) })
        : 'pump intake ' + formatG(intake) + ' m (recommended)', false],
        [pump === 'submersible' ? named : '', true]], SHEET_COLOURS.pumping);
    }
    return calls.sort(function (a, b) { return a.y - b.y || a.order - b.order; });
  }

  /* The depth on the pack to point at: its longest stretch beside plain
   * casing. */
  function sheetClearOfScreens(pack, segments) {
    var longest = 0.0, at = (pack[0] + pack[1]) / 2;
    segments.forEach(function (seg) {
      if (seg.kind !== 'plain') return;
      var top = Math.max(seg.top_m, pack[0]), base = Math.min(seg.bottom_m, pack[1]);
      if (base - top > longest + 1e-9) {
        /* a third of the way down: the casing's own label is at half */
        longest = base - top;
        at = top + (base - top) / 3;
      }
    });
    return at;
  }

  /* The key: only what is on the sheet, each once, as [label, kind, value]. */
  function sheetKey(fills, bands, segments, fillPattern, fillName, swl, strikes, intake, pump, pumpingLevel,
    unlogged) {
    var K = SHEET_COLOURS;
    var key = [];
    if (fills[0][1] > fills[0][0]) key.push([lithologyPattern('grout').label, 'pattern', 'grout']);
    if (fills[1][1] > fills[1][0]) key.push([lithologyPattern('backfill').label, 'pattern', 'backfill']);
    if (fills[2][1] > fills[2][0]) key.push([fillName, fillPattern ? 'pattern' : 'colour', fillPattern || K.void]);
    [['plain', 'plain casing'], ['screen', 'slotted screen'], ['sump', 'sump and end cap']].forEach(function (row) {
      if (segments.some(function (seg) { return seg.kind === row[0]; })) key.push([row[1], 'string', row[0]]);
    });
    if (intake !== null) {
      key.push([pump === 'submersible' ? 'rising main and pump' : 'rising main, rods, cylinder', 'pump', pump]);
    }
    if (swl !== null) {
      key.push(['water in the casing', 'colour', K.water]);
      if (swl >= 0) key.push(['static water level (SWL)', 'level', 'swl']);
    }
    if (pumpingLevel !== null) key.push(['pumping level', 'level', 'pumping']);
    if (strikes.length) key.push(['water strike', 'strike', '']);
    var rocks = [];
    bands.forEach(function (band) {
      if (rocks.indexOf(band.symbol.rock) < 0) rocks.push(band.symbol.rock);
    });
    rocks.forEach(function (rock) { key.push([lithologyPattern(rock).label, 'pattern', rock]); });
    ['weathered', 'fractured'].forEach(function (state) {
      if (bands.some(function (band) { return band.symbol[state]; })) {
        key.push([lithologyPattern(state).label, 'state', state]);
      }
    });
    if (unlogged) key.push(['not logged', 'colour', K.unlogged]);
    return key;
  }

  function sheetSwatch(s, kind, value, x, y, w, h) {
    var K = SHEET_COLOURS;
    var middle = y + h / 2;
    if (kind === 'pattern' || kind === 'state') {
      if (kind === 'state') s.box('key_swatch', x, y, x + w, y + h, '#FFFFFF');
      s.fill('key_swatch', sheetBox(x, y, x + w, y + h), value, 0.8);
      s.box('key_swatch', x, y, x + w, y + h, null, SHEET_INK, 0.5);
    } else if (kind === 'colour') {
      s.box('key_swatch', x, y, x + w, y + h, value, SHEET_INK, 0.5);
    } else if (kind === 'string') {
      var tint = value === 'screen' ? K.screen : (value === 'sump' ? K.sump : K.casing);
      [x + 3.5, x + w - 6.5].forEach(function (x0) {
        s.box('key_swatch', x0, y, x0 + 3.0, y + h, tint, K.casing_edge, 0.5);
        if (value !== 'screen') return;
        for (var k = 0; k < 3; k++) {
          s.path('key_swatch', [[x0, y + 1.7 + 2.5 * k], [x0 + 3.0, y + 1.7 + 2.5 * k]], { stroke: K.slot, width: 1.0 });
        }
      });
      if (value === 'sump') s.box('key_swatch', x + 3.5, y + h - 2.2, x + w - 3.5, y + h, K.cap);
    } else if (kind === 'level') {
      sheetLevelMark(s, 'key_swatch', x + w / 2, y + 5.4, value === 'pumping' ? K.pumping : K.water_line);
    } else if (kind === 'strike') {
      s.path('key_swatch', [[x + 1.0, middle], [x + w - 5.0, middle]], { stroke: K.strike, width: 1.1 });
      s.path('key_swatch', [[x + w - 0.5, middle], [x + w - 6.5, middle - 2.6], [x + w - 6.5, middle + 2.6]],
        { closed: true, fill: K.strike });
    } else if (kind === 'pump') {
      s.box('key_swatch', x, middle - 1.6, x + 8.0, middle + 1.6, K.steel, K.steel_dark, 0.5);
      s.box('key_swatch', x + 8.0, middle - 3.0, x + w, middle + 3.0,
        value === 'submersible' ? K.pump_body : K.cylinder, SHEET_INK, 0.5);
    }
  }

  Object.assign(C, {
    patternTable: patternTable, lithologyPattern: lithologyPattern,
    mixColours: mixColours, groundColours: groundColours,
    lithologySymbol: lithologySymbol, symbolLabel: symbolLabel, drawnBands: drawnBands,
    pumpKind: pumpKind, isMotorPump: isMotorPump, designSheet: designSheet,
    /* the layout the other figures share with the sheet */
    stackBlocks: sheetStack, fitBlocks: sheetBlocks, holeWall: sheetWall, symbolRuns: sheetRuns,
  });
