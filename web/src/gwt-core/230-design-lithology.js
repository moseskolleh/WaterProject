
  /* ======================================================= lithology classes
   * groundwater/design/lithology.py. One reading of the driller's words,
   * shared by every drawing: the borehole drawing, the browser drawing and
   * the Depth Spine each kept their own table of lithology keywords, so the
   * same log was "clay" on one figure, "clay and saprolite" on another and
   * "fresh basement" on a third for an interval the driller had called
   * slightly weathered granite. A description is matched against the classes
   * in order and the first match wins, except that a fracture zone named
   * with a depth range inside a longer interval ("Light colour granite,
   * fracture zone 49-52 m") is a band of its own: the range is the fracture
   * zone, the rest of the interval is the rock it is in, and the drawing
   * used to hatch the whole five metres.
   *
   * What a description says is not there, and what it mentions only in
   * passing, names no ground: "Fresh granite, no fractures" was drawn as
   * fractured granite and screened, and "Fresh granite, joints filled with
   * clay" was clay. Rock that is named before any clay or sand decides, too:
   * "Sandstone, hard" was sand. The words that say so are the "reading" of
   * data/lithology_patterns.json, which both engines read.
   */
  var LITHOLOGY_RANGE_SOURCE =
    '(\\d+(?:\\.\\d+)?)\\s*(?:-|–|to)\\s*(\\d+(?:\\.\\d+)?)\\s*m\\b';

  /* "fracture zone", "fractured", "fractures": the words that name a
   * fracture. The depths they name are read from the rest of the clause. */
  var FRACTURE_PHRASE_RE = /\bfracture[ds]?\b(?:\s+zones?\b)?/i;

  /* Any depth range written into a description. */
  var ANY_RANGE_RE = new RegExp(LITHOLOGY_RANGE_SOURCE, 'i');

  /* One depth range in a fracture clause: "49-52 m", "49 m to 52 m",
   * "between 49 and 52 m", "49-52 metres", or "49-52" with the unit left
   * off. A range followed by another unit ("2-3 mm", "1-2 per metre") is an
   * aperture or a count, not depths, and is not read. */
  var FRACTURE_NUMBER = '(\\d+(?:\\.\\d+)?)';
  var FRACTURE_METRES = '(?:metres?|meters?|mtrs?|m)\\b';
  var DEPTH_RANGE_SOURCE =
    '(?:between\\s+' + FRACTURE_NUMBER + '\\s*(?:' + FRACTURE_METRES +
    ')?\\s*(?:and|-|to)\\s*' + FRACTURE_NUMBER +
    '|' + FRACTURE_NUMBER + '\\s*(?:' + FRACTURE_METRES + ')?\\s*(?:-|to)\\s*' +
    FRACTURE_NUMBER + ')' +
    '(?:\\s*' + FRACTURE_METRES + ')?' +
    '(?!\\s*(?:mm|cm|%|in\\b|inch|"|ft\\b|feet|per\\b|/|x\\b|\\d|m\\s*/))';

  /* Where a fracture clause ends: a semicolon, a bracket, a line break, a
   * full stop that is not a decimal point, or a comma that does not lead
   * straight on to another range ("fractured zones 49-52 m, 55-56 m" is one
   * clause, "fractured, quartz vein at 52-53 m" is two). */
  var CLAUSE_END_RE = /[;()\n]|\.(?!\d)|,(?!\s*(?:and\s+|&\s*)?\d)/g;

  /* "at" or "from" before the first range belongs to the fracture phrase, so
   * it goes with it when the zone is taken out of the description. */
  var RANGE_LEAD_RE = /\s*\b(?:at|from)\s*$/i;

  /* How far outside the row it is written on a named zone may lie and still
   * be read as a depth. The driller logs "fracture zone 60-62 m" against the
   * 55-60 m row he was drilling when he saw it; a "range" tens of metres from
   * its row is something else (a count, a date), and the row is screened
   * instead. */
  var NAMED_ZONE_REACH_M = 5.0;

  /* In matching order. The patterns are applied to the lowercased
   * description. */
  var LITHOLOGY_CLASSES = [
    ['fracture', 'Fracture zone', '#9FB6CD', 'xx', 'fracture|fissure'],
    ['topsoil', 'Topsoil', '#8B5A2B', '', 'topsoil|top soil'],
    ['laterite', 'Laterite', '#C4703E', '', 'laterit|duricrust'],
    ['saprolite', 'Saprolite', '#D2B48C', '..', 'saprolit|regolith'],
    ['clay', 'Clay', '#B8860B', '--', '\\bclay'],
    ['sand', 'Sand and gravel', '#E8D8A0', '..', '\\bsand|gravel'],
    ['weathered', 'Weathered rock', '#A98F63', '//', 'weather|\\bdecompos'],
    ['sedimentary', 'Sedimentary rock', '#CDBB8C', '..',
      'sandstone|siltstone|mudstone|claystone|\\bshale|limestone|\\bdolomit|sedimentary'],
    ['basement', 'Basement rock', '#A9A9A9', '++',
      'granit|granodiorite|gneiss|migmatite|schist|phyllite|doler|gabbro|diabase|norite' +
      '|basalt|andesite|volcanic|\\blava|\\btuff|quartzite|amphibolite|pegmatite' +
      '|basement|bedrock|\\brock\\b|fresh'],
  ].map(function (row) {
    return { key: row[0], label: row[1], colour: row[2], hatch: row[3],
      pattern: new RegExp(row[4], 'i') };
  });

  var LITHOLOGY_OTHER = { key: 'other', label: 'Other material',
    colour: '#CCCCCC', hatch: '' };

  /* Words that make an interval clayey ground: a seepage in it is cased and
   * grouted off, not screened, whatever the strike column says. */
  var CLAYEY_RE = /\bclay(?!stone)|laterit|topsoil|top soil/i;

  /* A rule of the shared table on how the driller's words are read, as a
   * fresh expression that finds every match. */
  function readingRule(name) { return new RegExp(patternTable().reading[name], 'gi'); }

  /** The words of a description, in lower case, less what they deny
   * (lithology.affirmed). "Fresh granite, no fractures" says "fresh granite".
   * The designer reads what is worth screening from this, and every drawing
   * its symbol.
   * @param {*} description
   * @returns {string}
   */
  function affirmed(description) {
    return String(description || '').toLowerCase().replace(readingRule('denied'), ' ');
  }

  /* What is left once the mentions in passing are out as well: the clay in a
   * joint, the size of the cuttings, a trace of sand. */
  function groundWords(description) {
    return affirmed(description).replace(readingRule('in_passing'), ' ');
  }

  /* Whether the ground is a rock the words name, and not loose ground. The
   * noun that comes first decides: "Granite with clay" is granite and "Clay
   * with granite" is clay. "Clayey" and "sandy" are no nouns, and a boulder
   * of rock in something else is not the ground. */
  function namesRock(text) {
    var whole = text.replace(readingRule('pieces'), ' ');
    var rock = readingRule('rock').exec(whole);
    var loose = readingRule('loose').exec(whole);
    return !!rock && (!loose || rock.index < loose.index);
  }

  /**
   * @param {string} text the words that name the ground
   * @returns {{key: string, label: string, colour: string, hatch: string, pattern?: RegExp}}
   */
  function classOfWords(text) {
    var rock = namesRock(text);
    for (var i = 0; i < LITHOLOGY_CLASSES.length; i++) {
      var klass = LITHOLOGY_CLASSES[i];
      if (rock && (klass.key === 'clay' || klass.key === 'sand')) continue;
      if (klass.pattern.test(text)) return klass;
    }
    return LITHOLOGY_OTHER;
  }

  /** The class of a description as a whole.
   * @param {*} description
   * @returns {{key: string, label: string, colour: string, hatch: string, pattern?: RegExp}}
   */
  function lithologyClass(description) { return classOfWords(groundWords(description)); }

  /** Whether the interval is clayey ground, which clay in a joint is not.
   * @param {*} description
   * @returns {boolean}
   */
  function isClayey(description) { return CLAYEY_RE.test(groundWords(description)); }

  /** Read every depth range a fracture phrase names, to the end of its clause
   * (lithology.read_fractures). Only the first range right after the phrase
   * used to be read, so "fractures at 30-31 m and 33-34 m" left 33-34 m
   * behind plain casing, and "between 49 and 52 m", "49 m to 52 m", "49-52
   * metres", "49-52" and an em dash all read as nothing, which screened the
   * whole logged row. Given the row (top, bottom), a range further than
   * NAMED_ZONE_REACH_M from it is not taken as a depth.
   *
   * Returns { ranges, unread, cuts, text }: the zones read; whether a
   * fracture phrase names depths that could not be read as a zone near the
   * row, so the caller treats the whole logged interval as the target as
   * well; and the spans of the dash-normalised text that name the zones
   * read, for taking them out.
   * @param {*} description
   * @param {number|null} [top]
   * @param {number|null} [bottom]
   */
  function readFractures(description, top, bottom) {
    var text = normaliseDashes(String(description || ''));
    var ranges = [], cuts = [], unread = false;
    /* "no fractures 40-50 m" names none */
    var denied = [];
    text.replace(readingRule('denied'), function (said) {
      var at = arguments[arguments.length - 2];
      denied.push([at, at + said.length]);
      return said;
    });
    var phraseRe = new RegExp(FRACTURE_PHRASE_RE.source, 'gi');
    var phrases = [], m;
    while ((m = phraseRe.exec(text)) !== null) {
      var from = m.index;
      if (denied.some(function (span) { return span[0] <= from && from < span[1]; })) continue;
      phrases.push({ start: from, end: from + m[0].length });
    }
    var hasRow = top !== null && top !== undefined && bottom !== null && bottom !== undefined;
    phrases.forEach(function (phrase, i) {
      var limit = i + 1 < phrases.length ? phrases[i + 1].start : text.length;
      CLAUSE_END_RE.lastIndex = phrase.end;
      var end = CLAUSE_END_RE.exec(text);
      var clauseEnd = end && end.index < limit ? end.index : limit;
      var clause = text.slice(phrase.end, clauseEnd);
      var read = [], match;
      var rangeRe = new RegExp(DEPTH_RANGE_SOURCE, 'gi');
      while ((match = rangeRe.exec(clause)) !== null) {
        var numbers = match.slice(1).filter(function (g) {
          return g !== undefined;
        }).map(Number);
        var low = Math.min.apply(null, numbers), high = Math.max.apply(null, numbers);
        var near = !hasRow || (low >= /** @type {number} */ (top) - NAMED_ZONE_REACH_M &&
          high <= /** @type {number} */ (bottom) + NAMED_ZONE_REACH_M);
        if (high > low && near) {
          ranges.push([low, high]);
          read.push([match.index, match.index + match[0].length]);
        }
      }
      /* whatever digits are left in the clause name something that was not
       * read as a zone */
      var left = '', cursor = 0;
      read.forEach(function (span) { left += clause.slice(cursor, span[0]); cursor = span[1]; });
      left += clause.slice(cursor);
      if (/\d/.test(left)) {
        unread = true;
      } else if (read.length) {
        var start = read[0][0];
        var lead = RANGE_LEAD_RE.exec(clause.slice(0, start));
        if (lead) start = lead.index;
        cuts.push([phrase.start, phrase.end]);
        cuts.push([phrase.end + start, phrase.end + read[read.length - 1][1]]);
      }
    });
    return { ranges: ranges, unread: unread, cuts: cuts, text: text };
  }

  /** Depth ranges a description names as fractured, in metres.
   * @param {*} description
   * @param {number|null} [top]
   * @param {number|null} [bottom]
   * @returns {number[][]}
   */
  function fractureRanges(description, top, bottom) {
    return readFractures(description, top, bottom).ranges;
  }

  /** The description with its named fracture ranges taken out: "Light colour
   * granite, fracture zone 49-52 m" -> "Light colour granite", so the rock
   * around a named zone is classed as what it is. A fracture phrase whose
   * depths could not all be read is left in, so the row it is written on is
   * still classed as fractured.
   * @param {*} description
   * @param {number|null} [top]
   * @param {number|null} [bottom]
   * @returns {string}
   */
  function hostDescription(description, top, bottom) {
    var reading = readFractures(description, top, bottom);
    var kept = '', cursor = 0;
    reading.cuts.forEach(function (cut) {
      kept += reading.text.slice(cursor, cut[0]);
      cursor = cut[1];
    });
    kept += reading.text.slice(cursor);
    return kept.replace(/\s+/g, ' ').replace(/^[ ,;.]+/, '').replace(/[ ,;.]+$/, '');
  }

  /** The class of the rock a row is logged as, once any zone it names is out
   * (lithology.host_class). "Light colour granite, fracture zone 49-52 m" is
   * basement rock with a fracture zone drawn in it as a band of its own; the
   * class of the whole description would call the row a fracture zone.
   * @param {*} description
   * @param {number|null} [top]
   * @param {number|null} [bottom]
   */
  function hostClass(description, top, bottom) {
    return lithologyClass(fractureRanges(description, top, bottom).length
      ? hostDescription(description, top, bottom) : description);
  }

  /* The log cut at its named fracture zones, as lithology._split_bands: calls
   * each(top, bottom, row, inZone) down the hole. */
  function splitBands(intervals, each) {
    var list = Array.isArray(intervals) ? intervals : (intervals ? [intervals] : []);
    var named = [];
    list.forEach(function (iv) {
      fractureRanges(iv.description, Number(iv.top_m), Number(iv.bottom_m))
        .forEach(function (zone) { named.push(zone); });
    });
    named.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    list.slice().sort(function (a, b) { return a.top_m - b.top_m; }).forEach(function (iv) {
      var top = Number(iv.top_m), bottom = Number(iv.bottom_m);
      var cursor = top;
      named.forEach(function (zone) {
        var t = Math.max(zone[0], top), b = Math.min(zone[1], bottom);
        if (b <= Math.max(t, cursor)) return;
        if (t > cursor) each(cursor, t, iv, false);
        each(Math.max(t, cursor), b, iv, true);
        cursor = b;
      });
      if (cursor < bottom) each(cursor, bottom, iv, false);
    });
  }

  /** The log split into bands, each with its class. A fracture zone named
   * with its depths is a band of its own wherever those depths fall, which
   * is not always the row it was written on: the driller logs "fracture zone
   * 60-62 m" against the 55-60 m interval he was drilling when he saw it.
   * The rest of every interval is the rock the description names once the
   * zone is taken out of it. Pass one interval to band it alone (the named
   * zones of the others are then unknown).
   * @param {Rec[]|Rec|null} intervals a log's intervals, or one interval
   */
  function lithologyBands(intervals) {
    var fracture = lithologyClass('fracture');
    var bands = [];
    splitBands(intervals, function (top, bottom, iv, zone) {
      /* the host rock: the description without the zone it names, so
       * "Light colour granite, fracture zone 49-52 m" is granite here */
      var klass = zone ? fracture
        : hostClass(iv.description, Number(iv.top_m), Number(iv.bottom_m));
      bands.push({ top_m: top, bottom_m: bottom, key: klass.key, label: klass.label,
        colour: klass.colour, hatch: klass.hatch });
    });
    return bands;
  }

  /* ----------------------------------------------------- the drawn symbol
   * What a drawing fills a stretch of ground with: a rock, which is a
   * pattern of data/lithology_patterns.json, and the two states that are
   * laid over it, so weathered granite reads as granite that is weathered
   * and a fracture zone keeps the rock it is in. */

  /* Every form of the words that name a fracture, for reading the rock
   * around them. */
  var FRACTURE_WORDS_RE = /\b(?:fractur|fissur)\w*/g;

  /* The classes whose ground is rock, which can be weathered or not. Soil,
   * laterite and saprolite are what weathering has already made of it. */
  var ROCK_CLASSES = ['weathered', 'sedimentary', 'basement', 'other'];

  /** The symbol of a description: a finer reading of its class
   * (lithology.lithology_symbol). The class puts granite, gneiss and dolerite
   * together as basement rock, which is right for a design and wrong for a
   * drawing, where each has a symbol of its own. The rock is one the words
   * name; where they name none, "basement rock" or "other material" is
   * drawn, never a guess.
   * @param {*} description
   * @returns {{rock: string, weathered: boolean, fractured: boolean}}
   */
  function lithologySymbol(description) {
    var table = patternTable();
    var text = groundWords(description);
    var fractured = classOfWords(text).key === 'fracture';
    if (fractured) text = text.replace(FRACTURE_WORDS_RE, ' ');
    var klass = classOfWords(text);
    /* the names that decide it, then the symbols of its class, whose last
     * one matches anything */
    var rock = table.named.concat(table.classes[klass.key]).filter(function (row) {
      return new RegExp(row[1]).test(text);
    })[0][0];
    var weathered = ROCK_CLASSES.indexOf(klass.key) >= 0 && rock !== 'other' &&
      new RegExp(table.weathered).test(text.replace(new RegExp(table.not_weathered, 'g'), ' '));
    return { rock: rock, weathered: weathered, fractured: fractured };
  }

  /** The symbol in words, for a key or a caption.
   * @param {{rock: string, weathered: boolean, fractured: boolean}} symbol
   * @returns {string}
   */
  function symbolLabel(symbol) {
    var states = [];
    if (symbol.weathered) states.push('weathered');
    if (symbol.fractured) states.push('fractured');
    var name = lithologyPattern(symbol.rock).label;
    if (symbol.rock === 'basement' && symbol.weathered) {
      /* the words were "weathered rock" and named no rock */
      name = lithologyPattern('weathered').label;
      states.shift();
    }
    return states.length ? name + ', ' + states.join(' and ') : name;
  }

  /** The bands of lithologyBands, with the symbol each is drawn in
   * (lithology.drawn_bands). A named fracture zone is the rock it lies in
   * with fractures across it. Neighbouring bands with one symbol are joined,
   * so a rock logged over six rows is one body of rock on the drawing.
   * @param {Rec[]|Rec|null} intervals a log's intervals, or one interval
   * @returns {Array<{top_m: number, bottom_m: number,
   *   symbol: {rock: string, weathered: boolean, fractured: boolean}}>}
   */
  function drawnBands(intervals) {
    var bands = [];
    splitBands(intervals, function (top, bottom, iv, zone) {
      var named = fractureRanges(iv.description, Number(iv.top_m), Number(iv.bottom_m)).length;
      var symbol = lithologySymbol(named
        ? hostDescription(iv.description, Number(iv.top_m), Number(iv.bottom_m)) : iv.description);
      if (zone) symbol.fractured = true;
      var last = bands[bands.length - 1];
      if (last && Math.abs(last.bottom_m - top) < 1e-9 && last.symbol.rock === symbol.rock &&
          last.symbol.weathered === symbol.weathered && last.symbol.fractured === symbol.fractured) {
        last.bottom_m = bottom;
      } else {
        bands.push({ top_m: top, bottom_m: bottom, symbol: symbol });
      }
    });
    return bands;
  }

  /* What the drag bit cuts, and what the hammer has to break. A description
   * is read with its fracture words out, so "Weathered granite, fractured" is
   * the rock it names and "Fracture zone" on its own is rock too: a fracture
   * is a break in rock. */
  var LOOSE_KEYS = ['topsoil', 'laterite', 'saprolite', 'clay', 'sand'];
  var ROCK_KEYS = ['weathered', 'sedimentary', 'basement'];

  /* Rock so far gone to soil that the drag bit still cuts it. */
  var SOFT_ROCK_RE = new RegExp('\\b(?:highly|completely|strongly|deeply|heavily|extremely|very)[\\s-]+' +
    '(?:weathered|decomposed)|\\bdecomposed\\b');

  /* Weathered rock the drag bit does not cut: hardly touched, or hard still. */
  var HARD_ROCK_RE = new RegExp('\\b(?:slightly|moderately|partly|partially|faintly|less)[\\s-]+' +
    '(?:weathered|decomposed)\\b|\\b(?:fresh|unweathered|hard|massive)\\b');

  /* Loose ground that has no class of its own. */
  var OTHER_LOOSE_RE = /\b(?:silts?|silty|peat|alluvi\w*|colluvi\w*)\b/;

  /* How thick a body of rock over loose ground may be and still be a
   * boulder. */
  var BOULDER_MAX_M = 5.0;

  /** ``loose``, ``rock`` or ``unknown``: how a logged row is drilled.
   * @param {Rec} iv
   * @returns {string}
   */
  function drilledGround(iv) {
    var text = groundWords(hostDescription(iv.description, Number(iv.top_m), Number(iv.bottom_m)));
    var key = classOfWords(text.replace(FRACTURE_WORDS_RE, ' ')).key;
    if (LOOSE_KEYS.indexOf(key) >= 0) return 'loose';
    if (ROCK_KEYS.indexOf(key) >= 0) {
      return SOFT_ROCK_RE.test(text) || (key === 'weathered' && !HARD_ROCK_RE.test(text)) ? 'loose' : 'rock';
    }
    if (affirmed(iv.description).search(FRACTURE_WORDS_RE) >= 0) return 'rock';
    return OTHER_LOOSE_RE.test(text) ? 'loose' : 'unknown';
  }

  /** How deep the loose ground goes, and whether the log reaches rock
   * (lithology.overburden_thickness_m). The hammer takes over at the first
   * rock that is fresh, or no more than slightly or moderately weathered; a
   * body of rock no thicker than BOULDER_MAX_M with loose ground under it is
   * a boulder and is passed over, and a fractured zone under the rock is a
   * zone in it, however soft. Null when the log's words do not say.
   * @param {Rec[]} intervals a log's intervals
   * @returns {{depth: number, reachesRock: boolean}|null}
   */
  function overburdenThicknessM(intervals) {
    var rows = (intervals || []).slice().sort(function (a, b) { return a.top_m - b.top_m; });
    var kinds = rows.map(drilledGround);
    var top = 0;
    for (var i = 0; i < rows.length; i++) {
      if (kinds[i] !== 'rock') continue;
      /* the body of rock this row belongs to, which a log kept metre by metre
       * writes over several rows */
      if (kinds[i - 1] !== 'rock') top = Number(rows[i].top_m);
      if (kinds[i + 1] === 'rock') continue;
      var boulder = kinds[i + 1] === 'loose' &&
        Number(rows[i].bottom_m) - top <= BOULDER_MAX_M + 1e-9 &&
        affirmed(rows[i + 1].description).search(FRACTURE_WORDS_RE) < 0;
      if (!boulder) return { depth: top, reachesRock: true };
    }
    if (rows.length && kinds[rows.length - 1] === 'loose') {
      return { depth: Number(rows[rows.length - 1].bottom_m), reachesRock: false };
    }
    return null;
  }
