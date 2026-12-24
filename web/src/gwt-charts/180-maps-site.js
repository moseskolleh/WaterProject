
  /* ------------------------------------- the country, and points on the map */

  /* Points on the country, or on the ground they cover. `spec`: `points`, each
   * {lon, lat, label} with a `kind` of the marker table or a `shape`, `colour`
   * and `size` of its own; `site`, {lon, lat, label}, drawn as the red star;
   * `home`, {name, districts}, the districts to light, as C.homeDistrict gives
   * them; `fit: 'points'` to frame the map on the points and not on the
   * country; `key`, the entries for the points, and `credits`, their sources;
   * `named: true` to write the points' names where there is room; `title`. Null
   * for a map to be framed on points that are off the bundled ground. */
  function siteMap(spec) {
    var every = (spec.points || []).filter(isPlaced), placed = isPlaced(spec.site) ? spec.site : null;
    var local = spec.fit === 'points' && (every.length || placed);
    if (local && !(placed ? [placed] : every).some(function (at) { return onKnownGround(at.lon, at.lat); })) return null;
    var box = local ? pointsBox(every.concat(placed || [])) : countryBox();
    /* what is on the map is keyed, and what is not is said under it */
    var points = every.filter(isOn(box)), site = placed && isOn(box)(placed) ? placed : null, notes = [];
    var off = every.filter(function (point) { return points.indexOf(point) < 0; });
    var credits = points.length ? spec.credits || [] : [];
    if (off.length) {
      notes.push(C.phrase('maps.note_off_the_map', { names: off.map(function (point) {
        return point.label || 'site';
      }).join(', ') }));
    }
    if (local) {
      return localMap({ box: box, title: spec.title, width: spec.width, notes: notes, credits: credits,
        points: points, site: site, key: siteKey(site).concat(pointKeys(spec.key, points)), named: spec.named });
    }
    var home = spec.home || { name: '', districts: [] };
    /** @type {any[]} */
    var key = siteKey(site);
    /* a location map without the site says so, because a locator with no
     * locator on it is the kind of figure that gets signed off by mistake */
    if (placed && !site) {
      notes.push(C.outsideCountrySentence(placed.lat, placed.lon));
    } else if (spec.home && !placed) {
      key.push({ label: C.phrase('maps.key_no_position'), kind: 'point', marker: '*', size: 8,
        colour: '#FFFFFF', edge: '#8A8A8A' });
    }
    /* a district the map does not have lights no ground, and is not keyed */
    var lit = ((theGround() || {}).districts || []).filter(function (district) {
      return home.districts.indexOf(district.name.toLowerCase()) >= 0;
    });
    if (lit.length) {
      key.push({ label: home.name + (lit.length === 1 ? ' District' : ''), kind: 'area',
        colour: mapTable().colours.home, edge: mapTable().colours.district });
    }
    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title, notes: notes,
      key: key.concat(pointKeys(spec.key, points), keyForGround(box, ['district'])),
      credits: credits.concat(creditsForGround(box, ['district'], { named: true })),
    });
    var map = sheet.frame, spots = points.concat(site || []).map(spotOf);
    map.drawGround({ reliefColour: true });
    lit.forEach(function (district) {
      map.lines(district.rings, { fill: mapTable().colours.home, 'fill-opacity': 0.62, 'data-home': district.name });
    });
    map.reference({ borders: ['district'] });
    markPoints(map, points);
    markSite(map, site);
    map.scaleAndNorth(spots);
    map.keepHeadquarters();
    nameSite(map, site);
    if (spec.named) namePoints(map, points);
    map.districtNames(home.districts);
    map.peaks();
    map.places();
    map.riverNames();
    map.countryNames();
    return sheet.finish();
  }

  function isPlaced(point) {
    return !!point && isFinite(point.lon) && isFinite(point.lat) && point.lon !== null && point.lat !== null;
  }

  /* A test of whether a point is on a map of this box. */
  function isOn(box) {
    return function (point) { return inBox(box, point.lon, point.lat); };
  }

  function spotOf(point) { return [point.lon, point.lat]; }

  function siteKey(site) {
    return site ? [{ label: 'site', kind: 'point', marker: '*', size: 9, colour: MAP_SITE }] : [];
  }

  /* Of the entries for the points, those a point on the map has: a status
   * none of them is in is not in the key. */
  function pointKeys(entries, points) {
    return (entries || []).filter(function (entry) {
      return points.some(function (point) { return pointLook(point).colour === entry.colour; });
    });
  }

  /* What a point is drawn with: its kind's marker in the table both engines
   * read, or the look its caller gave it. */
  function pointLook(point) {
    var style = markerStyle(point.kind);
    return { shape: point.shape || style[0], colour: point.colour || style[1], size: point.size || style[2] };
  }

  /* The markers, the one the survey recommends drilling at over the others. */
  function markPoints(map, points) {
    function isPick(point) { return point.kind === 'recommended point'; }
    points.filter(function (point) { return !isPick(point); }).concat(points.filter(isPick))
      .forEach(function (point) {
        var look = pointLook(point);
        map.marker(point.lon, point.lat, look.shape, look.size, look.colour,
          { title: point.label, kind: point.kind || 'point' });
      });
  }

  /* The names of the points. The recommended one has its choice of place, and
   * is always named. */
  function namePoints(map, points) {
    points.slice().sort(function (a, b) {
      return Number(a.kind !== 'recommended point') - Number(b.kind !== 'recommended point');
    }).forEach(function (point) {
      if (!point.label) return;
      map.markerName(point.lon, point.lat, String(point.label), nameSize(map.page, 7.2), '#222222',
        { weight: 'bold', gap: Math.max(6, pointLook(point).size / 2 + 1.5) * map.page.names,
          must: point.kind === 'recommended point', kind: 'point' });
    });
  }

  /* The ground some points lie on, with a quarter to spare around them and
   * never less than five kilometres across. A scatter over half the country
   * is shown on the country. */
  function pointsBox(points) {
    var box = points.reduce(function (joined, point) {
      return boxJoined(joined, [point.lon, point.lat, point.lon, point.lat]);
    }, [Infinity, Infinity, -Infinity, -Infinity]);
    var lon = (box[0] + box[2]) / 2, lat = (box[1] + box[3]) / 2, cos = Math.cos(lat * RADIAN);
    var x = Math.max((box[2] - box[0]) / 2 * KM_PER_DEGREE * cos * 1.25 + 0.3, 2.5);
    var y = Math.max((box[3] - box[1]) / 2 * KM_PER_DEGREE * 1.25 + 0.3, x * 0.78);
    x = Math.max(x, y * 0.95);
    if (Math.max(x, y) > 80) return countryBox();
    return windowBox(lon, lat, x, y);
  }

  /* The ground around a site or a survey, with everything on it named that
   * there is room for: plot_study_area_map in the Python engine. */
  function localMap(spec) {
    var box = spec.box, points = spec.points, site = spec.site, borders = ['chiefdom', 'district'];
    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title, notes: spec.notes,
      key: spec.key.concat(keyForGround(box, borders)),
      credits: (spec.credits || []).concat(creditsForGround(box, borders, { named: true })),
    });
    var map = sheet.frame, spots = points.concat(site || []).map(spotOf);
    map.drawGround({ reliefColour: true });
    /* the chiefdom borders are the ones a community is found by */
    map.reference();
    /* the site last: forty water points around it would bury its star */
    markPoints(map, points);
    markSite(map, site);
    map.inset(spots);
    map.scaleAndNorth(spots);
    map.keepHeadquarters();
    nameSite(map, site);
    if (spec.named) namePoints(map, points);
    map.places({ most: 8, rank: 2 });
    map.chiefdomNames();
    map.peaks();
    map.riverNames();
    map.places();
    map.countryNames();
    var figure = sheet.finish();
    /* for the caption, which names the sources as the map does */
    if (!map.bounded()) figure.setAttribute('data-boundaries', 'none');
    return figure;
  }
