
  /* ------------------------------------------------------------ choropleth */

  /* One colour for each area. `spec`: `features`; `value` and `name`, each a
   * function of a feature; `classes`, a fixed scale, the table the Python
   * engine reads too; `borders`, those drawn over the colours; `credits`, the
   * sources of the figures; `title` and `legendTitle`.
   *
   * The scale is fixed because it used to be five classes worked out from
   * whatever was on the map: the same chiefdom changed colour between the
   * district view and the chiefdom view, and neither key said what a colour
   * meant. Every class is in the key, the two that are not on the ramp too,
   * so that the darkest areas read as the worst case there is and not as the
   * top of what this map happens to span. */
  function choropleth(spec) {
    var features = spec.features || [], box = boxAround(features);
    var borders = spec.borders || ['chiefdom', 'district'];
    var sheet = mapSheet({
      box: box, width: spec.width, title: spec.title, keyTitle: spec.legendTitle,
      key: spec.classes.map(function (band) {
        return { label: band.label, kind: 'area', colour: band.colour };
      }).concat(keyForGround(box, borders, { thematic: true, roads: false, rivers: false })),
      credits: (spec.credits || []).concat(creditsForGround(box, borders, { named: true, relief: false })),
    });
    var map = sheet.frame;
    map.drawGround();
    features.forEach(function (feature) {
      var v = spec.value(feature), colour = serviceClass(v, spec.classes).colour;
      var said = spec.name(feature) + (v === null || v === undefined ? '' : ': ' + S.sig(v, 3));
      /* the edge is in the fill's own colour: two fills that share a border
       * otherwise leave a hairline of paper between them */
      map.area(feature.geometry, { fill: colour, stroke: colour, 'stroke-width': 0.3, 'aria-label': said }, said);
    });
    map.reference({ thematic: true, relief: 0, roads: false, rivers: false, borders: borders });
    map.scaleAndNorth();
    map.keepHeadquarters();
    map.districtNames();
    map.places({ rank: 1, most: 12 });
    map.countryNames();
    return sheet.finish();
  }

  /* The country, or the areas' own ground where they lie outside it. */
  function boxAround(features) {
    var country = countryBox(), box = boxOfLines([].concat.apply([], features.map(function (feature) {
      return ringLines(feature.geometry);
    })));
    if (!(box[2] > box[0]) || (country[0] <= box[0] && country[1] <= box[1] &&
        country[2] >= box[2] && country[3] >= box[3])) return country;
    var room = Math.max(box[2] - box[0], box[3] - box[1]) * 0.05;
    return [box[0] - room, box[1] - room, box[2] + room, box[3] + room];
  }

  /* The class a people-per-point figure falls in: service_class_of in the
   * Python engine. No figure at all and no working source at all are opposite
   * situations and take different classes: both were one grey, so the areas
   * most in need looked like the areas nothing is known about. */
  function serviceClass(value, classes) {
    var bands = classes.filter(function (band) { return band.kind === 'class'; });
    function ofKind(kind) { return classes.filter(function (band) { return band.kind === kind; })[0]; }
    if (typeof value !== 'number' || isNaN(value)) return ofKind('no_data') || bands[bands.length - 1];
    if (!isFinite(value)) return ofKind('no_source') || bands[bands.length - 1];
    return bands.filter(function (band) {
      var top = band.max_people_per_point;
      return top !== null && top !== undefined && top !== '' && value < Number(top);
    })[0] || bands[bands.length - 1];
  }
