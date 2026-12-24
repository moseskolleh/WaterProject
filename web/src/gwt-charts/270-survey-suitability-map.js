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
