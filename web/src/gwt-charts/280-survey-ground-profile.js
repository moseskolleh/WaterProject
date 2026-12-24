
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
