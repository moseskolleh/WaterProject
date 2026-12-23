
  /* ------------------------------------------------------------- furniture */

  /* Coarsest first, in minutes: _GRATICULE_MINUTES in the Python engine. The
   * grid is labelled in degrees and minutes, so its lines stand on whole or
   * tenth minutes. A step of 0.02 degrees is 1.2 minutes, and one of 0.005 put
   * the label up to 90 metres from its line. */
  var GRATICULE_MINUTES = [300, 120, 60, 30, 20, 15, 10, 5, 3, 2, 1, 0.5, 0.3, 0.2, 0.1];

  /* The interval that gives three to six lines across a span. A coordinate
   * is about a tenth of the frame wide at the size it is written, and six is
   * the most that stay apart. */
  function graticuleStep(span) {
    var steps = GRATICULE_MINUTES.filter(function (minutes) { return minutes / 60 <= span / 3.5; });
    return (steps[0] || 0.1) / 60;
  }

  /* The ticks of one axis: every round multiple of the step that falls
   * inside the frame, and nothing beyond it. A tick placed past the limit
   * made the Python engine grow its axes to include it, which put a white
   * strip on the national maps and moved every local window off its site;
   * here the frame cannot grow, so the tick would simply be drawn outside
   * the neatline, over the labels of the other axis. */
  function graticuleTicks(lo, hi, step) {
    var eps = step * 1e-6;
    var ticks = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step / 2; v += step) {
      if (v >= lo - eps && v <= hi + eps) ticks.push(v);
    }
    return ticks;
  }

  /* A coordinate as degrees and minutes, the way a map writes them.
   *
   * -13.5 is how a spreadsheet writes a longitude. A map writes 13 degrees
   * 30 minutes West, and a hydrogeologist reading a GPS in the field is
   * reading degrees and minutes. Written as a decimal to one place the ticks
   * of a 0.05 degree graticule came out as "13.3°W" twice running, two lines
   * three minutes apart carrying the same label. _dms in the Python engine. */
  function degreeLabel(value, axis) {
    var hemi = axis === 'lat' ? (value < 0 ? 'S' : 'N') : (value < 0 ? 'W' : 'E');
    var v = Math.abs(value);
    var deg = Math.floor(v);
    var minutes = (v - deg) * 60;
    /* 12.99999 is sixty minutes past twelve, which is thirteen degrees, not
     * "12°60'". Floating point put a tick just short of 13 W and the
     * graticule on every map of the Western Area was labelled 12°60'W. */
    if (minutes >= 59.95) { deg += 1; minutes = 0; }
    if (minutes < 0.05) return deg + '°' + hemi;
    var whole = C.pyRound(minutes, 0);
    if (Math.abs(minutes - whole) < 0.05) {
      return deg + '°' + (whole < 10 ? '0' + whole : String(whole)) + '′' + hemi;
    }
    var text = C.pyFixed(minutes, 1);
    return deg + '°' + (text.length < 4 ? '0' + text : text) + '′' + hemi;
  }
