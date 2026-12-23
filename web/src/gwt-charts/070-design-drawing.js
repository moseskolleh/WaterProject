
  /* =================================================== borehole design drawing */

  /* The class of a description and its colour, from the engine's table
   * (groundwater/design/lithology.py, C.lithologyClass): this file kept a
   * second one, and the same interval was "clay and saprolite" on the
   * drawing, "saprolite" in the report and "fresh basement" on the Depth
   * Spine. */
  function lithologyColour(description) {
    return C.lithologyClass(description).colour;
  }

  /* The borehole design sheet: the formation as the driller logged it, in
   * the usual geological symbols, the hole cut through it at the same depths
   * with the casing string, the annulus and the pump in it, the headworks on
   * the ground above, and a key of what is drawn.
   *
   * Where everything goes is worked out by the engine (C.designSheet, which
   * is groundwater/design/sheet.py step for step), as a list of shapes in
   * points. This only paints them, so the drawing on the page and the one in
   * the report are the same drawing. It is painted on paper, light in both
   * themes, as a drawing is printed.
   *
   * options: width (of the viewBox), title, header_pairs, pump_type,
   * pumping_level_m.
   */
  function boreholeDesign(design, log, options) {
    var opts = options || {};
    var p = paperPalette();
    var sheet = C.designSheet(design, log, {
      title: opts.title, header_pairs: opts.header_pairs, pump_type: opts.pump_type,
      pumping_level_m: opts.pumping_level_m, accent: p.accent,
    });
    var width = opts.width || 860;
    var scale = width / sheet.width;
    var height = Math.round(sheet.height * scale);
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + width + ' ' + height, width: '100%', xmlns: NS, 'font-family': FONT,
      class: SHEET_CLASS, role: 'img',
      'aria-label': (opts.title || (design.as_built ? 'As-built borehole record' : 'Borehole design')) + ': ' +
        C.formatG(design.total_depth_m) + ' m hole, ' + (design.screens || []).map(function (screen) {
        return 'screen ' + C.formatG(screen.top_m) + ' to ' + C.formatG(screen.bottom_m) + ' m';
      }).join(', '),
    });
    var defs = svgEl('defs');
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', { width: width, height: height, fill: '#FFFFFF' }));
    var page = svgEl('g', { transform: 'scale(' + (Math.round(scale * 1e5) / 1e5) + ')' });
    svg.appendChild(page);
    paintSheet(page, sheet, patternFills(defs));
    return svg;
  }

  /* The shapes of a sheet, in their order, as children of `page`. */
  function paintSheet(page, sheet, fills) {
    function outline(points, closed) {
      return 'M' + points.map(function (p) { return p[0] + ' ' + p[1]; }).join('L') + (closed ? 'Z' : '');
    }
    sheet.items.forEach(function (item) {
      if (item.shape === 'fill') {
        var d = outline(item.points, true);
        var spec = C.lithologyPattern(item.pattern);
        if (item.ground && spec.ground) page.appendChild(svgEl('path', { d: d, fill: spec.ground }));
        if (spec.marks.length) {
          page.appendChild(svgEl('path', { d: d, fill: fills(item.pattern, item.scale, item.origin),
            'data-role': item.role, 'data-pattern': item.pattern }));
        }
      } else if (item.shape === 'path') {
        page.appendChild(svgEl('path', {
          d: outline(item.points, item.closed), fill: item.fill || 'none', stroke: item.stroke,
          'stroke-width': item.stroke ? item.width : null, 'stroke-linejoin': item.stroke ? 'round' : null,
          'stroke-dasharray': item.dash ? item.dash.join(' ') : null, 'data-role': item.role,
        }));
      } else if (item.shape === 'circle') {
        page.appendChild(svgEl('circle', { cx: item.x, cy: item.y, r: item.r, fill: item.fill || 'none',
          stroke: item.stroke, 'stroke-width': item.stroke ? item.width : null }));
      } else {
        page.appendChild(svgEl('text', {
          x: item.x, y: item.y, 'font-size': item.size, fill: item.colour,
          'text-anchor': item.anchor === 'start' ? null : item.anchor,
          'font-weight': item.bold ? 700 : null, 'data-role': item.role, text: item.text,
        }));
      }
    });
  }
