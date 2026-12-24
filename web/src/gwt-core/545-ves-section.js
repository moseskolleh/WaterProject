

  /* ============================================================= ves section
   * groundwater/ves/section.py: what a section through several soundings
   * shows of the ground, apart from how it is drawn.
   *
   * Each sounding is a column of its own layers. It is ground down to the
   * depth that sounding resolves and no deeper: the longest sounding of a line
   * used to set the depth of every column, and a 40 m spread was drawn as 50 m
   * of weathered rock.
   *
   * Between two soundings nothing was measured, so what is drawn there is an
   * interpretation, and it follows one rule. A contact runs from one column to
   * the next only where it parts the same two grounds under both. The
   * boundaries were joined by their number, the first with the first and the
   * second with the second, so one thin layer more under one peg joined its
   * laterite to the bedrock of the next. The bodies of ground under the two
   * pegs are now matched, from the surface down and from the bedrock up, and a
   * body found under one of them only pinches out or ends half way.
   *
   * Every sum is taken in the order the Python takes it, so the two give the
   * same digits. */

  /** @typedef {{rock: string, weathered: boolean, fractured: boolean}} GroundSymbol */
  /** @typedef {[number, boolean]} GroundChange  a boundary: how deep, and whether the resistivity rises */
  /** Ground of one symbol under one sounding, however many layers it is.
   * `foot` is where it ends, or where the sounding stops resolving it, `found`
   * is false for bedrock that lies deeper than this sounding resolves, and
   * `changes` are the boundaries inside it.
   * @typedef {{symbol: GroundSymbol, top: number, foot: number, found: boolean,
   *   changes: GroundChange[]}} GroundBody */
  /** @typedef {[number, number]} BodyPair  the places of two bodies in the two columns */

  /** layer_symbols: the symbol of each layer, read from the words it is
   * interpreted as. Null where there is no interpretation of this model: a
   * resistivity on its own names no rock, so such a sounding is drawn in the
   * colours of its resistivity, never filled with a rock nobody read into it.
   * @param {LayeredModel|null} model
   * @param {Interpretation|Rec|null} [interpretation]
   * @returns {GroundSymbol[]|null}
   */
  function layerSymbols(model, interpretation) {
    var layers = (interpretation && interpretation.layers) || [];
    if (!model || !layers.length || layers.length !== model.resistivities.length) return null;
    return layers.map(function (/** @type {Rec} */ layer) { return lithologySymbol(layer.unit); });
  }

  /** resolved_depth_m: how deep a figure drawn to `depthMax` may show ground
   * under a sounding: to its own depth of investigation, or to the foot of the
   * figure where that comes first or where nobody worked it out.
   * @param {Interpretation|Rec|null|undefined} interpretation
   * @param {number} depthMax
   * @returns {number}
   */
  function resolvedDepth(interpretation, depthMax) {
    var reach = Number((interpretation && interpretation.investigation_depth_m) || 0.0);
    return reach > 0 ? Math.min(reach, depthMax) : depthMax;
  }

  /** section_ground: what a section shows of the ground, apart from how it is
   * drawn.
   *
   * `columns` are, for each sounding, its layers down to `depthMax`: their
   * depths, the resistivity and the number written for it, the symbol of the
   * words the layer is interpreted as (null without an interpretation),
   * whether the sounding `resolved` it, and whether the ground `continues`
   * below what is drawn of it, so that the end of it is not its foot. A layer
   * is drawn to the depth its own sounding resolves. One that starts below
   * that was fitted and not seen: it keeps its number and has no symbol.
   * `resolved_m` is that depth, for each column.
   *
   * `contacts` are the contacts between two neighbours, each a `line` of
   * [share, depth]: 0 is the side of the one column, 1 the side of the next
   * and a half is half way. One that runs from 0 to 1 parts the same two
   * grounds under both soundings; every other one stops half way. `fills` are
   * the ground between two neighbours, faintly, in the order it is laid: its
   * symbol and its `sides`, [share, top, foot]. One that lies `over` the one
   * before it is a lens in it. Both are given only across a gap that may be
   * correlated, and the ground only where both soundings are interpreted.
   *
   * `key` is the words of the key: each symbol drawn, from the top of the
   * section down, then the inferred contact, then the ground not resolved.
   * @param {LayeredModel[]} models
   * @param {number} depthMax
   * @param {Array<Interpretation|Rec|null>|null} [interpretations]
   * @param {boolean[]|null} [correlate] one flag for each gap, all true by default
   */
  function sectionGround(models, depthMax, interpretations, correlate) {
    var read = models.map(function (model, k) { return (interpretations && interpretations[k]) || null; });
    var resolved = read.map(function (interpretation) { return resolvedDepth(interpretation, depthMax); });
    var columns = models.map(function (model, k) {
      return sectionColumn(model, read[k], depthMax, resolved[k]);
    });
    /** @type {Rec[]} */
    var contacts = [];
    /** @type {Rec[]} */
    var fills = [];
    for (var a = 0; a + 1 < models.length; a += 1) {
      if (correlate && !correlate[a]) continue;
      var gap = a, found = betweenColumns(columns[a], columns[a + 1], [resolved[a], resolved[a + 1]]);
      found.lines.forEach(function (line) { contacts.push({ gap: gap, line: line }); });
      found.fills.forEach(function (fill) { fills.push(Object.assign({ gap: gap }, fill)); });
    }
    /** @type {Rec[]} */
    var drawn = [];
    columns.forEach(function (layers) {
      layers.forEach(function (layer) {
        if (layer.symbol) drawn.push({ top: layer.top_m, order: drawn.length, symbol: layer.symbol });
      });
    });
    /** @type {string[]} */
    var key = [];
    drawn.sort(function (p, q) { return p.top - q.top || p.order - q.order; }).forEach(function (one) {
      var label = symbolLabel(one.symbol);
      if (key.indexOf(label) < 0) key.push(label);
    });
    if (contacts.length) key.push(phrase('ves.inferred_contact'));
    if (resolved.some(function (floor) { return floor < depthMax; })) key.push(phrase('ves.not_resolved'));
    return { columns: columns, resolved_m: resolved, contacts: contacts, fills: fills, key: key };
  }

  /** _column: the layers of one sounding, down to the foot of the figure.
   * @param {LayeredModel} model
   * @param {Interpretation|Rec|null} interpretation
   * @param {number} depthMax
   * @param {number} resolved
   * @returns {Rec[]}
   */
  function sectionColumn(model, interpretation, depthMax, resolved) {
    var tops = model.depths_top.map(Number), symbols = layerSymbols(model, interpretation);
    /** @type {Rec[]} */
    var layers = [];
    model.resistivities.forEach(function (/** @type {number} */ rho, /** @type {number} */ k) {
      if (k && tops[k] >= depthMax) return;
      var seen = tops[k] < resolved, floor = seen ? resolved : depthMax;
      var foot = k + 1 < tops.length ? tops[k + 1] : floor;
      layers.push({
        top_m: tops[k], bottom_m: Math.min(foot, floor), rho_ohm_m: Number(rho), text: fmtNum(rho, 4),
        symbol: symbols && seen ? symbols[k] : null, resolved: seen, continues: foot >= floor,
      });
    });
    return layers;
  }

  /** @param {GroundSymbol} a
   * @param {GroundSymbol} b */
  function sameSymbol(a, b) {
    return a.rock === b.rock && a.weathered === b.weathered && a.fractured === b.fractured;
  }

  /** _alike: whether two bodies are one kind of ground. Fractures do not make
   * another.
   * @param {GroundBody} one
   * @param {GroundBody} two */
  function alikeBodies(one, two) {
    return one.symbol.rock === two.symbol.rock && one.symbol.weathered === two.symbol.weathered;
  }

  /** _is_bedrock: whether a symbol is rock that is not weathered.
   * @param {GroundSymbol} symbol
   * @returns {boolean} */
  function isBedrockSymbol(symbol) {
    return !symbol.weathered && patternTable().classes.basement.some(function (/** @type {string[]} */ row) {
      return row[0] === symbol.rock;
    });
  }

  /** _changes: the boundaries a sounding resolves: how deep, and whether the
   * resistivity rises across them.
   * @param {Rec[]} layers
   * @returns {GroundChange[]} */
  function sectionChanges(layers) {
    /** @type {GroundChange[]} */
    var changes = [];
    layers.forEach(function (layer, k) {
      if (k && layer.resolved) changes.push([layer.top_m, layer.rho_ohm_m > layers[k - 1].rho_ohm_m]);
    });
    return changes;
  }

  /** _bodies: the ground a sounding resolves, neighbouring layers of one
   * ground as one.
   * @param {Rec[]} layers
   * @returns {GroundBody[]} */
  function sectionBodies(layers) {
    /** @type {GroundBody[]} */
    var bodies = [];
    var changes = sectionChanges(layers);
    layers.forEach(function (layer, k) {
      if (!layer.resolved) return;
      var last = bodies[bodies.length - 1];
      if (last && sameSymbol(last.symbol, layer.symbol)) {
        last.foot = layer.bottom_m;
        last.changes.push(changes[k - 1]);
      } else {
        bodies.push({ symbol: layer.symbol, top: layer.top_m, foot: layer.bottom_m, found: true, changes: [] });
      }
    });
    return bodies;
  }

  /** _between: the contacts and the ground between two neighbouring columns.
   * @param {Rec[]} left
   * @param {Rec[]} right
   * @param {number[]} floors how deep the two soundings resolve
   * @returns {{lines: number[][][], fills: Rec[]}}
   */
  function betweenColumns(left, right, floors) {
    if (!left[0].symbol || !right[0].symbol) {
      /* nobody read any ground here: the boundaries are known by the way the
       * resistivity changes across them, and what lies between them is not */
      return { lines: matchedChanges(sectionChanges(left), sectionChanges(right)), fills: [] };
    }
    var sides = [sectionBodies(left), sectionBodies(right)];
    var rock = sides.map(function (bodies) { return isBedrockSymbol(bodies[bodies.length - 1].symbol); });
    if (rock[0] !== rock[1]) {
      /* the bedrock one sounding found lies deeper than the other resolves */
      var near = sides[rock[0] ? 0 : 1], bedrock = near[near.length - 1];
      var deep = Math.max(bedrock.top, floors[rock[0] ? 1 : 0]);
      sides[rock[0] ? 1 : 0].push({ symbol: bedrock.symbol, top: deep, foot: deep, found: false, changes: [] });
    }
    /** @type {BodyPair} */
    var ends = [sides[0].length, sides[1].length];
    var tops = sides.map(function (bodies, side) {
      return bodies.map(function (body) { return body.top; }).concat([floors[side]]);
    });
    var pairs = joinedBodies(sides, tops, ends);
    /** @type {number[][][]} */
    var lines = [];
    /** @type {Rec[]} */
    var fills = [];
    if (!pairs.some(function (pair) { return sides[0][pair[0]].found && sides[1][pair[1]].found; })) {
      return { lines: lines, fills: fills };
    }
    /* where every contact stands half way across; the last of each side is the
     * foot of what is drawn */
    /** @type {number[][]} */
    var middle = [[], []];

    /** One body of one side, from its column to half way.
     * @param {number} side
     * @param {number} k
     * @returns {Rec} */
    function half(side, k) {
      var body = sides[side][k];
      var at = [[side, body.top, body.foot], [0.5, middle[side][k], middle[side][k + 1]]];
      return { symbol: body.symbol, sides: side ? at.reverse() : at, over: false };
    }

    /** @type {BodyPair} */
    var surface = [-1, -1];
    var steps = [surface].concat(pairs).map(function (before, k) {
      return { before: before, after: k < pairs.length ? pairs[k] : ends };
    });
    steps.forEach(function (step) {
      halfWayDepths(sides, tops, ends, step.before, step.after).forEach(function (levels, side) {
        levels.forEach(function (level, k) { middle[side][step.before[side] + 1 + k] = level; });
      });
    });
    steps.forEach(function (step) {
      var last = step.after === ends;
      var spans = [0, 1].map(function (side) {
        var span = [];
        for (var k = step.before[side] + 1; k <= step.after[side]; k += 1) span.push(k);
        return span;
      });
      /* the ground surface, the depth a sounding resolves and bedrock it did
       * not find are no contacts */
      var drawn = spans.map(function (span, side) {
        return span.filter(function (k) { return k > 0 && k < ends[side] && sides[side][k].found; });
      });
      if (spans[0].length === 1 && spans[1].length === 1 && drawn[0].length && drawn[1].length) {
        lines.push([[0, tops[0][drawn[0][0]]], [1, tops[1][drawn[1][0]]]]);
      } else {
        drawn[0].forEach(function (k) { lines.push([[0, tops[0][k]], [0.5, middle[0][k]]]); });
        drawn[1].forEach(function (k) { lines.push([[0.5, middle[1][k]], [1, tops[1][k]]]); });
      }
      if (Math.min(spans[0].length, spans[1].length) > 1) {
        /* different ground under each peg, which meets half way */
        lines.push([[0.5, middle[0][spans[0][0]]], [0.5, middle[0][spans[0][spans[0].length - 1]]]]);
      }
      if (spans[0].length && spans[1].length) {
        /* the ground of one peg only. The last of a column has no known foot,
         * and is drawn only where other ground meets it half way */
        spans.forEach(function (span, side) {
          var shut = !last || spans[1 - side].length > 1;
          span.slice(0, shut ? -1 : -2).forEach(function (k) { fills.push(half(side, k)); });
        });
      }
      if (last) return;
      var one = sides[0][step.after[0]], two = sides[1][step.after[1]];
      if (one.found && two.found && pairs.filter(function (pair) {
        return pair[0] === step.after[0] || pair[1] === step.after[1];
      }).length === 1) {
        lines = lines.concat(matchedChanges(one.changes, two.changes));
      }
    });
    bodyRuns(pairs).forEach(function (run) { fills = fills.concat(joinedGround(sides, run[0], run[1], half)); });
    return { lines: lines, fills: fills };
  }

  /** _joined_bodies: which bodies of two neighbouring soundings are one body,
   * from the surface down: pairs of their places in the two columns.
   *
   * The order of the ground is kept, so no two contacts cross. A body may be
   * paired with two of the other side: what lies between those two is a lens
   * in it. Of all the ways to pair them the one taken joins the most bodies,
   * then the most that are wholly alike, then does so in the fewest pairs,
   * then with the least change of depth.
   * @param {GroundBody[][]} sides
   * @param {number[][]} tops
   * @param {BodyPair} ends
   * @returns {BodyPair[]}
   */
  function joinedBodies(sides, tops, ends) {
    /** @typedef {{score: number[], way: BodyPair[]}} BestWay */
    /** @type {Record<string, BestWay>} */
    var best = {};

    /** The best way down to a pair, or past the last one.
     * @param {BodyPair} pair
     * @param {boolean} same
     * @returns {BestWay|null} */
    function reached(pair, same) {
      var joins = pair !== ends;
      /** @type {BestWay[]} */
      var ways = joins ? [{ score: [0, 0, 0, 0.0], way: [] }] : [];
      for (var p = 0; p < Math.min(pair[0] + 1, ends[0]); p += 1) {
        for (var q = 0; q < Math.min(pair[1] + 1, ends[1]); q += 1) {
          if ((p !== pair[0] || q !== pair[1]) && best[p + ',' + q]) ways.push(best[p + ',' + q]);
        }
      }
      /** @type {BestWay|null} */
      var found = null;
      ways.forEach(function (one) {
        /** @type {BodyPair} */
        var before = one.way.length ? one.way[one.way.length - 1] : [-1, -1];
        var more = joins ? (before[0] < pair[0] ? 1 : 0) + (before[1] < pair[1] ? 1 : 0) : 0;
        var total = [one.score[0] + more, one.score[1] + (same ? 1 : 0), one.score[2] - (joins ? 1 : 0),
          one.score[3] - changeOfDepth(sides, tops, ends, before, pair)];
        if (!found || betterScore(total, found.score)) {
          found = { score: total, way: joins ? one.way.concat([pair]) : one.way };
        }
      });
      return found;
    }

    sides[0].forEach(function (upper, i) {
      sides[1].forEach(function (lower, j) {
        if (!alikeBodies(upper, lower)) return;
        var way = reached([i, j], sameSymbol(upper.symbol, lower.symbol));
        if (way) best[i + ',' + j] = way;
      });
    });
    var whole = reached(ends, false);
    return whole ? whole.way : [];
  }

  /** Whether one score is over another, the first number that differs deciding.
   * @param {number[]} one
   * @param {number[]} two
   * @returns {boolean} */
  function betterScore(one, two) {
    for (var n = 0; n < one.length; n += 1) {
      if (one[n] !== two[n]) return one[n] > two[n];
    }
    return false;
  }

  /** _half_way: how deep the contacts between two joined pairs stand half way
   * across, for each side.
   *
   * `before` and `after` are the pairs, [-1, -1] for the ground surface and
   * `ends` for the foot of what the soundings resolve. The contacts are the
   * tops of the bodies below `before`, down to that of `after`.
   * @param {GroundBody[][]} sides
   * @param {number[][]} tops
   * @param {BodyPair} ends
   * @param {BodyPair} before
   * @param {BodyPair} after
   * @returns {number[][]}
   */
  function halfWayDepths(sides, tops, ends, before, after) {
    var spans = tops.map(function (depths, side) { return depths.slice(before[side] + 1, after[side] + 1); });
    var left = spans[0], right = spans[1];
    /** @param {number} level */
    function all(level) {
      return spans.map(function (span) { return span.map(function () { return level; }); });
    }
    if (!left.length || !right.length) {
      /* one body on the one side, two parts of it on the other: what is
       * between them is a lens, which ends inside the body */
      var lens = left.length ? left : right, body = left.length ? sides[1][before[1]] : sides[0][before[0]];
      var centre = (lens[0] + lens[lens.length - 1]) / 2;
      return all((Math.min(Math.max(centre, body.top), body.foot) + centre) / 2);
    }
    var first = (left[0] + right[0]) / 2, last = (left[left.length - 1] + right[right.length - 1]) / 2;
    if (left.length > 1 && right.length > 1) {
      /* other ground under each: it meets half way, between the contact over
       * it and the one under it */
      return spans.map(function (span) {
        var thick = span[span.length - 1] - span[0];
        return span.map(function (z) { return first + (last - first) * (thick > 0 ? (z - span[0]) / thick : 0.0); });
      });
    }
    if (left.length === 1 && right.length === 1) return [[first], [first]];
    var side = left.length === 1 ? 0 : 1, several = spans[1 - side];
    if (after[side] === ends[side] || !sides[side][after[side]].found) {
      /* the other sounding found nothing under the body they share, as deep as
       * it resolves. What this one found there lies deeper under the other, or
       * where the other could not see it */
      var floor = tops[side][tops[side].length - 1];
      var levels = several.map(function (z) { return (z + Math.max(z, floor)) / 2; });
      return side === 0 ? [[levels[0]], levels] : [levels, [levels[0]]];
    }
    /* ground under one peg only pinches out: against the surface, on the
     * bedrock, or between the two bodies it lies between */
    if (before[0] < 0) return all(first);
    if (isBedrockSymbol(sides[0][after[0]].symbol)) return all(last);
    return all((spans[side][0] + (several[0] + several[several.length - 1]) / 2) / 2);
  }

  /** _change_of_depth: how far the contacts between two joined pairs rise and
   * fall, in all.
   * @param {GroundBody[][]} sides
   * @param {number[][]} tops
   * @param {BodyPair} ends
   * @param {BodyPair} before
   * @param {BodyPair} after
   * @returns {number}
   */
  function changeOfDepth(sides, tops, ends, before, after) {
    var halves = halfWayDepths(sides, tops, ends, before, after), change = 0.0;
    halves.forEach(function (levels, side) {
      levels.forEach(function (level, k) { change += Math.abs(tops[side][before[side] + 1 + k] - level); });
    });
    if (Math.min(halves[0].length, halves[1].length) > 1) change += halves[0][halves[0].length - 1] - halves[0][0];
    return change;
  }

  /** _runs: the first and the last pair of each body that is joined in several
   * pairs.
   * @param {BodyPair[]} pairs
   * @returns {BodyPair[][]}
   */
  function bodyRuns(pairs) {
    /** @type {BodyPair[][]} */
    var runs = [];
    pairs.forEach(function (pair) {
      var run = runs[runs.length - 1];
      if (run && (pair[0] === run[1][0] || pair[1] === run[1][1])) run[1] = pair;
      else runs.push([pair, pair]);
    });
    return runs;
  }

  /** _joined_ground: the ground of one joined body, from the one column to the
   * next. Laid as one where both sides have it alike, with the lenses in it
   * over it; else, as where it is fractured under one peg only, each side to
   * half way. Bedrock under one peg only is not laid: it does not end half
   * way.
   * @param {GroundBody[][]} sides
   * @param {BodyPair} first
   * @param {BodyPair} last
   * @param {function(number, number): Rec} half
   * @returns {Rec[]}
   */
  function joinedGround(sides, first, last, half) {
    var parts = sides.map(function (bodies, side) { return bodies.slice(first[side], last[side] + 1); });
    if (parts.some(function (bodies) { return bodies.some(function (body) { return !body.found; }); })) return [];
    /** @type {GroundSymbol|null} */
    var whole = null;
    parts[0].forEach(function (body) {
      if (!whole && parts[1].some(function (other) { return sameSymbol(body.symbol, other.symbol); })) {
        whole = body.symbol;
      }
    });
    /** @type {Rec[]} */
    var laid = [];
    if (whole) {
      var top = half(0, first[0]).sides, foot = half(0, last[0]).sides;
      var over = half(1, first[1]).sides, under = half(1, last[1]).sides;
      var across = [[0, top[0][1], foot[0][2]], [0.5, top[1][1], foot[1][2]], [1, over[1][1], under[1][2]]];
      if ([1, 2].every(function (n) {
        return Math.abs(across[1][n] - (across[0][n] + across[2][n]) / 2) <= 1e-9 * Math.max(1.0, across[1][n]);
      })) across.splice(1, 1);
      laid.push({ symbol: whole, sides: across, over: false });
    }
    parts.forEach(function (bodies, side) {
      bodies.forEach(function (body, k) {
        if (whole && sameSymbol(body.symbol, whole)) return;
        laid.push(Object.assign(half(side, first[side] + k), { over: !!whole }));
      });
    });
    return laid;
  }

  /** _matched_changes: the boundaries inside one ground, or in ground nobody
   * has read, that are joined: in their order, a rise of the resistivity with
   * a rise and a fall with a fall, as many as there are and then the nearest
   * in depth.
   * @param {GroundChange[]} left
   * @param {GroundChange[]} right
   * @returns {number[][][]}
   */
  function matchedChanges(left, right) {
    /** @typedef {{count: number, change: number, lines: number[][][]}} Matched */
    /** @type {Matched[][]} */
    var best = [];
    for (var n = 0; n <= left.length; n += 1) {
      best.push([{ count: 0, change: 0.0, lines: [] }]);
      for (var m = 0; m < right.length; m += 1) best[n].push(best[n][0]);
    }
    left.forEach(function (one, i) {
      right.forEach(function (two, j) {
        var found = best[i][j + 1], ways = [best[i + 1][j]];
        if (one[1] === two[1]) {
          var way = best[i][j];
          ways.push({ count: way.count + 1, change: way.change + Math.abs(one[0] - two[0]),
            lines: way.lines.concat([[[0, one[0]], [1, two[0]]]]) });
        }
        ways.forEach(function (other) {
          if (other.count > found.count || (other.count === found.count && other.change < found.change)) found = other;
        });
        best[i + 1][j + 1] = found;
      });
    });
    return best[left.length][right.length].lines;
  }

  Object.assign(C, { layerSymbols: layerSymbols, sectionGround: sectionGround });

