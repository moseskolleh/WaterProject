
  /* ============================================================ the ground
   *
   * What lies under every map of Sierra Leone: the sea and the shore, the
   * rivers and roads, the towns, the borders and the shape of the hills. It
   * is drawn from the layers in gwt-geo.js with the colours, widths and
   * levels of detail of map_style.json, the same files and the same table
   * groundwater/mapping/basemap.py draws the reports' maps from. The design is
   * argued there; what is said here is what the browser does differently.
   *
   * Every measure is in points on a printed page, as in the table. A map is
   * drawn in a group scaled so that one unit is one point. Names are placed
   * with y counted up from the frame's lower left, as the Python counts it,
   * and turned over only when they are drawn.
   */
  var KM_PER_DEGREE = 111.32;
  var RADIAN = Math.PI / 180;

  /* One counter for every clip path these files make, because an id that
   * repeats on a page makes two figures share one shape. */
  var clipSeq = 0;

  function mapTable() { return (GWT.data || {}).mapStyle; }

  /* ----------------------------------------------------------- the layers */

  /* A line or an outline as one flat array, lon, lat, lon, lat, and the box
   * it lies in. There are 180,000 points in the ground, and an array for
   * each of them costs more than the points do. */
  function groundLine(at) {
    var west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (var i = 0; i < at.length; i += 2) {
      if (at[i] < west) west = at[i];
      if (at[i] > east) east = at[i];
      if (at[i + 1] < south) south = at[i + 1];
      if (at[i + 1] > north) north = at[i + 1];
    }
    return { at: at, box: [west, south, east, north] };
  }

  function lineOf(points) {
    var at = new Float64Array(points.length * 2);
    points.forEach(function (point, i) {
      at[2 * i] = point[0];
      at[2 * i + 1] = point[1];
    });
    return groundLine(at);
  }

  /* Whole numbers, a position and then the step to each point after it. The
   * steps are added up before they are multiplied, as the Python adds them,
   * so both engines hold the same coordinate to the last bit. */
  function unsteppedLine(steps, scale) {
    var at = new Float64Array(steps.length), x = 0, y = 0;
    for (var i = 0; i < steps.length; i += 2) {
      x += steps[i];
      y += steps[i + 1];
      at[i] = x * scale;
      at[i + 1] = y * scale;
    }
    return groundLine(at);
  }

  function lineKm(line) {
    var at = line.at, sum = 0, total = 0, i;
    for (i = 1; i < at.length; i += 2) sum += at[i];
    var kx = KM_PER_DEGREE * Math.cos(sum / (at.length / 2) * RADIAN);
    for (i = 2; i < at.length; i += 2) {
      total += Math.hypot((at[i] - at[i - 2]) * kx, (at[i + 1] - at[i - 1]) * KM_PER_DEGREE);
    }
    return total;
  }

  /* Every ring of a GeoJSON polygon, holes too, kept with the geometry it was
   * made from: the same districts are drawn on every map of a page. */
  var ringsHeld = new WeakMap();
  function ringLines(geometry) {
    if (!geometry) return [];
    var held = ringsHeld.get(geometry);
    if (!held) {
      var parts = geometry.type === 'MultiPolygon' ? geometry.coordinates
        : geometry.type === 'Polygon' ? [geometry.coordinates] : [];
      held = [];
      parts.forEach(function (rings) {
        rings.forEach(function (ring) { held.push(lineOf(ring)); });
      });
      ringsHeld.set(geometry, held);
    }
    return held;
  }

  /* The outer rings alone, where a hole cannot change the answer. */
  function outerLines(geometry) {
    if (!geometry) return [];
    if (geometry.type === 'Polygon') return geometry.coordinates.slice(0, 1).map(lineOf);
    return geometry.type === 'MultiPolygon'
      ? geometry.coordinates.map(function (rings) { return lineOf(rings[0]); }) : [];
  }

  /* The bundled ground, unpacked the first time a map asks for it. Null while
   * gwt-geo.js is not on the page: such a map is drawn without a ground. */
  var groundHeld = null;
  function theGround() {
    if (groundHeld) return groundHeld;
    if (!(GWT.data || {}).geo || !mapTable()) return null;
    var geo = C.geoLayers();
    if (!geo || !geo.basemap || !geo.borderLines) return null;
    var raw = geo.basemap;
    function lines(rows) {
      return rows.map(function (row) { return unsteppedLine(row, raw.scale); });
    }
    function areas(layer, level) {
      return layer.features.filter(function (feature) {
        return !level || feature.properties.level === level;
      }).map(function (feature) {
        return { name: feature.properties.name, rings: outerLines(feature.geometry) };
      });
    }
    var roads = {}, borders = {};
    raw.roads.forEach(function (row) { roads[row.kind] = lines(row.lines); });
    geo.borderLines.features.forEach(function (feature) {
      borders[feature.properties.kind] = feature.geometry.coordinates.map(lineOf);
    });
    groundHeld = {
      window: raw.window,
      land: lines(raw.land), abroad: lines(raw.abroad), water: lines(raw.water),
      /* where the outline of the land runs over the mouth of a wide river: the
       * place in `land`, the first and the last point, the place in `water` */
      mouths: raw.mouths,
      rivers: raw.rivers.map(function (row) {
        var parts = lines(row.lines);
        return { name: row.name, lines: parts,
          km: parts.reduce(function (sum, part) { return sum + lineKm(part); }, 0) };
      }),
      roads: roads, borders: borders, peaks: raw.peaks,
      places: raw.places.map(function (row) {
        /* rank: 0 a national capital, 1 a district town, 2 a town, 3 a village */
        return { name: row[0], rank: row[1], home: !!row[2], lon: row[3], lat: row[4] };
      }),
      country: areas(geo.adminBoundaries, 'ADM0')[0].rings,
      districts: areas(geo.adminBoundaries, 'ADM2'),
      chiefdoms: areas(geo.chiefdomBoundaries),
    };
    return groundHeld;
  }

  function boxesMeet(a, b) {
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  }

  function boxJoined(a, b) {
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  }

  function boxOfLines(lines) {
    return lines.reduce(function (box, line) { return boxJoined(box, line.box); },
      [Infinity, Infinity, -Infinity, -Infinity]);
  }

  /* Whether the bundled ground reaches all of a map. Beyond it nothing is
   * known, and drawing nothing would draw the sea. */
  function groundCovers(box) {
    var ground = theGround();
    if (!ground) return false;
    var w = ground.window;
    return w[0] <= box[0] && w[1] <= box[1] && box[2] <= w[2] && box[3] <= w[3];
  }

  /* Whether a position is on a map of this ground. */
  function inBox(box, lon, lat) {
    return box[0] <= lon && lon <= box[2] && box[1] <= lat && lat <= box[3];
  }

  /* Whether the bundled ground reaches a position. Off it nothing is known,
   * and a map of the area round it would be of made-up ground: a zone typed
   * wrongly puts a site there. */
  function onKnownGround(lon, lat) {
    var ground = theGround();
    return !ground || inBox(ground.window, lon, lat);
  }

  /* The country's own extent, with a margin of the ground around it. */
  function countryBox() {
    var ground = theGround();
    if (!ground) return [-13.53, 6.74, -10.05, 10.18];
    var box = boxOfLines(ground.country);
    return [box[0] - 0.22, box[1] - 0.18, box[2] + 0.22, box[3] + 0.18];
  }

  /* The ground a local map covers, `radiusKm` either side of a point and as
   * far up and down unless `tallKm` says otherwise. No wider than the ground
   * that is known: a window of 400 km round Freetown asks for sea that nobody
   * has mapped here, and would show the edge of the data as a coast. */
  function windowBox(lon, lat, radiusKm, tallKm) {
    var dLat = (tallKm || radiusKm) / KM_PER_DEGREE;
    var dLon = radiusKm / (KM_PER_DEGREE * Math.max(Math.cos(lat * RADIAN), 1e-6));
    var box = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
    var ground = theGround();
    if (!ground || !boxesMeet(box, ground.window)) return box;
    var w = ground.window;
    return [Math.max(box[0], w[0]), Math.max(box[1], w[1]),
      Math.min(box[2], w[2]), Math.min(box[3], w[3])];
  }

  function boxWidthKm(box) {
    return (box[2] - box[0]) * KM_PER_DEGREE * Math.cos((box[1] + box[3]) / 2 * RADIAN);
  }

  /* A map this many kilometres across or wider is drawn over the roads, the
   * rivers and the shore. They are placed to about 40 m: on a narrower map
   * that is a road drawn through the wrong peg. */
  var GROUND_FROM_KM = 1.5;

  /* Whether the ground of the region belongs on a map of a box: it is known
   * all over it, and the map is wide enough for it. */
  function groundShown(box) {
    return groundCovers(box) && boxWidthKm(box) >= GROUND_FROM_KM;
  }

  /* What a map this many kilometres across shows. */
  function detailFor(widthKm) {
    var levels = mapTable().detail;
    return levels.filter(function (level) { return widthKm >= level.from_km; })[0] ||
      levels[levels.length - 1];
  }

  /* Whether a part of any of these lines lies inside the window. Asked of the
   * segments and not of the points: a straight road crosses a small window
   * with no point of its own in it. */
  function drawnIn(lines, box) {
    return lines.some(function (line) {
      if (!boxesMeet(line.box, box)) return false;
      var at = line.at;
      for (var i = 2; i < at.length; i += 2) {
        var ax = at[i - 2], ay = at[i - 1], bx = at[i], by = at[i + 1];
        if (Math.min(ax, bx) >= box[2] || Math.max(ax, bx) <= box[0] ||
            Math.min(ay, by) >= box[3] || Math.max(ay, by) <= box[1]) continue;
        /* it crosses the window when the corners are not all on one side of it */
        var sides = [[box[0], box[1]], [box[0], box[3]], [box[2], box[1]], [box[2], box[3]]].map(function (corner) {
          return (bx - ax) * (corner[1] - ay) - (by - ay) * (corner[0] - ax);
        });
        if (Math.min.apply(null, sides) < 0 && Math.max.apply(null, sides) > 0) return true;
      }
      return false;
    });
  }

  /* Whether a map of this ground has a road on it at its scale. */
  function roadsShown(box) {
    var drawn = detailFor(boxWidthKm(box)).roads;
    return Object.keys(drawn).some(function (kind) {
      return drawn[kind] && drawnIn(theGround().roads[kind], box);
    });
  }

  /* Whether it has a town or a village on it to name. */
  function placesIn(box) {
    var rank = detailFor(boxWidthKm(box)).place_rank;
    return theGround().places.some(function (place) {
      return place.rank <= rank && (place.home || place.rank <= 1) &&
        place.lon > box[0] && place.lon < box[2] && place.lat > box[1] && place.lat < box[3];
    });
  }

  /* The rivers a map of this detail draws: those long enough for it, and the
   * ones without a name only on a map close in. */
  function riversShown(detail) {
    return theGround().rivers.filter(function (river) {
      return river.km >= detail.shortest_river_km && (river.name || detail.unnamed_rivers);
    });
  }

  /* The rivers and lakes a map of this detail draws as wide as they are. */
  function wideWater(detail) {
    return theGround().water.filter(function (line) { return isWide(line, detail); });
  }

  function isWide(line, detail) {
    return Math.max(line.box[2] - line.box[0], line.box[3] - line.box[1]) >= detail.smallest_water_km / KM_PER_DEGREE;
  }

  /* The shore a map of this detail draws: the outlines of the land, open at the
   * mouth of each river it draws as wide as it is. A line from one bank to the
   * other was a dam across the estuary. */
  function shoreLines(detail) {
    var held = theGround(), shore = [];
    held.land.forEach(function (line, place) {
      var at = 0;
      function shoreTo(last) {
        if (last > at) shore.push(groundLine(line.at.slice(2 * at, 2 * last + 2)));
      }
      held.mouths.forEach(function (mouth) {
        if (mouth[0] !== place || !isWide(held.water[mouth[3]], detail)) return;
        shoreTo(mouth[1]);
        at = mouth[2];
      });
      shoreTo(line.at.length / 2 - 1);
    });
    return shore;
  }

  /* Whether the outlines hold a position, clear of the holes in them. */
  function filledAt(lines, lon, lat) {
    return lines.reduce(function (on, line) { return insideLine(lon, lat, line) ? !on : on; }, false);
  }

  /* Whether a window has any of the ground these outlines hold, or with
   * `outside` any that they do not. It has both where an outline crosses it. */
  function areaIn(lines, box, outside) {
    return drawnIn(lines, box) ||
      filledAt(lines, (box[0] + box[2]) / 2, (box[1] + box[3]) / 2) !== Boolean(outside);
  }

  /* Whether a part of a river is on a map of this detail as a line. The lines
   * are drawn under the sea and the wide water, so where the map has a wide
   * river from one side to the other it shows the water and no line. Asked
   * every hundredth of the window along each line. */
  function riverLineShown(detail, box) {
    var land = theGround().land, water = wideWater(detail);
    var step = Math.max(box[2] - box[0], box[3] - box[1]) / 100;
    return riversShown(detail).some(function (river) {
      return river.lines.some(function (line) {
        var at = line.at;
        if (!boxesMeet(line.box, box)) return false;
        for (var i = 2; i < at.length; i += 2) {
          var ax = at[i - 2], ay = at[i - 1], dx = at[i] - ax, dy = at[i + 1] - ay;
          if (Math.min(ax, at[i]) >= box[2] || Math.max(ax, at[i]) <= box[0] ||
              Math.min(ay, at[i + 1]) >= box[3] || Math.max(ay, at[i + 1]) <= box[1]) continue;
          var pieces = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / step));
          for (var k = 0; k < pieces; k++) {
            var lon = ax + dx * (k + 0.5) / pieces, lat = ay + dy * (k + 0.5) / pieces;
            if (lon > box[0] && lon < box[2] && lat > box[1] && lat < box[3] &&
                filledAt(land, lon, lat) && !filledAt(water, lon, lat)) return true;
          }
        }
        return false;
      });
    });
  }

  /* How much of its strength the shading keeps on a map this wide. The
   * picture's cells are over 100 m on the ground: on a narrow map they are
   * blots, not hills, so the shading goes as the map closes in. */
  function reliefFades(widthKm) {
    var fades = mapTable().relief.fades_km;
    return Math.min(Math.max((widthKm - fades[0]) / (fades[1] - fades[0]), 0), 1);
  }

  function insideLine(lon, lat, line) {
    var b = line.box, at = line.at, inside = false;
    if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
    for (var i = 0, j = at.length - 2; i < at.length; j = i, i += 2) {
      if ((at[i + 1] > lat) !== (at[j + 1] > lat) &&
          lon < (at[j] - at[i]) * (lat - at[i + 1]) / (at[j + 1] - at[i + 1]) + at[i]) {
        inside = !inside;
      }
    }
    return inside;
  }

  function insideAny(lon, lat, lines) {
    for (var i = 0; i < lines.length; i++) if (insideLine(lon, lat, lines[i])) return true;
    return false;
  }

  /* Which points of a grid lie on these outlines, ground in a hole left out.
   * Worked out a row at a time from where the outlines cross it, which over
   * the whole country is some fifty times quicker than asking point by point. */
  function gridOn(lines, xs, ys) {
    var on = new Uint8Array(xs.length * ys.length);
    ys.forEach(function (y, row) {
      var cuts = [];
      lines.forEach(function (line) {
        var at = line.at;
        if (y < line.box[1] || y > line.box[3]) return;
        for (var i = 0, j = at.length - 2; i < at.length; j = i, i += 2) {
          if ((at[i + 1] > y) !== (at[j + 1] > y)) {
            cuts.push((at[j] - at[i]) * (y - at[i + 1]) / (at[j + 1] - at[i + 1]) + at[i]);
          }
        }
      });
      cuts.sort(function (a, b) { return a - b; });
      var passed = 0;
      xs.forEach(function (x, column) {
        while (passed < cuts.length && cuts[passed] <= x) passed += 1;
        on[row * xs.length + column] = passed % 2;
      });
    });
    return on;
  }

  /* Twice the area an outline encloses, unsigned, in square degrees. */
  function lineArea(line) {
    var at = line.at, sum = 0;
    for (var i = 2; i < at.length; i += 2) sum += at[i - 2] * at[i + 1] - at[i] * at[i - 1];
    return Math.abs(sum);
  }

  function largestLine(lines) {
    return lines.reduce(function (best, line) {
      return !best || lineArea(line) > lineArea(best) ? line : best;
    }, null);
  }

  /* An outline cut to a box, by Sutherland and Hodgman: one pass a side. What
   * is cut runs on along the box's edge, which lies outside the frame. */
  function clippedRing(at, box) {
    for (var side = 0; side < 4; side++) {
      var axis = side % 2, limit = box[side], keepsLess = side > 1, out = [];
      for (var i = 0, j = at.length - 2; i < at.length; j = i, i += 2) {
        var a = at[j + axis], b = at[i + axis];
        var before = keepsLess ? a <= limit : a >= limit, now = keepsLess ? b <= limit : b >= limit;
        if (before !== now) {
          var t = (limit - a) / (b - a);
          out.push(at[j] + (at[i] - at[j]) * t, at[j + 1] + (at[i + 1] - at[j + 1]) * t);
        }
        if (now) out.push(at[i], at[i + 1]);
      }
      if (out.length < 6) return [];
      at = out;
    }
    return at;
  }

  /* ----------------------------------------------------------- the relief
   *
   * Two pictures made from the SRTM heights: the light and shade of the
   * hills, and a wash of colour by height. They are decoded once, and each
   * map takes from them the part under its frame, at no more dots than it is
   * printed with. Decoding a picture takes the browser a moment, so a map
   * drawn before it is done has its relief put in when it is, and what
   * exports a figure waits for that (mapReady).
   */
  var reliefPictures = null, reliefAsked = null;

  function loadRelief() {
    if (reliefAsked) return reliefAsked;
    var relief = (((GWT.data || {}).geo || {}).relief) || {};
    function decoded(b64) {
      return new Promise(function (resolve) {
        if (!b64 || typeof Image === 'undefined') { resolve(null); return; }
        var image = new Image();
        image.onload = function () { resolve(image); };
        image.onerror = function () { resolve(null); };
        image.src = 'data:image/jpeg;base64,' + b64;
      });
    }
    reliefAsked = Promise.all([decoded(relief.shade), decoded(relief.tint)]).then(function (made) {
      reliefPictures = { shade: made[0], tint: made[1] };
      return reliefPictures;
    });
    return reliefAsked;
  }

  /* The part of a relief picture under a box, as a PNG and the ground it
   * covers. The page draws its maps again at every keystroke, so the last few
   * are kept. */
  var reliefCrops = [];
  function reliefCrop(which, box, across, strength) {
    var name = [which, box, across, strength].join('/');
    var held = reliefCrops.filter(function (crop) { return crop.name === name; })[0];
    if (held) return held;
    var picture = (reliefPictures || {})[which];
    if (!picture || !picture.width) return null;
    var w = GWT.data.geo.basemap.relief.window;
    var dx = (w[2] - w[0]) / picture.width, dy = (w[3] - w[1]) / picture.height;
    var c0 = Math.max(Math.floor((box[0] - w[0]) / dx) - 2, 0);
    var c1 = Math.min(Math.floor((box[2] - w[0]) / dx) + 3, picture.width);
    var r0 = Math.max(Math.floor((w[3] - box[3]) / dy) - 2, 0);
    var r1 = Math.min(Math.floor((w[3] - box[1]) / dy) + 3, picture.height);
    if (c1 - c0 < 2 || r1 - r0 < 2) return null;
    var shrink = Math.min(1, across / (c1 - c0));
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round((c1 - c0) * shrink));
    canvas.height = Math.max(2, Math.round((r1 - r0) * shrink));
    var href;
    try {
      var pen = canvas.getContext('2d', { willReadFrequently: which === 'shade' });
      pen.imageSmoothingQuality = 'high';
      pen.drawImage(picture, c0, r0, c1 - c0, r1 - r0, 0, 0, canvas.width, canvas.height);
      if (which === 'shade') shadeOver(pen, canvas.width, canvas.height, strength);
      href = canvas.toDataURL('image/png');
    } catch (e) {
      /* a browser that will not hand a canvas back draws the map without */
      return null;
    }
    var crop = { name: name, href: href,
      box: [w[0] + c0 * dx, w[3] - r1 * dy, w[0] + c1 * dx, w[3] - r0 * dy] };
    reliefCrops = [crop].concat(reliefCrops).slice(0, 12);
    return crop;
  }

  /* The grey of the shade picture as light and shadow laid over what is
   * beneath it. `contrast` above one holds the faint slopes back: over level
   * ground they are the noise of the radar. A large picture keeps thirty-two
   * depths of shade, which the eye cannot tell from all of them and which
   * makes the PNG a third of the size. */
  function shadeOver(pen, wide, high, strength) {
    var image = pen.getImageData(0, 0, wide, high), px = image.data;
    var contrast = mapTable().relief.contrast, tones = new Uint8Array(256);
    var step = wide * high > 250000 ? 255 * strength / 32 : 1;
    for (var g = 0; g < 256; g++) {
      var deep = Math.pow(Math.abs((g - 128) / 127), contrast) * (g > 128 ? 0.75 : 1) * strength;
      tones[g] = Math.min(255, Math.round(Math.round(255 * deep / step) * step));
    }
    for (var i = 0; i < px.length; i += 4) {
      var grey = px[i], lit = grey > 128;
      px[i] = lit ? 255 : 41;
      px[i + 1] = lit ? 255 : 36;
      px[i + 2] = lit ? 255 : 51;
      px[i + 3] = tones[grey];
    }
    pen.putImageData(image, 0, 0);
  }

  /* What a figure is still waiting for, by the figure: a promise that settles
   * when nothing more will be drawn on it. */
  var mapWaits = new WeakMap();
  function mapReady(svg) { return mapWaits.get(svg) || Promise.resolve(); }

  /* --------------------------------------------------------- type and names */

  var typePen = null, typeWidths = {};

  /* How wide a line of type is, in points. */
  function typeWidth(text, size, weight, slant) {
    var key = (weight || '') + (slant || '') + text;
    if (typeWidths[key] === undefined) {
      if (typePen === null && typeof document !== 'undefined') {
        typePen = document.createElement('canvas').getContext('2d') || false;
      }
      if (!typePen) return textWidth(text, size) * (weight === 'bold' ? 1.12 : 1);
      typePen.font = (slant === 'italic' ? 'italic ' : '') + (weight === 'bold' ? '700 ' : '400 ') + '100px ' + FONT;
      var wide = typePen.measureText(text).width / 100;
      /* measured before the page's face has arrived it is another face */
      if (document.fonts && document.fonts.status !== 'loaded') return wide * size;
      typeWidths[key] = wide;
    }
    return typeWidths[key] * size;
  }

  /* Text broken into lines no wider than `room` points. */
  function typeLines(text, room, size) {
    return rowsOf(String(text || '').split(/\s+/).filter(Boolean), size, null, room);
  }

  /* Words set in rows no wider than `room`, as many to a row as it holds. */
  function rowsOf(words, size, weight, room) {
    var rows = [];
    words.forEach(function (word) {
      var longer = rows.length ? rows[rows.length - 1] + ' ' + word : word;
      if (rows.length && typeWidth(longer, size, weight) <= room) rows[rows.length - 1] = longer;
      else rows.push(word);
    });
    return rows;
  }

  /* The most rows a name or a title is broken into. An ellipsis says that the
   * rest of a longer one is left out. */
  var MOST_ROWS = 5;

  /* The words of a line of type, one wider than `widest` cut in pieces, and no
   * more of them than the most rows can hold. */
  function wordsOf(text, size, weight, widest) {
    var words = [], length = 0;
    String(text || '').split(/\s+/).filter(Boolean).every(function (word) {
      var across = typeWidth(word, size, weight), letters = Array.from(word);
      var step = Math.ceil(letters.length / Math.max(1, Math.ceil(across / widest)));
      for (var i = 0; i < letters.length; i += step) words.push(letters.slice(i, i + step).join(''));
      length += across;
      return length <= MOST_ROWS * widest;
    });
    return words;
  }

  /* The fewest rows no wider than `room`, none much shorter than another. */
  function evenRows(words, size, weight, room) {
    var rows = rowsOf(words, size, weight, room);
    while (rows.length > 1 && room > 12) {
      room -= 4;
      var closer = rowsOf(words, size, weight, room);
      if (closer.length > rows.length) break;
      rows = closer;
    }
    if (rows.length > MOST_ROWS) {
      rows = rows.slice(0, MOST_ROWS);
      rows[MOST_ROWS - 1] += '\u2026';
    }
    return rows;
  }

  /* A marker's name on one row, or on the fewest that suit a map `wide` points
   * across. A name written right across a map hides what the map is of. One
   * wider than two fifths of the frame is broken over two rows or three, and
   * over more only where three would still be wider than the frame. */
  function nameRows(text, size, weight, wide) {
    var widest = wide - 12, words = wordsOf(text, size, weight, widest);
    var room = Math.min(Math.max(0.4 * wide, 90), widest);
    while (room < widest && rowsOf(words, size, weight, room).length > 3) room = Math.min(room + 4, widest);
    return evenRows(words, size, weight, room);
  }

  function widestOf(rows, size, weight, slant) {
    return rows.reduce(function (most, row) {
      return Math.max(most, typeWidth(row, size, weight, slant));
    }, 0);
  }

  /* `count` numbers evenly spaced from `a` to `b`, both included. */
  function spread(a, b, count) {
    var out = [];
    for (var i = 0; i < count; i++) out.push(a + (b - a) * i / (count - 1));
    return out;
  }

  /* A name is told to be its own marker's when it is this much nearer to it, in
   * points, than to any other. */
  var TOLD_APART = 1;
  /* How far an area's name keeps from the markers, in points, where it can. */
  var AREA_OFF = 20;
  /* A leader is drawn to a marker only where no other lies this near its
   * middle: of two markers nearly on one spot nobody can say which it ends at. */
  var LEADER_TELLS = 5;
  /* How far off its marker a name with a leader is tried, in points from the
   * marker's edge, and in which directions. */
  var LEADER_REACHES = [10, 17, 26, 38, 52, 70];
  var LEADER_TURNS = [30, -30, 150, -150, 0, 180, 60, -60, 120, -120, 90, -90];
  /* A plate this near the middle of a marker, in points, covers part of it. */
  var MARKER_REACH = 7;
  /* A town's dot by its rank, in points across. */
  var TOWN_DOTS = [4.6, 3.6, 2.8, 1.9];

  /* The lower left of a name on each side of its marker, the best first. */
  function placesBeside(x, y, w, h, gap) {
    var d = gap * 0.72;
    return [[x + gap, y - h * 0.42], [x + d, y + d * 0.7], [x + d, y - h - d * 0.5],
      [x - gap - w, y - h * 0.42], [x - w - d, y + d * 0.7], [x - w - d, y - h - d * 0.5],
      [x - w / 2, y + gap], [x - w / 2, y - h - gap]];
  }

  /* How far a spot lies from the nearest side of a box. */
  function offBox(box, x, y) {
    return Math.hypot(Math.max(box[0] - x, 0, x - box[2]), Math.max(box[1] - y, 0, y - box[3]));
  }

  /* Whether a name in this box is as near to another marker as to its own. */
  function goesAstray(box, x, y, middles) {
    var own = offBox(box, x, y) + TOLD_APART;
    return middles.some(function (at) { return offBox(box, at[0], at[1]) < own; });
  }

  /* The ground two boxes share. */
  function sharedGround(a, b) {
    var w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    return w > 0 && h > 0 ? w * h : 0;
  }

  /* The shortest line from a marker's edge to a name's box: its two ends. */
  function leaderTo(box, x, y, radius) {
    var ex = Math.min(Math.max(x, box[0]), box[2]), ey = Math.min(Math.max(y, box[1]), box[3]);
    var far = Math.hypot(ex - x, ey - y), start = far > 0 ? Math.min(1, (radius + 0.5) / far) : 1;
    return [x + (ex - x) * start, y + (ey - y) * start, ex, ey];
  }

  /* Whether a line, [x0, y0, x1, y1], runs through a box. */
  function lineMeets(line, box) {
    var enters = 0, leaves = 1;
    [0, 1].forEach(function (axis) {
      var run = line[axis + 2] - line[axis] || 1e-12;
      var one = (box[axis] - line[axis]) / run, two = (box[axis + 2] - line[axis]) / run;
      enters = Math.max(enters, Math.min(one, two));
      leaves = Math.min(leaves, Math.max(one, two));
    });
    return enters <= leaves;
  }

  /* The ground a thin line covers, as small boxes end to end. */
  function boxesAlong(line) {
    var steps = Math.max(2, Math.ceil(Math.hypot(line[2] - line[0], line[3] - line[1]) / 2));
    return spread(0, 1, steps).map(function (t) {
      var x = line[0] + (line[2] - line[0]) * t, y = line[1] + (line[3] - line[1]) * t;
      return [x - 1, y - 1, x + 1, y + 1];
    });
  }

  /* Where names go on one map, so that no two of them share the ground and
   * each is read as its own marker's: NameBoard in the Python engine, with its
   * costs. `taken` holds what a name may not touch: other names, their leaders,
   * the inset, the scale bar. `marks` holds the ground under each marker, which
   * it may not touch either, and may not stand nearer to than to its own.
   * `dots` are the lines it should keep off but may break. */
  function nameBoard(wide, high, toPoints) {
    var taken = [], marks = [], dots = {}, CELL = 16;
    /* the names with no leader, and how far each is from its own marker */
    var besideOwn = [];

    function take(x0, y0, x1, y1) { taken.push([x0, y0, x1, y1]); }

    /* A marker, and the ground under it. */
    function mark(x, y, radius) { marks.push([x - radius, y - radius, x + radius, y + radius]); }

    /* A line of the ground as it lies on the map, points closer than `apart`
     * left out. */
    function drawn(line, apart) {
      var at = line.at, out = [], last = null;
      for (var i = 0; i < at.length; i += 2) {
        var point = toPoints(at[i], at[i + 1]);
        if (last && i < at.length - 2 && Math.abs(point[0] - last[0]) < apart &&
            Math.abs(point[1] - last[1]) < apart) continue;
        out.push(point);
        last = point;
      }
      return out;
    }

    function avoid(line) {
      var points = drawn(line, 1.5);
      for (var i = 1; i < points.length; i++) {
        var a = points[i - 1], b = points[i];
        if (Math.max(a[0], b[0]) < 0 || Math.min(a[0], b[0]) > wide ||
            Math.max(a[1], b[1]) < 0 || Math.min(a[1], b[1]) > high) continue;
        var count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.5));
        for (var k = 0; k < count; k++) {
          var x = a[0] + (b[0] - a[0]) * k / count, y = a[1] + (b[1] - a[1]) * k / count;
          var cell = Math.floor(x / CELL) + ' ' + Math.floor(y / CELL);
          (dots[cell] = dots[cell] || []).push(x, y);
        }
      }
    }

    function fits(box, margin, among) {
      if (box[0] < 3 || box[1] < 3 || box[2] > wide - 3 || box[3] > high - 3) return false;
      return !(among || taken.concat(marks)).some(function (b) {
        return box[0] - margin < b[2] && box[2] + margin > b[0] &&
          box[1] - margin < b[3] && box[3] + margin > b[1];
      });
    }

    /* Whether a town's dot has room here: on no name and no plate, off the
     * other markers by `beside_` of their size, and not where it would take
     * another's name. */
    function dotFits(x, y, radius, beside_) {
      return fits([x - radius, y - radius, x + radius, y + radius], 0, taken) &&
        marks.every(function (b) {
          return Math.hypot((b[0] + b[2]) / 2 - x, (b[1] + b[3]) / 2 - y) >=
            (b[2] - b[0]) / 2 * (beside_ || 1) + radius;
        }) && besideOwn.every(function (name) { return offBox(name.box, x, y) >= name.own + TOLD_APART; });
    }

    /* All the ground that is taken but that of the marker here, and the middles
     * of the other markers. */
    function othersThan(x, y) {
      function isOther(b) {
        return Math.abs(b[0] + b[2] - 2 * x) + Math.abs(b[1] + b[3] - 2 * y) > 0.01;
      }
      var there = marks.filter(isOther);
      return { ground: taken.filter(isOther).concat(there),
        middles: there.map(function (b) { return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; }) };
    }

    function crossings(box) {
      var count = 0;
      for (var cx = Math.floor(box[0] / CELL); cx <= Math.floor(box[2] / CELL); cx++) {
        for (var cy = Math.floor(box[1] / CELL); cy <= Math.floor(box[3] / CELL); cy++) {
          var here = dots[cx + ' ' + cy] || [];
          for (var i = 0; i < here.length; i += 2) {
            if (here[i] > box[0] && here[i] < box[2] && here[i + 1] > box[1] &&
                here[i + 1] < box[3]) count += 1;
          }
        }
      }
      return count;
    }

    /* The lower left of a name beside a marker, or null for no room. The
     * marker's own ground does not keep its own name away. A place that is as
     * near to another marker is no room: the name would be read as that one's. */
    function beside(x, y, w, h, gap) {
      var others = othersThan(x, y), best = null, least = Infinity;
      placesBeside(x, y, w, h, gap).forEach(function (at, order) {
        var box = [at[0], at[1], at[0] + w, at[1] + h];
        if (!fits(box, 1, others.ground) || goesAstray(box, x, y, others.middles)) return;
        var cost = order * 0.8 + crossings(box) * 1.5;
        if (cost < least) { best = box; least = cost; }
      });
      if (best) takeName(best, null, x, y);
      return best;
    }

    /* The ground of a name and of its leader. */
    function takeLeader(box, line) { [box].concat(boxesAlong(line)).forEach(function (b) { taken.push(b); }); }

    /* The ground of a marker's name, and of its leader where it has one. */
    function takeName(box, line, x, y) {
      if (line) { takeLeader(box, line); return; }
      taken.push(box);
      besideOwn.push({ box: box, own: offBox(box, x, y) });
    }

    /* What takes everything placed from now on off the board again. */
    function held() {
      var rows = [taken, marks, besideOwn], counts = rows.map(function (row) { return row.length; });
      return function () { rows.forEach(function (row, i) { row.length = counts[i]; }); };
    }

    /* How much ground a ring covers on this map, in square points. */
    function groundOf(line) {
      return lineArea(lineOf(drawn(line, 0))) / 2;
    }

    /* The lower left of a name a little way off a marker, ring by ring. On a
     * phone's map the rings are closer in: a leader a third of the map long
     * leads nowhere. */
    function placesOff(x, y, w, h, radius) {
      return LEADER_REACHES.map(function (off) {
        var reach = radius + Math.max(off * Math.min(1, wide / 400), 8);
        /* the leader meets the name at its nearest corner, or at the middle of
         * its nearest side */
        return LEADER_TURNS.map(function (turn) {
          var dx = reach * Math.cos(turn * RADIAN), dy = reach * Math.sin(turn * RADIAN);
          return [x + dx - w * (dx > 1 ? 0 : dx < -1 ? 1 : 0.5), y + dy - h * (dy > 1 ? 0 : dy < -1 ? 1 : 0.5)];
        });
      });
    }

    /* A name a little way off its marker and the leader that ties the two,
     * { box, line }, or null for no room. The leader runs over no name, no
     * plate and no other marker. */
    function withLeader(x, y, w, h, radius) {
      var others = othersThan(x, y);
      /** @type {any} */
      var found = null;
      if (others.middles.some(function (at) { return Math.hypot(at[0] - x, at[1] - y) < LEADER_TELLS; })) return null;
      placesOff(x, y, w, h, radius).some(function (ring) {
        var least = Infinity;
        ring.forEach(function (at, order) {
          var box = [at[0], at[1], at[0] + w, at[1] + h];
          if (!fits(box, 1)) return;
          var line = leaderTo(box, x, y, radius);
          var cost = order * 0.8 + crossings(box) * 1.5 + (goesAstray(box, x, y, others.middles) ? 4 : 0);
          if (cost < least && !others.ground.some(function (b) { return lineMeets(line, b); })) {
            found = { box: box, line: line };
            least = cost;
          }
        });
        return !!found;
      });
      if (found) takeName(found.box, found.line, x, y);
      return found;
    }

    /* Where a name that has to be written covers least, on a map with no room
     * for it: inside the frame and off its own marker, with a leader where it
     * is not beside it or another marker is as near. */
    function leastCovering(x, y, w, h, gap, radius) {
      var others = othersThan(x, y), own = [x - radius, y - radius, x + radius, y + radius];
      var near = placesBeside(x, y, w, h, gap), least = Infinity;
      /** @type {any} */
      var found = null;
      [].concat.apply(near, placesOff(x, y, w, h, radius)).forEach(function (at, order) {
        var px = Math.min(Math.max(at[0], 3), Math.max(wide - 3 - w, 3));
        var py = Math.min(Math.max(at[1], 3), Math.max(high - 3 - h, 3));
        var box = [px, py, px + w, py + h], line = null;
        if (sharedGround(box, own) > 0) return;
        var cost = others.ground.reduce(function (sum, b) { return sum + sharedGround(box, b); }, 0) * 4 + order * 0.01;
        if (order >= near.length || goesAstray(box, x, y, others.middles)) {
          line = leaderTo(box, x, y, radius);
          cost += Math.hypot(line[2] - line[0], line[3] - line[1]) * 0.2 +
            others.ground.filter(function (b) { return lineMeets(line, b); }).length * 3 +
            /* one too short to see says nothing */
            (order < near.length ? 40 : 0);
        }
        if (cost < least) { found = { box: box, line: line }; least = cost; }
      });
      if (found) takeName(found.box, found.line, x, y);
      return found;
    }

    /* The middle of a name on an area: well inside it, clear of its edge. The
     * middle itself is on the area. A name with most of its letters there and
     * its middle over the border was read as the neighbour's. */
    function inside(lines, w, h, need) {
      var parts = lines.map(function (line) { return drawn(line, 1.2); });
      var every = [].concat.apply([], parts);
      var xs = every.map(function (at) { return at[0]; }), ys = every.map(function (at) { return at[1]; });
      function least(values) { return values.reduce(function (a, b) { return Math.min(a, b); }, Infinity); }
      function most(values) { return values.reduce(function (a, b) { return Math.max(a, b); }, -Infinity); }
      var x0 = Math.max(least(xs), w / 2 + 3), x1 = Math.min(most(xs), wide - w / 2 - 3);
      var y0 = Math.max(least(ys), h / 2 + 3), y1 = Math.min(most(ys), high - h / 2 - 3);
      if (x1 < x0 || y1 < y0) return null;
      var shapes = parts.map(function (part) { return lineOf(part); });
      var some = every.filter(function (_, i) { return i % Math.max(1, Math.floor(every.length / 400)) === 0; });
      var spots = [];
      spread(y0, y1, 17).forEach(function (cy) {
        spread(x0, x1, 17).forEach(function (cx) {
          /* how much of the name's own box lies on the area */
          var held = 0;
          [-0.48, -0.24, 0, 0.24, 0.48].forEach(function (fx) {
            if (insideAny(cx + fx * w, cy - 0.4 * h, shapes)) held += 0.1;
            if (insideAny(cx + fx * w, cy + 0.4 * h, shapes)) held += 0.1;
          });
          if (held < need - 1e-9 || !insideAny(cx, cy, shapes)) return;
          /* and how far its middle is from the edge */
          var edge = Infinity;
          some.forEach(function (at) {
            edge = Math.min(edge, (cx - at[0]) * (cx - at[0]) + (cy - at[1]) * (cy - at[1]));
          });
          spots.push({ x: cx, y: cy, score: held * 60 + Math.min(Math.sqrt(edge), 60) * 0.55 });
        });
      });
      spots.sort(function (a, b) { return b.score - a.score; });
      /* beside a marker only where the area has no other room for it: the name of
       * the district beside a site's star was read as the site's */
      var found = null;
      [AREA_OFF, 1].some(function (off) {
        return spots.some(function (spot) {
          var box = [spot.x - w / 2, spot.y - h / 2, spot.x + w / 2, spot.y + h / 2];
          if (!fits(box, 1) || !fits(box, off, marks)) return false;
          take(box[0], box[1], box[2], box[3]);
          found = [spot.x, spot.y];
          return true;
        });
      });
      return found;
    }

    /* The middle and the angle of a name that follows a line, or null: a
     * stretch as long as the name, straight enough to be read along, with the
     * name set just above it. The line's meanders are smoothed out first: a
     * name follows the river, not each of its bends. */
    function along(line, w, h) {
      var raw = drawn(line, 0.5), far = distances(raw);
      if (raw.length < 2 || far[far.length - 1] < w) return null;
      var course = [];
      for (var at = 0; at < far[far.length - 1]; at += 2) course.push(pointAt(raw, far, at));
      var reach = Math.max(1, Math.min(Math.floor(course.length / 6), Math.floor(h * 1.6)));
      var sums = [[0, 0]];
      course.forEach(function (point, i) {
        sums.push([sums[i][0] + point[0], sums[i][1] + point[1]]);
      });
      var smooth = course.map(function (_, i) {
        var low = Math.max(i - reach, 0), top = Math.min(i + reach + 1, course.length);
        return [(sums[top][0] - sums[low][0]) / (top - low), (sums[top][1] - sums[low][1]) / (top - low)];
      });
      far = distances(smooth);
      var length = far[far.length - 1], best = null, leastCost = Infinity;
      if (length < w * 1.1) return null;
      for (var start = 0; start < length - w; start += Math.max(w * 0.35, 6)) {
        var nine = spread(start, start + w, 9).map(pointOnCourse);
        if (nine.some(outOfFrame)) continue;
        var dx = nine[8][0] - nine[0][0], dy = nine[8][1] - nine[0][1], chord = Math.hypot(dx, dy);
        if (chord < 0.86 * w) continue;
        var angle = Math.atan2(dy, dx);
        if (angle > Math.PI / 2) angle -= Math.PI; else if (angle < -Math.PI / 2) angle += Math.PI;
        var cos = Math.cos(angle), sin = Math.sin(angle);
        var mx = mean(nine, 0), my = mean(nine, 1), rise = 0;
        /* above the highest the line itself rises off the chord */
        for (var i = 0; i < raw.length; i++) {
          var tx = raw[i][0] - mx, ty = raw[i][1] - my, off = ty * cos - tx * sin;
          if (off > rise && off < h * 2.5 && Math.abs(tx * cos + ty * sin) < w / 2) rise = off;
        }
        mx -= sin * (rise + 1.6 + h / 2);
        my += cos * (rise + 1.6 + h / 2);
        var boxes = spread(-w / 2, w / 2, Math.max(3, Math.floor(w / h) + 1)).map(boxAlong(mx, my, cos, sin, h));
        if (!boxes.every(clearByHalf)) continue;
        var cost = (1 - chord / w) * 60 + Math.abs(angle) * 4 + rise;
        boxes.forEach(function (box) { cost += crossings(box) * 0.6; });
        if (cost < leastCost) { best = { x: mx, y: my, angle: angle, boxes: boxes }; leastCost = cost; }
      }
      if (best) best.boxes.forEach(function (box) { take(box[0], box[1], box[2], box[3]); });
      return best;

      function pointOnCourse(d) { return pointAt(smooth, far, d); }
    }

    function outOfFrame(point) {
      return point[0] < 4 || point[0] > wide - 4 || point[1] < 4 || point[1] > high - 4;
    }
    function clearByHalf(box) { return fits(box, 0.5); }
    function boxAlong(mx, my, cos, sin, h) {
      return function (d) {
        return [mx + cos * d - h * 0.55, my + sin * d - h * 0.55,
          mx + cos * d + h * 0.55, my + sin * d + h * 0.55];
      };
    }

    return { wide: wide, high: high, taken: taken, marks: marks, take: take, mark: mark, avoid: avoid, fits: fits,
      dotFits: dotFits, takeLeader: takeLeader, withLeader: withLeader, leastCovering: leastCovering,
      crossings: crossings, beside: beside, inside: inside, along: along, groundOf: groundOf, held: held };
  }

  function mean(points, k) {
    return points.reduce(function (sum, point) { return sum + point[k]; }, 0) / points.length;
  }

  /* How far along a line each of its points is. */
  function distances(points) {
    var far = [0];
    for (var i = 1; i < points.length; i++) {
      far.push(far[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    return far;
  }

  function pointAt(points, far, d) {
    var low = 0, top = far.length - 1;
    while (top - low > 1) {
      var half = (low + top) >> 1;
      if (far[half] <= d) low = half; else top = half;
    }
    var gap = far[top] - far[low], t = gap > 0 ? Math.min(1, Math.max(0, (d - far[low]) / gap)) : 0;
    return [points[low][0] + (points[top][0] - points[low][0]) * t,
      points[low][1] + (points[top][1] - points[low][1]) * t];
  }

  /* ------------------------------------------------------------ the frame */

  /* The shapes of the table's markers, `size` points across as matplotlib
   * draws them, with the white edge that lifts them off the ground. */
  function mapMarker(x, y, shape, size, fill, edge, edgeWidth) {
    var r = size / 2, d = '', paint = { fill: fill, stroke: edge || 'none', 'stroke-width': edgeWidth || 0,
      'stroke-linejoin': 'miter' };
    if (shape === '*') {
      for (var k = 0; k < 10; k++) {
        var reach = k % 2 ? r * 0.381966 : r, turn = k * Math.PI / 5;
        d += (k ? 'L' : 'M') + tenth(x + reach * Math.sin(turn), 100) + ' ' + tenth(y - reach * Math.cos(turn), 100);
      }
    } else if (shape === '^') {
      d = 'M' + tenth(x, 100) + ' ' + tenth(y - r, 100) + 'l' + r + ' ' + size + 'h' + -size;
    } else if (shape === 's') {
      d = 'M' + tenth(x - r, 100) + ' ' + tenth(y - r, 100) + 'h' + size + 'v' + size + 'h' + -size;
    } else if (shape === 'D') {
      var half = size * Math.SQRT1_2;
      d = 'M' + tenth(x, 100) + ' ' + tenth(y - half, 100) + 'l' + half + ' ' + half + 'l' + -half + ' ' + half +
        'l' + -half + ' ' + -half;
    } else {
      return svgEl('circle', Object.assign({ cx: tenth(x, 100), cy: tenth(y, 100),
        r: shape === '.' ? r / 2 : r }, paint));
    }
    return svgEl('path', Object.assign({ d: d + 'Z' }, paint));
  }

  function tenth(value, parts) {
    var p = parts || 10;
    return Math.round(value * p) / p;
  }

  /* The marker a kind of thing has on every map: [shape, colour, size]. */
  function markerStyle(kind) {
    var known = mapTable().markers;
    return known[kind] || known.other;
  }

  /* The map inside one frame: MapSheet in the Python engine, without its
   * page. `spec`: `host`, a group whose units are points and whose origin is
   * the frame's upper left corner; `page`, the page of mapPage or reportPage
   * it lies on; `wide` and `high`, the frame in points;
   * `box`, the ground it shows, in degrees; for a map in a UTM zone's metres
   * `zone` and `extent`, the frame's limits in them; `right`, the points of
   * page to the right of the frame; and `plain`, for a map that carries nothing
   * of the region. */
  function mapFrame(spec) {
    var box = spec.box, wide = spec.wide, high = spec.high, zone = spec.zone || null;
    var extent = spec.extent || box;
    var table = mapTable(), colours = table.colours, sizes = Object.assign({}, table.type);
    Object.keys(sizes).forEach(function (kind) { sizes[kind] = nameSize(spec.page, sizes[kind]); });
    var dots = TOWN_DOTS.map(function (dot) { return tenth(dot * spec.page.names, 100); });
    var widthKm = zone ? (extent[2] - extent[0]) / 1000 : boxWidthKm(box);
    var detail = detailFor(widthKm);
    var ground = !spec.plain && groundCovers(box) ? theGround() : null;
    var kx = wide / (extent[2] - extent[0]), ky = high / (extent[3] - extent[1]);
    var waits = [], cornersTaken = [];
    /* the towns whose dot has its ground already, and those with a name */
    var townsKept = [], townsNamed = [];
    /* whether names are only being tried on the board: see onTrial */
    var trying = false;
    /* whether anything on the map is the boundaries': a border, the name of a
     * district or a chiefdom, or the thumbnail of the country */
    var bounded = false;

    /* longitude and latitude to points from the frame's lower left */
    function toPoints(lon, lat) {
      if (!zone) return [(lon - extent[0]) * kx, (lat - extent[1]) * ky];
      var at = C.geographicToUtm(lat, lon, zone);
      return [(at.easting - extent[0]) * kx, (at.northing - extent[1]) * ky];
    }
    var board = nameBoard(wide, high, toPoints);

    /* Whether a spot of the frame, in points from its lower left, lies on the
     * land, on the country or across its border: read from a grid of about
     * three points, which is enough for a name to keep off a shore by. */
    var masks = {}, columns = Math.max(2, Math.round(wide / 3)), rows = Math.max(2, Math.round(high / 3));
    function lies(on, x, y) {
      if (!masks[on]) {
        masks[on] = gridOn(ground[on], spread(box[0], box[2], columns), spread(box[1], box[3], rows));
      }
      var column = Math.round(x / wide * (columns - 1)), row = Math.round(y / high * (rows - 1));
      return column >= 0 && row >= 0 && column < columns && row < rows &&
        masks[on][row * columns + column] === 1;
    }

    /* a little more than the frame shows: what a line is cut to */
    var over = [(box[2] - box[0]) * 0.05 + 0.0005, (box[3] - box[1]) * 0.05 + 0.0005];
    var near = [box[0] - over[0], box[1] - over[1], box[2] + over[0], box[3] + over[1]];

    clipSeq += 1;
    var clipId = 'gwt-map-' + clipSeq;
    spec.host.appendChild(svgEl('clipPath', { id: clipId }, [
      svgEl('rect', { x: 0, y: 0, width: tenth(wide), height: tenth(high) })]));
    var held = svgEl('g', { 'clip-path': 'url(#' + clipId + ')' });
    spec.host.appendChild(held);
    /* from the ground up; only the data answers the pointer */
    var layer = {};
    ['ground', 'data', 'grid', 'over', 'marks', 'names'].forEach(function (name) {
      layer[name] = svgEl('g', name === 'data' ? null : { 'pointer-events': 'none' });
      held.appendChild(layer[name]);
    });
    layer.top = svgEl('g', { 'pointer-events': 'none' });
    spec.host.appendChild(layer.top);

    /* --- lines and outlines --- */

    /* Part of a line as path data. A point within a third of a point of the
     * last one drawn is left out: it is a tenth of a millimetre on paper, and
     * the country's rivers have sixty thousand of them. */
    function trace(at, from, to, closed) {
      var d = '', lastX = 0, lastY = 0;
      for (var i = from; i < to; i += 2) {
        var x, y;
        if (zone) {
          var point = toPoints(at[i], at[i + 1]);
          x = point[0]; y = high - point[1];
        } else {
          x = (at[i] - extent[0]) * kx; y = high - (at[i + 1] - extent[1]) * ky;
        }
        if (i > from && i < to - 2 && Math.abs(x - lastX) < 0.35 && Math.abs(y - lastY) < 0.35) continue;
        d += (i > from ? 'L' : 'M') + Math.round(x * 10) / 10 + ' ' + Math.round(y * 10) / 10;
        lastX = x; lastY = y;
      }
      return closed ? d + 'Z' : d;
    }

    function within(b) {
      return b[0] >= near[0] && b[1] >= near[1] && b[2] <= near[2] && b[3] <= near[3];
    }

    function areaPath(lines) {
      var d = '';
      lines.forEach(function (line) {
        if (!boxesMeet(line.box, near)) return;
        var at = within(line.box) ? line.at : clippedRing(line.at, near);
        if (at.length > 4) d += trace(at, 0, at.length, true);
      });
      return d;
    }

    function linePath(lines) {
      var d = '';
      lines.forEach(function (line) {
        if (!boxesMeet(line.box, near)) return;
        var at = line.at, last = at.length - 2, start = -1;
        if (within(line.box)) { d += trace(at, 0, at.length); return; }
        for (var i = 0; i < last; i += 2) {
          var seen = Math.min(at[i], at[i + 2]) <= near[2] && Math.max(at[i], at[i + 2]) >= near[0] &&
            Math.min(at[i + 1], at[i + 3]) <= near[3] && Math.max(at[i + 1], at[i + 3]) >= near[1];
          if (seen && start < 0) start = i;
          if (!seen && start >= 0) { d += trace(at, start, i + 2); start = -1; }
        }
        if (start >= 0) d += trace(at, start, at.length);
      });
      return d;
    }

    function fill(host, lines, paint) {
      var d = areaPath(lines);
      if (!d) return null;
      var path = svgEl('path', Object.assign({ d: d, 'fill-rule': 'evenodd' }, paint));
      host.appendChild(path);
      return path;
    }

    function stroke(host, lines, colour, width, paint) {
      var d = linePath(lines);
      if (!d) return;
      host.appendChild(svgEl('path', Object.assign({ d: d, fill: 'none', stroke: colour,
        'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, paint)));
    }

    /* A dash pattern is in points, as the table writes it. */
    function dashed(kind) {
      return { 'stroke-dasharray': table.dashes[kind].join(' '), 'stroke-linecap': 'butt' };
    }

    /* --- the ground --- */

    function relief(host, which, strength) {
      var picture = svgEl('image', { 'data-relief': which, preserveAspectRatio: 'none',
        opacity: which === 'tint' ? 0.75 : null });
      host.appendChild(picture);
      function put() {
        var crop = reliefCrop(which, near, spec.dots || 1000, strength);
        if (!crop) { picture.remove(); return; }
        var b = crop.box, nw = toPoints(b[0], b[3]), ne = toPoints(b[2], b[3]);
        var sw = toPoints(b[0], b[1]), se = toPoints(b[2], b[1]);
        /* The picture is square to the meridians and a UTM frame is not
         * quite: it is turned and sheared to fit its corners, which over a
         * survey is right to a few metres, and a cell of it is 165. */
        var across = [(ne[0] - nw[0] + se[0] - sw[0]) / 2, (nw[1] - ne[1] + sw[1] - se[1]) / 2];
        var down = [(sw[0] - nw[0] + se[0] - ne[0]) / 2, (nw[1] - sw[1] + ne[1] - se[1]) / 2];
        var midX = (nw[0] + ne[0] + sw[0] + se[0]) / 4, midY = high - (nw[1] + ne[1] + sw[1] + se[1]) / 4;
        picture.setAttribute('href', crop.href);
        if (zone) {
          picture.setAttribute('width', '100');
          picture.setAttribute('height', '100');
          picture.setAttribute('transform', 'matrix(' + [across[0] / 100, across[1] / 100, down[0] / 100,
            down[1] / 100, midX - across[0] / 2 - down[0] / 2, midY - across[1] / 2 - down[1] / 2].join(' ') + ')');
        } else {
          picture.setAttribute('x', String(tenth(midX - across[0] / 2, 100)));
          picture.setAttribute('y', String(tenth(midY - down[1] / 2, 100)));
          picture.setAttribute('width', String(tenth(across[0], 100)));
          picture.setAttribute('height', String(tenth(down[1], 100)));
        }
      }
      if (reliefPictures) put(); else waits.push(loadRelief().then(put));
    }

    /* The sea, the land on it and, on a reference map, the wash of colour. */
    function drawGround(options) {
      var land = (options || {}).land || MAP_LAND;
      layer.ground.appendChild(svgEl('rect', { x: 0, y: 0, width: tenth(wide), height: tenth(high),
        fill: ground ? MAP_SEA : land }));
      if (!ground) return;
      fill(layer.ground, ground.land, { fill: land, 'data-ground': 'land' });
      if ((options || {}).reliefColour) relief(layer.ground, 'tint');
    }

    /* What lies over the data: the ground across the border, the shading, the
     * water, the roads and the borders. `thematic` is a map whose colours are
     * its subject: the ground across the border is outside the data there, and
     * is painted out. `surface` is a survey's, which goes over the water, whose
     * edge is no better placed than the pegs are, and under the roads. */
    function reference(options) {
      var o = Object.assign({ borders: ['chiefdom', 'district'], roads: true, rivers: true }, options);
      var top = layer.over;
      if (!ground) {
        if (o.surface) top.appendChild(o.surface);
        return;
      }
      if (o.thematic) fill(top, ground.abroad, { fill: MAP_FOREIGN_LAND, 'data-ground': 'abroad' });
      var strength = o.relief === undefined
        ? table.relief[o.thematic ? 'thematic' : 'reference'] * reliefFades(widthKm) : o.relief;
      if (strength) relief(top, 'shade', strength);
      if (!o.thematic) {
        fill(top, ground.abroad, { fill: MAP_FOREIGN_LAND, 'fill-opacity': 0.45, 'data-ground': 'abroad' });
      }
      if (o.rivers) {
        /* under the sea and the wide water: a centre line stops at the shore */
        var named = [], unnamed = [];
        riversShown(detail).forEach(function (river) {
          (river.name ? named : unnamed).push.apply(river.name ? named : unnamed, river.lines);
        });
        stroke(top, unnamed, colours.river, detail.river_width * 0.6, { 'data-ground': 'stream' });
        stroke(top, named, colours.river, detail.river_width, { 'data-ground': 'river' });
      }
      /* the sea again, cut round the land, so that no fill and no shading
       * runs over the shore */
      top.appendChild(svgEl('path', {
        d: 'M-90-90H' + tenth(wide + 90) + 'V' + tenth(high + 90) + 'H-90Z' + areaPath(ground.land),
        'fill-rule': 'evenodd', fill: MAP_SEA, 'data-ground': 'sea' }));
      fill(top, wideWater(detail), { fill: colours.water, stroke: colours.river, 'stroke-width': 0.25,
        'data-ground': 'water' });
      if (o.surface) top.appendChild(o.surface);
      if (o.roads) {
        ['tertiary', 'secondary', 'primary', 'trunk'].forEach(function (kind) {
          var width = detail.roads[kind];
          if (!width) return;
          if (width >= 1) {
            stroke(top, ground.roads[kind], colours.road_case, width + 1, { 'stroke-opacity': 0.85 });
          }
          stroke(top, ground.roads[kind], colours[kind], width, { 'data-ground': kind });
          keepNamesOffRoad(kind, width);
        });
      }
      ['chiefdom', 'district'].forEach(function (kind) {
        if (o.borders.indexOf(kind) >= 0) drawBorder(top, kind);
      });
      bounded = bounded || ['border'].concat(o.borders).some(function (kind) {
        return drawnIn(ground.borders[kind], box);
      });
      stroke(top, ground.borders.border, colours.border_band, table.lines.border_band, { 'stroke-opacity': 0.35 });
      drawBorder(top, 'border');
      stroke(top, shoreLines(detail), colours.coast, table.lines.coast, { 'data-ground': 'coast' });
      keepNamesOff(['border'].concat(o.borders));
      ground.land.forEach(avoid);
    }

    /* The roads and the borders as lines alone, over a picture whose colours
     * are what the figure is about. The roads are all one grey, so that none
     * reads as a value or as a line the figure has found, and the shore and
     * the rivers are left to the figure: a terrain analysis has a sea and
     * streams of its own, and two sets of blue lines cannot be told apart. */
    function outline() {
      if (!ground) return;
      ['tertiary', 'secondary', 'primary', 'trunk'].forEach(function (kind) {
        var width = detail.roads[kind];
        if (!width) return;
        stroke(layer.over, ground.roads[kind], colours.road_case, width + 0.9, { 'stroke-opacity': 0.6 });
        stroke(layer.over, ground.roads[kind], colours.road_plain, width * 0.8, { 'data-ground': kind });
        keepNamesOffRoad(kind, width);
      });
      drawBorder(layer.over, 'district');
      drawBorder(layer.over, 'border');
      keepNamesOff(['district', 'border']);
    }

    function drawBorder(host, kind) {
      stroke(host, ground.borders[kind], colours[kind], table.lines[kind],
        Object.assign({ 'data-ground': kind + '-border' }, dashed(kind)));
    }

    function avoid(line) { if (boxesMeet(line.box, box)) board.avoid(line); }

    /* a name may cross a thin road and still be read, not a thick one */
    function keepNamesOffRoad(kind, width) { if (width >= 1) ground.roads[kind].forEach(avoid); }

    function keepNamesOff(kinds) {
      kinds.forEach(function (kind) { ground.borders[kind].forEach(avoid); });
    }

    /* --- the data --- */

    /* A GeoJSON area. With `title` it says its name under the pointer. */
    function area(geometry, paint, title) {
      var path = fill(layer.data, ringLines(geometry), paint);
      if (path && title) path.appendChild(svgEl('title', { text: title }));
      return path;
    }

    /* Outlines of the ground's own, filled as data. */
    function lines(rings, paint) { return fill(layer.data, rings, paint); }

    /* --- names --- */

    /* Type centred on a spot in points from the frame's lower left. */
    function write(x, y, rows, size, colour, options) {
      var o = options || {}, cy = high - y;
      var line = svgEl('text', { 'text-anchor': 'middle', 'font-size': size, fill: colour,
        'font-weight': o.weight === 'bold' ? 700 : null, 'font-style': o.slant || null,
        stroke: '#FFFFFF', 'stroke-width': o.halo || 1.9, 'stroke-opacity': 0.8,
        'stroke-linejoin': 'round', 'paint-order': 'stroke',
        'data-name': o.name || rows.join(' '), 'data-kind': o.kind || null,
        transform: o.angle ? 'rotate(' + tenth(-o.angle / RADIAN) + ' ' + tenth(x) + ' ' + tenth(cy) + ')' : null });
      rows.forEach(function (row, i) {
        var at = { x: tenth(x), y: tenth(cy + (i - (rows.length - 1) / 2) * size * 1.12 + size * 0.35) };
        if (rows.length === 1) {
          line.setAttribute('x', String(at.x));
          line.setAttribute('y', String(at.y));
          line.textContent = row;
        } else {
          line.appendChild(svgEl('tspan', { x: at.x, y: at.y, text: row }));
        }
      });
      (o.host || layer.names).appendChild(line);
    }

    /* A marker, and the ground under it kept clear of names. One with a title
     * answers the pointer, so that it says its name under it. */
    function marker_(lon, lat, shape, size, colour, options) {
      var at = toPoints(lon, lat), o = options || {}, across = tenth(size * spec.page.names, 100);
      var node = mapMarker(at[0], high - at[1], shape, across, colour, o.edge || '#FFFFFF', 1);
      if (o.title) {
        node.appendChild(svgEl('title', { text: o.title }));
        node.setAttribute('pointer-events', 'all');
      }
      if (o.kind) node.setAttribute('data-marker', o.kind);
      layer.marks.appendChild(node);
      keepClear(lon, lat, across / 2);
    }

    /* No name within `radius` points of a marker drawn here, and none that
     * would be read as this marker's when it is another's. */
    function keepClear(lon, lat, radius) {
      var at = toPoints(lon, lat);
      board.mark(at[0], at[1], radius);
    }

    /* A name beside its marker, or a little way off with a leader line. It is
     * left out where there is room for neither, and always where it could only
     * be read as another marker's. `must` writes it all the same, where it
     * covers least: the names of the site and of the recommended point are not
     * ones to leave out. With `leader` false it is beside the marker or
     * nowhere. */
    function markerName(lon, lat, text, size, colour, options) {
      var o = options || {}, gap = o.gap || 5, at = toPoints(lon, lat), x = at[0], y = at[1];
      var rows = nameRows(text, size, o.weight, wide);
      if (!rows.length || x < 0 || x > wide || y < 0 || y > high) return false;
      var w = widestOf(rows, size, o.weight) + 2, h = size * (1.05 + 1.12 * (rows.length - 1));
      var box = board.beside(x, y, w, h, gap), line = null;
      if (!box && (o.leader !== false || o.must)) {
        var here = board.marks.filter(function (b) {
          return Math.abs(b[0] + b[2] - 2 * x) + Math.abs(b[1] + b[3] - 2 * y) <= 0.01;
        });
        var radius = here.length ? Math.max.apply(null, here.map(function (b) { return (b[2] - b[0]) / 2; })) :
          Math.max(gap - 2.6, 1);
        var found = board.withLeader(x, y, w, h, radius) ||
          (o.must ? board.leastCovering(x, y, w, h, gap, radius) : null);
        if (found) { box = found.box; line = found.line; }
      }
      if (!box) return false;
      if (trying) return true;
      if (line) leader(line, colour, text);
      write(box[0] + w / 2, box[1] + h / 2, rows, size, colour, Object.assign({}, o, { name: text }));
      return true;
    }

    /* The thin line from a marker to a name that stands off it, edged in white
     * so that it can be followed over what it crosses. It lies under every
     * name. */
    function leader(line, colour, name) {
      var ends = { x1: tenth(line[0], 100), y1: tenth(high - line[1], 100),
        x2: tenth(line[2], 100), y2: tenth(high - line[3], 100) };
      layer.names.insertBefore(svgEl('g', { 'data-leader': name }, [
        svgEl('line', Object.assign({ stroke: '#FFFFFF', 'stroke-opacity': 0.8, 'stroke-width': 1.7 }, ends)),
        svgEl('line', Object.assign({ stroke: colour, 'stroke-width': 0.7 }, ends))]), layer.names.firstChild);
    }

    /* A name on an area, on one line or two, where it fits inside. */
    function areaName(lines, text, size, colour, options) {
      var o = options || {}, words = text.split(' '), forms = [[text]];
      if (words.length > 1) {
        var best = null;
        for (var i = 1; i < words.length; i++) {
          var pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
          if (!best || Math.abs(pair[0].length - pair[1].length) <
              Math.abs(best[0].length - best[1].length)) best = pair;
        }
        forms.push(best);
      }
      var shown = lines.filter(function (line) { return boxesMeet(line.box, box); });
      return shown.length > 0 && forms.some(function (rows) {
        var w = widestOf(rows, size, o.weight, o.slant) + 2, h = size * 1.12 * rows.length;
        var at = board.inside(shown, w, h, o.need || 0.6);
        if (at) write(at[0], at[1], rows, size, colour, o);
        bounded = bounded || !!at;
        return !!at;
      });
    }

    /* The towns to this rank on this map, largest first, and where. */
    function townsHere(rank) {
      return ground.places.filter(function (place) {
        return place.rank <= rank && (place.home || place.rank <= 1) && place.lon > box[0] && place.lon < box[2] &&
          place.lat > box[1] && place.lat < box[3];
      }).map(function (place) { return { place: place, at: toPoints(place.lon, place.lat) }; });
    }

    /* The ground of the capital's and the district headquarters' dots, before
     * any name is written. A reader finds a place by them. A town stands on one
     * spot, while the name of a site or of a district can go to any side of it.
     * One is left out only where the site's star, which fills about six tenths
     * of its ground, would hide it. */
    function keepHeadquarters() {
      if (!ground) return;
      townsHere(1).forEach(function (town) {
        var radius = dots[town.place.rank] / 2;
        if (!town.place.home || !board.dotFits(town.at[0], town.at[1], radius, 0.6)) return;
        board.mark(town.at[0], town.at[1], radius);
        townsKept.push(town.place);
      });
    }

    /* The towns and villages, largest first, as many as can be read. */
    function places(options) {
      if (!ground) return;
      var o = options || {}, most = o.most === undefined ? detail.places : o.most, shown = 0;
      townsHere(o.rank === undefined ? detail.place_rank : o.rank).forEach(function (town) {
        if (shown < most && nameTown(town)) shown += 1;
      });
    }

    /* One town, its dot and its name, if there is room for both. */
    function nameTown(town) {
      var place = town.place, at = town.at, dot = dots[place.rank], kept = townsKept.indexOf(place) >= 0;
      if (townsNamed.indexOf(place) >= 0) return true;
      if (!kept && !board.dotFits(at[0], at[1], dot / 2)) return false;
      var tone = !place.home ? colours.country_name : place.rank < 3 ? colours.town : colours.village;
      var size = [sizes.capital, sizes.city, sizes.town, sizes.village][place.rank];
      if (!markerName(place.lon, place.lat, place.name, size, tone,
        { weight: place.rank ? null : 'bold', gap: dot / 2 + 2.6, kind: 'place', leader: kept })) return false;
      if (!kept) board.mark(at[0], at[1], dot / 2);
      townsNamed.push(place);
      if (trying) return true;
      layer.marks.appendChild(mapMarker(at[0], high - at[1], place.rank ? 'o' : 's', dot,
        place.rank === 1 || place.rank === 2 ? '#FFFFFF' : tone, place.rank < 3 ? tone : null, 0.9));
      return true;
    }

    function riverNames(options) {
      if (!ground) return;
      var most = (options || {}).most || detail.river_names, size = sizes.river, shown = 0;
      ground.rivers.filter(function (river) { return river.name.length > 2; }).map(function (river) {
        return { river: river, shown: river.lines.reduce(function (sum, line) {
          return sum + lengthShown(line);
        }, 0) };
      }).filter(function (row) { return row.shown > 0; })
        .sort(function (a, b) { return b.shown - a.shown; })
        .forEach(function (row) {
          if (shown >= most) return;
          var w = typeWidth(row.river.name, size, null, 'italic') + 3;
          var named = row.river.lines.filter(function (line) { return boxesMeet(line.box, box); })
            .sort(function (a, b) { return b.at.length - a.at.length; })
            .some(function (line) {
              var at = board.along(line, w, size);
              if (at) {
                write(at.x, at.y, [row.river.name], size, colours.river_name,
                  { slant: 'italic', angle: at.angle, halo: 1.6, kind: 'river' });
              }
              return !!at;
            });
          if (named) shown += 1;
        });
    }

    function lengthShown(line) {
      if (!boxesMeet(line.box, box)) return 0;
      var here = 0;
      for (var i = 0; i < line.at.length; i += 2) {
        if (line.at[i] > box[0] && line.at[i] < box[2] &&
            line.at[i + 1] > box[1] && line.at[i + 1] < box[3]) here += 1;
      }
      return here > 1 ? lineKm(line) * here / (line.at.length / 2) : 0;
    }

    /* The districts, the lit ones first and in the site's red, and the
     * headquarters' names. A district with little more ground than its name
     * covers is named beside it, and those and the headquarters come first: few
     * places will do for them. The other names have a whole district to stand
     * in. */
    function districtNames(home) {
      if (!ground) return;
      var lit = home || [], size = sizes.district, rows = ground.districts.map(function (district) {
        var isHome = lit.indexOf(district.name.toLowerCase()) >= 0, big = largestLine(district.rings);
        var colour = isHome ? MAP_SITE : colours.district_name;
        return { home: isHome, size: lineArea(big),
          small: board.groundOf(big) <= 3 * typeWidth(district.name, size, 'bold') * size * 1.12,
          inside: function () {
            return areaName(district.rings, district.name, size, colour,
              { weight: 'bold', need: 0.7, kind: 'district' });
          },
          beside: function () { return outsideName(district.rings, district.name, size, colour); } };
      });
      crowdedNames(rows.filter(function (row) { return row.small; })
        .sort(function (a, b) { return a.size - b.size; }).map(function (row) { return row.beside; }));
      rows.filter(function (row) { return !row.small; })
        .sort(function (a, b) { return a.home !== b.home ? (a.home ? -1 : 1) : b.size - a.size; })
        .forEach(function (row) { if (!row.inside()) row.beside(); });
    }

    /* The headquarters' names, and those of the `small` districts, given as what
     * names each, the smallest first. On the Freetown peninsula they all want
     * the same ground, and which of them find room turns on which goes first. So
     * a few orders are tried, and the one that leaves out least is drawn. A
     * headquarters weighs more than a district: a reader finds a place by it. */
    function crowdedNames(small) {
      var towns = townsHere(1).filter(function (town) { return townsKept.indexOf(town.place) >= 0; })
        .map(function (town) { return { weight: 2, name: function () { return nameTown(town); } }; });
      var areas = small.map(function (name) { return { weight: 1, name: name }; });
      var best = towns, least = Infinity;
      [towns.slice(0, 1).concat(areas, towns.slice(1)), areas.slice(0, 1).concat(towns, areas.slice(1)),
        towns.concat(areas)].some(function (order) {
        var lost = onTrial(function () {
          return order.reduce(function (sum, one) { return sum + (one.name() ? 0 : one.weight); }, 0);
        });
        if (lost < least) { best = order; least = lost; }
        return !lost;
      });
      best.forEach(function (one) { one.name(); });
    }

    /* What `place` returns. The names it places are tried on the board, and not
     * drawn. */
    function onTrial(place) {
      var back = board.held(), named = townsNamed.length;
      trying = true;
      var got = place();
      trying = false;
      townsNamed.length = named;
      back();
      return got;
    }

    /* The chiefdoms of a local map, largest first, each only where its name
     * has room on it. */
    function chiefdomNames() {
      if (!ground) return;
      ground.chiefdoms.filter(function (area_) {
        return area_.rings.some(function (ring) { return lineReachesBox(ring, box); });
      }).map(function (area_) {
        return { name: area_.name, rings: area_.rings, size: lineArea(largestLine(area_.rings)) };
      }).sort(function (a, b) { return b.size - a.size; }).forEach(function (area_) {
        areaName(area_.rings, C.chiefdomLabel(area_.name), sizes.chiefdom, colours.chiefdom_name,
          { slant: 'italic', need: 0.85, kind: 'chiefdom' });
      });
    }

    /* A name an area is too small for, set beside it with a leader. On ground
     * of the country it would say that ground is its own, so it stands at sea or
     * abroad, in two rows or in three, and its leader runs over no other name.
     * The leader starts in the middle of the area, or elsewhere on it where the
     * site's own marker or name stands in the way. */
    function outsideName(lines, text, size, colour) {
      var big = largestLine(lines), b = big.box, starts = [middleOf(big)];
      [0.5, 0.25, 0.75].forEach(function (u) {
        [0.5, 0.25, 0.75].forEach(function (v) {
          var at = [b[0] + (b[2] - b[0]) * u, b[1] + (b[3] - b[1]) * v];
          if (insideLine(at[0], at[1], big)) starts.push(at);
        });
      });
      var spots = starts.map(function (at) { return toPoints(at[0], at[1]); });
      /* the nearest place first, from whichever of these spots it is near: with
       * all the places round the middle tried before the next spot, a name
       * stood a quarter of the map away */
      return [16, 26, 38, 52, 68, 86, 106].some(function (far) {
        return spots.some(function (at) { return nameFrom(at, far * Math.min(1, wide / 400), text, size, colour); });
      });
    }

    /* The outside name whose leader starts at this spot, if one has room. The
     * leader is shorter on a phone's map: a third of the map long, it leads
     * nowhere. */
    function nameFrom(at, reach, text, size, colour) {
      if (!(at[0] > 6 && at[0] < wide - 6 && at[1] > 6 && at[1] < high - 6)) return false;
      var words = text.split(' ');
      var forms = words.length < 3 ? [[text]] : [[words.slice(0, -1).join(' '), words[words.length - 1]], words];
      return forms.some(function (rows) {
        var w = widestOf(rows, size, 'bold') + 2, h = size * 1.12 * rows.length;
        return [200, 180, 225, 160, 240, 255, 140, 20, 340, 45, 315, 90, 270].some(function (turn) {
          var cos = Math.cos(turn * RADIAN), sin = Math.sin(turn * RADIAN);
          var cx = at[0] + cos * (reach + w / 2 * Math.abs(cos)), cy = at[1] + sin * (reach + h / 2 * Math.abs(sin));
          cx = Math.min(Math.max(cx, 3.5 + w / 2), wide - 3.5 - w / 2);
          var spot = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
          if (!board.fits(spot, 1.5) || board.crossings(spot) > 3) return false;
          var claimed = spread(spot[0], spot[2], 5).some(function (x) {
            return spread(spot[1], spot[3], 3).some(function (y) { return lies('country', x, y); });
          });
          if (claimed) return false;
          var line = [at[0], at[1], Math.min(Math.max(at[0], spot[0]), spot[2]),
            Math.min(Math.max(at[1], spot[1]), spot[3])];
          if (Math.hypot(line[2] - at[0], line[3] - at[1]) < 8 ||
            board.taken.some(function (box_) { return lineMeets(line, box_); })) return false;
          board.takeLeader(spot, line);
          if (trying) return true;
          leader(line, colour, text);
          write(cx, cy, rows, size, colour, { weight: 'bold', name: text, kind: 'district' });
          bounded = true;
          return true;
        });
      });
    }

    /* Guinea, Liberia and the ocean, on the ground they name. The bundled
     * ground has one outline for the two neighbours. Their border lies between
     * Foya in Liberia, 8.36 north, and Nongoa in Guinea, 8.51 north, and falls
     * away to the south east of there: neither name is written near it. */
    function countryNames() {
      if (!ground) return;
      wideName('GUINEA', [-10.9, 10.2], function (lon, lat) { return lat > 8.6; });
      wideName('LIBERIA', [-10.2, 6.95], function (lon, lat) { return lat < (lon < -10 ? 8.3 : 8); });
      var sea = [], land = [];
      spread(0, high, 36).forEach(function (y) {
        spread(0, wide, 36).forEach(function (x) { (lies('land', x, y) ? land : sea).push({ at: [x, y] }); });
      });
      if (sea.length > 0.06 * 36 * 36) seaName(sea, land);
    }

    /* A country's name, letters apart, as near `target` as there is room on
     * the ground that `isIts` says is that country's. */
    function wideName(text, target, isIts) {
      var spaced = text.split('').join(' '), size = sizes.country, w = typeWidth(spaced, size, 'bold') + 4;
      var want = toPoints(target[0], target[1]), least = Infinity;
      /** @type {any} */
      var best = null;
      spread(0, high, 34).forEach(function (y) {
        spread(0, wide, 34).forEach(function (x) {
          var far = Math.hypot(x - want[0], y - want[1]);
          if (far >= least) return;
          var spot = [x - w / 2, y - size, x + w / 2, y + size];
          if (!board.fits(spot, 2)) return;
          far += board.crossings(spot) * 12;
          var lat = box[1] + y / high * (box[3] - box[1]);
          if (far >= least || !spread(x - w / 2, x + w / 2, 5).every(function (at) {
            return lies('abroad', at, y) && isIts(box[0] + at / wide * (box[2] - box[0]), lat);
          })) return;
          best = { at: [x, y], spot: spot };
          least = far;
        });
      });
      if (!best) return;
      board.take(best.spot[0], best.spot[1], best.spot[2], best.spot[3]);
      write(best.at[0], best.at[1], [spaced], size, colours.country_name,
        { weight: 'bold', name: text, kind: 'country' });
    }

    function seaName(sea, land) {
      var rows = ['Atlantic', 'Ocean'], size = sizes.sea;
      var w = typeWidth(rows[0], size, null, 'italic') + 6, h = size * 2.4;
      sea.forEach(function (spot) {
        spot.far = Infinity;
        land.forEach(function (other) {
          var dy = (spot.at[1] - other.at[1]) * 1.4, dx = spot.at[0] - other.at[0];
          spot.far = Math.min(spot.far, dx * dx + dy * dy);
        });
        spot.far = Math.sqrt(spot.far);
      });
      sea.sort(function (a, b) { return Math.min(b.far, 70) - Math.min(a.far, 70); });
      for (var i = 0; i < sea.length && sea[i].far >= w / 2; i++) {
        var at = sea[i].at, spot = [at[0] - w / 2, at[1] - h / 2, at[0] + w / 2, at[1] + h / 2];
        if (!board.fits(spot, 2) || !openSea(at)) continue;
        board.take(spot[0], spot[1], spot[2], spot[3]);
        write(at[0], at[1], rows, size, colours.sea_name, { slant: 'italic', halo: 1.2, kind: 'sea' });
        return;
      }
    }

    /* Whether a place at sea is the ocean and not an estuary. The coast faces
     * south-west, so from the ocean nothing but water lies that way. */
    function openSea(at) {
      var lon = box[0] + at[0] / wide * (box[2] - box[0]), lat = box[1] + at[1] / high * (box[3] - box[1]);
      return !spread(0, 0.7, 36).some(function (away) {
        return insideAny(lon - away, lat - away, ground.land);
      });
    }

    function peaks() {
      if (!ground) return;
      ground.peaks.forEach(function (peak) {
        var lon = peak[1], lat = peak[2];
        if (!(lon > box[0] && lon < box[2] && lat > box[1] && lat < box[3])) return;
        if (markerName(lon, lat, peak[0] + ' ' + S.thousands(Math.round(peak[3])) + ' m', LEAST_TYPE, colours.peak,
          { kind: 'peak' })) {
          var at = toPoints(lon, lat);
          layer.marks.appendChild(mapMarker(at[0], high - at[1], '^', 3.8, colours.peak));
          keepClear(lon, lat, 3);
        }
      });
    }

    /* --- the furniture --- */

    /* The lower left of a box this size in a corner of the map, or in the middle
     * of its lower or upper edge. */
    function plateAt(name, w, h) {
      return { name: name, x: /left/.test(name) ? 0 : /right/.test(name) ? wide - w : (wide - w) / 2,
        y: /lower/.test(name) ? 0 : high - h };
    }

    /* The corner where a box this size, in points, hides least, its lower left,
     * and how many markers it covers there. A marker under it is the worst
     * thing it can hide, then the room for a marker's name beside it, then
     * land: a corner of open sea is where a reader loses nothing. */
    function bestCorner(w, h, spots, among, gone) {
      var least = Infinity;
      /** @type {any} */
      var best = null;
      among.filter(function (name) { return gone.indexOf(name) < 0; }).forEach(function (name, order) {
        var place = plateAt(name, w, h), x = place.x, y = place.y;
        /* how far each marker is outside the box, in fractions of the map */
        var off = (spots || []).map(function (spot) {
          var at = toPoints(spot[0], spot[1]);
          return Math.max((x - at[0]) / wide, (at[0] - x - w) / wide, (y - at[1]) / high, (at[1] - y - h) / high);
        });
        var hidden = off.filter(function (far) { return far < 0.04; }).length;
        var under = (spots || []).filter(function (spot) {
          var at = toPoints(spot[0], spot[1]);
          return Math.max(x - at[0], at[0] - x - w, y - at[1], at[1] - y - h) < MARKER_REACH;
        }).length;
        var close = off.some(function (far) { return far < 0.2; });
        var land = 0;
        if (ground) {
          spread(x, x + w, 12).forEach(function (px) {
            spread(y, y + h, 12).forEach(function (py) { if (lies('land', px, py)) land += 1; });
          });
        }
        var cost = under * 1000 + hidden * 100 + (close ? 12 : 0) + land / 14.4 + order * 0.1;
        if (cost < least) { least = cost; best = { name: name, x: x, y: y, under: under }; }
      });
      return best || { name: among[0], x: 0, y: 0, under: 0 };
    }

    /* A corner that is taken from here on, and kept clear of names. */
    function reserve(at, w, h) {
      cornersTaken.push(at.name);
      board.take(at.x, at.y, at.x + w, at.y + h);
      return at;
    }

    /* The scale bar's plate and the arrow's: their size, and the corners each
     * may take, the usual one first. */
    function plates() {
      return [
        { w: scaleLength(widthKm) / widthKm * wide + 34, h: 23,
          among: ['lower left', 'lower right', 'upper left', 'upper right'] },
        { w: 22, h: 34, among: ['upper right', 'upper left', 'lower right', 'lower left'] }];
    }

    /* How many markers the bar and the arrow cover with these corners gone. */
    function platesCover(spots, gone) {
      return plates().reduce(function (covered, one) {
        var at = bestCorner(one.w, one.h, spots, one.among, gone);
        gone = gone.concat(at.name);
        return covered + at.under;
      }, 0);
    }

    function plate(at, w, h, name) {
      var group = svgEl('g', { 'data-furniture': name,
        transform: 'translate(' + tenth(at.x) + ' ' + tenth(high - at.y - h) + ')' });
      group.appendChild(svgEl('rect', { width: tenth(w), height: tenth(h), fill: '#FFFFFF', 'fill-opacity': 0.88 }));
      layer.top.appendChild(group);
      return group;
    }

    /* The scale bar and the arrow, each on the corner that hides least, on a
     * plate: a bar laid straight on a map with roads and rivers in it is one
     * more line among them. The bar is cut in four, so that a distance can be
     * counted off it. */
    function scaleAndNorth(spots) {
      var km = scaleLength(widthKm), bar = km / widthKm * wide, two = plates(), w = two[0].w, h = two[0].h;
      /* where a marker stands in every corner that is left, in the middle of the
       * lower or the upper edge, before it covers one */
      function placed(one) {
        var at = bestCorner(one.w, one.h, spots, one.among, cornersTaken);
        var edge = at.under ? bestCorner(one.w, one.h, spots, ['lower middle', 'upper middle'], cornersTaken) : at;
        return reserve(edge.under < at.under ? edge : at, one.w, one.h);
      }
      var group = plate(placed(two[0]), w, h, 'scale');
      var left = (w - bar) / 2 - bar * 0.02, foot = h * 0.76, thick = h * 0.17;
      for (var i = 0; i < 4; i++) {
        group.appendChild(svgEl('rect', { x: tenth(left + bar * i / 4, 100), y: tenth(foot - thick, 100),
          width: tenth(bar / 4, 100), height: tenth(thick, 100), fill: i % 2 ? '#FFFFFF' : MAP_INK,
          stroke: MAP_INK, 'stroke-width': 0.5 }));
      }
      var inMetres = km < 1, unit = inMetres ? 1000 : 1, half = C.formatG(km * unit / 2), whole = C.formatG(km * unit);
      var last = whole + (inMetres ? ' m' : ' km'), wideLast = typeWidth(last, 6.2);
      /* on a bar this short "25" and "50 km" would read as 2550 km: the number
       * alone stands over the end of the bar there, and its unit after it */
      var on = bar / 2 < (typeWidth(half, 6.2) + wideLast) / 2 + 4 ? (wideLast - typeWidth(whole, 6.2)) / 2 : 0;
      [[0, '0'], [bar / 2, half], [bar + on, last]].forEach(function (mark) {
        group.appendChild(svgEl('text', { x: tenth(left + mark[0]), y: tenth(foot - thick * 1.7),
          'text-anchor': 'middle', 'font-size': 6.2, fill: MAP_INK, text: mark[1] }));
      });

      var arrow = plate(placed(two[1]), 22, 34, 'north');
      var base = 34 * 0.88, tip = 34 * 0.32, notch = base - (base - tip) * 0.22;
      [1, -1].forEach(function (side) {
        arrow.appendChild(svgEl('path', { d: 'M11 ' + tenth(tip) + 'L' + tenth(11 + side * 5.28) + ' ' + tenth(base) +
          'L11 ' + tenth(notch) + 'Z', fill: side > 0 ? MAP_INK : '#FFFFFF', stroke: MAP_INK, 'stroke-width': 0.5,
          'stroke-linejoin': 'round' }));
      });
      arrow.appendChild(svgEl('text', { x: 11, y: 9.6, 'text-anchor': 'middle', 'font-size': 7.6,
        'font-weight': 700, fill: MAP_INK, text: 'N' }));
    }

    /* The corner where a thumbnail covers no marker, and leaves the bar and the
     * arrow a corner where they cover no more than without it; or null. */
    function insetCorner(w, h, spots) {
      var corners = ['lower right', 'upper left', 'lower left', 'upper right'];
      var without = platesCover(spots, cornersTaken);
      while (corners.length) {
        var at = bestCorner(w, h, spots, corners, cornersTaken);
        if (at.under) return null;
        if (platesCover(spots, cornersTaken.concat(at.name)) <= without) return at;
        corners.splice(corners.indexOf(at.name), 1);
      }
      return null;
    }

    /* A thumbnail of the country with this map's ground marked on it. It is
     * left out where it would cover a marker or push the scale bar or the arrow
     * onto one: a covered point is gone, and nothing on the map would say so.
     * So it is on a map of most of the country, which shows where it is. */
    function inset(spots) {
      if (!ground) return;
      var land = boxOfLines(ground.country);
      var shown = [Math.max(box[0], land[0]), Math.max(box[1], land[1]), Math.min(box[2], land[2]),
        Math.min(box[3], land[3])];
      if ((shown[2] - shown[0]) * (shown[3] - shown[1]) > 0.5 * (land[2] - land[0]) * (land[3] - land[1])) return;
      var w = wide * 0.27, type = nameSize(spec.page, 6.4);
      type = Math.min(type, type * (w - 6) / typeWidth('Sierra Leone', type, 'bold'));
      /* a degree of latitude on it, in points */
      var degree = w / ((land[2] - land[0] + 0.24) * Math.cos((land[1] + land[3]) / 2 * RADIAN));
      /* more room above, for the name of the country over its straight
       * northern border, and over this map's own ground where that reaches
       * past it; none past the ground that is known, which ends in Guinea and
       * was drawn there with a sea and a coast */
      var view = [land[0] - 0.12, land[1] - 0.12, land[2] + 0.12,
        Math.min(Math.max(land[3] + Math.max(0.42, (type + 3) / degree), box[3] + 0.4), ground.window[3])];
      var h = w * (view[3] - view[1]) / ((view[2] - view[0]) * Math.cos((view[1] + view[3]) / 2 * RADIAN));
      var at = insetCorner(w + 10, h + 10, spots);
      if (!at) return;
      bounded = true;
      reserve(at, w + 10, h + 10);
      var group = svgEl('g', { 'data-furniture': 'inset',
        transform: 'translate(' + tenth(at.x + 5) + ' ' + tenth(high - at.y - 5 - h) + ')' });
      layer.top.appendChild(group);
      clipSeq += 1;
      var id = 'gwt-map-' + clipSeq;
      group.appendChild(svgEl('clipPath', { id: id }, [
        svgEl('rect', { width: tenth(w), height: tenth(h) })]));
      var body = svgEl('g', { 'clip-path': 'url(#' + id + ')' });
      group.appendChild(body);
      body.appendChild(svgEl('rect', { width: tenth(w), height: tenth(h), fill: MAP_SEA }));
      var sx = w / (view[2] - view[0]), sy = h / (view[3] - view[1]);
      function small(lines, closed) {
        var d = '';
        lines.forEach(function (line) {
          var last = null;
          if (!boxesMeet(line.box, view)) return;
          for (var i = 0; i < line.at.length; i += 2) {
            var x = tenth((line.at[i] - view[0]) * sx), y = tenth((view[3] - line.at[i + 1]) * sy);
            if (last && i < line.at.length - 2 && Math.abs(x - last[0]) < 0.5 && Math.abs(y - last[1]) < 0.5) continue;
            d += (last ? 'L' : 'M') + x + ' ' + y;
            last = [x, y];
          }
          if (closed) d += 'Z';
        });
        return d;
      }
      var shore = small(ground.land.filter(function (line) {
        return Math.max(line.box[2] - line.box[0], line.box[3] - line.box[1]) > 0.05;
      }), true);
      body.appendChild(svgEl('path', { d: shore, fill: MAP_FOREIGN_LAND }));
      body.appendChild(svgEl('path', { d: small(ground.country, true), fill: '#FFFFFF', 'data-ground': 'country' }));
      body.appendChild(svgEl('path', { d: small(ground.borders.district), fill: 'none',
        stroke: colours.district, 'stroke-width': 0.35 }));
      body.appendChild(svgEl('path', { d: small(ground.borders.border), fill: 'none',
        stroke: colours.border, 'stroke-width': 0.8 }));
      body.appendChild(svgEl('path', { d: shore, fill: 'none', stroke: colours.coast, 'stroke-width': 0.5 }));
      if (Math.max(box[2] - box[0], box[3] - box[1]) > 0.24) {
        body.appendChild(svgEl('rect', { x: tenth((box[0] - view[0]) * sx), y: tenth((view[3] - box[3]) * sy),
          width: tenth((box[2] - box[0]) * sx), height: tenth((box[3] - box[1]) * sy),
          fill: MAP_SITE, 'fill-opacity': 0.13, stroke: MAP_SITE, 'stroke-width': 1.2, 'data-here': 'box' }));
      } else {
        body.appendChild(svgEl('circle', { cx: tenth(((box[0] + box[2]) / 2 - view[0]) * sx),
          cy: tenth((view[3] - (box[1] + box[3]) / 2) * sy), r: 2.5, fill: MAP_SITE, stroke: '#FFFFFF',
          'stroke-width': 0.9, 'data-here': 'dot' }));
      }
      body.appendChild(svgEl('text', { x: tenth(w / 2), y: tenth(h * 0.035 + type * 0.8), 'text-anchor': 'middle',
        'font-size': tenth(type), 'font-weight': 700, fill: MAP_INK, stroke: '#FFFFFF', 'stroke-width': 1.6,
        'paint-order': 'stroke', text: 'Sierra Leone' }));
      group.appendChild(svgEl('rect', { width: tenth(w), height: tenth(h), fill: 'none', stroke: '#7A7A7A',
        'stroke-width': 0.8 }));
    }

    /* The grid of whole minutes over the data and under the ground's own
     * lines, its numbers outside the frame, and the frame. The latitudes lie
     * on their side, as on a printed sheet, and give their margin to the map.
     * A panel half the page wide takes half as many (`few`), and so does any
     * map too narrow for its numbers to stand side by side. */
    function graticule(few) {
      var span = Math.max(extent[2] - extent[0], extent[3] - extent[1]);
      var step = graticuleStep(few ? span * 2 : span);
      if (!few && step * kx < 5 + widestOf(graticuleTicks(extent[0], extent[2], step).map(function (lon) {
        return degreeLabel(lon, 'lon');
      }), 6.4)) step = graticuleStep(span * 2);
      var lons = graticuleTicks(extent[0], extent[2], step), lats = graticuleTicks(extent[1], extent[3], step);
      /* two numbers that meet at the corner of the frame: one gives way, on
       * the side that has the more of them */
      var corner = lons.length && lats.length && (lons[0] - extent[0]) * kx < half(lons[0], 'lon') - 2 &&
        (lats[0] - extent[1]) * ky < half(lats[0], 'lat') - 2;
      lons.forEach(function (lon, i) {
        var x = tenth((lon - extent[0]) * kx, 100);
        gridLine({ x1: x, y1: 0, x2: x, y2: tenth(high, 100) },
          { x1: x, y1: tenth(high, 100), x2: x, y2: tenth(high + 3, 100) });
        if (!i && corner && lats.length <= lons.length) return;
        /* the last number is moved in from the edge of the page, or left out
         * where it would then run into the one before it */
        var at = spec.right === undefined ? x : Math.min(x, tenth(wide + spec.right - half(lon, 'lon') - 1, 100));
        var clear = !i || at - half(lon, 'lon') > (lons[i - 1] - extent[0]) * kx + half(lons[i - 1], 'lon') + 3;
        if (at === x || clear) gridLabel(degreeLabel(lon, 'lon'), at, high + 10, null);
      });
      lats.forEach(function (lat, i) {
        var y = tenth(high - (lat - extent[1]) * ky, 100);
        gridLine({ x1: 0, y1: y, x2: tenth(wide, 100), y2: y }, { x1: -3, y1: y, x2: 0, y2: y });
        if (i || !corner || lats.length <= lons.length) {
          gridLabel(degreeLabel(lat, 'lat'), -5, y, 'rotate(-90 -5 ' + y + ')');
        }
      });
      function half(at, axis) { return typeWidth(degreeLabel(at, axis), few ? 6 : 6.4) / 2; }
      function gridLine(across, tick) {
        layer.grid.appendChild(svgEl('line', Object.assign(across,
          { stroke: '#000000', 'stroke-opacity': 0.125, 'stroke-width': 0.5 })));
        layer.top.appendChild(svgEl('line', Object.assign(tick, { stroke: MAP_INK_FAINT, 'stroke-width': 0.6 })));
      }
      function gridLabel(text, x, y, turned) {
        layer.top.appendChild(svgEl('text', { x: x, y: tenth(y), 'text-anchor': 'middle',
          'font-size': few ? 6 : 6.4, fill: MAP_INK_MUTED, transform: turned,
          'data-graticule': turned ? 'lat' : 'lon', text: text }));
      }
    }

    function neatline() {
      layer.top.appendChild(svgEl('rect', { width: tenth(wide), height: tenth(high), fill: 'none',
        stroke: MAP_COAST, 'stroke-width': 0.9 }));
    }

    return {
      box: box, ground: ground, detail: detail, layer: layer, board: board, waits: waits, widthKm: widthKm,
      page: spec.page, bounded: function () { return bounded; },
      toPoints: toPoints, drawGround: drawGround, reference: reference, outline: outline, area: area, lines: lines,
      marker: marker_, markerName: markerName, write: write, places: places, riverNames: riverNames,
      keepHeadquarters: keepHeadquarters,
      districtNames: districtNames, chiefdomNames: chiefdomNames, countryNames: countryNames, peaks: peaks,
      scaleAndNorth: scaleAndNorth, inset: inset, graticule: graticule, neatline: neatline,
    };
  }

  /* A round bar length at roughly a quarter of the frame. */
  function scaleLength(widthKm) {
    var target = widthKm / 4;
    if (!(target > 0)) return 1;
    var power = Math.pow(10, Math.floor(Math.log10(target)));
    return power * ([5, 4, 2, 1].filter(function (times) { return power * times <= target; })[0] || 1);
  }

  /* The middle of an outline by its area, or the mean of its corners where
   * that lies outside it. */
  function middleOf(line) {
    var at = line.at, area = 0, x = 0, y = 0;
    for (var i = 2; i < at.length; i += 2) {
      var cross = at[i - 2] * at[i + 1] - at[i] * at[i - 1];
      area += cross;
      x += (at[i - 2] + at[i]) * cross;
      y += (at[i - 1] + at[i + 1]) * cross;
    }
    x /= 3 * area;
    y /= 3 * area;
    if (insideLine(x, y, line)) return [x, y];
    var sumX = 0, sumY = 0;
    for (var k = 0; k < at.length; k += 2) { sumX += at[k]; sumY += at[k + 1]; }
    return [sumX / (at.length / 2), sumY / (at.length / 2)];
  }

  /* --------------------------------------------------------------- the key */

  /* What a map of this window draws of the ground, for its key, the areas and
   * then the lines: key_for_ground in the Python engine. Asked with what the
   * map gives reference(), {thematic, roads, rivers}, or with `plain` for
   * outline(), whose roads are all of one grey and which draws no water. An
   * area or a line is keyed where a part of it is drawn in the window, and
   * nowhere else. The shore is the edge of the sea, and the key draws it
   * there. */
  function keyForGround(box, borders, options) {
    if (!groundCovers(box)) return [];
    var o = Object.assign({ thematic: false, roads: true, rivers: true, plain: false }, options);
    var ground = theGround(), table = mapTable(), detail = detailFor(boxWidthKm(box)), keys = [];
    if (o.thematic && areaIn(ground.abroad, box)) {
      keys.push({ label: C.phrase('maps.key_abroad'), kind: 'area', colour: MAP_FOREIGN_LAND });
    }
    if (!o.plain && areaIn(ground.land, box, true)) {
      keys.push({ label: C.phrase('maps.key_sea'), kind: 'area', colour: MAP_SEA, edge: table.colours.coast });
    }
    if (!o.plain && areaIn(wideWater(detail), box)) {
      keys.push({ label: C.phrase('maps.key_water'), kind: 'area', colour: table.colours.water,
        edge: table.colours.river });
    }
    if (o.plain && roadsShown(box)) {
      keys.push({ label: C.phrase('maps.key_road'), kind: 'line', colour: table.colours.road_plain, width: 1.3 });
    } else if (o.roads && !o.plain) {
      [['trunk', C.phrase('maps.key_trunk')], ['primary', C.phrase('maps.key_primary')],
        ['secondary', C.phrase('maps.key_secondary')], ['tertiary', C.phrase('maps.key_tertiary')]]
        .forEach(function (road) {
          if (detail.roads[road[0]] && drawnIn(ground.roads[road[0]], box)) {
            keys.push({ label: road[1], kind: 'line', colour: table.colours[road[0]],
              width: detail.roads[road[0]] + 0.3 });
          }
        });
    }
    if (o.rivers && !o.plain && riverLineShown(detail, box)) {
      keys.push({ label: C.phrase('maps.key_river'), kind: 'line', colour: table.colours.river,
        width: detail.river_width + 0.4 });
    }
    [['border', C.phrase('maps.key_border')], ['district', C.phrase('maps.key_district')],
      ['chiefdom', C.phrase('maps.key_chiefdom')]].forEach(function (border) {
      if ((border[0] === 'border' || borders.indexOf(border[0]) >= 0) &&
          drawnIn(ground.borders[border[0]], box)) {
        keys.push({ label: border[1], kind: 'line', colour: table.colours[border[0]],
          width: table.lines[border[0]] + 0.2, dashes: table.dashes[border[0]] });
      }
    });
    return keys;
  }

  /* Whose data a map of this window shows of the ground, a line to a source:
   * credits_for_ground in the Python engine. The boundaries where a border is
   * drawn in the window, and on a map that names districts or chiefdoms or has
   * the thumbnail of the country (`named`), whose sheet takes the line off again
   * where none found room. The relief unless the map has none of it
   * (`relief: false`): the wash of colour, or on a `thematic` map the shading
   * alone, which a narrow map is without. `plain` is for outline() with the
   * places over it, which show the roads and the places and nothing else of
   * the ground. */
  function creditsForGround(box, borders, options) {
    if (!groundCovers(box)) return [];
    var o = Object.assign({ named: false, thematic: false, relief: true, plain: false }, options);
    var bordered = ['border'].concat(borders).some(function (kind) { return drawnIn(theGround().borders[kind], box); });
    var credits = o.named || bordered ? [C.phrase('maps.credit_boundaries')] : [];
    if (!o.plain) credits.push(C.phrase('maps.credit_basemap'));
    else if (roadsShown(box) || placesIn(box)) credits.push(C.phrase('maps.credit_roads'));
    if (o.relief && !o.plain && (!o.thematic || reliefFades(boxWidthKm(box)))) {
      credits.push(C.phrase('maps.credit_relief'));
    }
    return credits;
  }

  var MAP_KEY = { size: 6.8, row: 11.2, line: 7.6, swatch: 17, gap: 14 };

  /* The entries in columns of one width, as many as the page holds, filled
   * down each column. Returned row by row, with the height they need. */
  function mapKeyRows(entries, room) {
    if (!entries.length) return { rows: [], columns: 0, high: 0 };
    var widest = widestOf(entries.map(function (entry) { return entry.label; }), MAP_KEY.size);
    var columns = Math.max(1, Math.min(4, entries.length,
      Math.floor(room / (widest + MAP_KEY.swatch + MAP_KEY.gap))));
    if (columns === 1 && entries.length > 2) columns = 2;  /* long names wrap */
    var deep = Math.ceil(entries.length / columns), rows = [], high = 3.6;
    for (var i = 0; i < deep; i++) {
      var row = entries.filter(function (_, k) { return k % deep === i; }).map(function (entry) {
        var label = entry.label.charAt(0).toUpperCase() + entry.label.slice(1);
        return { entry: entry, lines: typeLines(label, room / columns - MAP_KEY.swatch - MAP_KEY.gap, MAP_KEY.size) };
      });
      var tall = MAP_KEY.row + MAP_KEY.line * (Math.max.apply(null, row.map(function (cell) {
        return cell.lines.length;
      })) - 1);
      rows.push({ cells: row, high: tall });
      high += tall;
    }
    return { rows: rows, columns: columns, high: high };
  }

  function drawMapKey(host, key, x, y, room) {
    var step = room / key.columns;
    key.rows.forEach(function (row) {
      row.cells.forEach(function (cell, column) {
        keyEntry(host, cell.entry, cell.lines, x + column * step, y + MAP_KEY.row / 2, MAP_KEY.size);
      });
      y += row.high;
    });
  }

  /* One entry: its area, line or marker, and what it stands for. */
  function keyEntry(host, entry, lines, left, middle, size) {
    var group = svgEl('g', { 'data-key': entry.label });
    if (entry.kind === 'area') {
      group.appendChild(svgEl('rect', { x: tenth(left), y: tenth(middle - 3.25), width: MAP_KEY.swatch, height: 6.5,
        fill: entry.colour, stroke: entry.edge || '#7A7A7A', 'stroke-width': 0.5 }));
    } else if (entry.kind === 'line') {
      group.appendChild(svgEl('line', { x1: tenth(left), y1: tenth(middle), x2: tenth(left + MAP_KEY.swatch),
        y2: tenth(middle), stroke: entry.colour, 'stroke-width': entry.width, 'stroke-opacity': entry.opacity || null,
        'stroke-dasharray': entry.dashes ? entry.dashes.join(' ') : null }));
    } else {
      group.appendChild(mapMarker(left + MAP_KEY.swatch / 2, middle, entry.marker || 'o', entry.size || 6,
        entry.colour, entry.edge || '#FFFFFF', entry.edgeWidth || 0.8));
    }
    lines.forEach(function (line, i) {
      group.appendChild(svgEl('text', { x: tenth(left + MAP_KEY.swatch + 4.3),
        y: tenth(middle + size * 0.35 + i * MAP_KEY.line), 'font-size': size, fill: MAP_INK, text: line }));
    });
    host.appendChild(group);
  }

  /* The short key of a survey map or a terrain map, in the middle of the page:
   * up to four entries across, each column as wide as its longest, filled down
   * each column. Returned with the height it needs. */
  function centredKey(entries, room) {
    var SIZE = 7, ROW = 13, GAP = 15, columns = Math.min(entries.length, 4), widths = [], deep = 1, total = 0;
    for (; columns > 0; columns--) {
      deep = Math.ceil(entries.length / columns);
      widths = [];
      for (var i = 0; i < entries.length; i += deep) {
        widths.push(MAP_KEY.swatch + 4.3 + widestOf(entries.slice(i, i + deep).map(function (entry) {
          return entry.label;
        }), SIZE));
      }
      total = widths.reduce(function (sum, wide) { return sum + wide; }, GAP * (widths.length - 1));
      if (total <= room) break;
    }
    return {
      high: entries.length ? deep * ROW : 0,
      draw: function (host, middle, top) {
        var left = middle - total / 2;
        widths.forEach(function (wide, column) {
          entries.slice(column * deep, (column + 1) * deep).forEach(function (entry, row) {
            keyEntry(host, entry, [entry.label], left, top + (row + 0.5) * ROW, SIZE);
          });
          left += wide + GAP;
        });
      },
    };
  }

  /* -------------------------------------------------------------- the page */

  /* The credits: the smallest type there is on a map. */
  var LEAST_TYPE = 5.8;

  /* The page a map is laid out on: its width in points and in the units of
   * its SVG, and the size of the names and markers on it against those in a
   * report. There it is the 6.3 inches the figure is printed at. On a phone a
   * page that wide is shown at half its size and its names at a third of a
   * letter's height, so there it is a narrower page, with fewer names: so narrow
   * that the credits show 8 px high. The names and markers are smaller beside
   * the rest of it, though no name is under 8 px: at full size a map of the
   * country had no room there for the names of its districts. */
  function mapPage(width) {
    var page = reportPage(width);
    if (printDepth > 0 || typeof window === 'undefined' || (window.innerWidth || 1000) >= 700) return page;
    var narrow = figureWidth(640);
    return { units: narrow, points: narrow / 1.8, names: 1.5 / 1.8 };
  }

  /* The page of a report: 6.3 inches between its margins. */
  function reportPage(width) { return { units: width || 640, points: 6.3 * 72, names: 1 }; }

  /* The size of a name on a map of this page. */
  function nameSize(page, size) { return Math.max(LEAST_TYPE, size * page.names); }

  /* The sheet of paper a map is drawn on: light in the dark theme too, because
   * its colours are the data's. Draw on `.sheet`, whose units are points, and
   * give `.finish` the height that was used. */
  function mapPaper(page, title) {
    var p = paperPalette(), scale = page.units / page.points;
    var svg = svgEl('svg', {
      width: '100%', xmlns: NS, 'font-family': FONT, role: 'img', 'aria-label': title || 'map',
      /* for the page only: the export takes it off again */
      'class': SHEET_CLASS,
    });
    var paper = svgEl('rect', { width: page.units, fill: p.surface });
    svg.appendChild(paper);
    var sheet = svgEl('g', { transform: 'scale(' + tenth(scale, 1e4) + ')' });
    svg.appendChild(sheet);

    /* Lines of small type, the first of them `top` points down the page. */
    function small(lines, x, top, size, pitch, tone, options) {
      lines.forEach(function (line, i) {
        sheet.appendChild(svgEl('text', Object.assign({ x: tenth(x), y: tenth(top + size * 1.2 + i * pitch),
          'font-size': size, fill: tone, text: line }, options)));
      });
    }

    return {
      svg: svg, sheet: sheet, small: small,
      finish: function (high, waits) {
        var tall = Math.ceil(high * scale);
        svg.setAttribute('viewBox', '0 0 ' + page.units + ' ' + tall);
        paper.setAttribute('height', String(tall));
        if (waits && waits.length) mapWaits.set(svg, Promise.all(waits));
        return svg;
      },
    };
  }

  /* The sources of a map as one paragraph. */
  function creditLine(credits) {
    return credits.filter(Boolean).map(function (line) { return line.replace(/[. ]+$/, ''); }).join('. ');
  }

  /* One map on a page: its title over the frame, the key and the small print
   * under it, where they cover none of it. `spec`: `box`; `title`; `key` and
   * `keyTitle`; `notes` and `credits`, each a list; `width`, in the SVG's
   * units. Draw on `.frame`, then call `.finish()` for the <svg>. */
  function mapSheet(spec) {
    var page = mapPage(spec.width), box = spec.box, paper = mapPaper(page, spec.title), sheet = paper.sheet;
    var LEFT = 23, RIGHT = 5.8, BOTTOM = 17.3, EDGE = 7.2;
    var shape = (box[3] - box[1]) / ((box[2] - box[0]) * Math.cos((box[1] + box[3]) / 2 * RADIAN));
    /* a frame as wide as the page allows, shaped like the ground it shows */
    var wide = Math.min(page.points - LEFT - RIGHT, 460.8 / shape), high = wide * shape;
    var room = page.points - 2 * EDGE, title = titleRows(spec.title, room), TOP = 24.5 + title.more;
    var notes = typeLines((spec.notes || []).filter(Boolean).join('  '), room, 6.4);
    var key = mapKeyRows(spec.key || [], room), keyTitle = key.rows.length ? spec.keyTitle : '';
    var keyTop = TOP + high + BOTTOM, noteTop = keyTop + key.high + (keyTitle ? 11.5 : 0);
    var creditTop = noteTop + (notes.length ? notes.length * 8.8 + 3.6 : 0);

    mapTitle(paper, title, page.points / 2);
    var slack = (page.points - LEFT - RIGHT - wide) / 2;
    var host = svgEl('g', { 'data-frame': tenth(wide) + ' ' + tenth(high), 'data-box': box.join(' '),
      transform: 'translate(' + tenth(LEFT + slack) + ' ' + tenth(TOP) + ')' });
    sheet.appendChild(host);
    var frame_ = mapFrame({ page: page, host: host, box: box, wide: wide, high: high, right: RIGHT + slack });

    return {
      frame: frame_, svg: paper.svg,
      finish: function () {
        frame_.graticule();
        frame_.neatline();
        if (keyTitle) paper.small([keyTitle], EDGE, keyTop - 1.1, 7.2, 0, MAP_INK, { 'font-weight': 700 });
        drawMapKey(sheet, key, EDGE, keyTop + 1.4 + (keyTitle ? 11.5 : 0), room);
        paper.small(notes, EDGE, noteTop, 6.4, 8.8, MAP_INK_MUTED);
        /* a source is credited for what came to be on the map: the names and the
         * thumbnail find room, or do not, while it is drawn */
        var credit = typeLines(creditLine((spec.credits || []).filter(function (line) {
          return frame_.bounded() || line !== C.phrase('maps.credit_boundaries');
        })), room, LEAST_TYPE);
        paper.small(credit, EDGE, creditTop, LEAST_TYPE, 8.1, MAP_INK_FAINT);
        return paper.finish(creditTop + (credit.length ? credit.length * 8.1 + 3.6 : 0) + 2, frame_.waits);
      },
    };
  }

  /* A map's title: its rows, the size it is set in, and the room it needs over
   * the frame past that of one row. On one line while it can be read there, then
   * over as many as it needs, as large as those lines let it be. */
  function titleRows(title, room) {
    var SIZE = 11.5, LEAST = 9, text = String(title || ''), across = typeWidth(text, SIZE, 'bold');
    if (!text) return { rows: [], size: SIZE, more: 0 };
    if (across * LEAST / SIZE <= room) return { rows: [text], size: Math.min(SIZE, SIZE * room / across), more: 0 };
    var words = wordsOf(text, LEAST, 'bold', room), lines = rowsOf(words, LEAST, 'bold', room).length, size = SIZE;
    while (size > LEAST && (rowsOf(words, size, 'bold', room).length > lines || widestOf(words, size, 'bold') > room)) {
      size -= 0.5;
    }
    var rows = evenRows(words, size, 'bold', room);
    return { rows: rows, size: size, more: (rows.length - 1) * size * 1.2 };
  }

  /* A map's title, in the middle over its frame. */
  function mapTitle(paper, title, middle) {
    if (!title.rows.length) return;
    var text = svgEl('text', { x: tenth(middle), y: tenth(6.5 + title.size * 0.75), 'text-anchor': 'middle',
      'font-size': tenth(title.size, 100), 'font-weight': 700, fill: MAP_INK, 'data-title': 'map' });
    if (title.rows.length === 1) text.textContent = title.rows[0];
    else {
      title.rows.forEach(function (row, i) {
        text.appendChild(svgEl('tspan',
          { x: tenth(middle), y: tenth(6.5 + title.size * (0.75 + 1.2 * i)), text: row }));
      });
    }
    paper.sheet.appendChild(text);
  }
