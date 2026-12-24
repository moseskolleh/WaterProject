
  /* ---------------------------------------------------------- thematic map */

  /* The two layers of units, and what is said of each: _plot_units_map and
   * its two callers in the Python engine, with their credits. Both layers are
   * published at 1:5,000,000. */
  var UNIT_MAPS = {
    geology: {
      layer: 'geology', word: 'Geological', keyTitle: 'Geological units (USGS)',
      credit: 'Geology: USGS Geologic Map of Africa (1:5M), public domain',
      sourceScale: 5000000, nameLithology: true,
    },
    aquifer: {
      layer: 'hydrogeology', word: 'Hydrogeological', keyTitle: 'Aquifer type and productivity (BGS)',
      credit: 'Hydrogeology: BGS Africa Groundwater Atlas (OR/21/063), CC BY-SA 4.0',
      sourceScale: 5000000,
      /* the BGS colours are the classification, so they stay */
      sourceColours: true,
      /* the publisher's own limit on its own data (OR/21/063, section 2.2),
       * quoted and not paraphrased: it is more use to a reader deciding what
       * to trust than any sentence this toolkit could write */
      publisherNote: 'Its publisher states these maps are "not suitable for providing ' +
        'detailed information on geology and hydrogeology at a sub-national (e.g. catchment) scale".',
    },
  };
  var LITHOLOGY_CREDIT = 'Lithology: Geology of Sierra Leone (Fileccia et al. 2017, MoWR/SALWACO, 1:600,000)';

  /* The districts whose ground the Rokel River Group belt runs under, as
   * the crosswalk's regions name them. The Python engine tests
   * region_of(district) against the same two. */
  var ROKEL_BELT_REGIONS = ['coastal plain', 'north and centre'];

  /* The geology or the aquifers, of the country or of the ground around a
   * site. `spec`: `kind`, 'geology' or 'aquifer'; `window`, an area window of
   * the engine ({lon, lat, radiusKm, label, exact}) or null for the country;
   * `site`, {lon, lat, label}, where the position is known; `district`, the
   * site's, for a polygon that lies in none; `title` in place of the usual.
   * Null for a window off the bundled ground.
   *
   * The key names the units that cover ground inside the window and inside the
   * country. Taken from the whole layer, a 10 km window over the Freetown
   * peninsula listed formations 200 km away, and Ordovician and Silurian rocks
   * that lie wholly in Guinea. What the layers call water is no unit: left
   * out, it shows as land they do not map, with the real river on it. */
  function thematicMap(spec) {
    var kind = UNIT_MAPS[spec.kind], window_ = spec.window || null;
    if (window_ && !onKnownGround(window_.lon, window_.lat)) return null;
    var units = ((C.geoLayers() || {})[kind.layer] || {}).features || [];
    var box = window_ ? windowBox(window_.lon, window_.lat, window_.radiusKm) : countryBox();
    var site = spec.site && isOn(box)(spec.site) ? spec.site : null;
    /* Each polygon carries the district it is in rather than the site's,
     * because the crosswalk that names the rock is a regional table: scoped
     * by the site, the same Freetown Complex polygon came out as the
     * Freetown Layered Complex on one map and as "Paleozoic Igneous", the
     * age the crosswalk itself calls wrong, on another 100 km away. */
    var inView = units.filter(function (unit) {
      return !C.isWaterUnit(unit.properties) && unitShows(unit.geometry, clearOfTheFrame(box));
    }).map(function (unit) {
      return { props: unit.properties || {}, geometry: unit.geometry,
        district: unitDistrict(unit.geometry) || spec.district };
    });

    var rows = [], notes = [];
    inView.forEach(function (unit) {
      var label = unitLabel(unit.props, kind, unit.district);
      if (!rows.some(function (row) { return row.key.label === label; })) {
        rows.push({ era: eraRank(unit.props), code: unitCode(unit.props),
          key: { label: label, kind: 'area', colour: unitColour(unit.props, kind) } });
      }
      var note = lithologyNote(unit.props, kind, unit.district);
      if (note && notes.indexOf(note) < 0) notes.push(note);
    });
    /* Ground the source draws nothing for is named in the key rather than
     * left as an unexplained tint, and the note says why there is one. */
    if (unmappedLandIn(box, inView)) {
      rows.push({ era: 100, code: '~',
        key: { label: C.phrase('maps.key_not_mapped'), kind: 'area', colour: MAP_NOT_MAPPED } });
      notes.push(C.phrase('maps.note_not_mapped'));
    }
    /* The Rokel River Group belt sits inside the USGS Precambrian polygon,
     * which the 1:5,000,000 map does not separate from the granite around
     * it. The aquifer map beside this one shows the belt as fracture flow in
     * indurated sediments, and a reader comparing the two figures was given
     * nothing to reconcile them with. */
    if (kind.nameLithology && ROKEL_BELT_REGIONS.indexOf(regionOf(spec.district)) >= 0 &&
        inView.some(function (unit) { return unit.props.glg === 'pCm'; })) {
      notes.push('The Precambrian polygon here spans both the Leonean ' +
        'granite-gneiss and the Rokel River Group belt (Port Loko, Kambia, ' +
        'Moyamba, Tonkolili), which the 1:5,000,000 map does not separate; ' +
        'the aquifer map shows the belt as fracture flow in indurated ' +
        'sediments.');
    }
    /* of the window that was drawn: without a position there is none, and the
     * national map is the scale the data was published at. A window with none
     * of the country in it has no unit on it, and says why. */
    notes.push(rows.length ? C.scaleCaveat(window_ ? window_.radiusKm : null, kind.sourceScale, kind.publisherNote)
      : window_ ? C.outsideCountrySentence(window_.lat, window_.lon) : '');
    var credits = rows.length ? [kind.credit] : [];
    if (kind.nameLithology && inView.some(function (unit) { return lithologyFor(unit.props.glg, unit.district); })) {
      credits.push(LITHOLOGY_CREDIT);
    }
    /* Era first and the source's own code after it: youngest at the top, the
     * basement under it, the non-geological classes last. The code is compared
     * as Python compares strings and not by the locale's collation. */
    rows.sort(function (a, b) {
      if (a.era !== b.era) return a.era - b.era;
      return a.code < b.code ? -1 : (a.code > b.code ? 1 : 0);
    });

    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title || unitMapTitle(kind, window_, spec.site),
      keyTitle: rows.length ? kind.keyTitle : '', notes: notes,
      key: rows.map(function (row) { return row.key; }).concat(keyForGround(box, ['district'], { thematic: true })),
      credits: credits.concat(creditsForGround(box, ['district'], { named: true, thematic: true })),
    });
    var map = sheet.frame, spots = site ? [spotOf(site)] : [];
    /* what is left showing in this tint is ground the source draws nothing for */
    map.drawGround({ land: MAP_NOT_MAPPED });
    inView.forEach(function (unit) {
      map.area(unit.geometry, { fill: unitColour(unit.props, kind), stroke: '#8A8A8A', 'stroke-width': 0.35 },
        unitLabel(unit.props, kind, unit.district));
    });
    map.reference({ thematic: true, borders: ['district'] });
    markSite(map, site);
    if (window_) map.inset(spots);
    map.scaleAndNorth(spots);
    map.keepHeadquarters();
    nameSite(map, site);
    map.districtNames();
    map.places({ most: Math.max(6, Math.floor(map.detail.places / 2)) });
    map.riverNames();
    map.countryNames();
    return sheet.finish();
  }

  function unitMapTitle(kind, window_, site) {
    if (window_) {
      return 'Local ' + kind.word.toLowerCase() + ' setting - ' + window_.label +
        (window_.exact ? '' : ' (no site position recorded)');
    }
    return kind.word + (site && site.label ? ' map - ' + site.label : ' map of Sierra Leone');
  }

  /* The site: one red star, on every map that has a position for it, and its
   * name beside it whether there is room or not. */
  function markSite(map, site) {
    if (site) map.marker(site.lon, site.lat, '*', 14, MAP_SITE, { title: site.label, kind: 'site' });
  }

  function nameSite(map, site) {
    if (!site) return;
    map.markerName(site.lon, site.lat, site.label || 'Site', nameSize(map.page, 8.6), MAP_SITE,
      { weight: 'bold', gap: 8 * map.page.names, must: true, kind: 'site' });
  }

  /* Does an outline reach into the window?
   *
   * The same three tests as _ring_in_box in the Python engine, and for the
   * same reason: two boxes can overlap while the shapes inside them do not
   * touch, and a key built on the boxes alone named a consolidated
   * sedimentary aquifer on a map of the Freetown peninsula because that
   * unit's box reaches across a country the polygon does not. So: a point of
   * the outline inside the window, a corner of the window inside the outline,
   * or an edge of one crossing an edge of the other. */
  function lineReachesBox(line, box) {
    if (!boxesMeet(line.box, box)) return false;
    var at = line.at, i;
    for (i = 0; i < at.length; i += 2) {
      if (at[i] >= box[0] && at[i] <= box[2] && at[i + 1] >= box[1] && at[i + 1] <= box[3]) return true;
    }
    if (insideLine(box[0], box[1], line) || insideLine(box[2], box[1], line) ||
        insideLine(box[2], box[3], line) || insideLine(box[0], box[3], line)) return true;
    var corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]];
    function side(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
    for (i = 2; i < at.length; i += 2) {
      for (var k = 0; k < 4; k++) {
        var a = corners[k], b = corners[(k + 1) % 4];
        if (side(a[0], a[1], b[0], b[1], at[i - 2], at[i - 1]) * side(a[0], a[1], b[0], b[1], at[i], at[i + 1]) < 0 &&
            side(at[i - 2], at[i - 1], at[i], at[i + 1], a[0], a[1]) *
            side(at[i - 2], at[i - 1], at[i], at[i + 1], b[0], b[1]) < 0) return true;
      }
    }
    return false;
  }

  /* The points a side at which a map is asked for ground that is not mapped:
   * about a millimetre apart on the printed page. */
  var ASKED = 160;

  /* A window without the half millimetre at its edge that the line of the
   * frame is drawn over: what lies there alone is not on the map. */
  function clearOfTheFrame(box) {
    var across = (box[2] - box[0]) / ASKED / 2, up = (box[3] - box[1]) / ASKED / 2;
    return [box[0] + across, box[1] + up, box[2] - across, box[3] - up];
  }

  /* Does a unit cover any ground of Sierra Leone inside the window? The layers
   * are clipped to a rectangle and not to the border, and a unit in Guinea or
   * out at sea is painted out when the map is drawn: in the key it would send a
   * reader hunting for a colour that is not there. A point of the unit in the
   * country, a point of the border in the unit and in none of its holes, or a
   * corner of the window in both: _ring_meets_country in the Python engine. */
  function unitShows(geometry, box) {
    if (!outerLines(geometry).some(function (line) { return lineReachesBox(line, box); })) return false;
    var ground = theGround(), rings = ringLines(geometry);
    if (!ground) return true;
    function inCountry(lon, lat) { return insideAny(lon, lat, ground.country); }
    /* inside an odd number of its rings: in the unit, and in no hole */
    function inUnit(lon, lat) {
      return rings.filter(function (ring) { return insideLine(lon, lat, ring); }).length % 2 === 1;
    }
    return outlineMeets(rings, box, inCountry) || outlineMeets(ground.country, box, inUnit) ||
      [box[0], box[2]].some(function (lon) {
        return [box[1], box[3]].some(function (lat) { return inCountry(lon, lat) && inUnit(lon, lat); });
      });
  }

  /* Whether `test` holds at a point of these outlines inside the window, or
   * where one of them leaves it. */
  function outlineMeets(lines, box, test) {
    return lines.some(function (line) {
      if (!boxesMeet(line.box, box)) return false;
      var at = line.at;
      for (var i = 0; i < at.length; i += 2) {
        if (inBox(box, at[i], at[i + 1]) && test(at[i], at[i + 1])) return true;
        for (var side = 0; i && side < 4; side++) {
          var axis = side % 2, limit = box[side], from = at[i - 2 + axis], to = at[i + axis];
          if ((from < limit) === (to < limit)) continue;
          var share = (limit - from) / (to - from), other = 1 - axis;
          var across = at[i - 2 + other] + share * (at[i + other] - at[i - 2 + other]);
          if (across > box[other] && across < box[other + 2] &&
              (axis ? test(across, limit) : test(limit, across))) return true;
        }
      }
      return false;
    });
  }

  /* Is there ground in the window that the source draws no polygon for? The
   * layers stop short of the coast in places, the Bullom shore and the Sherbro
   * estuaries most of all, and leave strips open between two rocks. The same
   * grid of points as _unmapped_land_in_view in the Python engine, so that the
   * two agree on whether the entry is earned. */
  function unmappedLandIn(box, units) {
    var ground = theGround();
    if (!ground) return false;
    var seen = clearOfTheFrame(box);
    var xs = spread(seen[0], seen[2], ASKED), ys = spread(seen[1], seen[3], ASKED);
    var bare = gridOn(ground.country, xs, ys);
    units.forEach(function (unit) {
      gridOn(ringLines(unit.geometry), xs, ys).forEach(function (on, i) { if (on) bare[i] = 0; });
    });
    return bare.indexOf(1) >= 0;
  }
