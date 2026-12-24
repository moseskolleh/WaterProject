
  /* ------------------------------------------------------- study area map */

  /* A study-area map of a site with a fix spans this much either side of it
   * unless the overlay points need more: at 10 km the village, the
   * soundings and the recommended point are told apart, which at the old
   * fixed 40 km (an 80 km window) they never were. */
  var STUDY_AREA_RADIUS_KM = 10;
  var STUDY_AREA_CEILING_KM = 40;

  /* The half-width of the study-area map, from what has to fit on it.
   * study_area_radius_km in the Python engine, which the reports size their
   * window with; the ceiling is the local-window setting the caller asked
   * for, never the figure worked out here. */
  function studyAreaRadiusKm(centre, points, ceilingKm) {
    var ceiling = ceilingKm || STUDY_AREA_CEILING_KM;
    var lats = [], lons = [];
    function add(lat, lon) {
      if (lat === null || lat === undefined || lon === null || lon === undefined) return;
      lats.push(Number(lat)); lons.push(Number(lon));
    }
    if (centre) add(centre.lat, centre.lon);
    (points || []).forEach(function (point) { add(point.lat, point.lon); });
    if (lats.length < 2) return Math.min(STUDY_AREA_RADIUS_KM, ceiling);
    /* the map is centred on the site, so what has to fit is the farthest
     * point from it, not half the spread between the points */
    var cLat = centre ? Number(centre.lat) : 0, cLon = centre ? Number(centre.lon) : 0;
    if (!centre) {
      cLat = lats.reduce(function (a, b) { return a + b; }, 0) / lats.length;
      cLon = lons.reduce(function (a, b) { return a + b; }, 0) / lons.length;
    }
    var cos = Math.cos(cLat * Math.PI / 180);
    var farthest = 0;
    for (var i = 0; i < lats.length; i++) {
      farthest = Math.max(farthest, Math.sqrt(
        Math.pow((lats[i] - cLat) * 111.32, 2) +
        Math.pow((lons[i] - cLon) * 111.32 * cos, 2)));
    }
    /* the farthest point with a quarter of the frame to spare beyond it */
    return Math.min(Math.max(STUDY_AREA_RADIUS_KM, farthest * 1.25 + 1), ceiling);
  }

  /* The study area at a readable scale: the chiefdom borders around the
   * site, the survey points and any water points found nearby, with a
   * thumbnail of the country showing where in it this is, unless points lie in
   * every corner. `spec`: `window`, an area window of the engine; `points`, each
   * {lon, lat, label, kind}; `site`, {lon, lat, label}, drawn as the red star.
   * A sounding beyond its edge is named under the map, and in the figure's
   * `data-beyond` for the caption. Null for a window off the bundled ground:
   * there is nothing to draw it on. */
  function studyAreaMap(spec) {
    var window_ = spec.window, points = (spec.points || []).filter(isPlaced);
    if (!onKnownGround(window_.lon, window_.lat)) return null;
    var site = window_.exact && isPlaced(spec.site) ? spec.site : null;
    /* A site with a fix is mapped at the scale its own points need. The
     * window was hard-wired wide, so no report carried a map on which the
     * village, the soundings and the recommended point could be told
     * apart. An area window without a fix is already the size of the area
     * it is centred on and is left alone. */
    var radius = window_.exact ? studyAreaRadiusKm(window_, points,
      Math.min(window_.radiusKm, STUDY_AREA_CEILING_KM)) : window_.radiusKm;
    var box = windowBox(window_.lon, window_.lat, radius), kinds = [];
    /* only what the window holds: a key that names a sounding 20 km off the map
     * sends its reader looking for it */
    var beyond = points.filter(function (point) {
      /* the water points are the neighbours', and past the edge are not missed */
      return !isOn(box)(point) && point.label && point.kind !== 'water point';
    }).map(function (point) { return String(point.label); });
    points = points.filter(isOn(box));
    points.forEach(function (point) {
      if (kinds.indexOf(point.kind) < 0) kinds.push(point.kind);
    });
    var figure = localMap({
      box: box, width: spec.width, points: points, site: site, named: true,
      notes: beyond.length ? [C.phrase('maps.note_beyond_the_map', { names: beyond.join(', ') })] : [],
      credits: kinds.indexOf('water point') < 0 ? [] : [C.phrase('maps.credit_water_points')],
      title: 'Study area - ' + window_.label + (window_.exact ? '' : ' (no site position recorded)'),
      key: siteKey(site).concat(kinds.map(function (kind) {
        var look = pointLook({ kind: kind });
        return { label: kind, kind: 'point', marker: look.shape, colour: look.colour,
          size: look.shape === '*' || look.shape === '.' ? 9 : 6.5 };
      })),
    });
    if (beyond.length) figure.setAttribute('data-beyond', JSON.stringify(beyond));
    return figure;
  }
