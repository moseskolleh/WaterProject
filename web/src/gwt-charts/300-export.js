
  /* ============================================================ export */

  /* The class that marks a map drawn as a sheet of paper, for the page. */
  var SHEET_CLASS = 'sheet-paper';

  /* A figure as it leaves the page, for a report or as a file: without the
   * hover layer, and without what is there for the page alone - the app's
   * face, which a file cannot load, and the class the stylesheet frames a map
   * by. */
  function exportCopy(svg) {
    var clone = svg.cloneNode(true);
    Array.prototype.slice.call(clone.querySelectorAll('[data-export="skip"]'))
      .forEach(function (node) { node.parentNode.removeChild(node); });
    if (clone.getAttribute('font-family') === FONT) clone.setAttribute('font-family', EXPORT_FONT);
    if (clone.getAttribute('class') === SHEET_CLASS) clone.removeAttribute('class');
    return clone;
  }

  /* The app's face as a rule that a picture can carry inside it. Without it a
   * report was set in the machine's own face, which is up to a sixth wider on
   * some of them than the one the figures are laid out for: a name crossed the
   * frame and a note ran off the edge. Read once. Where it cannot be read, as
   * in a copy of the app opened from a folder, the machine's face stands in. */
  var faceRule = null;
  function appFace() {
    if (!faceRule) {
      faceRule = fetch('fonts/inter-latin.woff2').then(function (response) {
        if (!response.ok) throw new Error('status ' + response.status);
        return response.arrayBuffer();
      }).then(function (bytes) {
        return '@font-face{font-family:"Inter";font-weight:400 600;src:url(data:font/woff2;base64,' +
          S.bytesToBase64(new Uint8Array(bytes)) + ') format("woff2")}';
      }).catch(function () { faceRule = null; return null; });
    }
    return faceRule;
  }

  /* A figure as the text of a file. What is typed on a form is on it, and may
   * hold a character that no SVG can. */
  function sourceOf(svg) { return S.xmlText(new XMLSerializer().serializeToString(svg)); }

  /* Each outlined name in two steps: its outline, then the letters over it. The
   * pages paint one text in that order (paint-order), and LibreOffice does not:
   * it drew the outline over the letters, so every name was a white blot. The
   * outline is a use of the text, so a name is in the file once, to be found
   * or changed there. */
  function outlinesApart(svg) {
    Array.prototype.forEach.call(svg.querySelectorAll('text[paint-order="stroke"]'), function (text, i) {
      if (!text.id) text.id = 'outlined-' + (i + 1);
      var outline = svgEl('use', { href: '#' + text.id });
      ['stroke', 'stroke-width', 'stroke-opacity', 'stroke-linejoin'].forEach(function (name) {
        if (text.hasAttribute(name)) outline.setAttribute(name, text.getAttribute(name));
        text.removeAttribute(name);
      });
      text.removeAttribute('paint-order');
      text.parentNode.insertBefore(outline, text);
    });
  }

  /* Rasterise an SVG to a PNG data URL for embedding in the .docx reports.
   * Elements marked data-export="skip" (the hover layer) are dropped first. A
   * map is waited for: the relief under it is a picture, and one that is still
   * being decoded would leave the exported map without it. */
  function toPng(svg, options) {
    return Promise.all([appFace(), mapReady(svg)]).then(function (ready) {
      return rasterised(svg, options, ready[0]);
    });
  }

  function rasterised(svg, options, face) {
    var opts = options || {};
    var scale = opts.scale || 2;
    var clone = exportCopy(svg);
    if (face && clone.getAttribute('font-family') === EXPORT_FONT) {
      clone.setAttribute('font-family', FONT);
      clone.insertBefore(svgEl('style', { text: face }), clone.firstChild);
    }
    var viewBox = (clone.getAttribute('viewBox') || '0 0 720 420').split(/\s+/).map(Number);
    var w = viewBox[2], h = viewBox[3];
    clone.setAttribute('width', w);
    clone.setAttribute('height', h);
    clone.setAttribute('xmlns', NS);
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sourceOf(clone));

    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = opts.background || '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        pngOf(canvas, clone).then(function (dataUrl) {
          resolve({
            dataUrl: dataUrl,
            width: canvas.width, height: canvas.height,
            widthPx: w, heightPx: h,
          });
        });
      };
      img.onerror = function () { reject(new Error('Could not rasterise the figure.')); };
      img.src = url;
    });
  }

  /* The picture as a PNG: in few colours where the relief is in it. A browser
   * that cannot write one of those writes the full one. */
  async function pngOf(canvas, svg) {
    if (svg.querySelector('image[data-relief]') && typeof CompressionStream !== 'undefined') {
      try {
        var dots = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        var bytes = await indexedPng(inFewColours(dots, drawnColours(svg)), canvas.width, canvas.height);
        return 'data:image/png;base64,' + S.bytesToBase64(bytes);
      } catch (e) {
        console.warn('A map was saved in full colour: ' + e.message);
      }
    }
    return canvas.toDataURL('image/png');
  }

  /* Every colour a figure is drawn in, as numbers. */
  function drawnColours(svg) {
    var found = new Set();
    Array.prototype.forEach.call(svg.querySelectorAll('[fill], [stroke]'), function (node) {
      ['fill', 'stroke'].forEach(function (name) {
        var hex = /^#([0-9a-f]{6})$/i.exec(node.getAttribute(name) || '');
        if (hex) found.add(parseInt(hex[1], 16));
      });
    });
    return found;
  }

  /* A picture on a palette of 256, as basemap.py save_map makes one. The
   * shading gives a map thousands of tones, and as true colour it is two
   * megabytes in a report that holds five and is sent over a slow link. In 256
   * it is a third of that and looks the same, as long as the few colours that
   * mean something stay what they are: they cover too little ground to be
   * picked, and a red star would come out the brown of a road. So the colours
   * the figure is `drawn` in are kept, and stand only for themselves. The
   * common tones of the rest carry the shading, and the rare ones, each the
   * farthest from all before it, keep any dot from straying.
   *
   * `dots` is the picture, four bytes a dot. Tones are told apart in 64 steps
   * of red, green and blue. */
  function inFewColours(dots, drawn) {
    var CELLS = 262144, KEPT = 96, COMMON = 156, ALL = 256;
    var uses = new Map(), special = new Uint8Array(CELLS);
    var count = new Uint32Array(CELLS), sums = new Float64Array(CELLS * 3);
    var i, k;
    function cellOf(r, g, b) { return (r >> 2) << 12 | (g >> 2) << 6 | (b >> 2); }
    function add(cell, r, g, b, times) {
      count[cell] += times;
      sums[cell * 3] += r * times;
      sums[cell * 3 + 1] += g * times;
      sums[cell * 3 + 2] += b * times;
    }
    drawn.forEach(function (code) {
      uses.set(code, 0);
      special[cellOf(code >> 16, code >> 8 & 255, code & 255)] = 1;
    });
    for (i = 0; i < dots.length; i += 4) {
      var cell = cellOf(dots[i], dots[i + 1], dots[i + 2]);
      if (special[cell]) {
        var code = dots[i] << 16 | dots[i + 1] << 8 | dots[i + 2], seen = uses.get(code);
        if (seen !== undefined) { uses.set(code, seen + 1); continue; }
      }
      add(cell, dots[i], dots[i + 1], dots[i + 2], 1);
    }
    /* the ones that show, the most used first; any too many are tones again */
    var shown = Array.from(uses).filter(function (use) { return use[1] > 0; })
      .sort(function (a, b) { return b[1] - a[1] || a[0] - b[0]; });
    shown.slice(KEPT).forEach(function (use) {
      var r = use[0] >> 16, g = use[0] >> 8 & 255, b = use[0] & 255;
      add(cellOf(r, g, b), r, g, b, use[1]);
    });
    var palette = shown.slice(0, KEPT).map(function (use) {
      return [use[0] >> 16, use[0] >> 8 & 255, use[0] & 255];
    });
    var kept = palette.length, ownPlace = new Map();
    shown.slice(0, KEPT).forEach(function (use, at) { ownPlace.set(use[0], at); });

    var cells = [];
    for (k = 0; k < CELLS; k += 1) if (count[k]) cells.push(k);
    var tones = cells.length, tone = new Float32Array(tones * 3);
    cells.forEach(function (cell, at) {
      for (var c = 0; c < 3; c += 1) tone[at * 3 + c] = sums[cell * 3 + c] / count[cell];
    });

    /* the common tones: all of them in one group, and the group that is widest
     * and most used cut in two at its middle dot, again and again */
    function group(list) {
      var low = [255, 255, 255], high = [0, 0, 0], all = 0, axis = 0, c;
      list.forEach(function (at) {
        all += count[cells[at]];
        for (c = 0; c < 3; c += 1) {
          low[c] = Math.min(low[c], tone[at * 3 + c]);
          high[c] = Math.max(high[c], tone[at * 3 + c]);
        }
      });
      for (c = 1; c < 3; c += 1) if (high[c] - low[c] > high[axis] - low[axis]) axis = c;
      return { list: list, axis: axis, all: all, rank: all * (high[axis] - low[axis]) };
    }
    var groups = tones ? [group(cells.map(function (cell, at) { return at; }))] : [];
    while (groups.length && groups.length < COMMON - kept) {
      var top = 0;
      for (k = 1; k < groups.length; k += 1) if (groups[k].rank > groups[top].rank) top = k;
      var cut = groups[top], before = 0, middle = 0;
      if (cut.rank <= 0) break;
      cut.list.sort(function (a, b) { return tone[a * 3 + cut.axis] - tone[b * 3 + cut.axis] || a - b; });
      while (middle < cut.list.length - 1 && before + count[cells[cut.list[middle]]] <= cut.all / 2) {
        before += count[cells[cut.list[middle]]];
        middle += 1;
      }
      middle = Math.max(1, middle);
      groups.splice(top, 1, group(cut.list.slice(0, middle)), group(cut.list.slice(middle)));
    }

    /* each tone on the nearest colour chosen, the kept ones aside */
    var nearest = new Float32Array(tones).fill(Infinity), place = new Uint8Array(tones);
    function choose(r, g, b) {
      var at = palette.length;
      palette.push([Math.round(r), Math.round(g), Math.round(b)]);
      for (var t = 0; t < tones; t += 1) {
        var dr = tone[t * 3] - r, dg = tone[t * 3 + 1] - g, db = tone[t * 3 + 2] - b;
        var apart = dr * dr + dg * dg + db * db;
        if (apart < nearest[t]) { nearest[t] = apart; place[t] = at; }
      }
    }
    groups.forEach(function (one) {
      var sum = [0, 0, 0];
      one.list.forEach(function (at) {
        for (var c = 0; c < 3; c += 1) sum[c] += sums[cells[at] * 3 + c];
      });
      choose(sum[0] / one.all, sum[1] / one.all, sum[2] / one.all);
    });
    while (tones && palette.length < ALL) {
      var far = 0;
      for (k = 1; k < tones; k += 1) if (nearest[k] > nearest[far]) far = k;
      if (nearest[far] < 4) break;
      choose(tone[far * 3], tone[far * 3 + 1], tone[far * 3 + 2]);
    }

    var placeOf = new Uint8Array(CELLS), index = new Uint8Array(dots.length / 4);
    cells.forEach(function (cell, at) { placeOf[cell] = place[at]; });
    for (i = 0, k = 0; i < dots.length; i += 4, k += 1) {
      var here = cellOf(dots[i], dots[i + 1], dots[i + 2]);
      var own = special[here] ? ownPlace.get(dots[i] << 16 | dots[i + 1] << 8 | dots[i + 2]) : undefined;
      index[k] = own === undefined ? placeOf[here] : own;
    }
    return { palette: palette, index: index };
  }

  /* The bytes of a PNG of `picture`, a palette and each dot's place in it. */
  async function indexedPng(picture, wide, high) {
    var rows = new Uint8Array((wide + 1) * high), colours = new Uint8Array(picture.palette.length * 3);
    /* a byte before each row says how it is written: as it is */
    for (var y = 0; y < high; y += 1) {
      rows.set(picture.index.subarray(y * wide, (y + 1) * wide), y * (wide + 1) + 1);
    }
    picture.palette.forEach(function (colour, at) { colours.set(colour, at * 3); });
    var packed = await new Response(new Blob([rows]).stream()
      .pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
    function chunk(name, body) {
      var bytes = new Uint8Array(body.length + 12), view = new DataView(bytes.buffer);
      view.setUint32(0, body.length);
      bytes.set(S.utf8(name), 4);
      bytes.set(body, 8);
      view.setUint32(body.length + 8, S.crc32(bytes.subarray(4, body.length + 8)));
      return bytes;
    }
    /* eight bits a dot, each a place in the palette */
    var head = new Uint8Array(13), size = new DataView(head.buffer);
    size.setUint32(0, wide);
    size.setUint32(4, high);
    head.set([8, 3, 0, 0, 0], 8);
    return S.concatBytes([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
      chunk('PLTE', colours), chunk('IDAT', new Uint8Array(packed)), chunk('IEND', new Uint8Array(0))]);
  }

  function download(svg, filename) {
    return mapReady(svg).then(function () {
      var clone = exportCopy(svg);
      clone.setAttribute('xmlns', NS);
      outlinesApart(clone);
      S.download(filename, sourceOf(clone), 'image/svg+xml;charset=utf-8');
    });
  }

  /* A figure block: the SVG, a numbered caption, and the buttons that export
   * it or show the numbers as a table. */
  function figure(svg, caption, options) {
    var opts = options || {};
    if (!svg) return null;
    var actions = el('div.figure-actions', [
      opts.table ? S.button('Table', function () {
        S.modal(caption || 'Figure data', opts.table());
      }, { variant: 'quiet' }) : null,
      S.button('PNG', function () {
        /* the rasteriser can fail - an unloadable font, a tainted canvas -
         * and with no handler the button simply did nothing */
        toPng(svg, { scale: 2 }).then(function (png) {
          return fetch(png.dataUrl).then(function (r) { return r.blob(); })
            .then(function (blob) {
              S.download((opts.filename || S.slug(caption || 'figure')) + '.png', blob);
            });
        }).catch(function (e) {
          S.toast('Could not export this figure as a PNG: ' + e.message, 'error');
        });
      }, { variant: 'quiet' }),
      S.button('SVG', function () {
        download(svg, (opts.filename || S.slug(caption || 'figure')) + '.svg');
      }, { variant: 'quiet' }),
    ]);
    var drawn = el('figure.figure', [
      svg,
      caption ? el('figcaption', [
        opts.number ? el('span.fig-no', 'Figure ' + opts.number) : null,
        el('span', caption),
        actions,
      ]) : el('figcaption', actions),
    ]);
    /* a map is a sheet, and its type is small enough for the width of a page */
    var box = svg.viewBox && svg.viewBox.baseVal;
    if (box && box.width && svg.getAttribute('class') !== SHEET_CLASS) {
      drawn.style.setProperty('--drawn', box.width + 'px');
    }
    return drawn;
  }

  GWT.charts = {
    palette: palette, mapPalette: paperPalette, keyedFrame: keyedFrame, figureWidth: figureWidth,
    marker: marker, polyline: polyline, padDomain: padDomain,
    vesCurve: vesCurve, layeredModel: layeredModel,
    /* The survey's own figures. Each takes what gwt-core.js mirrored out of
     * the Python and returns null where the Python refused to draw, so the
     * report prints the engine's reason instead of an empty frame. */
    geoelectricSection: geoelectricSection,
    modelPseudosection: modelPseudosection,
    apparentPseudosection: apparentPseudosection,
    subsurfaceMap: subsurfaceMap, subsurfaceMaps: subsurfaceMaps,
    suitabilityMap: suitabilityMap, groundProfile: groundProfile,
    /* The terrain analysis's four figures (PLAN.md step 4.1), each drawn
     * from C.terrainDisplayLayers, and the raster they are painted with. */
    terrainRelief: terrainRelief, wetnessMap: wetnessMap, curvatureMaps: curvatureMaps,
    hillshadeDirections: hillshadeDirections, rasterImage: rasterImage,
    /* and the lineament candidates' two (PLAN.md step 4.2), and the survey
     * plan laid across them (step 4.3) */
    lineamentMap: lineamentMap, lineamentRose: lineamentRose, surveyPlanMap: surveyPlanMap,
    rampColour: rampColour, colourRamps: COLOUR_RAMPS, colourBar: colourBar,
    testOverview: testOverview, cooperJacob: cooperJacob,
    recovery: recoveryPlot, stepTest: stepTestPlot, stepDrawdown: stepDrawdownPlot,
    diagnostic: diagnosticPlot,
    piper: piper, stiff: stiff, boreholeDesign: boreholeDesign,
    lithologyColour: lithologyColour,
    depthSpine: depthSpine, guidelineSpine: guidelineSpine,
    costBreakdown: costBreakdown, programmeGantt: programmeGantt,
    costDistribution: costDistribution,
    /* the calibration report's two (PLAN.md step 5.2) */
    depthCalibration: depthCalibration, reliabilityDiagram: reliabilityDiagram,
    /* the time to the first failure (PLAN.md step 7.4) */
    survivalCurves: survivalCurves,
    choropleth: choropleth, siteMap: siteMap, thematicMap: thematicMap,
    studyAreaMap: studyAreaMap, studyAreaRadiusKm: studyAreaRadiusKm,
    /* settles when a map's relief has been put into it */
    mapReady: mapReady,
    relativeLuminance: relativeLuminance,
    geologyColours: GEOLOGY_COLOURS, mapTones: {
      sea: MAP_SEA, land: MAP_LAND, foreignLand: MAP_FOREIGN_LAND, notMapped: MAP_NOT_MAPPED,
    },
    usePrintPalette: usePrintPalette,
    graticuleStep: graticuleStep,
    textWidth: textWidth, wrapText: wrapText, ellipsise: ellipsise,
    stackLabels: stackLabels,
    toPng: toPng, downloadSvg: download, figure: figure,
  };
}(typeof window !== 'undefined' ? window : globalThis));
