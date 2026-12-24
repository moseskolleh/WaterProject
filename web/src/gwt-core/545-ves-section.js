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
   * interpretation. A contact is the top of a layer, and it is joined to the
   * top of the same layer under the next peg: the same rock, with a
   * resistivity of the same order, in the same order down the column. The
   * contacts were joined by their number, the first with the first and the
   * second with the second, so one thin layer more under one peg joined its
   * laterite to the bedrock of the next. A contact does one of three things:
   *
   * - the top of ground that both soundings found is joined;
   * - ground that only one found, between two that both found, pinches out: its
   *   contacts close half way across;
   * - any other contact is left open. It runs out a little way from its column
   *   and ends in a question mark, because nothing says where it goes.
   *
   * The ground between two columns is filled only where both soundings read
   * the same rock, and no deeper than both of them see it.
   *
   * Every sum is taken in the order the Python takes it, so the two give the
   * same digits. */

  /** Ground of one rock is one layer from peg to peg only where neither has
   * more than this many times the resistivity of the other: a dry weathered
   * rock and a clay are both drawn as saprolite, a hundred times apart. */
  var SAME_GROUND_RATIO = 10.0;

  /** @typedef {{rock: string, weathered: boolean, fractured: boolean}} GroundSymbol */
  /** A place in the gap between two columns, [share, depth]: the share is 0 at
   * the side of the one column and 1 at the side of the next.
   * @typedef {[number, number]} GroundPlace */
  /** _Contact: a contact under one sounding, and what it is known by from peg
   * to peg. `kind` is the rock under it or, inside a rock, whether the
   * resistivity rises there; `rho` is the lowest and the highest resistivity
   * of each ground it is known by.
   * @typedef {{top: number, kind: string, rho: Array<[number, number]>}} GroundContact */
  /** _Body: ground of one kind, however many layers it is, and the contact
   * over it. `foot` is where it ends, or where the sounding stops resolving it.
   * @typedef {GroundContact & {symbol: GroundSymbol|null, foot: number, layers: Rec[]}} GroundBody */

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
   * and a half is half way. One that is `open` is given as far as half way,
   * clear of all the others, and only the first of it is drawn. `fills` are
   * the ground between two neighbours, faintly: its symbol and its `sides`,
   * [share, top, foot]. Both are given only across a gap that may be
   * correlated, and fills only where both soundings are interpreted.
   *
   * `key` is the words of the key: each symbol drawn, from the top of the
   * section down, then the inferred contact, the open one and the ground that
   * is not resolved, where the section has them.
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
    /** @type {Array<{gap: number, line: GroundPlace[], open: boolean}>} */
    var contacts = [];
    /** @type {Rec[]} */
    var fills = [];
    columns.slice(1).forEach(function (next, gap) {
      if (correlate && !correlate[gap]) return;
      var found = betweenColumns(columns[gap], next);
      found.closed.forEach(function (line) { contacts.push({ gap: gap, line: line, open: false }); });
      found.leftOpen.forEach(function (line) { contacts.push({ gap: gap, line: line, open: true }); });
      found.fills.forEach(function (fill) { fills.push(Object.assign({ gap: gap }, fill)); });
    });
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
    if (contacts.some(function (contact) { return !contact.open; })) key.push(phrase('ves.inferred_contact'));
    if (contacts.some(function (contact) { return contact.open; })) key.push(phrase('ves.open_contact'));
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

  /** _between: the contacts between two neighbouring columns, those that are
   * joined or close and those left open, and the ground between them.
   * @param {Rec[]} left
   * @param {Rec[]} right
   * @returns {{closed: GroundPlace[][], leftOpen: GroundPlace[][], fills: Rec[]}}
   */
  function betweenColumns(left, right) {
    var read = !!left[0].symbol && !!right[0].symbol;
    var sides = [sectionBodies(left, read), sectionBodies(right, read)];
    /* as deep as the deeper of the two sees, whatever the figure is drawn to:
     * a sounding elsewhere on the line changes nothing between them */
    var deep = Math.max(sides[0][sides[0].length - 1].foot, sides[1][sides[1].length - 1].foot);
    var pairs = matchedContacts(sides[0], sides[1], deep);
    /** @type {GroundPlace[][]} */
    var closed = [];
    /** @type {Rec[]} */
    var fills = [];
    /* the top of each body that both have, and the foot of the body over it,
     * which is not known where both have other ground between the two */
    /** @type {GroundPlace[][]} */
    var tops = [];
    /** @type {Array<GroundPlace[]|null>} */
    var feet = [];
    pairs.forEach(function (pair, n) {
      var before = n ? pairs[n - 1] : [-1, -1];
      var lower = sides.map(function (bodies, side) { return bodies[pair[side]]; });
      var only = sides.map(function (bodies, side) { return bodies.slice(before[side] + 1, pair[side]); });
      /** @type {GroundPlace[]} */
      var top = [[0, lower[0].top], [1, lower[1].top]];
      /** @type {GroundPlace[]} */
      var foot = [[0, (only[0][0] || lower[0]).top], [1, (only[1][0] || lower[1]).top]];
      if (!only[0].length !== !only[1].length) {
        /* What one of them only found closes on the ground under it, whose top
         * then runs straight from peg to peg; or on the ground over it, where
         * that is thin and would swell to meet it. */
        var side = only[0].length ? 0 : 1, other = lower[1 - side].top;
        var roof = n ? depthAlong(tops[n - 1], 0.5) : 0.0;
        var high = (only[side][0].top + other) / 2, low = (lower[side].top + other) / 2;
        /** @type {GroundPlace} */
        var tip = [0.5, low - roof > 2 * (high - roof) ? high : low];
        top.splice(1, 0, tip);
        foot.splice(1, 0, tip);
        only[side].forEach(function (body) {
          body.layers.forEach(function (layer) { closed.push(lineToTip(side, layer.top_m, tip)); });
          fills.push({ symbol: body.symbol,
            sides: filledSides(lineToTip(side, body.top, tip), lineToTip(side, body.foot, tip)) });
        });
      }
      closed.push(top);
      tops.push(top);
      feet.push(only[0].length && only[1].length ? null : foot);
    });
    pairs.forEach(function (pair, n) {
      var one = sides[0][pair[0]], two = sides[1][pair[1]];
      var inside = [contactsInside(one), contactsInside(two)];
      matchedContacts(inside[0], inside[1], deep).forEach(function (at) {
        closed.push([[0, inside[0][at[0]].top], [1, inside[1][at[1]].top]]);
      });
      /* ground whose foot is not joined goes no deeper than both have it */
      var level = Math.min(one.foot, two.foot);
      fills.push({ symbol: symbolOfBoth(one.symbol, two.symbol),
        sides: filledSides(tops[n], feet[n + 1] || [[0, level], [1, level]]) });
    });
    /** @type {GroundPlace[][]} */
    var known = [[[0, 0.0], [1, 0.0]]];
    known = known.concat(closed, [[[0, deep], [1, deep]]]);
    /** @type {GroundPlace[][]} */
    var leftOpen = [];
    [left, right].forEach(function (layers, side) {
      layers.forEach(function (layer) {
        var met = known.some(function (line) {
          return line.some(function (at) { return at[0] === side && at[1] === layer.top_m; });
        });
        if (layer.resolved && !met) leftOpen.push(openContact(side, layer.top_m, known));
      });
    });
    return {
      closed: closed.map(underGround).filter(function (line) { return line.length; }), leftOpen: leftOpen,
      fills: fills.filter(function (fill) { return read && fill.sides.length; }),
    };
  }

  /** _bodies: the ground a sounding resolves, neighbouring layers of one kind
   * as one. Where nobody `read` a rock into it each layer is ground of its own,
   * known by its resistivity: nothing says that two of them are one rock.
   * @param {Rec[]} layers
   * @param {boolean} read
   * @returns {GroundBody[]}
   */
  function sectionBodies(layers, read) {
    /** @type {GroundBody[]} */
    var bodies = [];
    layers.forEach(function (layer) {
      if (!layer.resolved) return;
      var symbol = read ? layer.symbol : null, rho = layer.rho_ohm_m;
      /** @type {GroundBody} */
      var body = {
        top: layer.top_m, kind: symbol ? (symbol.weathered ? 'weathered ' : '') + symbol.rock : '',
        /* a sounding hardly resolves how resistive bedrock is */
        rho: isBedrockSymbol(symbol) ? [] : [[rho, rho]],
        symbol: symbol, foot: layer.bottom_m, layers: [layer],
      };
      var over = bodies[bodies.length - 1];
      if (over && read && contactsApart(over, body) !== null) {
        over.rho = over.rho.map(function (range) { return [Math.min(range[0], rho), Math.max(range[1], rho)]; });
        over.symbol = symbolOfBoth(over.symbol, symbol);
        over.foot = body.foot;
        over.layers.push(layer);
      } else {
        bodies.push(body);
      }
    });
    return bodies;
  }

  /** _inside: the contacts inside a body, where its resistivity changes.
   * @param {GroundBody} body
   * @returns {GroundContact[]}
   */
  function contactsInside(body) {
    return body.layers.slice(1).map(function (under, k) {
      var above = body.layers[k].rho_ohm_m, below = under.rho_ohm_m;
      return { top: under.top_m, kind: below > above ? 'rise' : 'fall', rho: [[above, above], [below, below]] };
    });
  }

  /** _is_bedrock: whether a symbol is rock that is not weathered.
   * @param {GroundSymbol|null} symbol
   * @returns {boolean}
   */
  function isBedrockSymbol(symbol) {
    if (!symbol || symbol.weathered) return false;
    var rock = symbol.rock;
    return patternTable().classes.basement.some(function (/** @type {string[]} */ row) { return row[0] === rock; });
  }

  /** _of_both: the symbol of two grounds of one kind, fractured where both are.
   * @param {GroundSymbol|null} one
   * @param {GroundSymbol|null} two
   * @returns {GroundSymbol|null}
   */
  function symbolOfBoth(one, two) {
    return one && two ? Object.assign({}, one, { fractured: one.fractured && two.fractured }) : null;
  }

  /** _apart: how far two contacts are from being the same by their
   * resistivities: 0 where these meet, 1 for each that is as many times the
   * other as one ground may be. Null where the two are not the same.
   * @param {GroundContact} one
   * @param {GroundContact} two
   * @returns {number|null}
   */
  function contactsApart(one, two) {
    if (one.kind !== two.kind) return null;
    var apart = 0.0;
    for (var k = 0; k < one.rho.length; k += 1) {
      var times = Math.max(one.rho[k][0] / two.rho[k][1], two.rho[k][0] / one.rho[k][1], 1.0);
      if (times > SAME_GROUND_RATIO) return null;
      apart += (times - 1.0) / (SAME_GROUND_RATIO - 1.0);
    }
    return apart;
  }

  /** _matched: which contacts of two soundings are the same, as pairs of their
   * places. Both lists run from the surface down, and so do the pairs: no two
   * contacts cross. Of all the ways to pair them the one taken pairs the most,
   * and of those the one whose pairs lie nearest in resistivity and in depth,
   * which is measured against `deep`.
   * @param {GroundContact[]} one
   * @param {GroundContact[]} two
   * @param {number} deep
   * @returns {Array<[number, number]>}
   */
  function matchedContacts(one, two, deep) {
    /** @typedef {{count: number, near: number, pairs: Array<[number, number]>}} Matched */
    /** @type {Matched} */
    var none = { count: 0, near: 0.0, pairs: [] };
    var best = [two.map(function () { return none; }).concat(none)];
    one.forEach(function (upper, i) {
      best.push([none]);
      two.forEach(function (lower, j) {
        var found = best[i][j + 1], ways = [best[i + 1][j]], apart = contactsApart(upper, lower);
        if (apart !== null) {
          var way = best[i][j];
          ways.push({ count: way.count + 1,
            near: way.near - (apart + Math.abs(upper.top - lower.top) / deep),
            pairs: way.pairs.concat([[i, j]]) });
        }
        ways.forEach(function (other) {
          if (other.count > found.count || (other.count === found.count && other.near > found.near)) found = other;
        });
        best[i + 1].push(found);
      });
    });
    return best[one.length][two.length].pairs;
  }

  /** _to_tip: the line from the side of a column, at a depth, to where it closes.
   * @param {number} side
   * @param {number} depth
   * @param {GroundPlace} tip
   * @returns {GroundPlace[]}
   */
  function lineToTip(side, depth, tip) {
    return side ? [tip, [1, depth]] : [[0, depth], tip];
  }

  /** _depth_at: how deep a line stands at a share of the gap.
   * @param {GroundPlace[]} line
   * @param {number} share
   * @returns {number}
   */
  function depthAlong(line, share) {
    for (var k = 0; k + 1 < line.length; k += 1) {
      var a = line[k], b = line[k + 1];
      if (a[0] <= share && share < b[0]) return a[1] + (b[1] - a[1]) * (share - a[0]) / (b[0] - a[0]);
    }
    return line[line.length - 1][1];
  }

  /** _filled: the sides of the ground between two lines, [share, top, foot],
   * less what lies where the foot has come up to the top.
   * @param {GroundPlace[]} top
   * @param {GroundPlace[]} foot
   * @returns {Array<[number, number, number]>}
   */
  function filledSides(top, foot) {
    var shares = top.concat(foot).map(function (at) { return at[0]; }).sort(function (a, b) { return a - b; });
    /** @type {Array<[number, number, number]>} */
    var filled = [];
    /** @type {[number, number, number]|null} */
    var last = null;
    shares.forEach(function (share, k) {
      if (k && share === shares[k - 1]) return;
      var over = depthAlong(top, share), under = depthAlong(foot, share);
      if (last && (under > over) !== (last[2] > last[1])) {
        var part = (last[2] - last[1]) / ((last[2] - last[1]) - (under - over));
        var depth = last[1] + (over - last[1]) * part;
        filled.push([last[0] + (share - last[0]) * part, depth, depth]);
      }
      last = [share, over, under];
      if (under > over) filled.push(last);
    });
    return filled;
  }

  /** _open: a contact that nothing joins, from its column to half way. It
   * keeps its place between the lines over and under it, so it crosses
   * neither, and says nothing else of where the contact goes.
   * @param {number} side
   * @param {number} depth
   * @param {GroundPlace[][]} known
   * @returns {GroundPlace[]}
   */
  function openContact(side, depth, known) {
    var here = known.filter(function (line) { return line[0][0] === side || line[line.length - 1][0] === side; })
      .map(function (line) { return [depthAlong(line, side), depthAlong(line, 0.5)]; })
      .sort(function (p, q) { return p[0] - q[0] || p[1] - q[1]; });
    var over = here.filter(function (at) { return at[0] < depth; }).pop() || [0, 0];
    var under = here.filter(function (at) { return at[0] > depth; })[0];
    return lineToTip(side, depth,
      [0.5, over[1] + (under[1] - over[1]) * (depth - over[0]) / (under[0] - over[0])]);
  }

  /** _under_ground: a contact less any stretch along the ground surface, which
   * is none.
   * @param {GroundPlace[]} line
   * @returns {GroundPlace[]}
   */
  function underGround(line) {
    return line.filter(function (at, k) {
      return line.slice(Math.max(k - 1, 0), k + 2).some(function (near) { return near[1] > 0; });
    });
  }

  Object.assign(C, { layerSymbols: layerSymbols, sectionGround: sectionGround });
