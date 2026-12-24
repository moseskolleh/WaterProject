
  /* ------------------------------------------------- the layer pseudo-section */

  /* ves/plots.py plot_model_pseudosection: one sounding's layer column to
   * scale, coloured on the same logarithmic resistivity bar the section uses.
   * The "pseudo-section showing apparent resistivity and layer thicknesses"
   * figure of the survey reports. The figure of a layer too thin to hold it
   * stands beside the column, with a line to it. */
  function modelPseudosection(model, options) {
    if (!model || !model.resistivities || !model.resistivities.length) return null;
    var opts = options || {};
    var tops = model.depths_top || [];
    /* given the depth of investigation, the column is drawn to the depth the
     * curve's model panel is drawn to, with the depth of investigation
     * dashed where the column runs past it: drawn to the depth of
     * investigation alone, a basement below it was left off the column */
    var depthMax;
    if (opts.depthMax !== undefined && opts.depthMax !== null) {
      depthMax = Number(opts.depthMax);
    } else if (opts.investigationDepth) {
      depthMax = C.modelDepthM(model, opts.investigationDepth);
    } else {
      depthMax = (tops.length > 1 ? Number(tops[tops.length - 1]) : 10) * 1.35 + 3;
    }
    var width = opts.width || 420;
    var height = opts.height || Math.round(width * 3.6 / (FIGURE_WIDTH_IN * 0.72));
    /* the name of a sounding can be any length */
    var title = opts.title || ((model.sounding_id || 'VES') + ' layer section'), titleWidth = width - 72;
    var above = (wrapText(title, titleWidth, TITLE_SIZE * TITLE_BOLD_WIDTH).length - 1) * 16;

    var f = frame({
      width: width, height: height + above,
      margin: { top: 30 + above, right: 108, bottom: 34, left: 60 },
      title: title, titleWidth: titleWidth,
      yLabel: 'Depth (m)', yDown: true, grid: false,
      xDomain: [0, 1], yDomain: [0, depthMax], xTicks: [],
    });
    var range = C.rhoColourRange([model]);

    /* a layer below the frame has no band to label */
    var bands = [];
    model.resistivities.forEach(function (rho, i) {
      var top = Number(tops[i]);
      if (i && !(top < depthMax)) return;
      var bottom = Math.min(i + 1 < tops.length ? Number(tops[i + 1]) : depthMax, depthMax);
      bands.push({ top: top, bottom: bottom, y: (f.fy(top) + f.fy(bottom)) / 2, colour: rhoRampColour(range, rho),
        text: C.fmtNum(rho, 4) + ' ohm-m', thin: bottom - top < 0.085 * depthMax });
    });
    /* a label with its plate on a thinner band covered the bands either side,
     * and at the top the title: the column gives up some of its width to the
     * ones outside */
    var thin = bands.filter(function (band) { return band.thin; });
    var x0 = f.margin.left, wide = f.plotW * (thin.length ? 0.6 : 1);
    bands.forEach(function (band, i) {
      var ya = f.fy(band.top), yb = f.fy(band.bottom);
      f.plot.appendChild(svgEl('rect', {
        x: x0, y: ya, width: wide, height: Math.max(yb - ya, 0), fill: band.colour,
      }, [svgEl('title', {
        text: band.text + ', ' + C.formatG(band.top) + '-' + C.formatG(band.bottom) + ' m',
      })]));
      if (i) {
        f.plot.appendChild(svgEl('line', { x1: x0, y1: ya, x2: x0 + wide, y2: ya,
          stroke: ON_RAMP_INK, 'stroke-width': 1.2 }));
      }
      if (band.thin) return;
      /* the resistivity is written on its own band, on a plate dark enough to
       * read against every colour on the ramp */
      var cx = x0 + wide / 2, tw = textWidth(band.text, 10.5) * 1.06;
      f.plot.appendChild(svgEl('rect', {
        x: cx - tw / 2 - 5, y: band.y - 9, width: tw + 10, height: 18, rx: 4,
        fill: '#000000', 'fill-opacity': 0.33,
      }));
      f.plot.appendChild(svgEl('text', {
        x: cx, y: band.y + 3.7, 'text-anchor': 'middle', 'font-size': 10.5,
        fill: ON_RAMP_INK, text: band.text,
      }));
    });
    if (thin.length) {
      /* the axis ends with the column, not under the figures beside it */
      f.plot.appendChild(svgEl('line', { x1: x0 + wide + 0.5, y1: f.margin.top + f.plotH, x2: x0 + f.plotW + 0.5,
        y2: f.margin.top + f.plotH, stroke: f.palette.surface, 'stroke-width': 2 }));
    }
    C.stackBlocks(thin.map(function (band) { return band.y - f.margin.top; }),
      thin.map(function () { return 0.06 * f.plotH; }), 0, 0, f.plotH).forEach(function (at, k) {
      var y = f.margin.top + at, edge = x0 + wide;
      f.plot.appendChild(polyline([[edge, thin[k].y], [edge + 0.035 * f.plotW, y], [edge + 0.05 * f.plotW, y]],
        { stroke: f.palette.muted, 'stroke-width': 1 }));
      f.plot.appendChild(svgEl('text', { x: edge + 0.06 * f.plotW, y: y + 3.7, 'font-size': 10.5,
        fill: f.palette.inkSoft, text: thin[k].text }));
    });
    markInvestigationDepth(f, opts.investigationDepth, depthMax);

    colourBar(f, {
      x: f.margin.left + f.plotW + 14, top: f.margin.top, height: f.plotH,
      range: range, label: 'Resistivity (ohm-m)',
    });
    return f.svg;
  }
